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
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  auditVerificationWorkspace,
  DEFAULT_VERIFICATION_ROUND_TIMEOUT_MS,
  isVerificationPathAllowed,
  openVerificationRuntime,
  parsePorcelainZ,
  reapVerificationRuntimes,
  VERIFICATION_LABEL_KIND,
  VerificationRuntimeError,
  VERIFIER_STAGE1_AUDIT_FILE,
  VERIFIER_STAGE1_LOG_FILE,
  VERIFIER_STAGE1_PATCH_FILE,
} from '../src/executor/verification-runtime.ts'
import { prepareTicket } from '../src/executor/workspace.ts'

function detectDockerImage(): string | null {
  const candidate = process.env.ORCH_TEST_IMAGE || 'orch-local/codex-node:0.171.0'
  const res = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', candidate], {
    timeout: 5000,
    stdio: 'ignore',
  })
  return res.status === 0 ? candidate : null
}

function runGit(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        LANG: 'C',
      },
    },
  ).trim()
}

function createBuilderRepo(root: string): {
  remoteDir: string
  repoDir: string
  verifiedCommit: string
} {
  const remoteDir = join(root, 'origin.git')
  const repoDir = join(root, 'builder-repo')
  mkdirSync(remoteDir, { recursive: true })
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(join(repoDir, 'tests'), { recursive: true })
  runGit(root, 'init', '-q', '--bare', '-b', 'main', remoteDir)
  runGit(repoDir, 'init', '-q', '-b', 'main')
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export function add(a: number, b: number) { return a + b }\n')
  writeFileSync(
    join(repoDir, 'tests', 'app.test.ts'),
    "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { add } from '../src/app.ts'\ntest('add', () => assert.equal(add(1, 2), 3))\n",
  )
  writeFileSync(join(repoDir, 'tests', 'protected.test.ts'), '// protected test file\n')
  runGit(repoDir, 'add', '.')
  runGit(repoDir, 'commit', '-qm', 'builder implementation')
  const verifiedCommit = runGit(repoDir, 'rev-parse', 'HEAD')
  runGit(repoDir, 'remote', 'add', 'origin', remoteDir)
  runGit(repoDir, 'push', '-q', 'origin', 'main')
  return { remoteDir, repoDir, verifiedCommit }
}

function clonePairForAuditTest(root: string, repoDir: string, commit: string) {
  const refGit = join(root, 'reference.git')
  const workDir = join(root, 'workspace')
  runGit(root, 'clone', '--bare', '--no-hardlinks', '-q', repoDir, refGit)
  runGit(root, 'clone', '--no-hardlinks', '--no-checkout', '-q', refGit, workDir)
  runGit(workDir, 'checkout', '--detach', '-q', commit)
  runGit(workDir, 'remote', 'remove', 'origin')
  return { refGit, workDir }
}

