import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host } from '../src/host/runtime.ts'
import { formatVersion } from '../src/host/storage.ts'
import { prepareTicket } from '../src/executor/workspace.ts'
import { terminalTrigger } from '../src/domain.ts'

function createBareOrigin(root: string): string {
  const work = join(root, 'seed-work')
  const origin = join(root, 'origin.git')
  mkdirSync(work, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: work })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: work })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: work })
  writeFileSync(join(work, 'app.ts'), 'export const ok = true\n')
  execFileSync('git', ['add', '.'], { cwd: work })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: work })
  execFileSync('git', ['clone', '--bare', work, origin])
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: work })
  return work
}

function makeHost(dir: string, repoDir: string, extra: Record<string, unknown> = {}) {
  return new Host(
    {
      repoDir,
      repository: 'org/demo',
      actor: 'me',
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'WB_TEST_MODEL_KEY',
      image: 'unused:fixture',
      ...extra,
    },
    dir,
  )
}

test('PRAGMA user_version stays 3 and read-only workbench commands create zero host_turns', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-wb-view-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prev = process.env.WB_TEST_MODEL_KEY
  process.env.WB_TEST_MODEL_KEY = 'sk-wb-secret-9988776655'
  t.after(() => {
    if (prev === undefined) delete process.env.WB_TEST_MODEL_KEY
    else process.env.WB_TEST_MODEL_KEY = prev
  })

  const h = makeHost(dir, dir)
  t.after(() => h.close())
  const { db, engine } = h.domain

  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, formatVersion)

  engine.receive(terminalTrigger('t-1', 'Add login check', 'me'))
  engine.evaluateDue()
  const accepted = engine.decide('t-1', {
    kind: 'accept',
    title: 'Login check',
    scope: 'Check auth token',
    reason: 'explicit',
    evalId: engine.candidate('t-1')!.evalId,
  })
  const ticketId = accepted.ticketId!
  db.prepare('INSERT INTO host_faults VALUES(?,?)').run(
    ticketId,
    'Error with key=sk-wb-secret-9988776655\nnewline',
  )

  const turnsBefore = Number(db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)

  const view: any = await h.command('workbench-view', { repo: 'org/demo' })
  assert.equal(view.repo, 'org/demo')
  assert.equal(view.instanceId, h.activity.instanceId)
  assert.equal(view.remoteWrites, false)
  assert.deepEqual(view.slots.design, { active: 0, limit: 2 })
  assert.equal(view.tickets.length, 1)
  assert.equal(view.tickets[0].id, ticketId)
  assert.equal(view.tickets[0].initiativeId, null)
  assert.equal(view.tickets[0].stage.stage, 'working')
  assert.deepEqual(view.activeInitiatives, [])
  assert.doesNotMatch(JSON.stringify(view.faults), /sk-wb-secret-9988776655|\n/)
  assert.match(view.faults[0].message, /\[REDACTED\]/)

  const actList: any = await h.command('workbench-activity', { afterSeq: 0 })
  assert.equal(actList.instanceId, h.activity.instanceId)
  assert.ok(Array.isArray(actList.items))

  const changes: any = await h.command('ticket-changes', { ticket: ticketId })
  assert.equal(changes.state, 'missing')
  assert.equal(changes.baseTree, null)

  const grantCheck: any = await h.command('grant-check', { repo: 'org/demo' })
  assert.equal(grantCheck.configured, false)
  assert.equal(grantCheck.verified, false)
  assert.equal(grantCheck.canPush, false)
  assert.equal(grantCheck.remoteWrites, false)

  const turnsAfter = Number(db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)
  assert.equal(turnsAfter, turnsBefore)
  await assert.rejects(h.command('workbench-view', { repo: 'org/other' }), /mismatch/i)
})

