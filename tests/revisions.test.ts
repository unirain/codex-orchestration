import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openDomain, terminalTrigger } from '../src/domain.ts'
import { freezeHandoffSnapshot, readApprovalChain } from '../src/host/handoff.ts'
import { computeDocSha256, computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { IDEMPOTENCY_CONFLICT, InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { parsePlanGraphFromDir } from '../src/host/plan-graph.ts'
import {
  ensureRevisionsSchema,
  exportPriorAttemptPatch,
  RevisionError,
  RevisionManager,
  revisionSnapshotPath,
} from '../src/host/revisions.ts'

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    },
  )
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout.trim()
}

function makeTaskCard(id: string, title: string, writeFile: string, testFile: string): string {
  return `# Task Plan: ${title}

ID: ${id}
Status: READY FOR AGENT
Parent: FEAT-001
Requirements: FR-012
Depends on: None
Parallel group: wave-1
Parallelization class: Parallel
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/rev-demo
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
Fixture.

## Implementation Boundary
Stay inside write set.

## Planned Steps
1. Implement ${title}.

## Tests and Evals
- Commands: \`node --test ${testFile}\`
- Test files to add/update: \`${testFile}\`

## Completion Evidence
Passing tests.

## Stop Conditions
None.

## Risks and Escalation
Escalate to Initiator.

## Required Handoff
Execution report.
`
}

function makePlanMd(rows: string[]): string {
  return `# Feature Execution Plan: Revisions Fixture

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: standard
Parent epic/enabler: None
Requirements: FR-012
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/rev-demo
Base revision: 073a9af910d561b2c614202ba601a547983a9520

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
${rows.join('\n')}

## Human Checkpoints

### GATE-001

- Depends on: \`D-001\`
- Evidence: D-001 tests passing
- Unlocks: \`D-002\`
`
}

function setupRevisionFixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'orch-revisions-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  const outsideDir = join(root, 'outside')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  mkdirSync(outsideDir, { recursive: true })

  runGit(repoDir, 'init', '-q', '-b', 'main')
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 1\n')
  runGit(repoDir, 'add', '.')
  runGit(repoDir, 'commit', '-q', '-m', 'init')
  const baseCommit = runGit(repoDir, 'rev-parse', 'HEAD')

  const dbPath = join(stateDir, 'store.sqlite')
  const domain = openDomain(dbPath, { actorId: 'owner', repository: 'org/rev-demo' })
  t.after(() => domain.close())
  let clock = 10_000
  const initiatives = new InitiativeStore(domain.db, { now: () => (clock += 10) })
  const revisions = new RevisionManager({
    db: domain.db,
    initiatives,
    repoDir,
    stateDir,
    domain,
    secrets: () => ['sk-rev-super-secret-value-99999'],
    now: () => (clock += 10),
  })

  const init = initiatives.create({ title: 'Rev Demo', slug: 'rev-demo', stage: 'plan' })
  const intentV1 = writeDoc(repoDir, init.slug, 'intent.md', '# Intent v1\nOriginal intent.\n', { expectedSlug: init.slug })
  const specV1 = writeDoc(repoDir, init.slug, 'spec.md', '# Spec v1\nOriginal spec.\n', { expectedSlug: init.slug })
  const planV1Content = makePlanMd([
    '| `D-001` | `TASK-001` | None | `GATE-001` | Build core module v1 |',
    '| `D-002` | `TASK-002` | `D-001`, `GATE-001` | None | Build consumer module v1 |',
  ])
  writeDoc(repoDir, init.slug, 'plan.md', planV1Content, { expectedSlug: init.slug })
  writeDoc(repoDir, init.slug, 'plans/tasks/TASK-001.md', makeTaskCard('TASK-001', 'Core v1', 'src/core-mod.ts', 'tests/core-mod.test.ts'), { expectedSlug: init.slug })
  writeDoc(repoDir, init.slug, 'plans/tasks/TASK-002.md', makeTaskCard('TASK-002', 'Consumer v1', 'src/consumer.ts', 'tests/consumer.test.ts'), { expectedSlug: init.slug })

  const bundleV1 = computePlanBundleSha256(repoDir, init.slug, { expectedSlug: init.slug })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'intent.md', sha256: intentV1.sha256, approver: 'owner' })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'spec.md', sha256: specV1.sha256, approver: 'owner' })
  const planApprV1 = initiatives.recordApproval({
    initiativeId: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleV1,
    approver: 'owner',
  })
  initiatives.updateStage(init.id, 'executing')

  const chainV1 = readApprovalChain(repoDir, initiatives, init)
  const frozenV1 = freezeHandoffSnapshot({
    stateDir,
    repoDir,
    initiativeId: init.id,
    slug: init.slug,
    chain: chainV1,
    planApprovalId: planApprV1.id,
    spawnId: 'spawn-v1',
    confirmedTasks: [{ title: 'D-001: Build core module v1', scope: 'Build core module v1', deliverableId: 'D-001', taskIds: ['TASK-001'] }],
    plannedBaseCommit: baseCommit,
    actualBaseCommit: baseCommit,
  })
  assert.equal(frozenV1.revisionId, 'rev-1')
  assert.equal(frozenV1.dir, revisionSnapshotPath(stateDir, init.id, 'rev-1'))

  // Create real Ticket T-1 for D-001 (running/spawned) and leave D-002 unspawned (waiting_dependency)
  domain.engine.receive(terminalTrigger('tr-d1', 'Spawn D-001', 'owner'))
  domain.engine.evaluateDue()
  const accepted = domain.engine.decide('tr-d1', {
    kind: 'accept',
    title: 'D-001: Build core module v1',
    scope: 'Build core module v1',
    reason: 'approved rev-1',
    evalId: domain.engine.candidate('tr-d1')!.evalId,
  })
  const ticketD1 = accepted.ticketId!
  initiatives.linkTicket({ initiativeId: init.id, ticketId: ticketD1, approvalId: planApprV1.id, taskTitle: 'D-001: Build core module v1' })

  const d1Row = initiatives.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-001',
    revisionId: 'rev-1',
    planBundleSha256: bundleV1,
    summary: 'Build core module v1',
    tasks: ['TASK-001'],
    gateAfter: 'GATE-001',
    expectedWriteSet: ['src/core-mod.ts', 'tests/core-mod.test.ts'],
    protectedFiles: ['src/core/*'],
    allowedTestPaths: ['tests/core-mod.test.ts'],
    verifyCommands: ['node --test tests/core-mod.test.ts'],
    status: 'spawned',
    ticketId: ticketD1,
  })
  const d2Row = initiatives.createDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-002',
    revisionId: 'rev-1',
    planBundleSha256: bundleV1,
    summary: 'Build consumer module v1',
    tasks: ['TASK-002'],
    dependsOn: ['D-001', 'GATE-001'],
    expectedWriteSet: ['src/consumer.ts', 'tests/consumer.test.ts'],
    protectedFiles: ['src/core/*'],
    allowedTestPaths: ['tests/consumer.test.ts'],
    verifyCommands: ['node --test tests/consumer.test.ts'],
    status: 'waiting_dependency',
  })

  return { root, repoDir, stateDir, outsideDir, baseCommit, domain, initiatives, revisions, init, frozenV1, ticketD1, d1Row, d2Row, bundleV1 }
}

