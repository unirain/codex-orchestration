import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDomain, terminalTrigger } from '../src/domain.ts'
import { Host } from '../src/host/runtime.ts'
import { formatVersion, prepareStore } from '../src/host/storage.ts'
import { InitiativeStore, validateSlug } from '../src/host/initiatives.ts'

test('v3 Host database upgrades to v4 with 0600 backup, zero domain_* schema/row loss, and rejects v5', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-init-upgrade-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'store.sqlite')

  // Seed a realistic v3 database with domain_* and host_* rows
  const d = openDomain(dbPath, { actorId: 'me', repository: 'org/demo' })
  d.db.exec(`
    CREATE TABLE IF NOT EXISTS host_settings(id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_sessions(owner TEXT PRIMARY KEY, thread TEXT NOT NULL UNIQUE, model TEXT, source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_turns(id TEXT PRIMARY KEY, owner TEXT NOT NULL, assignment TEXT NOT NULL, ids TEXT NOT NULL, text TEXT NOT NULL, turn TEXT, state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS host_messages(id TEXT PRIMARY KEY, text TEXT NOT NULL, ticket TEXT, kind TEXT NOT NULL);
  `)
  d.engine.receive(terminalTrigger('trig-v3', 'Legacy v3 task', 'me'))
  d.engine.evaluateDue()
  const accepted = d.engine.decide('trig-v3', {
    kind: 'accept',
    title: 'Legacy Ticket',
    scope: 'Keep working across v4 upgrade',
    reason: 'explicit',
    evalId: d.engine.candidate('trig-v3')!.evalId,
  })
  const ticketId = accepted.ticketId!
  d.db.prepare("INSERT INTO host_settings VALUES('allow-write','yes')").run()
  d.db.prepare("INSERT INTO host_sessions VALUES('main','th-v3','gpt-5.4','default')").run()
  d.db.exec('PRAGMA user_version = 3')

  const domainTablesBefore = d.db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'domain_%' ORDER BY name")
    .all()
  const triggersBefore = d.db.prepare('SELECT * FROM domain_trigger ORDER BY id').all()
  const ticketsBefore = d.db.prepare('SELECT * FROM domain_ticket ORDER BY id').all()
  const decisionsBefore = d.db.prepare('SELECT * FROM domain_decision ORDER BY id').all()
  const historyBefore = d.db.prepare('SELECT * FROM domain_history ORDER BY seq').all()
  d.close()

  // Run prepareStore -> creates 0600 .v3-*.backup before Host opens
  const backup = prepareStore(dbPath)
  assert.ok(backup, 'Expected pre-upgrade v3 backup')
  assert.match(backup, /\.v3-.*\.backup$/)
  assert.equal(statSync(backup).mode & 0o777, 0o600)

  const backupDb = new DatabaseSync(backup, { readOnly: true })
  assert.equal(backupDb.prepare('PRAGMA user_version').get()!.user_version, 3)
  assert.deepEqual(backupDb.prepare('SELECT * FROM domain_ticket ORDER BY id').all(), ticketsBefore)
  backupDb.close()

  // Open Host (sets PRAGMA user_version = 4) and initialize InitiativeStore
  const host = new Host(
    {
      repoDir: dir,
      repository: 'org/demo',
      actor: 'me',
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'INIT_TEST_KEY',
      image: 'unused:fixture',
    },
    dir,
  )
  const store = new InitiativeStore(host.domain.db)
  assert.equal(formatVersion, 4)
  assert.equal(host.domain.db.prepare('PRAGMA user_version').get()!.user_version, 4)

  // Verify domain_* tables and rows are 100% lossless and unaltered
  const domainTablesAfter = host.domain.db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'domain_%' ORDER BY name")
    .all()
  assert.deepEqual(domainTablesAfter, domainTablesBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_trigger ORDER BY id').all(), triggersBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_ticket ORDER BY id').all(), ticketsBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_decision ORDER BY id').all(), decisionsBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_history ORDER BY seq').all(), historyBefore)
  assert.equal(host.domain.db.prepare("SELECT value FROM host_settings WHERE id='allow-write'").get()!.value, 'yes')
  assert.equal(store.list().length, 0)
  await host.close()

  // Opening v4 again does not create another backup
  assert.equal(prepareStore(dbPath), undefined)

  // Opening formatVersion=5 database is explicitly rejected
  const future = new DatabaseSync(dbPath)
  future.exec('PRAGMA user_version = 5')
  future.close()
  assert.throws(() => prepareStore(dbPath), /newer/)
})

