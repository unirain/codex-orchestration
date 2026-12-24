import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { handoffMountArgs, HANDOFF_CONTAINER_PATH, openTicketRuntime } from '../src/executor/runtime.ts'
import { checked } from '../src/executor/process.ts'
import { prepareTicket, ticketKey } from '../src/executor/workspace.ts'
import {
  freezeHandoffSnapshot,
  HandoffError,
  HANDOFF_MANIFEST_FILE,
  HANDOFF_MANIFEST_SCHEMA,
  HANDOFF_UPSTREAM_REPORTS_DIR,
  readApprovalChain,
  readHandoffManifest,
  resolveHandoffDir,
  ticketHandoffRef,
} from '../src/host/handoff.ts'
import { computeDocSha256, computePlanBundleSha256, planBundleDigest, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'

function detectDockerImage(): string | null {
  const candidate = process.env.ORCH_TEST_IMAGE || 'orch-local/codex-node:0.171.0'
  const res = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', candidate], {
    timeout: 5000,
    stdio: 'ignore',
  })
  return res.status === 0 ? candidate : null
}

function setupGitRepo(root: string): string {
  const repoDir = join(root, 'repo')
  mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
  writeFileSync(join(repoDir, 'README.md'), '# Handoff Fixture\n')
  execFileSync('git', ['add', '.'], { cwd: repoDir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir })
  return repoDir
}

