import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host } from '../src/host/runtime.ts'
import { prepareTicket } from '../src/executor/workspace.ts'
import { terminalTrigger } from '../src/domain.ts'

function setupGitRepo(root: string): string {
  const work = join(root, 'seed')
  const origin = join(root, 'origin.git')
  mkdirSync(work, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: work })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: work })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: work })
  writeFileSync(join(work, 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(work, 'b.ts'), 'export const b = 2\n')
  execFileSync('git', ['add', '.'], { cwd: work })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: work })
  execFileSync('git', ['clone', '--bare', work, origin])
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: work })
  return work
}

async function setupTicketWithWorktree(root: string) {
  const repoDir = setupGitRepo(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true })
  const h = new Host(
    {
      repoDir,
      repository: 'org/demo',
      actor: 'me',
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'REVIEW_TEST_KEY',
      image: 'unused:fixture',
      prepare: { kind: 'git', baseBranch: 'main' },
    },
    stateDir,
  )
  const { db, engine, store } = h.domain
  engine.receive(terminalTrigger('seed-1', 'Implement validation', 'me'))
  engine.evaluateDue()
  const ticketId = engine.decide('seed-1', {
    kind: 'accept',
    title: 'Validation',
    scope: 'Validate input',
    reason: 'explicit',
    evalId: engine.candidate('seed-1')!.evalId,
  }).ticketId!
  const assignmentId = store.tickets.get(ticketId)!.assignments[0].id
  engine.assignmentStarted(ticketId, assignmentId)
  engine.bindThread(ticketId, { source: 'github', id: 'org/demo/pull/1' }, true)
  engine.report(ticketId, { state: 'ready', summary: 'Ready for review' })

  const ws = await prepareTicket({
    ticketId,
    repoDir,
    stateDir,
    prepare: { kind: 'git', baseBranch: 'main' },
  })
  db.prepare(
    'INSERT INTO host_environment(ticket,assignment,imageRef,imageId,codexVersion,directory,branch,baseBranch,baseCommit) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    ticketId,
    assignmentId,
    'img',
    'id',
    '0.171.0',
    ws.directory,
    ws.branch ?? null,
    ws.baseBranch ?? null,
    ws.baseCommit ?? null,
  )
  writeFileSync(join(ws.directory, 'a.ts'), 'export const a = 42\n')
  return { h, ticketId, ws }
}

test('review-submit delivers 3 batch comments as 1 directed Input with zero new Eval, and supports idempotent retry', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rev-ok-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { h, ticketId, ws } = await setupTicketWithWorktree(root)
  t.after(() => h.close())
  const { db, store } = h.domain

  const changes: any = await h.command('ticket-changes', { ticket: ticketId })
  assert.equal(changes.state, 'ok')
  const baseTree = changes.baseTree

  const decisionsBefore = db.prepare('SELECT COUNT(*) AS n FROM domain_decision').get()!.n
  const assessBefore = db.prepare("SELECT COUNT(*) AS n FROM domain_effect WHERE payload LIKE '%\"assess\"%'").get()!.n
  const turnsBefore = db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n
  const originalMandate = structuredClone(store.tickets.get(ticketId)!.mandate)

  const payload = {
    repo: 'org/demo',
    id: 'rev-1',
    ticket: ticketId,
    baseTree,
    comments: [
      { path: 'a.ts', startLine: 1, excerpt: 'export const a = 42', comment: 'Use constant name' },
      { path: 'a.ts', startLine: 1, endLine: 1, comment: 'Add JSDoc' },
      { path: 'b.ts', startLine: 1, comment: 'Keep exported type' },
    ],
  }

  const receipt: any = await h.command('review-submit', payload)
  assert.equal(receipt.ok, true)
  assert.equal(receipt.status, 'queued')
  assert.equal(receipt.count, 3)

  // Zero new Main Eval and zero model turns
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM domain_decision').get()!.n, decisionsBefore)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n, turnsBefore)
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM domain_effect WHERE payload LIKE '%\"assess\"%'").get()!.n,
    assessBefore,
  )

  // Exactly 1 new directed input + 1 deliver effect + mandate untouched
  const ticket = store.tickets.get(ticketId)!
  assert.equal(ticket.inputs.length, 1)
  assert.equal(ticket.undelivered.length, 1)
  assert.deepEqual(ticket.mandate, originalMandate)
  const triggerText = store.triggers.get(receipt.triggerId)!.text
  assert.match(triggerText, /a\.ts:1 — Use constant name/)
  assert.match(triggerText, /b\.ts:1 — Keep exported type/)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM domain_effect WHERE payload LIKE '%\"deliver\"%' AND state='pending'").get()!.n, 1)

  // Visible in chat-events
  const chatEvents: any[] = (await h.command('chat-events', { after: 0 })) as any[]
  assert.ok(chatEvents.some((e) => e.id === receipt.triggerId && e.ticket === ticketId && e.kind === 'user'))

  // Modify workspace and replay same id + payload -> idempotent return without duplicate input
  writeFileSync(join(ws.directory, 'a.ts'), 'export const a = 99\n')
  const replay: any = await h.command('review-submit', payload)
  assert.deepEqual(replay, receipt)
  assert.equal(store.tickets.get(ticketId)!.inputs.length, 1)

  // Reuse same id with changed payload -> rejected
  await assert.rejects(
    h.command('review-submit', {
      ...payload,
      comments: [{ path: 'a.ts', startLine: 1, comment: 'Tampered payload' }],
    }),
    /Idempotency key conflict/,
  )
})

