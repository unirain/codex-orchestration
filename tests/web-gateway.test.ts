import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { instanceDir, loadConfig } from '../src/host/config.ts'
import { connectOrStartHost } from '../src/host/launch.ts'
import { privateDir, serve } from '../src/host/server.ts'
import { createWebGateway, CSP_POLICY } from '../src/web/gateway.ts'

const execFileAsync = promisify(execFile)

function writeRepoConfig(file: string, repo: string, repoDir: string) {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv: 'GW_TEST_MODEL_KEY',
      provider: 'openai',
    }),
    { mode: 0o600 },
  )
}

function rawHttp(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c as Buffer))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function authenticate(url: string, launchToken: string) {
  const res = await fetch(url + '/auth/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: launchToken }),
  })
  assert.equal(res.status, 200)
  const setCookie = res.headers.get('set-cookie') ?? ''
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Strict/)
  assert.match(setCookie, /Path=\//)
  const cookie = setCookie.split(';')[0]
  const json = (await res.json()) as { ok: boolean; csrfToken: string }
  assert.equal(json.ok, true)
  return { cookie, csrfToken: json.csrfToken }
}

test('Web Gateway enforces Host, Origin, single-use token, Cookie+CSRF, CSP, and zero Bearer leakage', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-sec-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo-sec')
  const distDir = join(root, 'dist')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(distDir, { recursive: true })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>workbench-ui</body></html>')

  const cfgFile = join(cfgDir, '01-sec.json')
  writeRepoConfig(cfgFile, 'org/sec-demo', repoDir)
  const cfg = loadConfig(cfgFile)
  const ep = await connectOrStartHost(cfg, cfgFile)
  t.after(async () => {
    await fetch(ep.url + '/stop', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + ep.key, 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => {})
  })

  const gw = await createWebGateway({ configPath: cfgDir, distDir })
  t.after(() => gw.close())

  // 1. Static HTML & CSP check, zero Bearer key leakage
  const htmlRes = await fetch(gw.url + '/')
  assert.equal(htmlRes.status, 200)
  assert.equal(htmlRes.headers.get('content-security-policy'), CSP_POLICY)
  const htmlBody = await htmlRes.text()
  assert.match(htmlBody, /workbench-ui/)
  assert.equal(htmlBody.includes(ep.key), false)

  // Path traversal blocked
  const trav = await rawHttp(gw.port, 'GET', '/../../etc/passwd', { host: `127.0.0.1:${gw.port}` })
  assert.equal(trav.status, 403)
  const travEncoded = await rawHttp(gw.port, 'GET', '/..%2F..%2Fetc%2Fpasswd', { host: `127.0.0.1:${gw.port}` })
  assert.equal(travEncoded.status, 403)

  // 2. DNS Rebinding / invalid Host rejected with 403
  const badHost = await rawHttp(gw.port, 'GET', '/api/v1/repos', { host: `evil.com:${gw.port}` })
  assert.equal(badHost.status, 403)
  assert.equal(JSON.parse(badHost.body).code, 'INVALID_HOST')

  // 3. Unauthenticated /api/v1 fails with 401
  const unauth = await fetch(gw.url + '/api/v1/repos')
  assert.equal(unauth.status, 401)
  assert.equal((await unauth.json()).code, 'UNAUTHORIZED')

  // 4. Launch token exchange succeeds once, replay fails with 401
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)
  const replay = await fetch(gw.url + '/auth/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: gw.launchToken }),
  })
  assert.equal(replay.status, 401)
  assert.equal((await replay.json()).code, 'INVALID_TOKEN')

  // 5. Cross-site Origin and Sec-Fetch-Site rejected on POST and SSE
  const crossOrigin = await fetch(gw.url + '/api/v1/repos/org__sec-demo/say', {
    method: 'POST',
    headers: {
      cookie,
      'x-csrf-token': csrfToken,
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ repository: 'org/sec-demo', id: 'm1', text: 'hi' }),
  })
  assert.equal(crossOrigin.status, 403)
  assert.equal((await crossOrigin.json()).code, 'FORBIDDEN_ORIGIN')

  const crossStream = await fetch(gw.url + '/api/v1/stream', {
    headers: { cookie, 'sec-fetch-site': 'cross-site' },
  })
  assert.equal(crossStream.status, 403)
  assert.equal((await crossStream.json()).code, 'FORBIDDEN_ORIGIN')

  // 6. Missing or wrong X-CSRF-Token fails with 403
  const noCsrf = await fetch(gw.url + '/api/v1/repos/org__sec-demo/say', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/sec-demo', id: 'm1', text: 'hi' }),
  })
  assert.equal(noCsrf.status, 403)
  assert.equal((await noCsrf.json()).code, 'INVALID_CSRF')

  // 7. Wrong repository in body rejected
  const wrongRepo = await fetch(gw.url + '/api/v1/repos/org__sec-demo/say', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/other', id: 'm1', text: 'hi' }),
  })
  assert.equal(wrongRepo.status, 400)
  assert.equal((await wrongRepo.json()).code, 'REPO_MISMATCH')

  // 8. Grant requires explicit confirmRepository match
  const badGrant = await fetch(gw.url + '/api/v1/repos/org__sec-demo/grant', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/sec-demo', confirmRepository: 'org/wrong' }),
  })
  assert.equal(badGrant.status, 400)

  // 9. Repos & workbench responses never leak single-repo Bearer key
  const reposText = await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).text()
  const wbText = await (
    await fetch(gw.url + '/api/v1/repos/org__sec-demo/workbench', { headers: { cookie } })
  ).text()
  assert.equal(reposText.includes(ep.key), false)
  assert.equal(wbText.includes(ep.key), false)
})

