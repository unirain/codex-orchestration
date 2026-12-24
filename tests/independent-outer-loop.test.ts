import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import type { ToolContext } from '../src/codex/session.ts'
import { terminalTrigger } from '../src/domain.ts'
import { prepareTicket, type Workspace } from '../src/executor/index.ts'
import { VerificationRuntimeError } from '../src/executor/verification-runtime.ts'
import { instanceDir, loadConfig } from '../src/host/config.ts'
import { INTEGRATION_RELEASE_DELIVERABLE_ID } from '../src/host/deliverable-orchestrator.ts'
import { GitHubBranchError, type CreatedBranch, type Pull, type Ref, type Remote } from '../src/host/github.ts'
import { resolveHandoffDir, ticketHandoffRef } from '../src/host/handoff.ts'
import { computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'
import { defaultVendorSdlcRoot } from '../src/host/sdlc-adapter.ts'
import { privateDir, serve } from '../src/host/server.ts'
import type { Stage1VerificationRunner, Stage2CheckRunner } from '../src/host/verifier.ts'
import { createWebGateway } from '../src/web/gateway.ts'

/**
 * Independent Outer-Loop Black-Box Verification Suite (`independent-test` skill).
 *
 * Derived cold from approved `intent.md`, `spec.md` v0.3, `plan.md` v0.2, and
 * `api-contract-mvp2.md`. Exercises cross-tier edge cases & boundary contracts
 * through real `Host`, `RoleHandlers`, `RevisionManager`, `VerifierOrchestrator`,
 * `DeliverableOrchestrator`, `Delivery`, `prepareTicket`, real local SQLite v6,
 * real local Git bare origin, and real loopback `WebGateway` + built `web/dist` SPA.
 */

const REPO_ROOT = resolve(import.meta.dirname, '..')
const BUILT_WEB_DIST = join(REPO_ROOT, 'web', 'dist')
const VENDOR_SDLC_ROOT = defaultVendorSdlcRoot(REPO_ROOT)
const BASE_REVISION = '073a9af910d561b2c614202ba601a547983a9520'

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=OuterTester', '-c', 'user.email=outer@example.com', '-c', 'commit.gpgsign=false', ...args],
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
  )
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${res.stderr}`)
  }
  return res.stdout.trim()
}

function makeTempRepoWithOrigin(root: string, name = 'repo') {
  const repoDir = join(root, name)
  const originDir = join(root, `${name}-origin.git`)
  mkdirSync(join(repoDir, 'src', 'core'), { recursive: true })
  mkdirSync(join(repoDir, 'tests'), { recursive: true })
  git(repoDir, 'init', '-b', 'main')
  writeFileSync(join(repoDir, 'README.md'), '# Outer-Loop Fixture Repo\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export function calc(x: number) { return x + 1 }\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'other.ts'), 'export const other = 1\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'core', 'protected.ts'), 'export const CORE_INVARIANT = true\n', 'utf8')
  writeFileSync(
    join(repoDir, 'tests', 'app.test.ts'),
    "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { calc } from '../src/app.ts'\ntest('calc', () => assert.equal(calc(1), 2))\n",
    'utf8',
  )
  git(repoDir, 'add', '.')
  git(repoDir, 'commit', '-m', 'baseline')
  git(root, 'clone', '--bare', repoDir, originDir)
  git(repoDir, 'remote', 'add', 'origin', originDir)
  git(repoDir, 'fetch', 'origin')
  git(repoDir, 'branch', '--set-upstream-to=origin/main', 'main')
  return { repoDir, originDir, baseCommit: git(repoDir, 'rev-parse', 'HEAD') }
}

function writeConfig(file: string, repo: string, repoDir: string, ghCfgDir: string, modelKeyEnv: string) {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'initiator',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv,
      provider: 'openai',
      prepare: { kind: 'git', baseBranch: 'main' },
      github: { repo, account: 'bot-acct', gh: process.execPath, configDir: ghCfgDir },
    }),
    { mode: 0o600 },
  )
}

function makeFakeRemote(opts: {
  repo: string
  account: string
  originDir: string
  initialBranches: Record<string, string>
}) {
  const branches = new Map<string, string>(Object.entries(opts.initialBranches))
  const pulls = new Map<number, Pull>()
  const createdBranches: CreatedBranch[] = []
  let nextPr = 1
  let readyCalls = 0
  let editCalls = 0

  const remote: Remote = {
    async verify() {},
    async head(branch: string) {
      return branches.get(branch) ?? null
    },
    async createBranch(branch: string, baseCommit: string): Promise<CreatedBranch> {
      if (branches.has(branch)) {
        throw new GitHubBranchError('BRANCH_ALREADY_EXISTS', `Remote branch already exists: ${branch}`, { branch })
      }
      git(opts.originDir, 'update-ref', `refs/heads/${branch}`, baseCommit)
      branches.set(branch, baseCommit)
      const rec = { branch, ref: `refs/heads/${branch}`, commit: baseCommit }
      createdBranches.push(rec)
      return rec
    },
    async push(ref: Ref, commit: string) {
      git(ref.directory, 'push', opts.originDir, `${commit}:refs/heads/${ref.branch}`)
      branches.set(ref.branch, commit)
      for (const p of pulls.values()) {
        if (p.branch === ref.branch && !p.closedAt && !p.merged) p.commit = commit
      }
    },
    async lookup(ref: Ref) {
      return [...pulls.values()].filter((p) => p.branch === ref.branch && p.base === ref.base)
    },
    async read(number: number) {
      const p = pulls.get(number)
      if (!p) throw new Error(`PR #${number} not found`)
      return p
    },
    async create(ref: Ref, title: string, body: string, draft: boolean): Promise<Pull> {
      const headCommit = branches.get(ref.branch) ?? git(ref.directory, 'rev-parse', 'HEAD')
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
      editCalls++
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

  return {
    remote,
    branches,
    pulls,
    createdBranches,
    getReadyCalls: () => readyCalls,
    getEditCalls: () => editCalls,
  }
}

