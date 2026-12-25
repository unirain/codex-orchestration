import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ToolContext } from '../src/codex/session.ts'
import { ROLES } from '../src/codex/tools.ts'
import { key } from '../src/core/ids.ts'
import type { Config } from '../src/host/config.ts'
import {
  checkBaseDrift,
  checkLocalWorktreeClean,
  DESIGN_ADAPTER_MAPPING,
} from '../src/host/deliverable-orchestrator.ts'
import {
  HANDOFF_UPSTREAM_REPORTS_DIR,
  readHandoffManifest,
  resolveHandoffDir,
  ticketHandoffRef,
} from '../src/host/handoff.ts'
import { computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'
import {
  buildIntentWaiverHeader,
  buildSpecWaiverHeaders,
  computeWaiverHash8,
  defaultVendorSdlcRoot,
} from '../src/host/sdlc-adapter.ts'
import { RoleHandlers } from '../src/host/tools.ts'

const REPO_ROOT = join(import.meta.dirname, '..')
const VENDOR_SDLC_ROOT = defaultVendorSdlcRoot(REPO_ROOT)
const HAS_PYTHON3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=MVP1Test', '-c', 'user.email=mvp1@example.com', '-c', 'commit.gpgsign=false', ...args],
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
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  }
  return res.stdout.trim()
}

function setupRepoWithOrigin(root: string): { repoDir: string; originDir: string; baseCommit: string } {
  const repoDir = join(root, 'repo')
  const originDir = join(root, 'origin.git')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(join(repoDir, 'tests'), { recursive: true })
  runGit(repoDir, 'init', '-b', 'main')
  writeFileSync(join(repoDir, 'README.md'), '# MVP-1 Test Repo\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'base.ts'), 'export const base = 1\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'protected.ts'), 'export const protectedVal = true\n', 'utf8')
  runGit(repoDir, 'add', '.')
  runGit(repoDir, 'commit', '-m', 'init')
  runGit(root, 'clone', '--bare', repoDir, originDir)
  runGit(repoDir, 'remote', 'add', 'origin', originDir)
  runGit(repoDir, 'fetch', 'origin')
  runGit(repoDir, 'branch', '--set-upstream-to=origin/main', 'main')
  const baseCommit = runGit(repoDir, 'rev-parse', 'HEAD')
  return { repoDir, originDir, baseCommit }
}

/**
 * Commits a change directly into the bare `origin.git` via an isolated temporary clone,
 * leaving `repoDir` untouched so remote baseCommit drift is tested realistically.
 */
