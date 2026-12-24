import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { computeDocSha256, computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { extractPlanTasks, InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { readHandoffManifest } from '../src/host/handoff.ts'
import { Host } from '../src/host/runtime.ts'

function setupHost(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'orch-init-approval-'))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.WB_APPROVAL_KEY
  process.env.WB_APPROVAL_KEY = 'sk-approval-secret-55667788'
  t.after(() => {
    if (prevKey === undefined) delete process.env.WB_APPROVAL_KEY
    else process.env.WB_APPROVAL_KEY = prevKey
  })

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/phase-b-approval',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'WB_APPROVAL_KEY',
      image: 'unused:fixture',
    },
    stateDir,
  )
  t.after(() => host.close())
  return { root, repoDir, stateDir, host }
}

test('extractPlanTasks parses checkboxes, tables, headings, and prose fallback deterministically', () => {
  const cb = extractPlanTasks(
    `# Plan\n- [ ] Build Graph Store: Add nodes and edges tables\n- [ ] Sync Pipeline: Schedule hourly fetch\n`,
    'Fallback',
  )
  assert.deepEqual(cb, [
    { tempId: 'task-1', title: 'Build Graph Store', scope: 'Add nodes and edges tables', selected: true },
    { tempId: 'task-2', title: 'Sync Pipeline', scope: 'Schedule hourly fetch', selected: true },
  ])

  const tbl = extractPlanTasks(
    `| 任务 | 范围 |\n|---|---|\n| 索引构建 | 创建图谱节点索引 |\n| 查询接口 | 提供图谱查询 API |\n`,
    'Fallback',
  )
  assert.deepEqual(tbl, [
    { tempId: 'task-1', title: '索引构建', scope: '创建图谱节点索引', selected: true },
    { tempId: 'task-2', title: '查询接口', scope: '提供图谱查询 API', selected: true },
  ])

  const headings = extractPlanTasks(
    `# Plan\n### TASK-001 · Schema\nAdd SQLite tables\n### TASK-002 · Endpoints\nExpose REST routes\n`,
    'Fallback',
  )
  assert.equal(headings.length, 2)
  assert.equal(headings[0].scope, 'Add SQLite tables')

  const fallback = extractPlanTasks('# Plan\n\nImplement end-to-end feature.\n', 'Creator KG')
  assert.deepEqual(fallback, [
    { tempId: 'task-1', title: 'Creator KG', scope: 'Implement end-to-end feature.', selected: true },
  ])
})