async function authGateway(url: string, launchToken: string) {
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

async function apiGet(url: string, path: string, auth: { cookie: string; csrfToken: string }) {
  const res = await fetch(url + path, { headers: { cookie: auth.cookie } })
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {
    /* non-json */
  }
  return { status: res.status, text, json }
}

async function apiPost(
  url: string,
  path: string,
  auth: { cookie: string; csrfToken: string },
  body: Record<string, unknown>,
) {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: {
      cookie: auth.cookie,
      'x-csrf-token': auth.csrfToken,
      origin: url,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {
    /* non-json */
  }
  return { status: res.status, text, json }
}

function seedInitiativePlanDocs(opts: {
  repoDir: string
  slug: string
  repository: string
  baseCommit: string
  specText?: string
  deliverables: Array<{
    id: string
    taskId: string
    status: 'READY FOR AGENT' | 'BLOCKED'
    dependsOnDeliverable: string
    dependsOnTask: string
    writeSet: string
    testFile: string
    summary: string
  }>
}) {
  const intent = writeDoc(opts.repoDir, opts.slug, 'intent.md', '# Intent\n\nOuter-loop test intent.\n', {
    expectedSlug: opts.slug,
  })
  const spec = writeDoc(
    opts.repoDir,
    opts.slug,
    'spec.md',
    opts.specText ?? '# Spec\n\nOuter-loop specification.\n',
    { expectedSlug: opts.slug },
  )
  const rows = opts.deliverables.map(
    (d) => `| \`${d.id}\` | \`${d.taskId}\` | ${d.dependsOnDeliverable} | None | ${d.summary} |`,
  )
  writeDoc(
    opts.repoDir,
    opts.slug,
    'plan.md',
    `# Feature Execution Plan: ${opts.slug}

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-012, FR-013, FR-015
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: ${opts.repository}
Base revision: ${opts.baseCommit}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
${rows.join('\n')}

## Human Checkpoints

None.
`,
    { expectedSlug: opts.slug },
  )
  for (const d of opts.deliverables) {
    writeDoc(
      opts.repoDir,
      opts.slug,
      `plans/tasks/${d.taskId}.md`,
      `# Task Plan: ${d.taskId}

ID: ${d.taskId}
Status: ${d.status}
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-015
Depends on: ${d.dependsOnTask}
Parallel group: None
Parallelization class: Sequential
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: ${opts.repository}
Base revision: ${opts.baseCommit}
Branch: work/${d.taskId.toLowerCase()}
Worktree: wt-${d.taskId.toLowerCase()}
Expected write set: ${d.writeSet}
Protected files/surfaces: \`src/core/*\`
Shared contracts: None
Delegation level: D2
Monitoring level: M2
Supervision units: 1
Overnight-safe: No
Integration target/owner: main / Initiator
Human checkpoint: None

## Objective
Implement ${d.taskId}.

## Execution Context
Independent outer-loop verification fixture.

## Implementation Boundary
Only touch expected write set; never modify protected files.

## Planned Steps
1. Deliver ${d.taskId}.

## Tests and Evals
- Commands: \`node --test ${d.testFile}\`
- Test files to add/update: \`${d.testFile}\`

## Completion Evidence
All tests pass.

## Stop Conditions
Stop on drift or violation.

## Risks and Escalation
Escalate to human.

## Required Handoff
Execution report.
`,
      { expectedSlug: opts.slug },
    )
  }
  const bundleSha = computePlanBundleSha256(opts.repoDir, opts.slug, { expectedSlug: opts.slug })
  return { intentSha: intent.sha256, specSha: spec.sha256, bundleSha }
}

async function waiveAndApproveAll(opts: {
  gwUrl: string
  repoKey: string
  repository: string
  initId: string
  auth: { cookie: string; csrfToken: string }
  docs: Array<[string, string]>
  tag: string
}) {
  let planApproval: any = null
  for (const [docPath, sha] of opts.docs) {
    const w1 = await apiPost(opts.gwUrl, `/api/v1/repos/${opts.repoKey}/initiatives/${opts.initId}/waive`, opts.auth, {
      repository: opts.repository,
      id: `ow-str-${opts.tag}-${docPath}`,
      kind: 'structure',
      target: docPath,
      targetSha256: sha,
      reason: 'outer-loop fixture structure waiver',
    })
    assert.equal(w1.status, 200, w1.text)
    const w2 = await apiPost(opts.gwUrl, `/api/v1/repos/${opts.repoKey}/initiatives/${opts.initId}/waive`, opts.auth, {
      repository: opts.repository,
      id: `ow-eval-${opts.tag}-${docPath}`,
      kind: 'eval',
      target: docPath,
      targetSha256: sha,
      reason: 'outer-loop fixture eval waiver',
    })
    assert.equal(w2.status, 200, w2.text)
    const ap = await apiPost(opts.gwUrl, `/api/v1/repos/${opts.repoKey}/initiatives/${opts.initId}/approve`, opts.auth, {
      repository: opts.repository,
      docPath,
      sha256: sha,
    })
    assert.equal(ap.status, 200, ap.text)
    if (docPath === PLAN_BUNDLE_DOC_PATH) planApproval = ap.json
  }
  return planApproval
}

function bindWorker(host: Host, ticketId: string, workspace: Workspace) {
  const ticket = host.domain.store.tickets.get(ticketId)!
  const assignmentId = ticket.assignments.at(-1)!.id
  if (ticket.assignments.at(-1)!.state === 'pending') {
    host.domain.engine.assignmentStarted(ticketId, assignmentId)
  }
  const threadId = `outer-th-${ticketId}`
  const turnId = `outer-turn-${ticketId}`
  host.domain.db
    .prepare('INSERT OR REPLACE INTO host_sessions VALUES(?,?,?,?)')
    .run(ticketId, threadId, 'test-model', 'runtime')
  host.domain.db
    .prepare('INSERT OR REPLACE INTO host_turns(id,owner,assignment,ids,text,turn,state,thread) VALUES(?,?,?,?,?,?,?,?)')
    .run(`outer-call-${ticketId}`, ticketId, assignmentId, '[]', 'work', turnId, 'active', threadId)
  ;(host as any).live.set(ticketId, {
    session: { threadId, model: 'test-model', interrupt: async () => {}, close: async () => {} },
    workspace,
  })
  return {
    assignmentId,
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

function recordInnerTest(host: Host, ticketId: string, assignmentId: string, commit: string, tree: string, id: string) {
  host.domain.db
    .prepare(
      `INSERT INTO worker_test(id,ticketId,assignmentId,command,"commit",dirty,image,startedAt,endedAt,status,exitCode,feedback)
       VALUES(?,?,?,'node --test tests/app.test.ts',?,0,'img',1,2,'passed',0,'delivered')`,
    )
    .run(id, ticketId, assignmentId, commit)
  host.domain.db.prepare('INSERT INTO host_test_tree VALUES(?,?,?)').run(id, ticketId, tree)
}

// ===========================================================================
// Outer-Loop 1: Verification Commit/Tree Staleness, Draft->Non-Draft Update
// Promotion Gate, Waiver Commit-Binding, Dirty Worktree Post-Pass, and
// Standalone Main Ticket Non-Regression (FR-013, AC-009, Must Remain Unchanged)
// ===========================================================================

test(
  'Outer-Loop 1: draft->ready update promotion blocked before verify, commit/tree staleness invalidates both pass & waiver, dirty post-pass rejected, and Main standalone ticket stays unaffected',
  { timeout: 60_000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-outer-1-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const prevState = process.env.ORCH_STATE_ROOT
    const prevKey = process.env.OUTER_LOOP_KEY
    process.env.ORCH_STATE_ROOT = join(root, 'state-root')
    process.env.OUTER_LOOP_KEY = 'sk-outer-loop-1-secret-112233'
    t.after(() => {
      if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
      else process.env.ORCH_STATE_ROOT = prevState
      if (prevKey === undefined) delete process.env.OUTER_LOOP_KEY
      else process.env.OUTER_LOOP_KEY = prevKey
    })

    const { repoDir, originDir, baseCommit } = makeTempRepoWithOrigin(root, 'outer1-repo')
    const ghCfg = join(root, 'gh')
    const cfgDir = join(root, 'cfg')
    mkdirSync(ghCfg, { recursive: true, mode: 0o700 })
    mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
    const cfgFile = join(cfgDir, '01-outer1.json')
    writeConfig(cfgFile, 'org/outer-1', repoDir, ghCfg, 'OUTER_LOOP_KEY')
    const cfg = loadConfig(cfgFile)
    const hostState = instanceDir(cfg)
    privateDir(hostState)

    const fakeGh = makeFakeRemote({ repo: cfg.repository, account: 'bot-acct', originDir, initialBranches: { main: baseCommit } })
    const host = new Host(cfg, hostState, {
      vendorRoot: VENDOR_SDLC_ROOT,
      remote: fakeGh.remote,
      verifierStage1Runner: async (req) => ({
        status: 'pass',
        observedHead: req.verifiedCommit,
        changedFiles: [],
        commandsRun: ['node --test tests/app.test.ts'],
        summary: 'Stage 1 outer check pass',
      }),
      verifierStage2Runner: {
        openColdSession: async ({ runId }) => ({
          threadId: `outer1-cold-${runId}`,
          model: 'check-m',
          runTurn: async () => ({
            status: 'completed',
            submission: { verdict: 'pass', blockers: [], driftItems: [], whatWasNotChecked: 'None' },
          }),
          close: async () => {},
        }),
      },
    })
    host.domain.db.prepare("INSERT OR REPLACE INTO host_settings VALUES('allow-write','yes')").run()
    const stopHost = await serve(hostState, cfg.repository, (a, b) => host.command(a, b))
    const gw = await createWebGateway({ configPath: cfgDir, distDir: BUILT_WEB_DIST, activePollMs: 80, idlePollMs: 150 })
    t.after(async () => {
      await gw.close()
      await stopHost()
      await host.close()
    })

    const auth = await authGateway(gw.url, gw.launchToken)
    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Outer Loop Verify Gate', slug: 'outer-verify', stage: 'plan' })
    const docs = seedInitiativePlanDocs({
      repoDir,
      slug: init.slug,
      repository: cfg.repository,
      baseCommit,
      deliverables: [
        {
          id: 'D-001',
          taskId: 'TASK-001',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/app.ts`',
          testFile: 'tests/app.test.ts',
          summary: 'Verified feature',
        },
      ],
    })
    const planAppr = await waiveAndApproveAll({
      gwUrl: gw.url,
      repoKey: 'org__outer-1',
      repository: cfg.repository,
      initId: init.id,
      auth,
      docs: [
        ['intent.md', docs.intentSha],
        ['spec.md', docs.specSha],
        [PLAN_BUNDLE_DOC_PATH, docs.bundleSha],
      ],
      tag: 'outer1',
    })
    const sp = await apiPost(gw.url, `/api/v1/repos/org__outer-1/initiatives/${init.id}/spawn`, auth, {
      repository: cfg.repository,
      id: 'outer1-spawn',
      approvalId: planAppr.approval.id,
      deliverables: [{ deliverableId: 'D-001', selected: true }],
    })
    assert.equal(sp.status, 200, sp.text)
    const ticketId: string = sp.json.tickets[0].ticketId

    const ws = await prepareTicket({ ticketId, repoDir, stateDir: hostState, prepare: { kind: 'git', baseBranch: 'main' } })
    const worker = bindWorker(host, ticketId, ws)

    // Commit C1
    writeFileSync(join(ws.directory, 'src', 'app.ts'), 'export function calc(x: number) { return x + 2 }\n')
    git(ws.directory, 'add', 'src/app.ts')
    git(ws.directory, 'commit', '-m', 'feat: C1')
    const c1 = git(ws.directory, 'rev-parse', 'HEAD')
    const t1 = git(ws.directory, 'rev-parse', 'HEAD^{tree}')

    // 1. Draft PR creation IS allowed before verification
    await host.tools.call(worker.ctx('orchestrator_deliver', 'c1-push'), { operation: 'push', commit: c1 })
    const draftPr: any = await host.tools.call(worker.ctx('orchestrator_deliver', 'c1-draft'), {
      operation: 'create',
      title: 'WIP C1',
      body: 'Draft body',
      draft: true,
      commit: c1,
    })
    assert.equal(fakeGh.pulls.get(draftPr.pr)?.draft, true)

    // 2. Promoting draft PR via operation:'update', draft:false BEFORE verification MUST fail with VERIFICATION_REQUIRED
    await assert.rejects(
      host.tools.call(worker.ctx('orchestrator_deliver', 'c1-promote-blocked'), {
        operation: 'update',
        pr: draftPr.pr,
        title: 'Ready C1',
        body: 'Promoted body',
        draft: false,
        commit: c1,
      }),
      /VERIFICATION_REQUIRED/,
    )
    assert.equal(fakeGh.pulls.get(draftPr.pr)?.draft, true, 'remote PR must stay draft')
    assert.equal(fakeGh.getReadyCalls(), 0)

    // 3. Pass verification on C1
    const verC1 = await apiPost(gw.url, `/api/v1/repos/org__outer-1/tickets/${ticketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer1-ver-c1',
      action: 'run',
      wait: true,
    })
    assert.equal(verC1.status, 200, verC1.text)
    assert.equal(verC1.json.result.verdict, 'pass')

    // 4. Dirty worktree AFTER passing on C1 -> blocks BOTH promote/ready AND new verify with 409 DIRTY_WORKTREE (0 jobs enqueued)
    const dirtyFile = join(ws.directory, 'untracked-leftover.tmp')
    writeFileSync(dirtyFile, 'dirty\n')
    const jobsBeforeDirty = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_verifier_jobs').get()!.n)
    const dirtyVerify = await apiPost(gw.url, `/api/v1/repos/org__outer-1/tickets/${ticketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer1-ver-dirty',
      action: 'run',
      wait: false,
    })
    assert.equal(dirtyVerify.status, 409)
    assert.equal(dirtyVerify.json.code, 'DIRTY_WORKTREE')
    assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_verifier_jobs').get()!.n), jobsBeforeDirty)
    await assert.rejects(
      host.tools.call(worker.ctx('orchestrator_deliver', 'dirty-promote'), {
        operation: 'update',
        pr: draftPr.pr,
        title: 'Dirty promote',
        body: 'Should fail',
        draft: false,
        commit: c1,
      }),
      /VERIFICATION_REQUIRED/,
    )
    unlinkSync(dirtyFile)

    // 5. New commit C2 invalidates C1's passing verification!
    writeFileSync(join(ws.directory, 'src', 'app.ts'), 'export function calc(x: number) { return x + 3 }\n')
    git(ws.directory, 'add', 'src/app.ts')
    git(ws.directory, 'commit', '-m', 'feat: C2 unverified')
    const c2 = git(ws.directory, 'rev-parse', 'HEAD')
    assert.notEqual(c2, c1)
    await host.tools.call(worker.ctx('orchestrator_deliver', 'c2-push'), { operation: 'push', commit: c2 })
    await assert.rejects(
      host.tools.call(worker.ctx('orchestrator_deliver', 'c2-promote-blocked'), {
        operation: 'update',
        pr: draftPr.pr,
        title: 'Unverified C2',
        body: 'Should fail',
        draft: false,
        commit: c2,
      }),
      /VERIFICATION_REQUIRED/,
    )
    await assert.rejects(
      host.tools.call(worker.ctx('orchestrator_report', 'c2-ready-blocked'), {
        state: 'ready',
        pr: draftPr.pr,
        summary: 'Should fail',
      }),
      /VERIFICATION_REQUIRED/,
    )

    // 6. Explicit human waiver binds strictly to C2 (allowed on C2, invalidated on C3!)
    const waiveC2 = await apiPost(gw.url, `/api/v1/repos/org__outer-1/tickets/${ticketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer1-waive-c2',
      action: 'waive',
      reason: 'Human audited C2 commit explicitly',
    })
    assert.equal(waiveC2.status, 200, waiveC2.text)
    const statusC2 = await apiGet(gw.url, `/api/v1/repos/org__outer-1/tickets/${ticketId}/verify`, auth)
    assert.equal(statusC2.status, 200)
    assert.equal(statusC2.json.gate.allowed, true)
    assert.equal(statusC2.json.gate.reason, 'waived')

    // Make commit C3 -> C2 waiver MUST NOT authorize C3!
    writeFileSync(join(ws.directory, 'src', 'app.ts'), 'export function calc(x: number) { return x + 4 }\n')
    git(ws.directory, 'add', 'src/app.ts')
    git(ws.directory, 'commit', '-m', 'feat: C3 after waiver')
    const c3 = git(ws.directory, 'rev-parse', 'HEAD')
    const t3 = git(ws.directory, 'rev-parse', 'HEAD^{tree}')
    await host.tools.call(worker.ctx('orchestrator_deliver', 'c3-push'), { operation: 'push', commit: c3 })
    await assert.rejects(
      host.tools.call(worker.ctx('orchestrator_deliver', 'c3-promote-blocked'), {
        operation: 'update',
        pr: draftPr.pr,
        title: 'Unverified C3',
        body: 'Waiver on C2 must not authorize C3',
        draft: false,
        commit: c3,
      }),
      /VERIFICATION_REQUIRED/,
    )
    const statusC3 = await apiGet(gw.url, `/api/v1/repos/org__outer-1/tickets/${ticketId}/verify`, auth)
    assert.equal(statusC3.json.gate.allowed, false)
    assert.equal(statusC3.json.gate.reason, 'VERIFICATION_REQUIRED')

    // 7. Verify C3 -> now promote & ready BOTH succeed!
    const verC3 = await apiPost(gw.url, `/api/v1/repos/org__outer-1/tickets/${ticketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer1-ver-c3',
      action: 'run',
      wait: true,
    })
    assert.equal(verC3.status, 200, verC3.text)
    assert.equal(verC3.json.result.verdict, 'pass')
    await host.tools.call(worker.ctx('orchestrator_deliver', 'c3-promote-ok'), {
      operation: 'update',
      pr: draftPr.pr,
      title: 'Verified C3',
      body: 'Ready after C3 verification',
      draft: false,
      commit: c3,
    })
    assert.equal(fakeGh.pulls.get(draftPr.pr)?.draft, false)
    recordInnerTest(host, ticketId, worker.assignmentId, c3, t3, 'outer1-inner-c3')
    const readyRes: any = await host.tools.call(worker.ctx('orchestrator_report', 'c3-ready-ok'), {
      state: 'ready',
      pr: draftPr.pr,
      summary: 'C3 verified and ready',
    })
    assert.equal(readyRes.state, 'ready')

    // 8. Standalone Main-accepted ticket (non-initiative) stays 100% unaffected by VERIFICATION_REQUIRED!
    host.domain.engine.receive({
      ...terminalTrigger('outer1-main-trig', 'Quick standalone typo fix', 'initiator'),
      threads: [{ source: 'terminal' as const, id: 'outer1-solo-thread' }],
    })
    host.domain.engine.evaluateDue()
    const cand = host.domain.engine.candidate('outer1-main-trig')!
    const mainAcc = host.domain.engine.decide('outer1-main-trig', {
      kind: 'accept',
      title: 'Standalone typo fix',
      scope: 'Fix README typo directly via Main',
      reason: 'small quick task',
      evalId: cand.evalId,
    })
    const standaloneId = mainAcc.ticketId!
    const standaloneWs = await prepareTicket({
      ticketId: standaloneId,
      repoDir,
      stateDir: hostState,
      prepare: { kind: 'git', baseBranch: 'main' },
    })
    const standaloneWorker = bindWorker(host, standaloneId, standaloneWs)
    writeFileSync(join(standaloneWs.directory, 'README.md'), '# Outer-Loop Fixture Repo (typo fixed)\n')
    git(standaloneWs.directory, 'add', 'README.md')
    git(standaloneWs.directory, 'commit', '-m', 'docs: typo fix')
    const sc = git(standaloneWs.directory, 'rev-parse', 'HEAD')
    const st = git(standaloneWs.directory, 'rev-parse', 'HEAD^{tree}')
    await host.tools.call(standaloneWorker.ctx('orchestrator_deliver', 'st-push'), { operation: 'push', commit: sc })
    const stPr: any = await host.tools.call(standaloneWorker.ctx('orchestrator_deliver', 'st-pr'), {
      operation: 'create',
      title: 'Standalone PR',
      body: 'No verifier required for standalone Main tickets',
      draft: false,
      commit: sc,
    })
    assert.equal(fakeGh.pulls.get(stPr.pr)?.draft, false)
    recordInnerTest(host, standaloneId, standaloneWorker.assignmentId, sc, st, 'outer1-st-inner')
    const stReady: any = await host.tools.call(standaloneWorker.ctx('orchestrator_report', 'st-ready'), {
      state: 'ready',
      pr: stPr.pr,
      summary: 'Standalone ready',
    })
    assert.equal(stReady.state, 'ready')
    assert.ok(t1)
  },
)

// ===========================================================================
// Outer-Loop 2: Stage/Draft Write Guards (including omitted `stage`),
// Duplicate/Missing Draft Errors, Symlink Escape & Snapshot Tamper Fail-Closed
// on Cancel, Supersede Merged-Ticket Guard & Sensitive Patch Scrubbing, and
// Completed-Stage Write Lock (FR-004, FR-012, BR-005, SEC-002, SEC-005, AC-008)
// ===========================================================================

test(
  'Outer-Loop 2: rev-2 draft write guards (omitted & illegal stage), symlink/corrupt snapshot cancel fail-closed, supersede merged block & sensitive patch redaction, and completed-stage write freeze',
  { timeout: 60_000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-outer-2-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const prevState = process.env.ORCH_STATE_ROOT
    const prevKey = process.env.OUTER_LOOP_KEY2
    process.env.ORCH_STATE_ROOT = join(root, 'state-root')
    process.env.OUTER_LOOP_KEY2 = 'sk-outer-patch-secret-778899'
    t.after(() => {
      if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
      else process.env.ORCH_STATE_ROOT = prevState
      if (prevKey === undefined) delete process.env.OUTER_LOOP_KEY2
      else process.env.OUTER_LOOP_KEY2 = prevKey
    })

    const { repoDir, originDir, baseCommit } = makeTempRepoWithOrigin(root, 'outer2-repo')
    const ghCfg = join(root, 'gh')
    const cfgDir = join(root, 'cfg')
    mkdirSync(ghCfg, { recursive: true, mode: 0o700 })
    mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
    const cfgFile = join(cfgDir, '01-outer2.json')
    writeConfig(cfgFile, 'org/outer-2', repoDir, ghCfg, 'OUTER_LOOP_KEY2')
    const cfg = loadConfig(cfgFile)
    const hostState = instanceDir(cfg)
    privateDir(hostState)

    const fakeGh = makeFakeRemote({ repo: cfg.repository, account: 'bot-acct', originDir, initialBranches: { main: baseCommit } })
    const host = new Host(cfg, hostState, { vendorRoot: VENDOR_SDLC_ROOT, remote: fakeGh.remote })
    const stopHost = await serve(hostState, cfg.repository, (a, b) => host.command(a, b))
    const gw = await createWebGateway({ configPath: cfgDir, distDir: BUILT_WEB_DIST, activePollMs: 80, idlePollMs: 150 })
    t.after(async () => {
      await gw.close()
      await stopHost()
      await host.close()
    })

    const auth = await authGateway(gw.url, gw.launchToken)
    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Outer Revisions Edge', slug: 'outer-rev', stage: 'plan' })
    const docsV1 = seedInitiativePlanDocs({
      repoDir,
      slug: init.slug,
      repository: cfg.repository,
      baseCommit,
      deliverables: [
        {
          id: 'D-001',
          taskId: 'TASK-001',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/app.ts`',
          testFile: 'tests/app.test.ts',
          summary: 'First deliverable',
        },
        {
          id: 'D-002',
          taskId: 'TASK-002',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/other.ts`',
          testFile: 'tests/other.test.ts',
          summary: 'Second deliverable',
        },
      ],
    })
    const planAppr = await waiveAndApproveAll({
      gwUrl: gw.url,
      repoKey: 'org__outer-2',
      repository: cfg.repository,
      initId: init.id,
      auth,
      docs: [
        ['intent.md', docsV1.intentSha],
        ['spec.md', docsV1.specSha],
        [PLAN_BUNDLE_DOC_PATH, docsV1.bundleSha],
      ],
      tag: 'outer2-v1',
    })
    const sp = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/spawn`, auth, {
      repository: cfg.repository,
      id: 'outer2-spawn',
      approvalId: planAppr.approval.id,
      deliverables: [
        { deliverableId: 'D-001', selected: true },
        { deliverableId: 'D-002', selected: true },
      ],
    })
    assert.equal(sp.status, 200, sp.text)
    const d1TicketId: string = sp.json.tickets.find((x: any) => x.deliverableId === 'D-001').ticketId
    const d2TicketId: string = sp.json.tickets.find((x: any) => x.deliverableId === 'D-002').ticketId

    // Bind active Design turn
    store.bindThread(init.id, { threadId: 'd-outer2', model: 'design-m' })
    store.enqueueTurn({ id: 'd-asgn-outer2', initiativeId: init.id, text: 'edit' })
    store.updateTurn('d-asgn-outer2', { state: 'active', turn: 'd-turn-outer2' })
    const dCtx = (callId: string): ToolContext => ({
      role: 'design',
      initiativeId: init.id,
      assignmentId: 'd-asgn-outer2',
      threadId: 'd-outer2',
      turnId: 'd-turn-outer2',
      callId,
      tool: 'initiative_write_doc',
    })

    const specFile = join(repoDir, 'docs', 'initiatives', init.slug, 'spec.md')
    const rev1SpecBytes = readFileSync(specFile)
    const receiptsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()!.n)

    // 1. Executing WITHOUT active draft: omitting `stage` MUST ALSO reject BEFORE writing disk & leave 0 receipts!
    await assert.rejects(
      host.tools.call(dCtx('outer2-nodraft-nostage'), { filename: 'spec.md', content: '# Sneak write without stage\n' }),
      /frozen|executing|draft revision/i,
    )
    assert.deepEqual(readFileSync(specFile), rev1SpecBytes)
    assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()!.n), receiptsBefore)

    // Cancel without active draft -> 409 NO_ACTIVE_DRAFT_REVISION
    const noDraftCancel = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions/cancel`, auth, {
      repository: cfg.repository,
      id: 'outer2-cancel-none',
    })
    assert.equal(noDraftCancel.status, 409)
    assert.equal(noDraftCancel.json.code, 'NO_ACTIVE_DRAFT_REVISION')

    // 2. Create rev-2 draft -> duplicate create returns 409 DRAFT_REVISION_ALREADY_EXISTS
    const rev2 = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions`, auth, {
      repository: cfg.repository,
      id: 'outer2-rev2',
      draftStage: 'spec',
      reason: 'Edge check',
    })
    assert.equal(rev2.status, 200, rev2.text)
    const dupRev = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions`, auth, {
      repository: cfg.repository,
      id: 'outer2-rev2-dup',
      draftStage: 'spec',
      reason: 'Second concurrent draft',
    })
    assert.equal(dupRev.status, 409)
    assert.equal(dupRev.json.code, 'DRAFT_REVISION_ALREADY_EXISTS')

    // Illegal stages ('executing', 'completed', 'discovery') rejected BEFORE touching disk
    for (const badStage of ['executing', 'completed', 'discovery']) {
      await assert.rejects(
        host.tools.call(dCtx(`outer2-bad-${badStage}`), {
          filename: 'spec.md',
          content: `# Bad ${badStage}\n`,
          stage: badStage,
        }),
      )
      assert.deepEqual(readFileSync(specFile), rev1SpecBytes)
    }

    // Writing WITHOUT `stage` during active rev-2 draft IS allowed and tagged with draftRevisionId: 'rev-2'
    const draftOk: any = await host.tools.call(dCtx('outer2-draft-nostage'), {
      filename: 'spec.md',
      content: '# Spec rev-2 draft\n',
    })
    assert.equal(draftOk.ok, true)
    assert.equal(draftOk.draftRevisionId, 'rev-2')

    // 3. Symlink escape in initiative docs dir -> cancel MUST fail closed with 403 SYMLINK_ESCAPE & preserve target!
    const outsideTarget = join(root, 'outside-do-not-delete.txt')
    writeFileSync(outsideTarget, 'KEEP_ME')
    const plantedLink = join(repoDir, 'docs', 'initiatives', init.slug, 'plans', 'evil-link.md')
    symlinkSync(outsideTarget, plantedLink)
    const symCancel = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions/cancel`, auth, {
      repository: cfg.repository,
      id: 'outer2-cancel-sym',
    })
    assert.equal(symCancel.status, 403, symCancel.text)
    assert.equal(symCancel.json.code, 'SYMLINK_ESCAPE')
    assert.equal(readFileSync(outsideTarget, 'utf8'), 'KEEP_ME')
    unlinkSync(plantedLink)

    // 4. Corrupted frozen rev-1 snapshot -> cancel MUST fail closed with 409 SNAPSHOT_CORRUPTED!
    const rev1SnapDir = resolveHandoffDir(hostState, { initiativeId: init.id, revisionId: 'rev-1' })
    const rev1SnapSpec = join(rev1SnapDir, 'spec.md')
    const origSnapSpec = readFileSync(rev1SnapSpec)
    chmodSync(rev1SnapSpec, 0o600)
    writeFileSync(rev1SnapSpec, '# CORRUPTED SNAPSHOT BYTE\n')
    const corruptCancel = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions/cancel`, auth, {
      repository: cfg.repository,
      id: 'outer2-cancel-corrupt',
    })
    assert.equal(corruptCancel.status, 409, corruptCancel.text)
    assert.equal(corruptCancel.json.code, 'SNAPSHOT_CORRUPTED')
    writeFileSync(rev1SnapSpec, origSnapSpec)

    // Now cancel succeeds cleanly and restores rev-1 bytes!
    const cleanCancel = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions/cancel`, auth, {
      repository: cfg.repository,
      id: 'outer2-cancel-ok',
    })
    assert.equal(cleanCancel.status, 200, cleanCancel.text)
    assert.deepEqual(readFileSync(specFile), rev1SpecBytes)

    // 5. Merge D-001 -> supersede on a merged ticket MUST reject with 409 TICKET_ALREADY_MERGED!
    host.domain.engine.bindThread(d1TicketId, { source: 'github', id: `${cfg.repository}/pull/101` }, true)
    host.domain.engine.threadClosed(
      { source: 'github', id: `${cfg.repository}/pull/101` },
      'merged',
      new Date().toISOString(),
    )
    const supersedeMerged = await apiPost(
      gw.url,
      `/api/v1/repos/org__outer-2/initiatives/${init.id}/tickets/${d1TicketId}/supersede`,
      auth,
      {
        repository: cfg.repository,
        id: 'outer2-sup-merged',
        reason: 'Should fail because already merged',
      },
    )
    assert.equal(supersedeMerged.status, 409, supersedeMerged.text)
    assert.equal(supersedeMerged.json.code, 'TICKET_ALREADY_MERGED')

    // 6. Prepare D-002 workspace with normal change + secret literal + sensitive files (.env & certs/server.key),
    //    approve rev-3, and supersede D-002 -> verify prior-attempt/patch.diff strips sensitive files, redacts secret, and is 0600!
    const d2Ws = await prepareTicket({ ticketId: d2TicketId, repoDir, stateDir: hostState, prepare: { kind: 'git', baseBranch: 'main' } })
    bindWorker(host, d2TicketId, d2Ws)
    writeFileSync(
      join(d2Ws.directory, 'src', 'other.ts'),
      `export const other = 2 // leaked=${process.env.OUTER_LOOP_KEY2}\n`,
    )
    mkdirSync(join(d2Ws.directory, 'certs'), { recursive: true })
    writeFileSync(join(d2Ws.directory, '.env'), 'DB_PASSWORD=top-secret-env-value\n')
    writeFileSync(join(d2Ws.directory, 'certs', 'server.key'), '-----BEGIN PRIVATE KEY-----\nTOPSECRETKEY\n')
    git(d2Ws.directory, 'add', '-f', 'src/other.ts', '.env', 'certs/server.key')
    git(d2Ws.directory, 'commit', '-m', 'wip: d2 attempt with secret and sensitive files')

    const rev3 = await apiPost(gw.url, `/api/v1/repos/org__outer-2/initiatives/${init.id}/revisions`, auth, {
      repository: cfg.repository,
      id: 'outer2-rev3',
      draftStage: 'plan',
      reason: 'Update D-002 scope',
    })
    assert.equal(rev3.status, 200, rev3.text)
    const docsV3 = seedInitiativePlanDocs({
      repoDir,
      slug: init.slug,
      repository: cfg.repository,
      baseCommit,
      specText: '# Spec rev-3\nUpdated D-002 contract.\n',
      deliverables: [
        {
          id: 'D-001',
          taskId: 'TASK-001',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/app.ts`',
          testFile: 'tests/app.test.ts',
          summary: 'First deliverable',
        },
        {
          id: 'D-002',
          taskId: 'TASK-002',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/other.ts`',
          testFile: 'tests/other.test.ts',
          summary: 'Second deliverable REVISED in rev-3',
        },
      ],
    })
    await waiveAndApproveAll({
      gwUrl: gw.url,
      repoKey: 'org__outer-2',
      repository: cfg.repository,
      initId: init.id,
      auth,
      docs: [
        ['spec.md', docsV3.specSha],
        [PLAN_BUNDLE_DOC_PATH, docsV3.bundleSha],
      ],
      tag: 'outer2-v3',
    })

    const supRes = await apiPost(
      gw.url,
      `/api/v1/repos/org__outer-2/initiatives/${init.id}/tickets/${d2TicketId}/supersede`,
      auth,
      {
        repository: cfg.repository,
        id: 'outer2-sup-d2',
        reason: 'Replace D-002 with rev-3',
        includePriorPatch: true,
      },
    )
    assert.equal(supRes.status, 200, supRes.text)
    assert.equal(supRes.json.stopped, true)
    assert.equal(supRes.json.remotePrClosed, false)
    assert.equal(supRes.json.remoteBranchDeleted, false)
    assert.equal(supRes.json.handoffPriorPatch, 'prior-attempt/patch.diff')
    const newD2TicketId: string = supRes.json.newTicketId
    const newTrigger = host.domain.store.triggers.get(host.domain.store.tickets.get(newD2TicketId)!.origin.triggerId)!
    const newHandoffDir = resolveHandoffDir(hostState, ticketHandoffRef(newTrigger.meta)!)
    const priorPatchFile = join(newHandoffDir, 'prior-attempt', 'patch.diff')
    assert.equal(existsSync(priorPatchFile), true)
    assert.equal(statSync(priorPatchFile).mode & 0o777, 0o600)
    const patchBody = readFileSync(priorPatchFile, 'utf8')
    assert.match(patchBody, /src\/other\.ts/)
    assert.equal(patchBody.includes(process.env.OUTER_LOOP_KEY2!), false, 'configured secret must be redacted from patch')
    assert.equal(patchBody.includes('top-secret-env-value'), false, '.env content must be excluded from patch')
    assert.equal(patchBody.includes('TOPSECRETKEY'), false, 'server.key content must be excluded from patch')

    // 7. Complete initiative -> writes in `completed` stage are frozen with zero disk mutation!
    host.domain.engine.bindThread(newD2TicketId, { source: 'github', id: `${cfg.repository}/pull/102` }, true)
    host.domain.engine.threadClosed(
      { source: 'github', id: `${cfg.repository}/pull/102` },
      'merged',
      new Date().toISOString(),
    )
    const prog = (host as any).deliverables.reconcileInitiative(init.id)
    assert.equal(prog.completed, true)
    assert.equal(store.get(init.id)?.stage, 'completed')

    const completedSpecBytes = readFileSync(specFile)
    await assert.rejects(
      host.tools.call(dCtx('outer2-completed-write'), { filename: 'spec.md', content: '# Mutate completed\n' }),
      /frozen|completed/i,
    )
    assert.deepEqual(readFileSync(specFile), completedSpecBytes)
  },
)