function pushRemoteCommitToBareOrigin(
  root: string,
  originDir: string,
  relPath: string,
  content: string,
  message: string,
): string {
  const scratch = mkdtempSync(join(root, 'remote-push-'))
  try {
    runGit(root, 'clone', originDir, scratch)
    const full = join(scratch, relPath)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf8')
    runGit(scratch, 'add', relPath)
    runGit(scratch, 'commit', '-m', message)
    runGit(scratch, 'push', 'origin', 'main')
    return runGit(scratch, 'rev-parse', 'HEAD')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function validIntentMd(extra = ''): string {
  return `# Intent: MVP-1 Orchestration

Type: Feature
Status: Draft
Owner: Initiator
Last updated: 2026-12-24

## Context and Evidence
Observed baseline in src/base.ts.

## User Need and Affected Roles
Operators need deterministic deliverable orchestration and cold-context readiness evals.

## Current State
Existing host lacks deliverable DAG orchestration.

## Desired Outcome
Deliverable DAG, cold evaluator, waivers, and drift guards run deterministically.

## Expected Behavior
Host orchestrates waves, gates, upstream reports, and cold-context evals.

## Key Scenarios
4-deliverable 2-gate execution with parallel wave 2 and human recovery.

## Scope
In scope: host orchestration, waivers, cold evals, handoff manifests.

## Non-Goals and Must Remain Unchanged
Out of scope: modifying src/core or src/web.

## Acceptance
All automated tests pass with zero failures.

## Constraints and Guardrails
Offline execution, strict plan-graph parsing, and persisted waiver anti-forgery.

## Dependencies and Assumptions
Python 3 and locked vendor/sdlc-tickets are available locally.

## Open Questions
None.

## Human Approval
- Decision: Pending
- Approver: Initiator
- Approval evidence: Pending
${extra}
`
}

function validSpecMd(intentHeaderLine = 'Intent: [Intent](intent.md)'): string {
  return `# Specification: MVP-1 Orchestration

Type: Feature
Status: Draft
Version: 0.1
Owner: Initiator
${intentHeaderLine}
Last updated: 2026-12-24

## Intent Traceability
Traces back to approved or human-waived intent.

## Parent Architecture and Inherited Decisions
Inherits host single-repository isolation and immutable mandates.

## Actors, Roles, and Permissions
Initiator approves gates and waivers; Design drafts docs; Evaluator audits in cold context.

## Workflows, States, Errors, and Recovery
Draft, evaluate, approve, spawn wave 1, merge, approve gate, unlock downstream, recover on failure.

## Functional Requirements
- \`FR-001\`: Host executes deterministic Deliverable DAG and human GATE checkpoints.

## Business Rules
- \`BR-001\`: Downstream unlocks only on merged outcome and approved GATE.

## Data Requirements
- \`DR-001\`: Freeze immutable handoff manifests with waivers, eval receipts, and upstream reports.

## Interfaces and Integrations
- \`IR-001\`: Expose idempotent host commands for waiver, eval, gate approve, plan preview, and recovery.

## Architecture and Technology Impact
Adds host deliverable orchestrator and extends runtime/handoff/tools/chat/trace.

## Agent, Model, Tool, Memory, and HIL Impact
- \`AI-001\`: Cold-context evaluator runs on fresh zero-history threads.

## Security, Privacy, and Compliance
- \`SEC-001\`: Reject forged waivers, write-set escalations, and protected-file removals.

## Non-Functional and Operational Requirements
- \`NFR-001\`: Restart recovery restores deliverables and gates without duplicate spawns.

## Rollout, Migration, and Rollback
SQLite v5 schema supports all tables cleanly.

## Acceptance Scenarios and Evals
- \`AC-001\` verifies \`FR-001\`, \`BR-001\`, \`SEC-001\`: E2E orchestration passes.

## Decision Register
| ID | Decision | Status | Owner | Rationale | Evidence |
|---|---|---|---|---|---|
| \`DEC-001\` | Strict Deliverable Map | Approved | Initiator | Eliminate heuristic spawns | Recorded |

## Constraints, Dependencies, Assumptions, and Risks
Depends on git, python3, and locked vendor/sdlc-tickets.

## Requirement Traceability
FR-001, BR-001, DR-001, SEC-001 verified by AC-001.

## Open Decisions
None.

## Human Approval
- Decision: Pending
- Approver: Initiator
- Approval evidence: Pending
`
}

function makeTaskMd(opts: {
  id: string
  title: string
  status?: 'READY FOR AGENT' | 'BLOCKED' | 'READY FOR ENGINEER'
  dependsOn?: string
  parallelGroup?: string
  worktree?: string
  baseRevision: string
  writeSet: string
  protectedFiles?: string
  commands?: string
  testFiles?: string
  checkpoint?: string
}): string {
  return `# Task Plan: ${opts.title}

ID: ${opts.id}
Status: ${opts.status ?? 'BLOCKED'}
Parent: FEAT-001
Requirements: FR-001, AC-001
Depends on: ${opts.dependsOn ?? 'None'}
Parallel group: ${opts.parallelGroup ?? 'None'}
Parallelization class: Sequential
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/mvp1-demo
Base revision: ${opts.baseRevision}
Branch: work/${opts.id.toLowerCase()}
Worktree: ${opts.worktree ?? `wt-${opts.id.toLowerCase()}`}
Expected write set: ${opts.writeSet}
Protected files/surfaces: ${opts.protectedFiles ?? '`src/protected.ts`'}
Shared contracts: None
Delegation level: D2
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: main / Initiator
Human checkpoint: ${opts.checkpoint ?? 'GATE-001'}

## Objective
Implement ${opts.title}.

## Execution Context
Standard isolated ticket workspace.

## Implementation Boundary
Stay inside Expected write set and never touch Protected files/surfaces.

## Planned Steps
1. Implement ${opts.id}.
2. Run verification commands.

## Tests and Evals
- Commands: ${opts.commands ?? `\`node --test tests/${opts.id.toLowerCase()}.test.ts\``}
- Test files to add/update: ${opts.testFiles ?? `\`tests/${opts.id.toLowerCase()}.test.ts\``}

## Completion Evidence
Test logs with 0 failed.

## Stop Conditions
Stop on protected-file conflict or unexpected failure.

## Risks and Escalation
Escalate to Initiator on drift or dependency failure.

## Required Handoff
Execution report via orchestrator_execution_report.
`
}

function validFourDeliverablePlanMd(opts: {
  baseRevision: string
  specHeaders?: string
  extraNote?: string
}): string {
  const specHeaders =
    opts.specHeaders ??
    'Specification: [Spec](spec.md)\nSpecification version: 0.1'
  return `# Feature Execution Plan: Four-Deliverable Pipeline

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-001, BR-001, AC-001
Depends on: None
Owner: Initiator
Integration owner: Initiator
${specHeaders}
Repository: org/mvp1-demo
Base revision: ${opts.baseRevision}

## Outcome and Scope
Deliver 4-deliverable DAG with 2 human checkpoints. ${opts.extraNote ?? ''}

## Current-System Findings
Observed baseline in src/base.ts.

## Implementation Strategy
Wave 1 builds foundation; Wave 2 runs two parallel deliverables after GATE-001; Wave 3 integrates and passes GATE-002.

## Change-Impact Map
Adds modular files under src/ and tests/.

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\`, \`TASK-002\` | None | \`GATE-001\` | Foundation schema and parser |
| \`D-002\` | \`TASK-003\` | \`GATE-001\` | None | Parallel lane alpha |
| \`D-003\` | \`TASK-004\` | \`GATE-001\` | None | Parallel lane beta |
| \`D-004\` | \`TASK-005\` | \`D-002\`, \`D-003\` | \`GATE-002\` | Final integration and acceptance |

## Data, API, Event, and Integration Work
Isolated deliverable write sets with zero collisions.

## Security, Permissions, and Tenant Isolation
Protected files remain locked across all deliverables.

## Agent, Harness, LLM, Tool, Memory, and HIL Work
Cold-context evaluator checks docs; human gates govern progression.

## UI and Experience Work
No UI modifications in fixture.

## Tests, Evals, and Evidence
Covers Unit, Functional, Integration, Smoke, E2E, and Regression layers.

## Integration, Rollout, and Rollback
Merge sequentially by wave; revert commit on rollback.

## Risks, Assumptions, and Human Checkpoints
All human checkpoints enforce merged prerequisites.

## Human Checkpoints

### GATE-001
- Depends on: \`D-001\`
- Evidence: Foundation tests green and D-001 merged.
- Unlocks: \`D-002\`, \`D-003\`

### GATE-002
- Depends on: \`D-004\`
- Evidence: Final integration tests green and D-004 merged.
- Unlocks: Initiative completion

## Completion Gate
GATE-002 approved by Initiator.

## Human Approval
- Decision: Pending
- Approver: Initiator
- Approval evidence: Pending
`
}

function writeFourDeliverableDocs(
  repoDir: string,
  slug: string,
  baseRevision: string,
  opts: { specHeaders?: string; skipIntent?: boolean; skipSpec?: boolean; intentHeaderLine?: string } = {},
) {
  const intent = opts.skipIntent
    ? null
    : writeDoc(repoDir, slug, 'intent.md', validIntentMd(), { expectedSlug: slug })
  const spec = opts.skipSpec
    ? null
    : writeDoc(repoDir, slug, 'spec.md', validSpecMd(opts.intentHeaderLine), { expectedSlug: slug })
  const plan = writeDoc(
    repoDir,
    slug,
    'plan.md',
    validFourDeliverablePlanMd({ baseRevision, specHeaders: opts.specHeaders }),
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-001.md',
    makeTaskMd({
      id: 'TASK-001',
      title: 'Foundation Schema',
      status: 'READY FOR AGENT',
      worktree: 'wt-d001',
      baseRevision,
      writeSet: '`src/schema.ts`, `tests/task-001.test.ts`',
      checkpoint: 'GATE-001',
    }),
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-002.md',
    makeTaskMd({
      id: 'TASK-002',
      title: 'Foundation Parser',
      status: 'BLOCKED',
      dependsOn: 'TASK-001',
      worktree: 'wt-d001',
      baseRevision,
      writeSet: '`src/parser.ts`, `tests/task-002.test.ts`',
      checkpoint: 'GATE-001',
    }),
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-003.md',
    makeTaskMd({
      id: 'TASK-003',
      title: 'Parallel Alpha',
      status: 'BLOCKED',
      dependsOn: 'TASK-002',
      parallelGroup: 'wave-2',
      worktree: 'wt-d002',
      baseRevision,
      writeSet: '`src/alpha.ts`, `tests/task-003.test.ts`',
      checkpoint: 'None',
    }),
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-004.md',
    makeTaskMd({
      id: 'TASK-004',
      title: 'Parallel Beta',
      status: 'BLOCKED',
      dependsOn: 'TASK-002',
      parallelGroup: 'wave-2',
      worktree: 'wt-d003',
      baseRevision,
      writeSet: '`src/beta.ts`, `tests/task-004.test.ts`',
      checkpoint: 'None',
    }),
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-005.md',
    makeTaskMd({
      id: 'TASK-005',
      title: 'Final Integration',
      status: 'BLOCKED',
      dependsOn: 'TASK-003, TASK-004',
      worktree: 'wt-d004',
      baseRevision,
      writeSet: '`src/integration.ts`, `tests/task-005.test.ts`',
      checkpoint: 'GATE-002',
    }),
    { expectedSlug: slug },
  )
  const bundleSha = computePlanBundleSha256(repoDir, slug, { expectedSlug: slug })
  return { intent, spec, plan, bundleSha }
}

/**
 * Writes a controllable WS Codex App Server binary supporting concurrent Design + Evaluator threads.
 */
function writeControlledCodexServer(dir: string, scriptBody: string): string {
  const file = join(dir, 'mvp1-codex-server.mjs')
  writeFileSync(
    file,
    `#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

function argument(name) {
  const i = process.argv.indexOf(name)
  return i < 0 ? undefined : process.argv[i + 1]
}

${scriptBody}

const address = argument('--listen')
if (address !== 'ws://127.0.0.1:0' || argument('--ws-auth') !== 'capability-token') {
  throw Error('Expected protected local transport')
}
const auth = 'Bearer ' + readFileSync(argument('--ws-token-file'), 'utf8').trim()
const server = createServer()

function websocket(socket, initial) {
  let pending = Buffer.alloc(0)
  function send(value) {
    const body = Buffer.from(JSON.stringify(value))
    const header = Buffer.alloc(body.length < 126 ? 2 : 4)
    header[0] = 0x81
    if (header.length === 2) header[1] = body.length
    else {
      header[1] = 126
      header.writeUInt16BE(body.length, 2)
    }
    socket.write(Buffer.concat([header, body]))
  }
  function consume(data) {
    pending = Buffer.concat([pending, data])
    while (pending.length >= 2) {
      const type = pending[0]
      if (type === 0x88) {
        socket.end(Buffer.from([0x88, 0]))
        return
      }
      if (type !== 0x81 || !(pending[1] & 0x80)) return socket.destroy()
      let size = pending[1] & 0x7f
      let prefix = 2
      if (size === 127) return socket.destroy()
      if (size === 126) {
        if (pending.length < 4) return
        size = pending.readUInt16BE(2)
        prefix = 4
      }
      if (pending.length < prefix + 4 + size) return
      const mask = pending.subarray(prefix, prefix + 4)
      const body = Buffer.from(pending.subarray(prefix + 4, prefix + 4 + size))
      pending = pending.subarray(prefix + 4 + size)
      for (let i = 0; i < size; i++) body[i] ^= mask[i % 4]
      try {
        handleMessage(JSON.parse(body.toString('utf8')), send)
      } catch {
        return socket.destroy()
      }
    }
  }
  socket.on('data', consume)
  socket.on('error', () => socket.destroy())
  consume(initial)
}

server.on('upgrade', (request, socket, head) => {
  const key = request.headers['sec-websocket-key']
  if (request.headers.authorization !== auth || typeof key !== 'string') {
    socket.end('HTTP/1.1 401 Unauthorized\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n')
    return
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n')
  websocket(socket, head)
})
server.listen(0, '127.0.0.1', () => {
  process.stderr.write('listening on: ws://127.0.0.1:' + server.address().port + '\\n')
})
`,
    'utf8',
  )
  chmodSync(file, 0o755)
  return file
}

function closeTicketPr(host: Host, ticketId: string, prNumber: number, outcome: 'merged' | 'closed') {
  const ref = { source: 'github' as const, id: `${host.config.repository}/pull/${prNumber}` }
  const ticket = host.domain.store.tickets.get(ticketId)
  if (ticket && !ticket.follows?.some((f) => f.thread === `github:${ref.id}` && f.own)) {
    host.domain.engine.bindThread(ticketId, ref, true)
  }
  host.domain.engine.threadClosed(ref, outcome, new Date().toISOString())
}

async function approveFullChainWithEvalWaivers(
  host: Host,
  initId: string,
  docs: { intent: { sha256: string }; spec: { sha256: string }; bundleSha: string },
  prefix: string,
) {
  await host.command('initiative-waive', {
    id: `${prefix}-we-intent`,
    initiative: initId,
    kind: 'eval',
    target: 'intent.md',
    targetSha256: docs.intent.sha256,
    reason: 'fixture eval waiver for intent',
  })
  await host.command('initiative-approve', {
    initiative: initId,
    docPath: 'intent.md',
    sha256: docs.intent.sha256,
  })
  await host.command('initiative-waive', {
    id: `${prefix}-we-spec`,
    initiative: initId,
    kind: 'eval',
    target: 'spec.md',
    targetSha256: docs.spec.sha256,
    reason: 'fixture eval waiver for spec',
  })
  await host.command('initiative-approve', {
    initiative: initId,
    docPath: 'spec.md',
    sha256: docs.spec.sha256,
  })
  await host.command('initiative-waive', {
    id: `${prefix}-we-plan`,
    initiative: initId,
    kind: 'eval',
    target: PLAN_BUNDLE_DOC_PATH,
    targetSha256: docs.bundleSha,
    reason: 'fixture eval waiver for plan',
  })
  return (await host.command('initiative-approve', {
    initiative: initId,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: docs.bundleSha,
  })) as any
}

// ---------------------------------------------------------------------------
// 1. Cold-context evaluator: 0% author history leakage, concurrency <= 2 &
//    Design non-interference, bounded 2-round revision, needsHumanDecision stop,
//    max-1 format repair retry, timeout -> infra_error (zero rework budget loss)
// ---------------------------------------------------------------------------

test(
  'AC-004 / AI-002: cold-context evaluator enforces zero author-history leakage, max-2 concurrency, bounded auto-revision, format repair, and timeout infra_error',
  { timeout: 60_000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-eval-')))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir } = setupRepoWithOrigin(root)

    const prevKey = process.env.MVP1_EVAL_KEY
    process.env.MVP1_EVAL_KEY = 'sk-mvp1-eval-secret-999'
    t.after(() => {
      if (prevKey === undefined) delete process.env.MVP1_EVAL_KEY
      else process.env.MVP1_EVAL_KEY = prevKey
    })

    const scenarioFile = join(root, 'eval-scenario.json')
    const telemetryFile = join(root, 'eval-telemetry.jsonl')
    let scenarioSeq = 0
    const writeScenario = (data: Record<string, unknown>) =>
      writeFileSync(scenarioFile, JSON.stringify({ scenarioId: ++scenarioSeq, ...data }), 'utf8')

    const codexBin = writeControlledCodexServer(
      root,
      `
      const scenarioPath = ${JSON.stringify(scenarioFile)}
      const telemetryPath = ${JSON.stringify(telemetryFile)}
      let seq = 0
      let callSeq = 0
      let lastScenarioId = 0
      let evalTurnIndex = 0
      let activeEvalTurns = 0
      let maxActiveEvalTurns = 0
      const threads = new Map()
      const pendingCalls = new Map()
      const activeTimers = new Map()

      function loadScenario() {
        try {
          const parsed = JSON.parse(readFileSync(scenarioPath, 'utf8'))
          if (parsed.scenarioId && parsed.scenarioId !== lastScenarioId) {
            lastScenarioId = parsed.scenarioId
            evalTurnIndex = 0
            activeEvalTurns = 0
            maxActiveEvalTurns = 0
          }
          return parsed
        } catch {
          return { evalSteps: [], designDelayMs: 0 }
        }
      }
      function logEvent(ev) {
        appendFileSync(telemetryPath, JSON.stringify(ev) + '\\n')
      }

      function handleMessage(msg, send) {
        const { id, method, params, result } = msg
        if (method === 'initialize') {
          send({ id, result: { userAgent: 'codex-orchestration/0.179.0 (mvp1-eval)' } })
          return
        }
        if (method === 'thread/start') {
          const tid = 'thr-' + (++seq)
          const tools = Array.isArray(params.dynamicTools) ? params.dynamicTools.map((x) => x.name) : []
          const role = tools.includes('initiative_submit_eval')
            ? 'evaluator'
            : tools.includes('initiative_reply')
              ? 'design'
              : 'main'
          threads.set(tid, { role, turns: [], tools, developerInstructions: params.developerInstructions || '' })
          logEvent({ event: 'thread/start', threadId: tid, role, tools, model: params.model || null })
          send({ id, result: { thread: { id: tid, status: { type: 'idle' } }, model: params.model || role + '-model' } })
          return
        }
        if (method === 'thread/resume') {
          const info = threads.get(params.threadId)
          send({ id, result: { thread: { id: params.threadId, status: { type: 'idle' }, turns: info ? info.turns : [] }, model: 'resumed-model' } })
          return
        }
        if (method === 'thread/read') {
          const info = threads.get(params.threadId)
          send({ id, result: { thread: { id: params.threadId, turns: info ? info.turns : [] } } })
          return
        }
        if (method === 'turn/interrupt') {
          const timer = activeTimers.get(params.turnId)
          if (timer) { clearTimeout(timer); activeTimers.delete(params.turnId) }
          const info = threads.get(params.threadId)
          if (info?.role === 'evaluator' && activeEvalTurns > 0) activeEvalTurns--
          send({ id, result: {} })
          send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } } })
          return
        }
        if (method === 'turn/start') {
          const info = threads.get(params.threadId)
          const turnId = 'turn-' + (++seq)
          const text = params.input?.[0]?.text || ''
          info?.turns.push({ id: turnId, status: 'completed', itemsView: 'full', items: [{ type: 'userMessage', clientId: params.clientUserMessageId }] })
          send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })

          if (info?.role === 'design') {
            const scen = loadScenario()
            logEvent({ event: 'design/turn', threadId: params.threadId, turnId, text })
            const finishDesign = () => {
              let parsed = null
              try { parsed = JSON.parse(text) } catch {}
              const isRevision = typeof parsed?.message === 'string' && parsed.message.includes('Independent cold readiness-eval')
              if (isRevision) {
                const cid = 50000 + seq
                pendingCalls.set(cid, { role: 'design', step: 'reply', threadId: params.threadId, turnId })
                send({
                  id: cid,
                  method: 'item/tool/call',
                  params: {
                    threadId: params.threadId,
                    turnId,
                    callId: 'rev-write-' + seq,
                    namespace: null,
                    tool: 'initiative_write_doc',
                    arguments: {
                      filename: 'intent.md',
                      content: ${JSON.stringify(validIntentMd())} + '\\n<!-- auto-revised seq=' + seq + ' -->\\n',
                      stage: 'intent',
                    },
                  },
                })
              } else {
                const cid = 51000 + seq
                pendingCalls.set(cid, { role: 'design', step: 'done', threadId: params.threadId, turnId })
                send({
                  id: cid,
                  method: 'item/tool/call',
                  params: {
                    threadId: params.threadId,
                    turnId,
                    callId: 'd-reply-' + seq,
                    namespace: null,
                    tool: 'initiative_reply',
                    arguments: { text: 'Design turn completed cleanly.' },
                  },
                })
              }
            }
            if (scen.designDelayMs > 0) {
              const t = setTimeout(finishDesign, scen.designDelayMs)
              activeTimers.set(turnId, t)
            } else {
              finishDesign()
            }
            return
          }

          if (info?.role === 'evaluator') {
            const scen = loadScenario()
            const step = scen.evalSteps[evalTurnIndex++] || { kind: 'submit', verdict: 'READY', score: 92, needsHumanDecision: false, blockerClass: 'none', findings: [] }
            activeEvalTurns++
            if (activeEvalTurns > maxActiveEvalTurns) maxActiveEvalTurns = activeEvalTurns
            logEvent({
              event: 'evaluator/turn',
              threadId: params.threadId,
              turnId,
              text,
              activeEvalTurns,
              maxActiveEvalTurns,
              stepKind: step.kind,
            })

            if (step.kind === 'hang') {
              // Hang until host interrupts on timeout
              const t = setTimeout(() => {}, 60000)
              activeTimers.set(turnId, t)
              return
            }

            const execStep = () => {
              if (step.kind === 'no_submit') {
                activeEvalTurns--
                send({ method: 'thread/tokenUsage/updated', params: { threadId: params.threadId, turnId, tokenUsage: { total: { totalTokens: 35 } } } })
                send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: turnId, status: 'completed' } } })
                return
              }
              const cid = 60000 + (++callSeq)
              pendingCalls.set(cid, { role: 'evaluator', threadId: params.threadId, turnId })
              send({
                id: cid,
                method: 'item/tool/call',
                params: {
                  threadId: params.threadId,
                  turnId,
                  callId: 'eval-submit-' + seq,
                  namespace: null,
                  tool: 'initiative_submit_eval',
                  arguments: {
                    verdict: step.verdict,
                    score: step.score,
                    dimensionScores: { clarity: step.score, completeness: step.score },
                    findings: step.findings || [],
                    needsHumanDecision: Boolean(step.needsHumanDecision),
                    blockerClass: step.blockerClass || 'none',
                    whatWasNotChecked: 'Runtime deployment latency was not benchmarked.',
                    reportMarkdown: '# Cold Eval Report\\nVerdict: ' + step.verdict + '\\n',
                  },
                },
              })
            }

            if (step.delayMs > 0) {
              const t = setTimeout(execStep, step.delayMs)
              activeTimers.set(turnId, t)
            } else {
              execStep()
            }
            return
          }

          send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: turnId, status: 'completed' } } })
          return
        }

        if (!method && pendingCalls.has(id)) {
          const ctx = pendingCalls.get(id)
          pendingCalls.delete(id)
          if (ctx.role === 'design' && ctx.step === 'reply') {
            const nextId = id + 1
            pendingCalls.set(nextId, { role: 'design', step: 'done', threadId: ctx.threadId, turnId: ctx.turnId })
            send({
              id: nextId,
              method: 'item/tool/call',
              params: {
                threadId: ctx.threadId,
                turnId: ctx.turnId,
                callId: 'rev-reply-' + nextId,
                namespace: null,
                tool: 'initiative_reply',
                arguments: { text: 'Revised intent.md to address cold eval findings.' },
              },
            })
            return
          }
          if (ctx.role === 'evaluator' && activeEvalTurns > 0) activeEvalTurns--
          send({
            method: 'thread/tokenUsage/updated',
            params: {
              threadId: ctx.threadId,
              turnId: ctx.turnId,
              tokenUsage: { total: { totalTokens: ctx.role === 'evaluator' ? 80 : 60 } },
            },
          })
          send({ method: 'turn/completed', params: { threadId: ctx.threadId, turn: { id: ctx.turnId, status: 'completed' } } })
        }
      }
      `,
    )

    const host = new Host(
      {
        actor: 'me',
        repository: 'org/mvp1-eval',
        repoDir,
        provider: 'openai',
        codex: codexBin,
        modelKeyEnv: 'MVP1_EVAL_KEY',
        image: 'unused:fixture',
      },
      stateDir,
      { evaluatorTimeoutMs: 1500, vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())
    await host.initialize()

    const store = new InitiativeStore(host.domain.db)
    const initA = store.create({ title: 'Eval Target A', slug: 'eval-a', stage: 'intent' })
    const initB = store.create({ title: 'Eval Target B', slug: 'eval-b', stage: 'intent' })
    const initC = store.create({ title: 'Eval Target C', slug: 'eval-c', stage: 'intent' })

    // Seed unique author chat canary strings in host_messages and host_initiative_turns!
    const CANARY_CHAT = 'AUTHOR_CHAT_CANARY_MUST_NEVER_LEAK_778899'
    const CANARY_DESIGN = 'DESIGN_TURN_HISTORY_CANARY_MUST_NEVER_LEAK_556677'
    host.domain.db
      .prepare("INSERT INTO host_messages(id, text, ticket, kind) VALUES(?, ?, NULL, 'user')")
      .run('canary-msg-1', `Private discussion: ${CANARY_CHAT}`)
    host.domain.db
      .prepare('INSERT INTO host_message_initiatives(messageId, initiativeId) VALUES(?, ?)')
      .run('canary-msg-1', initA.id)
    store.enqueueTurn({ initiativeId: initA.id, text: `Previous design prompt: ${CANARY_DESIGN}` })
    const histTurns = store.listTurns(initA.id)
    store.updateTurn(histTurns[0].id, { state: 'completed' })

    const intentA = writeDoc(repoDir, 'eval-a', 'intent.md', validIntentMd(), { expectedSlug: 'eval-a' })
    writeDoc(repoDir, 'eval-b', 'intent.md', validIntentMd(), { expectedSlug: 'eval-b' })
    writeDoc(repoDir, 'eval-c', 'intent.md', validIntentMd(), { expectedSlug: 'eval-c' })

    // Case 1: Bounded auto-revision (Round 1 NOT READY doc_omission -> Design revises -> Fresh Round 2 READY)
    writeScenario({
      evalSteps: [
        {
          kind: 'submit',
          verdict: 'NOT READY',
          score: 68,
          needsHumanDecision: false,
          blockerClass: 'doc_omission',
          findings: [{ severity: 'BLOCKER', dimension: 'Scope', summary: 'Add explicit boundary detail' }],
        },
        {
          kind: 'submit',
          verdict: 'READY',
          score: 94,
          needsHumanDecision: false,
          blockerClass: 'none',
          findings: [],
        },
      ],
      designDelayMs: 0,
    })

    const autoRevRes: any = await host.command('initiative-eval', {
      id: 'eval-auto-rev-1',
      initiative: initA.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(autoRevRes.ok, true)
    assert.equal(autoRevRes.status, 'ready')
    assert.equal(autoRevRes.eval.verdict, 'READY')
    assert.equal(autoRevRes.rounds.length, 2)
    assert.equal(autoRevRes.rounds[0].round, 1)
    assert.equal(autoRevRes.rounds[0].verdict, 'NOT READY')
    assert.equal(autoRevRes.rounds[1].round, 2)
    assert.equal(autoRevRes.rounds[1].verdict, 'READY')
    assert.equal(autoRevRes.autoRevised, true)
    assert.notEqual(autoRevRes.rounds[1].targetSha256, intentA.sha256)

    // Verify full review report persisted to {stateDir}/reviews/*.md with 0600 permissions AND in SQLite!
    assert.ok(autoRevRes.rounds[1].reportPath)
    assert.equal(existsSync(autoRevRes.rounds[1].reportPath), true)
    assert.equal(statSync(autoRevRes.rounds[1].reportPath).mode & 0o777, 0o600)
    assert.ok(readFileSync(autoRevRes.rounds[1].reportPath, 'utf8').includes('READY'))

    // Idempotent replay of initiative-eval returns exact original receipt with zero extra turns
    const replayAutoRev: any = await host.command('initiative-eval', {
      id: 'eval-auto-rev-1',
      initiative: initA.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.deepEqual(replayAutoRev, autoRevRes)
    await assert.rejects(
      host.command('initiative-eval', {
        id: 'eval-auto-rev-1',
        initiative: initA.id,
        docPath: 'intent.md',
        autoRevise: false,
        mode: 'run',
      }),
      /IDEMPOTENCY_CONFLICT/,
    )

    // Verify 0% author chat/design history leakage, fresh threadId per round, AND Design thin-adapter injection!
    const telemetry1 = readFileSync(telemetryFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    const evalTurns1 = telemetry1.filter((e) => e.event === 'evaluator/turn')
    assert.equal(evalTurns1.length, 2)
    assert.notEqual(evalTurns1[0].threadId, evalTurns1[1].threadId, 'each eval round MUST open a fresh cold thread')
    for (const ev of evalTurns1) {
      assert.equal(ev.text.includes(CANARY_CHAT), false, 'evaluator prompt leaked host_messages author chat!')
      assert.equal(ev.text.includes(CANARY_DESIGN), false, 'evaluator prompt leaked design turn history!')
    }
    const evalThreadStarts = telemetry1.filter((e) => e.event === 'thread/start' && e.role === 'evaluator')
    assert.equal(evalThreadStarts.length, 2)
    assert.equal(evalThreadStarts[0].tools.includes('initiative_write_doc'), false, 'evaluator must have ZERO write tools')
    assert.equal(evalThreadStarts[0].tools.includes('initiative_submit_eval'), true)

    // Verify launchDesignTurn injected DESIGN_ADAPTER_MAPPING + sdlcSource into Design turn prompt!
    const designTurn1 = telemetry1.find((e) => e.event === 'design/turn')
    assert.ok(designTurn1)
    const parsedDesignPrompt = JSON.parse(designTurn1.text)
    assert.match(parsedDesignPrompt.adapterMapping, /Status: READY FOR AGENT/)
    assert.match(parsedDesignPrompt.adapterMapping, /Status: BLOCKED/)
    assert.equal(parsedDesignPrompt.sdlcSource.available, true)

    // Evaluator token usage is tracked under usageByRole.evaluator
    const wbAfterEval: any = await host.command('workbench-view', {})
    assert.ok(wbAfterEval.usageByRole.evaluator > 0)
    assert.equal(wbAfterEval.tokens.evaluator, wbAfterEval.usageByRole.evaluator)

    // Case 2: needsHumanDecision === true stops immediately after Round 1 (ZERO auto-revision, ZERO Round 2)
    writeFileSync(telemetryFile, '', 'utf8')
    const intentB = writeDoc(repoDir, 'eval-b', 'intent.md', validIntentMd('\n<!-- case2 -->'), {
      expectedSlug: 'eval-b',
    })
    writeScenario({
      evalSteps: [
        {
          kind: 'submit',
          verdict: 'NOT READY',
          score: 55,
          needsHumanDecision: true,
          blockerClass: 'human_decision',
          findings: [{ severity: 'BLOCKER', dimension: 'Security', summary: 'Human must decide retention window' }],
        },
      ],
      designDelayMs: 0,
    })
    const humanStopRes: any = await host.command('initiative-eval', {
      id: 'eval-human-stop',
      initiative: initB.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(humanStopRes.status, 'needs_human_decision')
    assert.equal(humanStopRes.eval.verdict, 'NOT READY')
    assert.equal(humanStopRes.rounds.length, 1)
    assert.equal(humanStopRes.autoRevised, false)
    assert.equal(humanStopRes.eval.targetSha256, intentB.sha256)
    const tel2 = readFileSync(telemetryFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    assert.equal(tel2.filter((e) => e.event === 'design/turn').length, 0)

    // Case 3: Format repair retry — (a) Attempt 1 omits submit_eval, Attempt 2 repairs and succeeds;
    // (b) Both attempts fail -> infra_error (round=0, score=null), does NOT consume rework budget!
    writeDoc(repoDir, 'eval-c', 'intent.md', validIntentMd('\n<!-- case3a -->'), { expectedSlug: 'eval-c' })
    writeScenario({
      evalSteps: [
        { kind: 'no_submit' },
        { kind: 'submit', verdict: 'READY', score: 88, needsHumanDecision: false, blockerClass: 'none', findings: [] },
      ],
      designDelayMs: 0,
    })
    const repairOkRes: any = await host.command('initiative-eval', {
      id: 'eval-repair-ok',
      initiative: initC.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(repairOkRes.status, 'ready')
    assert.equal(repairOkRes.eval.verdict, 'READY')
    assert.equal(repairOkRes.eval.round, 1)
    assert.equal(repairOkRes.eval.score, 88)

    // Use fresh initiative D to cleanly test (b) repair-fail + timeout infra_error -> full 2-round budget preserved!
    const initD = store.create({ title: 'Eval Target D', slug: 'eval-d', stage: 'intent' })
    writeDoc(repoDir, 'eval-d', 'intent.md', validIntentMd('\n<!-- case3b -->'), { expectedSlug: 'eval-d' })
    writeScenario({
      evalSteps: [{ kind: 'no_submit' }, { kind: 'no_submit' }],
      designDelayMs: 0,
    })
    const repairFailRes: any = await host.command('initiative-eval', {
      id: 'eval-repair-fail',
      initiative: initD.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(repairFailRes.ok, false)
    assert.equal(repairFailRes.status, 'infra_error')
    assert.equal(repairFailRes.eval.verdict, 'infra_error')
    assert.equal(repairFailRes.eval.round, 0)
    assert.equal(repairFailRes.eval.score, null)
    assert.equal(repairFailRes.roundsUsed, 0)
    assert.equal(repairFailRes.autoRevised, false)

    // Case 4: Timeout -> infra_error (round=0, score=null) AND verify rework budget is NOT consumed!
    writeScenario({
      evalSteps: [{ kind: 'hang' }],
      designDelayMs: 0,
    })
    const timeoutRes: any = await host.command('initiative-eval', {
      id: 'eval-timeout-1',
      initiative: initD.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(timeoutRes.ok, false)
    assert.equal(timeoutRes.status, 'infra_error')
    assert.equal(timeoutRes.eval.round, 0)
    assert.equal(timeoutRes.eval.score, null)
    assert.equal(timeoutRes.roundsUsed, 0)
    assert.match(timeoutRes.eval.reportPath ? readFileSync(timeoutRes.eval.reportPath, 'utf8') : '', /timed out/i)

    // Full 2-round budget still available after infra_error (stops at Round 2 without Round 3)
    writeScenario({
      evalSteps: [
        { kind: 'submit', verdict: 'NOT READY', score: 60, needsHumanDecision: false, blockerClass: 'doc_omission', findings: [{ severity: 'BLOCKER', summary: 'Fix 1' }] },
        { kind: 'submit', verdict: 'NOT READY', score: 70, needsHumanDecision: false, blockerClass: 'doc_omission', findings: [{ severity: 'BLOCKER', summary: 'Fix 2 still open' }] },
      ],
      designDelayMs: 0,
    })
    const afterInfraRes: any = await host.command('initiative-eval', {
      id: 'eval-after-infra-budget',
      initiative: initD.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(afterInfraRes.status, 'max_rounds_reached')
    assert.equal(afterInfraRes.eval.verdict, 'NOT READY')
    assert.equal(afterInfraRes.rounds.length, 2)
    assert.equal(afterInfraRes.rounds[0].round, 1)
    assert.equal(afterInfraRes.rounds[1].round, 2)
    assert.equal(afterInfraRes.autoRevised, true)
    assert.equal(afterInfraRes.roundsUsed, 2)

    // Case 5: Max-2 concurrency semaphore + concurrent Design session non-interference
    writeFileSync(telemetryFile, '', 'utf8')
    writeScenario({
      evalSteps: [
        { kind: 'submit', verdict: 'READY', score: 91, needsHumanDecision: false, blockerClass: 'none', delayMs: 120 },
        { kind: 'submit', verdict: 'READY', score: 92, needsHumanDecision: false, blockerClass: 'none', delayMs: 120 },
        { kind: 'submit', verdict: 'READY', score: 93, needsHumanDecision: false, blockerClass: 'none', delayMs: 120 },
      ],
      designDelayMs: 100,
    })

    // Enqueue a Design message on initA while firing 3 simultaneous cold evaluator runs on A, B, C!
    await host.command('initiative-message', {
      id: 'conc-design-msg',
      initiative: initA.id,
      text: 'Run concurrently with evaluators',
    })
    const designTickPromise = host.tick()
    const [eA, eB, eC] = (await Promise.all([
      host.command('initiative-eval', { id: 'conc-eval-a', initiative: initA.id, docPath: 'intent.md', mode: 'run' }),
      host.command('initiative-eval', { id: 'conc-eval-b', initiative: initB.id, docPath: 'intent.md', mode: 'run' }),
      host.command('initiative-eval', { id: 'conc-eval-c', initiative: initC.id, docPath: 'intent.md', mode: 'run' }),
    ])) as any[]
    await designTickPromise
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      await host.tick()
      const evs = (await host.command('chat-events', { after: 0 })) as Array<{ text: string }>
      if (evs.some((e) => e.text.includes('Design turn completed cleanly'))) break
      await delay(30)
    }

    assert.equal(eA.eval.verdict, 'READY')
    assert.equal(eB.eval.verdict, 'READY')
    assert.equal(eC.eval.verdict, 'READY')
    const telConc = readFileSync(telemetryFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    const maxObserved = Math.max(
      0,
      ...telConc.filter((e) => e.event === 'evaluator/turn').map((e) => Number(e.maxActiveEvalTurns || 0)),
    )
    assert.ok(maxObserved <= 2, `evaluator concurrency exceeded cap of 2: observed ${maxObserved}`)
    assert.ok(telConc.some((e) => e.event === 'design/turn'), 'Design turn must run concurrently without cross-talk')

    // Read-only mode of initiative-eval creates zero turns
    const readRes: any = await host.command('initiative-eval', {
      initiative: initA.id,
      docPath: 'intent.md',
      mode: 'read',
    })
    assert.equal(readRes.ok, true)
    assert.equal(readRes.latest.verdict, 'READY')
    assert.ok(readRes.evals.length >= 2)
  },
)

// ---------------------------------------------------------------------------
// 2. Design thin adapter, initiative_read_skill, initiative_eval_structure,
//    PYTHON_UNAVAILABLE fail-closed, sequential stage gate & waiver anti-forgery
// ---------------------------------------------------------------------------

test(
  'FR-007 / FR-008 / BR-009 / AI-003: Design adapter injection, skill whitelist, structure check, PYTHON_UNAVAILABLE fail-closed, sequential gate, and waiver anti-forgery',
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-waiver-')))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir, baseCommit } = setupRepoWithOrigin(root)

    // Verify DESIGN_ADAPTER_MAPPING encodes AI-003 multi-TASK shared Worktree rule explicitly
    assert.match(DESIGN_ADAPTER_MAPPING, /Status: READY FOR AGENT/)
    assert.match(DESIGN_ADAPTER_MAPPING, /Status: BLOCKED/)
    assert.match(DESIGN_ADAPTER_MAPPING, /initiative_read_skill/)
    assert.match(DESIGN_ADAPTER_MAPPING, /initiative_eval_structure/)

    const host = new Host(
      {
        actor: 'me',
        repository: 'org/mvp1-waiver',
        repoDir,
        provider: 'openai',
        codex: '/unused',
        modelKeyEnv: 'PATH',
        image: 'unused:fixture',
      },
      stateDir,
      { vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Waiver & Gate Verification', slug: 'waiver-gate', stage: 'intent' })

    // Bind active Design thread & turn so Host.valid accepts controlled Design tool calls
    store.bindThread(init.id, { threadId: 'design-thr-1', model: 'design-fixture' })
    const designTurn = store.enqueueTurn({
      id: 'design-asg-1',
      initiativeId: init.id,
      text: 'Test design tools',
      state: 'active',
    })
    store.updateTurn(designTurn.id, { state: 'active', turn: 'design-turn-1' })

    // Test Design tools directly via Host's wired RoleHandlers
    const callDesignTool = (tool: string, args: Record<string, unknown>, callId: string) =>
      (host as any).tools.call(
        {
          role: 'design',
          initiativeId: init.id,
          threadId: 'design-thr-1',
          turnId: 'design-turn-1',
          assignmentId: 'design-asg-1',
          tool,
          callId,
        } satisfies ToolContext,
        args,
      ) as Promise<Record<string, any>>

    // initiative_read_skill reads whitelisted skill offline & blocks non-whitelisted/traversal paths
    const skillRead = await callDesignTool('initiative_read_skill', { skill: 'readiness-eval' }, 'sk-1')
    assert.equal(skillRead.ok, true)
    assert.equal(skillRead.skill, 'readiness-eval')
    assert.equal(skillRead.source, 'vendor')
    assert.ok(skillRead.content.length > 100)

    const skillBlocked = await callDesignTool(
      'initiative_read_skill',
      { skill: 'readiness-eval', path: '../../etc/passwd' },
      'sk-2',
    )
    assert.equal(skillBlocked.ok, false)
    assert.equal(skillBlocked.blocked, true)

    // initiative_write_doc returns structuralCheck automatically!
    const writeIntentRes = await callDesignTool(
      'initiative_write_doc',
      { filename: 'intent.md', content: validIntentMd(), stage: 'intent' },
      'wd-1',
    )
    assert.equal(writeIntentRes.ok, true)
    assert.ok(writeIntentRes.structuralCheck)
    if (HAS_PYTHON3) {
      assert.equal(writeIntentRes.structuralCheck.structurallyComplete, true)
      assert.equal(writeIntentRes.structuralCheck.errorCode, null)
    }

    // initiative_eval_structure runs real evaluate_intent.py
    const evalStructRes = await callDesignTool('initiative_eval_structure', { target: 'intent' }, 'es-1')
    assert.equal(evalStructRes.ok, true)
    if (HAS_PYTHON3) {
      assert.equal(evalStructRes.structurallyComplete, true)
    }

    // Approving intent.md WITHOUT fresh READY eval fails with EVAL_REQUIRED!
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: init.id,
        docPath: 'intent.md',
        sha256: writeIntentRes.sha256,
      }),
      /EVAL_REQUIRED/,
    )

    // Sequential gate: writing spec.md with a FORGED waiver header is 100% rejected!
    const fakeWaiverHeader = 'Intent: Waived by human (W-forged123456, sha256: deadbeef)'
    const forgedSpec = writeDoc(repoDir, init.slug, 'spec.md', validSpecMd(fakeWaiverHeader), {
      expectedSlug: init.slug,
    })
    await host.command('initiative-waive', {
      id: 'eval-waiver-spec-forged',
      initiative: init.id,
      kind: 'eval',
      target: 'spec.md',
      targetSha256: forgedSpec.sha256,
      reason: 'allow testing waiver anti-forgery',
    })
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: init.id,
        docPath: 'spec.md',
        sha256: forgedSpec.sha256,
      }),
      /WAIVER_FORGED_OR_UNKNOWN/,
    )

    // Approving spec.md without approved intent.md and without waiver fails with UPSTREAM_STAGE_REQUIRED!
    const unwaivedSpec = writeDoc(repoDir, init.slug, 'spec.md', validSpecMd('Intent: [Intent](intent.md)'), {
      expectedSlug: init.slug,
    })
    await host.command('initiative-waive', {
      id: 'eval-waiver-spec-unwaived',
      initiative: init.id,
      kind: 'eval',
      target: 'spec.md',
      targetSha256: unwaivedSpec.sha256,
      reason: 'allow testing sequential stage gate',
    })
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: init.id,
        docPath: 'spec.md',
        sha256: unwaivedSpec.sha256,
      }),
      /UPSTREAM_STAGE_REQUIRED/,
    )

    // Now create a REAL persisted human stage waiver for `intent` (verify idempotency + conflict!)
    const intentWaivePayload = {
      id: 'waive-intent-stage-1',
      initiative: init.id,
      kind: 'stage',
      target: 'intent',
      reason: 'Bugfix scope already agreed offline',
    }
    const waivedIntent: any = await host.command('initiative-waive', intentWaivePayload)
    assert.equal(waivedIntent.ok, true)
    assert.equal(waivedIntent.waiver.kind, 'stage')
    assert.equal(waivedIntent.waiver.target, 'intent')
    assert.ok(typeof waivedIntent.header === 'string' && waivedIntent.header.includes(waivedIntent.waiver.id))

    // Idempotent replay & conflict check
    assert.deepEqual(await host.command('initiative-waive', intentWaivePayload), waivedIntent)
    await assert.rejects(
      host.command('initiative-waive', { ...intentWaivePayload, reason: 'mutated reason' }),
      /IDEMPOTENCY_CONFLICT/,
    )

    // Tampering hash8 in the canonical header fails with WAIVER_HASH_MISMATCH!
    const badHashHeader = (waivedIntent.header as string).replace(/sha256:\s*[0-9a-f]{8}/i, 'sha256: 00000000')
    const badHashSpec = writeDoc(repoDir, init.slug, 'spec.md', validSpecMd(badHashHeader), {
      expectedSlug: init.slug,
    })
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: init.id,
        docPath: 'spec.md',
        sha256: badHashSpec.sha256,
      }),
      /WAIVER_HASH_MISMATCH/,
    )

    // Malformed waiver header fails with WAIVER_HEADER_MALFORMED!
    const malformedSpec = writeDoc(repoDir, init.slug, 'spec.md', validSpecMd('Intent: Waived by somebody without ID'), {
      expectedSlug: init.slug,
    })
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: init.id,
        docPath: 'spec.md',
        sha256: malformedSpec.sha256,
      }),
      /WAIVER_HEADER_MALFORMED/,
    )

    // Stage-swapped waiver (using `intent` waiver ID inside `plan.md` Specification header) fails with WAIVER_FORGED_OR_UNKNOWN!
    const swappedHash8 = computeWaiverHash8({
      id: waivedIntent.waiver.id,
      initiativeId: init.id,
      stage: 'intent',
      actor: waivedIntent.waiver.waivedBy,
      reason: waivedIntent.waiver.reason,
      sha256: waivedIntent.waiver.waiverHash,
    })
    const swappedPlanHeaders = `Specification: Waived by human (${waivedIntent.waiver.id})\nSpecification version: waived-${swappedHash8}`
    const swappedDocs = writeFourDeliverableDocs(repoDir, init.slug, baseCommit, {
      skipIntent: true,
      skipSpec: true,
      specHeaders: swappedPlanHeaders,
    })
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: init.id,
        docPath: PLAN_BUNDLE_DOC_PATH,
        sha256: swappedDocs.bundleSha,
      }),
      /WAIVER_FORGED_OR_UNKNOWN/,
    )

    // Valid persisted intent waiver + canonical header in spec.md PASSES real evaluate_spec.py & approves cleanly!
    rmSync(join(repoDir, 'docs', 'initiatives', init.slug, 'intent.md'))
    const validWaivedSpec = writeDoc(repoDir, init.slug, 'spec.md', validSpecMd(waivedIntent.header), {
      expectedSlug: init.slug,
    })
    await host.command('initiative-waive', {
      id: 'eval-waiver-spec-valid',
      initiative: init.id,
      kind: 'eval',
      target: 'spec.md',
      targetSha256: validWaivedSpec.sha256,
      reason: 'eval waived after human review',
    })
    const approvedSpec: any = await host.command('initiative-approve', {
      initiative: init.id,
      docPath: 'spec.md',
      sha256: validWaivedSpec.sha256,
    })
    assert.equal(approvedSpec.ok, true)
    assert.equal(approvedSpec.approval.docPath, 'spec.md')

    // PYTHON_UNAVAILABLE fail-closed test (injected bad pythonPath) + human structure waiver recovery
    const noPyStateDir = join(root, 'state-nopy')
    mkdirSync(noPyStateDir, { recursive: true, mode: 0o700 })
    const noPyHost = new Host(
      {
        actor: 'me',
        repository: 'org/mvp1-nopy',
        repoDir,
        provider: 'openai',
        codex: '/unused',
        modelKeyEnv: 'PATH',
        image: 'unused:fixture',
      },
      noPyStateDir,
      { pythonPath: '/nonexistent/python3-missing', vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => noPyHost.close())
    const noPyStore = new InitiativeStore(noPyHost.domain.db)
    const noPyInit = noPyStore.create({ title: 'No Python', slug: 'no-py', stage: 'intent' })
    const noPyIntent = writeDoc(repoDir, 'no-py', 'intent.md', validIntentMd(), { expectedSlug: 'no-py' })
    await noPyHost.command('initiative-waive', {
      id: 'nopy-we-1',
      initiative: noPyInit.id,
      kind: 'eval',
      target: 'intent.md',
      targetSha256: noPyIntent.sha256,
      reason: 'waive eval to test PYTHON_UNAVAILABLE',
    })
    await assert.rejects(
      noPyHost.command('initiative-approve', {
        initiative: noPyInit.id,
        docPath: 'intent.md',
        sha256: noPyIntent.sha256,
      }),
      /PYTHON_UNAVAILABLE/,
    )
    // Recording explicit human structure waiver unblocks approval!
    await noPyHost.command('initiative-waive', {
      id: 'nopy-ws-1',
      initiative: noPyInit.id,
      kind: 'structure',
      target: 'intent.md',
      targetSha256: noPyIntent.sha256,
      reason: 'python3 unavailable in isolated env; manually verified structure',
    })
    const noPyApproved: any = await noPyHost.command('initiative-approve', {
      initiative: noPyInit.id,
      docPath: 'intent.md',
      sha256: noPyIntent.sha256,
    })
    assert.equal(noPyApproved.ok, true)
  },
)

// ---------------------------------------------------------------------------
// 3. 4-Deliverable + 2-GATE E2E Orchestration, upstream reports, behindBase,
//    upstream failure recovery (retry_upstream + waive_dependency), auto-complete
// ---------------------------------------------------------------------------

test(
  'FR-010 / BR-003 / DR-001 / AC-006: 4-Deliverable + 2-GATE progression, upstream reports, behindBase, failure recovery (retry & waive), and auto-completed',
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-dag-')))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir, baseCommit } = setupRepoWithOrigin(root)

    const host = new Host(
      {
        actor: 'me',
        repository: 'org/mvp1-dag',
        repoDir,
        provider: 'openai',
        codex: '/unused',
        modelKeyEnv: 'PATH',
        image: 'unused:fixture',
      },
      stateDir,
      { vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Four Deliverable DAG', slug: 'dag-four', stage: 'plan' })
    const docs = writeFourDeliverableDocs(repoDir, init.slug, baseCommit)
    const planAppr = await approveFullChainWithEvalWaivers(
      host,
      init.id,
      { intent: docs.intent!, spec: docs.spec!, bundleSha: docs.bundleSha },
      'dag',
    )

    // Plan preview confirms 4 deliverables, 2 gates, Wave 1 = [D-001], clean worktree, no_drift
    const preview: any = await host.command('initiative-plan-preview', { initiative: init.id })
    assert.equal(preview.ok, true)
    assert.deepEqual(preview.wave1DeliverableIds, ['D-001'])
    assert.equal(preview.graph.deliverables.length, 4)
    assert.equal(preview.graph.gates.length, 2)
    assert.equal(preview.preflight.worktree.clean, true)
    assert.equal(preview.preflight.baseDriftByDeliverable['D-001'].state, 'no_drift')

    // Spawn Wave 1: ONLY D-001 is spawned; D-002/D-003/D-004 queued in waiting_dependency
    const spawned: any = await host.command('initiative-spawn', {
      id: 'dag-spawn-1',
      initiative: init.id,
      approvalId: planAppr.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
        { deliverableId: 'D-003', selected: true },
        { deliverableId: 'D-004', selected: true },
      ],
    })
    assert.equal(spawned.ok, true)
    assert.equal(spawned.stage, 'executing')
    assert.equal(spawned.handoffRevision, 'rev-1')
    assert.equal(spawned.tickets.length, 1)
    assert.equal(spawned.tickets[0].deliverableId, 'D-001')

    const d1TicketId = spawned.tickets[0].ticketId
    const byId = (list: any[]) => Object.fromEntries(list.map((d) => [d.deliverableId, d]))
    let delMap = byId(spawned.deliverables)
    assert.equal(delMap['D-001'].status, 'spawned')
    assert.equal(delMap['D-002'].status, 'waiting_dependency')
    assert.equal(delMap['D-003'].status, 'waiting_dependency')
    assert.equal(delMap['D-004'].status, 'waiting_dependency')

    // Verify full DR-001 manifest for D-001
    const d1Handoff = resolveHandoffDir(stateDir, ticketHandoffRef(host.domain.store.triggers.get(spawned.tickets[0].triggerId)!.meta)!)
    const d1Manifest = readHandoffManifest(d1Handoff)
    assert.equal(d1Manifest.deliverableId, 'D-001')
    assert.deepEqual(d1Manifest.deliverableTasks, ['TASK-001', 'TASK-002'])
    assert.deepEqual(d1Manifest.expectedWriteSet, ['src/schema.ts', 'tests/task-001.test.ts', 'src/parser.ts', 'tests/task-002.test.ts'])
    assert.deepEqual(d1Manifest.protectedFiles, ['src/protected.ts'])
    assert.ok(d1Manifest.allowedTestPaths.includes('tests/task-001.test.ts'))
    assert.ok(d1Manifest.verifyCommands.some((c) => c.includes('task-001.test.ts')))
    assert.equal(d1Manifest.waivers.length, 3)

    // Helper to register an active worker session/turn so Host.valid authorizes orchestrator_execution_report
    const submitWorkerReport = async (
      ticketId: string,
      tag: string,
      payload: { summary: string; filesChanged: string[]; testsRun: string[]; followups?: string[] },
    ) => {
      const asg = host.domain.store.tickets.get(ticketId)!.assignments.at(-1)!.id
      if (host.domain.store.tickets.get(ticketId)!.assignments.at(-1)!.state === 'pending') {
        host.domain.engine.assignmentStarted(ticketId, asg)
      }
      const threadId = `w-thr-${tag}`
      const turnId = `w-turn-${tag}`
      host.domain.db
        .prepare("INSERT OR REPLACE INTO host_sessions(owner, thread, model, source) VALUES(?, ?, 'worker-m', 'runtime')")
        .run(ticketId, threadId)
      host.domain.db
        .prepare(
          "INSERT OR REPLACE INTO host_turns(id, owner, assignment, ids, text, turn, state, thread) VALUES(?, ?, ?, '[]', 'work', ?, 'active', ?)",
        )
        .run(`turn-row-${tag}`, ticketId, asg, turnId, threadId)
      return (await (host as any).tools.call(
        {
          role: 'worker',
          ticketId,
          threadId,
          turnId,
          assignmentId: asg,
          tool: 'orchestrator_execution_report',
          callId: `exec-rep-${tag}`,
        } satisfies ToolContext,
        payload,
      )) as any
    }

    // D-001 Worker submits orchestrator_execution_report + reports `ready` -> MUST NOT unlock D-002/D-003!
    const reportRes = await submitWorkerReport(d1TicketId, 'd1', {
      summary: 'Implemented schema and parser cleanly.',
      filesChanged: ['src/schema.ts', 'src/parser.ts'],
      testsRun: ['node --test tests/task-001.test.ts (pass)', 'node --test tests/task-002.test.ts (pass)'],
      followups: ['Wave 2 can import parseGraph from src/parser.ts'],
    })
    assert.equal(reportRes.ok, true)
    assert.equal(reportRes.deliverableId, 'D-001')

    host.domain.engine.bindThread(d1TicketId, { source: 'github', id: 'org/mvp1-dag/pull/101' }, true)
    host.domain.engine.report(d1TicketId, { state: 'ready', summary: 'PR #101 ready for review', pr: 101 })
    host.deliverables.reconcileAll()

    assert.equal(host.domain.store.tickets.list().length, 1, 'ready alone MUST NEVER unlock downstream deliverables')
    await assert.rejects(
      host.command('initiative-gate-approve', {
        id: 'gate1-too-early',
        initiative: init.id,
        gateId: 'GATE-001',
      }),
      /GATE_DEPENDENCIES_UNMET/,
    )

    // D-001 PR merges (`threadClosed('merged')`) -> D-001 = merged, D-002 & D-003 = waiting_gate (still NOT spawned!)
    closeTicketPr(host, d1TicketId, 101, 'merged')
    host.deliverables.reconcileAll()
    assert.equal(host.domain.store.tickets.list().length, 1, 'waiting_gate MUST wait for human GATE-001 approval')
    delMap = byId(store.listDeliverables(init.id))
    assert.equal(delMap['D-001'].status, 'merged')
    assert.equal(delMap['D-002'].status, 'waiting_gate')
    assert.equal(delMap['D-003'].status, 'waiting_gate')

    // workbench-view reports pendingGateCount === 2 (GATE-001 & GATE-002)
    const wbPendingGate: any = await host.command('workbench-view', {})
    assert.equal(wbPendingGate.pendingGateCount, 2)

    // Wrong planBundleSha256 on gate approve fails with STALE_GATE_PLAN_BUNDLE
    await assert.rejects(
      host.command('initiative-gate-approve', {
        id: 'gate1-stale-sha',
        initiative: init.id,
        gateId: 'GATE-001',
        planBundleSha256: '0'.repeat(64),
      }),
      /STALE_GATE_PLAN_BUNDLE/,
    )

    // Human approves GATE-001 -> unlocks D-002 & D-003 in parallel with /handoff/upstream-reports/D-001.md!
    const gate1Payload = {
      id: 'gate1-approve-ok',
      initiative: init.id,
      gateId: 'GATE-001',
      planBundleSha256: docs.bundleSha,
      note: 'Foundation verified',
    }
    const gate1Res: any = await host.command('initiative-gate-approve', gate1Payload)
    assert.equal(gate1Res.ok, true)
    assert.equal(gate1Res.gate.status, 'approved')
    assert.equal(gate1Res.completed, false)
    assert.deepEqual(
      gate1Res.unlockedDeliverables.map((u: any) => u.deliverableId).sort(),
      ['D-002', 'D-003'],
    )
    // Idempotent replay & conflict check on initiative-gate-approve
    const gate1Replay: any = await host.command('initiative-gate-approve', gate1Payload)
    assert.equal(gate1Replay.gate.id, gate1Res.gate.id)
    await assert.rejects(
      host.command('initiative-gate-approve', { ...gate1Payload, note: 'Different note' }),
      /IDEMPOTENCY_CONFLICT/,
    )

    // Verify D-002 & D-003 each received /handoff/upstream-reports/D-001.md (0600) and manifest.upstreamReports!
    delMap = byId(store.listDeliverables(init.id))
    const d2TicketId = delMap['D-002'].ticketId as string
    const d3TicketId = delMap['D-003'].ticketId as string
    for (const tid of [d2TicketId, d3TicketId]) {
      const tk = host.domain.store.tickets.get(tid)!
      const ref = ticketHandoffRef(host.domain.store.triggers.get(tk.origin.triggerId)!.meta)!
      const hDir = resolveHandoffDir(stateDir, ref)
      const manifest = readHandoffManifest(hDir)
      assert.deepEqual(manifest.upstreamReports, ['upstream-reports/D-001.md'])
      const upFile = join(hDir, HANDOFF_UPSTREAM_REPORTS_DIR, 'D-001.md')
      assert.equal(existsSync(upFile), true)
      assert.equal(statSync(upFile).mode & 0o777, 0o600)
      assert.ok(readFileSync(upFile, 'utf8').includes('Implemented schema and parser cleanly'))
    }

    // D-002 merges -> D-003 (still open sibling) is marked behindBase = true!
    await submitWorkerReport(d2TicketId, 'd2', {
      summary: 'Alpha lane completed.',
      filesChanged: ['src/alpha.ts'],
      testsRun: ['pass'],
    })
    closeTicketPr(host, d2TicketId, 102, 'merged')
    host.deliverables.reconcileAll()

    delMap = byId(store.listDeliverables(init.id))
    assert.equal(delMap['D-002'].status, 'merged')
    assert.equal(delMap['D-003'].status, 'spawned')
    assert.equal(delMap['D-003'].behindBase, true)
    assert.equal(delMap['D-004'].status, 'waiting_dependency')

    // behindBase surfaces in workbench-view, initiative-show, AND trace!
    const wbBehind: any = await host.command('workbench-view', {})
    assert.equal(wbBehind.behindBaseCount, 1)
    assert.equal(wbBehind.tickets.find((tk: any) => tk.id === d3TicketId).behindBase, true)
    const showBehind: any = await host.command('initiative-show', { initiative: init.id })
    assert.equal(showBehind.behindBaseCount, 1)
    const traceBehind: any = await host.command('trace', { initiative: init.id })
    assert.equal(traceBehind.deliverables.find((d: any) => d.deliverableId === 'D-003').behindBase, true)

    // Upstream failure Path A: D-003 closes WITHOUT merge (`closed`) -> D-004 transitions to `blocked_upstream`!
    closeTicketPr(host, d3TicketId, 103, 'closed')
    host.deliverables.reconcileAll()
    delMap = byId(store.listDeliverables(init.id))
    assert.equal(delMap['D-004'].status, 'blocked_upstream')
    assert.match(delMap['D-004'].blockedReason ?? '', /D-003.*closed/)

    // Human recovers via retry_upstream -> replacement ticket spawned for D-003, D-004 returns to waiting_dependency
    const retryPayload = {
      id: 'recover-retry-d3',
      initiative: init.id,
      deliverableId: 'D-004',
      action: 'retry_upstream',
      upstreamDeliverableId: 'D-003',
    }
    const retryRes: any = await host.command('initiative-deliverable-recover', retryPayload)
    assert.equal(retryRes.ok, true)
    const d3ReplacementId = retryRes.replacementTicket.ticketId as string
    assert.notEqual(d3ReplacementId, d3TicketId)
    assert.equal(retryRes.upstreamDeliverable.ticketId, d3TicketId)
    assert.equal(retryRes.upstreamDeliverable.supersededByTicketId, d3ReplacementId)
    assert.equal(retryRes.deliverable.status, 'waiting_dependency')
    // Idempotency check on recover
    assert.deepEqual(await host.command('initiative-deliverable-recover', retryPayload), retryRes)
    await assert.rejects(
      host.command('initiative-deliverable-recover', { ...retryPayload, reason: 'mutated' }),
      /IDEMPOTENCY_CONFLICT/,
    )

    // Replacement ticket for D-003 submits execution report & merges -> unlocks D-004 with D-001, D-002, D-003 reports!
    await submitWorkerReport(d3ReplacementId, 'd3r', {
      summary: 'Beta lane retry succeeded.',
      filesChanged: ['src/beta.ts'],
      testsRun: ['pass'],
    })
    closeTicketPr(host, d3ReplacementId, 104, 'merged')
    host.deliverables.reconcileAll()

    delMap = byId(store.listDeliverables(init.id))
    assert.equal(delMap['D-003'].status, 'merged')
    assert.equal(delMap['D-004'].status, 'spawned')
    const d4TicketId = delMap['D-004'].ticketId as string
    const d4Handoff = resolveHandoffDir(
      stateDir,
      ticketHandoffRef(host.domain.store.triggers.get(host.domain.store.tickets.get(d4TicketId)!.origin.triggerId)!.meta)!,
    )
    const d4Manifest = readHandoffManifest(d4Handoff)
    assert.deepEqual(
      [...d4Manifest.upstreamReports].sort(),
      ['upstream-reports/D-002.md', 'upstream-reports/D-003.md'],
    )
    assert.ok(readFileSync(join(d4Handoff, 'upstream-reports', 'D-003.md'), 'utf8').includes('Beta lane retry succeeded'))

    // D-004 merges -> initiative remains `executing` while GATE-002 is pending!
    closeTicketPr(host, d4TicketId, 105, 'merged')
    host.deliverables.reconcileAll()
    assert.equal(store.get(init.id)?.stage, 'executing')

    // Approve GATE-002 -> initiative auto-transitions to `completed`!
    const gate2Res: any = await host.command('initiative-gate-approve', {
      id: 'gate2-approve-ok',
      initiative: init.id,
      gateId: 'GATE-002',
      planBundleSha256: docs.bundleSha,
      note: 'Final integration signed off',
    })
    assert.equal(gate2Res.ok, true)
    assert.equal(gate2Res.completed, true)
    assert.equal(gate2Res.stage, 'completed')
    assert.equal(store.get(init.id)?.stage, 'completed')

    // Upstream failure Path B: sibling initiative uses `waive_dependency` when D-002 stops without merge
    const initW = store.create({ title: 'Waive Dependency Recovery', slug: 'dag-waive-dep', stage: 'plan' })
    const docsW = writeFourDeliverableDocs(repoDir, initW.slug, baseCommit)
    const apprW = await approveFullChainWithEvalWaivers(
      host,
      initW.id,
      { intent: docsW.intent!, spec: docsW.spec!, bundleSha: docsW.bundleSha },
      'dagw',
    )
    const spW: any = await host.command('initiative-spawn', {
      id: 'dagw-spawn',
      initiative: initW.id,
      approvalId: apprW.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
        { deliverableId: 'D-003', selected: true },
        { deliverableId: 'D-004', selected: true },
      ],
    })
    closeTicketPr(host, spW.tickets[0].ticketId, 201, 'merged')
    await host.command('initiative-gate-approve', { id: 'dagw-g1', initiative: initW.id, gateId: 'GATE-001' })
    let wMap = byId(store.listDeliverables(initW.id))
    host.domain.engine.stopTicket(wMap['D-002'].ticketId, 'abandoned by operator')
    closeTicketPr(host, wMap['D-003'].ticketId, 203, 'merged')
    host.deliverables.reconcileAll()
    wMap = byId(store.listDeliverables(initW.id))
    assert.equal(wMap['D-004'].status, 'blocked_upstream')

    const waiveDepRes: any = await host.command('initiative-deliverable-recover', {
      id: 'dagw-waive-d2',
      initiative: initW.id,
      deliverableId: 'D-004',
      action: 'waive_dependency',
      upstreamDeliverableId: 'D-002',
      reason: 'D-002 superseded on main branch',
    })
    assert.equal(waiveDepRes.ok, true)
    assert.equal(waiveDepRes.waiver.kind, 'dependency')
    assert.equal(waiveDepRes.deliverable.status, 'spawned')
    assert.deepEqual(
      waiveDepRes.unlockedDeliverables.map((u: any) => u.deliverableId),
      ['D-004'],
    )
  },
)

// ---------------------------------------------------------------------------
// 4. Modal narrowing, anti-escalation, local dirty-worktree (docs/initiatives/**
//    exempt + unpushed commits), and 3-state remote baseCommit drift
// ---------------------------------------------------------------------------

test(
  'FR-011 / BR-004 / BR-006 / AC-007: modal narrowing, anti-escalation hard blocks, dirty-worktree docs/initiatives/** exemption, unpushed commits, and 3-state remote baseCommit drift',
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-drift-')))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir, originDir, baseCommit } = setupRepoWithOrigin(root)

    const host = new Host(
      {
        actor: 'me',
        repository: 'org/mvp1-drift',
        repoDir,
        provider: 'openai',
        codex: '/unused',
        modelKeyEnv: 'PATH',
        image: 'unused:fixture',
      },
      stateDir,
      { vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Narrowing & Drift', slug: 'narrow-drift', stage: 'plan' })
    const docs = writeFourDeliverableDocs(repoDir, init.slug, baseCommit)
    const appr = await approveFullChainWithEvalWaivers(
      host,
      init.id,
      { intent: docs.intent!, spec: docs.spec!, bundleSha: docs.bundleSha },
      'nd',
    )

    // 4a. Hard blocks: orphaned downstream selection, write-set expansion, protected-file removal, skipping GATE
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'nd-bad-closure',
        initiative: init.id,
        approvalId: appr.approval.id,
        deliverables: [
          { deliverableId: 'D-001', selected: false },
          { deliverableId: 'D-002', selected: true },
        ],
      }),
      /DEPENDENCY_CLOSURE_VIOLATION/,
    )
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'nd-bad-writeset',
        initiative: init.id,
        approvalId: appr.approval.id,
        deliverables: [
          { deliverableId: 'D-001', selected: true, expectedWriteSet: ['src/schema.ts', 'src/escalated.ts'] },
        ],
      }),
      /WRITE_SET_ESCALATION_FORBIDDEN/,
    )
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'nd-bad-protected',
        initiative: init.id,
        approvalId: appr.approval.id,
        deliverables: [
          { deliverableId: 'D-001', selected: true, protectedFiles: [] },
        ],
      }),
      /PROTECTED_FILES_REMOVAL_FORBIDDEN/,
    )
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'nd-bad-skipgate',
        initiative: init.id,
        approvalId: appr.approval.id,
        deliverables: [{ deliverableId: 'D-001', selected: true }],
        skipGates: ['GATE-001'],
      }),
      /GATE_SKIP_FORBIDDEN/,
    )

    // 4b. Local dirty-worktree check: parallel initiative docs under docs/initiatives/** are EXEMPT,
    //     while dirty src/ files block with DIRTY_WORKTREE and unpushed commits block with UNPUSHED_COMMITS!
    writeDoc(repoDir, 'other-parallel-init', 'draft.md', '# Parallel work in flight\n', {
      expectedSlug: 'other-parallel-init',
    })
    const cleanWithParallelDocs = checkLocalWorktreeClean(repoDir)
    assert.equal(cleanWithParallelDocs.clean, true)
    assert.ok(cleanWithParallelDocs.ignoredInitiativeFiles.some((f) => f.includes('other-parallel-init/draft.md')))

    writeFileSync(join(repoDir, 'src', 'dirty-uncommitted.ts'), 'export const dirty = 1\n', 'utf8')
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'nd-dirty-src',
        initiative: init.id,
        approvalId: appr.approval.id,
        deliverables: [{ deliverableId: 'D-001', selected: true }],
      }),
      /DIRTY_WORKTREE/,
    )
    rmSync(join(repoDir, 'src', 'dirty-uncommitted.ts'))

    // Unpushed local commit blocks with UNPUSHED_COMMITS
    writeFileSync(join(repoDir, 'src', 'local-only.ts'), 'export const localOnly = 1\n', 'utf8')
    runGit(repoDir, 'add', 'src/local-only.ts')
    runGit(repoDir, 'commit', '-m', 'unpushed local commit')
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'nd-unpushed',
        initiative: init.id,
        approvalId: appr.approval.id,
        deliverables: [{ deliverableId: 'D-001', selected: true }],
      }),
      /UNPUSHED_COMMITS/,
    )
    // Reset local branch back to baseCommit cleanly
    runGit(repoDir, 'reset', '--hard', baseCommit)

    // 4c. 3-state remote baseCommit drift:
    // State 2 (non_conflicting_drift): bare origin advances on README.md (outside D-001 writeSet/protectedFiles)
    const remoteNonConflictSha = pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'README.md',
      '# Updated on remote main\n',
      'remote unrelated doc update',
    )
    const previewNonConflict: any = await host.command('initiative-plan-preview', { initiative: init.id })
    assert.equal(previewNonConflict.preflight.baseDriftByDeliverable['D-001'].state, 'non_conflicting_drift')
    assert.equal(previewNonConflict.preflight.baseDriftByDeliverable['D-001'].actualBaseCommit, remoteNonConflictSha)

    // Tail deselection (deselect D-004, narrow D-001 scope) + non_conflicting_drift SUCCEEDS and records humanNarrowing + baseDriftSummary!
    const spawnedNarrow: any = await host.command('initiative-spawn', {
      id: 'nd-spawn-narrow-ok',
      initiative: init.id,
      approvalId: appr.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true, scope: 'Foundation schema and parser (narrowed)', humanNarrowing: 'Skip optional migration flag' },
        { deliverableId: 'D-002', selected: true },
        { deliverableId: 'D-003', selected: true },
        { deliverableId: 'D-004', selected: false },
      ],
    })
    assert.equal(spawnedNarrow.ok, true)
    assert.deepEqual(spawnedNarrow.skippedDeliverables, ['D-004'])
    const rev1Dir = resolveHandoffDir(stateDir, { initiativeId: init.id, revisionId: 'rev-1' })
    const rev1Manifest = readHandoffManifest(rev1Dir)
    assert.equal(rev1Manifest.plannedBaseCommit, baseCommit)
    assert.equal(rev1Manifest.actualBaseCommit, remoteNonConflictSha)
    assert.ok(rev1Manifest.baseDriftSummary && rev1Manifest.baseDriftSummary.includes('README.md'))
    assert.deepEqual(rev1Manifest.humanNarrowing.deselectedDeliverables, ['D-004'])
    assert.equal(rev1Manifest.humanNarrowing.deliverableNotes['D-001'], 'Skip optional migration flag')

    // State 3 (conflicting_drift) on downstream unlock: remote advances on `src/alpha.ts` (inside D-002 expectedWriteSet!)
    const remoteConflictSha = pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'src/alpha.ts',
      'export const conflictingAlpha = true\n',
      'remote conflicting touch on alpha',
    )
    const driftCheckD2 = checkBaseDrift(repoDir, {
      plannedBaseCommit: baseCommit,
      expectedWriteSet: ['src/alpha.ts'],
      protectedFiles: ['src/protected.ts'],
    })
    assert.equal(driftCheckD2.state, 'conflicting_drift')
    assert.deepEqual(driftCheckD2.conflictingFiles, ['src/alpha.ts'])

    // Merge D-001 and approve GATE-001 -> D-003 unlocks cleanly, while D-002 enters `blocked_base_drift`!
    closeTicketPr(host, spawnedNarrow.tickets[0].ticketId, 301, 'merged')
    const gateRes: any = await host.command('initiative-gate-approve', {
      id: 'nd-gate1',
      initiative: init.id,
      gateId: 'GATE-001',
    })
    assert.deepEqual(
      gateRes.unlockedDeliverables.map((u: any) => u.deliverableId),
      ['D-003'],
    )
    assert.equal(
      gateRes.blockedDeliverables.some((b: any) => b.deliverableId === 'D-002' && b.status === 'blocked_base_drift'),
      true,
    )

    // Human explicitly waives base drift risk for D-002 -> D-002 immediately unlocks & spawns!
    const waiveDriftRes: any = await host.command('initiative-deliverable-recover', {
      id: 'nd-waive-drift-d2',
      initiative: init.id,
      deliverableId: 'D-002',
      action: 'waive_base_drift',
      reason: 'Reviewed remote src/alpha.ts change; worker will rebase cleanly',
    })
    assert.equal(waiveDriftRes.ok, true)
    assert.equal(waiveDriftRes.waiver.kind, 'base_drift')
    assert.equal(waiveDriftRes.waiver.target, `D-002:${remoteConflictSha}`)
    assert.equal(waiveDriftRes.deliverable.status, 'spawned')
    assert.deepEqual(
      waiveDriftRes.unlockedDeliverables.map((u: any) => u.deliverableId),
      ['D-002'],
    )

    // Also verify conflicting_drift touching `protectedFiles` blocks fresh initiative-spawn with BASE_DRIFT_CONFLICT!
    pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'src/protected.ts',
      'export const protectedVal = false // drifted\n',
      'remote touch on protected file',
    )
    const initProt = store.create({ title: 'Protected Drift', slug: 'prot-drift', stage: 'plan' })
    const protDocs = writeFourDeliverableDocs(repoDir, initProt.slug, baseCommit)
    const protAppr = await approveFullChainWithEvalWaivers(
      host,
      initProt.id,
      { intent: protDocs.intent!, spec: protDocs.spec!, bundleSha: protDocs.bundleSha },
      'pd',
    )
    await assert.rejects(
      host.command('initiative-spawn', {
        id: 'pd-spawn-conflict',
        initiative: initProt.id,
        approvalId: protAppr.approval.id,
        deliverables: [{ deliverableId: 'D-001', selected: true }],
      }),
      /BASE_DRIFT_CONFLICT/,
    )
  },
)

