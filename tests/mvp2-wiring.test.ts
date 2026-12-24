import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
import type { ToolContext } from '../src/codex/session.ts'
import { prepareTicket, type Workspace } from '../src/executor/index.ts'
import { terminalTrigger } from '../src/domain.ts'
import type { Config } from '../src/host/config.ts'
import { INTEGRATION_RELEASE_DELIVERABLE_ID } from '../src/host/deliverable-orchestrator.ts'
import type { CreatedBranch, Pull, Ref, Remote } from '../src/host/github.ts'
import { readHandoffManifest, resolveHandoffDir, ticketHandoffRef } from '../src/host/handoff.ts'
import { computeDocSha256, computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'
import { ResearchContainerError } from '../src/executor/research-runtime.ts'
import type { Stage1VerificationRunner, Stage2CheckRunner } from '../src/host/verifier.ts'

function runGit(cwd: string, args: string[]): string {
  return execFileSync(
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
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  ).trim()
}

function setupRepoWithOrigin(root: string) {
  const repoDir = join(root, 'repo')
  const originDir = join(root, 'origin.git')
  mkdirSync(join(repoDir, 'src', 'core'), { recursive: true })
  mkdirSync(join(repoDir, 'tests'), { recursive: true })
  runGit(repoDir, ['init', '-b', 'main'])
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const version = 1\n')
  writeFileSync(join(repoDir, 'src', 'core', 'protected.ts'), 'export const immutable = true\n')
  writeFileSync(join(repoDir, 'tests', 'app.test.ts'), 'import assert from "node:assert/strict"\nassert.equal(1, 1)\n')
  runGit(repoDir, ['add', '.'])
  runGit(repoDir, ['commit', '-m', 'initial baseline'])
  const baseCommit = runGit(repoDir, ['rev-parse', 'HEAD'])
  execFileSync('git', ['clone', '--bare', repoDir, originDir], { encoding: 'utf8' })
  runGit(repoDir, ['remote', 'add', 'origin', originDir])
  runGit(repoDir, ['fetch', 'origin'])
  return { repoDir, originDir, baseCommit }
}

function makeTaskCard(opts: {
  id: string
  status: 'READY FOR AGENT' | 'BLOCKED'
  dependsOn: string
  writeSet: string
  protectedFiles?: string
  testFile?: string
  title?: string
}): string {
  const prot = opts.protectedFiles ?? '`src/core/*`'
  const testFile = opts.testFile ?? `tests/${opts.id.toLowerCase()}.test.ts`
  return `# Task Plan: ${opts.title ?? opts.id}

ID: ${opts.id}
Status: ${opts.status}
Parent: FEAT-001
Requirements: FR-012
Depends on: ${opts.dependsOn}
Parallel group: None
Parallelization class: Sequential
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/mvp2-wiring
Base revision: 0000000000000000000000000000000000000000
Branch: work/${opts.id.toLowerCase()}
Worktree: wt-${opts.id.toLowerCase()}
Expected write set: ${opts.writeSet}
Protected files/surfaces: ${prot}
Shared contracts: None
Delegation level: D2
Monitoring level: M2
Supervision units: 1
Overnight-safe: No
Integration target/owner: main / Initiator
Human checkpoint: None

## Objective
Deliver ${opts.id}.

## Execution Context
MVP-2 wiring test fixture.

## Implementation Boundary
Stay inside write set.

## Planned Steps
1. Implement ${opts.id}.

## Tests and Evals
- Commands: \`node --test ${testFile}\`
- Test files to add/update: \`${testFile}\`

## Completion Evidence
Tests passing.

## Stop Conditions
Stop on blocker.

## Risks and Escalation
Escalate to Initiator.

## Required Handoff
Execution report.
`
}

function writeTwoDeliverablePlan(
  repoDir: string,
  slug: string,
  baseCommit: string,
  options: { d2Summary?: string; d1Write?: string; d2Write?: string; withGate?: boolean; parallelTwo?: boolean } = {},
) {
  const d1Write = options.d1Write ?? '`src/app.ts`'
  const d2Write = options.d2Write ?? '`src/feature.ts`'
  const d2Summary = options.d2Summary ?? 'Second deliverable implementation'
  const gateCell = options.withGate ? '`GATE-001`' : 'None'
  const d2Deps = options.parallelTwo ? 'None' : options.withGate ? '`GATE-001`' : '`D-001`'

  writeDoc(repoDir, slug, 'intent.md', '# Intent\n\nDeliver MVP-2 wiring cleanly.\n', { expectedSlug: slug })
  writeDoc(repoDir, slug, 'spec.md', '# Spec\n\nRequirements FR-012..FR-015.\n', { expectedSlug: slug })

  const planMd = `# Feature Execution Plan: MVP-2 Wiring

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-012, FR-013, FR-014, FR-015
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/mvp2-wiring
Base revision: ${baseCommit}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | ${gateCell} | First deliverable implementation |
| \`D-002\` | \`TASK-002\` | ${d2Deps} | None | ${d2Summary} |

## Human Checkpoints

${
  options.withGate
    ? `### GATE-001
- Depends on: \`D-001\`
- Evidence: D-001 merged and verified
- Unlocks: \`D-002\`
`
    : 'None.'
}
`
  writeDoc(repoDir, slug, 'plan.md', planMd, { expectedSlug: slug })
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-001.md',
    makeTaskCard({
      id: 'TASK-001',
      status: 'READY FOR AGENT',
      dependsOn: 'None',
      writeSet: d1Write,
      testFile: 'tests/app.test.ts',
    }),
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-002.md',
    makeTaskCard({
      id: 'TASK-002',
      status: options.parallelTwo ? 'READY FOR AGENT' : 'BLOCKED',
      dependsOn: options.parallelTwo ? 'None' : 'TASK-001',
      writeSet: d2Write,
      testFile: 'tests/feature.test.ts',
    }),
    { expectedSlug: slug },
  )
}

async function waiveAndApproveAll(host: Host, initId: string, slug: string, repoDir: string, tag: string) {
  const intentSha = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'intent.md')))
  const specSha = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'spec.md')))
  const planBundleSha = computePlanBundleSha256(repoDir, slug, { expectedSlug: slug })

  const docs: Array<[string, string]> = [
    ['intent.md', intentSha],
    ['spec.md', specSha],
    [PLAN_BUNDLE_DOC_PATH, planBundleSha],
  ]
  let planApproval: any
  for (const [docPath, sha] of docs) {
    await host.command('initiative-waive', {
      id: `ws-${tag}-${docPath}`,
      initiative: initId,
      kind: 'structure',
      target: docPath,
      targetSha256: sha,
      reason: 'fixture structure waiver',
    })
    await host.command('initiative-waive', {
      id: `we-${tag}-${docPath}`,
      initiative: initId,
      kind: 'eval',
      target: docPath,
      targetSha256: sha,
      reason: 'fixture eval waiver',
    })
    const appr = await host.command('initiative-approve', {
      initiative: initId,
      docPath,
      sha256: sha,
    })
    if (docPath === PLAN_BUNDLE_DOC_PATH) planApproval = appr
  }
  return { intentSha, specSha, planBundleSha, planApproval }
}

function makeFakeRemote(opts: {
  repo: string
  account: string
  originDir?: string
  initialBranches?: Record<string, string>
}) {
  const branches = new Map<string, string>(Object.entries(opts.initialBranches ?? {}))
  const pulls = new Map<number, Pull>()
  let nextPr = 1
  const createdBranches: CreatedBranch[] = []
  const closedPrCalls: number[] = []
  const deletedBranches: string[] = []
  let verifyCalls = 0
  let readyCalls = 0

  const remote: Remote = {
    async verify() {
      verifyCalls++
    },
    async head(branch: string) {
      return branches.get(branch) ?? null
    },
    async createBranch(branch: string, baseCommit: string): Promise<CreatedBranch> {
      if (branches.has(branch)) {
        throw Object.assign(Error(`BRANCH_ALREADY_EXISTS: ${branch}`), { code: 'BRANCH_ALREADY_EXISTS' })
      }
      if (opts.originDir) {
        runGit(opts.originDir, ['update-ref', `refs/heads/${branch}`, baseCommit])
      }
      branches.set(branch, baseCommit)
      const rec = { branch, ref: `refs/heads/${branch}`, commit: baseCommit }
      createdBranches.push(rec)
      return rec
    },
    async push(ref: Ref, commit: string) {
      branches.set(ref.branch, commit)
      for (const p of pulls.values()) {
        if (p.branch === ref.branch && !p.closedAt && !p.merged) {
          p.commit = commit
        }
      }
    },
    async lookup(ref: Ref) {
      return [...pulls.values()].filter((p) => p.branch === ref.branch && p.base === ref.base)
    },
    async read(number: number) {
      const p = pulls.get(number)
      if (!p) throw Error(`PR #${number} not found`)
      return p
    },
    async create(ref: Ref, title: string, body: string, draft: boolean): Promise<Pull> {
      const headCommit = branches.get(ref.branch) ?? runGit(ref.directory, ['rev-parse', 'HEAD'])
      const p: Pull = {
        number: nextPr++,
        repo: opts.repo,
        headRepo: opts.repo,
        author: opts.account,
        branch: ref.branch,
        base: ref.base,
        commit: headCommit,
        title,
        body,
        draft,
        closedAt: null,
        merged: false,
      }
      pulls.set(p.number, p)
      return p
    },
    async edit(number: number, title: string, body: string) {
      const p = pulls.get(number)
      if (p) {
        p.title = title
        p.body = body
      }
    },
    async ready(number: number) {
      readyCalls++
      const p = pulls.get(number)
      if (p) p.draft = false
    },
  }
  return { remote, branches, pulls, createdBranches, closedPrCalls, deletedBranches, getVerifyCalls: () => verifyCalls, getReadyCalls: () => readyCalls }
}

