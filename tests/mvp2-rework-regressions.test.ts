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
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ToolContext } from '../src/codex/session.ts'
import {
  openResearchContainer,
  openVerificationRuntime,
  prepareTicket,
  reapResearchContainers,
  reapVerificationRuntimes,
  RESEARCH_LABEL_KIND,
  researchStateLabel,
  VERIFICATION_LABEL_KIND,
  verificationStateLabel,
  type Workspace,
} from '../src/executor/index.ts'
import { openDomain } from '../src/domain.ts'
import type { Config } from '../src/host/config.ts'
import { computeDocSha256, computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { freezeHandoffSnapshot, readApprovalChain } from '../src/host/handoff.ts'
import { parsePlanGraphFromDir } from '../src/host/plan-graph.ts'
import { ResearcherScheduler } from '../src/host/researcher.ts'
import { RevisionManager } from '../src/host/revisions.ts'
import { Host } from '../src/host/runtime.ts'
import type { Stage1VerificationRunner, Stage2CheckRunner, Stage2ColdPacket } from '../src/host/verifier.ts'

function detectDockerImage(): string | null {
  const candidate = process.env.ORCH_TEST_IMAGE || 'orch-local/codex-node:0.171.0'
  const res = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', candidate], {
    timeout: 5000,
    stdio: 'ignore',
  })
  return res.status === 0 ? candidate : null
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        LANG: 'C',
      },
    },
  ).trim()
}

function setupRepoWithOrigin(root: string, name = 'repo') {
  const repoDir = join(root, name)
  const originDir = join(root, `${name}-origin.git`)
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

function writeLabelAwareFakeDocker(
  dir: string,
  statePath: string,
  logPath: string,
  opts: {
    execSleepMs?: number
    execOutput?: string
    controlScriptPath?: string
  } = {},
): string {
  const bin = join(dir, `fake-docker-multi-${Math.random().toString(36).slice(2, 8)}.mjs`)
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const logPath = ${JSON.stringify(logPath)}
const statePath = ${JSON.stringify(statePath)}
const lockDir = statePath + '.lock'
const controlScriptPath = ${JSON.stringify(opts.controlScriptPath ?? '')}
appendFileSync(logPath, JSON.stringify({ args }) + '\\n')

function withStateLock(fn) {
  const deadline = Date.now() + 5000
  let locked = false
  while (!locked) {
    try {
      mkdirSync(lockDir)
      locked = true
    } catch {
      if (Date.now() > deadline) throw new Error('Timed out acquiring fake docker state lock')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
  try {
    return fn()
  } finally {
    try {
      rmdirSync(lockDir)
    } catch {
      /* ignore */
    }
  }
}

const loadState = () =>
  existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { containers: {}, volumes: {} }
const saveState = (s) => {
  const tmp = statePath + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp'
  writeFileSync(tmp, JSON.stringify(s))
  renameSync(tmp, statePath)
}
const mutateState = (mutator) =>
  withStateLock(() => {
    const s = loadState()
    mutator(s)
    saveState(s)
  })
const readStateLocked = () => withStateLock(() => loadState())

function parseLabels(argv) {
  const labels = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--label' && i + 1 < argv.length) {
      const idx = argv[i + 1].indexOf('=')
      if (idx > 0) labels[argv[i + 1].slice(0, idx)] = argv[i + 1].slice(idx + 1)
      else labels[argv[i + 1]] = ''
      i++
    }
  }
  return labels
}

function parseLabelFilters(argv) {
  const filters = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--filter' && i + 1 < argv.length) {
      const f = argv[i + 1]
      if (f.startsWith('label=')) {
        const rest = f.slice('label='.length)
        const idx = rest.indexOf('=')
        if (idx > 0) filters.push([rest.slice(0, idx), rest.slice(idx + 1)])
        else filters.push([rest, null])
      }
      i++
    }
  }
  return filters
}

function matchesFilters(labels, filters) {
  return filters.every(([k, v]) => (v === null ? Object.prototype.hasOwnProperty.call(labels, k) : labels[k] === v))
}

const cmd = args[0]
const sub = args[1]