function writeFakeDocker(dir: string, logPath: string): string {
  const bin = join(dir, 'fake-docker.mjs')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const logPath = ${JSON.stringify(logPath)}
const statePath = logPath + '.state.json'
appendFileSync(logPath, JSON.stringify(args) + '\\n')
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { containers: {}, volumes: {} }
const save = () => writeFileSync(statePath, JSON.stringify(state))
const cmd = args[0]
const sub = args[1]

if (cmd === 'image' && sub === 'inspect') {
  process.stdout.write(JSON.stringify({ Os: 'linux', Id: 'sha256:' + 'a'.repeat(64), Config: { Volumes: null } }))
  process.exit(0)
}
if (cmd === 'container' && sub === 'inspect') {
  const name = args[args.length - 1]
  if (!state.containers[name]) {
    process.stderr.write('Error: No such container: ' + name + '\\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ Id: 'cid-' + name, Config: { Labels: state.containers[name] } }))
  process.exit(0)
}
if (cmd === 'container' && sub === 'rm') {
  const id = args[args.length - 1]
  for (const k of Object.keys(state.containers)) {
    if (k === id || 'cid-' + k === id) delete state.containers[k]
  }
  save()
  process.exit(0)
}
if (cmd === 'volume' && sub === 'inspect') {
  const name = args[args.length - 1]
  if (!state.volumes[name]) {
    process.stderr.write('Error: No such volume: ' + name + '\\n')
    process.exit(1)
  }
  const hasFormat = args.includes('--format')
  const payload = { Name: name, Labels: state.volumes[name] }
  process.stdout.write(JSON.stringify(hasFormat ? payload : [payload]))
  process.exit(0)
}
if (cmd === 'volume' && sub === 'create') {
  const name = args[args.length - 1]
  const labelIdx = args.indexOf('--label')
  const [lk, lv] = labelIdx >= 0 ? args[labelIdx + 1].split('=') : ['', '']
  state.volumes[name] = lk ? { [lk]: lv } : {}
  save()
  process.stdout.write(name + '\\n')
  process.exit(0)
}
if (cmd === 'volume' && sub === 'rm') {
  delete state.volumes[args[args.length - 1]]
  save()
  process.exit(0)
}
if (cmd === 'run') {
  const nameIdx = args.indexOf('--name')
  const name = args[nameIdx + 1]
  const labelIdx = args.indexOf('--label')
  const [lk, lv] = labelIdx >= 0 ? args[labelIdx + 1].split('=') : ['', '']
  state.containers[name] = lk ? { [lk]: lv } : {}
  save()
  process.stdout.write('cid-' + name + '\\n')
  process.exit(0)
}
if (cmd === 'exec') {
  if (args.includes('codex') && args.includes('--version')) {
    process.stdout.write('codex-cli 0.171.0\\n')
  }
  process.exit(0)
}
process.exit(0)
`,
    'utf8',
  )
  chmodSync(bin, 0o755)
  return bin
}

function makeHandoffTaskCard(id: string, title: string, writeFile: string, testFile: string, extraBody = ''): string {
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
Repository: org/handoff-demo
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
${extraBody}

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

function makeHandoffPlanMd(
  rows: string[],
  specHeaders = 'Specification: [Spec](spec.md)\nSpecification version: 0.1',
  baseRevision = '073a9af910d561b2c614202ba601a547983a9520',
): string {
  return `# Feature Execution Plan: Handoff Fixture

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
${specHeaders}
Repository: org/handoff-demo
Base revision: ${baseRevision}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
${rows.join('\n')}

## Human Checkpoints
None.
`
}

async function waiveHandoffDoc(host: Host, initId: string, docPath: string, sha256: string, tag: string) {
  await host.command('initiative-waive', {
    id: `hf-ws-${tag}`,
    initiative: initId,
    kind: 'structure',
    target: docPath,
    targetSha256: sha256,
    reason: 'handoff fixture structure waiver',
  })
  await host.command('initiative-waive', {
    id: `hf-we-${tag}`,
    initiative: initId,
    kind: 'eval',
    target: docPath,
    targetSha256: sha256,
    reason: 'handoff fixture eval waiver',
  })
}

test('freezeHandoffSnapshot creates immutable 0700/0600 rev-{n} snapshots with DR-001 manifest, allowedTestPaths=[], redaction, and symlink protection', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-handoff-freeze-'))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const repoDir = setupGitRepo(root)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.HANDOFF_TEST_KEY
  process.env.HANDOFF_TEST_KEY = 'sk-handoff-secret-99887766'
  t.after(() => {
    if (prevKey === undefined) delete process.env.HANDOFF_TEST_KEY
    else process.env.HANDOFF_TEST_KEY = prevKey
  })

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/handoff-demo',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'HANDOFF_TEST_KEY',
      image: 'unused:fixture',
    },
    stateDir,
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Handoff Pipeline', slug: 'handoff-pipe', stage: 'plan' })

  const intent = writeDoc(repoDir, 'handoff-pipe', 'intent.md', '# Intent\nGoal with secret sk-handoff-secret-99887766\n', {
    expectedSlug: 'handoff-pipe',
  })
  const spec = writeDoc(repoDir, 'handoff-pipe', 'spec.md', '# Spec\nContract v1\n', {
    expectedSlug: 'handoff-pipe',
  })
  writeDoc(
    repoDir,
    'handoff-pipe',
    'plan.md',
    makeHandoffPlanMd([
      '| `D-001` | `TASK-001` | None | None | Implement handoff |',
    ]),
    { expectedSlug: 'handoff-pipe' },
  )
  writeDoc(
    repoDir,
    'handoff-pipe',
    'plans/tasks/TASK-001.md',
    makeHandoffTaskCard('TASK-001', 'Task 1', 'src/handoff-impl.ts', 'tests/handoff-impl.test.ts'),
    { expectedSlug: 'handoff-pipe' },
  )
  const bundleSha = computePlanBundleSha256(repoDir, 'handoff-pipe', { expectedSlug: 'handoff-pipe' })

  await waiveHandoffDoc(host, init.id, 'intent.md', intent.sha256, 'f-intent')
  await host.command('initiative-approve', { initiative: init.id, docPath: 'intent.md', sha256: intent.sha256 })
  await waiveHandoffDoc(host, init.id, 'spec.md', spec.sha256, 'f-spec')
  await host.command('initiative-approve', { initiative: init.id, docPath: 'spec.md', sha256: spec.sha256 })
  await waiveHandoffDoc(host, init.id, PLAN_BUNDLE_DOC_PATH, bundleSha, 'f-plan')
  const planAppr: any = await host.command('initiative-approve', {
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleSha,
  })

  const chain = readApprovalChain(repoDir, store, init, ['sk-handoff-secret-99887766'])
  assert.equal(chain.chainValid, true)

  const frozen1 = freezeHandoffSnapshot({
    stateDir,
    repoDir,
    initiativeId: init.id,
    slug: init.slug,
    chain,
    planApprovalId: planAppr.approval.id,
    spawnId: 'spawn-1',
    confirmedTasks: [{ title: 'Task 1', scope: 'Implement handoff' }],
    deselectedTasks: [{ title: 'Task 2', scope: 'Extra' }],
    plannedBaseCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim(),
    secrets: ['sk-handoff-secret-99887766'],
  })

  assert.equal(frozen1.revision, 1)
  assert.equal(frozen1.revisionId, 'rev-1')
  assert.ok(frozen1.dir.endsWith(join('initiatives', init.id, 'revisions', 'rev-1')))

  // Verify permissions: dirs 0700, files 0600
  assert.equal(statSync(frozen1.dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(frozen1.dir, HANDOFF_UPSTREAM_REPORTS_DIR)).mode & 0o777, 0o700)
  assert.equal(statSync(join(frozen1.dir, 'plans')).mode & 0o777, 0o700)
  assert.equal(statSync(join(frozen1.dir, 'plans', 'tasks')).mode & 0o777, 0o700)
  assert.equal(statSync(join(frozen1.dir, HANDOFF_MANIFEST_FILE)).mode & 0o777, 0o600)
  assert.equal(statSync(join(frozen1.dir, 'intent.md')).mode & 0o777, 0o600)
  assert.equal(statSync(join(frozen1.dir, 'spec.md')).mode & 0o777, 0o600)
  assert.equal(statSync(join(frozen1.dir, 'plan.md')).mode & 0o777, 0o600)
  assert.equal(statSync(join(frozen1.dir, 'plans', 'tasks', 'TASK-001.md')).mode & 0o777, 0o600)

  // Verify DR-001 manifest fields
  const manifest = readHandoffManifest(frozen1.dir)
  assert.equal(manifest.schema, HANDOFF_MANIFEST_SCHEMA)
  assert.equal(manifest.initiativeId, init.id)
  assert.equal(manifest.revisionId, 'rev-1')
  assert.equal(manifest.approvalId, planAppr.approval.id)
  assert.equal(manifest.intentSha256, intent.sha256)
  assert.equal(manifest.specSha256, spec.sha256)
  assert.equal(manifest.planBundleSha256, bundleSha)
  assert.match(manifest.plannedBaseCommit ?? '', /^[a-f0-9]{40}$/)
  assert.equal(manifest.actualBaseCommit, null)
  assert.equal(manifest.baseDriftSummary, null)
  assert.deepEqual(manifest.confirmedMandate.tasks, [{ title: 'Task 1', scope: 'Implement handoff' }])
  assert.deepEqual(manifest.humanNarrowing.deselectedTasks, [{ title: 'Task 2', scope: 'Extra' }])
  assert.deepEqual(manifest.expectedWriteSet, [])
  assert.deepEqual(manifest.protectedFiles, [])
  assert.deepEqual(manifest.allowedTestPaths, [])
  assert.deepEqual(manifest.verifyCommands, [])
  assert.deepEqual(manifest.waivers, [])
  assert.deepEqual(manifest.evalReceipts, [])
  assert.deepEqual(manifest.upstreamReports, [])

  // Secret was redacted in the frozen intent.md copy, while manifest tracks raw approved sha256
  const frozenIntentText = readFileSync(join(frozen1.dir, 'intent.md'), 'utf8')
  assert.equal(frozenIntentText.includes('sk-handoff-secret-99887766'), false)
  assert.ok(frozenIntentText.includes('[REDACTED]'))
  const intentRecord = manifest.files.find((f) => f.path === 'intent.md')!
  assert.equal(intentRecord.redacted, true)
  assert.equal(intentRecord.sha256, intent.sha256)
  assert.notEqual(intentRecord.snapshotSha256, intent.sha256)

  // Mutating repo plan.md leaves rev-1 completely immutable and fails new freeze with stale chain
  writeDoc(repoDir, 'handoff-pipe', 'plan.md', '# Plan v2 mutated\n', { expectedSlug: 'handoff-pipe' })
  assert.ok(readFileSync(join(frozen1.dir, 'plan.md'), 'utf8').includes('Implement handoff'))
  assert.throws(
    () =>
      freezeHandoffSnapshot({
        stateDir,
        repoDir,
        initiativeId: init.id,
        slug: init.slug,
        chain,
        planApprovalId: planAppr.approval.id,
        spawnId: 'spawn-2',
        confirmedTasks: [{ title: 'Task 1', scope: 'Implement handoff' }],
      }),
    /APPROVAL_STALE/,
  )

  // resolveHandoffDir validates rev-1 and rejects symlinked snapshot directory
  assert.equal(resolveHandoffDir(stateDir, { initiativeId: init.id, revisionId: 'rev-1' }), realpathSync(frozen1.dir))
  const revLink = join(realpathSync(stateDir), 'initiatives', init.id, 'revisions', 'rev-9')
  symlinkSync(frozen1.dir, revLink)
  assert.throws(
    () => resolveHandoffDir(stateDir, { initiativeId: init.id, revisionId: 'rev-9' }),
    /HANDOFF_UNSAFE_PATH/,
  )
})

test('handoffMountArgs validates stateDir containment, rejects symlinks/escapes, and handles macOS tmpdir symlinks', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-handoff-args-'))
  const stateDir = join(root, 'state')
  const outside = join(root, 'outside')
  const revDir = join(stateDir, 'initiatives', 'init-1', 'revisions', 'rev-1')
  mkdirSync(revDir, { recursive: true, mode: 0o700 })
  mkdirSync(outside, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // Works whether handoffDir uses unresolved stateDir (e.g. /var/folders on macOS) or realpathSync(stateDir)
  const argsUnresolved = await handoffMountArgs(stateDir, revDir)
  const argsResolved = await handoffMountArgs(stateDir, realpathSync(revDir))
  const expected = ['--mount', `type=bind,src=${realpathSync(revDir)},dst=${HANDOFF_CONTAINER_PATH},readonly`]
  assert.deepEqual(argsUnresolved, expected)
  assert.deepEqual(argsResolved, expected)

  // Rejects stateDir itself & paths outside stateDir
  await assert.rejects(() => handoffMountArgs(stateDir, stateDir), /must live under/)
  await assert.rejects(() => handoffMountArgs(stateDir, outside), /must live under/)

  // Rejects direct symlink
  const directLink = join(stateDir, 'initiatives', 'init-1', 'revisions', 'rev-link')
  symlinkSync(revDir, directLink)
  await assert.rejects(() => handoffMountArgs(stateDir, directLink), /not a symlink/)

  // Rejects intermediate symlink
  const midLink = join(stateDir, 'link-initiatives')
  symlinkSync(join(stateDir, 'initiatives'), midLink)
  await assert.rejects(
    () => handoffMountArgs(stateDir, join(midLink, 'init-1', 'revisions', 'rev-1')),
    /traverses a symlink/,
  )

  // Rejects regular file
  const regularFile = join(stateDir, 'not-a-dir.txt')
  writeFileSync(regularFile, 'hi')
  await assert.rejects(() => handoffMountArgs(stateDir, regularFile), /real directory/)

  // Rejects path with comma (Docker --mount injection guard)
  const commaDir = join(stateDir, 'bad,dir')
  mkdirSync(commaDir, { mode: 0o700 })
  await assert.rejects(() => handoffMountArgs(stateDir, commaDir), /comma/)
})

test('offline openTicketRuntime passes readonly /handoff bind mount in Docker CLI args without conflicting with /workspace', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-handoff-cli-'))
  const stateDir = join(root, 'state')
  const repoDir = join(root, 'repo')
  const handoffDir = join(stateDir, 'initiatives', 'init-1', 'revisions', 'rev-1')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(handoffDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const logPath = join(root, 'docker-calls.jsonl')
  const fakeDocker = writeFakeDocker(root, logPath)
  const workspace = await prepareTicket({ stateDir, repoDir, ticketId: 'ticket-handoff-cli' })

  const rt = await openTicketRuntime({
    workspace,
    stateDir,
    image: 'orch-local/codex-node:0.171.0',
    apiKey: 'sk-offline-test-key',
    docker: fakeDocker,
    handoffDir,
  })
  await rt.close()

  const calls = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as string[])
  const workerRun = calls.find((args) => args[0] === 'run' && args.includes('/workspace') === false && args.some((a) => a.includes('dst=/workspace')))
  assert.ok(workerRun, 'expected worker container docker run invocation')
  const expectedMount = `type=bind,src=${realpathSync(handoffDir)},dst=/handoff,readonly`
  assert.ok(workerRun.includes(expectedMount), `expected ${expectedMount} in ${JSON.stringify(workerRun)}`)
  assert.ok(workerRun.some((a) => a.includes('dst=/workspace') && !a.includes('readonly')))
  assert.ok(workerRun.some((a) => a.includes('dst=/opt/orch,readonly')))
})

test('Host initiative-spawn freezes snapshot, binds trigger metadata, injects /handoff into Worker first-turn prompt, and fails closed if snapshot disappears', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-handoff-prompt-'))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const repoDir = setupGitRepo(root)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.HANDOFF_PROMPT_KEY
  process.env.HANDOFF_PROMPT_KEY = 'sk-prompt-test-key-123456'
  t.after(() => {
    if (prevKey === undefined) delete process.env.HANDOFF_PROMPT_KEY
    else process.env.HANDOFF_PROMPT_KEY = prevKey
  })

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/handoff-prompt',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'HANDOFF_PROMPT_KEY',
      image: 'unused:fixture',
    },
    stateDir,
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Prompt Handoff', slug: 'prompt-handoff', stage: 'plan' })
  const specWaiver: any = await host.command('initiative-waive', {
    id: 'hf-prompt-spec-stage',
    initiative: init.id,
    kind: 'stage',
    target: 'spec',
    reason: 'prompt handoff plan-only fixture',
  })
  const promptHeadSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim()
  writeDoc(
    repoDir,
    'prompt-handoff',
    'plan.md',
    makeHandoffPlanMd(['| `D-001` | `TASK-001` | None | None | Deliver feature safely |'], specWaiver.header.lines, promptHeadSha),
    { expectedSlug: 'prompt-handoff' },
  )
  writeDoc(
    repoDir,
    'prompt-handoff',
    'plans/tasks/TASK-001.md',
    makeHandoffTaskCard('TASK-001', 'Build feature', 'src/feature.ts', 'tests/feature.test.ts'),
    { expectedSlug: 'prompt-handoff' },
  )
  const bundleSha = computePlanBundleSha256(repoDir, 'prompt-handoff', { expectedSlug: 'prompt-handoff' })
  await waiveHandoffDoc(host, init.id, PLAN_BUNDLE_DOC_PATH, bundleSha, 'prompt-plan')
  const appr: any = await host.command('initiative-approve', {
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleSha,
  })
  const spawned: any = await host.command('initiative-spawn', {
    id: 'spawn-prompt-1',
    initiative: init.id,
    approvalId: appr.approval.id,
    tasks: [{ title: 'D-001: Build feature', scope: 'Deliver feature safely', selected: true }],
  })
  assert.equal(spawned.handoffRevision, 'rev-1')
  assert.equal(spawned.docPath, PLAN_BUNDLE_DOC_PATH)
  const ticketId = spawned.tickets[0].ticketId

  // Verify trigger metadata & frozen snapshot directory
  const ticket = host.domain.store.tickets.get(ticketId)!
  const ref = ticketHandoffRef(host.domain.store.triggers.get(ticket.origin.triggerId)?.meta)
  assert.deepEqual(ref, { initiativeId: init.id, revisionId: 'rev-1' })
  const resolvedDir = (host as any).ticketHandoff(ticketId)
  assert.equal(resolvedDir.revisionId, 'rev-1')
  assert.equal(existsSync(join(resolvedDir.dir, 'manifest.json')), true)
  assert.equal(existsSync(join(resolvedDir.dir, 'plans', 'tasks', 'TASK-001.md')), true)

  // Intercept session opening to capture the exact first-turn Worker prompt sent by Host.tick()
  const capturedTurns: string[] = []
  Object.assign(host, {
    session: async (owner: string) => {
      assert.equal(owner, ticketId)
      const session = {
        startTurn: async (input: { assignmentId: string; text: string }) => {
          capturedTurns.push(input.text)
          ;(host as any).event(owner, {
            type: 'started',
            threadId: 'worker-thread-1',
            turnId: 'worker-turn-1',
            assignmentId: input.assignmentId,
          })
          ;(host as any).event(owner, {
            type: 'completed',
            threadId: 'worker-thread-1',
            turnId: 'worker-turn-1',
            assignmentId: input.assignmentId,
            status: 'completed',
          })
          return { threadId: 'worker-thread-1', turnId: 'worker-turn-1' }
        },
        interrupt: async () => {},
        close: async () => {},
      }
      const live = { session }
      ;(host as any).live.set(owner, live)
      return live
    },
  })

  await host.tick()
  assert.equal(capturedTurns.length, 1)
  const promptJson = JSON.parse(capturedTurns[0].split('\n')[0]) as {
    handoff?: { mount: string; revisionId: string; manifest: string; plan: string; instructions: string }
  }
  assert.equal(promptJson.handoff?.mount, '/handoff')
  assert.equal(promptJson.handoff?.revisionId, 'rev-1')
  assert.equal(promptJson.handoff?.manifest, '/handoff/manifest.json')
  assert.equal(promptJson.handoff?.plan, '/handoff/plan.md')
  assert.match(promptJson.handoff?.instructions ?? '', /\/handoff\/manifest\.json/)
  assert.match(promptJson.handoff?.instructions ?? '', /\/handoff\/plan\.md/)

  // Fail-closed: if snapshot directory is removed, ticketHandoff throws HANDOFF_UNAVAILABLE
  rmSync(resolvedDir.dir, { recursive: true, force: true })
  assert.throws(() => (host as any).ticketHandoff(ticketId), /HANDOFF_UNAVAILABLE/)
})

const realDockerImage = detectDockerImage()

test(
  'real Docker container mounts /handoff read-only: Worker reads manifest & nested docs, writes are rejected by kernel',
  { skip: !realDockerImage, timeout: 60000 },
  async (t) => {
    const root = mkdtempSync(join(homedir(), '.orch-handoff-docker-'))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const repoDir = setupGitRepo(root)
    const ticketId = 'handoff-ro-real'
    const realState = realpathSync(stateDir)
    const historyVol = 'orch-ticket-' + ticketKey(realState + '\0' + ticketId).slice(0, 28) + '-history'

    t.after(async () => {
      await checked('docker', ['volume', 'rm', '-f', historyVol]).catch(() => {})
      rmSync(root, { recursive: true, force: true })
    })

    const host = new Host(
      {
        actor: 'me',
        repository: 'org/handoff-docker',
        repoDir,
        provider: 'openai',
        codex: '/unused',
        modelKeyEnv: 'PATH',
        image: realDockerImage!,
      },
      stateDir,
    )
    t.after(() => host.close())

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Docker Handoff', slug: 'docker-handoff', stage: 'plan' })
    const intent = writeDoc(repoDir, 'docker-handoff', 'intent.md', '# Intent\nReadonly handoff proof\n', {
      expectedSlug: 'docker-handoff',
    })
    const spec = writeDoc(repoDir, 'docker-handoff', 'spec.md', '# Spec\nFrozen contract\n', {
      expectedSlug: 'docker-handoff',
    })
    const dockerPlanMd = makeHandoffPlanMd(['| `D-001` | `TASK-001` | None | None | Verify readonly mount |'])
    writeDoc(repoDir, 'docker-handoff', 'plan.md', dockerPlanMd, {
      expectedSlug: 'docker-handoff',
    })
    writeDoc(
      repoDir,
      'docker-handoff',
      'plans/tasks/TASK-001.md',
      makeHandoffTaskCard('TASK-001', 'Verify readonly mount', 'src/ro.ts', 'tests/ro.test.ts', 'Nested task card body'),
      { expectedSlug: 'docker-handoff' },
    )
    const bundleSha = computePlanBundleSha256(repoDir, 'docker-handoff', { expectedSlug: 'docker-handoff' })

    await waiveHandoffDoc(host, init.id, 'intent.md', intent.sha256, 'docker-intent')
    await host.command('initiative-approve', { initiative: init.id, docPath: 'intent.md', sha256: intent.sha256 })
    await waiveHandoffDoc(host, init.id, 'spec.md', spec.sha256, 'docker-spec')
    await host.command('initiative-approve', { initiative: init.id, docPath: 'spec.md', sha256: spec.sha256 })
    await waiveHandoffDoc(host, init.id, PLAN_BUNDLE_DOC_PATH, bundleSha, 'docker-plan')
    const appr: any = await host.command('initiative-approve', {
      initiative: init.id,
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: bundleSha,
    })

    const chain = readApprovalChain(repoDir, store, init)
    const frozen = freezeHandoffSnapshot({
      stateDir,
      repoDir,
      initiativeId: init.id,
      slug: init.slug,
      chain,
      planApprovalId: appr.approval.id,
      spawnId: 'spawn-docker-1',
      confirmedTasks: [{ title: 'Verify readonly mount', scope: 'Check /handoff/:ro' }],
    })

    const workspace = await prepareTicket({ stateDir, repoDir, ticketId })
    const runtime = await openTicketRuntime({
      workspace,
      stateDir,
      image: realDockerImage!,
      apiKey: 'test-only-handoff-key',
      handoffDir: frozen.dir,
    })
    t.after(() => runtime.close())

    // 1. Worker can read manifest.json, intent.md, spec.md, plan.md, nested plans/tasks/TASK-001.md, and upstream-reports/
    const readCheck = await runtime.runTest(
      [
        'set -eu',
        'test -r /handoff/manifest.json',
        'test -r /handoff/intent.md',
        'test -r /handoff/spec.md',
        'test -r /handoff/plan.md',
        'test -r /handoff/plans/tasks/TASK-001.md',
        'test -d /handoff/upstream-reports',
        `node -e 'const m = JSON.parse(require("fs").readFileSync("/handoff/manifest.json","utf8")); if (m.planBundleSha256 !== ${JSON.stringify(bundleSha)} || !Array.isArray(m.allowedTestPaths) || m.allowedTestPaths.length !== 0) process.exit(2)'`,
        'grep -q "Nested task card body" /handoff/plans/tasks/TASK-001.md',
      ].join('; '),
    )
    assert.equal(readCheck.code, 0, readCheck.output)

    // 2. Every write/create/delete/mkdir attempt inside /handoff MUST be rejected by kernel readonly mount
    const writeAppend = await runtime.runTest('echo tampered >> /handoff/plan.md')
    assert.notEqual(writeAppend.code, 0)
    assert.match(writeAppend.output, /Read-only file system|Permission denied/i)

    const createFile = await runtime.runTest('touch /handoff/injected.md')
    assert.notEqual(createFile.code, 0)
    assert.match(createFile.output, /Read-only file system|Permission denied/i)

    const removeManifest = await runtime.runTest('rm /handoff/manifest.json')
    assert.notEqual(removeManifest.code, 0)
    assert.match(removeManifest.output, /Read-only file system|Permission denied/i)

    const mkdirInside = await runtime.runTest('mkdir /handoff/upstream-reports/evil')
    assert.notEqual(mkdirInside.code, 0)
    assert.match(mkdirInside.output, /Read-only file system|Permission denied/i)

    // 3. Host snapshot files remain untouched
    assert.equal(lstatSync(join(frozen.dir, 'plan.md')).isFile(), true)
    assert.equal(readFileSync(join(frozen.dir, 'plan.md'), 'utf8'), dockerPlanMd)
    assert.equal(existsSync(join(frozen.dir, 'injected.md')), false)
  },
)

test('readApprovalChain and freezeHandoffSnapshot fail closed on sensitive intermediate directories under plans/', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-handoff-sensitive-'))
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const repoDir = setupGitRepo(root)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/handoff-sensitive',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'PATH',
      image: 'unused:fixture',
    },
    stateDir,
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Sensitive Plan Guard', slug: 'sens-plan', stage: 'plan' })
  const sensSpecWaiver: any = await host.command('initiative-waive', {
    id: 'hf-sens-spec-stage',
    initiative: init.id,
    kind: 'stage',
    target: 'spec',
    reason: 'sensitive guard plan-only fixture',
  })
  const plan = writeDoc(
    repoDir,
    'sens-plan',
    'plan.md',
    makeHandoffPlanMd(['| `D-001` | `TASK-001` | None | None | Guard sensitive dirs |'], sensSpecWaiver.header.lines),
    { expectedSlug: 'sens-plan' },
  )
  writeDoc(
    repoDir,
    'sens-plan',
    'plans/tasks/TASK-001.md',
    makeHandoffTaskCard('TASK-001', 'Guard sensitive', 'src/guard.ts', 'tests/guard.test.ts'),
    { expectedSlug: 'sens-plan' },
  )
  const bundleSha = computePlanBundleSha256(repoDir, 'sens-plan', { expectedSlug: 'sens-plan' })
  await waiveHandoffDoc(host, init.id, PLAN_BUNDLE_DOC_PATH, bundleSha, 'sens-plan')
  const appr: any = await host.command('initiative-approve', {
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundleSha,
  })

  // Drop an out-of-band sensitive directory under plans/
  const leakRel = 'plans/credentials/leak.md'
  const leakAbs = join(repoDir, 'docs', 'initiatives', 'sens-plan', 'plans', 'credentials', 'leak.md')
  mkdirSync(join(repoDir, 'docs', 'initiatives', 'sens-plan', 'plans', 'credentials'), { recursive: true })
  writeFileSync(leakAbs, '# secret credentials\n', 'utf8')

  // 1. readApprovalChain fails closed (SENSITIVE_PATH) so spawn cannot proceed
  const invalidChain = readApprovalChain(repoDir, store, init)
  assert.equal(invalidChain.chainValid, false)
  assert.equal(invalidChain.plan.status, 'stale')
  assert.match(invalidChain.plan.error ?? '', /SENSITIVE_PATH/)

  // 2. Direct defense-in-depth: even if a synthetic valid chain includes a sensitive path,
  //    freezeHandoffSnapshot rejects it with HANDOFF_UNSAFE_PATH and writes no snapshot.
  const leakBytes = Buffer.from('# secret credentials\n', 'utf8')
  const leakSha = computeDocSha256(leakBytes)
  const syntheticEntries = [
    { path: 'plan.md', sha256: plan.sha256, bytes: plan.bytes },
    { path: leakRel, sha256: leakSha, bytes: leakBytes.length },
  ]
  const syntheticChain = {
    ...invalidChain,
    chainValid: true,
    plan: {
      ...invalidChain.plan,
      present: true,
      sha256: planBundleDigest(syntheticEntries),
      status: 'valid' as const,
      error: null,
      entries: syntheticEntries,
    },
  }
  assert.throws(
    () =>
      freezeHandoffSnapshot({
        stateDir,
        repoDir,
        initiativeId: init.id,
        slug: init.slug,
        chain: syntheticChain,
        planApprovalId: appr.approval.id,
        spawnId: 'spawn-sens-1',
        confirmedTasks: [{ title: 'Task 1', scope: 'Scoped' }],
      }),
    (e: unknown) => e instanceof HandoffError && e.code === 'HANDOFF_UNSAFE_PATH',
  )
  assert.equal(existsSync(join(stateDir, 'initiatives', init.id, 'revisions', 'rev-1')), false)

  // Also rejects sensitive leaf filenames and .env* directories directly
  for (const badPath of ['plans/tasks/id_rsa.md', 'plans/.envrc/leak.md', 'plans/.git/leak.md']) {
    const forgedEntries = [
      { path: 'plan.md', sha256: plan.sha256, bytes: plan.bytes },
      { path: badPath, sha256: leakSha, bytes: leakBytes.length },
    ]
    assert.throws(
      () =>
        freezeHandoffSnapshot({
          stateDir,
          repoDir,
          initiativeId: init.id,
          slug: init.slug,
          chain: {
            ...syntheticChain,
            plan: { ...syntheticChain.plan, sha256: planBundleDigest(forgedEntries), entries: forgedEntries },
          },
          planApprovalId: appr.approval.id,
          spawnId: 'spawn-sens-2',
          confirmedTasks: [{ title: 'Task 1', scope: 'Scoped' }],
        }),
      (e: unknown) => e instanceof HandoffError && e.code === 'HANDOFF_UNSAFE_PATH',
      `expected HANDOFF_UNSAFE_PATH for ${badPath}`,
    )
  }
  assert.equal(existsSync(join(stateDir, 'initiatives', init.id, 'revisions', 'rev-1')), false)
})