function bindActiveWorkerTurn(host: Host, ticketId: string, workspace: Workspace) {
  const ticket = host.domain.store.tickets.get(ticketId)!
  const assignmentId = ticket.assignments.at(-1)!.id
  if (ticket.assignments.at(-1)!.state === 'pending') {
    host.domain.engine.assignmentStarted(ticketId, assignmentId)
  }
  const threadId = `thread-${ticketId}`
  const turnId = `turn-${ticketId}`
  host.domain.db
    .prepare('INSERT OR REPLACE INTO host_sessions VALUES(?,?,?,?)')
    .run(ticketId, threadId, 'test-model', 'runtime')
  host.domain.db
    .prepare("INSERT OR REPLACE INTO host_turns(id,owner,assignment,ids,text,turn,state,thread) VALUES(?,?,?,?,?,?,?,?)")
    .run(`call-${ticketId}`, ticketId, assignmentId, '[]', 'work', turnId, 'active', threadId)
  ;(host as any).live.set(ticketId, {
    session: { threadId, model: 'test-model', interrupt: async () => {}, close: async () => {} },
    workspace,
  })
  return {
    assignmentId,
    threadId,
    turnId,
    ctx: (tool: string, callId: string): ToolContext => ({
      role: 'worker',
      ticketId,
      assignmentId,
      threadId,
      turnId,
      callId,
      tool,
    }),
  }
}

async function waitUntil(fn: () => boolean | Promise<boolean>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('Timed out waiting for condition')
}

