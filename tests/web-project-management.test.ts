import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWebGateway } from '../src/web/gateway.ts'
import { parseGitRemoteRepository } from '../src/web/project.ts'

async function exchangeAuth(baseUrl: string, token: string): Promise<{ cookie: string; csrf: string }> {
  const res = await fetch(`${baseUrl}/auth/exchange`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: baseUrl,
    },
    body: JSON.stringify({ token }),
  })
  assert.equal(res.status, 200)
  const setCookie = res.headers.get('set-cookie') ?? ''
  const cookie = setCookie.split(';')[0]
  const data = (await res.json()) as { csrfToken: string }
  return { cookie, csrf: data.csrfToken }
}

test('parseGitRemoteRepository parses SSH and HTTPS remotes without leaking credentials', () => {
  assert.equal(parseGitRemoteRepository('git@github.com:unirain/codex-orchestration.git'), 'unirain/codex-orchestration')
  assert.equal(parseGitRemoteRepository('https://github.com/org/my-app.git'), 'org/my-app')
  assert.equal(parseGitRemoteRepository('https://user:ghp_secret123@github.com/org/private-repo.git'), 'org/private-repo')
  assert.equal(parseGitRemoteRepository('not a url'), null)
})

test('Gateway project onboarding: probe, pick-directory, 0600 atomic save, hot SSE reload, and safe remove', async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'orch-web-proj-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  const reposDir = join(work, 'repos')
  mkdirSync(reposDir, { mode: 0o700 })
  chmodSync(reposDir, 0o700)

  // Create a real local git repository with an origin remote
  const gitRepoDir = join(work, 'demo-repo')
  mkdirSync(gitRepoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: gitRepoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test Author'], { cwd: gitRepoDir, stdio: 'ignore' })
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/demo-repo.git'], { cwd: gitRepoDir, stdio: 'ignore' })
  writeFileSync(join(gitRepoDir, 'README.md'), '# keep me safe\n')

  // Create a fake codex executable
  const fakeCodex = join(work, 'fake-codex')
  writeFileSync(fakeCodex, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

  const prevOpenAi = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-super-secret-value-never-expose'
  t.after(() => {
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevOpenAi
  })

  const gw = await createWebGateway({
    configPath: reposDir,
    autoStartDefault: false,
    pickDirectory: async () => ({ supported: true, cancelled: false, path: gitRepoDir }),
  })
  t.after(() => gw.close())

  const { cookie, csrf } = await exchangeAuth(gw.url, gw.launchToken)

  // 1. Starts empty with canManageBindings=true, and /api/v1/session rehydrates CSRF after reload
  const sessionRes = await fetch(`${gw.url}/api/v1/session`, {
    headers: { cookie, 'sec-fetch-site': 'same-origin' },
  })
  assert.equal(sessionRes.status, 200)
  const sessionData = (await sessionRes.json()) as { ok: boolean; csrfToken: string }
  assert.equal(sessionData.ok, true)
  assert.equal(sessionData.csrfToken, csrf)

  // Cross-site /api/v1/session is rejected
  const crossSiteSession = await fetch(`${gw.url}/api/v1/session`, {
    headers: { cookie, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
  })
  assert.equal(crossSiteSession.status, 403)

  const list0Res = await fetch(`${gw.url}/api/v1/repos`, { headers: { cookie } })
  assert.equal(list0Res.status, 200)
  assert.equal(list0Res.headers.get('x-csrf-token'), csrf)
  const list0 = (await list0Res.json()) as { repos: unknown[]; canManageBindings: boolean }
  assert.equal(list0.repos.length, 0)
  assert.equal(list0.canManageBindings, true)

  // 2. CSRF protection enforced on all new POST routes
  const noCsrf = await fetch(`${gw.url}/api/v1/repos/probe`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'content-type': 'application/json' },
    body: JSON.stringify({ repoDir: gitRepoDir }),
  })
  assert.equal(noCsrf.status, 403)

  // 3. Pick directory endpoint works through injectable picker
  const pickRes = await fetch(`${gw.url}/api/v1/system/pick-directory`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(pickRes.status, 200)
  const pickBody = (await pickRes.json()) as { supported: boolean; path: string }
  assert.equal(pickBody.supported, true)
  assert.equal(pickBody.path, gitRepoDir)

  // 4. Probe detects git remote, branch, env hint boolean WITHOUT leaking secret value
  const probeRes = await fetch(`${gw.url}/api/v1/repos/probe`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ repoDir: gitRepoDir }),
  })
  assert.equal(probeRes.status, 200)
  const probeRaw = await probeRes.text()
  assert.ok(!probeRaw.includes('sk-super-secret-value-never-expose'), 'Secret value must never leak in probe response')
  const probeData = JSON.parse(probeRaw) as {
    defaults: { canManageBindings: boolean; envHints: Array<{ name: string; configured: boolean }> }
    probe: { valid: boolean; isGitRepo: boolean; suggestedRepository: string; currentBranch: string; alreadyBound: boolean }
  }
  assert.equal(probeData.defaults.canManageBindings, true)
  assert.equal(probeData.probe.valid, true)
  assert.equal(probeData.probe.isGitRepo, true)
  assert.equal(probeData.probe.suggestedRepository, 'acme/demo-repo')
  assert.equal(probeData.probe.currentBranch, 'main')
  assert.equal(probeData.probe.alreadyBound, false)
  assert.equal(probeData.defaults.envHints.find((h) => h.name === 'OPENAI_API_KEY')?.configured, true)

  // Subscribe SSE before adding repo to verify hot broadcast
  const sseAbort = new AbortController()
  const sseRes = await fetch(`${gw.url}/api/v1/stream`, {
    headers: { cookie, origin: gw.url },
    signal: sseAbort.signal,
  })
  assert.equal(sseRes.status, 200)
  const reader = sseRes.body!.getReader()
  const decoder = new TextDecoder()
  let sseLog = ''
  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        sseLog += decoder.decode(value, { stream: true })
      }
    } catch {
      /* aborted */
    }
  })()
  t.after(async () => {
    sseAbort.abort()
    await pump
  })

  // 5. Add repository -> writes 0600 file and hot-reloads into pool + SSE
  const createRes = await fetch(`${gw.url}/api/v1/repos`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'acme/demo-repo',
      repoDir: gitRepoDir,
      actor: 'Test Author',
      image: 'orch-local/codex-node:0.171.0',
      codex: fakeCodex,
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
      prepare: { kind: 'git' },
    }),
  })
  assert.equal(createRes.status, 201)
  const created = (await createRes.json()) as { repo: { repoKey: string; repository: string; state: string }; repos: Array<{ repoKey: string }> }
  assert.equal(created.repo.repository, 'acme/demo-repo')
  assert.equal(created.repo.repoKey, 'acme__demo-repo')
  assert.equal(created.repos.length, 1)

  const writtenFile = join(reposDir, 'acme-demo-repo.json')
  assert.ok(existsSync(writtenFile))
  assert.equal(statSync(writtenFile).mode & 0o777, 0o600)

  // Wait briefly for SSE repos.snapshot containing the new repo
  const deadline = Date.now() + 1500
  while (!sseLog.includes('acme/demo-repo') && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.ok(sseLog.includes('acme/demo-repo'), 'Expected SSE repos.snapshot to broadcast new project')

  // 6. Duplicate repository rejected with 409 REPO_ALREADY_EXISTS
  const dupRes = await fetch(`${gw.url}/api/v1/repos`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'acme/demo-repo',
      repoDir: gitRepoDir,
      actor: 'Test Author',
      image: 'orch-local/codex-node:0.171.0',
      codex: fakeCodex,
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
    }),
  })
  assert.equal(dupRes.status, 409)
  const dupBody = (await dupRes.json()) as { code: string }
  assert.equal(dupBody.code, 'REPO_ALREADY_EXISTS')

  // 7. Remove binding requires matching confirmRepository, deletes ONLY JSON file and keeps code intact
  const badRemove = await fetch(`${gw.url}/api/v1/repos/acme__demo-repo/remove`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'acme/demo-repo', confirmRepository: 'wrong/repo' }),
  })
  assert.equal(badRemove.status, 400)
  assert.ok(existsSync(writtenFile))

  const removeRes = await fetch(`${gw.url}/api/v1/repos/acme__demo-repo/remove`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'acme/demo-repo', confirmRepository: 'acme/demo-repo' }),
  })
  assert.equal(removeRes.status, 200)
  const removed = (await removeRes.json()) as { removed: string; repos: unknown[] }
  assert.equal(removed.removed, 'acme/demo-repo')
  assert.equal(removed.repos.length, 0)
  assert.equal(existsSync(writtenFile), false)
  assert.ok(existsSync(join(gitRepoDir, 'README.md')), 'Project source code must never be deleted')
})

