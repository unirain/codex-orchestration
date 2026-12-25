import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { instanceDir, loadConfig } from '../src/host/config.ts'
import { GitHubBranchError, type CreatedBranch, type Pull, type Remote } from '../src/host/github.ts'
import { computeDocSha256, computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'
import { privateDir, serve } from '../src/host/server.ts'
import { createWebGateway } from '../src/web/gateway.ts'
import {
  DEFAULT_INTEGRATION_BRANCH_TIMEOUT_MS,
  DEFAULT_VERIFY_WAIT_TIMEOUT_MS,
} from '../src/web/pool.ts'

function writeRepoConfig(
  file: string,
  repo: string,
  repoDir: string,
  options: { modelKeyEnv?: string; github?: { repo: string; account: string; gh: string; configDir: string } } = {},
) {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv: options.modelKeyEnv ?? 'GW_MVP2_TEST_KEY',
      provider: 'openai',
      ...(options.github ? { github: options.github } : {}),
    }),
    { mode: 0o600 },
  )
}

function initCleanGitRepo(dir: string): string {
  const gitEnv = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  }
  const run = (args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: gitEnv,
    }).trim()
  run(['init', '-b', 'main'])
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'index.ts'), 'export const ok = true\n')
  run(['add', '.'])
  run(['commit', '-m', 'init'])
  return run(['rev-parse', 'HEAD'])
}

function rawHttp(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c as Buffer))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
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
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
  const json = (await res.json()) as { ok: boolean; csrfToken: string }
  assert.equal(json.ok, true)
  return { cookie, csrfToken: json.csrfToken }
}

function makeSseReader(sseRes: Response) {
  const reader = sseRes.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  return {
    buffer: () => buf,
    async readUntil(pattern: RegExp, timeoutMs = 2500) {
      const deadline = Date.now() + timeoutMs
      while (!pattern.test(buf)) {
        const rem = deadline - Date.now()
        if (rem <= 0) throw new Error(`Timed out waiting for SSE pattern ${pattern}\nBuffer:\n${buf}`)
        const chunk = await Promise.race([
          reader.read(),
          delay(rem).then(() => ({ done: true as const, value: undefined })),
        ])
        if (chunk.value) buf += decoder.decode(chunk.value, { stream: true })
        else if (chunk.done) break
      }
      assert.match(buf, pattern)
    },
  }
}

function makeTaskCard(
  id: string,
  title: string,
  writeFile: string,
  testFile: string,
  baseRevision: string,
  dependsOn = 'None',
  status = 'READY FOR AGENT',
): string {
  return `# Task Plan: ${title}

ID: ${id}
Status: ${status}
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-015
Depends on: ${dependsOn}
Parallel group: wave-${id.toLowerCase()}
Parallelization class: Parallel
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/mvp2-demo
Base revision: ${baseRevision}
Branch: work/${id.toLowerCase()}
Worktree: wt-${id.toLowerCase()}
Expected write set: \`${writeFile}\`, \`${testFile}\`
Protected files/surfaces: \`src/core/*\`
Shared contracts: None
Delegation level: D2
Monitoring level: M2
Supervision units: 1
Overnight-safe: No
Integration target/owner: main / Initiator
Human checkpoint: None

## Objective
${title}.

## Execution Context
MVP-2 Gateway fixture.

## Implementation Boundary
Stay inside expected write set.

## Planned Steps
1. Implement ${title}.

## Tests and Evals
- Commands: \`node --test ${testFile}\`
- Test files to add/update: \`${testFile}\`

## Completion Evidence
All tests pass with 0 failures.

## Stop Conditions
Stop if blocked.

## Risks and Escalation
Escalate to Initiator.

## Required Handoff
Execution report.
`
}

function makeFakeRemote(initialBranches: Record<string, string>) {
  const branches = new Map<string, string>(Object.entries(initialBranches))
  let createCalls = 0
  let verifyCalls = 0
  const remote: Remote = {
    async verify() {
      verifyCalls++
    },
    async head(branch: string) {
      return branches.get(branch) ?? null
    },
    async push() {
      return { commit: '', head: '' }
    },
    async openPull(): Promise<Pull> {
      throw new Error('openPull not expected')
    },
    async readyPull() {},
    async pull(): Promise<Pull | undefined> {
      return undefined
    },
    async createBranch(branch: string, baseCommit: string): Promise<CreatedBranch> {
      createCalls++
      if (branches.has(branch)) {
        throw new GitHubBranchError('BRANCH_ALREADY_EXISTS', `Remote branch already exists: ${branch}`, { branch })
      }
      branches.set(branch, baseCommit)
      return { branch, ref: `refs/heads/${branch}`, commit: baseCommit }
    },
  }
  return {
    remote,
    branches,
    get createCalls() {
      return createCalls
    },
    get verifyCalls() {
      return verifyCalls
    },
  }
}

function makeMvp2WorkbenchView(repo: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    stream: `s-${repo}`,
    repo,
    instanceId: `inst-${repo}`,
    remoteWrites: false,
    githubAccount: 'bot-acct',
    sdlcSource: { source: 'vendor', root: '/vendor', revision: 'abc', available: true, error: null },
    pendingGateCount: 0,
    behindBaseCount: 0,
    slots: {
      worker: { occupied: 0, limit: 4, standardLimit: 3 },
      design: { active: 0, limit: 2 },
      evaluator: { active: 0, limit: 2 },
      researcher: { active: 0, limit: 2 },
      verifier: { active: 0, limit: 1 },
    },
    tokens: {
      main: 0,
      design: 0,
      worker: 0,
      evaluator: 0,
      researcher: 0,
      'verifier-test': 0,
      'verifier-check': 0,
    },
    usageByRole: {
      main: 0,
      design: 0,
      worker: 0,
      evaluator: 0,
      researcher: 0,
      'verifier-test': 0,
      'verifier-check': 0,
    },
    latencyByRole: {
      main: { count: 0, totalDurationMs: 0, avgDurationMs: null },
      design: { count: 0, totalDurationMs: 0, avgDurationMs: null },
      worker: { count: 0, totalDurationMs: 0, avgDurationMs: null },
      evaluator: { count: 0, totalDurationMs: 0, avgDurationMs: null },
      researcher: { count: 0, totalDurationMs: 0, avgDurationMs: null },
      'verifier-test': { count: 0, totalDurationMs: 0, avgDurationMs: null },
      'verifier-check': { count: 0, totalDurationMs: 0, avgDurationMs: null },
    },
    models: {
      main: null,
      design: null,
      worker: null,
      evaluator: null,
      researcher: null,
      'verifier-test': null,
      'verifier-check': null,
    },
    tickets: [],
    activeInitiatives: [],
    latestActivitySeq: 0,
    latestChatSeq: 0,
    faults: [],
    deniedTargets: [],
    ...overrides,
  }
}

