import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  PlanGraphError,
  computeAllowedTestPaths,
  isPathAllowedForVerifierTest,
  parsePlanGraph,
  parsePlanGraphFromDir,
  pathPatternsIntersect,
  patternSubsumes,
  validatePlanGraph,
} from '../src/host/plan-graph.ts'
import { defaultVendorSdlcRoot, runStructureEvaluator } from '../src/host/sdlc-adapter.ts'

function makeTaskMd(opts: {
  id: string
  status?: string
  parent?: string
  dependsOn?: string
  parallelGroup?: string
  worktree?: string
  writeSet: string
  protectedFiles: string
  commands?: string
  testFilesLabel?: 'Test files to add/update' | 'Test files'
  testFiles?: string
}): string {
  const label = opts.testFilesLabel ?? 'Test files to add/update'
  return `# Task Plan: ${opts.id} implementation

ID: ${opts.id}
Status: ${opts.status ?? 'BLOCKED'}
Parent: ${opts.parent ?? 'FEAT-001'}
Requirements: FR-009, AC-005
Depends on: ${opts.dependsOn ?? 'None'}
Parallel group: ${opts.parallelGroup ?? 'None'}
Parallelization class: Sequential
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/demo
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/${opts.id.toLowerCase()}
Worktree: ${opts.worktree ?? `wt-${opts.id.toLowerCase()}`}
Expected write set: ${opts.writeSet}
Protected files/surfaces: ${opts.protectedFiles}
Shared contracts: None
Delegation level: D2
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: main / Initiator
Human checkpoint: GATE-001

## Objective
Complete ${opts.id}.

## Execution Context
Standard local task execution.

## Implementation Boundary
Stay inside Expected write set.

## Planned Steps
1. Implement changes.
2. Run tests.

## Tests and Evals
- Commands: ${opts.commands ?? `\`node --test tests/${opts.id.toLowerCase()}.test.ts\``}
- ${label}: ${opts.testFiles ?? `\`tests/${opts.id.toLowerCase()}.test.ts\``}

## Completion Evidence
Test logs with 0 failed.

## Stop Conditions
Stop if blocked.

## Risks and Escalation
Escalate to Initiator.

## Required Handoff
Execution report.
`
}

function makeFeaturePlanMd(opts: {
  deliverableRows: string[]
  gatesBlock: string
  parentHeading?: string
  type?: string
  id?: string
}): string {
  const planType = opts.type ?? 'Feature'
  const id = opts.id ?? 'FEAT-001'
  const heading = opts.parentHeading ?? 'Task Map and Dependencies'
  const table = [
    '| Deliverable | Tasks | Depends on | Gate after | Summary |',
    '|---|---|---|---|---|',
    ...opts.deliverableRows,
  ].join('\n')

  if (planType === 'Improvement') {
    return `# Improvement Execution Plan: Demo Improvement

ID: ${id}
Type: Improvement
Status: Draft
Version: 0.1
Verification tier: standard
Specification: [Spec](spec.md)
Specification version: 0.1
Base revision: 073a9af910d561b2c614202ba601a547983a9520

## Planning Objective
Optimize search latency.

## Approved Inputs and Baseline
Approved spec v0.1.

## Current-System Findings
Observed baseline latency.

## Measurement and Benchmark Foundation
Benchmark script recorded.

## Implementation Strategy and Experiments
Incremental optimization.

## ${heading}

### Deliverable Map

${table}

## Parallel Execution and Capacity
Single lane.

## Invariants and Regression Protection
Keep public API unchanged.

## Tests, Evals, and Acceptance Evidence
Unit, Functional, Integration, Smoke, E2E, and Regression tests.

## Integration, Rollout, and Rollback
Revert on regression.

## Risks, Assumptions, and Blockers
None blocking.

## Requirement Traceability
All requirements covered.

## Human Checkpoints

${opts.gatesBlock}

## Human Approval
- Decision: Pending
- Approver: Initiator
- Approval evidence: Pending
`
  }

  return `# Feature Execution Plan: Web Workbench 12-Task Fixture

ID: ${id}
Type: ${planType}
Status: Draft
Version: 0.1
Verification tier: standard
Parent epic/enabler: None
Requirements: FR-009, AC-005
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/demo
Base revision: 073a9af910d561b2c614202ba601a547983a9520

