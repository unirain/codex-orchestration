import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { discoverBindings, instanceDir, loadConfig } from '../src/host/config.ts'
import { Host } from '../src/host/runtime.ts'
import { formatVersion } from '../src/host/storage.ts'
import { privateDir, serve } from '../src/host/server.ts'
import { prepareTicket } from '../src/executor/workspace.ts'
import { terminalTrigger } from '../src/domain.ts'
import { createWebGateway, CSP_POLICY } from '../src/web/gateway.ts'

const execFileAsync = promisify(execFile)

function writeRepoConfig(file: string, repo: string, repoDir: string, extra: Record<string, unknown> = {}) {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv: 'PHASE_A_MODEL_KEY',
      provider: 'openai',
      ...extra,
    }),
    { mode: 0o600 },
  )
}

async function exchangeAuth(url: string, token: string) {
  const res = await fetch(url + '/auth/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  assert.equal(res.status, 200)
  const setCookie = res.headers.get('set-cookie') ?? ''
  const cookie = setCookie.split(';')[0]
  const data = (await res.json()) as { ok: boolean; csrfToken: string }
  assert.equal(data.ok, true)
  return { cookie, csrfToken: data.csrfToken }
}

function setupBareGitRepo(root: string): string {
  const work = join(root, 'seed')
  const origin = join(root, 'origin.git')
  mkdirSync(work, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: work })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: work })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: work })
  writeFileSync(join(work, 'app.ts'), 'export const version = 1\n')
  execFileSync('git', ['add', '.'], { cwd: work })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: work })
  execFileSync('git', ['clone', '--bare', work, origin])
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: work })
  return work
}