test('MVP-2 Gateway enforces Host/Origin/Referer/Sec-Fetch-Site/Cookie/CSRF/repo/idempotency against real Host, guarantees zero-turn GET /verify, proxies revisions/supersede/integration-branch/verify, pushes SSE, and leaks zero secrets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp2-real-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.GW_MVP2_TEST_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.GW_MVP2_TEST_KEY = 'sk-mvp2-secret-token-885522'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.GW_MVP2_TEST_KEY
    else process.env.GW_MVP2_TEST_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  const distDir = join(root, 'dist')
  const ghCfgDir = join(root, 'gh-cfg')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(distDir, { recursive: true })
  mkdirSync(ghCfgDir, { recursive: true, mode: 0o700 })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>mvp2-ui</body></html>')
  const headSha = initCleanGitRepo(repoDir)

  const cfgFile = join(cfgDir, '01-mvp2.json')
  writeRepoConfig(cfgFile, 'org/mvp2-demo', repoDir, {
    github: { repo: 'org/mvp2-demo', account: 'bot-acct', gh: process.execPath, configDir: ghCfgDir },
  })
  const cfg = loadConfig(cfgFile)
  const hostState = instanceDir(cfg)
  privateDir(hostState)

  const fakeRemote = makeFakeRemote({ main: headSha, 'initiative/existing-branch': headSha })
  const host = new Host(cfg, hostState, { remote: fakeRemote.remote })
  const stopHostServer = await serve(hostState, cfg.repository, (action, body) => host.command(action, body))
  t.after(async () => {
    await stopHostServer()
    await host.close()
  })

  const initStore = new InitiativeStore(host.domain.db)
  const init = initStore.create({ title: 'MVP2 Gateway Pipeline', slug: 'mvp2-gw', stage: 'plan' })

  const gw = await createWebGateway({ configPath: cfgDir, distDir, activePollMs: 70, idlePollMs: 220 })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)
  const bearerKey = (JSON.parse(readFileSync(join(hostState, 'instance.json'), 'utf8')) as { key: string }).key

  const seenResponses: string[] = []
  const assertNoSecrets = (text: string) => {
    seenResponses.push(text)
    assert.equal(text.includes(bearerKey), false, 'Host Bearer token leaked in response!')
    assert.equal(text.includes('sk-mvp2-secret-token-885522'), false, 'Model secret leaked in response!')
  }

  // 1. Capabilities advertise mvp2=true and initial auxiliary slot gauges
  const reposText = await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).text()
  assertNoSecrets(reposText)
  const reposJson = JSON.parse(reposText)
  assert.equal(reposJson.repos[0].capabilities.initiatives, true)
  assert.equal(reposJson.repos[0].capabilities.mvp1, true)
  assert.equal(reposJson.repos[0].capabilities.mvp2, true)
  assert.equal(reposJson.repos[0].researcherActive, 0)
  assert.equal(reposJson.repos[0].verifierActive, 0)

  // 2. Security guards across ALL 5 new MVP-2 POST routes
  const mvp2PostPaths = [
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions`,
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions/cancel`,
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/tickets/T-1/supersede`,
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`,
    `/api/v1/repos/org__mvp2-demo/tickets/T-1/verify`,
  ] as const

  for (const path of mvp2PostPaths) {
    const route = `${gw.url}${path}`

    const badHost = await rawHttp(
      gw.port,
      'POST',
      path,
      { host: `evil.local:${gw.port}`, cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      JSON.stringify({ repository: 'org/mvp2-demo', id: `sec-host-${path}` }),
    )
    assert.equal(badHost.status, 403)
    assert.equal(JSON.parse(badHost.body).code, 'INVALID_HOST')

    const unauth = await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp2-demo', id: `sec-unauth-${path}` }),
    })
    assert.equal(unauth.status, 401)
    assert.equal((await unauth.json()).code, 'UNAUTHORIZED')

    const noCsrf = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp2-demo', id: `sec-csrf-${path}` }),
    })
    assert.equal(noCsrf.status, 403)
    assert.equal((await noCsrf.json()).code, 'INVALID_CSRF')

    const crossOrigin = await fetch(route, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': csrfToken,
        origin: 'https://attacker.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ repository: 'org/mvp2-demo', id: `sec-origin-${path}` }),
    })
    assert.equal(crossOrigin.status, 403)
    assert.equal((await crossOrigin.json()).code, 'FORBIDDEN_ORIGIN')

    const crossReferer = await fetch(route, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': csrfToken,
        referer: 'https://attacker.example/exploit',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ repository: 'org/mvp2-demo', id: `sec-ref-${path}` }),
    })
    assert.equal(crossReferer.status, 403)
    assert.equal((await crossReferer.json()).code, 'FORBIDDEN_ORIGIN')

    const crossFetchSite = await fetch(route, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': csrfToken,
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ repository: 'org/mvp2-demo', id: `sec-sfs-${path}` }),
    })
    assert.equal(crossFetchSite.status, 403)
    assert.equal((await crossFetchSite.json()).code, 'FORBIDDEN_ORIGIN')

    const badRepo = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/wrong-repo', id: `sec-repo-${path}` }),
    })
    assert.equal(badRepo.status, 400)
    assert.equal((await badRepo.json()).code, 'REPO_MISMATCH')

    const noId = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp2-demo' }),
    })
    assert.equal(noId.status, 400)
    assert.equal((await noId.json()).code, 'BAD_REQUEST')
  }

  // POST /tickets/:id/verify rejects status/missing action with 400 INVALID_ARGUMENT
  for (const invalidAction of [undefined, 'status', 'bogus']) {
    const badVerifyAction = await fetch(`${gw.url}/api/v1/repos/org__mvp2-demo/tickets/T-1/verify`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        repository: 'org/mvp2-demo',
        id: `bad-action-${String(invalidAction)}`,
        ...(invalidAction !== undefined ? { action: invalidAction } : {}),
      }),
    })
    assert.equal(badVerifyAction.status, 400)
    assert.equal((await badVerifyAction.json()).code, 'INVALID_ARGUMENT')
  }

  // GET /tickets/:id/verify enforces auth + Host
  const unauthVerifyGet = await fetch(`${gw.url}/api/v1/repos/org__mvp2-demo/tickets/T-1/verify`)
  assert.equal(unauthVerifyGet.status, 401)
  const badHostVerifyGet = await rawHttp(
    gw.port,
    'GET',
    `/api/v1/repos/org__mvp2-demo/tickets/T-1/verify`,
    { host: `evil.local:${gw.port}`, cookie },
  )
  assert.equal(badHostVerifyGet.status, 403)
  assert.equal(JSON.parse(badHostVerifyGet.body).code, 'INVALID_HOST')

  // 3. Open SSE stream before mutations
  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__mvp2-demo&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  assert.equal(sseRes.status, 200)
  const sse = makeSseReader(sseRes)
  await sse.readUntil(/event: repos\.snapshot[\s\S]*"mvp2":true/)
  await sse.readUntil(/event: workbench\.update[\s\S]*"latencyByRole":\{/)

  // 4. Prepare approved plan bundle and spawn D-001 (rev-1 baseline)
  const postJson = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${gw.url}${path}`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp2-demo', ...body }),
    })
    const text = await res.text()
    assertNoSecrets(text)
    return { status: res.status, json: JSON.parse(text) }
  }

  const getJson = async (path: string) => {
    const res = await fetch(`${gw.url}${path}`, { headers: { cookie } })
    const text = await res.text()
    assertNoSecrets(text)
    return { status: res.status, json: JSON.parse(text) }
  }

  const docSha = (filename: string) =>
    computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', 'mvp2-gw', filename)))

  writeDoc(repoDir, 'mvp2-gw', 'intent.md', '# Intent\n\nMVP-2 Gateway integration intent.\n', {
    expectedSlug: 'mvp2-gw',
  })
  writeDoc(repoDir, 'mvp2-gw', 'spec.md', '# Spec\n\nOriginal rev-1 specification.\n', {
    expectedSlug: 'mvp2-gw',
  })
  const intentSha = docSha('intent.md')
  const specSha = docSha('spec.md')

  const planMd = (d2Summary: string) => `# Feature Execution Plan: MVP2 Gateway Pipeline

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: standard
Parent epic/enabler: None
Requirements: FR-012, FR-013, FR-015
Depends on: None
Owner: Initiator
Integration owner: Initiator
Repository: org/mvp2-demo
Base revision: ${headSha}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | None | Build core adapter |
| \`D-002\` | \`TASK-002\` | \`D-001\` | None | ${d2Summary} |
`
  writeDoc(repoDir, 'mvp2-gw', 'plan.md', planMd('Build consumer service'), { expectedSlug: 'mvp2-gw' })
  writeDoc(
    repoDir,
    'mvp2-gw',
    'plans/tasks/TASK-001.md',
    makeTaskCard('TASK-001', 'Build core adapter', 'src/adapter.ts', 'tests/adapter.test.ts', headSha),
    { expectedSlug: 'mvp2-gw' },
  )
  writeDoc(
    repoDir,
    'mvp2-gw',
    'plans/tasks/TASK-002.md',
    makeTaskCard(
      'TASK-002',
      'Build consumer service',
      'src/consumer.ts',
      'tests/consumer.test.ts',
      headSha,
      'TASK-001',
      'BLOCKED',
    ),
    { expectedSlug: 'mvp2-gw' },
  )
  const bundleSha1 = computePlanBundleSha256(repoDir, 'mvp2-gw', { expectedSlug: 'mvp2-gw' })

  // Waive eval/structure so approval runs deterministically without external LLM or python
  for (const [id, kind, target, sha] of [
    ['w-int-struct', 'structure', 'intent.md', intentSha],
    ['w-int-eval', 'eval', 'intent.md', intentSha],
    ['w-spec-struct', 'structure', 'spec.md', specSha],
    ['w-spec-eval', 'eval', 'spec.md', specSha],
    ['w-plan-struct', 'structure', PLAN_BUNDLE_DOC_PATH, bundleSha1],
    ['w-plan-eval', 'eval', PLAN_BUNDLE_DOC_PATH, bundleSha1],
  ] as const) {
    const w = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/waive`, {
      id,
      kind,
      target,
      targetSha256: sha,
      reason: 'Deterministic gateway fixture waiver',
    })
    assert.equal(w.status, 200)
  }

  assert.equal(
    (
      await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/approve`, {
        docPath: 'intent.md',
        sha256: intentSha,
      })
    ).status,
    200,
  )
  assert.equal(
    (
      await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/approve`, {
        docPath: 'spec.md',
        sha256: specSha,
      })
    ).status,
    200,
  )
  const appPlan1 = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/approve`, {
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleSha1,
  })
  assert.equal(appPlan1.status, 200)

  const spawn1 = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/spawn`, {
    id: 'sp-rev1-1',
    approvalId: appPlan1.json.approval.id,
    deliverables: [
      { deliverableId: 'D-001', selected: true },
      { deliverableId: 'D-002', selected: true },
    ],
  })
  assert.equal(spawn1.status, 200)
  const ticket1Id = spawn1.json.tickets[0].ticketId as string
  assert.ok(ticket1Id)

  // 5. Passive GET /tickets/{ticketId}/verify -> ZERO LLM turns, ZERO verifier jobs/records, ZERO disk mutations
  const countTable = (table: string) =>
    Number((host.domain.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n)
  const turnsBefore = countTable('host_turns')
  const initTurnsBefore = countTable('host_initiative_turns')
  const verificationsBefore = countTable('host_ticket_verifications')
  const verJobsBefore = countTable('host_verifier_jobs')

  const verifyStatus1 = await getJson(`/api/v1/repos/org__mvp2-demo/tickets/${encodeURIComponent(ticket1Id)}/verify`)
  assert.equal(verifyStatus1.status, 200)
  assert.equal(verifyStatus1.json.ok, true)
  assert.equal(verifyStatus1.json.ticketId, ticket1Id)
  assert.equal(verifyStatus1.json.maxReworkRounds, 2)
  assert.equal(verifyStatus1.json.reworkRounds, 0)
  assert.deepEqual(verifyStatus1.json.records, [])
  assert.equal(countTable('host_turns'), turnsBefore)
  assert.equal(countTable('host_initiative_turns'), initTurnsBefore)
  assert.equal(countTable('host_ticket_verifications'), verificationsBefore)
  assert.equal(countTable('host_verifier_jobs'), verJobsBefore)

  // 6. POST /initiatives/{id}/revisions (create draft rev-2) + idempotency + SSE freeze push
  const revCreatePayload = {
    id: 'rev-create-1',
    draftStage: 'spec',
    reason: 'Refine consumer deliverable',
    actor: 'me',
  }
  const rev2 = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions`, revCreatePayload)
  assert.equal(rev2.status, 200)
  assert.equal(rev2.json.ok, true)
  assert.equal(rev2.json.revision.revisionId, 'rev-2')
  assert.equal(rev2.json.revision.status, 'draft')
  assert.equal(rev2.json.downstreamFrozen, true)

  // Idempotent replay -> 200 same revision
  const rev2Replay = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions`, revCreatePayload)
  assert.equal(rev2Replay.status, 200)
  assert.equal(rev2Replay.json.revision.id, rev2.json.revision.id)

  // Altered payload with same id -> 409 IDEMPOTENCY_CONFLICT
  const rev2Conflict = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions`, {
    ...revCreatePayload,
    reason: 'Different reason',
  })
  assert.equal(rev2Conflict.status, 409)
  assert.equal(rev2Conflict.json.code, 'IDEMPOTENCY_CONFLICT')

  // Duplicate active draft with fresh id -> 409 DRAFT_REVISION_ALREADY_EXISTS
  const rev2Dup = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions`, {
    id: 'rev-create-2',
    draftStage: 'spec',
  })
  assert.equal(rev2Dup.status, 409)
  assert.equal(rev2Dup.json.code, 'DRAFT_REVISION_ALREADY_EXISTS')

  await sse.readUntil(/event: workbench\.update[\s\S]*"draftRevisionId":"rev-2"[\s\S]*"downstreamFrozen":true/)
  await sse.readUntil(/event: initiative\.update[\s\S]*"draftRevisionId":"rev-2"[\s\S]*"downstreamFrozen":true/)

  // 7. Edit spec.md in draft, then POST /initiatives/{id}/revisions/cancel -> atomic restore + SSE unfreeze
  writeDoc(repoDir, 'mvp2-gw', 'spec.md', '# Spec\n\nTemporary draft edit to discard.\n', {
    expectedSlug: 'mvp2-gw',
  })
  const revCancelPayload = {
    id: 'rev-cancel-1',
    revisionId: 'rev-2',
    reason: 'Cancel temporary draft',
    actor: 'me',
  }
  const rev2Cancel = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions/cancel`,
    revCancelPayload,
  )
  assert.equal(rev2Cancel.status, 200)
  assert.equal(rev2Cancel.json.ok, true)
  assert.equal(rev2Cancel.json.cancelledRevision.revisionId, 'rev-2')
  assert.equal(rev2Cancel.json.restoredRevision.revisionId, 'rev-1')
  assert.equal(rev2Cancel.json.downstreamFrozen, false)
  assert.equal(docSha('spec.md'), specSha)

  // Replay -> 200; conflict -> 409 IDEMPOTENCY_CONFLICT
  const rev2CancelReplay = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions/cancel`,
    revCancelPayload,
  )
  assert.equal(rev2CancelReplay.status, 200)
  assert.equal(rev2CancelReplay.json.cancelledRevision.id, rev2Cancel.json.cancelledRevision.id)

  const rev2CancelConflict = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions/cancel`,
    { ...revCancelPayload, reason: 'Altered cancel reason' },
  )
  assert.equal(rev2CancelConflict.status, 409)
  assert.equal(rev2CancelConflict.json.code, 'IDEMPOTENCY_CONFLICT')

  await sse.readUntil(/event: workbench\.update[\s\S]*"draftRevisionId":null[\s\S]*"downstreamFrozen":false/)
  await sse.readUntil(/event: initiative\.update[\s\S]*"draftRevisionId":null[\s\S]*"downstreamFrozen":false/)

  // 8. Open rev-3 draft, update plan, approve __plan_bundle__ -> promotes rev-3, supersedes rev-1
  const rev3 = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/revisions`, {
    id: 'rev-create-3',
    draftStage: 'plan',
    reason: 'Promote rev-3 plan update',
  })
  assert.equal(rev3.status, 200)
  assert.equal(rev3.json.revision.revisionId, 'rev-3')

  writeDoc(repoDir, 'mvp2-gw', 'plan.md', planMd('Build upgraded consumer service'), { expectedSlug: 'mvp2-gw' })
  const bundleSha3 = computePlanBundleSha256(repoDir, 'mvp2-gw', { expectedSlug: 'mvp2-gw' })
  for (const [id, kind] of [
    ['w-plan3-struct', 'structure'],
    ['w-plan3-eval', 'eval'],
  ] as const) {
    const w = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/waive`, {
      id,
      kind,
      target: PLAN_BUNDLE_DOC_PATH,
      targetSha256: bundleSha3,
      reason: 'rev-3 fixture waiver',
    })
    assert.equal(w.status, 200)
  }

  const appPlan3 = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/approve`, {
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleSha3,
  })
  assert.equal(appPlan3.status, 200)
  assert.equal(appPlan3.json.revisionApproval.approvedRevision.revisionId, 'rev-3')
  assert.equal(appPlan3.json.revisionApproval.supersededRevision.revisionId, 'rev-1')
  assert.equal(appPlan3.json.revisionApproval.downstreamFrozen, false)

  // 9. POST /initiatives/{id}/tickets/{ticketId}/supersede + idempotency + SSE
  const supersedePayload = {
    id: 'sup-1',
    reason: 'Replace running rev-1 ticket with rev-3',
    actor: 'me',
    targetRevisionId: 'rev-3',
    includePriorPatch: true,
  }
  const supRes = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/tickets/${encodeURIComponent(ticket1Id)}/supersede`,
    supersedePayload,
  )
  assert.equal(supRes.status, 200)
  assert.equal(supRes.json.ok, true)
  assert.equal(supRes.json.oldTicketId, ticket1Id)
  assert.notEqual(supRes.json.newTicketId, ticket1Id)
  assert.equal(supRes.json.targetRevisionId, 'rev-3')
  assert.equal(supRes.json.stopped, true)
  assert.equal(supRes.json.remotePrClosed, false)
  assert.equal(supRes.json.remoteBranchDeleted, false)
  const ticket2Id = supRes.json.newTicketId as string

  const supReplay = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/tickets/${encodeURIComponent(ticket1Id)}/supersede`,
    supersedePayload,
  )
  assert.equal(supReplay.status, 200)
  assert.equal(supReplay.json.newTicketId, ticket2Id)

  const supConflict = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/tickets/${encodeURIComponent(ticket1Id)}/supersede`,
    { ...supersedePayload, reason: 'Altered supersede reason' },
  )
  assert.equal(supConflict.status, 409)
  assert.equal(supConflict.json.code, 'IDEMPOTENCY_CONFLICT')

  await sse.readUntil(new RegExp(`event: workbench\\.update[\\s\\S]*"supersededByTicketId":"${ticket2Id}"`))

  // 10. POST /tickets/{ticketId}/verify (action: 'waive') + idempotency + GET /verify + SSE
  const waiveVerifyPayload = {
    id: 'ver-waive-1',
    action: 'waive',
    reason: 'Human audited trivial config change with secret sk-mvp2-secret-token-885522',
    actor: 'me',
    commit: headSha,
    tree: 'b'.repeat(40),
    bundleSha256: bundleSha3,
  }
  const verWaive = await postJson(
    `/api/v1/repos/org__mvp2-demo/tickets/${encodeURIComponent(ticket2Id)}/verify`,
    waiveVerifyPayload,
  )
  assert.equal(verWaive.status, 200)
  assert.equal(verWaive.json.ok, true)
  assert.equal(verWaive.json.ticketId, ticket2Id)
  assert.ok(verWaive.json.waiverId)
  assert.equal(verWaive.json.verification.verdict, 'waived')

  const verWaiveReplay = await postJson(
    `/api/v1/repos/org__mvp2-demo/tickets/${encodeURIComponent(ticket2Id)}/verify`,
    waiveVerifyPayload,
  )
  assert.equal(verWaiveReplay.status, 200)
  assert.equal(verWaiveReplay.json.waiverId, verWaive.json.waiverId)

  const verWaiveConflict = await postJson(
    `/api/v1/repos/org__mvp2-demo/tickets/${encodeURIComponent(ticket2Id)}/verify`,
    { ...waiveVerifyPayload, reason: 'Altered waiver reason' },
  )
  assert.equal(verWaiveConflict.status, 409)
  assert.equal(verWaiveConflict.json.code, 'IDEMPOTENCY_CONFLICT')

  const verAfterWaive = await getJson(`/api/v1/repos/org__mvp2-demo/tickets/${encodeURIComponent(ticket2Id)}/verify`)
  assert.equal(verAfterWaive.status, 200)
  assert.equal(verAfterWaive.json.latest.verdict, 'waived')
  assert.equal(verAfterWaive.json.latest.waiverId, verWaive.json.waiverId)
  await sse.readUntil(new RegExp(`event: workbench\\.update[\\s\\S]*"waiverId":"${verWaive.json.waiverId}"`))

  // 11. POST /initiatives/{id}/integration-branch (GRANT_REQUIRED -> grant -> CONFIRMATION_REQUIRED -> create -> BRANCH_ALREADY_EXISTS + idempotency + SSE)
  const ibNoGrant = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`, {
    id: 'ib-no-grant',
    action: 'create',
    branch: 'initiative/mvp2-gw',
    confirm: { repository: 'org/mvp2-demo', account: 'bot-acct', branch: 'initiative/mvp2-gw' },
  })
  assert.equal(ibNoGrant.status, 403)
  assert.equal(ibNoGrant.json.code, 'GRANT_REQUIRED')
  assert.equal(fakeRemote.createCalls, 0)

  // Grant remote writes through Gateway
  const grantRes = await postJson('/api/v1/repos/org__mvp2-demo/grant', {
    confirmRepository: 'org/mvp2-demo',
  })
  assert.equal(grantRes.status, 200)

  // Mismatched confirmation payload -> 403 CONFIRMATION_REQUIRED (zero remote writes!)
  const ibBadConfirm = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`, {
    id: 'ib-bad-confirm',
    action: 'create',
    branch: 'initiative/mvp2-gw',
    confirm: { repository: 'org/mvp2-demo', account: 'wrong-acct', branch: 'initiative/mvp2-gw' },
  })
  assert.equal(ibBadConfirm.status, 403)
  assert.equal(ibBadConfirm.json.code, 'CONFIRMATION_REQUIRED')
  assert.equal(fakeRemote.createCalls, 0)

  // Already existing branch -> 409 BRANCH_ALREADY_EXISTS
  const ibExists = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`, {
    id: 'ib-exists',
    action: 'create',
    branch: 'initiative/existing-branch',
    confirm: { repository: 'org/mvp2-demo', account: 'bot-acct', branch: 'initiative/existing-branch' },
  })
  assert.equal(ibExists.status, 409)
  assert.equal(ibExists.json.code, 'BRANCH_ALREADY_EXISTS')

  // Valid create with exact confirmation -> 200 + idempotent replay + conflict + SSE
  const ibCreatePayload = {
    id: 'ib-create-1',
    action: 'create',
    branch: 'initiative/mvp2-gw',
    baseCommit: headSha,
    confirm: { repository: 'org/mvp2-demo', account: 'bot-acct', branch: 'initiative/mvp2-gw' },
  }
  const ibCreated = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`,
    ibCreatePayload,
  )
  assert.equal(ibCreated.status, 200)
  assert.equal(ibCreated.json.ok, true)
  assert.equal(ibCreated.json.action, 'create')
  assert.equal(ibCreated.json.integrationBranch, 'initiative/mvp2-gw')
  assert.equal(ibCreated.json.mode, 'created')
  assert.equal(ibCreated.json.createdByHost, true)
  assert.equal(ibCreated.json.baseCommit, headSha)
  assert.equal(ibCreated.json.ref, 'refs/heads/initiative/mvp2-gw')
  assert.equal(ibCreated.json.repository, 'org/mvp2-demo')
  assert.equal(ibCreated.json.account, 'bot-acct')
  const callsAfterCreate = fakeRemote.createCalls

  const ibReplay = await postJson(
    `/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`,
    ibCreatePayload,
  )
  assert.equal(ibReplay.status, 200)
  assert.deepEqual(ibReplay.json, ibCreated.json)
  assert.equal(fakeRemote.createCalls, callsAfterCreate, 'Idempotent replay must not recreate remote branch')

  const ibConflict = await postJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}/integration-branch`, {
    ...ibCreatePayload,
    branch: 'initiative/other',
    confirm: { repository: 'org/mvp2-demo', account: 'bot-acct', branch: 'initiative/other' },
  })
  assert.equal(ibConflict.status, 409)
  assert.equal(ibConflict.json.code, 'IDEMPOTENCY_CONFLICT')

  await sse.readUntil(
    /event: workbench\.update[\s\S]*"integrationBranch":"initiative\/mvp2-gw"[\s\S]*"integrationBranchMode":"created"/,
  )
  await sse.readUntil(
    /event: initiative\.update[\s\S]*"integrationBranch":"initiative\/mvp2-gw"[\s\S]*"integrationBranchMode":"created"/,
  )

  // 12. Existing GET endpoints expose MVP-2 additive fields with zero secrets
  const showInit = await getJson(`/api/v1/repos/org__mvp2-demo/initiatives/${init.id}`)
  assert.equal(showInit.status, 200)
  assert.equal(showInit.json.activeRevision.revisionId, 'rev-3')
  assert.equal(showInit.json.integrationBranch.branch, 'initiative/mvp2-gw')
  assert.equal(showInit.json.integrationBranch.mode, 'created')

  const traceInit = await getJson(`/api/v1/repos/org__mvp2-demo/trace?initiative=mvp2-gw`)
  assert.equal(traceInit.status, 200)
  assert.equal(traceInit.json.activeRevision.revisionId, 'rev-3')
  assert.equal(traceInit.json.integrationBranch.branch, 'initiative/mvp2-gw')
  assert.ok(traceInit.json.latencyByRole)

  const traceTicket = await getJson(`/api/v1/repos/org__mvp2-demo/trace?ticket=${encodeURIComponent(ticket2Id)}`)
  assert.equal(traceTicket.status, 200)
  assert.equal(traceTicket.json.tickets[0].verification.verdict, 'waived')

  const tracesList = await getJson('/api/v1/repos/org__mvp2-demo/traces?limit=20')
  assert.equal(tracesList.status, 200)
  assert.ok(tracesList.json.latencyByRole)

  assertNoSecrets(sse.buffer())
  assert.ok(seenResponses.length > 0)
})

test('MVP-2 Gateway maps all 24 frozen §3 error codes (+ IDEMPOTENCY_CONFLICT & DIRTY_WORKTREE), preserves integration-branch confirmation & verify payloads verbatim, and scrubs Bearer/API/GitHub secrets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp2-errs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.GW_MVP2_ERR_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.GW_MVP2_ERR_KEY = 'sk-mvp2-err-secret-443322'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.GW_MVP2_ERR_KEY
    else process.env.GW_MVP2_ERR_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, '01-err.json')
  writeRepoConfig(cfgFile, 'org/mvp2-err', repoDir, { modelKeyEnv: 'GW_MVP2_ERR_KEY' })
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  let nextErrorMessage: string | null = null
  const capturedCalls: Array<{ action: string; body: Record<string, unknown> }> = []
  const fakeGhToken = 'ghp_1234567890abcdef1234567890abcdef1234'

  const stopMock = await serve(dir, cfg.repository, async (action, body) => {
    capturedCalls.push({ action, body })
    if (action === 'workbench-view') return makeMvp2WorkbenchView(cfg.repository)
    if (action === 'initiatives-list') return { repo: cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-err', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    if (nextErrorMessage !== null) {
      const msg = nextErrorMessage
      nextErrorMessage = null
      throw new Error(msg)
    }
    if (action === 'initiative-integration-branch') {
      return {
        ok: true,
        id: body.id,
        initiativeId: 'init-1',
        slug: 'demo-slug',
        action: body.action,
        integrationBranch: body.branch ?? null,
        mode: body.action === 'create' ? 'created' : body.action === 'attach' ? 'attached' : 'none',
        createdByHost: body.action === 'create',
        baseCommit: body.baseCommit ?? 'a'.repeat(40),
        ref: body.branch ? `refs/heads/${body.branch}` : null,
        repository: cfg.repository,
        account: 'bot-acct',
        echoedConfirm: body.confirm,
      }
    }
    return { ok: true, action, body }
  })
  t.after(() => stopMock())
  const mockBearer = (JSON.parse(readFileSync(join(dir, 'instance.json'), 'utf8')) as { key: string }).key

  const gw = await createWebGateway({ configPath: cfgDir })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${gw.url}${path}`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp2-err', ...body }),
    })

  // 1. Verbatim confirmation payload passthrough on POST /integration-branch
  const confirmPayload = {
    repository: 'org/mvp2-err',
    account: 'bot-acct',
    branch: 'initiative/verbatim-check',
    extraAuditField: 'preserve-me',
  }
  const ibRes = await post('/api/v1/repos/org__mvp2-err/initiatives/init-1/integration-branch', {
    id: 'ib-verb-1',
    action: 'create',
    branch: 'initiative/verbatim-check',
    baseCommit: '1'.repeat(40),
    confirm: confirmPayload,
  })
  assert.equal(ibRes.status, 200)
  const ibJson = await ibRes.json()
  assert.deepEqual(ibJson.echoedConfirm, confirmPayload)
  assert.equal(ibJson.repository, 'org/mvp2-err')
  assert.equal(ibJson.account, 'bot-acct')
  assert.equal(ibJson.integrationBranch, 'initiative/verbatim-check')
  assert.equal(ibJson.mode, 'created')
  assert.equal(ibJson.createdByHost, true)
  assert.equal(ibJson.baseCommit, '1'.repeat(40))
  assert.equal(ibJson.ref, 'refs/heads/initiative/verbatim-check')
  const ibCall = capturedCalls.findLast((c) => c.action === 'initiative-integration-branch')!
  assert.deepEqual(ibCall.body, {
    repo: 'org/mvp2-err',
    id: 'ib-verb-1',
    initiative: 'init-1',
    action: 'create',
    branch: 'initiative/verbatim-check',
    baseCommit: '1'.repeat(40),
    confirm: confirmPayload,
  })

  // 2. Verbatim passthrough for revisions create/cancel, supersede, and verify GET/run/waive
  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-err/initiatives/init-1/revisions', {
        id: 'rc-1',
        draftStage: 'plan',
        reason: 'rev reason',
        actor: 'alice',
        baseCommit: '2'.repeat(40),
      })
    ).status,
    200,
  )
  assert.deepEqual(capturedCalls.findLast((c) => c.action === 'initiative-revision-create')!.body, {
    repo: 'org/mvp2-err',
    id: 'rc-1',
    initiative: 'init-1',
    draftStage: 'plan',
    reason: 'rev reason',
    actor: 'alice',
    baseCommit: '2'.repeat(40),
  })

  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-err/initiatives/init-1/revisions/cancel', {
        id: 'rx-1',
        revisionId: 'rev-2',
        reason: 'cancel reason',
        actor: 'alice',
      })
    ).status,
    200,
  )
  assert.deepEqual(capturedCalls.findLast((c) => c.action === 'initiative-revision-cancel')!.body, {
    repo: 'org/mvp2-err',
    id: 'rx-1',
    initiative: 'init-1',
    revisionId: 'rev-2',
    reason: 'cancel reason',
    actor: 'alice',
  })

  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-err/initiatives/init-1/tickets/T-42/supersede', {
        id: 'sup-42',
        reason: 'new rev',
        actor: 'alice',
        targetRevisionId: 'rev-3',
        includePriorPatch: false,
      })
    ).status,
    200,
  )
  assert.deepEqual(capturedCalls.findLast((c) => c.action === 'initiative-ticket-supersede')!.body, {
    repo: 'org/mvp2-err',
    id: 'sup-42',
    initiative: 'init-1',
    ticketId: 'T-42',
    reason: 'new rev',
    actor: 'alice',
    targetRevisionId: 'rev-3',
    includePriorPatch: false,
  })

  assert.equal(
    (await fetch(`${gw.url}/api/v1/repos/org__mvp2-err/tickets/T-42/verify`, { headers: { cookie } })).status,
    200,
  )
  assert.deepEqual(capturedCalls.findLast((c) => c.action === 'ticket-verify')!.body, {
    repo: 'org/mvp2-err',
    ticket: 'T-42',
    action: 'status',
  })

  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-err/tickets/T-42/verify', {
        id: 'vr-1',
        action: 'run',
        summary: 'Run full check',
        wait: false,
      })
    ).status,
    200,
  )
  assert.deepEqual(capturedCalls.findLast((c) => c.action === 'ticket-verify')!.body, {
    repo: 'org/mvp2-err',
    id: 'vr-1',
    ticket: 'T-42',
    action: 'run',
    summary: 'Run full check',
    wait: false,
  })

  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-err/tickets/T-42/verify', {
        id: 'vw-1',
        action: 'waive',
        reason: 'Waive reason',
        actor: 'alice',
        waiverId: 'W-CUSTOM-1',
        commit: '3'.repeat(40),
        tree: '4'.repeat(40),
        bundleSha256: '5'.repeat(64),
      })
    ).status,
    200,
  )
  assert.deepEqual(capturedCalls.findLast((c) => c.action === 'ticket-verify')!.body, {
    repo: 'org/mvp2-err',
    id: 'vw-1',
    ticket: 'T-42',
    action: 'waive',
    reason: 'Waive reason',
    actor: 'alice',
    waiverId: 'W-CUSTOM-1',
    commit: '3'.repeat(40),
    tree: '4'.repeat(40),
    bundleSha256: '5'.repeat(64),
  })

  // 3. Exhaustively verify ALL 24 frozen MVP-2 §3 error codes + IDEMPOTENCY_CONFLICT + DIRTY_WORKTREE
  const expectedMappings: ReadonlyArray<readonly [string, number]> = [
    ['INVALID_ARGUMENT', 400],
    ['INVALID_BRANCH_NAME', 400],
    ['INVALID_BASE_COMMIT', 400],
    ['INVALID_BASE_REF', 400],
    ['ILLEGAL_DRAFT_STAGE_TRANSITION', 400],
    ['UNSAFE_PATH', 400],
    ['GRANT_REQUIRED', 403],
    ['CONFIRMATION_REQUIRED', 403],
    ['SYMLINK_ESCAPE', 403],
    ['VERIFIER_SECURITY_VIOLATION', 403],
    ['COLD_CONTEXT_REUSE_VIOLATION', 403],
    ['REVISION_NOT_FOUND', 404],
    ['BRANCH_NOT_FOUND', 404],
    ['DRAFT_REVISION_ALREADY_EXISTS', 409],
    ['NO_ACTIVE_DRAFT_REVISION', 409],
    ['REVISION_PRECONDITION_FAILED', 409],
    ['TICKET_ALREADY_MERGED', 409],
    ['BRANCH_ALREADY_EXISTS', 409],
    ['VERIFICATION_REQUIRED', 409],
    ['COMMIT_MISMATCH', 409],
    ['SNAPSHOT_UNAVAILABLE', 409],
    ['SNAPSHOT_CORRUPTED', 409],
    ['IDEMPOTENCY_CONFLICT', 409],
    ['DIRTY_WORKTREE', 409],
    ['GITHUB_NOT_CONFIGURED', 422],
    ['DOCKER_UNAVAILABLE', 503],
  ]

  for (const [code, expectedStatus] of expectedMappings) {
    nextErrorMessage = `${code}: simulated failure bearer=${mockBearer} api=${process.env.GW_MVP2_ERR_KEY} gh=${fakeGhToken}`
    const res = await post('/api/v1/repos/org__mvp2-err/initiatives/init-1/revisions', {
      id: `err-${code}`,
    })
    assert.equal(res.status, expectedStatus, `Expected HTTP ${expectedStatus} for ${code}`)
    const raw = await res.text()
    assert.equal(raw.includes(mockBearer), false, `Host Bearer leaked on ${code}`)
    assert.equal(raw.includes('sk-mvp2-err-secret-443322'), false, `Model API key leaked on ${code}`)
    assert.equal(raw.includes(fakeGhToken), false, `GitHub token leaked on ${code}`)
    assert.equal(JSON.parse(raw).code, code)
  }
})

