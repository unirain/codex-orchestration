import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

function writeRepoConfig(file: string, repo: string, repoDir: string) {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv: 'GW_PB_TEST_KEY',
      provider: 'openai',
    }),
    { mode: 0o600 },
  )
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

function makeGwTaskCard(id: string, title: string, writeFile: string, testFile: string): string {
  return `# Task Plan: ${title}

ID: ${id}
Status: READY FOR AGENT
Parent: FEAT-001
Requirements: FR-001
Depends on: None
Parallel group: wave-1
Parallelization class: Parallel
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/pb-demo
Base revision: 073a9af910d561b2c614202ba601a547983a9520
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
Standard fixture.

## Implementation Boundary
Stay inside expected write set.

## Planned Steps
1. Implement ${title}.

## Tests and Evals
- Commands: \`node --test ${testFile}\`
- Test files to add/update: \`${testFile}\`

## Completion Evidence
Test logs passing with 0 failures.

## Stop Conditions
Stop if blocked.

## Risks and Escalation
Escalate to Initiator.

## Required Handoff
Execution report.
`
}

async function waiveGwDoc(host: Host, initId: string, docPath: string, sha256: string, tag: string) {
  await host.command('initiative-waive', {
    id: `gw-ws-${tag}`,
    initiative: initId,
    kind: 'structure',
    target: docPath,
    targetSha256: sha256,
    reason: 'gateway fixture structure waiver',
  })
  await host.command('initiative-waive', {
    id: `gw-we-${tag}`,
    initiative: initId,
    kind: 'eval',
    target: docPath,
    targetSha256: sha256,
    reason: 'gateway fixture eval waiver',
  })
}