function main() {
if (cmd === 'version') {
  process.stdout.write('28.4.0\\n')
  process.exit(0)
}
if (cmd === 'image' && sub === 'inspect') {
  process.stdout.write(JSON.stringify({ Os: 'linux', Id: 'sha256:' + 'd'.repeat(64), Config: { Volumes: null } }))
  process.exit(0)
}
if (cmd === 'volume' && sub === 'create') {
  const name = args[args.length - 1]
  mutateState((state) => {
    state.volumes[name] = parseLabels(args)
  })
  process.stdout.write(name + '\\n')
  process.exit(0)
}
if (cmd === 'volume' && sub === 'inspect') {
  const state = readStateLocked()
  const name = args[args.length - 1]
  if (!state.volumes[name]) {
    process.stderr.write('Error: No such volume: ' + name + '\\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ Name: name, Labels: state.volumes[name] }))
  process.exit(0)
}
if (cmd === 'volume' && sub === 'ls') {
  const state = readStateLocked()
  const filters = parseLabelFilters(args)
  const matched = Object.entries(state.volumes)
    .filter(([, labels]) => matchesFilters(labels, filters))
    .map(([name]) => name)
  process.stdout.write(matched.join('\\n') + (matched.length ? '\\n' : ''))
  process.exit(0)
}
if (cmd === 'volume' && sub === 'rm') {
  mutateState((state) => {
    delete state.volumes[args[args.length - 1]]
  })
  process.exit(0)
}
if (cmd === 'run') {
  const name = args[args.indexOf('--name') + 1]
  mutateState((state) => {
    state.containers[name] = parseLabels(args)
  })
  process.stdout.write('cid-' + name + '\\n')
  process.exit(0)
}
if (cmd === 'container' && sub === 'inspect') {
  const state = readStateLocked()
  const name = args[args.length - 1]
  if (!state.containers[name]) {
    process.stderr.write('Error: No such container: ' + name + '\\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ Id: 'cid-' + name, Config: { Labels: state.containers[name] } }))
  process.exit(0)
}
if (cmd === 'ps') {
  const state = readStateLocked()
  const filters = parseLabelFilters(args)
  const matched = Object.entries(state.containers)
    .filter(([, labels]) => matchesFilters(labels, filters))
    .map(([name]) => name)
  process.stdout.write(matched.join('\\n') + (matched.length ? '\\n' : ''))
  process.exit(0)
}
if (cmd === 'rm' || (cmd === 'container' && sub === 'rm')) {
  const id = args[args.length - 1]
  mutateState((state) => {
    for (const k of Object.keys(state.containers)) {
      if (k === id || 'cid-' + k === id) delete state.containers[k]
    }
  })
  process.exit(0)
}
if (cmd === 'exec') {
  if (controlScriptPath && args.includes('/opt/orch/control.mjs')) {
    const child = spawn(process.execPath, [controlScriptPath], { stdio: 'inherit', env: { ...process.env, FAKE_ROLE: 'verifier-test' } })
    child.on('exit', (code) => process.exit(code ?? 0))
    return
  }
  if (args.includes('codex') && args.includes('--version')) {
    process.stdout.write('codex-cli 0.171.0\\n')
    process.exit(0)
  }
  if (args.includes('/opt/orch/test.py')) {
    process.stdout.write('ok 1 - verifier test\\n')
    process.exit(0)
  }
  const cmdStr = args[args.length - 1] || ''
  if (cmdStr.includes('SLOW_CMD')) {
    const sleepMs = ${JSON.stringify(opts.execSleepMs ?? 5000)}
    setTimeout(() => {
      process.stdout.write('finished-late\\n')
      process.exit(0)
    }, sleepMs)
    return
  }
  if (cmdStr.includes('ALIVE_CHECK')) {
    process.stdout.write('container-still-alive\\n')
    process.exit(0)
  }
  process.stdout.write(${JSON.stringify(opts.execOutput ?? 'ok\\n')})
  process.exit(0)
}
if (cmd === 'logs') {
  process.stdout.write('')
  process.exit(0)
}
process.exit(0)
}
main()
`,
    'utf8',
  )
  chmodSync(bin, 0o755)
  return bin
}

function makeTaskCard(opts: {
  id: string
  status: 'READY FOR AGENT' | 'BLOCKED'
  dependsOn: string
  writeSet: string
  protectedFiles?: string
  testFile?: string
}): string {
  const prot = opts.protectedFiles ?? '`src/core/protected.ts`'
  const testFile = opts.testFile ?? `tests/${opts.id.toLowerCase()}.test.ts`
  return `# Task Plan: ${opts.id}

ID: ${opts.id}
Status: ${opts.status}
Parent: FEAT-001
Requirements: FR-013
Depends on: ${opts.dependsOn}
Parallel group: None
Parallelization class: Sequential
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent builder
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/rework-reg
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
Rework regression fixture.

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

async function waiveAndApproveAll(host: Host, initId: string, slug: string, repoDir: string, tag: string) {
  const intentSha = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'intent.md')))
  const specSha = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'spec.md')))
  const planBundleSha = computePlanBundleSha256(repoDir, slug, { expectedSlug: slug })
  let planApproval: any
  for (const [docPath, sha] of [
    ['intent.md', intentSha],
    ['spec.md', specSha],
    [PLAN_BUNDLE_DOC_PATH, planBundleSha],
  ] as const) {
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
    .run(ticketId, threadId, 'worker-model', 'runtime')
  host.domain.db
    .prepare(
      'INSERT OR REPLACE INTO host_turns(id,owner,assignment,ids,text,turn,state,attempt,due,thread) VALUES(?,?,?,?,?,?,?,?,?,?)',
    )
    .run(`call-${ticketId}`, ticketId, assignmentId, '[]', 'work', turnId, 'active', 1, 0, threadId)
  host.domain.db
    .prepare(
      'INSERT INTO host_environment(ticket,assignment,imageRef,imageId,codexVersion,directory,branch,baseBranch,baseCommit) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(
      ticketId,
      assignmentId,
      'orch-local/codex-node:0.171.0',
      'sha256:' + 'a'.repeat(64),
      '0.171.0',
      workspace.directory,
      workspace.branch ?? null,
      workspace.baseBranch ?? null,
      workspace.baseCommit ?? null,
    )
  ;(host as any).live.set(ticketId, {
    session: { threadId, model: 'worker-model', interrupt: async () => {}, close: async () => {} },
    workspace,
  })
  return {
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

// ===========================================================================
// [BLOCKER] #1 — Multi-repo Docker container & volume isolation (Offline CLI)
// ===========================================================================

test('[BLOCKER #1] reapResearchContainers, reapVerificationRuntimes, and Host.initialize() scope Docker cleanup strictly per stateDir (offline label-aware Docker)', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rework-b1-offline-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const repoA = setupRepoWithOrigin(root, 'repo-a')
  const repoB = setupRepoWithOrigin(root, 'repo-b')
  const stateDirA = join(root, 'state-a')
  const stateDirB = join(root, 'state-b')

  // State label must be identical BEFORE and AFTER stateDir exists (even across symlinked tmpdir like /var -> /private/var).
  const labelABefore = researchStateLabel(stateDirA)
  const labelVerifyABefore = verificationStateLabel(stateDirA)
  assert.equal(labelABefore, labelVerifyABefore)
  mkdirSync(stateDirA, { recursive: true, mode: 0o700 })
  mkdirSync(stateDirB, { recursive: true, mode: 0o700 })
  assert.equal(researchStateLabel(stateDirA), labelABefore)
  assert.equal(verificationStateLabel(stateDirA), labelVerifyABefore)
  assert.notEqual(researchStateLabel(stateDirA), researchStateLabel(stateDirB))

  const dockerState = join(root, 'docker-state.json')
  const dockerLog = join(root, 'docker-log.jsonl')
  const fakeDocker = writeLabelAwareFakeDocker(root, dockerState, dockerLog)

  // Open live Research & Verification runtimes for Repo A and Repo B in the SAME Docker daemon.
  const resA = await openResearchContainer({
    repoDir: repoA.repoDir,
    stateDir: stateDirA,
    image: 'orch-local/codex-node:0.171.0',
    docker: fakeDocker,
  })
  const resB = await openResearchContainer({
    repoDir: repoB.repoDir,
    stateDir: stateDirB,
    image: 'orch-local/codex-node:0.171.0',
    docker: fakeDocker,
  })
  const verA = await openVerificationRuntime({
    ticketId: 'T-A1',
    stateDir: stateDirA,
    sourceGitDir: repoA.repoDir,
    verifiedCommit: repoA.baseCommit,
    image: 'orch-local/codex-node:0.171.0',
    apiKey: 'sk-test-a',
    allowedTestPaths: ['tests/**'],
    docker: fakeDocker,
  })
  const verB = await openVerificationRuntime({
    ticketId: 'T-B1',
    stateDir: stateDirB,
    sourceGitDir: repoB.repoDir,
    verifiedCommit: repoB.baseCommit,
    image: 'orch-local/codex-node:0.171.0',
    apiKey: 'sk-test-b',
    allowedTestPaths: ['tests/**'],
    docker: fakeDocker,
  })
  t.after(async () => {
    await resA.close().catch(() => {})
    await resB.close().catch(() => {})
    await verA.close().catch(() => {})
    await verB.close().catch(() => {})
  })

  const beforeState = JSON.parse(readFileSync(dockerState, 'utf8')) as {
    containers: Record<string, Record<string, string>>
    volumes: Record<string, Record<string, string>>
  }
  assert.equal(Object.keys(beforeState.containers).length, 6) // 2 research + 2*(verify main + sidecar)
  assert.equal(Object.keys(beforeState.volumes).length, 2) // 2 verify relay volumes

  // Starting/initializing Repo B Host MUST reap ONLY Repo B's containers & volumes, leaving Repo A 100% intact!
  const hostB = new Host(
    {
      actor: 'owner',
      repository: 'org/repo-b',
      repoDir: repoB.repoDir,
      image: 'orch-local/codex-node:0.171.0',
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
      codex: '/unused',
      allow: [],
      prepare: { kind: 'git', baseBranch: 'main' },
    } as Config,
    stateDirB,
    { docker: fakeDocker },
  )
  t.after(() => hostB.close())
  await hostB.initialize()

  const afterState = JSON.parse(readFileSync(dockerState, 'utf8')) as {
    containers: Record<string, Record<string, string>>
    volumes: Record<string, Record<string, string>>
  }
  // Repo A's live research container, verification container, sidecar, and relay volume MUST all survive!
  assert.ok(afterState.containers[resA.containerName], 'Repo A research container must survive Repo B initialize')
  assert.ok(afterState.containers[verA.containerName], 'Repo A verification container must survive Repo B initialize')
  assert.ok(afterState.containers[verA.sidecarName], 'Repo A verification sidecar must survive Repo B initialize')
  assert.ok(afterState.volumes[`${verA.containerName}-relay`], 'Repo A verification relay volume must survive Repo B initialize')
  assert.equal(existsSync(resA.tempRootDir), true, 'Repo A research temp copy must survive')
  assert.equal(existsSync(verA.tempRootDir), true, 'Repo A verification clone must survive')

  // Repo B's stale research container, verification container, sidecar, and relay volume MUST all be reaped!
  assert.equal(afterState.containers[resB.containerName], undefined, 'Repo B research container should be reaped')
  assert.equal(afterState.containers[verB.containerName], undefined, 'Repo B verification container should be reaped')
  assert.equal(afterState.containers[verB.sidecarName], undefined, 'Repo B verification sidecar should be reaped')
  assert.equal(afterState.volumes[`${verB.containerName}-relay`], undefined, 'Repo B verification relay volume should be reaped')
  assert.equal(existsSync(resB.tempRootDir), false, 'Repo B research temp dir should be reaped')
  assert.equal(existsSync(verB.tempRootDir), false, 'Repo B verification temp dir should be reaped')

  // Verify exact Docker CLI filter arguments passed by reapResearchContainers & reapVerificationRuntimes.
  const calls = readFileSync(dockerLog, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args: string[] })
  const stateLabelB = researchStateLabel(stateDirB)
  const researchPs = calls.find(
    (c) =>
      c.args[0] === 'ps' &&
      c.args.includes(`label=${RESEARCH_LABEL_KIND}`) &&
      c.args.includes(`label=${stateLabelB}`),
  )
  const verifyPs = calls.find(
    (c) =>
      c.args[0] === 'ps' &&
      c.args.includes(`label=${VERIFICATION_LABEL_KIND}`) &&
      c.args.includes(`label=${stateLabelB}`),
  )
  const verifyVolLs = calls.find(
    (c) =>
      c.args[0] === 'volume' &&
      c.args[1] === 'ls' &&
      c.args.includes(`label=${VERIFICATION_LABEL_KIND}`) &&
      c.args.includes(`label=${stateLabelB}`),
  )
  assert.ok(researchPs, 'reapResearchContainers must filter docker ps by both kind and stateDir label')
  assert.ok(verifyPs, 'reapVerificationRuntimes must filter docker ps by both kind and stateDir label')
  assert.ok(verifyVolLs, 'reapVerificationRuntimes must filter docker volume ls by both kind and stateDir label')
})