## Outcome and Scope
Full structured plan.

## Current-System Findings
Observed baseline.

## Implementation Strategy
Four phased deliverables with four gates.

## Change-Impact Map
Touches host, gateway, and web UI.

## ${heading}

### Deliverable Map

${table}

## Data, API, Event, and Integration Work
SQLite and REST contracts.

## Security, Permissions, and Tenant Isolation
Strict write boundaries.

## Agent, Harness, LLM, Tool, Memory, and HIL Work
Deterministic host orchestration.

## UI and Experience Work
Workbench panels.

## Tests, Evals, and Evidence
Covers Unit, Functional, Integration, Smoke, E2E, and Regression layers.

## Integration, Rollout, and Rollback
Merge per gate; rollback via git revert.

## Risks, Assumptions, and Human Checkpoints
All four gates require human approval.

## Human Checkpoints

${opts.gatesBlock}

## Completion Gate
All gates approved.

## Human Approval
- Decision: Pending
- Approver: Initiator
- Approval evidence: Pending
`
}

test('self-bootstrap (IMP-004): parses this repository own docs/plans/design-to-impl-pipeline/ and matches evaluate_plan.py bundle_sha256 byte-for-byte', () => {
  const selfPlanDir = resolve(defaultVendorSdlcRoot(), '..', '..', 'docs', 'plans', 'design-to-impl-pipeline')
  const graph = parsePlanGraphFromDir(selfPlanDir)

  assert.equal(graph.planType, 'feature')
  assert.equal(graph.deliverableMapHeading, 'Task Map and Dependencies')
  assert.equal(graph.deliverables.length, 9)
  assert.equal(graph.tasks.length, 15)
  assert.equal(graph.gates.length, 5)

  // Binding plan.md approval condition 5: GATE-005 terminal `Initiative completion` -> empty unlocks []
  assert.deepEqual(graph.gatesById['GATE-001'].unlocks, ['D-002'])
  assert.equal(graph.gatesById['GATE-001'].isTerminal, false)
  assert.deepEqual(graph.gatesById['GATE-002'].unlocks, ['D-003', 'D-004'])
  assert.deepEqual(graph.gatesById['GATE-004'].unlocks, ['D-007', 'D-008'])
  assert.deepEqual(graph.gatesById['GATE-005'].unlocks, [])
  assert.equal(graph.gatesById['GATE-005'].isTerminal, true)

  // Verify TASK-004 command extraction strips trailing Chinese health-signal annotation cleanly
  const task004 = graph.tasksById['TASK-004']
  assert.ok(task004)
  assert.equal(task004.deliverableId, 'D-002')
  assert.equal(task004.parallelGroup, 'PG-MVP1-FOUNDATION')
  assert.ok(task004.verifyCommands.includes('npm test'))
  assert.ok(!task004.verifyCommands.includes('0 failed'))
  assert.ok(task004.expectedWriteSet.includes('.gitmodules'))
  assert.ok(task004.expectedWriteSet.includes('vendor/sdlc-tickets'))

  // Real evaluate_plan.py passes and produces byte-identical bundle_sha256
  const evalRes = runStructureEvaluator('plan', selfPlanDir)
  assert.equal(evalRes.ok, true)
  assert.equal(evalRes.structurallyComplete, true)
  assert.equal(graph.bundleSha256, evalRes.bundleSha256)
})

test('AC-005 positive: 12-task (11 BLOCKED) / 4-GATE fixture parses accurately and passes real evaluate_plan.py with matching bundle_sha256', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-pg-12task-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const tasksDir = join(root, 'plans', 'tasks')
  mkdirSync(tasksDir, { recursive: true })

  const planMd = makeFeaturePlanMd({
    deliverableRows: [
      '| `D-001` | `TASK-001`, `TASK-002`, `TASK-003` | None | `GATE-001` | Phase 1 foundation |',
      '| `D-002` | `TASK-004`, `TASK-005`, `TASK-006` | `GATE-001` | `GATE-002` | Phase 2 backend |',
      '| `D-003` | `TASK-007`, `TASK-008`, `TASK-009` | `GATE-001` | `GATE-003` | Phase 2 frontend |',
      '| `D-004` | `TASK-010`, `TASK-011`, `TASK-012` | `GATE-002`, `GATE-003` | `GATE-004` | Phase 3 E2E acceptance |',
    ],
    gatesBlock: `### GATE-001