test('Multi-repo pool starts defaultSelected, attaches running, keeps idle stopped, isolates failures, and delivers SSE <1s', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-pool-'))
  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')

  const cfgDir = join(root, 'cfg')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })

  const repoADir = join(root, 'repo-a')
  const repoBDir = join(root, 'repo-b')
  const repoCDir = join(root, 'repo-c')
  mkdirSync(repoADir, { recursive: true })
  mkdirSync(repoBDir, { recursive: true })
  mkdirSync(repoCDir, { recursive: true })

  const fileA = join(cfgDir, '01-a.json')
  const fileB = join(cfgDir, '02-b.json')
  const fileC = join(cfgDir, '03-c.json')
  writeRepoConfig(fileA, 'org/repo-a', repoADir)
  writeRepoConfig(fileB, 'org/repo-b', repoBDir)
  writeRepoConfig(fileC, 'org/repo-c', repoCDir)

  // Pre-start only Repo B before Gateway boots
  const cfgA = loadConfig(fileA)
  const cfgB = loadConfig(fileB)
  const cfgC = loadConfig(fileC)
  const epB = await connectOrStartHost(cfgB, fileB)

  const stopAllDaemons = async () => {
    const { connect } = await import('../src/host/server.ts')
    for (const c of [cfgA, cfgB, cfgC]) {
      const ep = await connect(instanceDir(c), c.repository)
      if (ep) {
        await fetch(ep.url + '/stop', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + ep.key, 'content-type': 'application/json' },
          body: '{}',
        }).catch(() => {})
      }
    }
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    rmSync(root, { recursive: true, force: true })
  }
  t.after(stopAllDaemons)

  const gw = await createWebGateway({ configPath: cfgDir, activePollMs: 150, idlePollMs: 400 })
  t.after(() => gw.close())

  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)
  const reposRes = (await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as {
    repos: Array<{ repoKey: string; repository: string; state: string; defaultSelected: boolean }>
  }
  assert.deepEqual(
    reposRes.repos.map((r) => [r.repository, r.state, r.defaultSelected]),
    [
      ['org/repo-a', 'connected', true],
      ['org/repo-b', 'connected', false],
      ['org/repo-c', 'stopped', false],
    ],
  )

  // Open SSE focused on org__repo-a and verify live event delivery within < 1s
  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__repo-a&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  assert.equal(sseRes.status, 200)
  const reader = sseRes.body!.getReader()
  const decoder = new TextDecoder()
  let sseBuffer = ''
  const readUntil = async (pattern: RegExp, timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs
    while (!pattern.test(sseBuffer)) {
      const rem = deadline - Date.now()
      if (rem <= 0) throw new Error('Timed out waiting for SSE pattern: ' + pattern)
      const chunk = await Promise.race([
        reader.read(),
        delay(rem).then(() => ({ done: true, value: undefined })),
      ])
      if (chunk.value) sseBuffer += decoder.decode(chunk.value, { stream: true })
      else if (chunk.done) break
    }
    assert.match(sseBuffer, pattern)
  }

  await readUntil(/event: repos\.snapshot/, 1000)
  await readUntil(/event: workbench\.update/, 1000)

  // Trigger a mutation on Repo A (grant-check / say) -> chat.events arrives via SSE < 1s
  const sayRes = await fetch(gw.url + '/api/v1/repos/org__repo-a/say', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/repo-a', id: 'msg-sse-1', text: 'hello workbench' }),
  })
  assert.equal(sayRes.status, 200)
  await readUntil(/event: chat\.events[\s\S]*hello workbench/, 1000)

  // Stop Repo B directly -> Repo B transitions to error while Repo A stays healthy
  await fetch(epB.url + '/stop', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + epB.key, 'content-type': 'application/json' },
    body: '{}',
  })
  await delay(100)
  const errB = await fetch(gw.url + '/api/v1/repos/org__repo-b/workbench', { headers: { cookie } })
  assert.equal(errB.status, 503)
  assert.equal((await errB.json()).code, 'HOST_UNAVAILABLE')

  const okA = await fetch(gw.url + '/api/v1/repos/org__repo-a/workbench', { headers: { cookie } })
  assert.equal(okA.status, 200)

  // Explicitly activate Repo C on demand
  const actC = await fetch(gw.url + '/api/v1/repos/org__repo-c/activate', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/repo-c' }),
  })
  assert.equal(actC.status, 200)
  assert.equal((await actC.json()).repo.state, 'connected')
})

