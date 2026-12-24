import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDomain, terminalTrigger } from '../src/domain.ts'
import { Host } from '../src/host/runtime.ts'
import { formatVersion, prepareStore } from '../src/host/storage.ts'
import {
  assertDeliverableStatusTransition,
  canTransitionDeliverableStatus,
  IDEMPOTENCY_CONFLICT,
  InitiativeStore,
  PLAN_BUNDLE_DOC_PATH,
  STALE_GATE_PLAN_BUNDLE,
  validateSlug,
} from '../src/host/initiatives.ts'

test('v4 Host database upgrades to v5 with 0600 backup, zero domain_* schema/row loss, idempotent v5 tables, and rejects v6', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-init-upgrade-v5-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'store.sqlite')

  // Seed a realistic v4 database with domain_*, host_*, and MVP-0 host_initiative_* rows
  const d = openDomain(dbPath, { actorId: 'me', repository: 'org/demo' })
  d.db.exec(`
    CREATE TABLE IF NOT EXISTS host_settings(id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_sessions(owner TEXT PRIMARY KEY, thread TEXT NOT NULL UNIQUE, model TEXT, source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_turns(id TEXT PRIMARY KEY, owner TEXT NOT NULL, assignment TEXT NOT NULL, ids TEXT NOT NULL, text TEXT NOT NULL, turn TEXT, state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS host_messages(id TEXT PRIMARY KEY, text TEXT NOT NULL, ticket TEXT, kind TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_initiatives(
      id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, stage TEXT NOT NULL,
      threadId TEXT, model TEXT, requestedModel TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, archivedAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS host_initiative_approvals(
      id TEXT PRIMARY KEY, initiativeId TEXT NOT NULL, docPath TEXT NOT NULL, sha256 TEXT NOT NULL, approver TEXT NOT NULL, approvedAt INTEGER NOT NULL
    );
  `)
  d.engine.receive(terminalTrigger('trig-v4', 'Legacy v4 task', 'me'))
  d.engine.evaluateDue()
  const accepted = d.engine.decide('trig-v4', {
    kind: 'accept',
    title: 'Legacy Ticket',
    scope: 'Keep working across v5 upgrade',
    reason: 'explicit',
    evalId: d.engine.candidate('trig-v4')!.evalId,
  })
  assert.ok(accepted.ticketId)
  d.db.prepare("INSERT INTO host_settings VALUES('allow-write','yes')").run()
  d.db.prepare("INSERT INTO host_sessions VALUES('main','th-v4','gpt-5.4','default')").run()
  d.db
    .prepare(
      "INSERT INTO host_initiatives(id,title,slug,stage,threadId,model,requestedModel,createdAt,updatedAt,archivedAt) VALUES('init-v4','V4 Init','v4-init','plan','th-d4','gpt-5.4',NULL,100,200,NULL)",
    )
    .run()
  d.db
    .prepare(
      "INSERT INTO host_initiative_approvals(id,initiativeId,docPath,sha256,approver,approvedAt) VALUES('app-v4','init-v4','intent.md',?,'me',150)",
    )
    .run('a'.repeat(64))
  d.db.exec('PRAGMA user_version = 4')

  const domainTablesBefore = d.db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'domain_%' ORDER BY name")
    .all()
  const triggersBefore = d.db.prepare('SELECT * FROM domain_trigger ORDER BY id').all()
  const ticketsBefore = d.db.prepare('SELECT * FROM domain_ticket ORDER BY id').all()
  const decisionsBefore = d.db.prepare('SELECT * FROM domain_decision ORDER BY id').all()
  const historyBefore = d.db.prepare('SELECT * FROM domain_history ORDER BY seq').all()
  d.close()

  // Run prepareStore -> creates 0600 .v4-*.backup before Host opens
  const backup = prepareStore(dbPath)
  assert.ok(backup, 'Expected pre-upgrade v4 backup')
  assert.match(backup, /\.v4-.*\.backup$/)
  assert.equal(statSync(backup).mode & 0o777, 0o600)

  const backupDb = new DatabaseSync(backup, { readOnly: true })
  assert.equal(backupDb.prepare('PRAGMA user_version').get()!.user_version, 4)
  assert.deepEqual(backupDb.prepare('SELECT * FROM domain_ticket ORDER BY id').all(), ticketsBefore)
  assert.equal(backupDb.prepare("SELECT slug FROM host_initiatives WHERE id='init-v4'").get()!.slug, 'v4-init')
  backupDb.close()

  // Open Host (sets PRAGMA user_version = 5) and initialize InitiativeStore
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
  // Re-instantiating InitiativeStore must be 100% idempotent
  const storeAgain = new InitiativeStore(host.domain.db)
  assert.equal(formatVersion, 5)
  assert.equal(host.domain.db.prepare('PRAGMA user_version').get()!.user_version, 5)

  // Verify all 5 v5 tables exist and v6 tables do not exist yet
  const tables = (
    host.domain.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
  ).map((r) => r.name)
  for (const expectedV5Table of [
    'host_initiative_waivers',
    'host_initiative_evals',
    'host_initiative_deliverables',
    'host_initiative_gates',
    'host_initiative_reports',
  ]) {
    assert.ok(tables.includes(expectedV5Table), `Expected v5 table ${expectedV5Table}`)
  }
  for (const futureV6Table of ['host_initiative_revisions', 'host_ticket_verifications']) {
    assert.ok(!tables.includes(futureV6Table), `v5 must not create v6 table ${futureV6Table}`)
  }

  // Verify domain_* tables and rows + pre-existing v4 host rows are 100% lossless and unaltered
  const domainTablesAfter = host.domain.db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'domain_%' ORDER BY name")
    .all()
  assert.deepEqual(domainTablesAfter, domainTablesBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_trigger ORDER BY id').all(), triggersBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_ticket ORDER BY id').all(), ticketsBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_decision ORDER BY id').all(), decisionsBefore)
  assert.deepEqual(host.domain.db.prepare('SELECT * FROM domain_history ORDER BY seq').all(), historyBefore)
  assert.equal(host.domain.db.prepare("SELECT value FROM host_settings WHERE id='allow-write'").get()!.value, 'yes')
  assert.equal(store.get('init-v4')?.slug, 'v4-init')
  assert.equal(storeAgain.latestApproval('init-v4', 'intent.md')?.id, 'app-v4')
  await host.close()

  // Opening v5 again does not create another backup
  assert.equal(prepareStore(dbPath), undefined)

  // Opening formatVersion=6 database is explicitly rejected (no downgrade)
  const future = new DatabaseSync(dbPath)
  future.exec('PRAGMA user_version = 6')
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