- Depends on: \`D-001\`
- Evidence: Phase 1 tests pass.
- Unlocks: \`D-002\`, \`D-003\`

### GATE-002
- Depends on: \`D-002\`
- Evidence: Backend contract frozen.
- Unlocks: \`D-004\`

### GATE-003
- Depends on: \`D-003\`
- Evidence: Frontend build and tests green.
- Unlocks: \`D-004\`

### GATE-004
- Depends on: \`D-004\`
- Evidence: Full E2E acceptance passing.
- Unlocks: Initiative completion`,
  })
  writeFileSync(join(root, 'plan.md'), planMd, 'utf8')

  // 12 tasks: TASK-001 is READY FOR AGENT, TASK-002..TASK-012 are BLOCKED; D-002 and D-003 are parallel with disjoint write sets
  const taskSpecs: Array<{ id: string; status: string; dep: string; write: string; prot: string; testFile: string }> = [
    { id: 'TASK-001', status: 'READY FOR AGENT', dep: 'None', write: '`src/core-ext/a.ts`', prot: '`src/core/*`', testFile: '`tests/t01.test.ts`' },
    { id: 'TASK-002', status: 'BLOCKED', dep: 'TASK-001', write: '`src/core-ext/b.ts`', prot: '`src/core/*`', testFile: '`tests/t02.test.ts`' },
    { id: 'TASK-003', status: 'BLOCKED', dep: 'TASK-002', write: '`src/core-ext/c.ts`', prot: '`src/core/*`', testFile: '`tests/t03.test.ts`' },
    { id: 'TASK-004', status: 'BLOCKED', dep: 'TASK-003, GATE-001', write: '`src/host/m1.ts`', prot: '`src/core/*`, `web/*`', testFile: '`tests/t04.test.ts`' },
    { id: 'TASK-005', status: 'BLOCKED', dep: 'TASK-004', write: '`src/host/m2.ts`', prot: '`src/core/*`, `web/*`', testFile: '`tests/t05.test.ts`' },
    { id: 'TASK-006', status: 'BLOCKED', dep: 'TASK-005', write: '`src/host/m3.ts`', prot: '`src/core/*`, `web/*`', testFile: '`tests/t06.test.ts`' },
    { id: 'TASK-007', status: 'BLOCKED', dep: 'TASK-003, GATE-001', write: '`web/src/p1.tsx`', prot: '`src/*`, `tests/*`', testFile: '`web/src/p1.test.tsx`' },
    { id: 'TASK-008', status: 'BLOCKED', dep: 'TASK-007', write: '`web/src/p2.tsx`', prot: '`src/*`, `tests/*`', testFile: '`web/src/p2.test.tsx`' },
    { id: 'TASK-009', status: 'BLOCKED', dep: 'TASK-008', write: '`web/src/p3.tsx`', prot: '`src/*`, `tests/*`', testFile: '`web/src/p3.test.tsx`' },
    { id: 'TASK-010', status: 'BLOCKED', dep: 'TASK-006, TASK-009, GATE-002, GATE-003', write: '`tests/e2e-1.test.ts`', prot: '`src/core/*`', testFile: '`tests/e2e-1.test.ts`' },
    { id: 'TASK-011', status: 'BLOCKED', dep: 'TASK-010', write: '`tests/e2e-2.test.ts`', prot: '`src/core/*`', testFile: '`tests/e2e-2.test.ts`' },
    { id: 'TASK-012', status: 'BLOCKED', dep: 'TASK-011', write: '`tests/e2e-3.test.ts`', prot: '`src/core/*`', testFile: '`tests/e2e-3.test.ts`' },
  ]
  for (const spec of taskSpecs) {
    writeFileSync(
      join(tasksDir, `${spec.id}.md`),
      makeTaskMd({
        id: spec.id,
        status: spec.status,
        dependsOn: spec.dep,
        writeSet: spec.write,
        protectedFiles: spec.prot,
        testFiles: spec.testFile,
      }),
      'utf8',
    )
  }

  const graph = parsePlanGraphFromDir(root)
  assert.equal(graph.deliverables.length, 4)
  assert.equal(graph.gates.length, 4)
  assert.equal(graph.tasks.length, 12)
  assert.equal(graph.tasks.filter((task) => task.status === 'BLOCKED').length, 11)
  assert.equal(graph.tasks.filter((task) => task.status === 'READY FOR AGENT').length, 1)
  assert.deepEqual(graph.deliverablesById['D-001'].taskIds, ['TASK-001', 'TASK-002', 'TASK-003'])
  assert.deepEqual(graph.deliverablesById['D-004'].dependsOn, ['GATE-002', 'GATE-003'])
  assert.equal(graph.gatesById['GATE-004'].isTerminal, true)
  assert.deepEqual(graph.gatesById['GATE-004'].unlocks, [])

  // Real evaluate_plan.py natively passes with byte-identical bundle_sha256
  const evalRes = runStructureEvaluator('plan', root)
  assert.equal(evalRes.ok, true)
  assert.equal(evalRes.structurallyComplete, true)
  assert.equal(evalRes.report?.task_plan_count, 12)
  assert.equal(graph.bundleSha256, evalRes.bundleSha256)
})