test('MVP-2 SSE stream pushes real-time updates for revisions/draft/freeze, Verifier verdicts/rework/jobs, integration branch, latencyByRole, and auxiliary researcherActive/verifierActive gauges', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp2-sse-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, '01-sse.json')
  writeRepoConfig(cfgFile, 'org/mvp2-sse', repoDir)
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  let currentView = makeMvp2WorkbenchView(cfg.repository, {
    activeInitiatives: [
      {
        id: 'init-sse',
        title: 'SSE Test',
        slug: 'sse-test',
        stage: 'executing',
        docCount: 3,
        running: false,
        pendingApproval: false,
        pendingGateCount: 0,
        behindBaseCount: 0,
        blockedDeliverableCount: 0,
        activeRevisionId: 'rev-1',
        draftRevisionId: null,
        draftStage: null,
        downstreamFrozen: false,
        integrationBranch: null,
        integrationBranchMode: 'none',
        ticketIds: ['T-1'],
        updatedAt: 1,
      },
    ],
    tickets: [
      {
        id: 'T-1',
        title: 'D-001',
        status: 'running',
        stage: { stage: 'working' },
        canRetry: false,
        initiativeId: 'init-sse',
        revisionId: 'rev-1',
        supersededByTicketId: null,
        supersedesTicketId: null,
        verification: null,
        deniedTargets: [],
        tests: [],
        pulls: [],
        deliveries: [],
        tokens: 0,
      },
    ],
  })

  const stopMock = await serve(dir, cfg.repository, async (action) => {
    if (action === 'workbench-view') return currentView
    if (action === 'initiatives-list') return { repo: cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-org/mvp2-sse', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    return { ok: true }
  })
  t.after(() => stopMock())

  const gw = await createWebGateway({ configPath: cfgDir, activePollMs: 60, idlePollMs: 180 })
  t.after(() => gw.close())
  const { cookie } = await authenticate(gw.url, gw.launchToken)

  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(`${gw.url}/api/v1/stream?repo=org__mvp2-sse&afterSeq=0`, {
    headers: { cookie },
    signal: ac.signal,
  })
  const sse = makeSseReader(sseRes)
  await sse.readUntil(/event: repos\.snapshot[\s\S]*"mvp2":true[\s\S]*"researcherActive":0[\s\S]*"verifierActive":0/)
  await sse.readUntil(/event: workbench\.update[\s\S]*"activeRevisionId":"rev-1"/)

  // 1. Auxiliary slot gauges: researcherActive 0->2, verifierActive 0->1
  currentView = {
    ...currentView,
    slots: {
      ...(currentView.slots as Record<string, unknown>),
      researcher: { active: 2, limit: 2 },
      verifier: { active: 1, limit: 1 },
    },
  }
  await sse.readUntil(/event: repo\.state[\s\S]*"researcherActive":2[\s\S]*"verifierActive":1/)
  await sse.readUntil(
    /event: workbench\.update[\s\S]*"researcher":\{"active":2,"limit":2\}[\s\S]*"verifier":\{"active":1,"limit":1\}/,
  )

  // 2. Verifier job queued -> fail-rework (round 1) -> pass (round 2) + latencyByRole
  const updateVerification = (verification: Record<string, unknown>, latency?: Record<string, unknown>) => {
    currentView = {
      ...currentView,
      ...(latency ? { latencyByRole: latency } : {}),
      tickets: [
        {
          ...(currentView.tickets as Array<Record<string, unknown>>)[0],
          verification,
        },
      ],
    }
  }

  updateVerification({
    id: 'ver-1',
    stage: 'test',
    verdict: 'fail-rework',
    round: 1,
    maxRounds: 2,
    commit: 'a'.repeat(40),
    tree: 'b'.repeat(40),
    bundleSha256: 'c'.repeat(64),
    blockersCount: 1,
    driftItemsCount: 0,
    blockers: [{ severity: 'BLOCKER', summary: 'Outer test failed' }],
    driftItems: [],
    reportPath: '/tmp/report-1.md',
    patchPath: null,
    waiverId: null,
    securityViolation: false,
    activeJobStatus: null,
    updatedAt: 10,
  })
  await sse.readUntil(/event: workbench\.update[\s\S]*"verdict":"fail-rework"[\s\S]*"round":1/)

  updateVerification(
    {
      id: 'ver-2',
      stage: 'check',
      verdict: 'pass',
      round: 2,
      maxRounds: 2,
      commit: 'd'.repeat(40),
      tree: 'e'.repeat(40),
      bundleSha256: 'c'.repeat(64),
      blockersCount: 0,
      driftItemsCount: 0,
      blockers: [],
      driftItems: [],
      reportPath: '/tmp/report-2.md',
      patchPath: null,
      waiverId: null,
      securityViolation: false,
      activeJobStatus: null,
      updatedAt: 20,
    },
    {
      ...(currentView.latencyByRole as Record<string, unknown>),
      'verifier-check': { count: 1, totalDurationMs: 1450, avgDurationMs: 1450 },
    },
  )
  await sse.readUntil(
    /event: workbench\.update[\s\S]*"verifier-check":\{"count":1,"totalDurationMs":1450,"avgDurationMs":1450\}[\s\S]*"id":"ver-2"[\s\S]*"verdict":"pass"[\s\S]*"round":2/,
  )

  // 3. Revision freeze & integration branch metadata push on BOTH workbench.update and initiative.update
  currentView = {
    ...currentView,
    activeInitiatives: [
      {
        ...(currentView.activeInitiatives as Array<Record<string, unknown>>)[0],
        draftRevisionId: 'rev-2',
        draftStage: 'spec',
        downstreamFrozen: true,
        integrationBranch: 'initiative/sse-test',
        integrationBranchMode: 'created',
      },
    ],
  }
  await sse.readUntil(
    /event: workbench\.update[\s\S]*"draftRevisionId":"rev-2"[\s\S]*"downstreamFrozen":true[\s\S]*"integrationBranch":"initiative\/sse-test"/,
  )
  await sse.readUntil(
    /event: initiative\.update[\s\S]*"draftRevisionId":"rev-2"[\s\S]*"downstreamFrozen":true[\s\S]*"integrationBranch":"initiative\/sse-test"/,
  )
})