test('InitiativeStore validates slug rules, uniqueness, and stage state-machine transitions', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let clock = 1_000
  const store = new InitiativeStore(db, { now: () => ++clock })

  // Invalid slugs rejected
  for (const bad of ['', '-start', 'UpperCase', 'has_underscore', 'has space', '../escape', 'a'.repeat(64)]) {
    assert.throws(() => validateSlug(bad), /Invalid initiative slug/)
    assert.throws(() => store.create({ title: 'Bad', slug: bad }), /Invalid initiative slug/)
  }

  // Boundary valid slugs accepted (1 char and 63 chars)
  const oneChar = store.create({ title: 'Short', slug: 'a' })
  assert.equal(oneChar.slug, 'a')
  const maxSlug = 'x' + 'b'.repeat(62)
  const maxRec = store.create({ title: 'Max', slug: maxSlug })
  assert.equal(maxRec.slug, maxSlug)

  // Duplicate slug rejected
  assert.throws(() => store.create({ title: 'Dup', slug: 'a' }), /already exists/)

  // Invalid initial stage rejected
  assert.throws(() => store.create({ title: 'Bad Stage', slug: 'bad-stage', stage: 'executing' }), /initial/)
  assert.throws(() => store.create({ title: 'Bad Stage 2', slug: 'bad-stage-2', stage: 'archived' }), /initial/)

  // Valid lifecycle progression & illegal jumps
  const init = store.create({ title: 'Talent Knowledge Graph', slug: 'talent-kg' })
  assert.equal(init.stage, 'discovery')
  assert.throws(() => store.updateStage(init.id, 'executing'), /Illegal initiative stage transition/)
  assert.throws(() => store.updateStage(init.id, 'completed'), /Illegal initiative stage transition/)

  assert.equal(store.updateStage(init.id, 'intent').stage, 'intent')
  assert.equal(store.updateStage(init.id, 'spec').stage, 'spec')
  assert.equal(store.updateStage(init.id, 'intent').stage, 'intent')
  assert.equal(store.updateStage(init.id, 'plan').stage, 'plan')
  assert.equal(store.updateStage(init.id, 'awaiting_approval').stage, 'awaiting_approval')
  assert.equal(store.updateStage(init.id, 'executing').stage, 'executing')
  assert.throws(() => store.updateStage(init.id, 'discovery'), /Illegal initiative stage transition/)
  assert.equal(store.updateStage(init.id, 'completed').stage, 'completed')

  const archived = store.archive(init.id)
  assert.equal(archived.stage, 'archived')
  assert.ok(archived.archivedAt !== null)
  // Idempotent archive preserves original archivedAt
  assert.equal(store.archive(init.id).archivedAt, archived.archivedAt)
  // Reversing from archived is forbidden
  assert.throws(() => store.updateStage(init.id, 'discovery'), /Illegal initiative stage transition/)
  assert.throws(() => store.updateStage(init.id, 'executing'), /Illegal initiative stage transition/)
  assert.throws(() => store.bindThread(init.id, { threadId: 'th-1' }), /archived/)

  assert.equal(store.list({ includeArchived: false }).length, 2)
  assert.equal(store.list({ includeArchived: true }).length, 3)
  assert.equal(store.getBySlug('talent-kg')?.id, init.id)
})

test('InitiativeStore manages approvals, ticket links, turns, and spawn receipts with zero disk I/O', (t) => {
  const source = readFileSync(new URL('../src/host/initiatives.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /node:fs|readFileSync|writeFileSync|mkdirSync|realpathSync/)

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let clock = 10_000
  const store = new InitiativeStore(db, { now: () => (clock += 10) })

  const init = store.create({ title: 'KG Feature', slug: 'kg-feature', requestedModel: 'gpt-5.4' })
  const bound = store.bindThread(init.id, { threadId: 'th-design-1', model: 'gpt-5.4' })
  assert.equal(bound.threadId, 'th-design-1')
  assert.equal(bound.model, 'gpt-5.4')

  const sha1 = 'a'.repeat(64)
  const sha2 = 'b'.repeat(64)
  assert.throws(
    () => store.recordApproval({ initiativeId: init.id, docPath: 'plan.md', sha256: 'not-a-hash', approver: 'me' }),
    /SHA-256/,
  )
  const app1 = store.recordApproval({
    initiativeId: init.id,
    docPath: 'docs/initiatives/kg-feature/plan.md',
    sha256: sha1,
    approver: 'me',
  })
  const app2 = store.recordApproval({
    initiativeId: init.id,
    docPath: 'docs/initiatives/kg-feature/plan.md',
    sha256: sha2,
    approver: 'me',
  })
  assert.equal(store.latestApproval(init.id, 'docs/initiatives/kg-feature/plan.md')?.id, app2.id)
  assert.equal(store.listApprovals(init.id).length, 2)
  assert.notEqual(app1.id, app2.id)

  // Ticket links & bidirectional lookup
  const link1 = store.linkTicket({
    initiativeId: init.id,
    ticketId: 'ticket-101',
    approvalId: app2.id,
    taskTitle: 'Build graph index',
  })
  const link2 = store.linkTicket({
    initiativeId: init.id,
    ticketId: 'ticket-102',
    approvalId: app2.id,
    taskTitle: 'Add query endpoint',
  })
  assert.equal(store.listTickets(init.id).length, 2)
  assert.deepEqual(store.findByTicket('ticket-101'), [link1])
  assert.equal(link2.taskTitle, 'Add query endpoint')
  assert.throws(
    () =>
      store.linkTicket({
        initiativeId: init.id,
        ticketId: 'ticket-101',
        approvalId: app1.id,
        taskTitle: 'Conflict',
      }),
    /Conflicting ticket link/,
  )

  // Turns queue & updates
  const t1 = store.enqueueTurn({ initiativeId: init.id, triggerId: 'tr-1', text: 'Discuss graph schema' })
  assert.equal(t1.state, 'queued')
  assert.equal(store.listRunnableTurns(clock).length, 1)
  const t1Active = store.updateTurn(t1.id, { state: 'active', turn: 'turn-d-1', attempt: 1 })
  assert.equal(t1Active.state, 'active')
  assert.equal(t1Active.turn, 'turn-d-1')
  assert.equal(store.listRunnableTurns(clock).length, 0)
  assert.equal(store.listTurns(init.id, { states: ['active'] }).length, 1)

  // Spawn receipt idempotency storage
  store.saveSpawnReceipt({
    id: 'spawn-1',
    initiativeId: init.id,
    payloadHash: 'c'.repeat(64),
    receipt: { tickets: ['ticket-101', 'ticket-102'] },
  })
  assert.deepEqual(store.getSpawnReceipt('spawn-1')?.receipt, { tickets: ['ticket-101', 'ticket-102'] })
})
