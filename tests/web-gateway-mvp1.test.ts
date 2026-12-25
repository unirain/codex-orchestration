import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { instanceDir, loadConfig } from '../src/host/config.ts'
import { computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'
import { privateDir, serve } from '../src/host/server.ts'
import { createWebGateway } from '../src/web/gateway.ts'

function writeRepoConfig(file: string, repo: string, repoDir: string, modelKeyEnv = 'GW_MVP1_TEST_KEY') {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv,
      provider: 'openai',
    }),
    { mode: 0o600 },
  )
}

function initCleanGitRepo(dir: string): string {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'index.ts'), 'export const ok = true\n')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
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
Requirements: FR-001
Depends on: ${dependsOn}
Parallel group: wave-${id.toLowerCase()}
Parallelization class: Parallel
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/mvp1-demo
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
MVP-1 Gateway fixture.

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

function makeSseReader(sseRes: Response) {
  const reader = sseRes.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  return {
    buffer: () => buf,
    async readUntil(pattern: RegExp, timeoutMs = 2000) {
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

test('MVP-1 Gateway enforces Host/Origin/Referer/Cookie/CSRF/repo/idempotency, proxies all frozen routes, propagates 7-role/GATE/behindBase SSE, and leaks zero secrets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp1-real-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.GW_MVP1_TEST_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.GW_MVP1_TEST_KEY = 'sk-mvp1-secret-token-774411'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.GW_MVP1_TEST_KEY
    else process.env.GW_MVP1_TEST_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  const distDir = join(root, 'dist')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(distDir, { recursive: true })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>mvp1-ui</body></html>')
  const headSha = initCleanGitRepo(repoDir)

  const cfgFile = join(cfgDir, '01-mvp1.json')
  writeRepoConfig(cfgFile, 'org/mvp1-demo', repoDir)
  const cfg = loadConfig(cfgFile)
  const hostState = instanceDir(cfg)
  privateDir(hostState)

  const host = new Host(cfg, hostState)
  const stopHostServer = await serve(hostState, cfg.repository, (action, body) => host.command(action, body))
  t.after(async () => {
    await stopHostServer()
    await host.close()
  })

  const initStore = new InitiativeStore(host.domain.db)
  const init = initStore.create({ title: 'MVP1 Gateway Pipeline', slug: 'mvp1-gw', stage: 'plan' })

  const gw = await createWebGateway({ configPath: cfgDir, distDir, activePollMs: 80, idlePollMs: 250 })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)
  const bearerKey = (JSON.parse(readFileSync(join(hostState, 'instance.json'), 'utf8')) as { key: string }).key

  const seenResponses: string[] = []
  const assertNoSecrets = (text: string) => {
    seenResponses.push(text)
    assert.equal(text.includes(bearerKey), false, 'Host Bearer token leaked in response!')
    assert.equal(text.includes('sk-mvp1-secret-token-774411'), false, 'Model secret leaked in response!')
  }

  // 1. Capabilities advertise mvp1=true and numeric counters
  const reposText = await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).text()
  assertNoSecrets(reposText)
  const reposJson = JSON.parse(reposText)
  assert.equal(reposJson.repos[0].capabilities.initiatives, true)
  assert.equal(reposJson.repos[0].capabilities.mvp1, true)
  assert.equal(reposJson.repos[0].pendingGateCount, 0)
  assert.equal(reposJson.repos[0].behindBaseCount, 0)

  // 2. Security guards across ALL new MVP-1 POST routes
  const mvp1PostSuffixes = ['waive', 'eval', 'gate-approve', 'deliverable-recover'] as const
  for (const suffix of mvp1PostSuffixes) {
    const route = `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/${suffix}`

    // Invalid Host header -> 403 INVALID_HOST
    const badHost = await rawHttp(
      gw.port,
      'POST',
      `/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/${suffix}`,
      { host: `evil.local:${gw.port}`, cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      JSON.stringify({ repository: 'org/mvp1-demo', id: `sec-${suffix}` }),
    )
    assert.equal(badHost.status, 403)
    assert.equal(JSON.parse(badHost.body).code, 'INVALID_HOST')

    // Missing session cookie -> 401 UNAUTHORIZED
    const unauth = await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp1-demo', id: `sec-${suffix}` }),
    })
    assert.equal(unauth.status, 401)
    assert.equal((await unauth.json()).code, 'UNAUTHORIZED')

    // Missing X-CSRF-Token -> 403 INVALID_CSRF
    const noCsrf = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp1-demo', id: `sec-${suffix}` }),
    })
    assert.equal(noCsrf.status, 403)
    assert.equal((await noCsrf.json()).code, 'INVALID_CSRF')

    // Cross-site Origin -> 403 FORBIDDEN_ORIGIN
    const crossOrigin = await fetch(route, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': csrfToken,
        origin: 'https://attacker.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ repository: 'org/mvp1-demo', id: `sec-${suffix}` }),
    })
    assert.equal(crossOrigin.status, 403)
    assert.equal((await crossOrigin.json()).code, 'FORBIDDEN_ORIGIN')

    // Cross-site Referer -> 403 FORBIDDEN_ORIGIN
    const crossReferer = await fetch(route, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': csrfToken,
        referer: 'https://attacker.example/exploit',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ repository: 'org/mvp1-demo', id: `sec-${suffix}` }),
    })
    assert.equal(crossReferer.status, 403)
    assert.equal((await crossReferer.json()).code, 'FORBIDDEN_ORIGIN')

    // Cross-site Sec-Fetch-Site -> 403 FORBIDDEN_ORIGIN
    const crossFetchSite = await fetch(route, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': csrfToken,
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ repository: 'org/mvp1-demo', id: `sec-${suffix}` }),
    })
    assert.equal(crossFetchSite.status, 403)
    assert.equal((await crossFetchSite.json()).code, 'FORBIDDEN_ORIGIN')

    // Mismatched repository -> 400 REPO_MISMATCH
    const badRepo = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/wrong-repo', id: `sec-${suffix}` }),
    })
    assert.equal(badRepo.status, 400)
    assert.equal((await badRepo.json()).code, 'REPO_MISMATCH')

    // Missing client idempotency key -> 400 BAD_REQUEST
    const noId = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp1-demo' }),
    })
    assert.equal(noId.status, 400)
    assert.equal((await noId.json()).code, 'BAD_REQUEST')
  }

  // New GET routes enforce auth + Host
  for (const getSuffix of ['plan-preview', 'eval?docPath=__plan_bundle__']) {
    const unauthGet = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/${getSuffix}`)
    assert.equal(unauthGet.status, 401)
    const badHostGet = await rawHttp(
      gw.port,
      'GET',
      `/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/${getSuffix}`,
      { host: `evil.local:${gw.port}`, cookie },
    )
    assert.equal(badHostGet.status, 403)
    assert.equal(JSON.parse(badHostGet.body).code, 'INVALID_HOST')
  }

  // 3. Open SSE stream before mutations to verify real-time delta pushes
  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__mvp1-demo&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  assert.equal(sseRes.status, 200)
  const sse = makeSseReader(sseRes)
  await sse.readUntil(/event: repos\.snapshot[\s\S]*"mvp1":true/)
  await sse.readUntil(/event: workbench\.update[\s\S]*"usageByRole":\{/)

  // 4. POST /waive (stage=spec) + idempotent replay + IDEMPOTENCY_CONFLICT
  const stageWaivePayload = {
    repository: 'org/mvp1-demo',
    id: 'waive-stage-spec-1',
    kind: 'stage',
    target: 'spec',
    reason: 'Direct feature plan with secret sk-mvp1-secret-token-774411',
  }
  const waive1Res = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/waive`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(stageWaivePayload),
  })
  assert.equal(waive1Res.status, 200)
  const waive1Text = await waive1Res.text()
  assertNoSecrets(waive1Text)
  const waive1 = JSON.parse(waive1Text)
  assert.equal(waive1.ok, true)
  assert.match(waive1.header.lines, /Specification: Waived by human/)

  // Identical idempotency key + identical payload -> 200 same waiver
  const waiveReplay = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/waive`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(stageWaivePayload),
  })
  assert.equal(waiveReplay.status, 200)
  assert.equal((await waiveReplay.json()).waiver.id, waive1.waiver.id)

  // Same idempotency key + altered payload -> 409 IDEMPOTENCY_CONFLICT
  const waiveConflict = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/waive`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ ...stageWaivePayload, reason: 'Altered reason' }),
  })
  assert.equal(waiveConflict.status, 409)
  assert.equal((await waiveConflict.json()).code, 'IDEMPOTENCY_CONFLICT')

  // 5. Write strict 2-Deliverable + 1-GATE plan (D-001 -> GATE-001 -> D-002)
  const planContent = `# Feature Execution Plan: MVP1 Gateway Pipeline

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: standard
Parent epic/enabler: None
Requirements: FR-001
Depends on: None
Owner: Initiator
Integration owner: Initiator
${waive1.header.lines}
Repository: org/mvp1-demo
Base revision: ${headSha}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | \`GATE-001\` | Build core adapter |
| \`D-002\` | \`TASK-002\` | \`GATE-001\` | None | Build consumer service |

## Human Checkpoints

### GATE-001
- Depends on: \`D-001\`
- Evidence: Core adapter tests green
- Unlocks: \`D-002\`
`
  writeDoc(repoDir, 'mvp1-gw', 'plan.md', planContent, { expectedSlug: 'mvp1-gw' })
  writeDoc(
    repoDir,
    'mvp1-gw',
    'plans/tasks/TASK-001.md',
    makeTaskCard('TASK-001', 'Build core adapter', 'src/adapter.ts', 'tests/adapter.test.ts', headSha),
    { expectedSlug: 'mvp1-gw' },
  )
  writeDoc(
    repoDir,
    'mvp1-gw',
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
    { expectedSlug: 'mvp1-gw' },
  )
  const bundleSha = computePlanBundleSha256(repoDir, 'mvp1-gw', { expectedSlug: 'mvp1-gw' })

  // 6. Passive GET /plan-preview and GET /eval (zero turns, zero disk mutations)
  const turnsBeforePassive = Number(
    (host.domain.db.prepare('SELECT count(*) AS n FROM host_initiative_turns').get() as { n: number }).n,
  )
  const evalsBeforePassive = Number(
    (host.domain.db.prepare('SELECT count(*) AS n FROM host_initiative_evals').get() as { n: number }).n,
  )
  const previewRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/plan-preview`, {
    headers: { cookie },
  })
  assert.equal(previewRes.status, 200)
  const previewText = await previewRes.text()
  assertNoSecrets(previewText)
  const preview = JSON.parse(previewText)
  assert.equal(preview.ok, true)
  assert.equal(preview.planBundleSha256, bundleSha)
  assert.deepEqual(preview.wave1DeliverableIds, ['D-001'])
  assert.equal(preview.graph.deliverables.length, 2)
  assert.equal(preview.graph.gates.length, 1)
  assert.equal(preview.preflight.worktree.clean, true)

  const evalReadRes = await fetch(
    `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/eval?docPath=${encodeURIComponent(PLAN_BUNDLE_DOC_PATH)}`,
    { headers: { cookie } },
  )
  assert.equal(evalReadRes.status, 200)
  const evalRead = await evalReadRes.json()
  assert.equal(evalRead.ok, true)
  assert.equal(evalRead.currentSha256, bundleSha)
  assert.deepEqual(evalRead.evals, [])

  // Passive read zero-turn and zero-disk-mutation guarantee
  assert.equal(
    Number((host.domain.db.prepare('SELECT count(*) AS n FROM host_initiative_turns').get() as { n: number }).n),
    turnsBeforePassive,
  )
  assert.equal(
    Number((host.domain.db.prepare('SELECT count(*) AS n FROM host_initiative_evals').get() as { n: number }).n),
    evalsBeforePassive,
  )
  assert.equal(computePlanBundleSha256(repoDir, 'mvp1-gw', { expectedSlug: 'mvp1-gw' }), bundleSha)

  // Approving without eval/waiver -> 409 EVAL_REQUIRED (or STRUCTURE_CHECK_FAILED)
  const approveWithoutWaiver = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp1-demo', docPath: PLAN_BUNDLE_DOC_PATH, sha256: bundleSha }),
  })
  assert.equal(approveWithoutWaiver.status, 409)
  assert.ok(['STRUCTURE_CHECK_FAILED', 'EVAL_REQUIRED'].includes((await approveWithoutWaiver.json()).code))

  // Waive structure + eval via Gateway POST /waive
  for (const kind of ['structure', 'eval'] as const) {
    const wRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/waive`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        repository: 'org/mvp1-demo',
        id: `waive-${kind}-plan`,
        kind,
        target: PLAN_BUNDLE_DOC_PATH,
        targetSha256: bundleSha,
        reason: `Gateway test ${kind} waiver`,
      }),
    })
    assert.equal(wRes.status, 200)
  }

  // Approve __plan_bundle__
  const approveRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp1-demo', docPath: PLAN_BUNDLE_DOC_PATH, sha256: bundleSha }),
  })
  assert.equal(approveRes.status, 200)
  const approveJson = await approveRes.json()
  assert.equal(approveJson.proposedDeliverables.length, 2)
  assert.equal(approveJson.proposedGates.length, 1)

  // 7. POST /spawn with MVP-1 deliverables + skipGates guardrails
  const skipGateRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/mvp1-demo',
      id: 'sp-skip-gate',
      approvalId: approveJson.approval.id,
      deliverables: [{ deliverableId: 'D-001', selected: true }],
      skipGates: ['GATE-001'],
    }),
  })
  assert.equal(skipGateRes.status, 400)
  assert.equal((await skipGateRes.json()).code, 'GATE_SKIP_FORBIDDEN')

  const escalateRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/mvp1-demo',
      id: 'sp-escalate',
      approvalId: approveJson.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true, expectedWriteSet: ['src/adapter.ts', 'src/unauthorized.ts'] },
      ],
    }),
  })
  assert.equal(escalateRes.status, 400)
  assert.equal((await escalateRes.json()).code, 'WRITE_SET_ESCALATION_FORBIDDEN')

  const removeProtRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/mvp1-demo',
      id: 'sp-prot',
      approvalId: approveJson.approval.id,
      deliverables: [{ deliverableId: 'D-001', selected: true, protectedFiles: [] }],
    }),
  })
  assert.equal(removeProtRes.status, 400)
  assert.equal((await removeProtRes.json()).code, 'PROTECTED_FILES_REMOVAL_FORBIDDEN')

  const depClosureRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/mvp1-demo',
      id: 'sp-dep',
      approvalId: approveJson.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: false },
        { deliverableId: 'D-002', selected: true },
      ],
    }),
  })
  assert.equal(depClosureRes.status, 400)
  assert.equal((await depClosureRes.json()).code, 'DEPENDENCY_CLOSURE_VIOLATION')

  // Valid Wave-1 spawn with deliverables + humanNarrowing + idempotency
  const spawnBody = {
    repository: 'org/mvp1-demo',
    id: 'sp-wave1-1',
    approvalId: approveJson.approval.id,
    deliverables: [
      { deliverableId: 'D-001', selected: true, humanNarrowing: 'Focus on sync path only' },
      { deliverableId: 'D-002', selected: true },
    ],
  }
  const spawnRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(spawnBody),
  })
  assert.equal(spawnRes.status, 200)
  const spawnText = await spawnRes.text()
  assertNoSecrets(spawnText)
  const spawnJson = JSON.parse(spawnText)
  assert.equal(spawnJson.tickets.length, 1)
  assert.equal(spawnJson.tickets[0].deliverableId, 'D-001')
  assert.equal(spawnJson.gates.length, 1)
  assert.equal(spawnJson.gates[0].status, 'pending')

  // Spawn idempotent replay -> 200 identical; altered deliverables -> 409 IDEMPOTENCY_CONFLICT
  const spawnReplay = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(spawnBody),
  })
  assert.equal(spawnReplay.status, 200)
  assert.deepEqual(await spawnReplay.json(), spawnJson)

  const spawnConflict = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      ...spawnBody,
      deliverables: [{ deliverableId: 'D-001', selected: true, humanNarrowing: 'Different narrowing' }],
    }),
  })
  assert.equal(spawnConflict.status, 409)
  assert.equal((await spawnConflict.json()).code, 'IDEMPOTENCY_CONFLICT')

  // SSE pushes pendingGateCount=1 on repo.state, workbench.update, and initiative.update
  await sse.readUntil(/event: repo\.state[\s\S]*"pendingGateCount":1/)
  await sse.readUntil(/event: workbench\.update[\s\S]*"pendingGateCount":1/)
  await sse.readUntil(/event: initiative\.update[\s\S]*"pendingGateCount":1/)

  // 8. POST /gate-approve error mappings (GATE_NOT_FOUND, STALE_GATE_PLAN_BUNDLE, GATE_DEPENDENCIES_UNMET)
  const gateNotFound = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/gate-approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp1-demo', id: 'ga-404', gateId: 'GATE-999' }),
  })
  assert.equal(gateNotFound.status, 404)
  assert.equal((await gateNotFound.json()).code, 'GATE_NOT_FOUND')

  const gateStale = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/gate-approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/mvp1-demo',
      id: 'ga-stale',
      gateId: 'GATE-001',
      planBundleSha256: 'b'.repeat(64),
    }),
  })
  assert.equal(gateStale.status, 409)
  assert.equal((await gateStale.json()).code, 'STALE_GATE_PLAN_BUNDLE')

  const gateUnmet = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/gate-approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/mvp1-demo',
      id: 'ga-unmet',
      gateId: 'GATE-001',
      planBundleSha256: bundleSha,
    }),
  })
  assert.equal(gateUnmet.status, 409)
  assert.equal((await gateUnmet.json()).code, 'GATE_DEPENDENCIES_UNMET')

  // Mark D-001 merged in store and approve GATE-001 -> unlocks D-002 + idempotency + SSE pendingGateCount=0
  const d1 = initStore.getDeliverableByKey(init.id, 'D-001', 'rev-1')!
  initStore.updateDeliverable(d1.id, { status: 'merged' })

  const gateApproveBody = {
    repository: 'org/mvp1-demo',
    id: 'ga-ok-1',
    gateId: 'GATE-001',
    planBundleSha256: bundleSha,
    note: 'Verified adapter PR',
  }
  const gateOkRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/gate-approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(gateApproveBody),
  })
  assert.equal(gateOkRes.status, 200)
  const gateOk = await gateOkRes.json()
  assert.equal(gateOk.gate.status, 'approved')
  assert.equal(gateOk.unlockedDeliverables.length, 1)
  assert.equal(gateOk.unlockedDeliverables[0].deliverableId, 'D-002')

  // Replay identical id -> 200; altered note -> 409 IDEMPOTENCY_CONFLICT
  const gateReplay = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/gate-approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(gateApproveBody),
  })
  assert.equal(gateReplay.status, 200)
  assert.equal((await gateReplay.json()).gate.id, gateOk.gate.id)

  const gateConflict = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/gate-approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ ...gateApproveBody, note: 'Tampered note' }),
  })
  assert.equal(gateConflict.status, 409)
  assert.equal((await gateConflict.json()).code, 'IDEMPOTENCY_CONFLICT')

  await sse.readUntil(/event: repo\.state[\s\S]*"pendingGateCount":0/)

  // 9. POST /deliverable-recover error mappings + valid recovery + idempotency
  const recNotFound = await fetch(
    `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/deliverable-recover`,
    {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        repository: 'org/mvp1-demo',
        id: 'rec-404',
        deliverableId: 'D-999',
        action: 'retry_unlock',
      }),
    },
  )
  assert.equal(recNotFound.status, 404)
  assert.equal((await recNotFound.json()).code, 'DELIVERABLE_NOT_FOUND')

  const recPrecond = await fetch(
    `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/deliverable-recover`,
    {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        repository: 'org/mvp1-demo',
        id: 'rec-409',
        deliverableId: 'D-002',
        action: 'waive_dependency',
        reason: 'No failed upstream',
      }),
    },
  )
  assert.equal(recPrecond.status, 409)
  assert.equal((await recPrecond.json()).code, 'RECOVERY_PRECONDITION_FAILED')

  const recBody = {
    repository: 'org/mvp1-demo',
    id: 'rec-reopen-1',
    deliverableId: 'D-002',
    action: 'reopen_design',
    reason: 'Need clarification',
  }
  const recOk = await fetch(
    `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/deliverable-recover`,
    {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify(recBody),
    },
  )
  assert.equal(recOk.status, 200)
  assert.equal((await recOk.json()).action, 'reopen_design')

  const recReplay = await fetch(
    `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/deliverable-recover`,
    {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify(recBody),
    },
  )
  assert.equal(recReplay.status, 200)

  const recConflict = await fetch(
    `${gw.url}/api/v1/repos/org__mvp1-demo/initiatives/${init.id}/deliverable-recover`,
    {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ ...recBody, reason: 'Changed reason' }),
    },
  )
  assert.equal(recConflict.status, 409)
  assert.equal((await recConflict.json()).code, 'IDEMPOTENCY_CONFLICT')

  // 10. 7-role POST /role-model security + all 7 roles + empty reset + SSE models/behindBase/usageByRole push
  const rmNoCsrf = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/role-model`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp1-demo', role: 'evaluator', model: 'x' }),
  })
  assert.equal(rmNoCsrf.status, 403)
  assert.equal((await rmNoCsrf.json()).code, 'INVALID_CSRF')

  const rmCrossOrigin = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/role-model`, {
    method: 'POST',
    headers: {
      cookie,
      'x-csrf-token': csrfToken,
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ repository: 'org/mvp1-demo', role: 'evaluator', model: 'x' }),
  })
  assert.equal(rmCrossOrigin.status, 403)
  assert.equal((await rmCrossOrigin.json()).code, 'FORBIDDEN_ORIGIN')

  const allRoles = [
    ['main', 'gpt-5-main'],
    ['design', 'gpt-5-design'],
    ['worker', 'gpt-5-worker'],
    ['evaluator', 'gpt-5-eval'],
    ['researcher', 'gpt-5-research'],
    ['verifier-test', 'gpt-5-vtest'],
    ['verifier-check', 'gpt-5-vcheck'],
  ] as const
  for (const [role, model] of allRoles) {
    const rmRes = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/role-model`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/mvp1-demo', role, model }),
    })
    assert.equal(rmRes.status, 200)
    assert.deepEqual(await rmRes.json(), { role, newSessionModel: model })
  }
  await sse.readUntil(/event: workbench\.update[\s\S]*"verifier-check":"gpt-5-vcheck"/)

  // Empty string resets role model to fallback chain
  const rmReset = await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/role-model`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp1-demo', role: 'researcher', model: '' }),
  })
  assert.equal(rmReset.status, 200)
  assert.deepEqual(await rmReset.json(), { role: 'researcher', newSessionModel: 'default' })
  // Fallback chain: researcher -> design ('gpt-5-design')
  await sse.readUntil(/event: workbench\.update[\s\S]*"researcher":"gpt-5-design"/)

  // Mark D-002 behindBase=true and record multi-role token usage -> verify SSE propagates both
  const d2 = initStore.getDeliverableByKey(init.id, 'D-002', 'rev-1')!
  initStore.updateDeliverable(d2.id, { behindBase: true })
  host.supervision.recordUsage({ role: 'evaluator', threadId: 'eval-th-1', turnId: 'eval-turn-1', total: 420 })
  host.supervision.recordUsage({ role: 'researcher', threadId: 'res-th-1', turnId: 'res-turn-1', total: 150 })
  host.supervision.recordUsage({
    role: 'verifier-test',
    ticketId: spawnJson.tickets[0].ticketId,
    threadId: 'vt-th-1',
    turnId: 'vt-turn-1',
    total: 310,
  })
  host.supervision.recordUsage({ role: 'verifier-check', threadId: 'vc-th-1', turnId: 'vc-turn-1', total: 95 })
  await sse.readUntil(/event: repo\.state[\s\S]*"behindBaseCount":1/)
  await sse.readUntil(/event: workbench\.update[\s\S]*"behindBaseCount":1[\s\S]*"evaluator":420[\s\S]*"verifier-check":95/)
  await sse.readUntil(/event: initiative\.update[\s\S]*"behindBaseCount":1/)

  // 11. Trace endpoints expose MVP-1 fields with zero secret/Bearer leakage
  const traceInitText = await (
    await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/trace?initiative=mvp1-gw`, { headers: { cookie } })
  ).text()
  assertNoSecrets(traceInitText)
  const traceInit = JSON.parse(traceInitText)
  assert.equal(traceInit.usageByRole.evaluator, 420)
  assert.equal(traceInit.models['verifier-check'], 'gpt-5-vcheck')
  assert.equal(traceInit.behindBaseCount, 1)
  assert.equal(traceInit.gates.length, 1)
  assert.equal(traceInit.deliverables.length, 2)

  const traceTicketText = await (
    await fetch(
      `${gw.url}/api/v1/repos/org__mvp1-demo/trace?ticket=${encodeURIComponent(spawnJson.tickets[0].ticketId)}`,
      { headers: { cookie } },
    )
  ).text()
  assertNoSecrets(traceTicketText)
  assert.equal(JSON.parse(traceTicketText).tickets[0].deliverable.deliverableId, 'D-001')

  const tracesText = await (
    await fetch(`${gw.url}/api/v1/repos/org__mvp1-demo/traces?limit=20`, { headers: { cookie } })
  ).text()
  assertNoSecrets(tracesText)
  assert.equal(JSON.parse(tracesText).usageByRole.evaluator, 420)

  // Verify zero Bearer token or model secret anywhere in SSE stream buffer
  assertNoSecrets(sse.buffer())
  assert.ok(seenResponses.length > 0)
})

test('MVP-1 Gateway maps every frozen §3 error code to its exact HTTP status, forwards POST/GET eval options, and scrubs Bearer tokens from error payloads', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp1-errs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.GW_MVP1_ERR_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.GW_MVP1_ERR_KEY = 'sk-err-secret-556677'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.GW_MVP1_ERR_KEY
    else process.env.GW_MVP1_ERR_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  const cfgFile = join(cfgDir, '01-err.json')
  writeRepoConfig(cfgFile, 'org/err-map', repoDir, 'GW_MVP1_ERR_KEY')
  const cfg = loadConfig(cfgFile)
  const dir = instanceDir(cfg)
  privateDir(dir)

  let nextErrorMessage: string | null = null
  const capturedCalls: Array<{ action: string; body: Record<string, unknown> }> = []
  let mockBearer = ''

  const stopMock = await serve(dir, cfg.repository, async (action, body) => {
    capturedCalls.push({ action, body })
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-err',
        repo: cfg.repository,
        instanceId: 'inst-err',
        remoteWrites: false,
        githubAccount: null,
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
        tokens: { main: 0, design: 0, worker: 0, evaluator: 0, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        usageByRole: { main: 0, design: 0, worker: 0, evaluator: 0, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        models: { main: null, design: null, worker: null, evaluator: null, researcher: null, 'verifier-test': null, 'verifier-check': null },
        tickets: [],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
        deniedTargets: [],
      }
    }
    if (action === 'initiatives-list') return { repo: cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-err', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    if (nextErrorMessage !== null) {
      const msg = nextErrorMessage
      nextErrorMessage = null
      throw new Error(msg)
    }
    if (action === 'initiative-eval') {
      if (body.mode === 'read') {
        return { ok: true, initiativeId: 'i1', slug: 's1', docPath: body.docPath ?? null, evals: [], latest: null }
      }
      return {
        ok: false,
        id: body.id,
        initiativeId: 'i1',
        slug: 's1',
        docPath: body.docPath,
        targetSha256: 'a'.repeat(64),
        status: 'infra_error',
        eval: { id: 'e1', verdict: 'infra_error' },
        rounds: [],
        autoRevised: false,
        roundsUsed: 0,
        maxRounds: 2,
      }
    }
    return { ok: true, action, body }
  })
  t.after(() => stopMock())
  mockBearer = (JSON.parse(readFileSync(join(dir, 'instance.json'), 'utf8')) as { key: string }).key

  const gw = await createWebGateway({ configPath: cfgDir })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  // Verify POST /eval passes docPath, workType, autoRevise, mode:'run' and preserves HTTP 200 on infra_error
  const evalRunRes = await fetch(`${gw.url}/api/v1/repos/org__err-map/initiatives/i1/eval`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/err-map',
      id: 'eval-run-1',
      docPath: 'spec.md',
      workType: 'feature',
      autoRevise: false,
    }),
  })
  assert.equal(evalRunRes.status, 200)
  const evalRunJson = await evalRunRes.json()
  assert.equal(evalRunJson.ok, false)
  assert.equal(evalRunJson.status, 'infra_error')
  const lastEvalCall = capturedCalls.findLast((c) => c.action === 'initiative-eval')!
  assert.deepEqual(lastEvalCall.body, {
    repo: 'org/err-map',
    id: 'eval-run-1',
    initiative: 'i1',
    docPath: 'spec.md',
    workType: 'feature',
    autoRevise: false,
    mode: 'run',
  })

  // Verify GET /eval passes mode:'read' and optional docPath
  const evalGetRes = await fetch(`${gw.url}/api/v1/repos/org__err-map/initiatives/i1/eval?docPath=intent.md`, {
    headers: { cookie },
  })
  assert.equal(evalGetRes.status, 200)
  const lastEvalReadCall = capturedCalls.findLast((c) => c.action === 'initiative-eval')!
  assert.deepEqual(lastEvalReadCall.body, {
    repo: 'org/err-map',
    initiative: 'i1',
    docPath: 'intent.md',
    mode: 'read',
  })

  // Exhaustively verify ALL 39 frozen error code -> HTTP status mappings from api-contract-mvp1.md §3
  const expectedMappings: ReadonlyArray<readonly [string, number, string?]> = [
    ['INVALID_PLAN_APPROVAL_TARGET', 400],
    ['INVALID_STAGE', 400],
    ['PLAN_GRAPH_INVALID', 400],
    ['WAIVER_HEADER_MALFORMED', 400],
    ['WRITE_SET_ESCALATION_FORBIDDEN', 400],
    ['PROTECTED_FILES_REMOVAL_FORBIDDEN', 400],
    ['GATE_SKIP_FORBIDDEN', 400],
    ['DEPENDENCY_CLOSURE_VIOLATION', 400],
    ['UNKNOWN_DELIVERABLE', 400, 'UNKNOWN_DELIVERABLE: Unknown deliverable ID in spawn selection: D-999'],
    ['EMPTY_SELECTION', 400],
    ['INVALID_SPAWN_SELECTION', 400],
    ['INVALID_RECOVERY_ACTION', 400],
    ['REPO_MISMATCH', 400],
    ['WAIVER_FORGED_OR_UNKNOWN', 403],
    ['WAIVER_HASH_MISMATCH', 403],
    ['INITIATIVE_NOT_FOUND', 404],
    ['DOC_NOT_FOUND', 404],
    ['GATE_NOT_FOUND', 404],
    ['DELIVERABLE_NOT_FOUND', 404],
    ['TICKET_NOT_FOUND', 404],
    ['TRACE_NOT_FOUND', 404],
    ['DOC_HASH_MISMATCH', 409, `DOC_HASH_MISMATCH: changed (expected ${'1'.repeat(64)}, current ${'2'.repeat(64)})`],
    ['APPROVAL_REQUIRED', 409],
    ['APPROVAL_STALE', 409],
    ['UPSTREAM_STAGE_REQUIRED', 409],
    ['EVAL_REQUIRED', 409],
    ['STRUCTURE_CHECK_FAILED', 409],
    ['STALE_GATE_PLAN_BUNDLE', 409],
    ['GATE_DEPENDENCIES_UNMET', 409],
    ['DIRTY_WORKTREE', 409],
    ['UNPUSHED_COMMITS', 409],
    ['BASE_DRIFT_CONFLICT', 409],
    ['RECOVERY_PRECONDITION_FAILED', 409],
    ['IDEMPOTENCY_CONFLICT', 409],
    ['INITIATIVE_ARCHIVED', 409],
    ['LEGACY_HOST', 422],
    ['PYTHON_UNAVAILABLE', 503],
    ['SKILLS_SOURCE_UNAVAILABLE', 503],
    ['HOST_UNAVAILABLE', 503],
  ]

  for (const [code, expectedStatus, customMsg] of expectedMappings) {
    // Inject Bearer key & model secret into error message to prove redaction
    nextErrorMessage =
      (customMsg ?? `${code}: simulated host rejection`) + ` bearer=${mockBearer} key=sk-err-secret-556677`
    const res = await fetch(`${gw.url}/api/v1/repos/org__err-map/initiatives/i1/waive`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        repository: 'org/err-map',
        id: `err-${code}`,
        kind: 'stage',
        target: 'spec',
        reason: 'test',
      }),
    })
    assert.equal(res.status, expectedStatus, `Expected HTTP ${expectedStatus} for ${code}`)
    const raw = await res.text()
    assert.equal(raw.includes(mockBearer), false, `Host Bearer key leaked in ${code} error payload`)
    assert.equal(raw.includes('sk-err-secret-556677'), false, `Model secret leaked in ${code} error payload`)
    const body = JSON.parse(raw)
    assert.equal(body.code, code)
    if (code === 'DOC_HASH_MISMATCH') {
      assert.equal(body.currentSha256, '2'.repeat(64))
    }
  }
})

test('Multi-repo pool degrades Phase B/Phase A/legacy/runtime-unknown hosts smoothly without error state or affecting sibling MVP-1 repos', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp1-degrade-'))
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

  const rMvp1 = setupRepo('01-mvp1', 'org/mvp1-sibling')
  const rPhaseB = setupRepo('02-phaseb', 'org/phase-b-only')
  const rPhaseA = setupRepo('03-phasea', 'org/phase-a-only')
  const rLegacy = setupRepo('04-legacy', 'org/old-legacy')
  const rDowngrade = setupRepo('05-downgrade', 'org/runtime-downgrade')

  let mvp1BehindBase = 1
  const stopMvp1 = await serve(rMvp1.dir, rMvp1.cfg.repository, async (action, body) => {
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-m1',
        repo: rMvp1.cfg.repository,
        instanceId: 'inst-m1',
        remoteWrites: false,
        githubAccount: null,
        sdlcSource: { source: 'vendor', root: '/v', revision: 'abc', available: true, error: null },
        pendingGateCount: 2,
        behindBaseCount: mvp1BehindBase,
        slots: {
          worker: { occupied: 0, limit: 4, standardLimit: 3 },
          design: { active: 0, limit: 2 },
          evaluator: { active: 0, limit: 2 },
          researcher: { active: 0, limit: 2 },
          verifier: { active: 0, limit: 1 },
        },
        tokens: { main: 10, design: 5, worker: 20, evaluator: 3, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        usageByRole: { main: 10, design: 5, worker: 20, evaluator: 3, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        models: { main: 'm1', design: 'd1', worker: 'w1', evaluator: 'e1', researcher: null, 'verifier-test': null, 'verifier-check': null },
        tickets: [],
        activeInitiatives: [{ id: 'i1', slug: 's1', stage: 'executing', pendingGateCount: 2, behindBaseCount: mvp1BehindBase, blockedDeliverableCount: 0 }],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
        deniedTargets: [],
      }
    }
    if (action === 'initiatives-list') return { repo: rMvp1.cfg.repository, initiatives: [] }
    if (action === 'initiative-plan-preview') return { ok: true, repo: rMvp1.cfg.repository, initiativeId: String(body.initiative) }
    if (action === 'initiative-waive') return { ok: true, id: body.id, waiver: { id: 'W-1' }, header: null }
    if (action === 'workbench-activity') return { instanceId: 'inst-m1', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  const stopPhaseB = await serve(rPhaseB.dir, rPhaseB.cfg.repository, async (action, body) => {
    if (action === 'workbench-view') {
      // Phase B / MVP-0 host: has initiatives, but NO usageByRole and NO sdlcSource
      return {
        version: 1,
        stream: 's-pb',
        repo: rPhaseB.cfg.repository,
        instanceId: 'inst-pb',
        remoteWrites: false,
        githubAccount: null,
        slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
        tokens: { main: 5, worker: 0, design: 0 },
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
    if (action === 'role-model') return { role: body.role, newSessionModel: String(body.model || 'default') }
    if (action === 'workbench-activity') return { instanceId: 'inst-pb', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  const stopPhaseA = await serve(rPhaseA.dir, rPhaseA.cfg.repository, async (action) => {
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-pa',
        repo: rPhaseA.cfg.repository,
        instanceId: 'inst-pa',
        remoteWrites: false,
        githubAccount: null,
        slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
        tokens: { main: 1, worker: 0, design: 0 },
        models: { main: null, worker: null, design: null },
        tickets: [],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
        deniedTargets: [],
      }
    }
    if (action === 'workbench-activity') return { instanceId: 'inst-pa', latestSeq: 0, items: [] }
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

  const stopDowngrade = await serve(rDowngrade.dir, rDowngrade.cfg.repository, async (action) => {
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-dg',
        repo: rDowngrade.cfg.repository,
        instanceId: 'inst-dg',
        remoteWrites: false,
        githubAccount: null,
        sdlcSource: { source: 'vendor', root: '/v', revision: 'abc', available: true, error: null },
        pendingGateCount: 0,
        behindBaseCount: 0,
        slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
        tokens: { main: 0, design: 0, worker: 0, evaluator: 0, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        usageByRole: { main: 0, design: 0, worker: 0, evaluator: 0, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        models: { main: null, design: null, worker: null, evaluator: null, researcher: null, 'verifier-test': null, 'verifier-check': null },
        tickets: [],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
        deniedTargets: [],
      }
    }
    if (action === 'initiatives-list') return { repo: rDowngrade.cfg.repository, initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-dg', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    throw new Error('Unknown command')
  })

  t.after(async () => {
    await Promise.all([stopMvp1(), stopPhaseB(), stopPhaseA(), stopLegacy(), stopDowngrade()])
  })

  const gw = await createWebGateway({ configPath: cfgDir, activePollMs: 80, idlePollMs: 250 })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  // Open SSE stream to observe repo.state transitions on runtime downgrade & sibling updates
  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__mvp1-sibling&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  const sse = makeSseReader(sseRes)
  await sse.readUntil(/event: repos\.snapshot/)

  const listRepos = async () =>
    ((await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as { repos: Array<any> }).repos

  const initialRepos = await listRepos()
  const byRepo = (name: string) => initialRepos.find((r) => r.repository === name)

  assert.equal(byRepo('org/mvp1-sibling').state, 'connected')
  assert.equal(byRepo('org/mvp1-sibling').capabilities.mvp1, true)
  assert.equal(byRepo('org/mvp1-sibling').pendingGateCount, 2)
  assert.equal(byRepo('org/mvp1-sibling').behindBaseCount, 1)

  assert.equal(byRepo('org/phase-b-only').state, 'connected')
  assert.equal(byRepo('org/phase-b-only').capabilities.initiatives, true)
  assert.equal(byRepo('org/phase-b-only').capabilities.mvp1, false)
  assert.equal(byRepo('org/phase-b-only').pendingGateCount, 0)
  assert.equal(byRepo('org/phase-b-only').behindBaseCount, 0)

  assert.equal(byRepo('org/phase-a-only').state, 'connected')
  assert.equal(byRepo('org/phase-a-only').capabilities.initiatives, false)
  assert.equal(byRepo('org/phase-a-only').capabilities.mvp1, false)

  assert.equal(byRepo('org/old-legacy').state, 'legacy')
  assert.equal(byRepo('org/old-legacy').legacy, true)
  assert.equal(byRepo('org/old-legacy').capabilities.mvp1, false)
  assert.equal(byRepo('org/old-legacy').pendingGateCount, 0)
  assert.equal(byRepo('org/old-legacy').behindBaseCount, 0)

  assert.equal(byRepo('org/runtime-downgrade').state, 'connected')
  assert.equal(byRepo('org/runtime-downgrade').capabilities.mvp1, true)

  // Every MVP-1 route on Phase B, Phase A, and legacy hosts returns 422 LEGACY_HOST
  const nonMvp1Targets = [
    ['org__phase-b-only', 'org/phase-b-only', 'connected'],
    ['org__phase-a-only', 'org/phase-a-only', 'connected'],
    ['org__old-legacy', 'org/old-legacy', 'legacy'],
  ] as const

  for (const [repoKey, repoName, expectedState] of nonMvp1Targets) {
    const pp = await fetch(`${gw.url}/api/v1/repos/${repoKey}/initiatives/i1/plan-preview`, { headers: { cookie } })
    assert.equal(pp.status, 422)
    assert.equal((await pp.json()).code, 'LEGACY_HOST')

    const evGet = await fetch(`${gw.url}/api/v1/repos/${repoKey}/initiatives/i1/eval`, { headers: { cookie } })
    assert.equal(evGet.status, 422)
    assert.equal((await evGet.json()).code, 'LEGACY_HOST')

    for (const [suffix, extra] of [
      ['waive', { id: 'w1', kind: 'stage', target: 'spec', reason: 'r' }],
      ['eval', { id: 'e1', docPath: 'intent.md' }],
      ['gate-approve', { id: 'g1', gateId: 'GATE-001' }],
      ['deliverable-recover', { id: 'r1', deliverableId: 'D-001', action: 'retry_unlock' }],
    ] as const) {
      const res = await fetch(`${gw.url}/api/v1/repos/${repoKey}/initiatives/i1/${suffix}`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: repoName, ...extra }),
      })
      assert.equal(res.status, 422, `${repoKey}/${suffix} should return 422`)
      const json = await res.json()
      assert.equal(json.code, 'LEGACY_HOST')
      assert.equal(json.error, 'Connected host does not support MVP-1 SDLC orchestration commands')
    }

    // MVP-1-only role-model returns 422 LEGACY_HOST on non-MVP-1 host
    const rmEval = await fetch(`${gw.url}/api/v1/repos/${repoKey}/role-model`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: repoName, role: 'evaluator', model: 'm-x' }),
    })
    assert.equal(rmEval.status, 422)
    assert.equal((await rmEval.json()).code, 'LEGACY_HOST')

    // Repo state NEVER flips to 'error'
    const current = (await listRepos()).find((r) => r.repository === repoName)
    assert.equal(current.state, expectedState)
  }

  // Legacy capabilities on Phase B / Phase A / Legacy hosts remain intact
  assert.equal((await fetch(`${gw.url}/api/v1/repos/org__phase-b-only/initiatives`, { headers: { cookie } })).status, 200)
  assert.equal(
    (
      await fetch(`${gw.url}/api/v1/repos/org__phase-b-only/role-model`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: 'org/phase-b-only', role: 'design', model: 'legacy-design-model' }),
      })
    ).status,
    200,
  )
  assert.equal((await fetch(`${gw.url}/api/v1/repos/org__phase-a-only/workbench`, { headers: { cookie } })).status, 200)
  assert.equal((await fetch(`${gw.url}/api/v1/repos/org__old-legacy/workbench`, { headers: { cookie } })).status, 200)
  assert.equal(
    (
      await fetch(`${gw.url}/api/v1/repos/org__old-legacy/say`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: 'org/old-legacy', id: 'leg-say-1', text: 'still works' }),
      })
    ).status,
    200,
  )

  // Runtime unknown-command downgrade: repo stays connected (NOT error), flips capabilities.mvp1=false, pushes repo.state
  const dgRes = await fetch(`${gw.url}/api/v1/repos/org__runtime-downgrade/initiatives/i1/waive`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/runtime-downgrade', id: 'dg-w1', kind: 'stage', target: 'spec', reason: 'r' }),
  })
  assert.equal(dgRes.status, 422)
  assert.equal((await dgRes.json()).code, 'LEGACY_HOST')

  await sse.readUntil(/event: repo\.state[\s\S]*"repository":"org\/runtime-downgrade"[\s\S]*"state":"connected"[\s\S]*"mvp1":false/)
  const afterDg = (await listRepos()).find((r) => r.repository === 'org/runtime-downgrade')
  assert.equal(afterDg.state, 'connected')
  assert.equal(afterDg.capabilities.initiatives, true)
  assert.equal(afterDg.capabilities.mvp1, false)

  // Sibling MVP-1 repo stays 100% healthy and continues serving routes + SSE updates
  const mvp1Preview = await fetch(`${gw.url}/api/v1/repos/org__mvp1-sibling/initiatives/i1/plan-preview`, {
    headers: { cookie },
  })
  assert.equal(mvp1Preview.status, 200)
  const mvp1Waive = await fetch(`${gw.url}/api/v1/repos/org__mvp1-sibling/initiatives/i1/waive`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/mvp1-sibling', id: 'm1-w1', kind: 'stage', target: 'spec', reason: 'ok' }),
  })
  assert.equal(mvp1Waive.status, 200)

  mvp1BehindBase = 3
  await sse.readUntil(/event: repo\.state[\s\S]*"repository":"org\/mvp1-sibling"[\s\S]*"behindBaseCount":3/)
  await sse.readUntil(/event: workbench\.update[\s\S]*"repository":"org\/mvp1-sibling"[\s\S]*"behindBaseCount":3/)
  const sibling = (await listRepos()).find((r) => r.repository === 'org/mvp1-sibling')
  assert.equal(sibling.state, 'connected')
  assert.equal(sibling.capabilities.mvp1, true)
  assert.equal(sibling.behindBaseCount, 3)
})

test('MVP-1 Gateway & RepoPool honor per-command timeout override on long initiative-eval and keep healthy Host connected (504 HOST_TIMEOUT, never state=error) on RPC timeout', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-mvp1-timeout-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  const prevKey = process.env.GW_MVP1_TEST_KEY
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  process.env.GW_MVP1_TEST_KEY = 'sk-mvp1-timeout-secret-9988'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.GW_MVP1_TEST_KEY
    else process.env.GW_MVP1_TEST_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  const distDir = join(root, 'dist')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(distDir, { recursive: true })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  initCleanGitRepo(repoDir)

  const cfgFile = join(cfgDir, '01-timeout.json')
  writeRepoConfig(cfgFile, 'org/timeout-repo', repoDir)
  const cfg = loadConfig(cfgFile)
  const hostState = instanceDir(cfg)
  privateDir(hostState)

  let evalDelayMs = 260
  const stopHost = await serve(hostState, 'org/timeout-repo', async (action, body) => {
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-timeout',
        repo: 'org/timeout-repo',
        instanceId: 'inst-timeout',
        remoteWrites: false,
        githubAccount: null,
        sdlcSource: { source: 'vendor', root: 'vendor/sdlc-tickets', revision: '32e5f1c', available: true, error: null },
        usageByRole: { main: 0, design: 0, worker: 0, evaluator: 0, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        tokens: { main: 0, design: 0, worker: 0, evaluator: 0, researcher: 0, 'verifier-test': 0, 'verifier-check': 0 },
        models: { main: null, design: null, worker: null, evaluator: null, researcher: null, 'verifier-test': null, 'verifier-check': null },
        pendingGateCount: 0,
        behindBaseCount: 0,
        tickets: [],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
      }
    }
    if (action === 'initiatives-list') return { repo: 'org/timeout-repo', initiatives: [] }
    if (action === 'workbench-activity') return { instanceId: 'inst-timeout', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    if (action === 'initiative-eval') {
      await delay(evalDelayMs)
      return {
        ok: true,
        id: body.id,
        initiativeId: body.initiative,
        slug: 'slow-eval',
        docPath: body.docPath,
        targetSha256: 'a'.repeat(64),
        status: 'ready',
        eval: { id: 'ev-slow-1', verdict: 'READY', score: 92, round: 1 },
        rounds: [],
        autoRevised: false,
        roundsUsed: 1,
        maxRounds: 2,
      }
    }
    throw Error('Unknown command: ' + action)
  })
  t.after(() => stopHost())

  // Configure Gateway with a short per-command evalTimeoutMs (150ms) to verify BOTH timeout non-poisoning
  // AND explicit RepoPool.command() timeout override succeeding beyond that ceiling!
  const gw = await createWebGateway({
    configPath: cfgDir,
    distDir,
    autoStartDefault: false,
    keepDaemons: true,
    activePollMs: 120,
    idlePollMs: 500,
    evalTimeoutMs: 150,
  })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  const sseRes = await fetch(`${gw.url}/api/v1/stream?focus=org__timeout-repo`, { headers: { cookie } })
  assert.equal(sseRes.status, 200)
  const sse = makeSseReader(sseRes)
  t.after(() => sseRes.body?.cancel().catch(() => {}))
  await sse.readUntil(/event: repos\.snapshot/)

  // 1. Slow POST /eval exceeds 150ms -> returns 504 HOST_TIMEOUT, NEVER poisons healthy Host into state='error'
  const timedOutRes = await fetch(`${gw.url}/api/v1/repos/org__timeout-repo/initiatives/i1/eval`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/timeout-repo', id: 'eval-timeout-1', docPath: 'spec.md' }),
  })
  assert.equal(timedOutRes.status, 504)
  const timedOutJson = await timedOutRes.json()
  assert.equal(timedOutJson.code, 'HOST_TIMEOUT')

  const reposAfterTimeout = (
    (await (await fetch(`${gw.url}/api/v1/repos`, { headers: { cookie } })).json()) as { repos: any[] }
  ).repos
  const repoAfterTimeout = reposAfterTimeout.find((r) => r.repository === 'org/timeout-repo')
  assert.equal(repoAfterTimeout.state, 'connected', 'Healthy Host MUST stay connected after RPC timeout')
  assert.equal(repoAfterTimeout.capabilities.mvp1, true)
  assert.doesNotMatch(sse.buffer(), /"state":"error"/, 'Must NOT broadcast repo.state=error on timeout of healthy Host')

  // 2. Subsequent fast workbench call works immediately on the same healthy Host without reconnect/restart
  const wbAfterTimeout = await fetch(`${gw.url}/api/v1/repos/org__timeout-repo/workbench`, { headers: { cookie } })
  assert.equal(wbAfterTimeout.status, 200)

  // 3. Explicit per-command timeoutMs override on RepoPool.command() allows the 260ms eval to succeed!
  const overrideRes = await gw.pool.command(
    'org__timeout-repo',
    'initiative-eval',
    { repo: 'org/timeout-repo', id: 'eval-override-1', initiative: 'i1', docPath: 'spec.md', mode: 'run' },
    { timeoutMs: 2_000 },
  )
  assert.equal(overrideRes.ok, true)
  assert.equal(overrideRes.status, 'ready')

  // 4. And when eval finishes within Gateway evalTimeoutMs (e.g. fast 40ms), POST /eval returns 200 cleanly!
  evalDelayMs = 40
  const okEvalRes = await fetch(`${gw.url}/api/v1/repos/org__timeout-repo/initiatives/i1/eval`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/timeout-repo', id: 'eval-ok-2', docPath: 'spec.md' }),
  })
  assert.equal(okEvalRes.status, 200)
  assert.equal((await okEvalRes.json()).status, 'ready')
})