// ---------------------------------------------------------------------------
// 5. 7-Role role-model + AI-001 fallback chain, workbench-view/trace,
//    and mid-pipeline Host restart recovery (zero duplicate spawns)
// ---------------------------------------------------------------------------

test(
  'AI-001 / OBS-001 / NFR-002 / AC-012: 7-role role-model fallback chain, workbench-view/trace telemetry, and mid-pipeline Host restart recovery',
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-restart-')))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir, baseCommit } = setupRepoWithOrigin(root)

    const cfg: Config = {
      actor: 'me',
      repository: 'org/mvp1-restart',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'PATH',
      image: 'unused:fixture',
    }

    const host1 = new Host(cfg, stateDir, { vendorRoot: VENDOR_SDLC_ROOT })
    let closedHost1 = false
    t.after(async () => {
      if (!closedHost1) await host1.close()
    })

    // 1. Verify AI-001 7-role model fallback chain:
    //    main -> default
    //    design -> main -> default
    //    evaluator -> design -> main -> default
    //    researcher -> design -> main -> default
    //    worker -> default (independent of main!)
    //    verifier-test -> worker -> default (independent of main!)
    //    verifier-check -> evaluator -> design -> main -> default
    await host1.command('role-model', { role: 'main', model: 'gpt-5-main' })
    let wb: any = await host1.command('workbench-view', {})
    assert.equal(wb.sdlcSource.available, true)
    assert.equal(wb.sdlcSource.source, 'vendor')
    assert.equal(wb.models.main, 'gpt-5-main')
    assert.equal(wb.models.design, 'gpt-5-main')
    assert.equal(wb.models.evaluator, 'gpt-5-main')
    assert.equal(wb.models.researcher, 'gpt-5-main')
    assert.equal(wb.models['verifier-check'], 'gpt-5-main')
    assert.equal(wb.models.worker, null)
    assert.equal(wb.models['verifier-test'], null)

    await host1.command('role-model', { role: 'design', model: 'gpt-5-design' })
    await host1.command('role-model', { role: 'worker', model: 'gpt-5-worker' })
    wb = await host1.command('workbench-view', {})
    assert.equal(wb.models.evaluator, 'gpt-5-design')
    assert.equal(wb.models.researcher, 'gpt-5-design')
    assert.equal(wb.models['verifier-check'], 'gpt-5-design')
    assert.equal(wb.models['verifier-test'], 'gpt-5-worker')

    await host1.command('role-model', { role: 'evaluator', model: 'gpt-5-eval' })
    wb = await host1.command('workbench-view', {})
    assert.equal(wb.models.evaluator, 'gpt-5-eval')
    assert.equal(wb.models['verifier-check'], 'gpt-5-eval')
    assert.equal(wb.models.researcher, 'gpt-5-design')

    // Setting every role directly succeeds and returns backward-compatible { role, newSessionModel }
    for (const r of ROLES) {
      const res: any = await host1.command('role-model', { role: r, model: `model-${r}` })
      assert.deepEqual(res, { role: r, newSessionModel: `model-${r}` })
    }
    wb = await host1.command('workbench-view', {})
    for (const r of ROLES) {
      assert.equal(wb.models[r], `model-${r}`)
    }

    // 2. Spawn Wave 1, merge D-001 (D-002 & D-003 now waiting_gate for GATE-001), then restart Host!
    const store1 = new InitiativeStore(host1.domain.db)
    const init = store1.create({ title: 'Restart Pipeline', slug: 'restart-pipe', stage: 'plan' })
    const docs = writeFourDeliverableDocs(repoDir, init.slug, baseCommit)
    const appr = await approveFullChainWithEvalWaivers(
      host1,
      init.id,
      { intent: docs.intent!, spec: docs.spec!, bundleSha: docs.bundleSha },
      'rst',
    )
    const sp1: any = await host1.command('initiative-spawn', {
      id: 'rst-spawn-1',
      initiative: init.id,
      approvalId: appr.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
        { deliverableId: 'D-003', selected: true },
        { deliverableId: 'D-004', selected: true },
      ],
    })
    closeTicketPr(host1, sp1.tickets[0].ticketId, 401, 'merged')
    host1.deliverables.reconcileAll()

    await host1.close()
    closedHost1 = true

    // Boot fresh Host instance on same stateDir -> verify full state recovery & zero duplicate spawns
    const host2 = new Host(cfg, stateDir, { vendorRoot: VENDOR_SDLC_ROOT })
    t.after(() => host2.close())
    await host2.initialize()

    assert.equal(host2.domain.store.tickets.list().length, 1, 'restart MUST NOT duplicate tickets')
    const show2: any = await host2.command('initiative-show', { initiative: init.id })
    assert.equal(show2.initiative.stage, 'executing')
    assert.equal(show2.waivers.length, 3)
    assert.equal(show2.deliverables.find((d: any) => d.deliverableId === 'D-001').status, 'merged')
    assert.equal(show2.deliverables.find((d: any) => d.deliverableId === 'D-002').status, 'waiting_gate')
    assert.equal(show2.gates.find((g: any) => g.gateId === 'GATE-001').status, 'pending')

    const wb2: any = await host2.command('workbench-view', {})
    assert.equal(wb2.pendingGateCount, 2)
    assert.equal(wb2.models.evaluator, 'model-evaluator')

    // Approve GATE-001 after restart -> seamlessly unlocks D-002 & D-003!
    const gateRes2: any = await host2.command('initiative-gate-approve', {
      id: 'rst-gate1-after-boot',
      initiative: init.id,
      gateId: 'GATE-001',
    })
    assert.equal(gateRes2.ok, true)
    assert.deepEqual(
      gateRes2.unlockedDeliverables.map((u: any) => u.deliverableId).sort(),
      ['D-002', 'D-003'],
    )
    assert.equal(host2.domain.store.tickets.list().length, 3)

    // Trace after restart includes full deliverables, gates, waivers, and models
    const tr2: any = await host2.command('trace', { initiative: init.id })
    assert.equal(tr2.deliverables.length, 4)
    assert.equal(tr2.gates.length, 2)
    assert.equal(tr2.waivers.length, 3)
    assert.equal(tr2.models.evaluator, 'model-evaluator')
  },
)