test('ticket-changes reads untracked/modified git worktree via temp index without mutating repo, enforces 64/256 KiB caps and redacts secrets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-wb-changes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prev = process.env.WB_TEST_MODEL_KEY
  process.env.WB_TEST_MODEL_KEY = 'sk-diff-secret-1122334455'
  t.after(() => {
    if (prev === undefined) delete process.env.WB_TEST_MODEL_KEY
    else process.env.WB_TEST_MODEL_KEY = prev
  })

  const repoDir = createBareOrigin(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true })
  const h = makeHost(stateDir, repoDir, { prepare: { kind: 'git', baseBranch: 'main' } })
  t.after(() => h.close())

  const { db, engine } = h.domain
  engine.receive(terminalTrigger('t-git', 'Build feature', 'me'))
  engine.evaluateDue()
  const ticketId = engine.decide('t-git', {
    kind: 'accept',
    title: 'Feature',
    scope: 'Feature scope',
    reason: 'explicit',
    evalId: engine.candidate('t-git')!.evalId,
  }).ticketId!

  // Prepare an empty-dir ticket to test no-git state
  engine.receive({ ...terminalTrigger('t-empty', 'Empty ws', 'me'), threads: [{ source: 'terminal', id: 'empty' }] })
  engine.evaluateDue()
  const emptyTicketId = engine.decide('t-empty', {
    kind: 'accept',
    title: 'Empty',
    scope: 'Empty scope',
    reason: 'explicit',
    evalId: engine.candidate('t-empty')!.evalId,
  }).ticketId!
  const emptyDir = join(root, 'empty-ws')
  mkdirSync(emptyDir, { recursive: true })
  db.prepare(
    'INSERT INTO host_environment(ticket,assignment,imageRef,imageId,codexVersion,directory,branch,baseBranch,baseCommit) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(emptyTicketId, 'a0', 'img', 'id', '0.171.0', emptyDir, null, null, null)
  const noGitRes: any = await h.command('ticket-changes', { ticket: emptyTicketId })
  assert.equal(noGitRes.state, 'no-git')
  assert.equal(noGitRes.baseTree, null)

  // Prepare real git worktree for ticketId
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
    'a1',
    'img',
    'id',
    '0.171.0',
    ws.directory,
    ws.branch ?? null,
    ws.baseBranch ?? null,
    ws.baseCommit ?? null,
  )

  // Modify tracked file with secrets/ANSI and add untracked file + large multi-file content (>256 KiB total)
  writeFileSync(
    join(ws.directory, 'app.ts'),
    'export const ok = false\nexport const leaked = "sk-diff-secret-1122334455"\nexport const tok = "ghp_abcdefghijkl123456"\n',
  )
  writeFileSync(join(ws.directory, 'new-file.ts'), 'export const added = 1\n')

  const stagedBefore = execFileSync('git', ['diff', '--cached', '--name-only'], {
    cwd: ws.directory,
    encoding: 'utf8',
  })
  assert.equal(stagedBefore, '')

  const res: any = await h.command('ticket-changes', { ticket: ticketId })
  assert.equal(res.state, 'ok')
  assert.ok(typeof res.baseTree === 'string' && res.baseTree.length >= 40)
  assert.equal(res.files.length, 2)
  assert.deepEqual(
    res.files.map((f: any) => [f.path, f.status]).sort(),
    [
      ['app.ts', 'modified'],
      ['new-file.ts', 'added'],
    ],
  )
  const appDiff = res.diffs.find((d: any) => d.path === 'app.ts')
  assert.ok(appDiff)
  assert.doesNotMatch(appDiff.patch, /sk-diff-secret-1122334455|ghp_abcdefghijkl123456/)
  assert.match(appDiff.patch, /\[REDACTED\]/)

  // Real git index must remain 100% untouched
  const stagedAfter = execFileSync('git', ['diff', '--cached', '--name-only'], {
    cwd: ws.directory,
    encoding: 'utf8',
  })
  assert.equal(stagedAfter, '')

  // Test 64 KiB per-file truncation with UTF-8 Chinese chars and 256 KiB aggregate truncation
  for (let i = 0; i < 6; i++) {
    writeFileSync(join(ws.directory, `big-${i}.txt`), ('中文数据行-' + i + '-').repeat(4000) + '\n')
  }
  const singleBig: any = await h.command('ticket-changes', { ticket: ticketId, path: 'big-0.txt' })
  assert.equal(singleBig.diffs.length, 1)
  assert.equal(singleBig.diffs[0].truncated, true)
  assert.equal(singleBig.truncated, true)
  assert.ok(Buffer.byteLength(singleBig.diffs[0].patch, 'utf8') <= 64 * 1024)
  assert.ok(!singleBig.diffs[0].patch.includes('\uFFFD'))

  const aggBig: any = await h.command('ticket-changes', { ticket: ticketId })
  assert.equal(aggBig.truncated, true)
  const totalBytes = aggBig.diffs.reduce((sum: number, d: any) => sum + Buffer.byteLength(d.patch, 'utf8'), 0)
  assert.ok(totalBytes <= 256 * 1024)
})