test('v5 host_initiative_waivers enforces validation, idempotency, targetSha256 fail-closed matching, and anti-forgery', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let clock = 1_000
  const store = new InitiativeStore(db, { now: () => (clock += 5) })
  const init = store.create({ title: 'Waiver Init', slug: 'waiver-init' })
  const other = store.create({ title: 'Other Init', slug: 'other-init' })

  const sha1 = '1'.repeat(64)
  const sha2 = '2'.repeat(64)

  const stageWaiver = store.recordWaiver({
    id: 'W-stage-1',
    initiativeId: init.id,
    kind: 'stage',
    target: 'intent',
    reason: 'Small bugfix skips separate intent doc',
    waivedBy: 'owner',
    idempotencyKey: 'waive-stage-intent',
  })
  assert.equal(stageWaiver.id, 'W-stage-1')
  assert.match(stageWaiver.waiverHash, /^[a-f0-9]{64}$/)
  assert.equal(stageWaiver.targetSha256, null)

  // Idempotent replay returns exact same record; altered payload triggers IDEMPOTENCY_CONFLICT
  const replayed = store.recordWaiver({
    initiativeId: init.id,
    kind: 'stage',
    target: 'intent',
    reason: 'Small bugfix skips separate intent doc',
    waivedBy: 'owner',
    idempotencyKey: 'waive-stage-intent',
  })
  assert.deepEqual(replayed, stageWaiver)
  assert.throws(
    () =>
      store.recordWaiver({
        initiativeId: init.id,
        kind: 'stage',
        target: 'intent',
        reason: 'Changed reason',
        waivedBy: 'owner',
        idempotencyKey: 'waive-stage-intent',
      }),
    new RegExp(IDEMPOTENCY_CONFLICT),
  )

  // Duplicate ID rejected
  assert.throws(
    () =>
      store.recordWaiver({
        id: 'W-stage-1',
        initiativeId: init.id,
        kind: 'stage',
        target: 'spec',
        reason: 'dup id',
        waivedBy: 'owner',
      }),
    /already exists/,
  )

  // Eval waiver bound to sha1 must not match sha2 (fail-closed on doc change)
  const evalWaiver = store.recordWaiver({
    initiativeId: init.id,
    kind: 'eval',
    target: 'spec.md',
    targetSha256: sha1,
    reason: 'Urgent hotfix approved by human',
    waivedBy: 'owner',
  })
  assert.equal(store.findActiveWaiver(init.id, 'eval', 'spec.md', sha1)?.id, evalWaiver.id)
  assert.equal(store.findActiveWaiver(init.id, 'eval', 'spec.md', sha2), undefined)

  // Support all 6 waiver kinds
  for (const kind of ['structure', 'verifier', 'dependency', 'base_drift'] as const) {
    const w = store.recordWaiver({
      initiativeId: init.id,
      kind,
      target: `target-${kind}`,
      reason: `Human waived ${kind}`,
      waivedBy: 'owner',
    })
    assert.equal(w.kind, kind)
  }
  assert.equal(store.listWaivers(init.id).length, 6)
  assert.equal(store.listWaivers(init.id, { kind: 'stage' }).length, 1)

  // Anti-forgery header check
  const hash8 = stageWaiver.waiverHash.slice(0, 8)
  assert.equal(
    store.verifyWaiverHeader(init.id, 'W-stage-1', { kind: 'stage', target: 'intent', hashPrefix: hash8 })?.id,
    'W-stage-1',
  )
  assert.equal(store.verifyWaiverHeader(init.id, 'W-forged', { kind: 'stage', target: 'intent' }), null)
  assert.equal(store.verifyWaiverHeader(other.id, 'W-stage-1', { kind: 'stage', target: 'intent' }), null)
  assert.equal(
    store.verifyWaiverHeader(init.id, 'W-stage-1', { kind: 'stage', target: 'intent', hashPrefix: 'deadbeef' }),
    null,
  )
  assert.equal(store.verifyWaiverHeader(init.id, 'W-stage-1', { kind: 'stage', target: 'spec' }), null)

  // Archived initiative rejects new waivers
  store.archive(other.id)
  assert.throws(
    () =>
      store.recordWaiver({
        initiativeId: other.id,
        kind: 'stage',
        target: 'intent',
        reason: 'too late',
        waivedBy: 'owner',
      }),
    /archived/,
  )
})