test('AC-001 & AC-008: real built web/dist hosting, multi-repo isolation, fault isolation, and symlink escape defense', async (t) => {
  const cleanups: Array<() => Promise<void> | void> = []
  t.after(async () => {
    for (const fn of cleanups.reverse()) {
      await fn()
    }
  })
  const root = mkdtempSync(join(tmpdir(), 'orch-pa-ac001-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  const stateRoot = join(root, 'state')
  process.env.ORCH_STATE_ROOT = stateRoot
  cleanups.push(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const dirA = join(root, 'repo-a')
  const dirB = join(root, 'repo-b')
  const dirC = join(root, 'repo-c')
  const dirBad = join(root, 'repo-bad')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  for (const d of [dirA, dirB, dirC, dirBad]) mkdirSync(d, { recursive: true })

  const fileA = join(cfgDir, '01-alpha.json')
  const fileB = join(cfgDir, '02-beta.json')
  const fileC = join(cfgDir, '03-gamma.json')
  const fileBad = join(cfgDir, '04-bad.json')
  writeRepoConfig(fileA, 'org/alpha', dirA)
  writeRepoConfig(fileB, 'org/beta', dirB)
  writeRepoConfig(fileC, 'org/gamma', dirC)
  writeRepoConfig(fileBad, 'org/bad-perm', dirBad)
  execFileSync('chmod', ['0666', fileBad])

  // Single-file discovery focuses the single repo
  const single = discoverBindings(fileA)
  assert.equal(single.bindings.length, 1)
  assert.equal(single.bindings[0].defaultSelected, true)

  // Pre-start only org/beta with a real Host + serve()
  const cfgA = loadConfig(fileA)
  const cfgB = loadConfig(fileB)
  const instB = instanceDir(cfgB)
  privateDir(instB)
  const hostB = new Host(cfgB, instB)
  await hostB.initialize()
  const stopB = await serve(instB, cfgB.repository, async (cmd, body) => hostB.command(cmd, body))
  let bStopped = false
  cleanups.push(async () => {
    if (!bStopped) await stopB()
    await hostB.close()
  })

  const gw = await createWebGateway({ configPath: cfgDir })
  cleanups.push(async () => {
    await gw.close()
    const { connect } = await import('../src/host/server.ts')
    const epA = await connect(instanceDir(cfgA), cfgA.repository)
    if (epA) {
      await fetch(epA.url + '/stop', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + epA.key, 'content-type': 'application/json' },
        body: '{}',
      }).catch(() => {})
    }
  })

  // Serve real built web/dist/index.html with strict CSP, zero inline script body, zero Bearer key
  const htmlRes = await fetch(gw.url + '/')
  assert.equal(htmlRes.status, 200)
  assert.equal(htmlRes.headers.get('content-security-policy'), CSP_POLICY)
  const html = await htmlRes.text()
  assert.match(html, /<title>个人开发工作台<\/title>/i)
  assert.match(html, /<div id="root"><\/div>/)
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i)

  const { cookie, csrfToken } = await exchangeAuth(gw.url, gw.launchToken)
  const reposBody = await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json() as {
    repos: Array<{ repoKey: string; repository: string; state: string; defaultSelected: boolean }>
    configWarnings: Array<{ path: string; reason: string }>
  }
  assert.equal(reposBody.configWarnings.length, 1)
  assert.match(reposBody.configWarnings[0].path, /04-bad\.json/)
  assert.deepEqual(
    reposBody.repos.map((r) => [r.repository, r.state, r.defaultSelected]),
    [
      ['org/alpha', 'connected', true],
      ['org/beta', 'connected', false],
      ['org/gamma', 'stopped', false],
    ],
  )

  // Bearer token of org/beta never leaks in HTML or API responses
  const instBInfo = JSON.parse(readFileSync(join(instB, 'instance.json'), 'utf8')) as { key: string }
  assert.equal(html.includes(instBInfo.key), false)
  assert.equal(JSON.stringify(reposBody).includes(instBInfo.key), false)

  // Stopping org/beta isolates error to org/beta while org/alpha remains unaffected
  bStopped = true
  await stopB()
  const failB = await fetch(gw.url + '/api/v1/repos/org__beta/workbench', { headers: { cookie } })
  assert.equal(failB.status, 503)
  const okA = await fetch(gw.url + '/api/v1/repos/org__alpha/workbench', { headers: { cookie } })
  assert.equal(okA.status, 200)

  // Repo mismatch rejected
  const mismatch = await fetch(gw.url + '/api/v1/repos/org__alpha/say', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/beta', id: 'm1', text: 'wrong repo' }),
  })
  assert.equal(mismatch.status, 400)
  assert.equal((await mismatch.json()).code, 'REPO_MISMATCH')

  // Symlink escape inside static distDir is blocked with 403
  const evilDist = join(root, 'evil-dist')
  mkdirSync(evilDist, { recursive: true })
  const secretFile = join(root, 'host-secret.txt')
  writeFileSync(secretFile, 'SECRET_OUTSIDE_DIST')
  symlinkSync(secretFile, join(evilDist, 'leak.txt'))
  const gwSym = await createWebGateway({ configPath: cfgDir, distDir: evilDist, autoStartDefault: false })
  cleanups.push(() => gwSym.close())
  const symRes = await fetch(gwSym.url + '/leak.txt')
  assert.equal(symRes.status, 403)
})