test(
  'Audit Rework #3: verifyDocApprovalGates allows __plan_bundle__ approval with persisted stage:intent waiver even when unapproved draft intent.md exists on disk (while stale intent.md still fails closed)',
  { skip: !HAS_PYTHON3 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-rework-intent-waiver-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir, baseCommit } = setupRepoWithOrigin(root)
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })

    const host = new Host(
      {
        actor: 'initiator',
        repository: 'org/mvp1-waiver-draft',
        repoDir,
        provider: 'openai',
        codex: '/bin/echo',
        modelKeyEnv: 'MVP1_TEST_KEY',
        image: 'unused:fixture',
      },
      stateDir,
      { vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())
    await host.initialize()

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Draft Intent Waived', slug: 'draft-intent-waived', stage: 'spec' })

    // 1. Write an UNAPPROVED draft intent.md on disk
    writeDoc(repoDir, init.slug, 'intent.md', validIntentMd(), { expectedSlug: init.slug })

    // 2. Record a genuine persisted human stage waiver for 'intent'
    const waiverRes: any = await host.command('initiative-waive', {
      id: 'w-stage-intent-draft',
      initiative: init.id,
      kind: 'stage',
      target: 'intent',
      reason: 'Human sponsor waived draft intent.md and proceeded directly to spec',
    })
    assert.equal(waiverRes.ok, true)
    const intentHeader = String(waiverRes.header)

    // 3. Write spec.md with verified intent waiver header + valid 4-deliverable plan bundle
    const specDoc = writeDoc(repoDir, init.slug, 'spec.md', validSpecMd(intentHeader), {
      expectedSlug: init.slug,
    })
    const docs = writeFourDeliverableDocs(repoDir, init.slug, baseCommit, { skipIntent: true, skipSpec: true })

    // Approve spec.md (with eval waiver) -> succeeds
    await host.command('initiative-waive', {
      id: 'w-eval-spec-draft',
      initiative: init.id,
      kind: 'eval',
      target: 'spec.md',
      targetSha256: specDoc.sha256,
      reason: 'fixture eval waiver',
    })
    const specAppr: any = await host.command('initiative-approve', {
      initiative: init.id,
      docPath: 'spec.md',
      sha256: specDoc.sha256,
    })
    assert.equal(specAppr.ok, true)

    // 4. Approve __plan_bundle__ (with eval waiver) -> MUST SUCCEED despite unapproved draft intent.md on disk!
    await host.command('initiative-waive', {
      id: 'w-eval-plan-draft',
      initiative: init.id,
      kind: 'eval',
      target: PLAN_BUNDLE_DOC_PATH,
      targetSha256: docs.bundleSha,
      reason: 'fixture eval waiver',
    })
    const planAppr: any = await host.command('initiative-approve', {
      initiative: init.id,
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: docs.bundleSha,
    })
    assert.equal(planAppr.ok, true)

    // 5. Verify spawn ALSO succeeds consistently with verifySpawnChain!
    const sp: any = await host.command('initiative-spawn', {
      id: 'spawn-draft-intent-waived',
      initiative: init.id,
      approvalId: planAppr.approval.id,
      deliverables: [{ deliverableId: 'D-001', selected: true }],
    })
    assert.equal(sp.ok, true)
    assert.equal(sp.tickets.length, 1)

    // 6. Contrast: if intent.md WAS previously approved and then edited (stale), __plan_bundle__ approval MUST still fail closed!
    const staleInit = store.create({ title: 'Stale Intent Blocked', slug: 'stale-intent-blocked', stage: 'intent' })
    const intentV1 = writeDoc(repoDir, staleInit.slug, 'intent.md', validIntentMd(), { expectedSlug: staleInit.slug })
    await host.command('initiative-waive', {
      id: 'w-stale-i-eval',
      initiative: staleInit.id,
      kind: 'eval',
      target: 'intent.md',
      targetSha256: intentV1.sha256,
      reason: 'fixture eval waiver',
    })
    await host.command('initiative-approve', {
      initiative: staleInit.id,
      docPath: 'intent.md',
      sha256: intentV1.sha256,
    })
    const staleStageWaiver: any = await host.command('initiative-waive', {
      id: 'w-stale-stage-intent',
      initiative: staleInit.id,
      kind: 'stage',
      target: 'intent',
      reason: 'waiver cannot mask stale previously approved intent',
    })
    const staleSpec = writeDoc(repoDir, staleInit.slug, 'spec.md', validSpecMd(String(staleStageWaiver.header)), {
      expectedSlug: staleInit.slug,
    })
    await host.command('initiative-waive', {
      id: 'w-stale-s-eval',
      initiative: staleInit.id,
      kind: 'eval',
      target: 'spec.md',
      targetSha256: staleSpec.sha256,
      reason: 'fixture eval waiver',
    })
    await host.command('initiative-approve', {
      initiative: staleInit.id,
      docPath: 'spec.md',
      sha256: staleSpec.sha256,
    })
    // Now mutate intent.md so its status becomes `stale`
    writeDoc(repoDir, staleInit.slug, 'intent.md', validIntentMd('\n<!-- stale edit -->\n'), {
      expectedSlug: staleInit.slug,
    })
    const stalePlan = writeFourDeliverableDocs(repoDir, staleInit.slug, baseCommit, {
      skipIntent: true,
      skipSpec: true,
    })
    await host.command('initiative-waive', {
      id: 'w-stale-p-eval',
      initiative: staleInit.id,
      kind: 'eval',
      target: PLAN_BUNDLE_DOC_PATH,
      targetSha256: stalePlan.bundleSha,
      reason: 'fixture eval waiver',
    })
    await assert.rejects(
      host.command('initiative-approve', {
        initiative: staleInit.id,
        docPath: PLAN_BUNDLE_DOC_PATH,
        sha256: stalePlan.bundleSha,
      }),
      /UPSTREAM_STAGE_REQUIRED/,
    )
  },
)