test('v5 host_initiative_evals persists READY, NOT READY, and infra_error records without counting infra_error rounds', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let clock = 2_000
  const store = new InitiativeStore(db, { now: () => (clock += 10) })
  const init = store.create({ title: 'Eval Init', slug: 'eval-init' })
  const sha1 = 'a'.repeat(64)
  const sha2 = 'b'.repeat(64)

  const errEval = store.recordEval({
    initiativeId: init.id,
    docPath: 'spec.md',
    targetSha256: sha1,
    verdict: 'infra_error',
    blockerClass: 'none',
    whatWasNotChecked: 'Timed out after 5 minutes',
    report: 'infra timeout',
    threadId: 'eval-th-0',
    model: 'gpt-5.4',
  })
  assert.equal(errEval.score, null)
  assert.equal(errEval.round, 0)
  assert.equal(store.countEvalRounds(init.id, 'spec.md'), 0)
  assert.equal(store.countEvalRounds(init.id, 'spec.md', { excludeInfraErrors: false }), 1)

  const r1 = store.recordEval({
    initiativeId: init.id,
    docPath: 'spec.md',
    targetSha256: sha1,
    verdict: 'NOT READY',
    score: 68,
    dimensionScores: { clarity: 70, security: 65 },
    findings: [{ severity: 'BLOCKER', summary: 'Missing rollback section' }],
    needsHumanDecision: false,
    blockerClass: 'doc_omission',
    round: 1,
    whatWasNotChecked: 'Live cluster benchmarks',
    reportPath: '/state/reviews/spec-r1.md',
    report: '# Eval Round 1\nNOT READY',
    threadId: 'eval-th-1',
    model: 'gpt-5.4',
    idempotencyKey: 'eval-r1',
  })
  assert.equal(r1.score, 68)
  assert.equal(r1.needsHumanDecision, false)
  assert.equal(r1.blockerClass, 'doc_omission')
  assert.deepEqual(r1.dimensionScores, { clarity: 70, security: 65 })
  assert.equal(r1.findings.length, 1)
  assert.equal(store.countEvalRounds(init.id, 'spec.md'), 1)

  // Idempotency replay & conflict
  assert.deepEqual(
    store.recordEval({
      initiativeId: init.id,
      docPath: 'spec.md',
      targetSha256: sha1,
      verdict: 'NOT READY',
      score: 68,
      dimensionScores: { clarity: 70, security: 65 },
      findings: [{ severity: 'BLOCKER', summary: 'Missing rollback section' }],
      needsHumanDecision: false,
      blockerClass: 'doc_omission',
      round: 1,
      whatWasNotChecked: 'Live cluster benchmarks',
      reportPath: '/state/reviews/spec-r1.md',
      report: '# Eval Round 1\nNOT READY',
      idempotencyKey: 'eval-r1',
    }),
    r1,
  )
  assert.throws(
    () =>
      store.recordEval({
        initiativeId: init.id,
        docPath: 'spec.md',
        targetSha256: sha1,
        verdict: 'READY',
        score: 90,
        idempotencyKey: 'eval-r1',
      }),
    new RegExp(IDEMPOTENCY_CONFLICT),
  )

  const r2 = store.recordEval({
    initiativeId: init.id,
    docPath: 'spec.md',
    targetSha256: sha2,
    verdict: 'READY',
    score: 91,
    dimensionScores: { clarity: 92, security: 90 },
    findings: [],
    needsHumanDecision: false,
    blockerClass: 'none',
    round: 2,
    whatWasNotChecked: 'None',
    reportPath: '/state/reviews/spec-r2.md',
    report: '# Eval Round 2\nREADY',
    threadId: 'eval-th-2',
    model: 'gpt-5.4',
  })
  assert.equal(store.latestEval(init.id, 'spec.md')?.id, r2.id)
  assert.equal(store.latestEval(init.id, 'spec.md', sha1)?.id, r1.id)
  assert.equal(store.latestEval(init.id, 'spec.md', sha2)?.id, r2.id)
  assert.equal(store.listEvals(init.id, { verdict: 'READY' }).length, 1)
  assert.equal(store.countEvalRounds(init.id, 'spec.md'), 2)

  // Score validation
  assert.throws(
    () =>
      store.recordEval({
        initiativeId: init.id,
        docPath: 'spec.md',
        targetSha256: sha2,
        verdict: 'READY',
        score: 105,
      }),
    /0 and 100/,
  )
})