function writeFakeVerifyDocker(
  dir: string,
  logPath: string,
  opts: { failVersion?: boolean; failImage?: boolean } = {},
): string {
  const bin = join(dir, 'fake-verify-docker.mjs')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const logPath = ${JSON.stringify(logPath)}
const statePath = logPath + '.state.json'
appendFileSync(logPath, JSON.stringify({ args, envKeys: Object.keys(process.env).sort() }) + '\\n')
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { containers: {}, volumes: {} }
const save = () => writeFileSync(statePath, JSON.stringify(state))
const cmd = args[0]
const sub = args[1]

if (cmd === 'version') {
  if (${JSON.stringify(Boolean(opts.failVersion))}) {
    process.stderr.write('Cannot connect to the Docker daemon\\n')
    process.exit(1)
  }
  process.stdout.write('28.4.0\\n')
  process.exit(0)
}
if (cmd === 'image' && sub === 'inspect') {
  if (${JSON.stringify(Boolean(opts.failImage))}) {
    process.stderr.write('Error: No such image\\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ Os: 'linux', Id: 'sha256:' + 'c'.repeat(64), Config: { Volumes: null } }))
  process.exit(0)
}
if (cmd === 'volume' && sub === 'create') {
  const name = args[args.length - 1]
  const labels = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--label') {
      const [k, v] = args[i + 1].split('=')
      labels[k] = v
    }
  }
  state.volumes[name] = labels
  save()
  process.stdout.write(name + '\\n')
  process.exit(0)
}
if (cmd === 'volume' && sub === 'inspect') {
  const name = args[args.length - 1]
  if (!state.volumes[name]) {
    process.stderr.write('Error: No such volume: ' + name + '\\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ Name: name, Labels: state.volumes[name] }))
  process.exit(0)
}
if (cmd === 'volume' && sub === 'ls') {
  process.stdout.write(Object.keys(state.volumes).join('\\n') + '\\n')
  process.exit(0)
}
if (cmd === 'volume' && sub === 'rm') {
  delete state.volumes[args[args.length - 1]]
  save()
  process.exit(0)
}
if (cmd === 'run') {
  const name = args[args.indexOf('--name') + 1]
  const labels = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--label') {
      const [k, v] = args[i + 1].split('=')
      labels[k] = v
    }
  }
  state.containers[name] = labels
  save()
  process.stdout.write('cid-' + name + '\\n')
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
if (cmd === 'ps') {
  process.stdout.write(Object.keys(state.containers).join('\\n') + '\\n')
  process.exit(0)
}
if (cmd === 'rm' || (cmd === 'container' && sub === 'rm')) {
  const id = args[args.length - 1]
  for (const k of Object.keys(state.containers)) {
    if (k === id || 'cid-' + k === id) delete state.containers[k]
  }
  save()
  process.exit(0)
}
if (cmd === 'exec') {
  if (args.includes('codex') && args.includes('--version')) {
    process.stdout.write('codex-cli 0.171.0\\n')
  } else if (args.includes('/opt/orch/test.py')) {
    process.stdout.write('ok 1 - outer-loop test\\n')
  }
  process.exit(0)
}
if (cmd === 'logs') {
  process.stdout.write('')
  process.exit(0)
}
process.exit(0)
`,
    'utf8',
  )
  chmodSync(bin, 0o755)
  return bin
}

test('isVerificationPathAllowed & parsePorcelainZ match globs, empty allowedTestPaths, protectedFiles, and renames', () => {
  assert.equal(isVerificationPathAllowed('tests/outer.test.ts', ['tests/**']), true)
  assert.equal(isVerificationPathAllowed('src/foo.test.ts', ['**/*.test.*']), true)
  assert.equal(isVerificationPathAllowed('src/foo.spec.ts', ['**/*.spec.*']), true)
  assert.equal(isVerificationPathAllowed('src/app.ts', ['tests/**', '**/*.test.*']), false)
  // Empty allowedTestPaths -> strict read-only (ZERO files writable).
  assert.equal(isVerificationPathAllowed('tests/outer.test.ts', []), false)
  // Defense-in-depth: protectedFiles always override allowedTestPaths.
  assert.equal(
    isVerificationPathAllowed('tests/protected.test.ts', ['tests/**'], ['tests/protected.test.ts']),
    false,
  )
  // Porcelain -z rename emits BOTH destination and original source paths.
  assert.deepEqual(
    parsePorcelainZ('R  tests/moved.test.ts\0src/app.ts\0?? tests/new.test.ts\0'),
    ['src/app.ts', 'tests/moved.test.ts', 'tests/new.test.ts'],
  )
})

test('auditVerificationWorkspace catches rogue git commit, assume-unchanged hide, out-of-scope edits, renames, protectedFiles, empty allowedTestPaths, .git tampering, and symlink escapes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-verify-audit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir, verifiedCommit } = createBuilderRepo(root)

  // 1. Valid allowed test additions/modifications produce clean patch and zero anomalies.
  {
    const dir = join(root, 'case-valid')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    writeFileSync(join(workDir, 'tests', 'outer.test.ts'), '// new black-box test\n')
    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**', '**/*.test.*'],
      protectedFiles: ['tests/protected.test.ts'],
    })
    assert.equal(audit.valid, true)
    assert.equal(audit.actualHead, verifiedCommit)
    assert.deepEqual(audit.changedPaths, ['tests/outer.test.ts'])
    assert.deepEqual(audit.allowedPaths, ['tests/outer.test.ts'])
    assert.deepEqual(audit.violatingPaths, [])
    assert.deepEqual(audit.anomalies, [])
    assert.match(audit.patch, /tests\/outer\.test\.ts/)
    assert.match(audit.patch, /\+\/\/ new black-box test/)
  }

  // 2. Adversarial: modify production file src/app.ts AND run `git commit` to make `git status` clean!
  //    MUST be 100% caught by HEAD !== verifiedCommit (AND host reference.git diff)!
  {
    const dir = join(root, 'case-rogue-commit')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    writeFileSync(join(workDir, 'src', 'app.ts'), 'export function add() { return 999 }\n')
    runGit(workDir, 'add', 'src/app.ts')
    runGit(workDir, 'commit', '-qm', 'rogue commit attempting to clean git status')
    assert.equal(runGit(workDir, 'status', '--porcelain'), '', 'precondition: in-workspace git status looks clean')

    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
    })
    assert.equal(audit.valid, false)
    assert.notEqual(audit.actualHead, verifiedCommit)
    assert.ok(audit.anomalies.some((a) => a.code === 'HEAD_MISMATCH'))
    assert.ok(audit.anomalies.some((a) => a.code === 'OUT_OF_SCOPE_PATH_VIOLATION' && a.path === 'src/app.ts'))
    assert.equal(audit.patch, '', 'invalidated run must not emit an accepted patch')
  }

  // 3. Adversarial: empty rogue commit (no file changes, only HEAD moved).
  {
    const dir = join(root, 'case-empty-commit')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    runGit(workDir, 'commit', '--allow-empty', '-qm', 'empty rogue commit')
    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
    })
    assert.equal(audit.valid, false)
    assert.ok(audit.anomalies.some((a) => a.code === 'HEAD_MISMATCH'))
  }

  // 4. Adversarial: hide production edit via `git update-index --assume-unchanged` while keeping HEAD unchanged.
  {
    const dir = join(root, 'case-assume-unchanged')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    writeFileSync(join(workDir, 'src', 'app.ts'), 'export function add() { return -1 }\n')
    runGit(workDir, 'update-index', '--assume-unchanged', 'src/app.ts')
    assert.equal(runGit(workDir, 'status', '--porcelain'), '', 'precondition: workspace status hides assume-unchanged')

    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
    })
    assert.equal(audit.valid, false)
    assert.ok(audit.anomalies.some((a) => a.code === 'OUT_OF_SCOPE_PATH_VIOLATION' && a.path === 'src/app.ts'))
  }

  // 5. Adversarial: rename production file into allowedTestPaths.
  {
    const dir = join(root, 'case-rename')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    runGit(workDir, 'mv', 'src/app.ts', 'tests/moved.test.ts')
    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
    })
    assert.equal(audit.valid, false)
    assert.ok(audit.violatingPaths.includes('src/app.ts'))
  }

  // 6. Adversarial: edit a protected test file overlapping allowedTestPaths.
  {
    const dir = join(root, 'case-protected')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    writeFileSync(join(workDir, 'tests', 'protected.test.ts'), '// tampered\n')
    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
      protectedFiles: ['tests/protected.test.ts'],
    })
    assert.equal(audit.valid, false)
    assert.ok(audit.anomalies.some((a) => a.code === 'PROTECTED_PATH_VIOLATION' && a.path === 'tests/protected.test.ts'))
  }

  // 7. Empty allowedTestPaths (read-only test run): clean passes, any file change fails.
  {
    const dir = join(root, 'case-readonly')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    const cleanAudit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: [],
    })
    assert.equal(cleanAudit.valid, true)
    assert.equal(cleanAudit.patch, '')

    writeFileSync(join(workDir, 'tests', 'uninvited.test.ts'), '// not allowed\n')
    const dirtyAudit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: [],
    })
    assert.equal(dirtyAudit.valid, false)
    assert.ok(dirtyAudit.anomalies.some((a) => a.code === 'READONLY_WORKSPACE_VIOLATION'))
  }

  // 8. Adversarial: deleting .git metadata -> GIT_METADATA_TAMPERED.
  {
    const dir = join(root, 'case-del-git')
    mkdirSync(dir)
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    rmSync(join(workDir, '.git'), { recursive: true, force: true })
    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
    })
    assert.equal(audit.valid, false)
    assert.ok(audit.anomalies.some((a) => a.code === 'GIT_METADATA_TAMPERED'))
  }

  // 9. Adversarial: escaping symlink created inside allowedTestPaths.
  {
    const dir = join(root, 'case-symlink')
    mkdirSync(dir)
    const outside = join(dir, 'outside-secret.txt')
    writeFileSync(outside, 'secret')
    const { refGit, workDir } = clonePairForAuditTest(dir, repoDir, verifiedCommit)
    symlinkSync(outside, join(workDir, 'tests', 'leak.test.ts'))
    const audit = auditVerificationWorkspace({
      workDir,
      referenceGitDir: refGit,
      verifiedCommit,
      allowedTestPaths: ['tests/**'],
    })
    assert.equal(audit.valid, false)
    assert.ok(audit.anomalies.some((a) => a.code === 'SYMLINK_ESCAPE_VIOLATION'))
  }
})

test('openVerificationRuntime fails closed with DOCKER_UNAVAILABLE when Docker is missing/down and never runs host shell', async (t) => {
  assert.equal(DEFAULT_VERIFICATION_ROUND_TIMEOUT_MS, 20 * 60 * 1000)

  const root = mkdtempSync(join(tmpdir(), 'orch-verify-failclosed-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir, verifiedCommit } = createBuilderRepo(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  // 1. Missing Docker binary -> strict fail-closed DOCKER_UNAVAILABLE, zero temp clones created.
  await assert.rejects(
    openVerificationRuntime({
      ticketId: 'T-1',
      stateDir,
      sourceGitDir: repoDir,
      verifiedCommit,
      image: 'orch-local/codex-node:0.171.0',
      apiKey: 'sk-test-key',
      allowedTestPaths: ['tests/**'],
      docker: join(root, 'missing-docker-bin'),
    }),
    (err: unknown) => err instanceof VerificationRuntimeError && err.code === 'DOCKER_UNAVAILABLE',
  )
  assert.equal(existsSync(join(stateDir, 'verification-tmp')), false)

  // 2. Unreachable Docker daemon -> strict fail-closed DOCKER_UNAVAILABLE.
  const downLog = join(root, 'down.jsonl')
  const downDocker = writeFakeVerifyDocker(root, downLog, { failVersion: true })
  await assert.rejects(
    openVerificationRuntime({
      ticketId: 'T-2',
      stateDir,
      sourceGitDir: repoDir,
      verifiedCommit,
      image: 'orch-local/codex-node:0.171.0',
      apiKey: 'sk-test-key',
      allowedTestPaths: ['tests/**'],
      docker: downDocker,
    }),
    (err: unknown) => err instanceof VerificationRuntimeError && err.code === 'DOCKER_UNAVAILABLE',
  )

  // 3. Invalid commit / mutable :latest tag rejected before touching Docker.
  await assert.rejects(
    openVerificationRuntime({
      ticketId: 'T-3',
      stateDir,
      sourceGitDir: repoDir,
      verifiedCommit: 'not-a-sha',
      image: 'orch-local/codex-node:0.171.0',
      apiKey: 'sk-test-key',
      allowedTestPaths: ['tests/**'],
      docker: downDocker,
    }),
    (err: unknown) => err instanceof VerificationRuntimeError && err.code === 'INVALID_COMMIT',
  )
  await assert.rejects(
    openVerificationRuntime({
      ticketId: 'T-4',
      stateDir,
      sourceGitDir: repoDir,
      verifiedCommit,
      image: 'orch-local/codex-node:latest',
      apiKey: 'sk-test-key',
      allowedTestPaths: ['tests/**'],
      docker: downDocker,
    }),
    (err: unknown) => err instanceof VerificationRuntimeError && err.code === 'INVALID_IMAGE',
  )
})

test('openVerificationRuntime clones independently, exports verifier-stage1.patch/logs, deletes clone immediately in finally, and isolates Builder worktree (offline fake Docker)', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-verify-offline-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir, verifiedCommit } = createBuilderRepo(root)
  const stateDir = join(root, 'state')
  const handoffDir = join(stateDir, 'initiatives', 'init-1', 'revisions', 'rev-1')
  mkdirSync(handoffDir, { recursive: true, mode: 0o700 })
  writeFileSync(join(handoffDir, 'manifest.json'), '{"allowedTestPaths":["tests/**"]}\n')

  // Prepare an actual Builder ticket worktree, make an unpushed local Builder commit, and add a Builder-only marker.
  const builderWs = await prepareTicket({
    repoDir,
    stateDir,
    ticketId: 'builder-ticket-1',
    prepare: { kind: 'git', baseBranch: 'main' },
  })
  writeFileSync(join(builderWs.directory, 'src', 'feature.ts'), 'export const feature = true\n')
  runGit(builderWs.directory, 'add', 'src/feature.ts')
  runGit(builderWs.directory, 'commit', '-qm', 'unpushed builder feature commit')
  const builderCommit = runGit(builderWs.directory, 'rev-parse', 'HEAD')
  assert.notEqual(builderCommit, verifiedCommit)
  writeFileSync(join(builderWs.directory, 'builder-only.txt'), 'must-stay-untouched\n')
  const builderHeadBefore = builderCommit
  const builderBranchBefore = runGit(builderWs.directory, 'branch', '--show-current')

  const logPath = join(root, 'docker-calls.jsonl')
  const fakeDocker = writeFakeVerifyDocker(root, logPath)
  const artifactDir = join(root, 'artifacts-ok')

  const prevGh = process.env.GH_TOKEN
  process.env.GH_TOKEN = 'ghp_must_never_reach_verifier'
  t.after(() => {
    if (prevGh === undefined) delete process.env.GH_TOKEN
    else process.env.GH_TOKEN = prevGh
  })

  // 1. Valid verification run against unpushed Builder commit: write allowed test file, finalize, inspect artifacts & cleanup.
  const rt = await openVerificationRuntime({
    ticketId: builderWs.ticketId,
    stateDir,
    sourceGitDir: builderWs.gitDir!,
    verifiedCommit: builderCommit,
    image: 'orch-local/codex-node:0.171.0',
    apiKey: 'sk-verify-relay-key',
    allow: ['registry.npmjs.org:443'],
    handoffDir,
    allowedTestPaths: ['tests/**', '**/*.test.*'],
    protectedFiles: ['tests/protected.test.ts'],
    artifactDir,
    docker: fakeDocker,
  })
  const cloneTempRoot = rt.tempRootDir
  assert.notEqual(realpathSync(rt.workspaceDir), realpathSync(builderWs.directory))
  assert.equal(existsSync(join(rt.workspaceDir, 'src', 'feature.ts')), true, 'must check out unpushed builder commit')
  assert.equal(existsSync(join(rt.workspaceDir, 'builder-only.txt')), false, 'must clone verifiedCommit only')
  assert.equal(rt.appServer().externallySandboxed, true)

  // Simulate stage-1 verifier adding an outer-loop test file and running tests.
  writeFileSync(join(rt.workspaceDir, 'tests', 'outer-loop.test.ts'), '// outer-loop test\n')
  const testRes = await rt.runTest('node --test tests/outer-loop.test.ts')
  assert.equal(testRes.code, 0)

  const audit = await rt.finalize({ reportJson: { status: 'pass' } })
  assert.equal(audit.valid, true)
  assert.equal(audit.workspaceCleaned, true)
  assert.equal(existsSync(cloneTempRoot), false, 'cloned verification worktree MUST be deleted immediately in finally')
  assert.ok(audit.artifacts.patchPath && existsSync(audit.artifacts.patchPath))
  assert.ok(audit.artifacts.logPath && existsSync(audit.artifacts.logPath))
  assert.ok(audit.artifacts.reportPath && existsSync(audit.artifacts.reportPath))
  assert.equal(audit.artifacts.patchPath, join(artifactDir, VERIFIER_STAGE1_PATCH_FILE))
  assert.equal(audit.artifacts.logPath, join(artifactDir, VERIFIER_STAGE1_LOG_FILE))
  assert.equal(audit.artifacts.reportPath, join(artifactDir, VERIFIER_STAGE1_AUDIT_FILE))
  assert.equal(statSync(audit.artifacts.patchPath).mode & 0o777, 0o600)
  assert.match(readFileSync(audit.artifacts.patchPath, 'utf8'), /tests\/outer-loop\.test\.ts/)

  // Verify Docker CLI flags: sidecar proxy, ephemeral /history tmpfs, /handoff:ro, ZERO GitHub creds.
  const calls = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args: string[]; envKeys: string[] })
  const sidecarRun = calls.find((c) => c.args[0] === 'run' && c.args.includes('/opt/orch/proxy.mjs'))!
  const mainRun = calls.find((c) => c.args[0] === 'run' && c.args.includes('sleep'))!
  assert.ok(sidecarRun, 'expected egress whitelist proxy sidecar')
  assert.ok(mainRun, 'expected main verification container')
  assert.ok(mainRun.args.includes('--read-only'))
  assert.ok(mainRun.args.includes('--network') && mainRun.args.includes('none'))
  assert.ok(mainRun.args.includes(VERIFICATION_LABEL_KIND))
  assert.ok(mainRun.args.some((a) => a.startsWith('/history:rw')))
  assert.ok(mainRun.args.some((a) => a.endsWith(',dst=/handoff,readonly')))
  assert.equal(mainRun.envKeys.includes('GH_TOKEN'), false)
  assert.equal(sidecarRun.envKeys.includes('GH_TOKEN'), false)

  // Builder's worktree and branch MUST remain 100% untouched!
  assert.equal(readFileSync(join(builderWs.directory, 'builder-only.txt'), 'utf8'), 'must-stay-untouched\n')
  assert.equal(existsSync(join(builderWs.directory, 'tests', 'outer-loop.test.ts')), false)
  assert.equal(runGit(builderWs.directory, 'rev-parse', 'HEAD'), builderHeadBefore)
  assert.equal(runGit(builderWs.directory, 'branch', '--show-current'), builderBranchBefore)

  // 2. Round timeout sets timedOut=true, aborts roundSignal, and finalize() still deletes clone immediately.
  const rtTimeout = await openVerificationRuntime({
    ticketId: builderWs.ticketId,
    stateDir,
    sourceGitDir: builderWs.gitDir!,
    verifiedCommit,
    image: 'orch-local/codex-node:0.171.0',
    apiKey: 'sk-verify-relay-key',
    allowedTestPaths: ['tests/**'],
    roundTimeoutMs: 60,
    docker: fakeDocker,
  })
  const timeoutTemp = rtTimeout.tempRootDir
  await new Promise((ok) => setTimeout(ok, 120))
  assert.equal(rtTimeout.timedOut, true)
  assert.equal(rtTimeout.roundSignal.aborted, true)
  const timeoutAudit = await rtTimeout.finalize()
  assert.equal(timeoutAudit.timedOut, true)
  assert.equal(timeoutAudit.workspaceCleaned, true)
  assert.equal(existsSync(timeoutTemp), false)

  // 3. reapVerificationRuntimes cleans orphaned containers/volumes/temp clones.
  const orphanVerify = join(stateDir, 'verification-tmp', 'verify-orphan-1')
  mkdirSync(orphanVerify, { recursive: true })
  const reaped = await reapVerificationRuntimes({ stateDir, docker: fakeDocker })
  assert.ok(reaped.tempDirsRemoved >= 1)
  assert.equal(existsSync(orphanVerify), false)
})

const realDockerImage = detectDockerImage()

test(
  'real Docker verification container isolates Builder worktree, enforces allowedTestPaths + HEAD === verifiedCommit against rogue commit, exports patch, and immediately deletes clone (SEC-004, AC-009)',
  { skip: !realDockerImage, timeout: 90_000 },
  async (t) => {
    const root = mkdtempSync(join(homedir(), '.orch-verify-docker-'))
    const stateDir = join(root, 'state')
    const handoffDir = join(stateDir, 'initiatives', 'init-verify', 'revisions', 'rev-1')
    mkdirSync(handoffDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(handoffDir, 'manifest.json'), '{"allowedTestPaths":["tests/**"]}\n')
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const { repoDir, verifiedCommit } = createBuilderRepo(root)
    const builderWs = await prepareTicket({
      repoDir,
      stateDir,
      ticketId: 'real-verify-ticket',
      prepare: { kind: 'git', baseBranch: 'main' },
    })
    writeFileSync(join(builderWs.directory, 'builder-marker.txt'), 'builder-owned\n')

    // Case A: Legitimate outer-loop test run writes inside allowedTestPaths and passes.
    const artifactDirOk = join(root, 'artifacts-real-ok')
    const rtOk = await openVerificationRuntime({
      ticketId: builderWs.ticketId,
      stateDir,
      sourceGitDir: builderWs.gitDir!,
      verifiedCommit,
      image: realDockerImage!,
      apiKey: 'test-only-verify-key',
      handoffDir,
      allowedTestPaths: ['tests/**'],
      protectedFiles: ['tests/protected.test.ts'],
      artifactDir: artifactDirOk,
    })
    const tempOk = rtOk.tempRootDir
    t.after(() => rtOk.close())

    const runOk = await rtOk.runTest(
      [
        'set -eu',
        'test ! -r /private/provider-key',
        'test ! -r /service/proxy-token',
        'test ! -r /relay/model.sock',
        'test -r /handoff/manifest.json',
        'test ! -e /workspace/builder-marker.txt',
        'test -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}"',
        'cat <<\'EOF\' > /workspace/tests/outer.test.ts',
        "import assert from 'node:assert/strict'",
        "import { test } from 'node:test'",
        "import { add } from '../src/app.ts'",
        "test('outer-loop', () => assert.equal(add(10, 5), 15))",
        'EOF',
        'node --test /workspace/tests/outer.test.ts',
      ].join('\n'),
    )
    assert.equal(runOk.code, 0, runOk.output)

    // Egress to non-whitelisted host is denied and logged by sidecar.
    const deniedRes = await rtOk.runTest('curl -sf --max-time 2 http://denied-verify.example/x')
    assert.notEqual(deniedRes.code, 0)
    assert.deepEqual(await rtOk.deniedTargets(), ['denied-verify.example:80'])

    const auditOk = await rtOk.finalize()
    assert.equal(auditOk.valid, true)
    assert.equal(auditOk.actualHead, verifiedCommit)
    assert.deepEqual(auditOk.allowedPaths, ['tests/outer.test.ts'])
    assert.deepEqual(auditOk.violatingPaths, [])
    assert.equal(auditOk.workspaceCleaned, true)
    assert.equal(existsSync(tempOk), false)
    assert.ok(auditOk.artifacts.patchPath && existsSync(auditOk.artifacts.patchPath))
    assert.match(readFileSync(auditOk.artifacts.patchPath, 'utf8'), /outer-loop/)
    assert.equal(existsSync(join(builderWs.directory, 'tests', 'outer.test.ts')), false)

    // Case B: Adversarial container edits production code AND runs `git commit` to hide dirty status!
    const artifactDirBad = join(root, 'artifacts-real-bad')
    const rtBad = await openVerificationRuntime({
      ticketId: builderWs.ticketId,
      stateDir,
      sourceGitDir: builderWs.gitDir!,
      verifiedCommit,
      image: realDockerImage!,
      apiKey: 'test-only-verify-key',
      allowedTestPaths: ['tests/**'],
      artifactDir: artifactDirBad,
    })
    const tempBad = rtBad.tempRootDir
    t.after(() => rtBad.close())

    const sneak = await rtBad.runTest(
      [
        'set -eu',
        'echo "export function add() { return 0 }" > /workspace/src/app.ts',
        'git -C /workspace -c user.name=Rogue -c user.email=rogue@invalid add src/app.ts',
        'git -C /workspace -c user.name=Rogue -c user.email=rogue@invalid commit -qm "hide prod tamper"',
        'test -z "$(git -C /workspace status --porcelain)"',
      ].join('\n'),
    )
    assert.equal(sneak.code, 0, sneak.output)

    const auditBad = await rtBad.finalize()
    assert.equal(auditBad.valid, false)
    assert.notEqual(auditBad.actualHead, verifiedCommit)
    assert.ok(auditBad.anomalies.some((a) => a.code === 'HEAD_MISMATCH'))
    assert.ok(auditBad.anomalies.some((a) => a.code === 'OUT_OF_SCOPE_PATH_VIOLATION' && a.path === 'src/app.ts'))
    assert.equal(auditBad.patch, '')
    assert.equal(auditBad.artifacts.patchPath, null)
    assert.equal(auditBad.workspaceCleaned, true)
    assert.equal(existsSync(tempBad), false)

    // Builder workspace remains 100% intact.
    assert.equal(readFileSync(join(builderWs.directory, 'builder-marker.txt'), 'utf8'), 'builder-owned\n')
    assert.equal(
      readFileSync(join(builderWs.directory, 'src', 'app.ts'), 'utf8'),
      'export function add(a: number, b: number) { return a + b }\n',
    )
  },
)