test('AC-007 approval hash enforcement, stale detection on 1-byte edit, zero-turn preview, explicit spawn, idempotency, archive isolation, and bidirectional trace', async (t) => {
  const { repoDir, host } = setupHost(t)
  const store = new InitiativeStore(host.domain.db)

  const init = store.create({ title: '达人知识图谱', slug: 'creator-kg', stage: 'plan' })

  const intentDoc = writeDoc(
    repoDir,
    'creator-kg',
    'intent.md',
    '# Intent\n\nKey leaked check: sk-approval-secret-55667788\n',
    { expectedSlug: 'creator-kg' },
  )
  const planV1Content =
    '# Implementation Plan\n\n- [ ] Graph Schema: Add graph tables\n- [ ] Graph Query API: Expose query endpoint\n- [ ] Optional Docs: Write user guide\n'
  const planV1 = writeDoc(repoDir, 'creator-kg', 'plan.md', planV1Content, { expectedSlug: 'creator-kg' })
  const task1Doc = writeDoc(
    repoDir,
    'creator-kg',
    'plans/tasks/TASK-001.md',
    '# Task Plan: Graph Schema\nID: TASK-001\n',
    { expectedSlug: 'creator-kg' },
  )
  const bundleShaV1 = computePlanBundleSha256(repoDir, 'creator-kg', { expectedSlug: 'creator-kg' })

  const hostTurnsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)
  const initTurnsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiative_turns').get()!.n)

  // 1. initiatives-list & initiative-show (redacted content + exact raw sha256 + nested docTree + chain fields)
  const listed: any = await host.command('initiatives-list', { repo: 'org/phase-b-approval' })
  assert.equal(listed.initiatives.length, 1)
  assert.equal(listed.initiatives[0].docCount, 3)
  assert.equal(listed.initiatives[0].pendingApproval, true)

  const shownV1: any = await host.command('initiative-show', {
    repo: 'org/phase-b-approval',
    initiative: 'creator-kg',
  })
  assert.equal(shownV1.initiative.id, init.id)
  assert.equal('threadId' in shownV1.initiative, false)
  assert.equal(shownV1.intentSha256, intentDoc.sha256)
  assert.equal(shownV1.specSha256, null)
  assert.equal(shownV1.planBundleSha256, bundleShaV1)
  assert.equal(shownV1.chainValid, false)
  assert.deepEqual(shownV1.staleDocs, [])
  assert.deepEqual(shownV1.unapprovedDocs, ['intent.md', PLAN_BUNDLE_DOC_PATH])
  assert.ok(shownV1.docs.some((d: any) => d.filename === 'plans/tasks/TASK-001.md' && d.sha256 === task1Doc.sha256))
  assert.ok(shownV1.docTree.some((n: any) => n.kind === 'dir' && n.path === 'plans'))
  const shownIntent = shownV1.docs.find((d: any) => d.filename === 'intent.md')
  assert.equal(shownIntent.sha256, intentDoc.sha256)
  assert.ok(!shownIntent.content.includes('sk-approval-secret-55667788'))
  assert.ok(shownIntent.content.includes('[REDACTED]'))
  assert.equal(shownIntent.approvalStatus, 'unapproved')

  // 2. Unapproved plan refuses spawn
  await assert.rejects(
    host.command('initiative-spawn', {
      repo: 'org/phase-b-approval',
      id: 'spawn-unapproved',
      initiative: init.id,
      approvalId: 'missing-approval',
      tasks: [{ title: 'Graph Schema', scope: 'Add graph tables', selected: true }],
    }),
    /APPROVAL_REQUIRED/,
  )

  // 3. Direct plan.md / plans/** approval is fail-closed rejected; mismatched hash & non-controlled docPath fail approve
  await assert.rejects(
    host.command('initiative-approve', {
      repo: 'org/phase-b-approval',
      initiative: init.id,
      docPath: 'plan.md',
      sha256: planV1.sha256,
    }),
    /INVALID_PLAN_APPROVAL_TARGET/,
  )
  await assert.rejects(
    host.command('initiative-approve', {
      repo: 'org/phase-b-approval',
      initiative: init.id,
      docPath: 'plans/tasks/TASK-001.md',
      sha256: task1Doc.sha256,
    }),
    /INVALID_PLAN_APPROVAL_TARGET/,
  )
  await assert.rejects(
    host.command('initiative-approve', {
      repo: 'org/phase-b-approval',
      initiative: init.id,
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: '0'.repeat(64),
    }),
    /DOC_HASH_MISMATCH/,
  )
  await assert.rejects(
    host.command('initiative-approve', {
      repo: 'org/phase-b-approval',
      initiative: init.id,
      docPath: '../outside/plan.md',
      sha256: planV1.sha256,
    }),
    /PATH_TRAVERSAL/,
  )

  // 4. Approve __plan_bundle__ v1 -> stage awaiting_approval, deterministic proposedTickets, zero model turns
  const approveV1: any = await host.command('initiative-approve', {
    repo: 'org/phase-b-approval',
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleShaV1,
    approver: 'me',
  })
  assert.equal(approveV1.ok, true)
  assert.equal(approveV1.stage, 'awaiting_approval')
  assert.equal(approveV1.approval.docPath, PLAN_BUNDLE_DOC_PATH)
  assert.equal(approveV1.approval.sha256, bundleShaV1)
  assert.equal(approveV1.proposedTickets.length, 3)

  // Upstream intent.md exists and is unapproved -> spawn MUST block with APPROVAL_REQUIRED
  await assert.rejects(
    host.command('initiative-spawn', {
      repo: 'org/phase-b-approval',
      id: 'spawn-upstream-unapproved',
      initiative: init.id,
      approvalId: approveV1.approval.id,
      tasks: [{ title: 'Graph Schema', scope: 'Add graph tables', selected: true }],
    }),
    /APPROVAL_REQUIRED/,
  )

  // Approve intent.md so upstream chain is valid
  await host.command('initiative-approve', {
    repo: 'org/phase-b-approval',
    initiative: init.id,
    docPath: 'intent.md',
    sha256: intentDoc.sha256,
    approver: 'me',
  })

  // 5. Mutate plan.md by 1 byte -> marks __plan_bundle__ stale and blocks spawn
  const planV2Content = planV1Content + ' '
  const planV2 = writeDoc(repoDir, 'creator-kg', 'plan.md', planV2Content, { expectedSlug: 'creator-kg' })
  assert.notEqual(planV2.sha256, planV1.sha256)
  const bundleShaV2 = computePlanBundleSha256(repoDir, 'creator-kg', { expectedSlug: 'creator-kg' })
  assert.notEqual(bundleShaV2, bundleShaV1)

  const shownStale: any = await host.command('initiative-show', { initiative: init.id })
  const stalePlanDoc = shownStale.docs.find((d: any) => d.filename === 'plan.md')
  assert.equal(stalePlanDoc.approvalStatus, 'stale')
  assert.equal(stalePlanDoc.sha256, planV2.sha256)
  assert.equal(shownStale.planBundleSha256, bundleShaV2)
  assert.equal(shownStale.chainValid, false)
  assert.deepEqual(shownStale.staleDocs, [PLAN_BUNDLE_DOC_PATH])

  await assert.rejects(
    host.command('initiative-spawn', {
      repo: 'org/phase-b-approval',
      id: 'spawn-stale',
      initiative: init.id,
      approvalId: approveV1.approval.id,
      tasks: [{ title: 'Graph Schema', scope: 'Add graph tables', selected: true }],
    }),
    /APPROVAL_STALE/,
  )

  // Confirm read/list/approve created ZERO model turns
  assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n), hostTurnsBefore)
  assert.equal(
    Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiative_turns').get()!.n),
    initTurnsBefore,
  )

  // 6. Re-approve __plan_bundle__ v2, then spawn 2 selected tasks (skipping 3rd unselected task)
  const approveV2: any = await host.command('initiative-approve', {
    repo: 'org/phase-b-approval',
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleShaV2,
  })
  assert.equal(approveV2.approval.sha256, bundleShaV2)

  const spawnPayload = {
    repo: 'org/phase-b-approval',
    id: 'spawn-batch-1',
    initiative: init.id,
    approvalId: approveV2.approval.id,
    tasks: [
      { title: 'Graph Schema', scope: 'Add graph tables (adjusted scope)', selected: true },
      { title: 'Graph Query API', scope: 'Expose query endpoint', selected: true },
      { title: 'Optional Docs', scope: 'Write user guide', selected: false },
    ],
  }
  const spawned1: any = await host.command('initiative-spawn', spawnPayload)
  assert.equal(spawned1.ok, true)
  assert.equal(spawned1.stage, 'executing')
  assert.equal(spawned1.docPath, PLAN_BUNDLE_DOC_PATH)
  assert.equal(spawned1.docSha256, bundleShaV2)
  assert.equal(spawned1.handoffRevision, 'rev-1')
  assert.equal(spawned1.tickets.length, 2)
  assert.equal(spawned1.tickets[0].mandate.strength, 'explicit')
  assert.equal(spawned1.tickets[0].mandate.scope, 'Add graph tables (adjusted scope)')
  assert.equal(spawned1.tickets[1].mandate.strength, 'explicit')
  assert.equal(spawned1.tickets[1].mandate.scope, 'Expose query endpoint')

  // Verify frozen snapshot exists under {stateDir}/initiatives/{id}/revisions/rev-1/
  const snapshotDir = join(host.dir, 'initiatives', init.id, 'revisions', 'rev-1')
  const manifest = readHandoffManifest(snapshotDir)
  assert.equal(manifest.planBundleSha256, bundleShaV2)
  assert.equal(manifest.intentSha256, intentDoc.sha256)
  assert.deepEqual(manifest.allowedTestPaths, [])

  // Zero LLM Eval turns were queued to spawn those 2 tickets
  assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n), hostTurnsBefore)
  assert.equal(
    Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiative_turns').get()!.n),
    initTurnsBefore,
  )

  // Idempotency: exact repeat returns original receipt with no duplicate tickets
  const spawnedRepeat: any = await host.command('initiative-spawn', spawnPayload)
  assert.deepEqual(spawnedRepeat, spawned1)
  assert.equal(host.domain.store.tickets.list().length, 2)

  // Idempotency conflict: reusing spawn id with different payload fails
  await assert.rejects(
    host.command('initiative-spawn', {
      ...spawnPayload,
      tasks: [{ title: 'Different Task', scope: 'Changed scope', selected: true }],
    }),
    /IDEMPOTENCY_CONFLICT/,
  )

  // Old approval V1 is now superseded -> also rejected as APPROVAL_STALE
  await assert.rejects(
    host.command('initiative-spawn', {
      ...spawnPayload,
      id: 'spawn-old-approval',
      approvalId: approveV1.approval.id,
    }),
    /APPROVAL_STALE/,
  )

  // 7. workbench-view & trace bidirectional traceability
  const view: any = await host.command('workbench-view', { repo: 'org/phase-b-approval' })
  assert.equal(view.activeInitiatives.length, 1)
  assert.equal(view.activeInitiatives[0].ticketIds.length, 2)
  assert.equal(view.tickets[0].initiativeId, init.id)
  assert.equal(view.tickets[0].initiativeSlug, 'creator-kg')
  assert.equal(view.tickets[0].approvalId, approveV2.approval.id)

  const traceByTrigger: any = await host.command('trace', { trigger: spawned1.tickets[0].triggerId })
  assert.equal(traceByTrigger.tickets[0].initiative.initiativeId, init.id)
  assert.equal(traceByTrigger.tickets[0].initiative.approvalId, approveV2.approval.id)
  assert.equal(traceByTrigger.tickets[0].initiative.docPath, PLAN_BUNDLE_DOC_PATH)
  assert.equal(traceByTrigger.tickets[0].initiative.docSha256, bundleShaV2)
  assert.equal(traceByTrigger.tickets[0].initiative.handoffRevision, 'rev-1')

  const traceByTicket: any = await host.command('trace', { ticket: spawned1.tickets[0].ticketId })
  assert.equal(traceByTicket.initiative.initiativeId, init.id)
  assert.equal(traceByTicket.tickets[0].mandate.scope, 'Add graph tables (adjusted scope)')

  const traceByInit: any = await host.command('trace', { initiative: 'creator-kg' })
  assert.equal(traceByInit.initiative.id, init.id)
  assert.equal(traceByInit.approvals.length, 3)
  assert.equal(traceByInit.tickets.length, 2)

  // 8. initiative-message idempotency + queue, then archive blocks new messages/approvals/spawns
  //    while leaving spawned Tickets & disk markdown docs intact
  const msgRes1: any = await host.command('initiative-message', {
    repo: 'org/phase-b-approval',
    id: 'imsg-1',
    initiative: 'creator-kg',
    text: 'Check follow-up details',
  })
  assert.equal(msgRes1.status, 'queued')
  assert.deepEqual(
    await host.command('initiative-message', {
      repo: 'org/phase-b-approval',
      id: 'imsg-1',
      initiative: 'creator-kg',
      text: 'Check follow-up details',
    }),
    msgRes1,
  )
  await assert.rejects(
    host.command('initiative-message', {
      repo: 'org/phase-b-approval',
      id: 'imsg-1',
      initiative: 'creator-kg',
      text: 'Mutated text',
    }),
    /IDEMPOTENCY_CONFLICT/,
  )

  const archived: any = await host.command('initiative-archive', {
    repo: 'org/phase-b-approval',
    initiative: init.id,
  })
  assert.equal(archived.stage, 'archived')
  // Idempotent archive
  assert.equal((await host.command('initiative-archive', { initiative: 'creator-kg' }) as any).stage, 'archived')

  // Spawned tickets remain open and mandates remain intact; disk plan.md remains intact
  for (const spawnedTicket of spawned1.tickets) {
    const ticket = host.domain.store.tickets.get(spawnedTicket.ticketId)!
    assert.equal(ticket.ended, undefined)
    assert.equal(ticket.mandate.scope, spawnedTicket.scope)
  }
  assert.equal(existsSync(join(repoDir, 'docs', 'initiatives', 'creator-kg', 'plan.md')), true)
  assert.equal(readFileSync(join(repoDir, 'docs', 'initiatives', 'creator-kg', 'plan.md'), 'utf8'), planV2Content)

  // Archived initiative blocks new message / approve / spawn
  await assert.rejects(
    host.command('initiative-message', { id: 'imsg-2', initiative: init.id, text: 'After archive' }),
    /INITIATIVE_ARCHIVED/,
  )
  await assert.rejects(
    host.command('initiative-approve', {
      initiative: init.id,
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: bundleShaV2,
    }),
    /INITIATIVE_ARCHIVED/,
  )
  await assert.rejects(
    host.command('initiative-spawn', {
      id: 'spawn-after-archive',
      initiative: init.id,
      approvalId: approveV2.approval.id,
      tasks: [{ title: 'Blocked', scope: 'Archived', selected: true }],
    }),
    /INITIATIVE_ARCHIVED/,
  )
})