test('createRevision backfills rev-1, freezes pending downstream unlocks, validates draftStage writes, and enforces idempotency', (t) => {
  const { domain, revisions, init, frozenV1, baseCommit } = setupRevisionFixture(t)

  // Schema initialization is idempotent
  ensureRevisionsSchema(domain.db)

  // Before creating a draft revision, executing initiatives are NOT frozen for unlock and reject doc writes
  assert.equal(revisions.isDownstreamUnlockFrozen(init.id), false)
  assert.equal(revisions.validateDraftWriteStage(init.id, 'spec').allowed, false)

  // Create rev-2 draft -> auto-backfills rev-1 from frozen snapshot and IMMEDIATELY freezes downstream unlocks
  const created = revisions.createRevision({
    initiativeId: init.id,
    draftStage: 'spec',
    reason: 'Adjust API schema after discovery',
    actor: 'owner',
    idempotencyKey: 'create-rev-2',
  })
  assert.equal(created.frozenRevision.revisionId, 'rev-1')
  assert.equal(created.frozenRevision.status, 'approved')
  assert.equal(created.frozenRevision.snapshotDir, frozenV1.dir)
  assert.equal(created.frozenRevision.baseCommit, baseCommit)
  assert.equal(created.revision.revisionId, 'rev-2')
  assert.equal(created.revision.revisionNumber, 2)
  assert.equal(created.revision.status, 'draft')
  assert.equal(created.revision.draftStage, 'spec')
  assert.equal(created.downstreamFrozen, true)
  assert.equal(revisions.isDownstreamUnlockFrozen(init.id), true)

  // Draft stage write validation now allows valid draft stages and rejects executing/archived
  assert.equal(revisions.validateDraftWriteStage(init.id, 'spec').allowed, true)
  assert.equal(revisions.validateDraftWriteStage(init.id, 'plan').allowed, true)
  assert.equal(revisions.validateDraftWriteStage(init.id, 'executing').allowed, false)
  assert.equal(revisions.validateDraftWriteStage(init.id, 'discovery').allowed, false)
  assert.equal(revisions.updateDraftStage(init.id, 'plan').draftStage, 'plan')

  // Idempotent replay succeeds; altered payload rejects with IDEMPOTENCY_CONFLICT
  const replayed = revisions.createRevision({
    initiativeId: init.id,
    draftStage: 'spec',
    reason: 'Adjust API schema after discovery',
    actor: 'owner',
    idempotencyKey: 'create-rev-2',
  })
  assert.equal(replayed.revision.id, created.revision.id)
  assert.throws(
    () =>
      revisions.createRevision({
        initiativeId: init.id,
        draftStage: 'plan',
        reason: 'Different reason',
        actor: 'owner',
        idempotencyKey: 'create-rev-2',
      }),
    new RegExp(IDEMPOTENCY_CONFLICT),
  )

  // Concurrent second draft is blocked
  assert.throws(
    () => revisions.createRevision({ initiativeId: init.id, draftStage: 'spec', actor: 'owner' }),
    /DRAFT_REVISION_ALREADY_EXISTS/,
  )
})

test('cancelRevision atomically restores exact rev-1 bytes, deletes draft-only extra files/dirs, unfreezes rev-1, and blocks symlink escapes', (t) => {
  const { repoDir, outsideDir, revisions, init } = setupRevisionFixture(t)
  const slugDir = join(repoDir, 'docs', 'initiatives', init.slug)

  // Capture exact rev-1 bytes
  const specBytesBefore = readFileSync(join(slugDir, 'spec.md'))
  const planBytesBefore = readFileSync(join(slugDir, 'plan.md'))
  const task1BytesBefore = readFileSync(join(slugDir, 'plans', 'tasks', 'TASK-001.md'))

  revisions.createRevision({
    initiativeId: init.id,
    draftStage: 'plan',
    reason: 'Experimental draft to be cancelled',
    actor: 'owner',
  })
  assert.equal(revisions.isDownstreamUnlockFrozen(init.id), true)

  // Mutate workspace heavily during draft: edit existing, delete TASK-001, create extra files & nested draft dir
  writeDoc(repoDir, init.slug, 'spec.md', '# Spec v2 DRAFT\nMutated content.\n', { expectedSlug: init.slug })
  writeDoc(repoDir, init.slug, 'plan.md', '# Plan v2 DRAFT\nMutated plan.\n', { expectedSlug: init.slug })
  rmSync(join(slugDir, 'plans', 'tasks', 'TASK-001.md'))
  writeDoc(repoDir, init.slug, 'plans/tasks/TASK-999.md', '# Draft-only task\n', { expectedSlug: init.slug })
  mkdirSync(join(slugDir, 'plans', 'draft-only'), { recursive: true })
  writeFileSync(join(slugDir, 'plans', 'draft-only', 'scratch.md'), '# Scratch\n')

  // Security guard: inject a symlink inside docs/initiatives/{slug} -> cancelRevision MUST fail closed BEFORE modifying files!
  const evilTarget = join(outsideDir, 'outside-secret.md')
  writeFileSync(evilTarget, 'DO_NOT_TOUCH\n')
  const evilLink = join(slugDir, 'plans', 'evil-link.md')
  symlinkSync(evilTarget, evilLink)

  assert.throws(
    () =>
      revisions.cancelRevision({
        initiativeId: init.id,
        reason: 'Abort draft',
        actor: 'owner',
      }),
    (err: unknown) => err instanceof RevisionError && err.code === 'SYMLINK_ESCAPE',
  )
  // Draft still active and outside file untouched!
  assert.equal(revisions.isDownstreamUnlockFrozen(init.id), true)
  assert.equal(readFileSync(evilTarget, 'utf8'), 'DO_NOT_TOUCH\n')
  rmSync(evilLink)

  // Now cancel cleanly -> restores exact rev-1 bytes, deletes extra draft files & empty dirs, unfreezes rev-1
  const cancelled = revisions.cancelRevision({
    initiativeId: init.id,
    reason: 'Discard draft',
    actor: 'owner',
    idempotencyKey: 'cancel-rev-2',
  })
  assert.equal(cancelled.cancelledRevision.revisionId, 'rev-2')
  assert.equal(cancelled.cancelledRevision.status, 'cancelled')
  assert.ok(cancelled.cancelledRevision.cancelledAt !== null)
  assert.equal(cancelled.restoredRevision.revisionId, 'rev-1')
  assert.equal(cancelled.downstreamFrozen, false)
  assert.equal(revisions.isDownstreamUnlockFrozen(init.id), false)
  assert.equal(revisions.getActiveApprovedRevision(init.id)?.revisionId, 'rev-1')

  // Exact byte parity with rev-1
  assert.deepEqual(readFileSync(join(slugDir, 'spec.md')), specBytesBefore)
  assert.deepEqual(readFileSync(join(slugDir, 'plan.md')), planBytesBefore)
  assert.deepEqual(readFileSync(join(slugDir, 'plans', 'tasks', 'TASK-001.md')), task1BytesBefore)
  // Extra draft files & empty dirs deleted
  assert.equal(existsSync(join(slugDir, 'plans', 'tasks', 'TASK-999.md')), false)
  assert.equal(existsSync(join(slugDir, 'plans', 'draft-only', 'scratch.md')), false)
  assert.equal(existsSync(join(slugDir, 'plans', 'draft-only')), false)
  assert.deepEqual(cancelled.removedFiles, ['plans/draft-only/scratch.md', 'plans/tasks/TASK-999.md'])

  // Idempotent replay & conflict
  const replayed = revisions.cancelRevision({
    initiativeId: init.id,
    reason: 'Discard draft',
    actor: 'owner',
    idempotencyKey: 'cancel-rev-2',
  })
  assert.deepEqual(replayed, cancelled)
  assert.throws(
    () =>
      revisions.cancelRevision({
        initiativeId: init.id,
        reason: 'Changed reason',
        actor: 'owner',
        idempotencyKey: 'cancel-rev-2',
      }),
    new RegExp(IDEMPOTENCY_CONFLICT),
  )
})