test('Pool degrades legacy hosts lacking workbench commands while keeping chat-view/say functional', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-legacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'legacy-repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, 'legacy.json')
  writeRepoConfig(cfgFile, 'org/legacy', repoDir)
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  // Serve a mock legacy host that rejects workbench-* with Unknown operation
  const stopLegacy = await serve(dir, 'org/legacy', async (action, body) => {
    if (action === 'chat-view') {
      return { version: 1, stream: 's1', repo: 'org/legacy', latest: 1, tickets: [], faults: [] }
    }
    if (action === 'status') {
      return { repo: 'org/legacy', tickets: [], messages: [], faults: [], mainTokens: 5, occupied: 0, remoteWrites: false }
    }
    if (action === 'chat-events') {
      return [{ seq: 1, id: 'm1', kind: 'user', text: 'legacy msg' }]
    }
    if (action === 'say') {
      return { trigger: body.id, thread: 'terminal:default' }
    }
    throw new Error('Unknown operation')
  })
  t.after(() => stopLegacy())

  const gw = await createWebGateway({ configPath: cfgDir })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  const repos = (await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as any
  assert.equal(repos.repos[0].state, 'legacy')
  assert.equal(repos.repos[0].legacy, true)
  assert.equal(repos.repos[0].capabilities.workbenchView, false)

  const wb = await fetch(gw.url + '/api/v1/repos/org__legacy/workbench', { headers: { cookie } })
  assert.equal(wb.status, 200)
  const wbJson = (await wb.json()) as any
  assert.equal(wbJson.legacy, true)
  assert.equal(wbJson.tokens.main, 5)

  const act = await fetch(gw.url + '/api/v1/repos/org__legacy/activity', { headers: { cookie } })
  assert.equal(act.status, 422)
  assert.equal((await act.json()).code, 'LEGACY_HOST')

  const say = await fetch(gw.url + '/api/v1/repos/org__legacy/say', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/legacy', id: 'leg-1', text: 'hi legacy' }),
  })
  assert.equal(say.status, 200)
})