test('Exploration-only docs do not trigger pendingApproval, running reflects active/queued turns, and clear-fault removes host_faults', async (t) => {
  const { repoDir, host } = setupHost(t)
  const store = new InitiativeStore(host.domain.db)

  const init = store.create({ title: '工程结构梳理', slug: 'arch-overview', stage: 'discovery' })
  writeDoc(
    repoDir,
    'arch-overview',
    'architecture-overview.md',
    '# Architecture Overview\n\nRead-only architecture map.\n',
    { expectedSlug: 'arch-overview' },
  )

  const listIdle: any = await host.command('initiatives-list', { repo: 'org/phase-b-approval' })
  assert.equal(listIdle.initiatives.length, 1)
  assert.equal(listIdle.initiatives[0].docCount, 1)
  assert.equal(listIdle.initiatives[0].pendingApproval, false)
  assert.equal(listIdle.initiatives[0].running, false)

  const wbIdle: any = await host.command('workbench-view', { repo: 'org/phase-b-approval' })
  assert.equal(wbIdle.activeInitiatives[0].docCount, 1)
  assert.equal(wbIdle.activeInitiatives[0].pendingApproval, false)
  assert.equal(wbIdle.activeInitiatives[0].running, false)

  // Queuing a turn flips running=true
  await host.command('initiative-message', {
    repo: 'org/phase-b-approval',
    id: 'imsg-run-check',
    initiative: init.id,
    text: '补充模块依赖关系',
  })
  const listRunning: any = await host.command('initiatives-list', { repo: 'org/phase-b-approval' })
  assert.equal(listRunning.initiatives[0].running, true)

  // Writing a gate doc (plan.md) flips pendingApproval=true
  writeDoc(repoDir, 'arch-overview', 'plan.md', '# Plan\n\n- [ ] Task A: Do A\n', {
    expectedSlug: 'arch-overview',
  })
  const listGate: any = await host.command('initiatives-list', { repo: 'org/phase-b-approval' })
  assert.equal(listGate.initiatives[0].pendingApproval, true)

  // clear-fault deletes matching owner from host_faults
  host.domain.db.prepare('INSERT OR REPLACE INTO host_faults VALUES(?,?)').run('main', 'stale error')
  let wbFault: any = await host.command('workbench-view', { repo: 'org/phase-b-approval' })
  assert.equal(wbFault.faults.length, 1)

  const cleared: any = await host.command('clear-fault', { repo: 'org/phase-b-approval', owner: 'main' })
  assert.equal(cleared.ok, true)
  assert.equal(cleared.cleared, true)
  wbFault = await host.command('workbench-view', { repo: 'org/phase-b-approval' })
  assert.equal(wbFault.faults.length, 0)

  // Benign read-only INVALID_PATH mistakes (e.g. listFiles on a file) must NOT poison host_faults,
  // while genuine security violations (SENSITIVE_PATH) MUST still record a fault.
  ;(host as any).onDesignViolation(init.id, {
    code: 'INVALID_PATH',
    operation: 'listFiles',
    target: 'tests/core-engine.spec.ts',
    reason: 'subPath is not a directory',
    timestamp: new Date().toISOString(),
  })
  wbFault = await host.command('workbench-view', { repo: 'org/phase-b-approval' })
  assert.equal(wbFault.faults.length, 0)

  ;(host as any).onDesignViolation(init.id, {
    code: 'SENSITIVE_PATH',
    operation: 'readFile',
    target: '.env',
    reason: 'Access to sensitive paths is prohibited',
    timestamp: new Date().toISOString(),
  })
  wbFault = await host.command('workbench-view', { repo: 'org/phase-b-approval' })
  assert.equal(wbFault.faults.length, 1)
  assert.ok(wbFault.faults[0].message.includes('SENSITIVE_PATH'))
})