test('Multi-repo pool degrades MVP-1-only, Phase B, legacy, and runtime-unknown hosts smoothly (capabilities.mvp2=false, 422 LEGACY_HOST) without error state or disturbing sibling MVP-2 repos', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp2-degrade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })

  const setupRepo = (prefix: string, repo: string) => {
    const repoDir = join(root, prefix)
    mkdirSync(repoDir, { recursive: true })
    const file = join(cfgDir, `${prefix}.json`)
    writeRepoConfig(file, repo, repoDir)
    const cfg = loadConfig(file)
    const dir = instanceDir(cfg)
    privateDir(dir)
    return { cfg, dir }
  }

  const rMvp2 = setupRepo('01-mvp2', 'org/mvp2-sibling')
  const rMvp1Only = setupRepo('02-mvp1', 'org/mvp1-only')
  const rMvp1NoSlots = setupRepo('03-mvp1-noslots', 'org/mvp1-no-slots')
  const rPhaseB = setupRepo('04-phaseb', 'org/phase-b-only')
  const rLegacy = setupRepo('05-legacy', 'org/old-legacy')
  const rDowngrade = setupRepo('06-downgrade', 'org/mvp2-runtime-downgrade')

  let siblingVerifierActive = 0
  const stopMvp2 = await serve(rMvp2.dir, rMvp2.cfg.repository, async (action, body) => {
    if (action === 'workbench-view') {
      return makeMvp2WorkbenchView(rMvp2.cfg.repository, {
        slots: {
          worker: { occupied: 0, limit: 4, standardLimit: 3 },
          design: { active: 0, limit: 2 },
          evaluator: { active: 0, limit: 2 },
          researcher: { active: 0, limit: 2 },
          verifier: { active: siblingVerifierActive, limit: 1 },
        },
      })
    }
    if (action === 'initiatives-list') return { repo: rMvp2.cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-m2', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    if (action === 'ticket-verify') return { ok: true, ticketId: body.ticket, records: [], maxReworkRounds: 2 }
    if (action === 'initiative-revision-create') {
      return { ok: true, id: body.id, revision: { revisionId: 'rev-2', status: 'draft' }, downstreamFrozen: true }
    }
    throw new Error('Unknown command')
  })

  // MVP-1 host: has usageByRole + sdlcSource + slots.researcher/verifier, but NO latencyByRole
  const stopMvp1Only = await serve(rMvp1Only.dir, rMvp1Only.cfg.repository, async (action, body) => {
    if (action === 'workbench-view') {
      const view = makeMvp2WorkbenchView(rMvp1Only.cfg.repository)
      delete view.latencyByRole
      return view
    }
    if (action === 'initiatives-list') return { repo: rMvp1Only.cfg.repository, initiatives: [] }
    if (action === 'initiative-plan-preview') return { ok: true, initiativeId: body.initiative }
    if (action === 'workbench-activity') return { instanceId: 'inst-m1', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  // MVP-1 host variant: has latencyByRole, but NO slots.researcher / slots.verifier
  const stopMvp1NoSlots = await serve(rMvp1NoSlots.dir, rMvp1NoSlots.cfg.repository, async (action) => {
    if (action === 'workbench-view') {
      return makeMvp2WorkbenchView(rMvp1NoSlots.cfg.repository, {
        slots: {
          worker: { occupied: 0, limit: 4, standardLimit: 3 },
          design: { active: 0, limit: 2 },
        },
      })
    }
    if (action === 'initiatives-list') return { repo: rMvp1NoSlots.cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-m1ns', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  const stopPhaseB = await serve(rPhaseB.dir, rPhaseB.cfg.repository, async (action) => {
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-pb',
        repo: rPhaseB.cfg.repository,
        instanceId: 'inst-pb',
        remoteWrites: false,
        githubAccount: null,
        slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
        tokens: { main: 0, worker: 0, design: 0 },
        models: { main: null, worker: null, design: null },
        tickets: [],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
        deniedTargets: [],
      }
    }
    if (action === 'initiatives-list') return { repo: rPhaseB.cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-pb', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  const stopLegacy = await serve(rLegacy.dir, rLegacy.cfg.repository, async (action, body) => {
    if (action === 'chat-view') return { version: 1, stream: 's-l', repo: rLegacy.cfg.repository, latest: 0, tickets: [], faults: [] }
    if (action === 'status') return { repo: rLegacy.cfg.repository, tickets: [], messages: [], faults: [], mainTokens: 0, occupied: 0, remoteWrites: false }
    if (action === 'chat-events') return []
    if (action === 'say') return { trigger: body.id, thread: 'terminal:default' }
    throw new Error('Unknown operation')
  })

  // Advertises MVP-2 workbench fields initially, then rejects MVP-2 commands with Unknown command
  const stopDowngrade = await serve(rDowngrade.dir, rDowngrade.cfg.repository, async (action) => {
    if (action === 'workbench-view') return makeMvp2WorkbenchView(rDowngrade.cfg.repository)
    if (action === 'initiatives-list') return { repo: rDowngrade.cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-dg', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  t.after(async () => {
    await Promise.all([stopMvp2(), stopMvp1Only(), stopMvp1NoSlots(), stopPhaseB(), stopLegacy(), stopDowngrade()])
  })

  const gw = await createWebGateway({ configPath: cfgDir, activePollMs: 70, idlePollMs: 200 })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__mvp2-sibling&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  const sse = makeSseReader(sseRes)
  await sse.readUntil(/event: repos\.snapshot/)

  const listRepos = async () =>
    ((await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as { repos: Array<any> }).repos

  const initialRepos = await listRepos()
  const byRepo = (name: string) => initialRepos.find((r) => r.repository === name)

  assert.equal(byRepo('org/mvp2-sibling').state, 'connected')
  assert.equal(byRepo('org/mvp2-sibling').capabilities.mvp1, true)
  assert.equal(byRepo('org/mvp2-sibling').capabilities.mvp2, true)

  assert.equal(byRepo('org/mvp1-only').state, 'connected')
  assert.equal(byRepo('org/mvp1-only').capabilities.mvp1, true)
  assert.equal(byRepo('org/mvp1-only').capabilities.mvp2, false)

  assert.equal(byRepo('org/mvp1-no-slots').state, 'connected')
  assert.equal(byRepo('org/mvp1-no-slots').capabilities.mvp1, true)
  assert.equal(byRepo('org/mvp1-no-slots').capabilities.mvp2, false)

  assert.equal(byRepo('org/phase-b-only').state, 'connected')
  assert.equal(byRepo('org/phase-b-only').capabilities.initiatives, true)
  assert.equal(byRepo('org/phase-b-only').capabilities.mvp1, false)
  assert.equal(byRepo('org/phase-b-only').capabilities.mvp2, false)

  assert.equal(byRepo('org/old-legacy').state, 'legacy')
  assert.equal(byRepo('org/old-legacy').legacy, true)
  assert.equal(byRepo('org/old-legacy').capabilities.mvp2, false)

  assert.equal(byRepo('org/mvp2-runtime-downgrade').state, 'connected')
  assert.equal(byRepo('org/mvp2-runtime-downgrade').capabilities.mvp2, true)

  const expectedLegacyError =
    'Connected host does not support MVP-2 revision/verification/integration-branch commands'

  const nonMvp2Targets = [
    ['org__mvp1-only', 'org/mvp1-only', 'connected'],
    ['org__mvp1-no-slots', 'org/mvp1-no-slots', 'connected'],
    ['org__phase-b-only', 'org/phase-b-only', 'connected'],
    ['org__old-legacy', 'org/old-legacy', 'legacy'],
  ] as const

  for (const [repoKey, repoName, expectedState] of nonMvp2Targets) {
    const verifyGet = await fetch(`${gw.url}/api/v1/repos/${repoKey}/tickets/T-1/verify`, { headers: { cookie } })
    assert.equal(verifyGet.status, 422)
    const verifyGetJson = await verifyGet.json()
    assert.equal(verifyGetJson.code, 'LEGACY_HOST')
    assert.equal(verifyGetJson.error, expectedLegacyError)

    for (const [pathSuffix, extra] of [
      ['initiatives/i1/revisions', { id: 'r1' }],
      ['initiatives/i1/revisions/cancel', { id: 'r2' }],
      ['initiatives/i1/tickets/T-1/supersede', { id: 'r3', reason: 'replace' }],
      ['initiatives/i1/integration-branch', { id: 'r4', action: 'disable' }],
      ['tickets/T-1/verify', { id: 'r5', action: 'run' }],
    ] as const) {
      const res = await fetch(`${gw.url}/api/v1/repos/${repoKey}/${pathSuffix}`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: repoName, ...extra }),
      })
      assert.equal(res.status, 422, `${repoKey}/${pathSuffix} should return 422`)
      const json = await res.json()
      assert.equal(json.code, 'LEGACY_HOST')
      assert.equal(json.error, expectedLegacyError)
    }

    const after = (await listRepos()).find((r) => r.repository === repoName)
    assert.equal(after.state, expectedState, `${repoName} must NEVER flip to error state`)
  }

  // Older capabilities remain 100% functional
  assert.equal(
    (await fetch(`${gw.url}/api/v1/repos/org__mvp1-only/initiatives/i1/plan-preview`, { headers: { cookie } })).status,
    200,
  )
  assert.equal(
    (await fetch(`${gw.url}/api/v1/repos/org__phase-b-only/initiatives`, { headers: { cookie } })).status,
    200,
  )
  assert.equal(
    (
      await fetch(`${gw.url}/api/v1/repos/org__old-legacy/say`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: 'org/old-legacy', id: 'leg-1', text: 'still works' }),
      })
    ).status,
    200,
  )

  // Runtime downgrade on org/mvp2-runtime-downgrade: stays connected (mvp1=true, mvp2=false), broadcasts repo.state
  const dgRes = await fetch(`${gw.url}/api/v1/repos/org__mvp2-runtime-downgrade/initiatives/i1/revisions`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp2-runtime-downgrade', id: 'dg-rev-1' }),
  })
  assert.equal(dgRes.status, 422)
  const dgJson = await dgRes.json()
  assert.equal(dgJson.code, 'LEGACY_HOST')
  assert.equal(dgJson.error, expectedLegacyError)

  await sse.readUntil(
    /event: repo\.state[\s\S]*"repository":"org\/mvp2-runtime-downgrade"[\s\S]*"state":"connected"[\s\S]*"mvp1":true,"mvp2":false/,
  )
  const afterDg = (await listRepos()).find((r) => r.repository === 'org/mvp2-runtime-downgrade')
  assert.equal(afterDg.state, 'connected')
  assert.equal(afterDg.capabilities.mvp1, true)
  assert.equal(afterDg.capabilities.mvp2, false)

  // Sibling MVP-2 repo remains 100% unaffected and serves MVP-2 routes + SSE updates
  assert.equal(
    (await fetch(`${gw.url}/api/v1/repos/org__mvp2-sibling/tickets/T-1/verify`, { headers: { cookie } })).status,
    200,
  )
  assert.equal(
    (
      await fetch(`${gw.url}/api/v1/repos/org__mvp2-sibling/initiatives/i1/revisions`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: 'org/mvp2-sibling', id: 'sib-rev-1' }),
      })
    ).status,
    200,
  )

  siblingVerifierActive = 1
  await sse.readUntil(/event: repo\.state[\s\S]*"repository":"org\/mvp2-sibling"[\s\S]*"verifierActive":1/)
  const sibling = (await listRepos()).find((r) => r.repository === 'org/mvp2-sibling')
  assert.equal(sibling.state, 'connected')
  assert.equal(sibling.capabilities.mvp2, true)
  assert.equal(sibling.verifierActive, 1)
})