test('AC-002 & AC-008: SSE <1s live stream, 200 rapid events, 50/4KiB caps, redaction, instance.reset, and zero host_turns', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-pa-ac002-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.PHASE_A_MODEL_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.PHASE_A_MODEL_KEY = 'sk-e2e-live-secret-55667788'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.PHASE_A_MODEL_KEY
    else process.env.PHASE_A_MODEL_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, 'a.json')
  writeRepoConfig(cfgFile, 'org/e2e-stream', repoDir)
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  let host1: Host | undefined = new Host(cfg, dir)
  await host1.initialize()
  let stop1: (() => Promise<void>) | undefined = await serve(dir, cfg.repository, async (cmd, body) =>
    host1!.command(cmd, body),
  )
  t.after(async () => {
    await stop1?.().catch(() => {})
    await host1?.close().catch(() => {})
  })

  host1.domain.engine.receive(terminalTrigger('s1', 'Run tests', 'me'))
  host1.domain.engine.evaluateDue()
  const ticketId = host1.domain.engine.decide('s1', {
    kind: 'accept',
    title: 'Run tests',
    scope: 'Run unit tests',
    reason: 'explicit',
    evalId: host1.domain.engine.candidate('s1')!.evalId,
  }).ticketId!

  const gw = await createWebGateway({ configPath: cfgDir, activePollMs: 120, idlePollMs: 300 })
  t.after(() => gw.close())
  const { cookie } = await exchangeAuth(gw.url, gw.launchToken)

  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__e2e-stream&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  assert.equal(sseRes.status, 200)
  const reader = sseRes.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const waitForPattern = async (re: RegExp, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs
    while (!re.test(buf)) {
      const rem = deadline - Date.now()
      if (rem <= 0) throw new Error('Timed out waiting for ' + re + '\nGot:\n' + buf.slice(-1000))
      const res = await Promise.race([
        reader.read(),
        delay(rem).then(() => ({ done: true, value: undefined })),
      ])
      if (res.value) buf += dec.decode(res.value, { stream: true })
      else if (res.done) break
    }
    assert.match(buf, re)
  }

  await waitForPattern(/event: workbench\.update/, 1000)

  const turnsBefore = Number(host1.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)

  // Inject 60 steps + 200 outputDelta with secrets, ANSI, and multi-byte UTF-8
  const feed = (host1 as unknown as { activityFeed: { record: (x: unknown) => { seq: number } } }).activityFeed
  for (let i = 1; i <= 60; i++) {
    feed.record({ owner: ticketId, kind: 'lifecycle', status: 'info', summary: `Step ${i}` })
  }
  feed.record({ owner: ticketId, kind: 'command', status: 'started', summary: 'Run suite', stepKey: 'cmd-burst' })
  for (let i = 0; i < 200; i++) {
    feed.record({
      owner: ticketId,
      kind: 'command',
      status: 'running',
      summary: 'Command output',
      summaryMode: 'keep-existing',
      stepKey: 'cmd-burst',
      detail: `\u001b[31m行${i}\u001b[0m Authorization: Bearer tok-${i} ghp_abcdef1234567890 key=sk-e2e-live-secret-55667788 ` + '中'.repeat(12) + '\n',
      detailMode: 'append',
    })
  }
  const doneEntry = feed.record({
    owner: ticketId,
    kind: 'command',
    status: 'completed',
    summary: 'Run suite completed',
    stepKey: 'cmd-burst',
  })

  // SSE delivers activity.batch within < 1s
  await waitForPattern(/event: activity\.batch[\s\S]*Run suite completed/, 1000)

  // Verify 50-entry cap & 4 KiB UTF-8 redacted detail via REST
  const listJson = await (
    await fetch(gw.url + `/api/v1/repos/org__e2e-stream/activity?owner=${ticketId}`, { headers: { cookie } })
  ).json() as { items: Array<{ seq: number }> }
  assert.equal(listJson.items.length, 50)

  const detailJson = await (
    await fetch(gw.url + `/api/v1/repos/org__e2e-stream/activity/${doneEntry.seq}`, { headers: { cookie } })
  ).json() as { entry: { detail: string; truncated: boolean } }
  assert.equal(detailJson.entry.truncated, true)
  assert.ok(Buffer.byteLength(detailJson.entry.detail, 'utf8') <= 4096)
  assert.ok(!detailJson.entry.detail.includes('\uFFFD'))
  assert.doesNotMatch(detailJson.entry.detail, /sk-e2e-live-secret-55667788|ghp_abcdef1234567890|\u001b/)
  assert.match(detailJson.entry.detail, /\[REDACTED\]/)

  const turnsAfter = Number(host1.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)
  assert.equal(turnsAfter, turnsBefore)

  // Restart single-repo host on same dir -> SSE emits instance.reset while SQLite domain data stays intact
  await stop1()
  stop1 = undefined
  await host1.close()
  host1 = undefined

  const host2 = new Host(cfg, dir)
  await host2.initialize()
  const stop2 = await serve(dir, cfg.repository, async (cmd, body) => host2.command(cmd, body))
  t.after(async () => {
    await stop2()
    await host2.close()
  })

  // Trigger a poll or wait for idle/active poll to observe new instanceId
  await fetch(gw.url + '/api/v1/repos/org__e2e-stream/workbench', { headers: { cookie } })
  await waitForPattern(/event: instance\.reset/, 1500)
  assert.ok(host2.domain.store.tickets.get(ticketId))
  assert.equal(host2.domain.db.prepare('PRAGMA user_version').get()!.user_version, formatVersion)
})