test('Phase B Gateway proxies all 6 initiative routes, 3-way trace, CSRF/Origin/repo checks, hash/idempotency errors, and SSE initiative.update', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-pb-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  const prevKey = process.env.GW_PB_TEST_KEY
  process.env.GW_PB_TEST_KEY = 'sk-gw-pb-secret-998877'
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
    if (prevKey === undefined) delete process.env.GW_PB_TEST_KEY
    else process.env.GW_PB_TEST_KEY = prevKey
  })

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  const distDir = join(root, 'dist')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(distDir, { recursive: true })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>pb-ui</body></html>')

  const cfgFile = join(cfgDir, '01-pb.json')
  writeRepoConfig(cfgFile, 'org/pb-demo', repoDir)
  const cfg = loadConfig(cfgFile)
  const hostState = instanceDir(cfg)
  privateDir(hostState)

  const host = new Host(cfg, hostState)
  const stopHostServer = await serve(hostState, cfg.repository, (action, body) => host.command(action, body))
  t.after(async () => {
    await stopHostServer()
    await host.close()
  })

  // Seed one initiative + strict plan.md + task cards (with a secret inside to verify redaction)
  const initStore = new InitiativeStore(host.domain.db)
  const init = initStore.create({ title: '达人知识图谱', slug: 'creator-kg', stage: 'plan' })
  const specWaiver: any = await host.command('initiative-waive', {
    id: 'gw-waive-spec-stage',
    initiative: init.id,
    kind: 'stage',
    target: 'spec',
    reason: 'Gateway Phase B fixture plan-only initiative',
  })
  const planV1Content = `# Feature Execution Plan: Creator KG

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
${specWaiver.header.lines}
Repository: org/pb-demo
Base revision: 073a9af910d561b2c614202ba601a547983a9520

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | None | Build Graph Store: Add nodes and edges (key=sk-gw-pb-secret-998877) |
| \`D-002\` | \`TASK-002\` | None | None | Add Query API: Read graph neighbors |

## Human Checkpoints
None.
`
  const planV1 = writeDoc(repoDir, 'creator-kg', 'plan.md', planV1Content, { expectedSlug: 'creator-kg' })
  writeDoc(
    repoDir,
    'creator-kg',
    'plans/tasks/TASK-001.md',
    makeGwTaskCard('TASK-001', 'Build Graph Store', 'src/graph-store.ts', 'tests/graph-store.test.ts'),
    { expectedSlug: 'creator-kg' },
  )
  writeDoc(
    repoDir,
    'creator-kg',
    'plans/tasks/TASK-002.md',
    makeGwTaskCard('TASK-002', 'Add Query API', 'src/query-api.ts', 'tests/query-api.test.ts'),
    { expectedSlug: 'creator-kg' },
  )
  const planBundleShaV1 = computePlanBundleSha256(repoDir, 'creator-kg', { expectedSlug: 'creator-kg' })
  await waiveGwDoc(host, init.id, PLAN_BUNDLE_DOC_PATH, planBundleShaV1, 'v1')

  const gw = await createWebGateway({ configPath: cfgDir, distDir, activePollMs: 100, idlePollMs: 300 })
  t.after(() => gw.close())

  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)
  const bearerKey = JSON.parse(
    await import('node:fs/promises').then((fs) => fs.readFile(join(hostState, 'instance.json'), 'utf8')),
  ).key as string

  // 1. Capabilities advertise initiatives: true
  const reposJson = (await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as any
  assert.equal(reposJson.repos[0].capabilities.initiatives, true)
  assert.equal(reposJson.repos[0].activeInitiatives, 1)

  // 2. Open SSE stream and verify workbench.update + initiative.update + afterSeq replay
  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(gw.url + '/api/v1/stream?repo=org__pb-demo&afterSeq=0', {
    headers: { cookie },
    signal: ac.signal,
  })
  assert.equal(sseRes.status, 200)
  const reader = sseRes.body!.getReader()
  const decoder = new TextDecoder()
  let sseBuf = ''
  const readUntil = async (pattern: RegExp, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs
    while (!pattern.test(sseBuf)) {
      const rem = deadline - Date.now()
      if (rem <= 0) throw new Error('Timed out waiting for SSE pattern: ' + pattern)
      const chunk = await Promise.race([
        reader.read(),
        delay(rem).then(() => ({ done: true, value: undefined })),
      ])
      if (chunk.value) sseBuf += decoder.decode(chunk.value, { stream: true })
      else if (chunk.done) break
    }
    assert.match(sseBuf, pattern)
  }

  await readUntil(/event: workbench\.update/)
  await readUntil(/event: initiative\.update[\s\S]*"slug":"creator-kg"/)

  // 3. Security guards across Phase B POST routes
  for (const suffix of ['message', 'approve', 'spawn', 'archive']) {
    const route = `${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/${suffix}`
    const unauth = await fetch(route, { method: 'POST', body: '{}' })
    assert.equal(unauth.status, 401)

    const noCsrf = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/pb-demo' }),
    })
    assert.equal(noCsrf.status, 403)
    assert.equal((await noCsrf.json()).code, 'INVALID_CSRF')

    const crossSite = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/pb-demo' }),
    })
    assert.equal(crossSite.status, 403)
    assert.equal((await crossSite.json()).code, 'FORBIDDEN_ORIGIN')

    const badRepo = await fetch(route, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/wrong' }),
    })
    assert.equal(badRepo.status, 400)
    assert.equal((await badRepo.json()).code, 'REPO_MISMATCH')
  }

  // 4. GET initiatives & initiative-show (no secrets, no Bearer, no provider fields)
  const listRes = await fetch(gw.url + '/api/v1/repos/org__pb-demo/initiatives', { headers: { cookie } })
  assert.equal(listRes.status, 200)
  const listText = await listRes.text()
  assert.equal(listText.includes(bearerKey), false)
  assert.equal(JSON.parse(listText).initiatives[0].slug, 'creator-kg')

  const showRes = await fetch(gw.url + '/api/v1/repos/org__pb-demo/initiatives/creator-kg', { headers: { cookie } })
  assert.equal(showRes.status, 200)
  const showText = await showRes.text()
  assert.equal(showText.includes(bearerKey), false)
  assert.equal(showText.includes('sk-gw-pb-secret-998877'), false)
  assert.match(showText, /\[REDACTED\]/)

  const notFound = await fetch(gw.url + '/api/v1/repos/org__pb-demo/initiatives/nonexistent', { headers: { cookie } })
  assert.equal(notFound.status, 404)
  assert.equal((await notFound.json()).code, 'INITIATIVE_NOT_FOUND')

  // 5. POST message + idempotency
  const msgPayload = { repository: 'org/pb-demo', id: 'pb-msg-1', text: 'Refine node schema' }
  const msg1 = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/message`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(msgPayload),
  })
  assert.equal(msg1.status, 200)
  const msg1Json = await msg1.json()
  assert.equal(msg1Json.status, 'queued')

  const msgConflict = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/message`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ ...msgPayload, text: 'Different text' }),
  })
  assert.equal(msgConflict.status, 409)
  assert.equal((await msgConflict.json()).code, 'IDEMPOTENCY_CONFLICT')

  // 6. POST approve (direct plan.md -> 400 INVALID_PLAN_APPROVAL_TARGET, hash mismatch 409, missing doc 404, valid __plan_bundle__ 200)
  const invalidPlanTarget = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/pb-demo', docPath: 'plan.md', sha256: planV1.sha256 }),
  })
  assert.equal(invalidPlanTarget.status, 400)
  assert.equal((await invalidPlanTarget.json()).code, 'INVALID_PLAN_APPROVAL_TARGET')

  const badHash = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/pb-demo', docPath: PLAN_BUNDLE_DOC_PATH, sha256: 'a'.repeat(64) }),
  })
  assert.equal(badHash.status, 409)
  const badHashJson = (await badHash.json()) as any
  assert.equal(badHashJson.code, 'DOC_HASH_MISMATCH')
  assert.equal(badHashJson.currentSha256, planBundleShaV1)

  const missingDoc = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/pb-demo', docPath: 'missing.md', sha256: 'a'.repeat(64) }),
  })
  assert.equal(missingDoc.status, 404)
  assert.equal((await missingDoc.json()).code, 'DOC_NOT_FOUND')

  // Legacy single-file plan.md DB row fails closed at spawn (409 APPROVAL_STALE)
  host.domain.db
    .prepare(
      'INSERT INTO host_initiative_approvals(id, initiativeId, docPath, sha256, approver, approvedAt) VALUES(?, ?, ?, ?, ?, ?)',
    )
    .run('legacy-gw-plan-1', init.id, 'plan.md', planV1.sha256, 'me', Date.now())
  const legacySpawn = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/pb-demo',
      id: 'sp-legacy',
      approvalId: 'legacy-gw-plan-1',
      tasks: [{ title: 'T', scope: 'S', selected: true }],
    }),
  })
  assert.equal(legacySpawn.status, 409)
  assert.equal((await legacySpawn.json()).code, 'APPROVAL_STALE')

  // Unapproved spawn -> 409 APPROVAL_REQUIRED
  const unapprovedSpawn = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/pb-demo',
      id: 'sp-0',
      approvalId: 'none',
      tasks: [{ title: 'T', scope: 'S', selected: true }],
    }),
  })
  assert.equal(unapprovedSpawn.status, 409)
  assert.equal((await unapprovedSpawn.json()).code, 'APPROVAL_REQUIRED')

  const approve1 = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/pb-demo', docPath: PLAN_BUNDLE_DOC_PATH, sha256: planBundleShaV1 }),
  })
  assert.equal(approve1.status, 200)
  const approve1Json = (await approve1.json()) as any
  assert.equal(approve1Json.stage, 'awaiting_approval')
  assert.equal(approve1Json.approval.docPath, PLAN_BUNDLE_DOC_PATH)
  assert.equal(approve1Json.proposedTickets.length, 2)
  await readUntil(/event: initiative\.update[\s\S]*"stage":"awaiting_approval"/)

  // Modify plan.md -> stale 409 APPROVAL_STALE
  writeDoc(repoDir, 'creator-kg', 'plan.md', planV1Content + ' ', { expectedSlug: 'creator-kg' })
  const planBundleShaV2 = computePlanBundleSha256(repoDir, 'creator-kg', { expectedSlug: 'creator-kg' })
  const staleSpawn = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      repository: 'org/pb-demo',
      id: 'sp-stale',
      approvalId: approve1Json.approval.id,
      tasks: [{ title: 'Build Graph Store', scope: 'Add nodes', selected: true }],
    }),
  })
  assert.equal(staleSpawn.status, 409)
  assert.equal((await staleSpawn.json()).code, 'APPROVAL_STALE')

  // Re-approve v2 as __plan_bundle__ & spawn 2 tickets (with idempotency retry & conflict)
  await waiveGwDoc(host, init.id, PLAN_BUNDLE_DOC_PATH, planBundleShaV2, 'v2')
  const approve2Json = (await (
    await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/approve`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: 'org/pb-demo', docPath: PLAN_BUNDLE_DOC_PATH, sha256: planBundleShaV2 }),
    })
  ).json()) as any

  const spawnBody = {
    repository: 'org/pb-demo',
    id: 'sp-1',
    approvalId: approve2Json.approval.id,
    tasks: [
      { title: 'D-001: Build Graph Store', scope: 'Add nodes and edges', selected: true },
      { title: 'D-002: Add Query API', scope: 'Read graph neighbors', selected: true },
    ],
  }
  const spawnRes = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(spawnBody),
  })
  assert.equal(spawnRes.status, 200)
  const spawnJson = (await spawnRes.json()) as any
  assert.equal(spawnJson.stage, 'executing')
  assert.equal(spawnJson.tickets.length, 2)
  await readUntil(/event: initiative\.update[\s\S]*"stage":"executing"/)

  const spawnRetry = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify(spawnBody),
  })
  assert.equal(spawnRetry.status, 200)
  assert.deepEqual(await spawnRetry.json(), spawnJson)

  const spawnConflict = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/spawn`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ ...spawnBody, tasks: [{ title: 'Changed', scope: 'Changed', selected: true }] }),
  })
  assert.equal(spawnConflict.status, 409)
  assert.equal((await spawnConflict.json()).code, 'IDEMPOTENCY_CONFLICT')

  // 7. 3-way trace validation (missing/multiple -> 400; trigger/ticket/initiative -> 200)
  assert.equal((await fetch(gw.url + '/api/v1/repos/org__pb-demo/trace', { headers: { cookie } })).status, 400)
  assert.equal(
    (
      await fetch(gw.url + '/api/v1/repos/org__pb-demo/trace?trigger=a&ticket=b', {
        headers: { cookie },
      })
    ).status,
    400,
  )
  const trTrigger = (await (
    await fetch(
      `${gw.url}/api/v1/repos/org__pb-demo/trace?trigger=${encodeURIComponent(spawnJson.tickets[0].triggerId)}`,
      { headers: { cookie } },
    )
  ).json()) as any
  assert.equal(trTrigger.tickets[0].initiative.initiativeId, init.id)

  const trTicket = (await (
    await fetch(
      `${gw.url}/api/v1/repos/org__pb-demo/trace?ticket=${encodeURIComponent(spawnJson.tickets[0].ticketId)}`,
      { headers: { cookie } },
    )
  ).json()) as any
  assert.equal(trTicket.initiative.slug, 'creator-kg')

  const trInit = (await (
    await fetch(`${gw.url}/api/v1/repos/org__pb-demo/trace?initiative=creator-kg`, { headers: { cookie } })
  ).json()) as any
  assert.equal(trInit.tickets.length, 2)

  // 8. Reconnect SSE with afterSeq preserves missed activity delta + replays initiative.update
  const ac2 = new AbortController()
  t.after(() => ac2.abort())
  const sseRes2 = await fetch(gw.url + '/api/v1/stream?repo=org__pb-demo&afterSeq=1', {
    headers: { cookie },
    signal: ac2.signal,
  })
  const reader2 = sseRes2.body!.getReader()
  let sseBuf2 = ''
  const readUntil2 = async (pattern: RegExp) => {
    const deadline = Date.now() + 1500
    while (!pattern.test(sseBuf2)) {
      const rem = deadline - Date.now()
      if (rem <= 0) throw new Error('Timed out on SSE2: ' + pattern)
      const chunk = await Promise.race([
        reader2.read(),
        delay(rem).then(() => ({ done: true, value: undefined })),
      ])
      if (chunk.value) sseBuf2 += decoder.decode(chunk.value, { stream: true })
      else if (chunk.done) break
    }
    assert.match(sseBuf2, pattern)
  }
  await readUntil2(/event: initiative\.update[\s\S]*"stage":"executing"/)
  await readUntil2(/event: activity\.batch/)

  // 9. Archive -> initiative.update clears activeInitiatives, and subsequent message returns 409 INITIATIVE_ARCHIVED
  const archiveRes = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/archive`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/pb-demo' }),
  })
  assert.equal(archiveRes.status, 200)
  assert.equal((await archiveRes.json()).stage, 'archived')
  await readUntil(/event: initiative\.update[\s\S]*"initiatives":\[\]/)

  const postAfterArchive = await fetch(`${gw.url}/api/v1/repos/org__pb-demo/initiatives/${init.id}/message`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ repository: 'org/pb-demo', id: 'pb-msg-after', text: 'late' }),
  })
  assert.equal(postAfterArchive.status, 409)
  assert.equal((await postAfterArchive.json()).code, 'INITIATIVE_ARCHIVED')
  assert.equal(sseBuf.includes(bearerKey), false)
})

test('Phase A-only and legacy hosts mark capabilities.initiatives=false and return 422 LEGACY_HOST on Phase B routes without breaking Phase A', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-gw-pb-legacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const cfgDir = join(root, 'cfg')
  const phaseADir = join(root, 'repo-phase-a')
  const legacyDir = join(root, 'repo-legacy')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(phaseADir, { recursive: true })
  mkdirSync(legacyDir, { recursive: true })

  const fileA = join(cfgDir, '01-phase-a.json')
  const fileL = join(cfgDir, '02-legacy.json')
  writeRepoConfig(fileA, 'org/phase-a-only', phaseADir)
  writeRepoConfig(fileL, 'org/old-legacy', legacyDir)
  const cfgA = loadConfig(fileA)
  const cfgL = loadConfig(fileL)
  const dirA = instanceDir(cfgA)
  const dirL = instanceDir(cfgL)
  privateDir(dirA)
  privateDir(dirL)

  const stopA = await serve(dirA, cfgA.repository, async (action) => {
    if (action === 'workbench-view') {
      return {
        version: 1,
        stream: 's-a',
        repo: cfgA.repository,
        instanceId: 'inst-a',
        remoteWrites: false,
        githubAccount: null,
        slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
        tokens: { main: 10, worker: 0, design: 0 },
        models: { main: null, worker: null, design: null },
        tickets: [],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 0,
        faults: [],
        deniedTargets: [],
      }
    }
    if (action === 'workbench-activity') return { instanceId: 'inst-a', latestSeq: 0, items: [] }
    if (action === 'chat-events') return []
    if (action === 'say') return { trigger: 'x', thread: 'terminal:default' }
    throw new Error('Unknown command')
  })
  const stopL = await serve(dirL, cfgL.repository, async (action) => {
    if (action === 'chat-view') return { version: 1, stream: 's-l', repo: cfgL.repository, latest: 0, tickets: [], faults: [] }
    if (action === 'status') return { repo: cfgL.repository, tickets: [], messages: [], faults: [], mainTokens: 0, occupied: 0, remoteWrites: false }
    if (action === 'chat-events') return []
    throw new Error('Unknown operation')
  })
  t.after(async () => {
    await stopA()
    await stopL()
  })

  const gw = await createWebGateway({ configPath: cfgDir })
  t.after(() => gw.close())
  const { cookie, csrfToken } = await authenticate(gw.url, gw.launchToken)

  const reposJson = (await (await fetch(gw.url + '/api/v1/repos', { headers: { cookie } })).json()) as any
  const repoA = reposJson.repos.find((r: any) => r.repository === 'org/phase-a-only')
  const repoL = reposJson.repos.find((r: any) => r.repository === 'org/old-legacy')

  assert.equal(repoA.state, 'connected')
  assert.equal(repoA.legacy, false)
  assert.equal(repoA.capabilities.workbenchView, true)
  assert.equal(repoA.capabilities.initiatives, false)

  assert.equal(repoL.state, 'legacy')
  assert.equal(repoL.legacy, true)
  assert.equal(repoL.capabilities.initiatives, false)

  // Phase A endpoints still work on Phase A-only host
  assert.equal((await fetch(gw.url + '/api/v1/repos/org__phase-a-only/workbench', { headers: { cookie } })).status, 200)
  assert.equal((await fetch(gw.url + '/api/v1/repos/org__phase-a-only/activity', { headers: { cookie } })).status, 200)

  // Phase B endpoints return 422 LEGACY_HOST on both Phase A-only and legacy hosts
  for (const key of ['org__phase-a-only', 'org__old-legacy']) {
    const repoName = key === 'org__phase-a-only' ? 'org/phase-a-only' : 'org/old-legacy'
    const getInit = await fetch(`${gw.url}/api/v1/repos/${key}/initiatives`, { headers: { cookie } })
    assert.equal(getInit.status, 422)
    assert.equal((await getInit.json()).code, 'LEGACY_HOST')

    const postMsg = await fetch(`${gw.url}/api/v1/repos/${key}/initiatives/i1/message`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ repository: repoName, id: 'm1', text: 'hi' }),
    })
    assert.equal(postMsg.status, 422)
    assert.equal((await postMsg.json()).code, 'LEGACY_HOST')
  }
})