test('MVP-2 wiring: Verifier gates deliver(draft:false) and ready(), DIRTY_WORKTREE fails closed, pass wakes Builder, waiver works, standalone Main tickets unaffected', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp2-ver-')))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir, originDir, baseCommit } = setupRepoWithOrigin(root)
  const fakeGh = makeFakeRemote({
    repo: 'org/mvp2-wiring',
    account: 'bot-acct',
    originDir,
    initialBranches: { main: baseCommit },
  })
  const ghCfgDir = join(root, 'gh-cfg')
  mkdirSync(ghCfgDir, { recursive: true, mode: 0o700 })

  let stage1Calls = 0
  let stage2Calls = 0
  const stage1Runner: Stage1VerificationRunner = async (req) => {
    stage1Calls++
    return {
      status: 'pass',
      observedHead: req.verifiedCommit,
      changedFiles: ['tests/app.test.ts'],
      commandsRun: ['node --test tests/app.test.ts'],
      summary: 'Outer-loop tests passed in isolated container',
      addedTestFiles: ['tests/app.test.ts'],
    }
  }
  const stage2Runner: Stage2CheckRunner = {
    openColdSession: async ({ runId }) => {
      stage2Calls++
      return {
        threadId: `cold-check-${runId}-${stage2Calls}`,
        model: 'check-model',
        runTurn: async () => ({
          status: 'completed',
          submission: {
            verdict: 'pass',
            blockers: [],
            driftItems: [],
            whatWasNotChecked: 'None',
          },
        }),
        close: async () => {},
      }
    },
  }

  const config: Config = {
    actor: 'me',
    repository: 'org/mvp2-wiring',
    repoDir,
    provider: 'openai',
    codex: '/unused',
    modelKeyEnv: 'MVP2_TEST_KEY',
    image: 'unused:fixture',
    prepare: { kind: 'git', baseBranch: 'main' },
    github: { repo: 'org/mvp2-wiring', account: 'bot-acct', gh: process.execPath, configDir: ghCfgDir },
  }
  const host = new Host(config, stateDir, {
    remote: fakeGh.remote,
    verifierStage1Runner: stage1Runner,
    verifierStage2Runner: stage2Runner,
  })
  t.after(() => host.close())
  host.domain.db.prepare("INSERT OR REPLACE INTO host_settings VALUES('allow-write','yes')").run()

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Verifier Gate', slug: 'verifier-gate' })
  writeTwoDeliverablePlan(repoDir, 'verifier-gate', baseCommit)
  const { planApproval } = await waiveAndApproveAll(host, init.id, 'verifier-gate', repoDir, 'v1')
  const spawned: any = await host.command('initiative-spawn', {
    id: 'sp-ver-1',
    initiative: init.id,
    approvalId: planApproval.approval.id,
    deliverables: [{ deliverableId: 'D-001', selected: true }],
  })
  const ticketId: string = spawned.tickets[0].ticketId

  // Prepare real git workspace for derived ticket & bind active turn
  const ws = await prepareTicket({ ticketId, repoDir, stateDir, prepare: { kind: 'git', baseBranch: 'main' } })
  const worker = bindActiveWorkerTurn(host, ticketId, ws)

  // 1. Dirty worktree -> orchestrator_request_verify MUST fail closed with DIRTY_WORKTREE
  writeFileSync(join(ws.directory, 'src', 'app.ts'), 'export const version = 2 // uncommitted\n')
  await assert.rejects(
    host.tools.call(worker.ctx('orchestrator_request_verify', 'rv-dirty'), {}),
    /DIRTY_WORKTREE/,
  )

  // Commit cleanly and record inner-loop passing test on current tree
  runGit(ws.directory, ['add', 'src/app.ts'])
  runGit(ws.directory, ['commit', '-m', 'feat: bump version to 2'])
  const headCommit = runGit(ws.directory, ['rev-parse', 'HEAD'])
  const headTree = runGit(ws.directory, ['rev-parse', 'HEAD^{tree}'])

  // 2. Push & create DRAFT PR are allowed BEFORE verification
  await host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-push-1'), { operation: 'push', commit: headCommit })
  const draftPr: any = await host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-draft-1'), {
    operation: 'create',
    title: 'D-001 draft PR',
    body: 'WIP',
    draft: true,
    commit: headCommit,
  })
  assert.equal(draftPr.pr, 1)

  // 3. Before Verifier passes: orchestrator_deliver(draft: false) AND orchestrator_report(state: 'ready') BOTH reject with VERIFICATION_REQUIRED!
  await assert.rejects(
    host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-ready-blocked'), {
      operation: 'update',
      pr: 1,
      title: 'D-001 ready PR',
      body: 'Ready',
      draft: false,
      commit: headCommit,
    }),
    /VERIFICATION_REQUIRED/,
  )
  await assert.rejects(
    host.tools.call(worker.ctx('orchestrator_report', 'rep-ready-blocked'), {
      state: 'ready',
      summary: 'Done',
      pr: 1,
    }),
    /VERIFICATION_REQUIRED/,
  )
  assert.equal(fakeGh.getReadyCalls(), 0)

  // 4. Call orchestrator_request_verify() on clean worktree -> enqueues async without blocking & wakes Builder upon pass!
  const reqRes: any = await host.tools.call(worker.ctx('orchestrator_request_verify', 'rv-clean-1'), {
    summary: 'Ready for independent verification',
  })
  assert.equal(reqRes.ok, true)
  assert.ok(typeof reqRes.runId === 'string' && reqRes.runId.startsWith('vrun-'))
  assert.equal(reqRes.commit, headCommit)
  assert.equal(reqRes.tree, headTree)

  await waitUntil(() => {
    const tState = host.domain.store.tickets.get(ticketId)
    return Boolean(tState?.inputs.some((i) => i.kind === 'note' && i.text.includes('"kind":"verifier-result"')))
  })
  assert.equal(stage1Calls, 1)
  assert.equal(stage2Calls, 1)

  // Passive status read returns full two-stage records & gate.allowed === true
  const statusView: any = await host.command('ticket-verify', { ticket: ticketId, action: 'status' })
  assert.equal(statusView.ok, true)
  assert.equal(statusView.latest.stage, 'check')
  assert.equal(statusView.latest.verdict, 'pass')
  assert.equal(statusView.gate.allowed, true)
  assert.equal(statusView.gate.reason, 'verified')

  // workbench-view, initiative-show, and trace expose Verifier details & 7-role latency/tokens
  const wb: any = await host.command('workbench-view', { repo: 'org/mvp2-wiring' })
  assert.ok(wb.latencyByRole && 'verifier-check' in wb.latencyByRole && 'researcher' in wb.latencyByRole)
  const wbTicket = wb.tickets.find((x: any) => x.id === ticketId)
  assert.equal(wbTicket.verification.verdict, 'pass')
  assert.equal(wbTicket.verification.stage, 'check')
  assert.equal(wbTicket.revisionId, 'rev-1')

  const traceTicket: any = await host.command('trace', { ticket: ticketId })
  assert.equal(traceTicket.tickets[0].verification.verdict, 'pass')
  assert.equal(traceTicket.tickets[0].reworkRounds, 0)

  // Record inner-loop passing test on current tree so Host.ready() passes after Verifier passes
  host.domain.db
    .prepare(
      `INSERT INTO worker_test(id,ticketId,assignmentId,command,"commit",dirty,image,startedAt,endedAt,status,exitCode,feedback)
       VALUES('t-pass-1',?,?, 'npm test', ?, 0, 'img', 1, 2, 'passed', 0, 'delivered')`,
    )
    .run(ticketId, worker.assignmentId, headCommit)
  host.domain.db.prepare('INSERT INTO host_test_tree VALUES(?,?,?)').run('t-pass-1', ticketId, headTree)

  // 5. Now promote PR (draft: false) & report ready -> BOTH SUCCEED!
  const promoted: any = await host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-ready-ok'), {
    operation: 'update',
    pr: 1,
    title: 'D-001 ready PR',
    body: 'Verified',
    draft: false,
    commit: headCommit,
  })
  assert.equal(promoted.pr, 1)
  assert.equal(fakeGh.pulls.get(1)?.draft, false)
  const readyRes: any = await host.tools.call(worker.ctx('orchestrator_report', 'rep-ready-ok'), {
    state: 'ready',
    summary: 'Verified and ready',
    pr: 1,
  })
  assert.equal(readyRes.state, 'ready')

  // 6. New commit invalidates prior verification -> VERIFICATION_REQUIRED until human waiver!
  writeFileSync(join(ws.directory, 'src', 'app.ts'), 'export const version = 3\n')
  runGit(ws.directory, ['add', 'src/app.ts'])
  runGit(ws.directory, ['commit', '-m', 'chore: bump to 3'])
  const headCommit3 = runGit(ws.directory, ['rev-parse', 'HEAD'])
  await host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-push-3'), { operation: 'push', commit: headCommit3 })
  await assert.rejects(
    host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-ready-stale'), {
      operation: 'update',
      pr: 1,
      title: 'D-001 v3',
      body: 'v3',
      draft: false,
      commit: headCommit3,
    }),
    /VERIFICATION_REQUIRED/,
  )

  const waivePayload = {
    ticket: ticketId,
    action: 'waive',
    id: 'waive-ver-3',
    reason: 'Trivial version bump manually inspected by initiator',
  }
  const waiveRes: any = await host.command('ticket-verify', waivePayload)
  assert.equal(waiveRes.ok, true)
  assert.equal(waiveRes.verification.verdict, 'waived')
  // Idempotent replay + IDEMPOTENCY_CONFLICT check
  assert.deepEqual(await host.command('ticket-verify', waivePayload), waiveRes)
  await assert.rejects(
    host.command('ticket-verify', { ...waivePayload, reason: 'Altered reason' }),
    /IDEMPOTENCY_CONFLICT/,
  )

  const promotedAfterWaive: any = await host.tools.call(worker.ctx('orchestrator_deliver', 'dlv-ready-waived'), {
    operation: 'update',
    pr: 1,
    title: 'D-001 v3 waived',
    body: 'Waived',
    draft: false,
    commit: headCommit3,
  })
  assert.equal(promotedAfterWaive.pr, 1)

  // 7. Standalone Main ticket (non-initiative) MUST remain 100% unaffected by the Verifier gate!
  const soloTrig = {
    ...terminalTrigger('main-solo-1', 'Fix typo directly', 'me'),
    threads: [{ source: 'terminal' as const, id: 'solo-thread' }],
  }
  host.domain.engine.receive(soloTrig)
  host.domain.engine.evaluateDue()
  const evalId = host.domain.engine.candidate('main-solo-1')!.evalId
  const soloTicketId = host.domain.engine.decide('main-solo-1', {
    kind: 'accept',
    evalId,
    title: 'Solo typo fix',
    scope: 'Fix typo',
    reason: 'Direct standalone request',
  }).ticketId!
  const soloWs = await prepareTicket({ ticketId: soloTicketId, repoDir, stateDir, prepare: { kind: 'git', baseBranch: 'main' } })
  const soloWorker = bindActiveWorkerTurn(host, soloTicketId, soloWs)
  writeFileSync(join(soloWs.directory, 'src', 'app.ts'), 'export const version = 99\n')
  runGit(soloWs.directory, ['add', 'src/app.ts'])
  runGit(soloWs.directory, ['commit', '-m', 'fix: solo typo'])
  const soloCommit = runGit(soloWs.directory, ['rev-parse', 'HEAD'])
  const soloTree = runGit(soloWs.directory, ['rev-parse', 'HEAD^{tree}'])
  await host.tools.call(soloWorker.ctx('orchestrator_deliver', 'solo-push'), { operation: 'push', commit: soloCommit })
  const soloPr: any = await host.tools.call(soloWorker.ctx('orchestrator_deliver', 'solo-pr-ready'), {
    operation: 'create',
    title: 'Solo non-draft PR without Verifier',
    body: 'Standalone',
    draft: false,
    commit: soloCommit,
  })
  assert.equal(soloPr.pr, 2)
  assert.equal(fakeGh.pulls.get(2)?.draft, false)
  host.domain.db
    .prepare(
      `INSERT INTO worker_test(id,ticketId,assignmentId,command,"commit",dirty,image,startedAt,endedAt,status,exitCode,feedback)
       VALUES('t-solo-pass',?,?, 'npm test', ?, 0, 'img', 1, 2, 'passed', 0, 'delivered')`,
    )
    .run(soloTicketId, soloWorker.assignmentId, soloCommit)
  host.domain.db.prepare('INSERT INTO host_test_tree VALUES(?,?,?)').run('t-solo-pass', soloTicketId, soloTree)
  const soloReady: any = await host.tools.call(soloWorker.ctx('orchestrator_report', 'solo-ready'), {
    state: 'ready',
    pr: 2,
    summary: 'Standalone ready without Verifier',
  })
  assert.equal(soloReady.state, 'ready')
})