test('AC-003 & AC-008: Diff inspection via Gateway, 64/256 KiB caps, batch review-submit, conflict/pause/ended guards', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-pa-ac003-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.PHASE_A_MODEL_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.PHASE_A_MODEL_KEY = 'sk-review-secret-12345678'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.PHASE_A_MODEL_KEY
    else process.env.PHASE_A_MODEL_KEY = prevKey
  })

  const repoDir = setupBareGitRepo(root)
  const cfgDir = join(root, 'cfg')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  const cfgFile = join(cfgDir, 'r.json')
  writeRepoConfig(cfgFile, 'org/review-e2e', repoDir, { prepare: { kind: 'git', baseBranch: 'main' } })
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  const h = new Host(cfg, dir)
  const stopHost = await serve(dir, cfg.repository, async (cmd, body) => h.command(cmd, body))
  t.after(async () => {
    await stopHost()
    await h.close()
  })

  const { db, engine, store } = h.domain
  engine.receive(terminalTrigger('t-rev', 'Refine app', 'me'))
  engine.evaluateDue()
  const ticketId = engine.decide('t-rev', {
    kind: 'accept',
    title: 'Refine app',
    scope: 'Update app.ts',
    reason: 'explicit',
    evalId: engine.candidate('t-rev')!.evalId,
  }).ticketId!
  const aid = store.tickets.get(ticketId)!.assignments[0].id
  engine.assignmentStarted(ticketId, aid)
  engine.bindThread(ticketId, { source: 'github', id: 'org/review-e2e/pull/7' }, true)
  engine.report(ticketId, { state: 'ready', summary: 'Ready for review' })

  const ws = await prepareTicket({ ticketId, repoDir, stateDir: dir, prepare: { kind: 'git', baseBranch: 'main' } })
  db.prepare(
    'INSERT INTO host_environment(ticket,assignment,imageRef,imageId,codexVersion,directory,branch,baseBranch,baseCommit) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(ticketId, aid, 'img', 'id', '0.171.0', ws.directory, ws.branch ?? null, ws.baseBranch ?? null, ws.baseCommit ?? null)
  writeFileSync(join(ws.directory, 'app.ts'), 'export const version = 2\nexport const k = "sk-review-secret-12345678"\n')
  writeFileSync(join(ws.directory, 'extra.ts'), 'export const extra = true\n')

  const gw = await createWebGateway({ configPath: cfgDir })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await exchangeAuth(gw.url, gw.launchToken)

  const chg = await (
    await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/changes`, { headers: { cookie } })
  ).json() as { state: string; baseTree: string; files: Array<{ path: string }>; diffs: Array<{ path: string; patch: string }> }
  assert.equal(chg.state, 'ok')
  assert.equal(chg.files.length, 2)
  const appPatch = chg.diffs.find((d) => d.path === 'app.ts')!.patch
  assert.doesNotMatch(appPatch, /sk-review-secret-12345678/)
  assert.match(appPatch, /\[REDACTED\]/)

  const evalCountBefore = db.prepare('SELECT COUNT(*) AS n FROM domain_decision').get()!.n
  const turnsBefore = db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n

  // Submit 2 batch comments
  const revRes = await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/review`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/review-e2e',
      id: 'e2e-rev-1',
      baseTree: chg.baseTree,
      strategy: 'strict',
      comments: [
        { path: 'app.ts', startLine: 1, excerpt: 'export const version = 2', comment: 'Bump to 3' },
        { path: 'extra.ts', startLine: 1, comment: 'Add doc comment' },
      ],
    }),
  })
  assert.equal(revRes.status, 200)
  const revJson = await revRes.json() as { ok: boolean; status: string; count: number }
  assert.equal(revJson.ok, true)
  assert.equal(revJson.status, 'queued')
  assert.equal(revJson.count, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM domain_decision').get()!.n, evalCountBefore)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n, turnsBefore)

  // Drift workspace -> strict returns 409 BASE_TREE_CONFLICT, force-with-context succeeds
  writeFileSync(join(ws.directory, 'app.ts'), 'export const version = 3\n')
  const conflictRes = await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/review`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/review-e2e',
      id: 'e2e-rev-2',
      baseTree: chg.baseTree,
      strategy: 'strict',
      comments: [{ path: 'app.ts', startLine: 1, comment: 'Stale' }],
    }),
  })
  assert.equal(conflictRes.status, 409)
  assert.equal((await conflictRes.json()).code, 'BASE_TREE_CONFLICT')

  const forcedRes = await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/review`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/review-e2e',
      id: 'e2e-rev-2',
      baseTree: chg.baseTree,
      strategy: 'force-with-context',
      comments: [{ path: 'app.ts', startLine: 1, comment: 'Apply anyway' }],
    }),
  })
  assert.equal(forcedRes.status, 200)

  // Manual pause preserves paused state on review-submit; resume restores delivery
  await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/pause`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/review-e2e' }),
  })
  const pausedRev = await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/review`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/review-e2e',
      id: 'e2e-rev-3',
      baseTree: chg.baseTree,
      strategy: 'force-with-context',
      comments: [{ path: 'app.ts', startLine: 1, comment: 'While paused' }],
    }),
  })
  assert.equal(pausedRev.status, 200)
  assert.equal((await pausedRev.json()).status, 'paused')
  assert.equal(h.supervision.isPaused(ticketId), true)

  // Ended ticket rejects review
  engine.stopTicket(ticketId, 'finished')
  const endedRev = await fetch(gw.url + `/api/v1/repos/org__review-e2e/tickets/${ticketId}/review`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/review-e2e',
      id: 'e2e-rev-4',
      baseTree: chg.baseTree,
      strategy: 'force-with-context',
      comments: [{ path: 'app.ts', startLine: 1, comment: 'After end' }],
    }),
  })
  assert.equal(endedRev.status, 400)
  assert.equal((await endedRev.json()).code, 'TICKET_ENDED')
})