test('MVP-2 Gateway honors long-running route timeouts (integration-branch 60s, verify wait:true 1500s, async verify non-blocking) and never poisons healthy Host on 504 HOST_TIMEOUT', async (t) => {
  assert.equal(DEFAULT_INTEGRATION_BRANCH_TIMEOUT_MS, 60_000)
  assert.equal(DEFAULT_VERIFY_WAIT_TIMEOUT_MS, 1_500_000)

  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp2-timeout-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, '01-to.json')
  writeRepoConfig(cfgFile, 'org/mvp2-timeout', repoDir)
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  let integrationDelayMs = 260
  let verifyWaitDelayMs = 260
  let verifyAsyncDelayMs = 190

  const stopHost = await serve(dir, cfg.repository, async (action, body) => {
    if (action === 'workbench-view') return makeMvp2WorkbenchView(cfg.repository)
    if (action === 'initiatives-list') return { repo: cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-to', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    if (action === 'initiative-integration-branch') {
      await delay(integrationDelayMs)
      return {
        ok: true,
        id: body.id,
        action: body.action,
        integrationBranch: body.branch ?? null,
        mode: 'created',
        createdByHost: true,
        repository: cfg.repository,
        account: 'bot-acct',
      }
    }
    if (action === 'ticket-verify') {
      if (body.action === 'run' && body.wait === true) {
        await delay(verifyWaitDelayMs)
        return { ok: true, id: body.id, runId: 'run-wait-1', ticketId: body.ticket, status: 'completed' }
      }
      if (body.action === 'run') {
        await delay(verifyAsyncDelayMs)
        return { ok: true, id: body.id, runId: 'run-async-1', ticketId: body.ticket, status: 'queued' }
      }
      return { ok: true, ticketId: body.ticket, records: [] }
    }
    throw new Error('Unknown command: ' + action)
  })
  t.after(() => stopHost())
  const bearerKey = (JSON.parse(readFileSync(join(dir, 'instance.json'), 'utf8')) as { key: string }).key

  const gw = await createWebGateway({
    configPath: cfgDir,
    autoStartDefault: false,
    keepDaemons: true,
    activePollMs: 100,
    idlePollMs: 300,
    integrationBranchTimeoutMs: 140,
    verifyWaitTimeoutMs: 140,
  })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(`${gw.url}/api/v1/stream?repo=org__mvp2-timeout`, {
    headers: { cookie },
    signal: ac.signal,
  })
  const sse = makeSseReader(sseRes)
  await sse.readUntil(/event: repos\.snapshot/)

  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${gw.url}${path}`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp2-timeout', ...body }),
    })

  // 1. Slow POST /integration-branch exceeds 140ms -> 504 HOST_TIMEOUT, Host stays connected
  const ibTimeout = await post('/api/v1/repos/org__mvp2-timeout/initiatives/i1/integration-branch', {
    id: 'ib-to-1',
    action: 'create',
    branch: 'initiative/slow',
    confirm: { repository: 'org/mvp2-timeout', account: 'bot-acct', branch: 'initiative/slow' },
  })
  assert.equal(ibTimeout.status, 504)
  const ibTimeoutRaw = await ibTimeout.text()
  assert.equal(ibTimeoutRaw.includes(bearerKey), false)
  assert.equal(JSON.parse(ibTimeoutRaw).code, 'HOST_TIMEOUT')

  // 2. Slow POST /tickets/T-1/verify (wait: true) exceeds 140ms -> 504 HOST_TIMEOUT, Host stays connected
  const verTimeout = await post('/api/v1/repos/org__mvp2-timeout/tickets/T-1/verify', {
    id: 'ver-to-1',
    action: 'run',
    wait: true,
  })
  assert.equal(verTimeout.status, 504)
  const verTimeoutRaw = await verTimeout.text()
  assert.equal(verTimeoutRaw.includes(bearerKey), false)
  assert.equal(JSON.parse(verTimeoutRaw).code, 'HOST_TIMEOUT')

  // Verify healthy Host was NEVER poisoned into state='error'
  const reposAfter = ((await (await fetch(`${gw.url}/api/v1/repos`, { headers: { cookie } })).json()) as { repos: any[] })
    .repos
  const repoAfter = reposAfter.find((r) => r.repository === 'org/mvp2-timeout')
  assert.equal(repoAfter.state, 'connected')
  assert.equal(repoAfter.capabilities.mvp2, true)
  assert.doesNotMatch(sse.buffer(), /"state":"error"/)

  // Fast /workbench still returns 200 immediately without reconnect
  assert.equal((await fetch(`${gw.url}/api/v1/repos/org__mvp2-timeout/workbench`, { headers: { cookie } })).status, 200)

  // 3. Async POST /tickets/T-1/verify (wait omitted) does NOT use verifyWaitTimeoutMs (140ms), so 190ms succeeds!
  const asyncVer = await post('/api/v1/repos/org__mvp2-timeout/tickets/T-1/verify', {
    id: 'ver-async-1',
    action: 'run',
  })
  assert.equal(asyncVer.status, 200)
  assert.equal((await asyncVer.json()).status, 'queued')

  // 4. Explicit per-command timeout override on RepoPool.command() succeeds beyond the 140ms gateway ceiling
  const ibOverride = await gw.pool.command(
    'org__mvp2-timeout',
    'initiative-integration-branch',
    {
      repo: 'org/mvp2-timeout',
      id: 'ib-override-1',
      initiative: 'i1',
      action: 'create',
      branch: 'initiative/override',
    },
    { timeoutMs: 2_000 },
  )
  assert.equal(ibOverride.ok, true)

  const verOverride = await gw.pool.command(
    'org__mvp2-timeout',
    'ticket-verify',
    { repo: 'org/mvp2-timeout', id: 'ver-override-1', ticket: 'T-1', action: 'run', wait: true },
    { timeoutMs: 2_000, mutating: true },
  )
  assert.equal(verOverride.ok, true)

  // 5. Fast calls under the 140ms budget succeed cleanly with HTTP 200
  integrationDelayMs = 30
  verifyWaitDelayMs = 30
  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-timeout/initiatives/i1/integration-branch', {
        id: 'ib-fast-1',
        action: 'create',
        branch: 'initiative/fast',
        confirm: { repository: 'org/mvp2-timeout', account: 'bot-acct', branch: 'initiative/fast' },
      })
    ).status,
    200,
  )
  assert.equal(
    (
      await post('/api/v1/repos/org__mvp2-timeout/tickets/T-1/verify', {
        id: 'ver-fast-1',
        action: 'run',
        wait: true,
      })
    ).status,
    200,
  )
})