test('supports improvement/bug Dependency Graph and Task Plan heading, Execution Orchestration, None/Not applicable, - Test files: alias, and allowedTestPaths subtraction', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-pg-impr-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const tasksDir = join(root, 'plans', 'tasks')
  mkdirSync(tasksDir, { recursive: true })

  const planMd = makeFeaturePlanMd({
    type: 'Improvement',
    id: 'IMPR-001',
    parentHeading: 'Dependency Graph and Task Plan',
    deliverableRows: [
      '| `D-001` | `TASK-001` | None | None | Docs-only / read-only test deliverable |',
      '| `D-002` | `TASK-002` | `D-001` | `GATE-001` | Search speedup with `- Test files:` alias |',
    ],
    gatesBlock: `### GATE-001
Depends on: D-002
Evidence: Latency benchmark < 1s.
Unlocks: None`,
  })
  writeFileSync(join(root, 'plan.md'), planMd, 'utf8')
  writeFileSync(
    join(tasksDir, 'TASK-001.md'),
    makeTaskMd({
      id: 'TASK-001',
      status: 'READY FOR ENGINEER',
      parent: 'IMPR-001',
      writeSet: '`docs/perf-notes.md`',
      // Protect all test paths so allowedTestPaths becomes empty -> readonlyTestOnly=true
      protectedFiles: '`tests/**`, `**/*.test.*`, `**/*.spec.*`',
      testFilesLabel: 'Test files',
      testFiles: 'Not applicable — documentation update only',
      commands: '`npm test`',
    }),
    'utf8',
  )
  writeFileSync(
    join(tasksDir, 'TASK-002.md'),
    makeTaskMd({
      id: 'TASK-002',
      status: 'BLOCKED',
      parent: 'IMPR-001',
      dependsOn: 'TASK-001',
      writeSet: '`src/host/search.ts`',
      protectedFiles: 'None',
      testFilesLabel: 'Test files',
      testFiles: '`tests/search-perf.test.ts`, `benchmarks/search.mjs`',
      commands: '`node --test tests/search-perf.test.ts`',
    }),
    'utf8',
  )

  const graph = parsePlanGraphFromDir(root)
  assert.equal(graph.planType, 'improvement')
  assert.equal(graph.deliverableMapHeading, 'Dependency Graph and Task Plan')
  assert.equal(graph.gatesById['GATE-001'].isTerminal, true)
  assert.deepEqual(graph.gatesById['GATE-001'].unlocks, [])

  // D-001 has empty allowedTestPaths -> readonlyTestOnly = true
  assert.deepEqual(graph.deliverablesById['D-001'].testFiles, [])
  assert.deepEqual(graph.deliverablesById['D-001'].allowedTestPaths, [])
  assert.equal(graph.deliverablesById['D-001'].readonlyTestOnly, true)

  // D-002 keeps default verifierTestPaths union taskTestFiles
  assert.ok(graph.deliverablesById['D-002'].allowedTestPaths.includes('tests/**'))
  assert.ok(graph.deliverablesById['D-002'].allowedTestPaths.includes('benchmarks/search.mjs'))
  assert.equal(graph.deliverablesById['D-002'].readonlyTestOnly, false)

  // Real evaluate_plan.py also accepts this improvement plan
  const evalRes = runStructureEvaluator('plan', root)
  assert.equal(evalRes.ok, true)
  assert.equal(evalRes.structurallyComplete, true)
  assert.equal(graph.bundleSha256, evalRes.bundleSha256)

  // Also test `Execution Orchestration` heading (project plan)
  const projPlan = makeFeaturePlanMd({
    parentHeading: 'Execution Orchestration',
    deliverableRows: ['| `D-001` | `TASK-001` | None | None | Single project slice |'],
    gatesBlock: '',
  })
  const projGraph = parsePlanGraph({
    masterMarkdown: projPlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'READY FOR AGENT',
        writeSet: '`src/app.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(projGraph.deliverableMapHeading, 'Execution Orchestration')
})

test('AC-005 negative: rejects legacy 3-column table, missing Deliverable Map, prose Protected files/surfaces, orphan TASK, unknown dep, cycles, and write-set collisions', () => {
  // 1. Legacy 3-column plan without Deliverable Map -> MISSING_DELIVERABLE_MAP
  const legacyPlan = `# Project Plan
## Tasks
| Task | Depends on | Scope |
|---|---|---|
| TASK-001 | None | Everything |
`
  const rLegacy = validatePlanGraph({ masterMarkdown: legacyPlan, childFiles: {} })
  assert.equal(rLegacy.ok, false)
  assert.ok(rLegacy.issues.some((i) => i.code === 'MISSING_DELIVERABLE_MAP'))

  // 2. Wrong columns inside ### Deliverable Map -> INVALID_DELIVERABLE_MAP_COLUMNS
  const badColsPlan = `# Plan
## Task Map and Dependencies
### Deliverable Map
| Deliverable | Tasks | Summary |
|---|---|---|
| \`D-001\` | \`TASK-001\` | Bad 3-col table |
`
  const rCols = validatePlanGraph({
    masterMarkdown: badColsPlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'READY FOR AGENT',
        writeSet: '`src/a.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(rCols.ok, false)
  assert.ok(rCols.issues.some((i) => i.code === 'INVALID_DELIVERABLE_MAP_COLUMNS'))

  // 3. Non-machine-readable prose in Protected files/surfaces -> INVALID_PROTECTED_FILES
  const oneDeliverablePlan = makeFeaturePlanMd({
    deliverableRows: ['| `D-001` | `TASK-001` | None | None | Single deliverable |'],
    gatesBlock: '',
  })
  const rProseProtected = validatePlanGraph({
    masterMarkdown: oneDeliverablePlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'READY FOR AGENT',
        writeSet: '`src/a.ts`',
        protectedFiles: 'Core domain invariants and existing delivery logic',
      }),
    },
  })
  assert.equal(rProseProtected.ok, false)
  assert.ok(rProseProtected.issues.some((i) => i.code === 'INVALID_PROTECTED_FILES'))

  // 4. Invalid Status (not BLOCKED | READY FOR ENGINEER | READY FOR AGENT) -> INVALID_TASK_STATUS
  const rBadStatus = validatePlanGraph({
    masterMarkdown: oneDeliverablePlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'IN PROGRESS',
        writeSet: '`src/a.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(rBadStatus.ok, false)
  assert.ok(rBadStatus.issues.some((i) => i.code === 'INVALID_TASK_STATUS'))

  // 5. Orphan TASK-*.md not assigned to any Deliverable -> ORPHAN_TASK_FILE
  const rOrphan = validatePlanGraph({
    masterMarkdown: oneDeliverablePlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'READY FOR AGENT',
        writeSet: '`src/a.ts`',
        protectedFiles: '`src/core/*`',
      }),
      'plans/tasks/TASK-099-deferred.md': makeTaskMd({
        id: 'TASK-099',
        status: 'BLOCKED',
        writeSet: '`src/z.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(rOrphan.ok, false)
  assert.ok(rOrphan.issues.some((i) => i.code === 'ORPHAN_TASK_FILE' && i.id === 'TASK-099'))

  // 6. Unknown dependency -> UNKNOWN_DEPENDENCY
  const unknownDepPlan = makeFeaturePlanMd({
    deliverableRows: ['| `D-001` | `TASK-001` | `D-999` | None | Unknown dep |'],
    gatesBlock: '',
  })
  const rUnknown = validatePlanGraph({
    masterMarkdown: unknownDepPlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'BLOCKED',
        dependsOn: 'TASK-888',
        writeSet: '`src/a.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(rUnknown.ok, false)
  assert.ok(rUnknown.issues.some((i) => i.code === 'UNKNOWN_DEPENDENCY' && i.id === 'D-001'))
  assert.ok(rUnknown.issues.some((i) => i.code === 'UNKNOWN_DEPENDENCY' && i.id === 'TASK-001'))

  // 7. Dependency cycle across Deliverables -> DEPENDENCY_CYCLE
  const cyclePlan = makeFeaturePlanMd({
    deliverableRows: [
      '| `D-001` | `TASK-001` | `D-002` | None | First |',
      '| `D-002` | `TASK-002` | `D-001` | None | Second |',
    ],
    gatesBlock: '',
  })
  const rCycle = validatePlanGraph({
    masterMarkdown: cyclePlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'BLOCKED',
        writeSet: '`src/a.ts`',
        protectedFiles: '`src/core/*`',
      }),
      'plans/tasks/TASK-002.md': makeTaskMd({
        id: 'TASK-002',
        status: 'BLOCKED',
        writeSet: '`src/b.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(rCycle.ok, false)
  assert.ok(rCycle.issues.some((i) => i.code === 'DEPENDENCY_CYCLE'))

  // 8. Parallel Deliverables without ordering dependency colliding (`src/host/*` vs `src/host/runtime.ts`) -> WRITE_SET_COLLISION
  const parallelDeliverablesPlan = makeFeaturePlanMd({
    deliverableRows: [
      '| `D-001` | `TASK-001` | None | None | Host wildcard |',
      '| `D-002` | `TASK-002` | None | None | Host runtime |',
    ],
    gatesBlock: '',
  })
  assert.throws(
    () =>
      parsePlanGraph({
        masterMarkdown: parallelDeliverablesPlan,
        childFiles: {
          'plans/tasks/TASK-001.md': makeTaskMd({
            id: 'TASK-001',
            status: 'READY FOR AGENT',
            writeSet: '`src/host/*`',
            protectedFiles: '`src/core/*`',
          }),
          'plans/tasks/TASK-002.md': makeTaskMd({
            id: 'TASK-002',
            status: 'READY FOR AGENT',
            writeSet: '`src/host/runtime.ts`',
            protectedFiles: '`src/core/*`',
          }),
        },
      }),
    (err: unknown) => err instanceof PlanGraphError && err.code === 'WRITE_SET_COLLISION',
  )

  // 9. Same Parallel group tasks inside one Deliverable colliding (`src/host/*` vs `src/host/runtime.ts`) -> WRITE_SET_COLLISION
  const samePgPlan = makeFeaturePlanMd({
    deliverableRows: ['| `D-001` | `TASK-001`, `TASK-002` | None | None | Parallel group collision |'],
    gatesBlock: '',
  })
  const rSamePg = validatePlanGraph({
    masterMarkdown: samePgPlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'READY FOR AGENT',
        parallelGroup: 'PG-1',
        writeSet: '`src/host/*`',
        protectedFiles: '`src/core/*`',
      }),
      'plans/tasks/TASK-002.md': makeTaskMd({
        id: 'TASK-002',
        status: 'BLOCKED',
        parallelGroup: 'PG-1',
        writeSet: '`src/host/runtime.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(rSamePg.ok, false)
  assert.ok(rSamePg.issues.some((i) => i.code === 'WRITE_SET_COLLISION'))

  // 10. Ordered Deliverables (`D-001 -> GATE-001 -> D-002`) touching the same file -> ALLOWED (no false collision)
  const orderedPlan = makeFeaturePlanMd({
    deliverableRows: [
      '| `D-001` | `TASK-001` | None | `GATE-001` | First touches runtime |',
      '| `D-002` | `TASK-002` | `GATE-001` | None | Second touches runtime |',
    ],
    gatesBlock: `### GATE-001
- Depends on: \`D-001\`
- Evidence: D-001 merged.
- Unlocks: \`D-002\``,
  })
  const okOrdered = parsePlanGraph({
    masterMarkdown: orderedPlan,
    childFiles: {
      'plans/tasks/TASK-001.md': makeTaskMd({
        id: 'TASK-001',
        status: 'READY FOR AGENT',
        writeSet: '`src/host/runtime.ts`',
        protectedFiles: '`src/core/*`',
      }),
      'plans/tasks/TASK-002.md': makeTaskMd({
        id: 'TASK-002',
        status: 'BLOCKED',
        dependsOn: 'TASK-001, GATE-001',
        writeSet: '`src/host/runtime.ts`',
        protectedFiles: '`src/core/*`',
      }),
    },
  })
  assert.equal(okOrdered.deliverables.length, 2)
})

test('path/glob intersection and allowedTestPaths matrix covers exact, directory prefix, single-star, double-star, and brace globs', () => {
  // Intersecting pairs
  const intersecting: Array<[string, string]> = [
    ['src/host/runtime.ts', 'src/host/runtime.ts'],
    ['./src/host/runtime.ts', 'src/host/runtime.ts'],
    ['src/host/*', 'src/host/runtime.ts'],
    ['src/host/**', 'src/host/sub/runtime.ts'],
    ['src/host/', 'src/host/sub/runtime.ts'],
    ['src/host', 'src/host/runtime.ts'],
    ['vendor/sdlc-tickets', 'vendor/sdlc-tickets/skills/plan-readiness/SKILL.md'],
    ['src/host/a*.ts', 'src/host/*b.ts'],
    ['**/*.test.*', 'web/src/App.test.tsx'],
    ['src/**/runtime.ts', 'src/runtime.ts'],
    ['src/**/runtime.ts', 'src/a/b/runtime.ts'],
    ['tests/mvp{0,1,2}.test.ts', 'tests/mvp1.test.ts'],
    ['tests/*.test.*', 'tests/foo.test.ts'],
  ]
  for (const [a, b] of intersecting) {
    assert.equal(pathPatternsIntersect(a, b), true, `Expected intersection: ${a} vs ${b}`)
    assert.equal(pathPatternsIntersect(b, a), true, `Expected symmetric intersection: ${b} vs ${a}`)
  }

  // Disjoint pairs
  const disjoint: Array<[string, string]> = [
    ['src/host/config.ts', 'src/host/storage.ts'],
    ['src/host', 'src/host-extra/runtime.ts'],
    ['src/host/*', 'src/web/*'],
    ['src/host/*', 'src/host/sub/runtime.ts'],
    ['src/host/*.ts', 'src/host/*.js'],
    ['tests/*.test.ts', 'tests/*.spec.ts'],
    ['tests/mvp{0,1}.test.ts', 'tests/mvp2.test.ts'],
    ['*.ts', 'src/a.ts'],
    ['src/**', 'web/**'],
  ]
  for (const [a, b] of disjoint) {
    assert.equal(pathPatternsIntersect(a, b), false, `Expected disjoint: ${a} vs ${b}`)
    assert.equal(pathPatternsIntersect(b, a), false, `Expected symmetric disjoint: ${b} vs ${a}`)
  }

  // Subsumption & allowedTestPaths checks
  assert.equal(patternSubsumes('tests/**', 'tests/unit/a.test.ts'), true)
  assert.equal(patternSubsumes('tests/**', 'tests/**'), true)
  assert.equal(patternSubsumes('tests/*', 'tests/a.test.ts'), true)
  assert.equal(patternSubsumes('tests/*', 'tests/**'), false)

  const allowed = computeAllowedTestPaths(
    ['tests/**', '**/*.test.*', '**/*.spec.*'],
    ['tests/custom.test.ts', 'e2e/smoke.mjs'],
    ['tests/custom.test.ts', 'tests/secret/**'],
  )
  assert.ok(allowed.includes('tests/**'))
  assert.ok(allowed.includes('e2e/smoke.mjs'))
  assert.ok(!allowed.includes('tests/custom.test.ts'))
  assert.equal(isPathAllowedForVerifierTest('tests/secret/leak.test.ts', allowed, ['tests/secret/**']), false)
  assert.equal(isPathAllowedForVerifierTest('tests/unit/ok.test.ts', allowed, ['tests/secret/**']), true)
  assert.equal(isPathAllowedForVerifierTest('src/host/runtime.ts', allowed, ['src/core/*']), false)
})