test('CLI web stops managed daemons on SIGINT by default, --keep-daemons preserves them, and stop-all cleans up', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  const stateRoot = join(root, 'state')
  process.env.ORCH_STATE_ROOT = stateRoot
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'cli-repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, 'cli.json')
  writeRepoConfig(cfgFile, 'org/cli-demo', repoDir)
  const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const cfg = loadConfig(cfgFile)
  const env = { ...process.env, ORCH_STATE_ROOT: stateRoot }

  const runWebAndSigint = async (extraArgs: string[]) => {
    const child = spawn(
      process.execPath,
      [cliPath, '--config', cfgDir, 'web', '--port', '0', '--no-open', ...extraArgs],
      { env, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    await new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error('CLI web startup timeout: ' + out)), 10_000)
      child.stdout.on('data', (d) => {
        out += d.toString()
        if (/Local Web Workbench: http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{64}/.test(out)) {
          clearTimeout(timer)
          resolveReady()
        }
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        rejectReady(new Error('CLI web exited prematurely with ' + code))
      })
    })
    child.kill('SIGINT')
    const exitCode = await new Promise<number | null>((resolveExit) => {
      child.once('exit', (code) => resolveExit(code))
    })
    assert.equal(exitCode, 0)
  }

  // 1. Default managed mode: SIGINT cleanly shuts down the spawned single-repo daemon
  await runWebAndSigint([])
  const { connect } = await import('../src/host/server.ts')
  assert.equal(await connect(instanceDir(cfg), cfg.repository), undefined)

  // 2. --keep-daemons mode: SIGINT leaves daemon running and piped CLI `status` preserves JSON/exit code
  await runWebAndSigint(['--keep-daemons'])
  const { stdout } = await execFileAsync(process.execPath, [cliPath, '--config', cfgFile, 'status'], { env })
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.repo, 'org/cli-demo')

  // 3. `stop-all` stops all discovered running daemons cleanly
  const { stdout: stopAllOut } = await execFileAsync(
    process.execPath,
    [cliPath, '--config', cfgDir, 'stop-all'],
    { env },
  )
  const stopAllParsed = JSON.parse(stopAllOut)
  assert.deepEqual(stopAllParsed.stopped, ['org/cli-demo'])
  assert.equal(await connect(instanceDir(cfg), cfg.repository), undefined)
})

test('Gateway stop/restart endpoints and stale-code auto-restart manage daemon freshness safely', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-lifecycle-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  const stateRoot = join(root, 'state')
  process.env.ORCH_STATE_ROOT = stateRoot
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, 'demo.json')
  writeRepoConfig(cfgFile, 'org/life-demo', repoDir)
  const cfg = loadConfig(cfgFile)

  // Pre-start an idle daemon with an outdated code stamp
  const oldEp = await connectOrStartHost(cfg, cfgFile, {
    env: { ...process.env, ORCH_STATE_ROOT: stateRoot, ORCH_CODE_STAMP: 'stale-v1' },
  })
  const oldViewRes = await fetch(oldEp.url + '/workbench-view', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + oldEp.key, 'content-type': 'application/json' },
    body: '{}',
  })
  const oldView = (await oldViewRes.json()) as { instanceId: string; codeStamp?: string }
  assert.equal(oldView.codeStamp, 'stale-v1')

  // Gateway starts in managed mode expecting fresh code -> auto-restarts idle stale daemon
  const gw = await createWebGateway({
    configPath: cfgDir,
    launchOptions: { env: { ...process.env, ORCH_STATE_ROOT: stateRoot, ORCH_CODE_STAMP: 'fresh-v2' } },
    codeStamp: () => 'fresh-v2',
  })
  t.after(() => gw.close())

  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)
  const repos1 = (await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as {
    repos: Array<{ repoKey: string; state: string; instanceId: string | null; staleCode?: boolean }>
  }
  assert.equal(repos1.repos[0].state, 'connected')
  assert.notEqual(repos1.repos[0].instanceId, oldView.instanceId)
  assert.ok(!repos1.repos[0].staleCode)

  // Explicit POST /restart replaces daemon with a new instanceId
  const prevInst = repos1.repos[0].instanceId
  const restartRes = await fetch(gw.url + '/api/v1/repos/org__life-demo/restart', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/life-demo' }),
  })
  assert.equal(restartRes.status, 200)
  const restarted = (await restartRes.json()) as { repo: { state: string; instanceId: string } }
  assert.equal(restarted.repo.state, 'connected')
  assert.notEqual(restarted.repo.instanceId, prevInst)

  // Explicit POST /stop stops daemon and transitions repo to stopped
  const stopRes = await fetch(gw.url + '/api/v1/repos/org__life-demo/stop', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/life-demo' }),
  })
  assert.equal(stopRes.status, 200)
  const stopped = (await stopRes.json()) as { repo: { state: string; instanceId: string | null } }
  assert.equal(stopped.repo.state, 'stopped')
  assert.equal(stopped.repo.instanceId, null)
})

test('src/web/* modules remain Provider-agnostic (IMP-005)', () => {
  for (const rel of ['../src/web/auth.ts', '../src/web/pool.ts', '../src/web/gateway.ts']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /codexErrorInfo|app-server|outputDelta|patchUpdated|summaryTextDelta|turnId|itemId|threadId/i)
  }
})