test('review-submit rejects drifted baseTree in strict mode without saving, and accepts force-with-context', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rev-drift-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { h, ticketId, ws } = await setupTicketWithWorktree(root)
  t.after(() => h.close())

  const initial: any = await h.command('ticket-changes', { ticket: ticketId })
  writeFileSync(join(ws.directory, 'a.ts'), 'export const a = 100\n')
  const latest: any = await h.command('ticket-changes', { ticket: ticketId })
  assert.notEqual(latest.baseTree, initial.baseTree)

  const conflict: any = await h.command('review-submit', {
    repo: 'org/demo',
    id: 'rev-strict-1',
    ticket: ticketId,
    baseTree: initial.baseTree,
    strategy: 'strict',
    comments: [{ path: 'a.ts', startLine: 1, comment: 'Old tree comment' }],
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.code, 'BASE_TREE_CONFLICT')
  assert.equal(conflict.currentBaseTree, latest.baseTree)
  assert.equal(h.domain.store.tickets.get(ticketId)!.inputs.length, 0)
  assert.equal(h.domain.db.prepare('SELECT COUNT(*) AS n FROM review_submissions').get()!.n, 0)

  // Same key can now succeed once strategy='force-with-context' is explicitly selected (or with fresh key)
  const forced: any = await h.command('review-submit', {
    repo: 'org/demo',
    id: 'rev-strict-1',
    ticket: ticketId,
    baseTree: initial.baseTree,
    strategy: 'force-with-context',
    comments: [{ path: 'a.ts', startLine: 1, comment: 'Apply relative to initial tree' }],
  })
  assert.equal(forced.ok, true)
  assert.equal(forced.status, 'queued')
  const text = h.domain.store.triggers.get(forced.triggerId)!.text
  assert.match(text, new RegExp(`reviewedBaseTree=${initial.baseTree}`))
  assert.match(text, new RegExp(`currentBaseTree=${latest.baseTree}`))
  assert.match(text, /strategy=force-with-context/)
})

test('review-submit preserves manual pause without waking worker, then delivers upon explicit resume', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rev-pause-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { h, ticketId } = await setupTicketWithWorktree(root)
  t.after(() => h.close())
  const { db, store } = h.domain

  const changes: any = await h.command('ticket-changes', { ticket: ticketId })
  await h.command('pause', { ticket: ticketId })
  assert.equal(h.supervision.isPaused(ticketId), true)

  const res: any = await h.command('review-submit', {
    repo: 'org/demo',
    id: 'rev-paused-1',
    ticket: ticketId,
    baseTree: changes.baseTree,
    comments: [{ path: 'a.ts', startLine: 1, comment: 'Save while paused' }],
  })
  assert.equal(res.ok, true)
  assert.equal(res.status, 'paused')
  assert.equal(h.supervision.isPaused(ticketId), true)
  assert.equal(store.tickets.get(ticketId)!.undelivered.length, 1)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM domain_effect WHERE payload LIKE '%\"deliver\"%'").get()!.n, 0)

  await h.command('resume', { ticket: ticketId })
  assert.equal(h.supervision.isPaused(ticketId), false)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM domain_effect WHERE payload LIKE '%\"deliver\"%'").get()!.n, 1)
})

test('review-submit rejects ended tickets and invalid payloads', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rev-end-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { h, ticketId } = await setupTicketWithWorktree(root)
  t.after(() => h.close())

  const changes: any = await h.command('ticket-changes', { ticket: ticketId })
  await assert.rejects(
    h.command('review-submit', {
      repo: 'org/other',
      id: 'rev-bad-repo',
      ticket: ticketId,
      baseTree: changes.baseTree,
      comments: [{ path: 'a.ts', startLine: 1, comment: 'x' }],
    }),
    /repository/i,
  )
  await assert.rejects(
    h.command('review-submit', {
      repo: 'org/demo',
      id: 'rev-empty',
      ticket: ticketId,
      baseTree: changes.baseTree,
      comments: [],
    }),
    /non-empty comments/,
  )

  h.domain.engine.stopTicket(ticketId, 'stopped by human')
  await assert.rejects(
    h.command('review-submit', {
      repo: 'org/demo',
      id: 'rev-ended',
      ticket: ticketId,
      baseTree: changes.baseTree,
      comments: [{ path: 'a.ts', startLine: 1, comment: 'too late' }],
    }),
    /ended/i,
  )
})