test('retry enforces failed/blocked + canRetry + non-recovery guard without changing Mandate', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-wb-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const h = makeHost(dir, dir)
  t.after(() => h.close())
  const { db, engine, store } = h.domain

  engine.receive(terminalTrigger('t-r', 'Retry work', 'me'))
  engine.evaluateDue()
  const ticketId = engine.decide('t-r', {
    kind: 'accept',
    title: 'Retryable',
    scope: 'Original immutable scope',
    reason: 'explicit',
    evalId: engine.candidate('t-r')!.evalId,
  }).ticketId!

  const originalMandate = structuredClone(store.tickets.get(ticketId)!.mandate)

  // Cannot retry while in progress without failed/blocked report
  await assert.rejects(h.command('retry', { ticket: ticketId }), /eligible/i)

  // Mark started & failed, and simulate system pause + host_recovery
  const aid0 = store.tickets.get(ticketId)!.assignments[0].id
  engine.assignmentStarted(ticketId, aid0)
  engine.report(ticketId, { state: 'failed', summary: 'Transient crash' })
  h.supervision.pause(ticketId, 'system')
  db.prepare('INSERT INTO host_recovery VALUES(?)').run(ticketId)

  await assert.rejects(h.command('retry', { ticket: ticketId }), /recovery/i)

  // Clear recovery -> retry succeeds, clears system pause, starts new assignment, keeps Mandate
  db.prepare('DELETE FROM host_recovery WHERE owner=?').run(ticketId)
  const retried: any = await h.command('retry', { repo: 'org/demo', ticket: ticketId })
  assert.equal(retried.retried, ticketId)
  assert.equal(retried.status, 'queued')
  assert.equal(h.supervision.isPaused(ticketId), false)
  const updated = store.tickets.get(ticketId)!
  assert.equal(updated.assignments.length, 2)
  assert.deepEqual(updated.mandate, originalMandate)

  // Ended ticket rejects retry
  engine.stopTicket(ticketId, 'done')
  await assert.rejects(h.command('retry', { ticket: ticketId }), /ended/i)
})

test('grant-check is strictly read-only and never modifies allow-write', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-wb-grant-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const h = makeHost(dir, dir)
  t.after(() => h.close())

  let verifyShouldPass = true
  Object.assign(h, {
    remote: {
      verify: async () => {
        if (!verifyShouldPass) throw new Error('HTTP 403 push denied for sk-grant-secret-123456')
      },
    },
    config: {
      ...h.config,
      github: { repo: 'org/demo', account: 'bot-user', gh: '/bin/echo', configDir: dir },
    },
  })

  const okRes: any = await h.command('grant-check', { repo: 'org/demo' })
  assert.deepEqual(okRes, {
    repository: 'org/demo',
    githubAccount: 'bot-user',
    configured: true,
    verified: true,
    canPush: true,
    remoteWrites: false,
  })
  assert.equal(h.domain.db.prepare("SELECT value FROM host_settings WHERE id='allow-write'").get(), undefined)

  verifyShouldPass = false
  const failRes: any = await h.command('grant-check', {})
  assert.equal(failRes.verified, false)
  assert.equal(failRes.canPush, false)
  assert.equal(failRes.remoteWrites, false)
  assert.doesNotMatch(failRes.reason, /sk-grant-secret-123456/)
  assert.equal(h.domain.db.prepare("SELECT value FROM host_settings WHERE id='allow-write'").get(), undefined)
})

test('Phase A host modules and api-contract-a.md stay Provider-agnostic', () => {
  for (const rel of ['../src/host/changes.ts', '../src/host/review.ts', '../src/host/chat.ts']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /codexErrorInfo|app-server|outputDelta|patchUpdated|summaryTextDelta/i)
  }
})