test('approveRevision supersedes rev-1, rearranges ONLY unspawned deliverables, and keeps running/paused rev-1 tickets 100% immutable', (t) => {
  const { repoDir, stateDir, baseCommit, initiatives, revisions, init, ticketD1, d1Row, d2Row } = setupRevisionFixture(t)

  // Open rev-2 draft
  const draft = revisions.createRevision({ initiativeId: init.id, draftStage: 'plan', actor: 'owner' }).revision
  assert.equal(draft.revisionId, 'rev-2')

  // Update spec & plan for rev-2: modify D-001 summary, update D-002, add D-003
  const specV2 = writeDoc(repoDir, init.slug, 'spec.md', '# Spec v2\nUpdated spec for rev-2.\n', { expectedSlug: init.slug })
  const planV2 = makePlanMd([
    '| `D-001` | `TASK-001` | None | `GATE-001` | Build core module v2 (changed) |',
    '| `D-002` | `TASK-002` | `D-001`, `GATE-001` | None | Build consumer module v2 |',
    '| `D-003` | `TASK-003` | `D-002` | None | Add telemetry module v2 |',
  ])
  writeDoc(repoDir, init.slug, 'plan.md', planV2, { expectedSlug: init.slug })
  writeDoc(repoDir, init.slug, 'plans/tasks/TASK-003.md', makeTaskCard('TASK-003', 'Telemetry v2', 'src/telemetry.ts', 'tests/telemetry.test.ts'), { expectedSlug: init.slug })

  const bundleV2 = computePlanBundleSha256(repoDir, init.slug, { expectedSlug: init.slug })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'spec.md', sha256: specV2.sha256, approver: 'owner' })
  const planApprV2 = initiatives.recordApproval({
    initiativeId: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleV2,
    approver: 'owner',
  })

  const chainV2 = readApprovalChain(repoDir, initiatives, init)
  const frozenV2 = freezeHandoffSnapshot({
    stateDir,
    repoDir,
    initiativeId: init.id,
    slug: init.slug,
    chain: chainV2,
    planApprovalId: planApprV2.id,
    spawnId: 'spawn-v2',
    confirmedTasks: [{ title: 'D-002: Build consumer module v2', scope: 'Build consumer module v2', deliverableId: 'D-002', taskIds: ['TASK-002'] }],
    plannedBaseCommit: baseCommit,
    actualBaseCommit: baseCommit,
  })
  assert.equal(frozenV2.revisionId, 'rev-2')

  const graphV2 = parsePlanGraphFromDir(join(repoDir, 'docs', 'initiatives', init.slug))
  const approved = revisions.approveRevision({
    initiativeId: init.id,
    revisionId: 'rev-2',
    snapshotDir: frozenV2.dir,
    planBundleSha256: bundleV2,
    baseCommit,
    actor: 'owner',
    planGraph: graphV2,
    idempotencyKey: 'approve-rev-2',
  })

  assert.equal(approved.approvedRevision.revisionId, 'rev-2')
  assert.equal(approved.approvedRevision.status, 'approved')
  assert.equal(approved.supersededRevision.revisionId, 'rev-1')
  assert.equal(approved.supersededRevision.status, 'superseded')
  assert.equal(approved.downstreamFrozen, false)
  assert.equal(revisions.isDownstreamUnlockFrozen(init.id), false)

  // Running rev-1 ticket D-001 is 100% IMMUTABLE (still spawned on rev-1 with original summary & ticketId)!
  const d1After = initiatives.getDeliverable(d1Row.id)!
  assert.equal(d1After.revisionId, 'rev-1')
  assert.equal(d1After.status, 'spawned')
  assert.equal(d1After.ticketId, ticketD1)
  assert.equal(d1After.summary, 'Build core module v1')
  // Reported as affectedRunningDeliverable (changed in rev-2) and NOT duplicated as pending in rev-2!
  assert.equal(approved.affectedRunningDeliverables.length, 1)
  assert.equal(approved.affectedRunningDeliverables[0].deliverableId, 'D-001')
  assert.equal(approved.affectedRunningDeliverables[0].changedInNewRevision, true)
  assert.equal(initiatives.getDeliverableByKey(init.id, 'D-001', 'rev-2'), undefined)

  // Unspawned rev-1 deliverable D-002 is superseded, while rev-2 gets rearranged unspawned D-002 & D-003!
  assert.equal(initiatives.getDeliverable(d2Row.id)?.status, 'superseded')
  const d2Rev2 = initiatives.getDeliverableByKey(init.id, 'D-002', 'rev-2')
  const d3Rev2 = initiatives.getDeliverableByKey(init.id, 'D-003', 'rev-2')
  assert.ok(d2Rev2 && d2Rev2.summary === 'Build consumer module v2' && d2Rev2.status === 'waiting_dependency')
  assert.ok(d3Rev2 && d3Rev2.summary === 'Add telemetry module v2' && d3Rev2.status === 'waiting_dependency')
})