test('FR-006 full-chain freshness: stale spec.md blocks spawn even when __plan_bundle__ is valid; plan-only legacy initiative fails closed on plan.md row and succeeds after __plan_bundle__ re-approval', async (t) => {
  const { repoDir, host } = setupHost(t)
  const store = new InitiativeStore(host.domain.db)

  // Case 1: Full chain (intent + spec + plan + nested task card) -> mutate spec.md -> spawn blocked
  const full = store.create({ title: 'Full Chain', slug: 'full-chain', stage: 'plan' })
  const intent = writeDoc(repoDir, 'full-chain', 'intent.md', '# Intent\nGoal\n', { expectedSlug: 'full-chain' })
  const specV1 = writeDoc(repoDir, 'full-chain', 'spec.md', '# Spec\nVersion 1\n', { expectedSlug: 'full-chain' })
  writeDoc(repoDir, 'full-chain', 'plan.md', '# Plan\n- [ ] Build core: Implement core\n', {
    expectedSlug: 'full-chain',
  })
  writeDoc(repoDir, 'full-chain', 'plans/tasks/TASK-001.md', '# Task 1\nBody\n', { expectedSlug: 'full-chain' })
  const bundleSha = computePlanBundleSha256(repoDir, 'full-chain', { expectedSlug: 'full-chain' })

  await host.command('initiative-approve', { initiative: full.id, docPath: 'intent.md', sha256: intent.sha256 })
  await host.command('initiative-approve', { initiative: full.id, docPath: 'spec.md', sha256: specV1.sha256 })
  const planAppr: any = await host.command('initiative-approve', {
    initiative: full.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleSha,
  })

  // Modify spec.md while keeping plan.md + plans/** untouched -> spec becomes stale, spawn MUST block
  const specV2 = writeDoc(repoDir, 'full-chain', 'spec.md', '# Spec\nVersion 2 changed!\n', {
    expectedSlug: 'full-chain',
  })
  const shownStaleSpec: any = await host.command('initiative-show', { initiative: full.id })
  assert.equal(shownStaleSpec.planBundle.approvalStatus, 'valid')
  assert.equal(shownStaleSpec.chainValid, false)
  assert.deepEqual(shownStaleSpec.staleDocs, ['spec.md'])

  await assert.rejects(
    host.command('initiative-spawn', {
      id: 'spawn-stale-spec',
      initiative: full.id,
      approvalId: planAppr.approval.id,
      tasks: [{ title: 'Build core', scope: 'Implement core', selected: true }],
    }),
    /APPROVAL_STALE.*spec\.md/,
  )

  // Re-approve spec.md -> chain becomes valid and spawn succeeds
  await host.command('initiative-approve', { initiative: full.id, docPath: 'spec.md', sha256: specV2.sha256 })
  const spawnedFull: any = await host.command('initiative-spawn', {
    id: 'spawn-after-spec-reapprove',
    initiative: full.id,
    approvalId: planAppr.approval.id,
    tasks: [{ title: 'Build core', scope: 'Implement core', selected: true }],
  })
  assert.equal(spawnedFull.ok, true)
  assert.equal(spawnedFull.handoffRevision, 'rev-1')

  // Mutating nested plans/tasks/TASK-001.md invalidates __plan_bundle__ and blocks spawn
  writeDoc(repoDir, 'full-chain', 'plans/tasks/TASK-001.md', '# Task 1\nChanged task card\n', {
    expectedSlug: 'full-chain',
  })
  await assert.rejects(
    host.command('initiative-spawn', {
      id: 'spawn-nested-mutated',
      initiative: full.id,
      approvalId: planAppr.approval.id,
      tasks: [{ title: 'Build core', scope: 'Implement core', selected: true }],
    }),
    /APPROVAL_STALE/,
  )

  // Case 2: Plan-only legacy initiative with a pre-MVP-0 DB row `docPath = 'plan.md'`
  const legacyInit = store.create({ title: 'Legacy Plan Only', slug: 'legacy-plan', stage: 'awaiting_approval' })
  const legacyPlan = writeDoc(repoDir, 'legacy-plan', 'plan.md', '# Plan\n- [ ] Legacy task: Ship fix\n', {
    expectedSlug: 'legacy-plan',
  })
  // Seed pre-MVP-0 DB row directly (recordApproval now rejects plan.md)
  host.domain.db
    .prepare(
      'INSERT INTO host_initiative_approvals(id, initiativeId, docPath, sha256, approver, approvedAt) VALUES(?, ?, ?, ?, ?, ?)',
    )
    .run('appr-legacy-plan-1', legacyInit.id, 'plan.md', legacyPlan.sha256, 'me', Date.now())

  const shownLegacy: any = await host.command('initiative-show', { initiative: legacyInit.id })
  assert.equal(shownLegacy.intentSha256, null)
  assert.equal(shownLegacy.specSha256, null)
  assert.equal(shownLegacy.planBundle.approvalStatus, 'stale')
  assert.equal(shownLegacy.planBundle.requiresReapproval, true)
  assert.equal(shownLegacy.planBundle.legacyApproval.id, 'appr-legacy-plan-1')
  assert.equal(shownLegacy.chainValid, false)

  // Fail-closed: legacy plan.md approvalId is rejected at spawn
  await assert.rejects(
    host.command('initiative-spawn', {
      id: 'spawn-legacy-fail-closed',
      initiative: legacyInit.id,
      approvalId: 'appr-legacy-plan-1',
      tasks: [{ title: 'Legacy task', scope: 'Ship fix', selected: true }],
    }),
    /APPROVAL_STALE/,
  )

  // One-time re-approval as __plan_bundle__ succeeds without intent.md / spec.md
  const legacyBundleSha = computePlanBundleSha256(repoDir, 'legacy-plan', { expectedSlug: 'legacy-plan' })
  const reapproved: any = await host.command('initiative-approve', {
    initiative: legacyInit.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: legacyBundleSha,
  })
  const shownReady: any = await host.command('initiative-show', { initiative: legacyInit.id })
  assert.equal(shownReady.chainValid, true)
  assert.equal(shownReady.planBundle.requiresReapproval, false)

  const spawnedLegacy: any = await host.command('initiative-spawn', {
    id: 'spawn-legacy-ok',
    initiative: legacyInit.id,
    approvalId: reapproved.approval.id,
    tasks: [{ title: 'Legacy task', scope: 'Ship fix', selected: true }],
  })
  assert.equal(spawnedLegacy.ok, true)
  assert.equal(spawnedLegacy.handoffRevision, 'rev-1')
  const legacyManifest = readHandoffManifest(join(host.dir, 'initiatives', legacyInit.id, 'revisions', 'rev-1'))
  assert.equal(legacyManifest.intentSha256, null)
  assert.equal(legacyManifest.specSha256, null)
  assert.equal(legacyManifest.planBundleSha256, legacyBundleSha)
  assert.deepEqual(legacyManifest.allowedTestPaths, [])
})