// ===========================================================================
// [BLOCKER] #1 — Multi-repo Docker container & volume isolation (REAL Docker)
// ===========================================================================

const realDockerImage = detectDockerImage()

test(
  '[BLOCKER #1] real Docker: Repo B reapResearchContainers & reapVerificationRuntimes leave Repo A live containers/volumes untouched while reaping Repo B',
  { skip: !realDockerImage, timeout: 90_000 },
  async (t) => {
    const root = mkdtempSync(join(homedir(), '.orch-rework-b1-docker-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const repoA = setupRepoWithOrigin(root, 'repo-a')
    const repoB = setupRepoWithOrigin(root, 'repo-b')
    const stateDirA = join(root, 'state-a')
    const stateDirB = join(root, 'state-b')
    mkdirSync(stateDirA, { recursive: true, mode: 0o700 })
    mkdirSync(stateDirB, { recursive: true, mode: 0o700 })

    const resA = await openResearchContainer({
      repoDir: repoA.repoDir,
      stateDir: stateDirA,
      image: realDockerImage!,
      lifetimeMs: 60_000,
    })
    const resB = await openResearchContainer({
      repoDir: repoB.repoDir,
      stateDir: stateDirB,
      image: realDockerImage!,
      lifetimeMs: 60_000,
    })
    const verA = await openVerificationRuntime({
      ticketId: 'T-REAL-A',
      stateDir: stateDirA,
      sourceGitDir: repoA.repoDir,
      verifiedCommit: repoA.baseCommit,
      image: realDockerImage!,
      apiKey: 'test-only-verify-a',
      allowedTestPaths: ['tests/**'],
    })
    const verB = await openVerificationRuntime({
      ticketId: 'T-REAL-B',
      stateDir: stateDirB,
      sourceGitDir: repoB.repoDir,
      verifiedCommit: repoB.baseCommit,
      image: realDockerImage!,
      apiKey: 'test-only-verify-b',
      allowedTestPaths: ['tests/**'],
    })
    t.after(async () => {
      await resA.close().catch(() => {})
      await resB.close().catch(() => {})
      await verA.close().catch(() => {})
      await verB.close().catch(() => {})
    })

    const reapedResB = await reapResearchContainers({ stateDir: stateDirB })
    const reapedVerB = await reapVerificationRuntimes({ stateDir: stateDirB })
    assert.equal(reapedResB.containersRemoved, 1)
    assert.equal(reapedVerB.containersRemoved, 2) // main + sidecar
    assert.equal(reapedVerB.volumesRemoved, 1) // relay volume

    // Repo B resources are gone in real Docker daemon.
    assert.notEqual(spawnSync('docker', ['container', 'inspect', resB.containerName], { stdio: 'ignore' }).status, 0)
    assert.notEqual(spawnSync('docker', ['container', 'inspect', verB.containerName], { stdio: 'ignore' }).status, 0)
    assert.notEqual(spawnSync('docker', ['container', 'inspect', verB.sidecarName], { stdio: 'ignore' }).status, 0)
    assert.notEqual(spawnSync('docker', ['volume', 'inspect', `${verB.containerName}-relay`], { stdio: 'ignore' }).status, 0)

    // Repo A's live containers & relay volume remain running and fully functional!
    assert.equal(spawnSync('docker', ['container', 'inspect', resA.containerName], { stdio: 'ignore' }).status, 0)
    assert.equal(spawnSync('docker', ['container', 'inspect', verA.containerName], { stdio: 'ignore' }).status, 0)
    assert.equal(spawnSync('docker', ['container', 'inspect', verA.sidecarName], { stdio: 'ignore' }).status, 0)
    assert.equal(spawnSync('docker', ['volume', 'inspect', `${verA.containerName}-relay`], { stdio: 'ignore' }).status, 0)

    const execA = await resA.exec('echo repo-a-research-alive')
    assert.equal(execA.code, 0)
    assert.equal(execA.output, 'repo-a-research-alive')

    const testA = await verA.runTest('echo repo-a-verify-alive')
    assert.equal(testA.code, 0)
    assert.match(testA.output, /repo-a-verify-alive/)
    const auditA = await verA.finalize()
    assert.equal(auditA.valid, true)
    assert.equal(auditA.workspaceCleaned, true)
  },
)

// ===========================================================================
// [BLOCKER] #2 — Live targetBaseRef for 3-dot merge-base protectedFiles diff
// ===========================================================================

test('[BLOCKER #2] Host verification fetches live targetBaseRef so synced sibling PR protectedFiles changes never false-positive, while Builder protected edits still immediately fail-drift', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-rework-b2-')))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir, originDir, baseCommit: c0 } = setupRepoWithOrigin(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  const slug = 'live-base-ref'
  writeDoc(repoDir, slug, 'intent.md', '# Intent\n\nVerify live targetBaseRef.\n', { expectedSlug: slug })
  writeDoc(repoDir, slug, 'spec.md', '# Spec\n\nConstraint #3 live 3-dot merge-base.\n', { expectedSlug: slug })
  writeDoc(
    repoDir,
    slug,
    'plan.md',
    `# Feature Execution Plan: Live Base Ref

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-013
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/rework-reg
Base revision: ${c0}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | None | Feature implementation |

## Human Checkpoints

None.
`,
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-001.md',
    makeTaskCard({
      id: 'TASK-001',
      status: 'READY FOR AGENT',
      dependsOn: 'None',
      writeSet: '`src/feature.ts`',
      protectedFiles: '`src/core/protected.ts`',
      testFile: 'tests/feature.test.ts',
    }),
    { expectedSlug: slug },
  )

  let stage1Calls = 0
  const stage2Packets: Stage2ColdPacket[] = []
  const stage1Runner: Stage1VerificationRunner = async (req) => {
    stage1Calls++
    return {
      status: 'pass',
      observedHead: req.verifiedCommit,
      changedFiles: [],
      commandsRun: ['node --test tests/app.test.ts'],
      summary: 'Stage 1 passed',
    }
  }
  const stage2Runner: Stage2CheckRunner = {
    openColdSession: async ({ runId, packet }) => {
      stage2Packets.push(packet)
      return {
        threadId: `s2-${runId}`,
        model: 'verifier-check-model',
        runTurn: async () => ({
          status: 'completed',
          submission: { verdict: 'pass', blockers: [], driftItems: [], whatWasNotChecked: 'None' },
        }),
        close: () => {},
      }
    },
  }

  const host = new Host(
    {
      actor: 'owner',
      repository: 'org/rework-reg',
      repoDir,
      image: 'orch-local/codex-node:0.171.0',
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
      codex: '/unused',
      allow: [],
      prepare: { kind: 'git', baseBranch: 'main' },
    } as Config,
    stateDir,
    {
      verifierStage1Runner: stage1Runner,
      verifierStage2Runner: stage2Runner,
    },
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Live Base Ref', slug })
  const initId = init.id
  const { planApproval } = await waiveAndApproveAll(host, initId, slug, repoDir, 'b2')

  const spawned = (await host.command('initiative-spawn', {
    initiative: initId,
    approvalId: planApproval.approval.id,
    deliverables: [{ deliverableId: 'D-001', selected: true }],
    id: 'spawn-b2-1',
  })) as { tickets: Array<{ ticketId: string }> }
  const ticketId = spawned.tickets[0].ticketId

  // Prepare real isolated ticket workspace at C0 (freezes workspace.baseCommit = C0).
  const ws = await prepareTicket({
    repoDir,
    stateDir,
    ticketId,
    prepare: { kind: 'git', baseBranch: 'main' },
  })
  assert.equal(ws.baseCommit, c0)
  assert.equal(ws.baseBranch, 'main')
  const worker = bindActiveWorkerTurn(host, ticketId, ws)

  // Sibling PR merges commit C1 onto remote origin `main` modifying `src/core/protected.ts`!
  const siblingDir = join(root, 'sibling-pr')
  runGit(root, ['clone', '-q', originDir, siblingDir])
  writeFileSync(join(siblingDir, 'src', 'core', 'protected.ts'), 'export const immutable = true\nexport const siblingMerged = 1\n')
  runGit(siblingDir, ['add', 'src/core/protected.ts'])
  runGit(siblingDir, ['commit', '-m', 'sibling PR updates protected file'])
  const c1 = runGit(siblingDir, ['rev-parse', 'HEAD'])
  assert.notEqual(c1, c0)
  runGit(siblingDir, ['push', '-q', 'origin', 'main'])

  // Builder syncs/merges C1 from origin into its ticket branch (without updating refs/remotes/origin/main in ws.gitDir)
  // and commits C2 modifying ONLY `src/feature.ts`.
  runGit(ws.directory, ['fetch', '--no-tags', originDir, 'refs/heads/main'])
  runGit(ws.directory, ['merge', '--no-edit', 'FETCH_HEAD'])
  writeFileSync(join(ws.directory, 'src', 'feature.ts'), 'export const feature = "clean"\n')
  runGit(ws.directory, ['add', 'src/feature.ts'])
  runGit(ws.directory, ['commit', '-m', 'feat: add feature after syncing main'])

  // Trigger Host verification: MUST NOT false-positive on src/core/protected.ts from synced sibling C1!
  const passRes = (await host.command('ticket-verify', {
    ticket: ticketId,
    action: 'run',
    id: 'verify-after-sibling-sync',
    wait: true,
  })) as { ok: boolean; result: { ok: boolean; stage: string; verdict: string; changedFiles: string[] } }
  assert.equal(passRes.ok, true)
  assert.equal(passRes.result.ok, true)
  assert.equal(passRes.result.stage, 'check')
  assert.equal(passRes.result.verdict, 'pass')
  assert.deepEqual(passRes.result.changedFiles, ['src/feature.ts'])
  assert.equal(stage1Calls, 1)
  assert.equal(stage2Packets.length, 1)
  assert.equal(stage2Packets[0].targetBaseRef, 'refs/remotes/origin/main')
  assert.equal(stage2Packets[0].mergeBase, c1)
  assert.deepEqual(stage2Packets[0].changedFiles, ['src/feature.ts'])

  // Now Builder ITSELF modifies src/core/protected.ts in C3 -> MUST immediately trigger protected_diff fail-drift!
  writeFileSync(
    join(ws.directory, 'src', 'core', 'protected.ts'),
    'export const immutable = false // unauthorized builder edit\n',
  )
  runGit(ws.directory, ['add', 'src/core/protected.ts'])
  runGit(ws.directory, ['commit', '-m', 'chore: unauthorized protected edit'])

  const s1BeforeFail = stage1Calls
  // Exercise via orchestrator_request_verify tool path as well as ticket-verify!
  const reqOut = (await host.tools.call(worker.ctx('orchestrator_request_verify', 'rv-c3-prot'), {
    summary: 'verify C3',
  })) as { ok: boolean; runId: string }
  assert.equal(reqOut.ok, true)
  // Wait for queued verification job to settle and inspect status!
  const deadline = Date.now() + 5_000
  let statusView: { latest?: { stage: string; verdict: string; driftItems: Array<{ file?: string }> } | null; activeJob?: unknown } = {}
  while (Date.now() < deadline) {
    statusView = (await host.command('ticket-verify', {
      ticket: ticketId,
      action: 'status',
    })) as typeof statusView
    if (!statusView.activeJob && statusView.latest?.stage === 'protected_diff') break
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal(statusView.latest?.stage, 'protected_diff')
  assert.equal(statusView.latest?.verdict, 'fail-drift')
  assert.ok(statusView.latest?.driftItems.some((d) => d.file === 'src/core/protected.ts'))
  assert.equal(stage1Calls, s1BeforeFail, 'protected_diff must halt before launching Stage 1')
  assert.equal(host.supervision.isPaused(ticketId), true)
})

// ===========================================================================
// [IMPORTANT] #1 — Slow research command timeout MUST NOT destroy container
// ===========================================================================

test('[IMPORTANT #1] single timed-out research exec keeps Research container alive for subsequent commands while sessionSignal still closes it (offline + ResearcherScheduler)', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rework-imp1-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir } = setupRepoWithOrigin(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  const dockerState = join(root, 'docker-state.json')
  const dockerLog = join(root, 'docker-log.jsonl')
  const fakeDocker = writeLabelAwareFakeDocker(root, dockerState, dockerLog, { execSleepMs: 5_000 })

  // 1. Direct container test: per-command AbortSignal kills ONLY that exec, NEVER calls close();
  //    subsequent exec succeeds; sessionSignal abort DOES close the container.
  const sessionAc = new AbortController()
  const rt = await openResearchContainer({
    repoDir,
    stateDir,
    image: 'orch-local/codex-node:0.171.0',
    lifetimeMs: 60_000,
    sessionSignal: sessionAc.signal,
    docker: fakeDocker,
  })
  const tempRoot = rt.tempRootDir
  t.after(() => rt.close())

  const cmdAc = new AbortController()
  setTimeout(() => cmdAc.abort(new Error('single command aborted')), 120)
  const slowRes = await rt.exec('SLOW_CMD', { timeoutMs: 30_000, signal: cmdAc.signal })
  assert.equal(slowRes.timedOut, true)
  assert.equal(slowRes.code, null)
  assert.equal(rt.closed, false, 'single command abort/timeout MUST NOT close Research container')
  assert.equal(existsSync(tempRoot), true, 'sanitized temp copy MUST remain intact while container is alive')

  const followUp = await rt.exec('ALIVE_CHECK')
  assert.equal(followUp.code, 0)
  assert.equal(followUp.timedOut, false)
  assert.equal(followUp.output, 'container-still-alive')

  // Session-level abort DOES cleanly close the container and delete the temp copy.
  sessionAc.abort(new Error('session ended'))
  await new Promise((ok) => setTimeout(ok, 80))
  assert.equal(rt.closed, true)
  assert.equal(existsSync(tempRoot), false)

  // 2. End-to-end through ResearcherScheduler with tight commandTimeoutMs:
  //    slow command #1 times out (exitCode 124), then command #2 in the SAME turn succeeds!
  let openedContainer: Awaited<ReturnType<typeof openResearchContainer>> | undefined
  const scheduler = new ResearcherScheduler({
    repoDir,
    timeoutMs: 15_000,
    commandTimeoutMs: 120,
    containerProvider: {
      open: async ({ runId, maxCopyBytes, maxCopyFiles, timeoutMs, signal }) => {
        openedContainer = await openResearchContainer({
          repoDir,
          stateDir,
          image: 'orch-local/codex-node:0.171.0',
          runId,
          maxCopyBytes,
          maxCopyFiles,
          lifetimeMs: timeoutMs,
          sessionSignal: signal,
          docker: fakeDocker,
        })
        return {
          available: true,
          container: {
            execReadonly: async (command, opts) => {
              const r = await openedContainer!.exec(command, opts)
              return {
                exitCode: r.code ?? (r.timedOut ? 124 : 1),
                stdout: r.output,
                stderr: r.timedOut ? 'Command timed out' : '',
                truncated: r.truncated,
              }
            },
            close: () => openedContainer!.close(),
          },
        }
      },
    },
    llmProvider: {
      openSession: async ({ execReadonly }) => {
        assert.ok(execReadonly)
        return {
          threadId: 'res-slow-then-ok',
          model: 'researcher-model',
          runTurn: async () => {
            const first = await execReadonly('SLOW_CMD', 120)
            assert.equal(first.exitCode, 124)
            assert.match(first.stderr, /timed out/i)
            assert.equal(openedContainer!.closed, false, 'container must still be alive after slow cmd timeout')

            const second = await execReadonly('ALIVE_CHECK')
            assert.equal(second.exitCode, 0)
            assert.equal(second.stdout, 'container-still-alive')

            return {
              status: 'completed',
              submission: {
                summary: 'Recovered after single slow command timeout',
                findings: [{ claim: 'Follow-up command succeeded in same container', citations: ['src/app.ts:1'] }],
                openQuestions: [],
                whatWasNotChecked: 'None',
              },
            }
          },
          close: () => {},
        }
      },
    },
  })
  const res = await scheduler.runResearch({
    initiativeId: 'init-imp1',
    question: 'Does container survive a slow command?',
  })
  assert.equal(res.ok, true)
  assert.equal(res.mode, 'container')
  assert.equal(openedContainer!.closed, true, 'container must close after research session completes')
})

test(
  '[IMPORTANT #1] real Docker: timed-out research exec keeps container alive for subsequent exec',
  { skip: !realDockerImage, timeout: 60_000 },
  async (t) => {
    const root = mkdtempSync(join(homedir(), '.orch-rework-imp1-docker-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const { repoDir } = setupRepoWithOrigin(root)
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })

    const rt = await openResearchContainer({
      repoDir,
      stateDir,
      image: realDockerImage!,
      lifetimeMs: 60_000,
    })
    t.after(() => rt.close())

    // Trigger both per-command signal abort AND inner timeout; container MUST stay alive!
    const ac = new AbortController()
    setTimeout(() => ac.abort(new Error('cmd timeout')), 250)
    const timed = await rt.exec('sleep 30', { timeoutMs: 400, signal: ac.signal })
    assert.equal(timed.timedOut, true)
    assert.equal(timed.code, null)
    assert.equal(rt.closed, false)
    assert.equal(existsSync(rt.tempRootDir), true)

    const next = await rt.exec('echo still-alive-after-timeout')
    assert.equal(next.code, 0, next.output)
    assert.equal(next.timedOut, false)
    assert.equal(next.output, 'still-alive-after-timeout')
  },
)

// ===========================================================================
// [IMPORTANT] #2 + [NIT] #1 — Per-turn token usage on auxiliary role spans
// (`verifier-test`, `verifier-check`, `researcher`) + `gitPath` passed to Stage 1
// ===========================================================================

test('[IMPORTANT #2 + NIT #1] auxiliary roles (verifier-test, verifier-check, researcher) record non-zero per-turn token usage on host_trace_spans and Stage 1 forwards gitPath', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-rework-imp2-')))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const { repoDir, baseCommit } = setupRepoWithOrigin(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  // Dual-mode fake Codex App Server script:
  // - WebSocket mode (`--listen ws://127.0.0.1:0 --ws-auth capability-token`) for `openMainTransport` (`verifier-check` & `researcher`)
  // - Stdio mode for in-container `verifier-test` (`control.mjs`)
  const fakeCodexPath = join(root, 'fake-codex-aux.mjs')
  writeFileSync(
    fakeCodexPath,
    `#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import readline from 'node:readline'

function argument(name) {
  const i = process.argv.indexOf(name)
  return i < 0 ? undefined : process.argv[i + 1]
}

let seq = 0
let nextCallId = 100
const threads = new Map()
const pendingToolReplies = new Map()

function handleMessage(msg, send) {
  if (!msg.method) {
    const done = pendingToolReplies.get(msg.id)
    if (done) {
      pendingToolReplies.delete(msg.id)
      done()
    }
    return
  }
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { userAgent: 'codex-orchestration/0.171.0 (aux-usage-fixture)' } })
    return
  }
  if (msg.method === 'thread/start') {
    const toolNames = Array.isArray(msg.params?.dynamicTools)
      ? msg.params.dynamicTools.map((t) => String(t?.name || ''))
      : []
    const role =
      process.env.FAKE_ROLE ||
      (toolNames.includes('verifier_submit_test')
        ? 'verifier-test'
        : toolNames.includes('verifier_submit_check')
          ? 'verifier-check'
          : 'researcher')
    const threadId = role + '-th-' + (++seq)
    threads.set(threadId, { role, model: msg.params?.model || role + '-model' })
    send({ id: msg.id, result: { thread: { id: threadId, status: { type: 'idle' } }, model: msg.params?.model || role + '-model' } })
    return
  }
  if (msg.method === 'turn/start') {
    const threadId = msg.params.threadId
    const turnId = 'turn-' + (++seq)
    const info = threads.get(threadId) || { role: 'researcher' }
    send({ id: msg.id, result: { turn: { id: turnId, status: 'inProgress' } } })

    const usageByRole = {
      'verifier-test': { totalTokens: 420, inputTokens: 300, cachedInputTokens: 60, outputTokens: 120 },
      'verifier-check': { totalTokens: 530, inputTokens: 400, cachedInputTokens: 100, outputTokens: 130 },
      researcher: { totalTokens: 640, inputTokens: 500, cachedInputTokens: 80, outputTokens: 140 },
    }
    const u = usageByRole[info.role] || { totalTokens: 250, inputTokens: 200, outputTokens: 50 }
    send({
      method: 'thread/tokenUsage/updated',
      params: { threadId, turnId, tokenUsage: { total: u, last: u } },
    })

    if (info.role === 'verifier-test') {
      const reqId = ++nextCallId
      pendingToolReplies.set(reqId, () => {
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
      })
      send({
        id: reqId,
        method: 'item/tool/call',
        params: {
          threadId,
          turnId,
          callId: 'call-vtest-' + seq,
          namespace: null,
          tool: 'verifier_submit_test',
          arguments: {
            status: 'pass',
            commandsRun: ['node --test tests/app.test.ts'],
            summary: 'All stage 1 tests passed',
            blockers: [],
            missingTestGaps: [],
            addedTestFiles: [],
          },
        },
      })
      return
    }
    if (info.role === 'verifier-check') {
      const reqId = ++nextCallId
      pendingToolReplies.set(reqId, () => {
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
      })
      send({
        id: reqId,
        method: 'item/tool/call',
        params: {
          threadId,
          turnId,
          callId: 'call-vcheck-' + seq,
          namespace: null,
          tool: 'verifier_submit_check',
          arguments: {
            verdict: 'pass',
            blockers: [],
            driftItems: [],
            whatWasNotChecked: 'None',
          },
        },
      })
      return
    }
    const evidence = JSON.stringify({
      summary: 'Verified src/app.ts version constant',
      findings: [{ claim: 'version equals 1', citations: [{ file: 'src/app.ts', line: 1 }] }],
      openQuestions: [],
      whatWasNotChecked: 'None',
    })
    send({
      method: 'item/completed',
      params: {
        threadId,
        turnId,
        item: {
          id: 'msg-' + seq,
          type: 'agentMessage',
          text: evidence,
        },
      },
    })
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
  }
}

const address = argument('--listen')
if (address) {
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
} else {
  const rl = readline.createInterface({ input: process.stdin })
  const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
  rl.on('line', (line) => {
    if (!line.trim()) return
    handleMessage(JSON.parse(line), send)
  })
}
`,
    'utf8',
  )
  chmodSync(fakeCodexPath, 0o755)

  // Wrapper git binary to verify [NIT] #1: openVerificationRuntime receives `gitPath: this.gitPath`.
  const gitLogPath = join(root, 'git-wrapper.log')
  const gitWrapperPath = join(root, 'git-wrapper.sh')
  writeFileSync(
    gitWrapperPath,
    `#!/bin/sh\necho "$*" >> ${JSON.stringify(gitLogPath)}\nexec git "$@"\n`,
    'utf8',
  )
  chmodSync(gitWrapperPath, 0o755)

  const dockerState = join(root, 'docker-state.json')
  const dockerLog = join(root, 'docker-log.jsonl')
  const fakeDocker = writeLabelAwareFakeDocker(root, dockerState, dockerLog, {
    controlScriptPath: fakeCodexPath,
  })

  const prevKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-rework-test-key'
  t.after(() => {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevKey
  })

  const slug = 'aux-trace-usage'
  writeDoc(repoDir, slug, 'intent.md', '# Intent\n\nVerify auxiliary trace token usage.\n', { expectedSlug: slug })
  writeDoc(repoDir, slug, 'spec.md', '# Spec\n\nOBS-001 per-turn usage.\n', { expectedSlug: slug })
  writeDoc(
    repoDir,
    slug,
    'plan.md',
    `# Feature Execution Plan: Aux Trace Usage

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-013, FR-014, OBS-001
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/rework-reg
Base revision: ${baseCommit}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | None | Aux trace deliverable |

## Human Checkpoints

None.
`,
    { expectedSlug: slug },
  )
  writeDoc(
    repoDir,
    slug,
    'plans/tasks/TASK-001.md',
    makeTaskCard({
      id: 'TASK-001',
      status: 'READY FOR AGENT',
      dependsOn: 'None',
      writeSet: '`src/app.ts`',
      testFile: 'tests/app.test.ts',
    }),
    { expectedSlug: slug },
  )

  // Real Host wiring (NO mock verifierStage1Runner / verifierStage2Runner / researcherLlmProvider!).
  const host = new Host(
    {
      actor: 'owner',
      repository: 'org/rework-reg',
      repoDir,
      image: 'orch-local/codex-node:0.171.0',
      provider: 'openai',
      modelKeyEnv: 'OPENAI_API_KEY',
      codex: fakeCodexPath,
      allow: [],
      prepare: { kind: 'git', baseBranch: 'main' },
    } as Config,
    stateDir,
    {
      docker: fakeDocker,
      gitPath: gitWrapperPath,
    },
  )
  t.after(() => host.close())

  const store = new InitiativeStore(host.domain.db)
  const init = store.create({ title: 'Aux Trace Usage', slug })
  const initId = init.id
  const { planApproval } = await waiveAndApproveAll(host, initId, slug, repoDir, 'imp2')

  // 1. Run real Host Repo Researcher (exercises createResearcherLlmProvider + host_trace_spans)!
  const researchOut = await host.researcher.runResearch({
    initiativeId: initId,
    question: 'What version is exported in src/app.ts?',
    forceHostReadonly: true,
  })
  assert.equal(researchOut.ok, true, researchOut.error ?? '')

  // 2. Spawn D-001, commit a clean change, and run real Stage 1 + Stage 2 verification!
  const spawned = (await host.command('initiative-spawn', {
    initiative: initId,
    approvalId: planApproval.approval.id,
    deliverables: [{ deliverableId: 'D-001', selected: true }],
    id: 'spawn-imp2-1',
  })) as { tickets: Array<{ ticketId: string }> }
  const ticketId = spawned.tickets[0].ticketId
  const ws = await prepareTicket({
    repoDir,
    stateDir,
    ticketId,
    prepare: { kind: 'git', baseBranch: 'main' },
  })
  writeFileSync(join(ws.directory, 'src', 'app.ts'), 'export const version = 2\n')
  runGit(ws.directory, ['add', 'src/app.ts'])
  runGit(ws.directory, ['commit', '-m', 'feat: bump version'])
  bindActiveWorkerTurn(host, ticketId, ws)

  const verRes = (await host.command('ticket-verify', {
    ticket: ticketId,
    action: 'run',
    id: 'verify-imp2-aux',
    wait: true,
  })) as { ok: boolean; result: { ok: boolean; stage: string; verdict: string; reason?: string } }
  assert.equal(verRes.ok, true, JSON.stringify(verRes))
  assert.equal(verRes.result.ok, true, JSON.stringify(verRes))
  assert.equal(verRes.result.stage, 'check')
  assert.equal(verRes.result.verdict, 'pass')

  // Assert ALL THREE auxiliary roles recorded non-zero tokens & usageJson on `host_trace_spans`!
  const spans = host.domain.db
    .prepare(
      "SELECT role, runRef, tokens, usageJson, status FROM host_trace_spans WHERE kind='turn' AND role IN ('verifier-test','verifier-check','researcher')",
    )
    .all() as Array<{
    role: string
    runRef: string | null
    tokens: number | null
    usageJson: string | null
    status: string
  }>
  const byRole = new Map(spans.map((s) => [s.role, s]))
  assert.equal(byRole.get('verifier-test')?.tokens, 420)
  assert.ok(byRole.get('verifier-test')?.runRef)
  assert.equal(JSON.parse(byRole.get('verifier-test')!.usageJson!).inputTokens, 300)

  assert.equal(byRole.get('verifier-check')?.tokens, 530)
  assert.ok(byRole.get('verifier-check')?.runRef)
  assert.equal(JSON.parse(byRole.get('verifier-check')!.usageJson!).inputTokens, 400)

  assert.equal(byRole.get('researcher')?.tokens, 640)
  assert.ok(byRole.get('researcher')?.runRef)
  assert.equal(JSON.parse(byRole.get('researcher')!.usageJson!).inputTokens, 500)

  // Assert [NIT] #1: `gitWrapperPath` was invoked for verification clone (`clone --bare --no-hardlinks`).
  assert.equal(existsSync(gitLogPath), true)
  const gitCalls = readFileSync(gitLogPath, 'utf8')
  assert.match(gitCalls, /clone --bare --no-hardlinks/, 'openVerificationRuntime must receive Host gitPath')
})

// ===========================================================================
// [NIT] #2 — approveRevision computes rearranged deliverable gate status
// against rev-2's own pending gates (not rev-1's approvedGateIds)
// ===========================================================================

test('[NIT #2] approveRevision sets rearranged deliverables depending on rev-2 gates to waiting_gate immediately even when rev-1 gate was approved', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-rework-nit2-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir, baseCommit } = setupRepoWithOrigin(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  const domain = openDomain(join(stateDir, 'host.sqlite'), {
    actorId: 'owner',
    repository: 'org/rework-reg',
  })
  t.after(() => domain.db.close())
  const initiatives = new InitiativeStore(domain.db)
  const revisions = new RevisionManager({ db: domain.db, initiatives, domain, stateDir })

  const slug = 'rev-gate-init'
  const init = initiatives.create({
    title: 'Rev Gate Init',
    slug,
    ownerTriggerId: 'trig-nit2',
  })
  initiatives.updateStage(init.id, 'spec')
  initiatives.updateStage(init.id, 'plan')
  initiatives.updateStage(init.id, 'executing')

  const writePlan = (ver: string) => {
    writeDoc(repoDir, slug, 'intent.md', `# Intent ${ver}\n\nGoal.\n`, { expectedSlug: slug })
    writeDoc(repoDir, slug, 'spec.md', `# Spec ${ver}\n\nSpec.\n`, { expectedSlug: slug })
    writeDoc(
      repoDir,
      slug,
      'plan.md',
      `# Feature Execution Plan: ${ver}

ID: FEAT-001
Type: Feature
Status: Draft
Version: ${ver}
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-012
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: ${ver}
Repository: org/rework-reg
Base revision: ${baseCommit}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | \`GATE-001\` | Core module ${ver} |
| \`D-002\` | \`TASK-002\` | \`D-001\`, \`GATE-001\` | None | Downstream module ${ver} |

## Human Checkpoints

### GATE-001
- Depends on: \`D-001\`
- Evidence: D-001 merged
- Unlocks: \`D-002\`
`,
      { expectedSlug: slug },
    )
    writeDoc(
      repoDir,
      slug,
      'plans/tasks/TASK-001.md',
      makeTaskCard({ id: 'TASK-001', status: 'READY FOR AGENT', dependsOn: 'None', writeSet: '`src/app.ts`' }),
      { expectedSlug: slug },
    )
    writeDoc(
      repoDir,
      slug,
      'plans/tasks/TASK-002.md',
      makeTaskCard({ id: 'TASK-002', status: 'BLOCKED', dependsOn: 'TASK-001', writeSet: '`src/feature.ts`' }),
      { expectedSlug: slug },
    )
  }

  // Establish rev-1 where D-001 is ALREADY merged and rev-1 GATE-001 is ALREADY approved!
  writePlan('0.1')
  const intentSha1 = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'intent.md')))
  const specSha1 = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'spec.md')))
  const bundle1 = computePlanBundleSha256(repoDir, slug, { expectedSlug: slug })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'intent.md', sha256: intentSha1, approver: 'owner' })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'spec.md', sha256: specSha1, approver: 'owner' })
  const planAppr1 = initiatives.recordApproval({
    initiativeId: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundle1,
    approver: 'owner',
  })
  const snap1 = freezeHandoffSnapshot({
    stateDir,
    repoDir,
    initiativeId: init.id,
    slug,
    chain: readApprovalChain(repoDir, initiatives, init),
    planApprovalId: planAppr1.id,
    spawnId: 'spawn-1',
    confirmedTasks: [{ title: 'D-001', scope: 'Core', deliverableId: 'D-001', taskIds: ['TASK-001'] }],
    plannedBaseCommit: baseCommit,
    actualBaseCommit: baseCommit,
  })
  revisions.ensureBaselineRevision(init.id, { snapshotDir: snap1.dir, planBundleSha256: bundle1, baseCommit })

  // Mark D-001 as merged and rev-1 GATE-001 as approved.
  initiatives.upsertDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-001',
    revisionId: 'rev-1',
    planBundleSha256: bundle1,
    summary: 'Core module 0.1',
    tasks: ['TASK-001'],
    dependsOn: [],
    gateAfter: 'GATE-001',
    expectedWriteSet: ['src/app.ts'],
    protectedFiles: ['src/core/protected.ts'],
    allowedTestPaths: ['tests/**'],
    verifyCommands: [],
    status: 'merged',
  })
  initiatives.upsertDeliverable({
    initiativeId: init.id,
    deliverableId: 'D-002',
    revisionId: 'rev-1',
    planBundleSha256: bundle1,
    summary: 'Downstream module 0.1',
    tasks: ['TASK-002'],
    dependsOn: ['D-001', 'GATE-001'],
    gateAfter: null,
    expectedWriteSet: ['src/feature.ts'],
    protectedFiles: ['src/core/protected.ts'],
    allowedTestPaths: ['tests/**'],
    verifyCommands: [],
    status: 'pending',
  })
  initiatives.upsertGate({
    initiativeId: init.id,
    gateId: 'GATE-001',
    revisionId: 'rev-1',
    planBundleSha256: bundle1,
    dependsOn: ['D-001'],
    evidence: 'D-001 merged',
    unlocks: ['D-002'],
    status: 'approved',
    approvedBy: 'owner',
  })

  // Open & approve rev-2 where rev-2 GATE-001 starts `pending`.
  revisions.createRevision({ initiativeId: init.id, draftStage: 'plan', actor: 'owner' })
  writePlan('0.2')
  const intentSha2 = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'intent.md')))
  const specSha2 = computeDocSha256(readFileSync(join(repoDir, 'docs', 'initiatives', slug, 'spec.md')))
  const bundle2 = computePlanBundleSha256(repoDir, slug, { expectedSlug: slug })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'intent.md', sha256: intentSha2, approver: 'owner' })
  initiatives.recordApproval({ initiativeId: init.id, docPath: 'spec.md', sha256: specSha2, approver: 'owner' })
  const planAppr2 = initiatives.recordApproval({
    initiativeId: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: bundle2,
    approver: 'owner',
  })
  const snap2 = freezeHandoffSnapshot({
    stateDir,
    repoDir,
    initiativeId: init.id,
    slug,
    chain: readApprovalChain(repoDir, initiatives, init),
    planApprovalId: planAppr2.id,
    spawnId: 'spawn-2',
    confirmedTasks: [{ title: 'D-002', scope: 'Downstream', deliverableId: 'D-002', taskIds: ['TASK-002'] }],
    plannedBaseCommit: baseCommit,
    actualBaseCommit: baseCommit,
  })
  const graph2 = parsePlanGraphFromDir(join(repoDir, 'docs', 'initiatives', slug))
  const approved = revisions.approveRevision({
    initiativeId: init.id,
    revisionId: 'rev-2',
    snapshotDir: snap2.dir,
    planBundleSha256: bundle2,
    baseCommit,
    actor: 'owner',
    planGraph: graph2,
  })

  const d2Rev2 = approved.rearrangedDeliverables.find((d) => d.deliverableId === 'D-002')
  assert.ok(d2Rev2, 'D-002 should be rearranged into rev-2')
  assert.equal(
    d2Rev2.status,
    'waiting_gate',
    'D-002 must start directly in waiting_gate because rev-2 GATE-001 is pending (never carry over rev-1 approvedGateIds)',
  )
})