test('supersedeTicket applies stop semantics without touching remote PR, exports redacted/sanitized prior-attempt/patch.diff, and links replacement ticket', async (t) => {
  const { root, repoDir, stateDir, baseCommit, domain, initiatives, revisions, init, ticketD1, d1Row } = setupRevisionFixture(t)

  // Create rev-2 and approve it
  revisions.createRevision({ initiativeId: init.id, draftStage: 'plan', actor: 'owner' })
  const specV2 = writeDoc(repoDir, init.slug, 'spec.md', '# Spec v2\nUpdated.\n', { expectedSlug: init.slug })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'spec.md', sha256: specV2.sha256, approver: 'owner' })
  const bundleV2 = computePlanBundleSha256(repoDir, init.slug, { expectedSlug: init.slug })
  const apprV2 = initiatives.recordApproval({ initiativeId: init.id, docPath: PLAN_BUNDLE_DOC_PATH, sha256: bundleV2, approver: 'owner' })
  const frozenV2 = freezeHandoffSnapshot({
    stateDir,
    repoDir,
    initiativeId: init.id,
    slug: init.slug,
    chain: readApprovalChain(repoDir, initiatives, init),
    planApprovalId: apprV2.id,
    spawnId: 'spawn-v2',
    confirmedTasks: [{ title: 'D-001: v2', scope: 'Build core module v2', deliverableId: 'D-001', taskIds: ['TASK-001'] }],
    plannedBaseCommit: baseCommit,
    actualBaseCommit: baseCommit,
  })
  const graphV2 = parsePlanGraphFromDir(join(repoDir, 'docs', 'initiatives', init.slug))
  revisions.approveRevision({
    initiativeId: init.id,
    snapshotDir: frozenV2.dir,
    planBundleSha256: bundleV2,
    baseCommit,
    actor: 'owner',
    planGraph: graphV2,
  })

  // Create a real separate ticket worktree for oldTicket D-001 with real code diff + secret + sensitive .env modification
  const wtDir = join(root, 'wt-old-d1')
  runGit(repoDir, 'worktree', 'add', '-q', '-b', 'ticket/old-d1', wtDir, baseCommit)
  writeFileSync(
    join(wtDir, 'src', 'app.ts'),
    'export const v = 2\nexport const leaked = "sk-rev-super-secret-value-99999"\n',
  )
  writeFileSync(join(wtDir, '.env'), 'DB_PASSWORD=topsecret\n')
  runGit(wtDir, 'add', 'src/app.ts', '.env')
  runGit(wtDir, 'commit', '-q', '-m', 'prior attempt work')
  const wtGitDir = runGit(wtDir, 'rev-parse', '--git-dir')

  let capturedPriorDiff: string | null = null
  const result = await revisions.supersedeTicket({
    id: 'sup-d1-1',
    initiativeId: init.id,
    oldTicketId: ticketD1,
    reason: 'Architecture changed in rev-2',
    actor: 'owner',
    priorWorkspace: {
      directory: wtDir,
      gitDir: wtGitDir,
      baseCommit,
      baseBranch: 'main',
      branch: 'ticket/old-d1',
    },
    spawnReplacement: ({ priorPatchDiff, targetRevision }) => {
      assert.equal(targetRevision.revisionId, 'rev-2')
      capturedPriorDiff = priorPatchDiff
      return { ticketId: 'ticket-rev2-d1', deliverableId: 'D-001' }
    },
  })

  // 1. Old ticket stopped via Engine `stop` semantics; NEVER closes remote PR or deletes remote branch!
  assert.equal(result.stopped, true)
  assert.equal(result.remotePrClosed, false)
  assert.equal(result.remoteBranchDeleted, false)
  assert.equal(result.oldTicketId, ticketD1)
  assert.equal(result.newTicketId, 'ticket-rev2-d1')
  assert.equal(domain.store.tickets.get(ticketD1)?.ended?.outcome, 'stopped')

  // 2. Prior-attempt patch exported with 0600 perms, real diff present, secret redacted, .env stripped!
  assert.ok(result.priorPatchPath && existsSync(result.priorPatchPath))
  assert.equal(statSync(result.priorPatchPath).mode & 0o777, 0o600)
  const patchText = readFileSync(result.priorPatchPath, 'utf8')
  assert.equal(patchText, capturedPriorDiff)
  assert.ok(patchText.includes('export const v = 2'))
  assert.equal(patchText.includes('sk-rev-super-secret-value-99999'), false)
  assert.ok(patchText.includes('[REDACTED]'))
  assert.equal(patchText.includes('DB_PASSWORD'), false)
  assert.equal(patchText.includes('.env'), false)

  // 3. Old rev-1 deliverable marked `superseded` with `supersededByTicketId`, rev-2 deliverable linked to new ticket!
  const oldDelAfter = initiatives.getDeliverable(d1Row.id)!
  assert.equal(oldDelAfter.status, 'superseded')
  assert.equal(oldDelAfter.supersededByTicketId, 'ticket-rev2-d1')
  const newDelAfter = initiatives.getDeliverableByKey(init.id, 'D-001', 'rev-2')!
  assert.equal(newDelAfter.status, 'spawned')
  assert.equal(newDelAfter.ticketId, 'ticket-rev2-d1')

  // 4. Idempotent replay & conflict
  const replay = await revisions.supersedeTicket({
    id: 'sup-d1-1',
    initiativeId: init.id,
    oldTicketId: ticketD1,
    reason: 'Architecture changed in rev-2',
    actor: 'owner',
    priorWorkspace: { directory: wtDir, gitDir: wtGitDir, baseCommit, baseBranch: 'main', branch: 'ticket/old-d1' },
  })
  assert.deepEqual(replay, result)
  await assert.rejects(
    revisions.supersedeTicket({
      id: 'sup-d1-1',
      initiativeId: init.id,
      oldTicketId: ticketD1,
      reason: 'Different reason',
      actor: 'owner',
    }),
    new RegExp(IDEMPOTENCY_CONFLICT),
  )

  // 5. Integration branch metadata persists cleanly and rejects unsafe branch refs
  const updatedRev = revisions.setIntegrationBranch({
    initiativeId: init.id,
    branch: 'initiative/rev-demo',
    mode: 'created',
    createdByHost: true,
  })
  assert.equal(updatedRev.integrationBranch, 'initiative/rev-demo')
  assert.equal(updatedRev.integrationBranchMode, 'created')
  assert.equal(updatedRev.integrationBranchCreatedByHost, true)
  assert.deepEqual(revisions.getIntegrationBranch(init.id), {
    revisionId: 'rev-2',
    branch: 'initiative/rev-demo',
    mode: 'created',
    createdByHost: true,
  })
  assert.throws(
    () =>
      revisions.setIntegrationBranch({
        initiativeId: init.id,
        branch: '--evil',
        mode: 'created',
        createdByHost: true,
      }),
    /INVALID_ARGUMENT/,
  )

  // Standalone exportPriorAttemptPatch size cap check
  const tinyCap = await exportPriorAttemptPatch({
    stateDir,
    initiativeId: init.id,
    oldTicketId: 'cap-test',
    workspace: { directory: wtDir, gitDir: wtGitDir, baseCommit },
    secrets: ['sk-rev-super-secret-value-99999'],
    maxBytes: 40,
  })
  assert.equal(tinyCap.exported, true)
  assert.equal(tinyCap.truncated, true)
  assert.equal(tinyCap.hiddenSensitiveFiles, 1)
  assert.equal(computeDocSha256(readFileSync(tinyCap.patchPath!)).length, 64)

  // Already-merged deliverable ticket cannot be superseded
  initiatives.updateDeliverable(newDelAfter.id, { status: 'merged' })
  await assert.rejects(
    revisions.supersedeTicket({
      id: 'sup-merged-fail',
      initiativeId: init.id,
      oldTicketId: 'ticket-rev2-d1',
      reason: 'Try to supersede merged',
      actor: 'owner',
      replacementTicketId: 'ticket-rev2-d1-dup',
    }),
    (err: unknown) => err instanceof RevisionError && err.code === 'TICKET_ALREADY_MERGED',
  )
})