// ===========================================================================
// Outer-Loop 3: Verifier infra_error Non-Consumption + Manual Pause Preemption
// + 2-Round Fuse + Integration Branch Edge Guards + D-RELEASE Protected Diff
// (FR-013, FR-015, BR-007, BR-008, AC-009, AC-011)
// ===========================================================================

test(
  'Outer-Loop 3: Verifier infra_error preserves rework budget, pause preempts rework, 2-round fuse trips, integration branch rejects bad names/conflicts/disable-while-spawned, and D-RELEASE catches protectedFiles hit',
  { timeout: 60_000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-outer-3-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const prevState = process.env.ORCH_STATE_ROOT
    const prevKey = process.env.OUTER_LOOP_KEY3
    process.env.ORCH_STATE_ROOT = join(root, 'state-root')
    process.env.OUTER_LOOP_KEY3 = 'sk-outer-loop-3-secret-445566'
    t.after(() => {
      if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
      else process.env.ORCH_STATE_ROOT = prevState
      if (prevKey === undefined) delete process.env.OUTER_LOOP_KEY3
      else process.env.OUTER_LOOP_KEY3 = prevKey
    })

    const { repoDir, originDir, baseCommit } = makeTempRepoWithOrigin(root, 'outer3-repo')
    const ghCfg = join(root, 'gh')
    const cfgDir = join(root, 'cfg')
    mkdirSync(ghCfg, { recursive: true, mode: 0o700 })
    mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
    const cfgFile = join(cfgDir, '01-outer3.json')
    writeConfig(cfgFile, 'org/outer-3', repoDir, ghCfg, 'OUTER_LOOP_KEY3')
    const cfg = loadConfig(cfgFile)
    const hostState = instanceDir(cfg)
    privateDir(hostState)

    let stage1Behavior: 'pass' | 'docker_unavailable' = 'pass'
    let stage2Behavior: 'fail-rework' | 'crash' | 'pass' = 'fail-rework'
    let stage1Calls = 0
    const stage1Runner: Stage1VerificationRunner = async (req) => {
      stage1Calls++
      if (stage1Behavior === 'docker_unavailable') {
        throw new VerificationRuntimeError('DOCKER_UNAVAILABLE', 'Docker unavailable')
      }
      return {
        status: 'pass',
        observedHead: req.verifiedCommit,
        changedFiles: [],
        commandsRun: ['node --test tests/app.test.ts'],
        summary: 'Stage 1 pass',
      }
    }
    const stage2Runner: Stage2CheckRunner = {
      openColdSession: async ({ runId }) => ({
        threadId: `outer3-cold-${runId}-${Math.random().toString(36).slice(2)}`,
        model: 'check-m',
        runTurn: async () => {
          if (stage2Behavior === 'crash') {
            throw new Error('Transient stage 2 RPC disconnect')
          }
          if (stage2Behavior === 'fail-rework') {
            return {
              status: 'completed',
              submission: {
                verdict: 'fail-rework',
                blockers: [{ severity: 'BLOCKER', summary: 'Missing edge-case validation', file: 'src/app.ts' }],
                driftItems: [],
                whatWasNotChecked: 'None',
              },
            }
          }
          return {
            status: 'completed',
            submission: { verdict: 'pass', blockers: [], driftItems: [], whatWasNotChecked: 'None' },
          }
        },
        close: async () => {},
      }),
    }

    const fakeGh = makeFakeRemote({ repo: cfg.repository, account: 'bot-acct', originDir, initialBranches: { main: baseCommit } })
    const host = new Host(cfg, hostState, {
      vendorRoot: VENDOR_SDLC_ROOT,
      remote: fakeGh.remote,
      verifierStage1Runner: stage1Runner,
      verifierStage2Runner: stage2Runner,
    })
    host.domain.db.prepare("INSERT OR REPLACE INTO host_settings VALUES('allow-write','yes')").run()
    const stopHost = await serve(hostState, cfg.repository, (a, b) => host.command(a, b))
    const gw = await createWebGateway({ configPath: cfgDir, distDir: BUILT_WEB_DIST, activePollMs: 80, idlePollMs: 150 })
    t.after(async () => {
      await gw.close()
      await stopHost()
      await host.close()
    })

    const auth = await authGateway(gw.url, gw.launchToken)
    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Outer Integration + Verifier', slug: 'outer-ib-ver', stage: 'plan' })
    const docs = seedInitiativePlanDocs({
      repoDir,
      slug: init.slug,
      repository: cfg.repository,
      baseCommit,
      deliverables: [
        {
          id: 'D-001',
          taskId: 'TASK-001',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/app.ts`',
          testFile: 'tests/app.test.ts',
          summary: 'Integration child deliverable',
        },
      ],
    })
    const planAppr = await waiveAndApproveAll({
      gwUrl: gw.url,
      repoKey: 'org__outer-3',
      repository: cfg.repository,
      initId: init.id,
      auth,
      docs: [
        ['intent.md', docs.intentSha],
        ['spec.md', docs.specSha],
        [PLAN_BUNDLE_DOC_PATH, docs.bundleSha],
      ],
      tag: 'outer3',
    })

    // 1. Invalid branch names -> 400 INVALID_BRANCH_NAME & ZERO remote branch creations!
    for (const badBranch of ['-evil', 'initiative/a..b', 'refs/heads/foo']) {
      const badRes = await apiPost(gw.url, `/api/v1/repos/org__outer-3/initiatives/${init.id}/integration-branch`, auth, {
        repository: cfg.repository,
        id: `outer3-bad-${badBranch}`,
        action: 'create',
        branch: badBranch,
        confirm: { repository: cfg.repository, account: 'bot-acct', branch: badBranch },
      })
      assert.equal(badRes.status, 400, badRes.text)
      assert.equal(badRes.json.code, 'INVALID_BRANCH_NAME')
    }
    assert.equal(fakeGh.createdBranches.length, 0)

    // 2. Create integration branch -> second create with different idempotency key returns 409 BRANCH_ALREADY_EXISTS!
    const ibCreate = await apiPost(gw.url, `/api/v1/repos/org__outer-3/initiatives/${init.id}/integration-branch`, auth, {
      repository: cfg.repository,
      id: 'outer3-ib-create',
      action: 'create',
      branch: 'initiative/outer-ib-ver',
      confirm: { repository: cfg.repository, account: 'bot-acct', branch: 'initiative/outer-ib-ver' },
    })
    assert.equal(ibCreate.status, 200, ibCreate.text)
    const ibDup = await apiPost(gw.url, `/api/v1/repos/org__outer-3/initiatives/${init.id}/integration-branch`, auth, {
      repository: cfg.repository,
      id: 'outer3-ib-create-2',
      action: 'create',
      branch: 'initiative/outer-ib-ver',
      confirm: { repository: cfg.repository, account: 'bot-acct', branch: 'initiative/outer-ib-ver' },
    })
    assert.equal(ibDup.status, 409, ibDup.text)
    assert.equal(ibDup.json.code, 'BRANCH_ALREADY_EXISTS')
    assert.equal(fakeGh.createdBranches.length, 1)

    // Spawn D-001 on integration branch
    const sp = await apiPost(gw.url, `/api/v1/repos/org__outer-3/initiatives/${init.id}/spawn`, auth, {
      repository: cfg.repository,
      id: 'outer3-spawn',
      approvalId: planAppr.approval.id,
      deliverables: [{ deliverableId: 'D-001', selected: true }],
    })
    assert.equal(sp.status, 200, sp.text)
    const d1TicketId: string = sp.json.tickets[0].ticketId

    // 3. Cannot disable integration branch while child deliverable is spawned -> 409 REVISION_PRECONDITION_FAILED!
    const ibDisable = await apiPost(gw.url, `/api/v1/repos/org__outer-3/initiatives/${init.id}/integration-branch`, auth, {
      repository: cfg.repository,
      id: 'outer3-ib-disable',
      action: 'disable',
    })
    assert.equal(ibDisable.status, 409, ibDisable.text)
    assert.equal(ibDisable.json.code, 'REVISION_PRECONDITION_FAILED')

    // 4. Exercise Verifier infra_error non-consumption, manual pause preemption, and 2-round fuse on D-001!
    const d1Ws = await prepareTicket({
      ticketId: d1TicketId,
      repoDir,
      stateDir: hostState,
      prepare: { kind: 'git', sourceBranch: 'initiative/outer-ib-ver', baseBranch: 'initiative/outer-ib-ver' },
    })
    bindWorker(host, d1TicketId, d1Ws)
    writeFileSync(join(d1Ws.directory, 'src', 'app.ts'), 'export function calc(x: number) { return x + 10 }\n')
    git(d1Ws.directory, 'add', 'src/app.ts')
    git(d1Ws.directory, 'commit', '-m', 'feat(D-001): initial')

    // Round 1 fail-rework -> reworkRound=1, autoRework=true
    const r1 = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer3-ver-r1',
      action: 'run',
      wait: true,
    })
    assert.equal(r1.status, 200, r1.text)
    assert.equal(r1.json.result.action, 'auto_rework')
    assert.equal(r1.json.result.reworkRound, 1)

    // Stage 1 DOCKER_UNAVAILABLE -> MUST NOT consume rework budget (reworkRounds stays 1)!
    stage1Behavior = 'docker_unavailable'
    const rDock = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer3-ver-docker',
      action: 'run',
      wait: true,
    })
    assert.equal(rDock.status, 200, rDock.text)
    assert.equal(rDock.json.result.action, 'docker_unavailable')
    assert.equal(rDock.json.result.verdict, 'infra_error')
    assert.equal((await apiGet(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth)).json.reworkRounds, 1)

    // Stage 2 crash -> infra_error MUST NOT consume rework budget (reworkRounds stays 1)!
    stage1Behavior = 'pass'
    stage2Behavior = 'crash'
    const rCrash = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer3-ver-crash',
      action: 'run',
      wait: true,
    })
    assert.equal(rCrash.status, 200, rCrash.text)
    assert.equal(rCrash.json.result.action, 'retry_infra')
    assert.equal(rCrash.json.result.verdict, 'infra_error')
    assert.equal((await apiGet(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth)).json.reworkRounds, 1)

    // Manual pause via Gateway -> fail-rework MUST return paused_preempted & autoRework=false!
    stage2Behavior = 'fail-rework'
    const pRes = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/pause`, auth, {
      repository: cfg.repository,
    })
    assert.equal(pRes.status, 200)
    const rPaused = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer3-ver-paused',
      action: 'run',
      wait: true,
    })
    assert.equal(rPaused.status, 200, rPaused.text)
    assert.equal(rPaused.json.result.action, 'paused_preempted')
    assert.equal(rPaused.json.result.autoRework, false)
    assert.equal(host.supervision.isPaused(d1TicketId), true)

    // Manual resume -> next fail-rework trips fuse (round > 2 -> fuse_tripped, autoRework=false, auto-paused & blocked)!
    const resRes = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/resume`, auth, {
      repository: cfg.repository,
    })
    assert.equal(resRes.status, 200)
    const rFuse = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${d1TicketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer3-ver-fuse',
      action: 'run',
      wait: true,
    })
    assert.equal(rFuse.status, 200, rFuse.text)
    assert.equal(rFuse.json.result.action, 'fuse_tripped')
    assert.equal(rFuse.json.result.autoRework, false)
    assert.equal(host.supervision.isPaused(d1TicketId), true)

    // 5. Merge D-001 onto integration branch -> unlocks D-RELEASE; verify D-RELEASE catches protectedFiles hit via 3-dot diff with 0 Stage 1 calls!
    const d1Commit = git(d1Ws.directory, 'rev-parse', 'HEAD')
    git(d1Ws.directory, 'push', originDir, `${d1Commit}:refs/heads/initiative/outer-ib-ver`)
    fakeGh.branches.set('initiative/outer-ib-ver', d1Commit)
    host.domain.engine.bindThread(d1TicketId, { source: 'github', id: `${cfg.repository}/pull/1` }, true)
    host.domain.engine.threadClosed(
      { source: 'github', id: `${cfg.repository}/pull/1` },
      'merged',
      new Date().toISOString(),
    )
    const prog = (host as any).deliverables.reconcileInitiative(init.id)
    assert.deepEqual(
      prog.unlockedDeliverables.map((u: any) => u.deliverableId),
      [INTEGRATION_RELEASE_DELIVERABLE_ID],
    )
    const relTicketId: string = prog.unlockedDeliverables[0].ticketId
    const relWs = await prepareTicket({
      ticketId: relTicketId,
      repoDir,
      stateDir: hostState,
      prepare: { kind: 'git', sourceBranch: 'initiative/outer-ib-ver', baseBranch: 'main' },
    })
    bindWorker(host, relTicketId, relWs)
    // Touch a protected file in D-RELEASE commit!
    writeFileSync(join(relWs.directory, 'src', 'core', 'protected.ts'), 'export const CORE_INVARIANT = false // tampered\n')
    git(relWs.directory, 'add', 'src/core/protected.ts')
    git(relWs.directory, 'commit', '-m', 'chore(D-RELEASE): touch protected surface')

    const s1Before = stage1Calls
    stage2Behavior = 'pass'
    const relVer = await apiPost(gw.url, `/api/v1/repos/org__outer-3/tickets/${relTicketId}/verify`, auth, {
      repository: cfg.repository,
      id: 'outer3-ver-drel-prot',
      action: 'run',
      wait: true,
    })
    assert.equal(relVer.status, 200, relVer.text)
    assert.equal(relVer.json.result.stage, 'protected_diff')
    assert.equal(relVer.json.result.verdict, 'fail-drift')
    assert.equal(relVer.json.result.autoRework, false)
    assert.equal(stage1Calls, s1Before, 'protectedFiles hit must stop BEFORE launching Stage 1 container')
    assert.equal(host.supervision.isPaused(relTicketId), true)
  },
)

// ===========================================================================
// Outer-Loop 4: Passive Read Zero-Turn & Zero-Secret Guarantee Across All
// MVP-2 GET Endpoints + Global Protected Surface Zero-Diff Guard
// ===========================================================================

test(
  'Outer-Loop 4: passive MVP-2 GET routes create zero turns/jobs and leak zero Host Bearer/API secrets; global protected surfaces remain untouched since base revision',
  { timeout: 30_000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-outer-4-')))
    chmodSync(root, 0o700)
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const prevState = process.env.ORCH_STATE_ROOT
    const prevKey = process.env.OUTER_LOOP_KEY4
    process.env.ORCH_STATE_ROOT = join(root, 'state-root')
    process.env.OUTER_LOOP_KEY4 = 'sk-outer-4-top-secret-token-998877'
    t.after(() => {
      if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
      else process.env.ORCH_STATE_ROOT = prevState
      if (prevKey === undefined) delete process.env.OUTER_LOOP_KEY4
      else process.env.OUTER_LOOP_KEY4 = prevKey
    })

    const { repoDir, originDir, baseCommit } = makeTempRepoWithOrigin(root, 'outer4-repo')
    const ghCfg = join(root, 'gh')
    const cfgDir = join(root, 'cfg')
    mkdirSync(ghCfg, { recursive: true, mode: 0o700 })
    mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
    const cfgFile = join(cfgDir, '01-outer4.json')
    writeConfig(cfgFile, 'org/outer-4', repoDir, ghCfg, 'OUTER_LOOP_KEY4')
    const cfg = loadConfig(cfgFile)
    const hostState = instanceDir(cfg)
    privateDir(hostState)

    const fakeGh = makeFakeRemote({ repo: cfg.repository, account: 'bot-acct', originDir, initialBranches: { main: baseCommit } })
    const host = new Host(cfg, hostState, { vendorRoot: VENDOR_SDLC_ROOT, remote: fakeGh.remote })
    const stopHost = await serve(hostState, cfg.repository, (a, b) => host.command(a, b))
    const gw = await createWebGateway({ configPath: cfgDir, distDir: BUILT_WEB_DIST, activePollMs: 80, idlePollMs: 150 })
    t.after(async () => {
      await gw.close()
      await stopHost()
      await host.close()
    })

    const instanceMeta = JSON.parse(readFileSync(join(hostState, 'instance.json'), 'utf8')) as { key: string }
    const hostBearerKey = instanceMeta.key
    assert.ok(hostBearerKey && hostBearerKey.length >= 16)

    const auth = await authGateway(gw.url, gw.launchToken)
    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Outer Passive Read', slug: 'outer-passive', stage: 'plan' })
    const docs = seedInitiativePlanDocs({
      repoDir,
      slug: init.slug,
      repository: cfg.repository,
      baseCommit,
      specText: `# Spec\nSecret probe: ${process.env.OUTER_LOOP_KEY4}\n`,
      deliverables: [
        {
          id: 'D-001',
          taskId: 'TASK-001',
          status: 'READY FOR AGENT',
          dependsOnDeliverable: 'None',
          dependsOnTask: 'None',
          writeSet: '`src/app.ts`',
          testFile: 'tests/app.test.ts',
          summary: 'Passive read deliverable',
        },
      ],
    })
    const planAppr = await waiveAndApproveAll({
      gwUrl: gw.url,
      repoKey: 'org__outer-4',
      repository: cfg.repository,
      initId: init.id,
      auth,
      docs: [
        ['intent.md', docs.intentSha],
        ['spec.md', docs.specSha],
        [PLAN_BUNDLE_DOC_PATH, docs.bundleSha],
      ],
      tag: 'outer4',
    })
    const sp = await apiPost(gw.url, `/api/v1/repos/org__outer-4/initiatives/${init.id}/spawn`, auth, {
      repository: cfg.repository,
      id: 'outer4-spawn',
      approvalId: planAppr.approval.id,
      deliverables: [{ deliverableId: 'D-001', selected: true }],
    })
    assert.equal(sp.status, 200, sp.text)
    const ticketId: string = sp.json.tickets[0].ticketId

    const turnsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)
    const jobsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_verifier_jobs').get()!.n)

    const getPaths = [
      '/api/v1/repos/org__outer-4/workbench',
      `/api/v1/repos/org__outer-4/initiatives/${init.id}`,
      `/api/v1/repos/org__outer-4/tickets/${ticketId}/verify`,
      `/api/v1/repos/org__outer-4/trace?initiative=${encodeURIComponent(init.id)}`,
      `/api/v1/repos/org__outer-4/trace?ticket=${encodeURIComponent(ticketId)}`,
      '/api/v1/repos/org__outer-4/traces',
      '/api/v1/repos/org__outer-4/activity?afterSeq=0',
    ]
    for (const p of getPaths) {
      const r = await apiGet(gw.url, p, auth)
      assert.equal(r.status, 200, `GET ${p} failed: ${r.text}`)
      assert.equal(r.text.includes(hostBearerKey), false, `Host Bearer key leaked on ${p}`)
      assert.equal(r.text.includes(process.env.OUTER_LOOP_KEY4!), false, `API secret leaked on ${p}`)
    }

    assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n), turnsBefore)
    assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_verifier_jobs').get()!.n), jobsBefore)

    // Verify global Protected surfaces from plan.md have ZERO changes since base revision
    const protectedChanged = git(
      REPO_ROOT,
      'diff',
      '--name-only',
      `${BASE_REVISION}..HEAD`,
      '--',
      'src/core',
      'src/store.ts',
      'src/effects.ts',
      'src/host/delivery.ts',
      'src/terminal',
      'docs/project',
    )
    assert.equal(protectedChanged, '', `Protected global surfaces must remain unchanged, found:\n${protectedChanged}`)
  },
)