test('v5 host_initiative_deliverables, host_initiative_gates, and host_initiative_reports enforce constraints and transitions', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let clock = 5_000
  const store = new InitiativeStore(db, { now: () => (clock += 10) })
  const init = store.create({ title: 'Pipeline Init', slug: 'pipeline-init' })
  const bundleSha = 'f'.repeat(64)
  const nextBundleSha = 'e'.repeat(64)

  // Deliverable creation & unique constraints
  const d1 = store.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-001',
    planBundleSha256: bundleSha,
    summary: 'Foundation deliverable',
    tasks: ['TASK-001', 'TASK-002'],
    dependsOn: [],
    gateAfter: 'GATE-001',
    expectedWriteSet: ['src/host/storage.ts'],
    protectedFiles: ['src/core/*'],
    allowedTestPaths: ['tests/**'],
    verifyCommands: ['npm test'],
  })
  assert.equal(d1.status, 'pending')
  assert.equal(d1.revisionId, 'rev-1')
  assert.equal(d1.behindBase, false)
  assert.deepEqual(d1.tasks, ['TASK-001', 'TASK-002'])

  // Duplicate (initiativeId, revisionId, deliverableId) rejected by createDeliverable
  assert.throws(
    () =>
      store.createDeliverable({
        initiativeId: init.id,
        deliverableId: 'D-001',
        planBundleSha256: bundleSha,
        summary: 'Duplicate',
        tasks: ['TASK-001'],
      }),
    /UNIQUE/,
  )

  // Upsert updates unspawned deliverable cleanly
  const d1Updated = store.upsertDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-001',
    planBundleSha256: bundleSha,
    summary: 'Foundation deliverable updated',
    tasks: ['TASK-001', 'TASK-002'],
    gateAfter: 'GATE-001',
  })
  assert.equal(d1Updated.id, d1.id)
  assert.equal(d1Updated.summary, 'Foundation deliverable updated')

  const d2 = store.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-002',
    planBundleSha256: bundleSha,
    summary: 'Parallel lane A',
    tasks: ['TASK-003'],
    dependsOn: ['D-001', 'GATE-001'],
    status: 'waiting_dependency',
  })
  const d3 = store.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-003',
    planBundleSha256: bundleSha,
    summary: 'Parallel lane B',
    tasks: ['TASK-004'],
    dependsOn: ['D-001', 'GATE-001'],
    status: 'waiting_gate',
  })
  const d4 = store.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-004',
    planBundleSha256: bundleSha,
    summary: 'Blocked then superseded',
    tasks: ['TASK-005'],
    dependsOn: ['D-002', 'D-003'],
    status: 'blocked_upstream',
    blockedReason: 'D-002 closed without merge',
  })

  // Transition rules
  assert.equal(canTransitionDeliverableStatus('pending', 'spawned'), true)
  assert.equal(canTransitionDeliverableStatus('spawned', 'pending'), false)
  assert.equal(canTransitionDeliverableStatus('merged', 'spawned'), false)
  assert.throws(() => assertDeliverableStatusTransition('merged', 'pending'), /Illegal deliverable status transition/)

  // Spawned requires ticketId, and once spawned definition is immutable (upsert rejected, ticketId cannot be rebound)
  assert.throws(() => store.updateDeliverable(d1.id, { status: 'spawned' }), /requires ticketId/)
  const d1Spawned = store.updateDeliverable(d1.id, {
    status: 'spawned',
    ticketId: 'ticket-d1',
    humanNarrowing: 'Skip optional bench',
  })
  assert.equal(d1Spawned.ticketId, 'ticket-d1')
  assert.equal(store.getDeliverableByTicket('ticket-d1')?.id, d1.id)
  assert.throws(() => store.updateDeliverable(d1.id, { ticketId: 'ticket-other' }), /Cannot rebind ticketId/)
  assert.throws(
    () =>
      store.upsertDeliverable({
        initiativeId: init.id,
        deliverableId: 'D-001',
        planBundleSha256: nextBundleSha,
        summary: 'Attempted overwrite',
        tasks: ['TASK-001'],
      }),
    /immutable status spawned/,
  )
  // Duplicate ticketId across deliverables rejected by unique partial index
  assert.throws(() => store.updateDeliverable(d2.id, { status: 'spawned', ticketId: 'ticket-d1' }), /UNIQUE/)

  // Spawn D-002 and D-003, merge D-002 -> D-003 marked behindBase, D-001 already merged not touched
  store.updateDeliverable(d1.id, { status: 'merged' })
  store.updateDeliverable(d2.id, { status: 'spawned', ticketId: 'ticket-d2' })
  store.updateDeliverable(d3.id, { status: 'spawned', ticketId: 'ticket-d3' })
  store.updateDeliverable(d2.id, { status: 'merged' })
  assert.equal(store.markSiblingDeliverablesBehindBase(init.id, 'D-002'), 1)
  assert.equal(store.getDeliverable(d3.id)?.behindBase, true)
  assert.equal(store.getDeliverable(d1.id)?.behindBase, false)
  assert.equal(store.getDeliverable(d2.id)?.behindBase, false)

  // blocked_base_drift -> superseded with supersededByTicketId
  store.updateDeliverable(d4.id, { status: 'blocked_base_drift', blockedReason: 'write-set conflict' })
  const d4Sup = store.updateDeliverable(d4.id, { status: 'superseded', supersededByTicketId: 'ticket-d4-v2' })
  assert.equal(d4Sup.supersededByTicketId, 'ticket-d4-v2')
  assert.throws(
    () => store.updateDeliverable(d4.id, { humanNarrowing: 'late edit' }),
    /terminal deliverable/,
  )

  // Gates CRUD, unique constraint, stale bundle guard, and idempotency
  const g1 = store.createGate({
    initiativeId: init.id,
    gateId: 'GATE-001',
    planBundleSha256: bundleSha,
    dependsOn: ['D-001'],
    evidence: 'All D-001 tests pass',
    unlocks: ['D-002', 'D-003'],
  })
  assert.equal(g1.status, 'pending')
  assert.throws(
    () =>
      store.createGate({
        initiativeId: init.id,
        gateId: 'GATE-001',
        planBundleSha256: bundleSha,
      }),
    /UNIQUE/,
  )
  assert.throws(
    () =>
      store.approveGate({
        initiativeId: init.id,
        gateId: 'GATE-001',
        approvedBy: 'owner',
        expectedPlanBundleSha256: nextBundleSha,
      }),
    new RegExp(STALE_GATE_PLAN_BUNDLE),
  )

  const g1Approved = store.approveGate({
    initiativeId: init.id,
    gateId: 'GATE-001',
    approvedBy: 'owner',
    approvalNote: 'Verified evidence',
    expectedPlanBundleSha256: bundleSha,
    idempotencyKey: 'gate-1-approve',
  })
  assert.equal(g1Approved.status, 'approved')
  assert.equal(g1Approved.approvedBy, 'owner')
  assert.ok(g1Approved.approvedAt !== null)

  // Idempotent replay vs conflict & immutable approved gate
  assert.deepEqual(
    store.approveGate({
      initiativeId: init.id,
      gateId: 'GATE-001',
      approvedBy: 'owner',
      approvalNote: 'Verified evidence',
      expectedPlanBundleSha256: bundleSha,
      idempotencyKey: 'gate-1-approve',
    }),
    g1Approved,
  )
  assert.throws(
    () =>
      store.approveGate({
        initiativeId: init.id,
        gateId: 'GATE-001',
        approvedBy: 'someone-else',
        idempotencyKey: 'gate-1-approve',
      }),
    new RegExp(IDEMPOTENCY_CONFLICT),
  )
  assert.throws(
    () =>
      store.upsertGate({
        initiativeId: init.id,
        gateId: 'GATE-001',
        planBundleSha256: nextBundleSha,
      }),
    /already-approved gate/,
  )

  // prunePendingPlanGraph only removes pending unspawned deliverables & pending gates
  store.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-099',
    planBundleSha256: bundleSha,
    summary: 'Pending removable deliverable',
    tasks: ['TASK-099'],
  })
  store.createGate({
    initiativeId: init.id,
    gateId: 'GATE-099',
    planBundleSha256: bundleSha,
  })
  const pruned = store.prunePendingPlanGraph(init.id, 'rev-1', ['D-001'], [])
  assert.deepEqual(pruned, { deliverablesDeleted: 1, gatesDeleted: 1 })
  assert.equal(store.getDeliverableByKey(init.id, 'D-099'), undefined)
  assert.equal(store.getGateByKey(init.id, 'GATE-099'), undefined)
  // Spawned/merged/superseded deliverables & approved GATE-001 remain intact!
  assert.ok(store.getDeliverableByKey(init.id, 'D-001'))
  assert.ok(store.getDeliverableByKey(init.id, 'D-002'))
  assert.ok(store.getDeliverableByKey(init.id, 'D-003'))
  assert.ok(store.getGateByKey(init.id, 'GATE-001'))
  assert.equal(store.listDeliverables(init.id, { status: ['merged', 'spawned'] }).length, 3)

  // Execution reports CRUD (including history + allowed after initiative archival per BR-007)
  const rep1 = store.recordReport({
    initiativeId: init.id,
    deliverableId: 'D-001',
    ticketId: 'ticket-d1',
    summary: 'Initial run',
    filesChanged: ['src/host/storage.ts'],
    testsRun: ['npm test -> 164 pass'],
    followups: ['Watch SQLite backup size'],
    reportMarkdown: '# Report 1',
  })
  const rep2 = store.recordReport({
    initiativeId: init.id,
    deliverableId: 'D-001',
    ticketId: 'ticket-d1',
    summary: 'Final run after review',
    filesChanged: ['src/host/storage.ts', 'src/host/initiatives.ts'],
    testsRun: [{ command: 'npm test', status: 'passed', summary: '0 failed' }],
    followups: [],
    reportMarkdown: '# Report 2',
  })
  assert.equal(store.latestReport(init.id, 'D-001')?.id, rep2.id)
  assert.equal(store.latestReportByTicket('ticket-d1')?.id, rep2.id)
  assert.equal(store.listReports(init.id, { deliverableId: 'D-001' }).length, 2)
  assert.notEqual(rep1.id, rep2.id)

  // Existing running ticket can still record an execution report after initiative archival
  store.archive(init.id)
  const repAfterArchive = store.recordReport({
    initiativeId: init.id,
    deliverableId: 'D-003',
    ticketId: 'ticket-d3',
    summary: 'Completed independently after archive',
    filesChanged: ['src/a.ts'],
    testsRun: ['node --test'],
    reportMarkdown: '# Report 3',
  })
  assert.equal(store.getReport(repAfterArchive.id)?.ticketId, 'ticket-d3')
  assert.equal(store.latestApproval(init.id, PLAN_BUNDLE_DOC_PATH), undefined)
})