test('cancelRevision allocates monotonically increasing rev-3 after cancel and fails closed on corrupted snapshot', (t) => {
  const { repoDir, revisions, init, frozenV1 } = setupRevisionFixture(t)
  const slugDir = join(repoDir, 'docs', 'initiatives', init.slug)

  // Create rev-2 -> cancel rev-2 -> create rev-3 (never overwriting cancelled rev-2 audit row)
  const rev2 = revisions.createRevision({ initiativeId: init.id, draftStage: 'spec', actor: 'owner' }).revision
  assert.equal(rev2.revisionId, 'rev-2')
  revisions.cancelRevision({ initiativeId: init.id, actor: 'owner' })
  const rev3 = revisions.createRevision({ initiativeId: init.id, draftStage: 'plan', actor: 'owner' }).revision
  assert.equal(rev3.revisionId, 'rev-3')
  assert.equal(rev3.revisionNumber, 3)
  assert.deepEqual(
    revisions.listRevisions(init.id).map((r) => `${r.revisionId}:${r.status}`),
    ['rev-1:approved', 'rev-2:cancelled', 'rev-3:draft'],
  )

  // Corrupt a file inside frozen rev-1 snapshot -> cancelRevision MUST fail closed BEFORE modifying workspace!
  writeDoc(repoDir, init.slug, 'spec.md', '# Draft rev-3 edit\n', { expectedSlug: init.slug })
  writeFileSync(join(frozenV1.dir, 'spec.md'), '# Tampered frozen snapshot\n')
  assert.throws(
    () => revisions.cancelRevision({ initiativeId: init.id, actor: 'owner' }),
    (err: unknown) => err instanceof RevisionError && err.code === 'SNAPSHOT_CORRUPTED',
  )
  assert.equal(readFileSync(join(slugDir, 'spec.md'), 'utf8'), '# Draft rev-3 edit\n')
})