test(
  'Audit Rework #4: reconcileInitiative does NOT falsely block sequential D-001->D-002 sharing expectedWriteSet on D-001 merge, while STILL blocking external commits and protectedFiles touches',
  { skip: !HAS_PYTHON3 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-rework-seq-drift-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir, originDir, baseCommit } = setupRepoWithOrigin(root)
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })

    const writeSharedSeqDocs = (slug: string, baseRev: string) => {
      const intent = writeDoc(repoDir, slug, 'intent.md', validIntentMd(), { expectedSlug: slug })
      const spec = writeDoc(repoDir, slug, 'spec.md', validSpecMd(), { expectedSlug: slug })
      const planMd = `# Feature Execution Plan: Sequential Shared File Pipeline

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-001, BR-001, AC-001
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/mvp1-seq-drift
Base revision: ${baseRev}

## Outcome and Scope
Sequential D-001 -> D-002 both modifying shared runtime file src/shared.ts.

## Current-System Findings
Observed baseline in src/base.ts and src/protected.ts.

## Implementation Strategy
D-001 updates src/shared.ts first; D-002 extends src/shared.ts sequentially after D-001 merges.

## Change-Impact Map
Touches src/shared.ts, src/first.ts, and src/second.ts while protecting src/protected.ts.

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | None | First sequential change to src/shared.ts |
| \`D-002\` | \`TASK-002\` | \`D-001\` | None | Second sequential change to src/shared.ts |

## Data, API, Event, and Integration Work
Sequential write set progression on src/shared.ts.

## Security, Permissions, and Tenant Isolation
src/protected.ts remains locked across all deliverables.

## Agent, Harness, LLM, Tool, Memory, and HIL Work
Host checks commit provenance on base drift.

## UI and Experience Work
No UI modifications in fixture.

## Tests, Evals, and Evidence
Covers Unit, Functional, Integration, Smoke, E2E, and Regression layers.

## Integration, Rollout, and Rollback
Merge D-001, then unlock and merge D-002.

## Risks, Assumptions, and Human Checkpoints
External base changes touching src/shared.ts or src/protected.ts block D-002.

## Human Checkpoints
None.

## Completion Gate
All deliverables merged.

## Human Approval
- Decision: Pending
- Approver: Initiator
- Approval evidence: Pending
`
      writeDoc(repoDir, slug, 'plan.md', planMd, { expectedSlug: slug })
      writeDoc(
        repoDir,
        slug,
        'plans/tasks/TASK-001-first.md',
        makeTaskMd({
          id: 'TASK-001',
          title: 'First shared edit',
          status: 'READY FOR AGENT',
          dependsOn: 'None',
          parallelGroup: 'wave-1',
          worktree: 'wt-d1',
          baseRevision: baseRev,
          writeSet: '`src/shared.ts`, `src/first.ts`',
          protectedFiles: '`src/protected.ts`',
          commands: '`node --test tests/first.test.ts`',
          testFiles: '`tests/first.test.ts`',
          checkpoint: 'None',
        }),
        { expectedSlug: slug },
      )
      writeDoc(
        repoDir,
        slug,
        'plans/tasks/TASK-002-second.md',
        makeTaskMd({
          id: 'TASK-002',
          title: 'Second shared edit',
          status: 'BLOCKED',
          dependsOn: 'TASK-001',
          parallelGroup: 'wave-2',
          worktree: 'wt-d2',
          baseRevision: baseRev,
          writeSet: '`src/shared.ts`, `src/second.ts`',
          protectedFiles: '`src/protected.ts`',
          commands: '`node --test tests/second.test.ts`',
          testFiles: '`tests/second.test.ts`',
          checkpoint: 'None',
        }),
        { expectedSlug: slug },
      )
      const bundleSha = computePlanBundleSha256(repoDir, slug, { expectedSlug: slug })
      return { intent, spec, bundleSha }
    }

    const host = new Host(
      {
        actor: 'initiator',
        repository: 'org/mvp1-seq-drift',
        repoDir,
        provider: 'openai',
        codex: '/bin/echo',
        modelKeyEnv: 'MVP1_TEST_KEY',
        image: 'unused:fixture',
      },
      stateDir,
      { vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())
    await host.initialize()
    const store = new InitiativeStore(host.domain.db)

    // Case A: D-001 -> D-002 sharing src/shared.ts: D-001 merges PR #501 cleanly -> D-002 MUST unlock WITHOUT false blocked_base_drift!
    const initA = store.create({ title: 'Seq Shared OK', slug: 'seq-shared-ok', stage: 'plan' })
    const docsA = writeSharedSeqDocs(initA.slug, baseCommit)
    const apprA = await approveFullChainWithEvalWaivers(host, initA.id, docsA, 'seq-a')
    const spawnA: any = await host.command('initiative-spawn', {
      id: 'seq-a-spawn',
      initiative: initA.id,
      approvalId: apprA.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
      ],
    })
    assert.equal(spawnA.tickets.length, 1)
    assert.equal(spawnA.tickets[0].deliverableId, 'D-001')

    // Simulate D-001's own PR #501 merging into origin/main touching shared file `src/shared.ts`
    const d1MergeSha = pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'src/shared.ts',
      'export const step1 = true\n',
      'feat(runtime): implement D-001 shared foundation (#501)',
    )
    closeTicketPr(host, spawnA.tickets[0].ticketId, 501, 'merged')
    const recA = host.deliverables.reconcileInitiative(initA.id)
    assert.deepEqual(recA.mergedDeliverables, ['D-001'])
    assert.equal(recA.blockedDeliverables.length, 0, 'D-001 own merged PR must NOT falsely block D-002')
    assert.deepEqual(
      recA.unlockedDeliverables.map((u) => u.deliverableId),
      ['D-002'],
    )
    const showA: any = await host.command('initiative-show', { initiative: initA.id })
    assert.equal(showA.deliverables.find((d: any) => d.deliverableId === 'D-002').status, 'spawned')

    // Sync local repoDir so Case B starts cleanly at d1MergeSha
    runGit(repoDir, 'fetch', 'origin')
    runGit(repoDir, 'reset', '--hard', d1MergeSha)

    // Case B: External non-initiative commit on origin touching `src/shared.ts` -> D-002 MUST STILL block with blocked_base_drift!
    const initB = store.create({ title: 'Seq External Conflict', slug: 'seq-ext-conflict', stage: 'plan' })
    const docsB = writeSharedSeqDocs(initB.slug, d1MergeSha)
    const apprB = await approveFullChainWithEvalWaivers(host, initB.id, docsB, 'seq-b')
    const spawnB: any = await host.command('initiative-spawn', {
      id: 'seq-b-spawn',
      initiative: initB.id,
      approvalId: apprB.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
      ],
    })
    // First D-001 merges PR #502 cleanly
    pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'src/shared.ts',
      'export const step1 = 2\n',
      'Merge pull request #502 from org/mvp1-seq-drift/work/d1',
    )
    // THEN an unrelated external hotfix ALSO touches src/shared.ts!
    const extHotfixSha = pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'src/shared.ts',
      'export const externalHotfix = true\n',
      'hotfix: unrelated production patch to shared runtime',
    )
    closeTicketPr(host, spawnB.tickets[0].ticketId, 502, 'merged')
    const recB = host.deliverables.reconcileInitiative(initB.id)
    assert.equal(recB.unlockedDeliverables.length, 0)
    assert.equal(
      recB.blockedDeliverables.some((b) => b.deliverableId === 'D-002' && b.status === 'blocked_base_drift'),
      true,
      'External non-initiative commit touching D-002 expectedWriteSet MUST still trigger blocked_base_drift',
    )

    // Sync local repoDir so Case C starts cleanly at extHotfixSha
    runGit(repoDir, 'fetch', 'origin')
    runGit(repoDir, 'reset', '--hard', extHotfixSha)

    // Case C: Even if D-001's own PR #503 touches D-002's `protectedFiles` (`src/protected.ts`), D-002 MUST STILL block!
    const initC = store.create({ title: 'Seq Protected Conflict', slug: 'seq-prot-conflict', stage: 'plan' })
    const docsC = writeSharedSeqDocs(initC.slug, extHotfixSha)
    const apprC = await approveFullChainWithEvalWaivers(host, initC.id, docsC, 'seq-c')
    const spawnC: any = await host.command('initiative-spawn', {
      id: 'seq-c-spawn',
      initiative: initC.id,
      approvalId: apprC.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
      ],
    })
    pushRemoteCommitToBareOrigin(
      root,
      originDir,
      'src/protected.ts',
      'export const protectedVal = false\n',
      'feat: D-001 accidentally modified protected file (#503)',
    )
    closeTicketPr(host, spawnC.tickets[0].ticketId, 503, 'merged')
    const recC = host.deliverables.reconcileInitiative(initC.id)
    assert.equal(recC.unlockedDeliverables.length, 0)
    assert.equal(
      recC.blockedDeliverables.some((b) => b.deliverableId === 'D-002' && b.status === 'blocked_base_drift'),
      true,
      'Touching protectedFiles MUST always trigger blocked_base_drift even from an upstream PR',
    )
  },
)