test('MVP-2 wiring: Verifier fail-rework <=2 fuse, manual pause preemption, protectedFiles immediate fail-drift, and independent auxiliary concurrency pools', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp2-fuse-')))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir, baseCommit } = setupRepoWithOrigin(root)
  let s1Called = 0
  let s2Mode: 'fail-rework' | 'pass' = 'fail-rework'
  let verifierActiveObservedWhileWorkersFull = 0

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/mvp2-wiring',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'MVP2_TEST_KEY',
      image: 'unused:fixture',
      prepare: { kind: 'git', baseBranch: 'main' },
    },
    stateDir,
    {
      verifierStage1Runner: async (req) => {
        s1Called++
        verifierActiveObservedWhileWorkersFull = host.verifier.activeCount()
        return {
          status: 'pass',
          observedHead: req.verifiedCommit,
          changedFiles: [],
          commandsRun: ['npm test'],
          summary: 's1 ok',
        }
      },
      verifierStage2Runner: {
        openColdSession: async ({ runId }) => ({
          threadId: `cold-fuse-${runId}-${Date.now()}-${Math.random()}`,
          model: 'check-m',
          runTurn: async () => ({
            status: 'completed',
            submission: {
              verdict: s2Mode,
              blockers: s2Mode === 'fail-rework' ? [{ severity: 'BLOCKER', summary: 'Missing edge case check' }] : [],
              driftItems: [],
              whatWasNotChecked: 'None',
            },
          }),
          close: async () => {},
        }),
      },
    },
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Fuse Test', slug: 'fuse-test' })
  writeTwoDeliverablePlan(repoDir, 'fuse-test', baseCommit, { parallelTwo: true })
  const { planApproval } = await waiveAndApproveAll(host, init.id, 'fuse-test', repoDir, 'fuse')
  const spawned: any = await host.command('initiative-spawn', {
    id: 'sp-fuse-1',
    initiative: init.id,
    approvalId: planApproval.approval.id,
    deliverables: [
      { deliverableId: 'D-001', selected: true },
      { deliverableId: 'D-002', selected: true },
    ],
  })
  const t1Id: string = spawned.tickets.find((x: any) => x.deliverableId === 'D-001').ticketId
  const t2Id: string = spawned.tickets.find((x: any) => x.deliverableId === 'D-002').ticketId

  // Fill ALL 4 coding Worker slots (3 standard + 1 human) so coding capacity is 100% saturated!
  for (let i = 1; i <= 4; i++) {
    host.domain.engine.receive({
      ...terminalTrigger(`sat-${i}`, `sat task ${i}`, 'me'),
      threads: [{ source: 'terminal', id: `sat-${i}` }],
    })
    host.domain.engine.evaluateDue()
    const tid = host.domain.engine.decide(`sat-${i}`, {
      kind: 'accept',
      title: `Sat ${i}`,
      scope: `Sat ${i}`,
      reason: 'saturate',
      evalId: host.domain.engine.candidate(`sat-${i}`)!.evalId,
    }).ticketId!
    const aid = host.domain.store.tickets.get(tid)!.assignments[0].id
    if (i === 4) host.domain.engine.assignmentStarted(tid, aid)
    assert.equal(host.supervision.reserve(tid, aid, i === 4 ? 'human' : 'start'), true)
    host.supervision.turnStarted(tid, aid, `sat-turn-${i}`)
  }
  assert.equal(host.supervision.occupied(), 4)

  const ws1 = await prepareTicket({ ticketId: t1Id, repoDir, stateDir, prepare: { kind: 'git', baseBranch: 'main' } })
  writeFileSync(join(ws1.directory, 'src', 'app.ts'), 'export const version = 10\n')
  runGit(ws1.directory, ['add', 'src/app.ts'])
  runGit(ws1.directory, ['commit', '-m', 'attempt 1'])
  const c1 = runGit(ws1.directory, ['rev-parse', 'HEAD'])
  assert.ok(c1)

  // Round 1 fail-rework runs cleanly even with 4/4 coding Worker slots full!
  const r1: any = await host.command('ticket-verify', { ticket: t1Id, action: 'run', id: 'v-r1', wait: true })
  assert.equal(r1.result.action, 'auto_rework')
  assert.equal(r1.result.reworkRound, 1)
  assert.equal(verifierActiveObservedWhileWorkersFull, 1)
  assert.equal(host.supervision.occupied(), 4)
  assert.ok(host.domain.store.tickets.get(t1Id)!.inputs.some((i) => i.kind === 'note' && i.text.includes('"round":1')))

  // Manual human pause 100% preempts automatic rework on Round 2!
  await host.command('pause', { ticket: t1Id })
  assert.equal(host.supervision.pauseCause(t1Id), 'manual')
  const inputsBeforePausedRework = host.domain.store.tickets.get(t1Id)!.inputs.length
  const r2: any = await host.command('ticket-verify', { ticket: t1Id, action: 'run', id: 'v-r2', wait: true })
  assert.equal(r2.result.action, 'paused_preempted')
  assert.equal(r2.result.autoRework, false)
  assert.equal(r2.result.reworkRound, 2)
  assert.equal(host.domain.store.tickets.get(t1Id)!.inputs.length, inputsBeforePausedRework)
  assert.equal(host.supervision.pauseCause(t1Id), 'manual')

  // Resume ticket -> Round 3 trips the <=2 rework fuse -> ticket becomes blocked & paused!
  await host.command('resume', { ticket: t1Id })
  const r3: any = await host.command('ticket-verify', { ticket: t1Id, action: 'run', id: 'v-r3', wait: true })
  assert.equal(r3.result.action, 'fuse_tripped')
  assert.equal(r3.result.autoRework, false)
  assert.equal(host.supervision.isPaused(t1Id), true)
  assert.equal(host.domain.store.tickets.get(t1Id)!.assignments.at(-1)?.report?.state, 'blocked')

  // Ticket 2 touches protected file `src/core/protected.ts` -> immediate fail-drift, ZERO Stage 1/2 calls, ZERO auto-rework!
  const ws2 = await prepareTicket({ ticketId: t2Id, repoDir, stateDir, prepare: { kind: 'git', baseBranch: 'main' } })
  writeFileSync(join(ws2.directory, 'src', 'core', 'protected.ts'), 'export const immutable = false // violation\n')
  runGit(ws2.directory, ['add', 'src/core/protected.ts'])
  runGit(ws2.directory, ['commit', '-m', 'bad: touch protected file'])
  const s1BeforeProtected = s1Called
  const rProt: any = await host.command('ticket-verify', { ticket: t2Id, action: 'run', id: 'v-prot', wait: true })
  assert.equal(rProt.result.stage, 'protected_diff')
  assert.equal(rProt.result.verdict, 'fail-drift')
  assert.equal(rProt.result.action, 'escalate_human')
  assert.equal(rProt.result.autoRework, false)
  assert.equal(s1Called, s1BeforeProtected)
  assert.equal(host.supervision.isPaused(t2Id), true)
  assert.equal(host.domain.store.tickets.get(t2Id)!.assignments.at(-1)?.report?.state, 'blocked')
})