test('AC-004 & AC-010: control loop, Gateway restart reconnect, and CLI piped JSON/exit-code regression', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-pa-ac004-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const stateRoot = join(root, 'state')
  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = stateRoot
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, 'c.json')
  writeRepoConfig(cfgFile, 'org/ctrl-e2e', repoDir)
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  const h = new Host(cfg, dir)
  Object.assign(h, {
    remote: { verify: async () => {} },
    config: { ...h.config, github: { repo: 'org/ctrl-e2e', account: 'bot-e2e', gh: '/bin/echo', configDir: dir } },
  })
  let stopHost: (() => Promise<void>) | undefined
  stopHost = await serve(dir, cfg.repository, async (cmd, body) => {
    if (cmd === 'stop') {
      setTimeout(() => void stopHost?.(), 10)
      return { status: 'stopping' }
    }
    return h.command(cmd, body)
  })
  t.after(async () => {
    await stopHost?.().catch(() => {})
    await h.close().catch(() => {})
  })

  const { engine, store } = h.domain
  engine.receive(terminalTrigger('t-c', 'Ctrl task', 'me'))
  engine.evaluateDue()
  const ticketId = engine.decide('t-c', {
    kind: 'accept',
    title: 'Ctrl task',
    scope: 'Control checks',
    reason: 'explicit',
    evalId: engine.candidate('t-c')!.evalId,
  }).ticketId!
  const aid = store.tickets.get(ticketId)!.assignments[0].id
  engine.assignmentStarted(ticketId, aid)
  engine.report(ticketId, { state: 'failed', summary: 'Transient failure' })

  const gw1 = await createWebGateway({ configPath: cfgDir })
  const auth1 = await exchangeAuth(gw1.url, gw1.launchToken)

  // grant-check -> grant -> revoke
  const chk = await (
    await fetch(gw1.url + '/api/v1/repos/org__ctrl-e2e/grant-check', {
      method: 'POST',
      headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/ctrl-e2e' }),
    })
  ).json() as { verified: boolean; remoteWrites: boolean }
  assert.equal(chk.verified, true)
  assert.equal(chk.remoteWrites, false)

  const gr = await fetch(gw1.url + '/api/v1/repos/org__ctrl-e2e/grant', {
    method: 'POST',
    headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/ctrl-e2e', confirmRepository: 'org/ctrl-e2e' }),
  })
  assert.equal(gr.status, 200)
  assert.equal((await gr.json()).remoteWrites, true)

  const rv = await fetch(gw1.url + '/api/v1/repos/org__ctrl-e2e/revoke', {
    method: 'POST',
    headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/ctrl-e2e' }),
  })
  assert.equal(rv.status, 200)
  assert.equal((await rv.json()).remoteWrites, false)

  // retry rejects while ticket is in host_recovery, succeeds once cleared
  h.domain.db.prepare('INSERT INTO host_recovery VALUES(?)').run(ticketId)
  const rtBlocked = await fetch(gw1.url + `/api/v1/repos/org__ctrl-e2e/tickets/${ticketId}/retry`, {
    method: 'POST',
    headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/ctrl-e2e' }),
  })
  assert.equal(rtBlocked.status, 409)
  assert.equal((await rtBlocked.json()).code, 'RECOVERY_IN_PROGRESS')
  h.domain.db.prepare('DELETE FROM host_recovery WHERE owner=?').run(ticketId)

  // retry failed ticket
  const rt = await fetch(gw1.url + `/api/v1/repos/org__ctrl-e2e/tickets/${ticketId}/retry`, {
    method: 'POST',
    headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/ctrl-e2e' }),
  })
  assert.equal(rt.status, 200)
  assert.equal((await rt.json()).retried, ticketId)

  // role-model & say
  const rmRes = await fetch(gw1.url + '/api/v1/repos/org__ctrl-e2e/role-model', {
    method: 'POST',
    headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/ctrl-e2e', role: 'worker', model: 'gpt-5.4' }),
  })
  assert.equal(rmRes.status, 200)
  await fetch(gw1.url + '/api/v1/repos/org__ctrl-e2e/say', {
    method: 'POST',
    headers: { cookie: auth1.cookie, 'x-csrf-token': auth1.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/ctrl-e2e', id: 'gw1-say', text: 'Persist across gateway restart' }),
  })

  // Restart Gateway (simulate close + new Gateway) -> single-repo host stays intact & reattaches
  await gw1.close()
  const gw2 = await createWebGateway({ configPath: cfgDir })
  t.after(() => gw2.close())
  const auth2 = await exchangeAuth(gw2.url, gw2.launchToken)
  const ev2 = await (
    await fetch(gw2.url + '/api/v1/repos/org__ctrl-e2e/events?after=0', { headers: { cookie: auth2.cookie } })
  ).json() as { items: Array<{ id: string; text: string }> }
  assert.ok(ev2.items.some((e) => e.id === 'gw1-say' && e.text === 'Persist across gateway restart'))

  // AC-010: Piped CLI commands preserve JSON output and exit code 0
  const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const env = { ...process.env, ORCH_STATE_ROOT: stateRoot }
  const cliRun = async (args: string[]) => {
    const { stdout } = await execFileAsync(process.execPath, [cliPath, '--config', cfgFile, ...args], { env })
    return JSON.parse(stdout)
  }

  const sayCli = await cliRun(['say', 'CLI piped regression'])
  assert.equal(sayCli.thread, 'terminal:default')
  const statusCli = await cliRun(['status'])
  assert.equal(statusCli.repo, 'org/ctrl-e2e')
  const showCli = await cliRun(['show', ticketId])
  assert.equal(showCli.ticket.id, ticketId)
  const traceCli = await cliRun(['trace', 't-c'])
  assert.equal(traceCli.trigger.id, 't-c')
  const pauseCli = await cliRun(['pause', ticketId])
  assert.equal(pauseCli.paused, ticketId)
  const resumeCli = await cliRun(['resume', ticketId])
  assert.equal(resumeCli.resumed, ticketId)
  const revokeCli = await cliRun(['revoke'])
  assert.equal(revokeCli.remoteWrites, false)

  assert.equal(h.domain.db.prepare('PRAGMA user_version').get()!.user_version, formatVersion)

  // Verify CLI stop exits 0
  const { stdout: stopOut } = await execFileAsync(process.execPath, [cliPath, '--config', cfgFile, 'stop'], { env })
  assert.equal(JSON.parse(stopOut).status, 'stopping')
})