test(
  'Audit Rework #6: fresh manual initiative-eval after human doc edit resets round numbering to Round 1/2 while keeping 2-round auto-revision cap',
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp1-rework-eval-round-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir } = setupRepoWithOrigin(root)
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })

    const scenarioFile = join(root, 'scenario.json')
    let scenarioSeq = 0
    const writeScenario = (scen: Record<string, unknown>) =>
      writeFileSync(scenarioFile, JSON.stringify({ scenarioId: ++scenarioSeq, ...scen }), 'utf8')
    const codexBin = writeControlledCodexServer(
      root,
      `
      const scenarioPath = ${JSON.stringify(scenarioFile)}
      let seq = 0
      let callSeq = 0
      let lastScenarioId = 0
      let evalTurnIndex = 0
      const threads = new Map()
      const pendingCalls = new Map()
      function loadScenario() {
        const parsed = JSON.parse(readFileSync(scenarioPath, 'utf8'))
        if (parsed.scenarioId && parsed.scenarioId !== lastScenarioId) {
          lastScenarioId = parsed.scenarioId
          evalTurnIndex = 0
        }
        return parsed
      }
      function handleMessage(msg, send) {
        const { id, method, params } = msg
        if (method === 'initialize') {
          send({ id, result: { userAgent: 'codex-orchestration/0.179.0 (mvp1-eval-round)' } })
          return
        }
        if (method === 'thread/start') {
          const tid = 'thr-' + (++seq)
          const tools = Array.isArray(params.dynamicTools) ? params.dynamicTools.map((x) => x.name) : []
          const role = tools.includes('initiative_submit_eval') ? 'evaluator' : tools.includes('initiative_reply') ? 'design' : 'main'
          threads.set(tid, { role, turns: [] })
          send({ id, result: { thread: { id: tid, status: { type: 'idle' } }, model: role + '-model' } })
          return
        }
        if (method === 'thread/resume' || method === 'thread/read') {
          const info = threads.get(params.threadId)
          send({ id, result: { thread: { id: params.threadId, status: { type: 'idle' }, turns: info ? info.turns : [] }, model: 'resumed-model' } })
          return
        }
        if (method === 'turn/start') {
          const info = threads.get(params.threadId)
          const turnId = 'turn-' + (++seq)
          info?.turns.push({ id: turnId, status: 'completed', itemsView: 'full', items: [{ type: 'userMessage', clientId: params.clientUserMessageId }] })
          send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
          if (info?.role === 'design') {
            const cid = 50000 + (++callSeq)
            pendingCalls.set(cid, { role: 'design', step: 'reply', threadId: params.threadId, turnId })
            send({
              id: cid,
              method: 'item/tool/call',
              params: {
                threadId: params.threadId,
                turnId,
                callId: 'rev-write-' + cid,
                namespace: null,
                tool: 'initiative_write_doc',
                arguments: {
                  filename: 'intent.md',
                  content: ${JSON.stringify(validIntentMd())} + '\\n<!-- auto-revised seq=' + cid + ' -->\\n',
                  stage: 'intent',
                },
              },
            })
            return
          }
          if (info?.role === 'evaluator') {
            const scen = loadScenario()
            const step = scen.evalSteps[evalTurnIndex++] || { verdict: 'READY', score: 92, needsHumanDecision: false, blockerClass: 'none', findings: [] }
            const cid = 60000 + (++callSeq)
            pendingCalls.set(cid, { role: 'evaluator', threadId: params.threadId, turnId })
            send({
              id: cid,
              method: 'item/tool/call',
              params: {
                threadId: params.threadId,
                turnId,
                callId: 'eval-submit-' + cid,
                namespace: null,
                tool: 'initiative_submit_eval',
                arguments: {
                  verdict: step.verdict,
                  score: step.score,
                  dimensionScores: { clarity: step.score },
                  findings: step.findings || [],
                  needsHumanDecision: Boolean(step.needsHumanDecision),
                  blockerClass: step.blockerClass || 'none',
                  whatWasNotChecked: 'None',
                  reportMarkdown: '# Report\\nVerdict: ' + step.verdict + '\\n',
                },
              },
            })
            return
          }
          send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: turnId, status: 'completed' } } })
          return
        }
        if (!method && pendingCalls.has(id)) {
          const ctx = pendingCalls.get(id)
          pendingCalls.delete(id)
          if (ctx.role === 'design' && ctx.step === 'reply') {
            const nextId = id + 1
            pendingCalls.set(nextId, { role: 'design', step: 'done', threadId: ctx.threadId, turnId: ctx.turnId })
            send({
              id: nextId,
              method: 'item/tool/call',
              params: {
                threadId: ctx.threadId,
                turnId: ctx.turnId,
                callId: 'rev-reply-' + nextId,
                namespace: null,
                tool: 'initiative_reply',
                arguments: { text: 'Revised intent.md' },
              },
            })
            return
          }
          send({ method: 'turn/completed', params: { threadId: ctx.threadId, turn: { id: ctx.turnId, status: 'completed' } } })
        }
      }
      `,
    )

    const prevKey = process.env.MVP1_EVAL_KEY
    process.env.MVP1_EVAL_KEY = 'sk-mvp1-eval-round-key'
    t.after(() => {
      if (prevKey === undefined) delete process.env.MVP1_EVAL_KEY
      else process.env.MVP1_EVAL_KEY = prevKey
    })

    const host = new Host(
      {
        actor: 'initiator',
        repository: 'org/mvp1-eval-round',
        repoDir,
        provider: 'openai',
        codex: codexBin,
        modelKeyEnv: 'MVP1_EVAL_KEY',
        image: 'unused:fixture',
      },
      stateDir,
      { evaluatorTimeoutMs: 2000, vendorRoot: VENDOR_SDLC_ROOT },
    )
    t.after(() => host.close())
    await host.initialize()

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Eval Round Reset', slug: 'eval-round-reset', stage: 'intent' })
    writeDoc(repoDir, init.slug, 'intent.md', validIntentMd(), { expectedSlug: init.slug })

    // Cycle 1: 2 rounds exhausting auto-revision cap (Round 1 NOT READY -> Design revises -> Round 2 NOT READY -> max_rounds_reached)
    writeScenario({
      evalSteps: [
        {
          kind: 'submit',
          verdict: 'NOT READY',
          score: 60,
          needsHumanDecision: false,
          blockerClass: 'doc_omission',
          findings: [{ severity: 'BLOCKER', dimension: 'Scope', summary: 'Gap 1' }],
        },
        {
          kind: 'submit',
          verdict: 'NOT READY',
          score: 65,
          needsHumanDecision: false,
          blockerClass: 'doc_omission',
          findings: [{ severity: 'BLOCKER', dimension: 'Scope', summary: 'Gap 2' }],
        },
      ],
      designDelayMs: 0,
    })
    const cycle1: any = await host.command('initiative-eval', {
      id: 'eval-cycle-1',
      initiative: init.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(cycle1.status, 'max_rounds_reached')
    assert.equal(cycle1.roundsUsed, 2)
    assert.equal(cycle1.rounds[0].round, 1)
    assert.equal(cycle1.rounds[1].round, 2)

    // Human manually edits intent.md (new SHA-256) and triggers a fresh manual eval!
    writeDoc(repoDir, init.slug, 'intent.md', validIntentMd('\n## Human Clarification\nAdded rollback target.\n'), {
      expectedSlug: init.slug,
    })
    writeScenario({
      evalSteps: [
        {
          kind: 'submit',
          verdict: 'NOT READY',
          score: 75,
          needsHumanDecision: false,
          blockerClass: 'doc_omission',
          findings: [{ severity: 'BLOCKER', dimension: 'Clarity', summary: 'Minor omission' }],
        },
        {
          kind: 'submit',
          verdict: 'READY',
          score: 95,
          needsHumanDecision: false,
          blockerClass: 'none',
          findings: [],
        },
      ],
      designDelayMs: 0,
    })
    const cycle2: any = await host.command('initiative-eval', {
      id: 'eval-cycle-2',
      initiative: init.id,
      docPath: 'intent.md',
      mode: 'run',
    })
    assert.equal(cycle2.status, 'ready')
    assert.equal(cycle2.autoRevised, true)
    assert.equal(cycle2.rounds.length, 2)
    assert.equal(cycle2.rounds[0].round, 1, 'Fresh manual eval after human edit must start at Round 1/2, not Round 3/2')
    assert.equal(cycle2.rounds[1].round, 2, 'Auto-revision in new cycle must be Round 2/2')
    assert.equal(cycle2.roundsUsed, 2)
  },
)