test('MVP-2 wiring: revisions freeze/cancel/restore/approve and explicit ticket supersede without closing remote PR + prior-attempt/patch.diff', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp2-rev-')))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir, originDir, baseCommit } = setupRepoWithOrigin(root)
  const fakeGh = makeFakeRemote({
    repo: 'org/mvp2-wiring',
    account: 'bot-acct',
    originDir,
    initialBranches: { main: baseCommit },
  })
  const ghCfgDir = join(root, 'gh-cfg')
  mkdirSync(ghCfgDir, { recursive: true, mode: 0o700 })

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/mvp2-wiring',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'MVP2_REV_SECRET',
      image: 'unused:fixture',
      prepare: { kind: 'git', baseBranch: 'main' },
      github: { repo: 'org/mvp2-wiring', account: 'bot-acct', gh: process.execPath, configDir: ghCfgDir },
    },
    stateDir,
    { remote: fakeGh.remote },
  )
  t.after(() => host.close())
  const prevSecret = process.env.MVP2_REV_SECRET
  process.env.MVP2_REV_SECRET = 'sk-rev-super-secret-value-123456'
  t.after(() => {
    if (prevSecret === undefined) delete process.env.MVP2_REV_SECRET
    else process.env.MVP2_REV_SECRET = prevSecret
  })

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Rev Flow', slug: 'rev-flow' })
  writeTwoDeliverablePlan(repoDir, 'rev-flow', baseCommit)
  const { planApproval } = await waiveAndApproveAll(host, init.id, 'rev-flow', repoDir, 'rev1')
  const spawnRes: any = await host.command('initiative-spawn', {
    id: 'sp-rev-1',
    initiative: init.id,
    approvalId: planApproval.approval.id,
    deliverables: [
      { deliverableId: 'D-001', selected: true },
      { deliverableId: 'D-002', selected: true },
    ],
  })
  assert.equal(spawnRes.handoffRevision, 'rev-1')
  const d1TicketId: string = spawnRes.tickets[0].ticketId

  // Bind an active Design turn for RoleHandlers testing
  const dThread = 'd-thread-rev'
  const dTurn = 'd-turn-rev'
  const dAssign = 'd-assign-rev'
  store.bindThread(init.id, { threadId: dThread, model: 'design-m' })
  store.enqueueTurn({ id: dAssign, initiativeId: init.id, text: 'revise' })
  store.updateTurn(dAssign, { state: 'active', turn: dTurn })
  const designCtx = (callId: string): ToolContext => ({
    role: 'design',
    initiativeId: init.id,
    assignmentId: dAssign,
    threadId: dThread,
    turnId: dTurn,
    callId,
    tool: 'initiative_write_doc',
  })

  const specPath = join(repoDir, 'docs', 'initiatives', 'rev-flow', 'spec.md')
  const rev1SpecBytes = readFileSync(specPath, 'utf8')
  const receiptsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()!.n)

  // 1. Without active draft revision, executing -> spec MUST still reject with zero bytes written & zero receipts!
  await assert.rejects(
    host.tools.call(designCtx('no-draft-1'), { filename: 'spec.md', content: '# Mutated\n', stage: 'spec' }),
    /Illegal initiative stage transition: executing -> spec/,
  )
  assert.equal(readFileSync(specPath, 'utf8'), rev1SpecBytes)
  assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()!.n), receiptsBefore)

  // 2. Create draft rev-2 -> freezes rev-1 pending unlocks; idempotent replay + conflict check
  const createPayload = { id: 'rev-create-2', initiative: init.id, draftStage: 'spec', reason: 'Add v2 contract' }
  const createdRev: any = await host.command('initiative-revision-create', createPayload)
  assert.equal(createdRev.ok, true)
  assert.equal(createdRev.revision.revisionId, 'rev-2')
  assert.equal(createdRev.revision.status, 'draft')
  assert.equal(createdRev.downstreamFrozen, true)
  assert.deepEqual(await host.command('initiative-revision-create', createPayload), createdRev)
  await assert.rejects(
    host.command('initiative-revision-create', { ...createPayload, reason: 'Changed reason' }),
    /IDEMPOTENCY_CONFLICT/,
  )

  // 3. While rev-2 draft is open: D-001 merges, but D-002 MUST remain frozen (NOT unlocked)!
  host.domain.engine.bindThread(d1TicketId, { source: 'github', id: 'org/mvp2-wiring/pull/10' }, true)
  host.domain.engine.threadClosed({ source: 'github', id: 'org/mvp2-wiring/pull/10' }, 'merged', new Date().toISOString())
  const frozenProg = (host as any).deliverables.reconcileInitiative(init.id)
  assert.equal(frozenProg.downstreamFrozen, true)
  assert.deepEqual(frozenProg.unlockedDeliverables, [])
  assert.equal(store.getDeliverableByKey(init.id, 'D-001', 'rev-1')?.status, 'merged')
  assert.equal(store.getDeliverableByKey(init.id, 'D-002', 'rev-1')?.status, 'waiting_dependency')

  // 4. With active draft rev-2: Design CAN write spec.md (stage: 'spec') & draft-only doc, while illegal stage 'discovery' fails closed before write!
  await assert.rejects(
    host.tools.call(designCtx('bad-draft-stage'), { filename: 'spec.md', content: '# Bad\n', stage: 'discovery' }),
    /ILLEGAL_DRAFT_STAGE_TRANSITION/,
  )
  assert.equal(readFileSync(specPath, 'utf8'), rev1SpecBytes)

  const writeOk: any = await host.tools.call(designCtx('draft-write-1'), {
    filename: 'spec.md',
    content: '# Draft Rev-2 Spec\n\nUpdated requirements.\n',
    stage: 'spec',
  })
  assert.equal(writeOk.ok, true)
  assert.equal(writeOk.draftRevisionId, 'rev-2')
  assert.equal(writeOk.draftStage, 'spec')
  assert.equal(store.get(init.id)?.stage, 'executing')
  await host.tools.call(designCtx('draft-write-extra'), {
    filename: 'plans/draft-only.md',
    content: '# Draft only\n',
    stage: 'plan',
  })
  assert.equal(existsSync(join(repoDir, 'docs', 'initiatives', 'rev-flow', 'plans', 'draft-only.md')), true)

  // 5. Cancel draft rev-2 -> atomically restores rev-1 docs byte-for-byte, removes draft-only file, unfreezes & immediately unlocks D-002!
  const cancelRes: any = await host.command('initiative-revision-cancel', {
    id: 'rev-cancel-2',
    initiative: init.id,
    reason: 'Revert draft',
  })
  assert.equal(cancelRes.ok, true)
  assert.equal(cancelRes.cancelledRevision.status, 'cancelled')
  assert.equal(cancelRes.downstreamFrozen, false)
  assert.equal(readFileSync(specPath, 'utf8'), rev1SpecBytes)
  assert.equal(existsSync(join(repoDir, 'docs', 'initiatives', 'rev-flow', 'plans', 'draft-only.md')), false)
  assert.deepEqual(
    cancelRes.unlockedDeliverables.map((u: any) => u.deliverableId),
    ['D-002'],
  )
  const d2OldTicketId = cancelRes.unlockedDeliverables[0].ticketId as string

  // 6. Open a second draft (rev-3, exercising explicit revisionId in freezeHandoffSnapshot after rev-2 cancel!),
  //    revise plan.md, approve rev-3, and verify running D-002 stays immutable on rev-1 while explicit supersede
  //    stops old ticket WITHOUT closing remote PR and writes `/handoff/prior-attempt/patch.diff` (0600)!
  const rev3Draft: any = await host.command('initiative-revision-create', {
    id: 'rev-create-3',
    initiative: init.id,
    draftStage: 'plan',
    reason: 'Revise D-002 scope',
  })
  assert.equal(rev3Draft.revision.revisionId, 'rev-3')

  // Prepare real workspace for running D-002 with a source edit AND a sensitive .env file + secret literal
  const d2Ws = await prepareTicket({ ticketId: d2OldTicketId, repoDir, stateDir, prepare: { kind: 'git', baseBranch: 'main' } })
  writeFileSync(
    join(d2Ws.directory, 'src', 'app.ts'),
    'export const version = 42 // secret=sk-rev-super-secret-value-123456\n',
  )
  writeFileSync(join(d2Ws.directory, '.env'), 'TOP_SECRET=must-not-appear-in-patch\n')
  runGit(d2Ws.directory, ['add', 'src/app.ts', '.env'])
  runGit(d2Ws.directory, ['commit', '-m', 'wip: prior attempt'])
  const oldD2MandateBefore = JSON.stringify(host.domain.store.tickets.get(d2OldTicketId)!.mandate)

  // Update plan.md under rev-3 draft & approve __plan_bundle__
  writeTwoDeliverablePlan(repoDir, 'rev-flow', baseCommit, { d2Summary: 'Second deliverable REVISED in rev-3' })
  const newBundleSha = computePlanBundleSha256(repoDir, 'rev-flow', { expectedSlug: 'rev-flow' })
  await host.command('initiative-waive', {
    id: 'ws-rev3-plan',
    initiative: init.id,
    kind: 'structure',
    target: PLAN_BUNDLE_DOC_PATH,
    targetSha256: newBundleSha,
    reason: 'rev-3 fixture structure waiver',
  })
  await host.command('initiative-waive', {
    id: 'we-rev3-plan',
    initiative: init.id,
    kind: 'eval',
    target: PLAN_BUNDLE_DOC_PATH,
    targetSha256: newBundleSha,
    reason: 'rev-3 fixture eval waiver',
  })
  const apprRev3: any = await host.command('initiative-approve', {
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: newBundleSha,
  })
  assert.equal(apprRev3.ok, true)
  assert.equal(apprRev3.stage, 'executing')
  assert.equal(apprRev3.revisionApproval.approvedRevision.revisionId, 'rev-3')
  assert.equal(apprRev3.revisionApproval.supersededRevision.revisionId, 'rev-1')
  assert.equal(apprRev3.revisionApproval.affectedRunningDeliverables.length, 1)
  assert.equal(apprRev3.revisionApproval.affectedRunningDeliverables[0].ticketId, d2OldTicketId)
  assert.equal(apprRev3.revisionApproval.affectedRunningDeliverables[0].changedInNewRevision, true)
  // Running ticket mandate MUST remain 100% immutable!
  assert.equal(JSON.stringify(host.domain.store.tickets.get(d2OldTicketId)!.mandate), oldD2MandateBefore)

  // Explicitly supersede D-002 old ticket under rev-3!
  const supPayload = {
    id: 'sup-d2-1',
    initiative: init.id,
    ticketId: d2OldTicketId,
    reason: 'Adopt rev-3 revised scope',
  }
  const supRes: any = await host.command('initiative-ticket-supersede', supPayload)
  assert.equal(supRes.ok, true)
  assert.equal(supRes.stopped, true)
  assert.equal(supRes.remotePrClosed, false)
  assert.equal(supRes.remoteBranchDeleted, false)
  assert.equal(supRes.targetRevisionId, 'rev-3')
  assert.equal(supRes.handoffPriorPatch, 'prior-attempt/patch.diff')
  assert.equal(host.domain.store.tickets.get(d2OldTicketId)!.ended?.outcome, 'stopped')
  assert.equal(fakeGh.closedPrCalls.length, 0)
  assert.equal(fakeGh.deletedBranches.length, 0)

  // Idempotent replay + IDEMPOTENCY_CONFLICT check
  assert.deepEqual(await host.command('initiative-ticket-supersede', supPayload), supRes)
  await assert.rejects(
    host.command('initiative-ticket-supersede', { ...supPayload, reason: 'Different reason' }),
    /IDEMPOTENCY_CONFLICT/,
  )

  // Verify `/handoff/prior-attempt/patch.diff` on the replacement ticket is 0600, has src/app.ts diff, stripped .env, redacted secret!
  const newTicket = host.domain.store.tickets.get(supRes.newTicketId)!
  const newRef = ticketHandoffRef(host.domain.store.triggers.get(newTicket.origin.triggerId)?.meta)!
  assert.equal(newRef.revisionId, 'rev-3')
  const newHandoffDir = resolveHandoffDir(stateDir, newRef)
  const newManifest = readHandoffManifest(newHandoffDir)
  assert.equal(newManifest.priorAttemptPatch, 'prior-attempt/patch.diff')
  assert.equal(newManifest.supersededTicketId, d2OldTicketId)
  const patchFile = join(newHandoffDir, 'prior-attempt', 'patch.diff')
  assert.equal(existsSync(patchFile), true)
  assert.equal(statSync(patchFile).mode & 0o777, 0o600)
  const patchText = readFileSync(patchFile, 'utf8')
  assert.ok(patchText.includes('src/app.ts'))
  assert.ok(patchText.includes('[REDACTED]'))
  assert.equal(patchText.includes('sk-rev-super-secret-value-123456'), false)
  assert.equal(patchText.includes('TOP_SECRET'), false)

  // initiative-show & trace surface full revision history & supersession chain
  const show: any = await host.command('initiative-show', { initiative: init.id })
  assert.deepEqual(
    show.revisions.map((r: any) => [r.revisionId, r.status]),
    [
      ['rev-1', 'superseded'],
      ['rev-2', 'cancelled'],
      ['rev-3', 'approved'],
    ],
  )
  const oldTicketRow = show.tickets.find((x: any) => x.ticketId === d2OldTicketId)
  const newTicketRow = show.tickets.find((x: any) => x.ticketId === supRes.newTicketId)
  assert.equal(oldTicketRow.supersededByTicketId, supRes.newTicketId)
  assert.equal(newTicketRow.supersedesTicketId, d2OldTicketId)
})