test('Single-file --config mode marks canManageBindings=false and refuses POST /api/v1/repos', async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'orch-web-single-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  chmodSync(work, 0o700)

  const repoDir = join(work, 'repo-a')
  mkdirSync(repoDir)
  const fakeCodex = join(work, 'fake-codex')
  writeFileSync(fakeCodex, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const singleFile = join(work, 'binding.json')
  writeFileSync(
    singleFile,
    JSON.stringify({
      repository: 'org/single',
      repoDir,
      actor: 'me',
      image: 'img:1',
      codex: fakeCodex,
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
    }),
    { mode: 0o600 },
  )

  const gw = await createWebGateway({ configPath: singleFile, autoStartDefault: false })
  t.after(() => gw.close())
  const { cookie, csrf } = await exchangeAuth(gw.url, gw.launchToken)

  const listRes = await fetch(`${gw.url}/api/v1/repos`, { headers: { cookie } })
  const listData = (await listRes.json()) as { canManageBindings: boolean; manageDisabledReason?: string }
  assert.equal(listData.canManageBindings, false)
  assert.ok(listData.manageDisabledReason)

  const addRes = await fetch(`${gw.url}/api/v1/repos`, {
    method: 'POST',
    headers: { cookie, origin: gw.url, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/second',
      repoDir,
      actor: 'me',
      image: 'img:1',
      codex: fakeCodex,
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
    }),
  })
  assert.equal(addRes.status, 409)
  const errBody = (await addRes.json()) as { code: string }
  assert.equal(errBody.code, 'CONFIG_READONLY')

  // Verify src/web/project.ts stays Provider-agnostic (IMP-005)
  const src = readFileSync(new URL('../src/web/project.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /codexErrorInfo|app-server|outputDelta|patchUpdated|summaryTextDelta|turnId|itemId|threadId/i)
})