test('MVP-2 wiring: initiative_research & researcher_exec_readonly (container mode + graceful host_readonly fallback)', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp2-res-')))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir } = setupRepoWithOrigin(root)
  let dockerAvailable = true
  const execCommands: string[] = []

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/mvp2-wiring',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'MVP2_TEST_KEY',
      image: 'unused:fixture',
    },
    stateDir,
    {
      researcherContainerProvider: {
        open: async () => {
          if (!dockerAvailable) {
            throw new ResearchContainerError('DOCKER_UNAVAILABLE', 'Docker daemon not running')
          }
          return {
            available: true,
            container: {
              execReadonly: async (cmd) => {
                execCommands.push(cmd)
                return { exitCode: 0, stdout: 'src/app.ts:1:export const version = 1\n', stderr: '', truncated: false }
              },
              close: async () => {},
            },
          }
        },
      },
      researcherLlmProvider: {
        openSession: async ({ runId, initiativeId, mode, execReadonly }) => ({
          threadId: `res-th-${runId}`,
          model: 'res-model',
          runTurn: async () => {
            if (mode === 'container' && execReadonly) {
              const out = await execReadonly('rg version src/app.ts')
              assert.equal(out.exitCode, 0)
            }
            return {
              status: 'completed',
              submission: {
                summary: `Inspected in ${mode} mode`,
                findings: [{ claim: 'version constant is exported', citations: [{ file: 'src/app.ts', line: 1 }] }],
                openQuestions: [],
                whatWasNotChecked: 'None',
              },
            }
          },
          close: async () => {},
        }),
      },
    },
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Research Test', slug: 'research-test' })
  store.bindThread(init.id, { threadId: 'dt-res', model: 'design-m' })
  store.enqueueTurn({ id: 'da-res', initiativeId: init.id, text: 'research' })
  store.updateTurn('da-res', { state: 'active', turn: 'dturn-res' })

  const dCtx = (callId: string): ToolContext => ({
    role: 'design',
    initiativeId: init.id,
    assignmentId: 'da-res',
    threadId: 'dt-res',
    turnId: 'dturn-res',
    callId,
    tool: 'initiative_research',
  })

  // 1. Container mode
  const rContainer: any = await host.tools.call(dCtx('res-1'), { question: 'Where is version exported?' })
  assert.equal(rContainer.ok, true)
  assert.equal(rContainer.mode, 'container')
  assert.equal(rContainer.degraded, false)
  assert.deepEqual(execCommands, ['rg version src/app.ts'])
  assert.equal(rContainer.evidence.findings[0].citations[0].file, 'src/app.ts')

  // 2. Graceful degradation when Docker is unavailable
  dockerAvailable = false
  const rDegraded: any = await host.tools.call(dCtx('res-2'), { question: 'Fallback check?' })
  assert.equal(rDegraded.ok, true)
  assert.equal(rDegraded.mode, 'host_readonly')
  assert.equal(rDegraded.degraded, true)
  assert.equal(rDegraded.degradeReason, 'DOCKER_UNAVAILABLE')
})

test('MVP-2 wiring: initiative-integration-branch requires grant + confirmation, propagates sourceBranch/baseBranch, and unlocks D-RELEASE closing ticket', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp2-int-')))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir, originDir, baseCommit } = setupRepoWithOrigin(root)
  const fakeGh = makeFakeRemote({
    repo: 'org/mvp2-wiring',
    account: 'bot-acct',
    originDir,
    initialBranches: { main: baseCommit },
  })
  const ghCfgDir = join(root, 'gh-cfg')
  mkdirSync(ghCfgDir, { recursive: true, mode: 0o700 })

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/mvp2-wiring',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'MVP2_TEST_KEY',
      image: 'unused:fixture',
      prepare: { kind: 'git', baseBranch: 'main' },
      github: { repo: 'org/mvp2-wiring', account: 'bot-acct', gh: process.execPath, configDir: ghCfgDir },
    },
    stateDir,
    { remote: fakeGh.remote },
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Int Branch Demo', slug: 'int-demo' })
  writeTwoDeliverablePlan(repoDir, 'int-demo', baseCommit, { withGate: true })
  const { planApproval } = await waiveAndApproveAll(host, init.id, 'int-demo', repoDir, 'int')

  // 1. Without grant -> GRANT_REQUIRED and ZERO remote branch writes!
  await assert.rejects(
    host.command('initiative-integration-branch', {
      id: 'ib-nogrant',
      initiative: init.id,
      action: 'create',
      branch: 'initiative/int-demo',
      confirm: { repository: 'org/mvp2-wiring', account: 'bot-acct', branch: 'initiative/int-demo' },
    }),
    /GRANT_REQUIRED/,
  )
  assert.equal(fakeGh.createdBranches.length, 0)

  // Grant remote writes
  host.domain.db.prepare("INSERT OR REPLACE INTO host_settings VALUES('allow-write','yes')").run()

  // 2. Missing or mismatched confirmation payload -> CONFIRMATION_REQUIRED and ZERO remote branch writes!
  await assert.rejects(
    host.command('initiative-integration-branch', {
      id: 'ib-noconfirm',
      initiative: init.id,
      action: 'create',
      branch: 'initiative/int-demo',
      confirm: { repository: 'org/mvp2-wiring', account: 'wrong-acct', branch: 'initiative/int-demo' },
    }),
    /CONFIRMATION_REQUIRED/,
  )
  assert.equal(fakeGh.createdBranches.length, 0)

  // 3. Valid grant + exact confirmation -> creates remote branch once + idempotent replay + conflict rejection!
  const createIbPayload = {
    id: 'ib-create-1',
    initiative: init.id,
    action: 'create',
    branch: 'initiative/int-demo',
    confirm: { repository: 'org/mvp2-wiring', account: 'bot-acct', branch: 'initiative/int-demo' },
  }
  const ibRes: any = await host.command('initiative-integration-branch', createIbPayload)
  assert.equal(ibRes.ok, true)
  assert.equal(ibRes.integrationBranch, 'initiative/int-demo')
  assert.equal(ibRes.mode, 'created')
  assert.equal(ibRes.createdByHost, true)
  assert.equal(fakeGh.createdBranches.length, 1)
  assert.deepEqual(await host.command('initiative-integration-branch', createIbPayload), ibRes)
  assert.equal(fakeGh.createdBranches.length, 1)
  await assert.rejects(
    host.command('initiative-integration-branch', { ...createIbPayload, branch: 'initiative/other' }),
    /IDEMPOTENCY_CONFLICT/,
  )

  // 4. Spawn Wave 1 -> child D-001 binds sourceBranch & baseBranch = initiative/int-demo
  const spawnRes: any = await host.command('initiative-spawn', {
    id: 'sp-int-1',
    initiative: init.id,
    approvalId: planApproval.approval.id,
    deliverables: [
      { deliverableId: 'D-001', selected: true },
      { deliverableId: 'D-002', selected: true },
    ],
  })
  const d1TicketId: string = spawnRes.tickets[0].ticketId
  const d1Meta = host.domain.store.triggers.get(host.domain.store.tickets.get(d1TicketId)!.origin.triggerId)!.meta
  assert.equal(d1Meta.sourceBranch, 'initiative/int-demo')
  assert.equal(d1Meta.baseBranch, 'initiative/int-demo')
  assert.equal(d1Meta.integrationRole, 'child')

  // Simulate child commits landing on origin/initiative/int-demo (ahead of main!)
  const d1Ws = await prepareTicket({
    ticketId: d1TicketId,
    repoDir,
    stateDir,
    prepare: { kind: 'git', sourceBranch: 'initiative/int-demo', baseBranch: 'initiative/int-demo' },
  })
  assert.equal(d1Ws.sourceBranch, 'initiative/int-demo')
  assert.equal(d1Ws.baseBranch, 'initiative/int-demo')
  writeFileSync(join(d1Ws.directory, 'src', 'app.ts'), 'export const version = 200\n')
  runGit(d1Ws.directory, ['add', 'src/app.ts'])
  runGit(d1Ws.directory, ['commit', '-m', 'feat(D-001): child commit on integration branch'])
  runGit(d1Ws.directory, ['push', originDir, `HEAD:refs/heads/initiative/int-demo`])

  // Merge D-001 & approve GATE-001 -> unlocks D-002 targeting initiative/int-demo
  host.domain.engine.bindThread(d1TicketId, { source: 'github', id: 'org/mvp2-wiring/pull/21' }, true)
  host.domain.engine.threadClosed({ source: 'github', id: 'org/mvp2-wiring/pull/21' }, 'merged', new Date().toISOString())
  const gate1: any = await host.command('initiative-gate-approve', {
    id: 'gate-int-1',
    initiative: init.id,
    gateId: 'GATE-001',
    note: 'D-001 merged to integration branch',
  })
  assert.deepEqual(
    gate1.unlockedDeliverables.map((u: any) => u.deliverableId),
    ['D-002'],
  )
  const d2TicketId: string = gate1.unlockedDeliverables[0].ticketId
  const d2Meta = host.domain.store.triggers.get(host.domain.store.tickets.get(d2TicketId)!.origin.triggerId)!.meta
  assert.equal(d2Meta.sourceBranch, 'initiative/int-demo')
  assert.equal(d2Meta.baseBranch, 'initiative/int-demo')

  // Merge D-002 -> unlocks D-RELEASE closing ticket with sourceBranch='initiative/int-demo', baseBranch='main'!
  // Initiative stays 'executing' until D-RELEASE itself merges!
  host.domain.engine.bindThread(d2TicketId, { source: 'github', id: 'org/mvp2-wiring/pull/22' }, true)
  host.domain.engine.threadClosed({ source: 'github', id: 'org/mvp2-wiring/pull/22' }, 'merged', new Date().toISOString())
  const relProg = (host as any).deliverables.reconcileInitiative(init.id)
  assert.equal(relProg.completed, false)
  assert.equal(store.get(init.id)?.stage, 'executing')
  assert.deepEqual(
    relProg.unlockedDeliverables.map((u: any) => u.deliverableId),
    [INTEGRATION_RELEASE_DELIVERABLE_ID],
  )
  const relTicketId: string = relProg.unlockedDeliverables[0].ticketId
  const relMeta = host.domain.store.triggers.get(host.domain.store.tickets.get(relTicketId)!.origin.triggerId)!.meta
  assert.equal(relMeta.sourceBranch, 'initiative/int-demo')
  assert.equal(relMeta.baseBranch, 'main')
  assert.equal(relMeta.integrationRole, 'release')

  // Verify real prepareTicket cuts ticket/{hash} from origin/initiative/int-demo HEAD while targeting PR baseBranch='main'!
  const integrationHead = runGit(originDir, ['rev-parse', 'refs/heads/initiative/int-demo'])
  const relWs = await prepareTicket({
    ticketId: relTicketId,
    repoDir,
    stateDir,
    prepare: {
      kind: 'git',
      sourceBranch: String(relMeta.sourceBranch),
      baseBranch: String(relMeta.baseBranch),
    },
  })
  assert.equal(relWs.sourceBranch, 'initiative/int-demo')
  assert.equal(relWs.baseBranch, 'main')
  assert.equal(relWs.baseCommit, integrationHead)
  assert.ok(readFileSync(join(relWs.directory, 'src', 'app.ts'), 'utf8').includes('version = 200'))

  // Merge D-RELEASE PR into main -> Initiative completes!
  host.domain.engine.bindThread(relTicketId, { source: 'github', id: 'org/mvp2-wiring/pull/23' }, true)
  host.domain.engine.threadClosed({ source: 'github', id: 'org/mvp2-wiring/pull/23' }, 'merged', new Date().toISOString())
  const finalProg = (host as any).deliverables.reconcileInitiative(init.id)
  assert.equal(finalProg.completed, true)
  assert.equal(store.get(init.id)?.stage, 'completed')

  // Also test attach mode (zero remote writes, checks branch existence)
  const init2 = store.create({ title: 'Attach Test', slug: 'attach-test' })
  await assert.rejects(
    host.command('initiative-integration-branch', {
      id: 'ib-attach-missing',
      initiative: init2.id,
      action: 'attach',
      branch: 'initiative/nonexistent',
      confirm: { repository: 'org/mvp2-wiring', account: 'bot-acct', branch: 'initiative/nonexistent' },
    }),
    /BRANCH_NOT_FOUND/,
  )
  const attachOk: any = await host.command('initiative-integration-branch', {
    id: 'ib-attach-ok',
    initiative: init2.id,
    action: 'attach',
    branch: 'initiative/int-demo',
    confirm: { repository: 'org/mvp2-wiring', account: 'bot-acct', branch: 'initiative/int-demo' },
  })
  assert.equal(attachOk.ok, true)
  assert.equal(attachOk.mode, 'attached')
  assert.equal(attachOk.createdByHost, false)
  assert.equal(fakeGh.createdBranches.length, 1)
})
