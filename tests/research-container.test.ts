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
import {
  buildSanitizedResearchCopy,
  isDegradableResearchError,
  MAX_RESEARCH_COPY_BYTES,
  MAX_RESEARCH_COPY_FILES,
  openResearchContainer,
  reapResearchContainers,
  RESEARCH_CONTAINER_REPO_PATH,
  RESEARCH_LABEL_KIND,
  ResearchContainerError,
} from '../src/executor/research-runtime.ts'

function detectDockerImage(): string | null {
  const candidate = process.env.ORCH_TEST_IMAGE || 'orch-local/codex-node:0.171.0'
  const res = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', candidate], {
    timeout: 5000,
    stdio: 'ignore',
  })
  return res.status === 0 ? candidate : null
}

function createFixtureRepo(root: string): { repoDir: string; outsideFile: string } {
  const repoDir = join(root, 'repo')
  const outsideFile = join(root, 'host-secret.txt')
  writeFileSync(outsideFile, 'HOST_OUTSIDE_SECRET_DO_NOT_LEAK\n')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(join(repoDir, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(join(repoDir, '.next', 'cache'), { recursive: true })
  mkdirSync(join(repoDir, 'certs'), { recursive: true })
  mkdirSync(join(repoDir, 'keys'), { recursive: true })
  mkdirSync(join(repoDir, 'config'), { recursive: true })
  mkdirSync(join(repoDir, 'ignored-dir'), { recursive: true })

  writeFileSync(join(repoDir, '.gitignore'), 'ignored-dir/\n*.log\n')
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const answer = 42\n')
  writeFileSync(join(repoDir, 'src', 'helper.ts'), 'export const greet = () => "hello"\n')
  writeFileSync(join(repoDir, 'ignored-dir', 'skip.txt'), 'ignored by gitignore\n')
  writeFileSync(join(repoDir, 'debug.log'), 'ignored log\n')
  writeFileSync(join(repoDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
  writeFileSync(join(repoDir, '.next', 'cache', 'chunk.js'), 'cache\n')

  // Sensitive files — tracked AND untracked — must ALL be physically stripped.
  writeFileSync(join(repoDir, '.env'), 'OPENAI_API_KEY=sk-secret-env\n')
  writeFileSync(join(repoDir, '.env.local'), 'SECRET=local\n')
  writeFileSync(join(repoDir, '.envrc'), 'export TOKEN=secret\n')
  writeFileSync(join(repoDir, '.env_local'), 'LOCAL=1\n')
  writeFileSync(join(repoDir, 'certs', 'tls.pem'), '-----BEGIN CERTIFICATE-----\n')
  writeFileSync(join(repoDir, 'certs', 'server.key'), '-----BEGIN PRIVATE KEY-----\n')
  writeFileSync(join(repoDir, 'keys', 'id_rsa'), 'PRIVATE RSA KEY\n')
  writeFileSync(join(repoDir, 'keys', 'id_rsa.pub'), 'ssh-rsa AAA\n')
  writeFileSync(join(repoDir, 'config', 'db_credentials.json'), '{"password":"pw"}\n')

  // Symlinks: escaping symlink, symlink to sensitive file, and safe in-repo file symlink.
  symlinkSync(outsideFile, join(repoDir, 'escape-link.txt'))
  symlinkSync(join(repoDir, '.env'), join(repoDir, 'env-alias.txt'))
  symlinkSync(join(repoDir, 'src', 'helper.ts'), join(repoDir, 'src', 'helper-link.ts'))

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repoDir })
  // Deliberately force-track sensitive files and node_modules to verify physical stripping even when tracked!
  execFileSync('git', ['add', '-f', '.gitignore', 'src/app.ts', 'src/helper.ts', 'src/helper-link.ts', '.env', '.envrc', 'certs/tls.pem', 'certs/server.key', 'keys/id_rsa', 'config/db_credentials.json', 'node_modules/pkg/index.js', 'escape-link.txt', 'env-alias.txt'], {
    cwd: repoDir,
  })
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: repoDir })

  return { repoDir, outsideFile }
}

function writeFakeResearchDocker(
  dir: string,
  logPath: string,
  opts: { failVersion?: boolean; failImage?: boolean; execOutput?: string; execSleepMs?: number } = {},
): string {
  const bin = join(dir, `fake-research-docker-${Math.random().toString(36).slice(2, 8)}.mjs`)
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const logPath = ${JSON.stringify(logPath)}
const statePath = logPath + '.state.json'
appendFileSync(logPath, JSON.stringify({ args, envKeys: Object.keys(process.env).sort() }) + '\\n')
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { containers: {} }
const save = () => writeFileSync(statePath, JSON.stringify(state))
const cmd = args[0]

if (cmd === 'version') {
  if (${JSON.stringify(Boolean(opts.failVersion))}) {
    process.stderr.write('Cannot connect to the Docker daemon\\n')
    process.exit(1)
  }
  process.stdout.write('28.4.0\\n')
  process.exit(0)
} else if (cmd === 'image' && args[1] === 'inspect') {
  if (${JSON.stringify(Boolean(opts.failImage))}) {
    process.stderr.write('Error: No such image\\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ Os: 'linux', Id: 'sha256:' + 'b'.repeat(64), Config: { Volumes: null } }))
  process.exit(0)
} else if (cmd === 'run') {
  const name = args[args.indexOf('--name') + 1]
  state.containers[name] = true
  save()
  process.stdout.write('cid-' + name + '\\n')
  process.exit(0)
} else if (cmd === 'exec') {
  const sleepMs = ${JSON.stringify(opts.execSleepMs ?? 0)}
  if (sleepMs > 0) {
    setTimeout(() => process.exit(0), sleepMs)
  } else {
    process.stdout.write(${JSON.stringify(opts.execOutput ?? 'match: src/app.ts:1:export const answer = 42\\n')}, () => {
      process.exit(0)
    })
  }
} else if (cmd === 'ps') {
  process.stdout.write(Object.keys(state.containers).join('\\n') + '\\n')
  process.exit(0)
} else if (cmd === 'rm' || (cmd === 'container' && args[1] === 'rm')) {
  const id = args[args.length - 1]
  delete state.containers[id]
  save()
  process.exit(0)
} else {
  process.exit(0)
}
`,
    'utf8',
  )
  chmodSync(bin, 0o755)
  return bin
}

test('buildSanitizedResearchCopy honors .gitignore, physically strips .git/.env*/keys/credentials/escaping symlinks, and sets 0700 parent + 0755/0644 inner perms (git & walk engines)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-research-copy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir } = createFixtureRepo(root)
  const tempBaseDir = join(root, 'research-tmp')

  for (const engine of ['git', 'walk'] as const) {
    const copy = buildSanitizedResearchCopy({ repoDir, tempBaseDir, engine })
    try {
      assert.equal(copy.source, engine)
      // Binding plan.md Condition 4: private 0700 host parent + readable 0755/0644 inner dir.
      assert.equal(statSync(copy.parentDir).mode & 0o777, 0o700)
      assert.equal(statSync(copy.repoCopyDir).mode & 0o777, 0o755)
      assert.equal(statSync(join(copy.repoCopyDir, 'src', 'app.ts')).mode & 0o777, 0o644)

      // Clean source files preserved; safe in-repo symlink materialized as plain file.
      assert.equal(readFileSync(join(copy.repoCopyDir, 'src', 'app.ts'), 'utf8'), 'export const answer = 42\n')
      assert.equal(lstatSync(join(copy.repoCopyDir, 'src', 'helper-link.ts')).isSymbolicLink(), false)
      assert.equal(lstatSync(join(copy.repoCopyDir, 'src', 'helper-link.ts')).isFile(), true)

      // .gitignore and build caches excluded.
      assert.equal(existsSync(join(copy.repoCopyDir, 'ignored-dir')), false)
      assert.equal(existsSync(join(copy.repoCopyDir, 'debug.log')), false)
      assert.equal(existsSync(join(copy.repoCopyDir, 'node_modules')), false)
      assert.equal(existsSync(join(copy.repoCopyDir, '.next')), false)

      // Sensitive files and .git/ physically absent even when force-tracked in git!
      for (const forbidden of [
        '.git',
        '.env',
        '.env.local',
        '.envrc',
        '.env_local',
        'certs/tls.pem',
        'certs/server.key',
        'keys/id_rsa',
        'keys/id_rsa.pub',
        'config/db_credentials.json',
        'escape-link.txt',
        'env-alias.txt',
      ]) {
        assert.equal(existsSync(join(copy.repoCopyDir, forbidden)), false, `expected ${forbidden} stripped (${engine})`)
      }
      assert.ok(copy.skippedSensitive > 0)
      assert.ok(copy.skippedSymlinks >= 2)
    } finally {
      copy.cleanup()
    }
    assert.equal(existsSync(copy.parentDir), false)
  }
})

test('buildSanitizedResearchCopy enforces 256 MiB / 20,000 file caps with degradable error codes and immediate temp cleanup', (t) => {
  assert.equal(MAX_RESEARCH_COPY_BYTES, 256 * 1024 * 1024)
  assert.equal(MAX_RESEARCH_COPY_FILES, 20_000)

  const root = mkdtempSync(join(tmpdir(), 'orch-research-caps-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repoDir = join(root, 'repo')
  const tempBaseDir = join(root, 'tmp')
  mkdirSync(repoDir, { recursive: true })
  writeFileSync(join(repoDir, 'a.txt'), 'x'.repeat(1024))
  writeFileSync(join(repoDir, 'b.txt'), 'y'.repeat(1024))
  writeFileSync(join(repoDir, 'c.txt'), 'z'.repeat(1024))

  // Size limit exceeded -> degradable COPY_SIZE_LIMIT_EXCEEDED + zero leftover temp dirs
  assert.throws(
    () => buildSanitizedResearchCopy({ repoDir, tempBaseDir, maxCopyBytes: 1500, engine: 'walk' }),
    (err: unknown) =>
      err instanceof ResearchContainerError &&
      err.code === 'COPY_SIZE_LIMIT_EXCEEDED' &&
      isDegradableResearchError(err),
  )
  assert.equal(existsSync(tempBaseDir), true)
  const afterSize = spawnSync('ls', ['-A', tempBaseDir], { encoding: 'utf8' }).stdout.trim()
  assert.equal(afterSize, '', 'temp dir must be cleaned immediately on size cap error')

  // File count limit exceeded -> degradable COPY_FILE_LIMIT_EXCEEDED + zero leftover temp dirs
  assert.throws(
    () => buildSanitizedResearchCopy({ repoDir, tempBaseDir, maxCopyFiles: 2, engine: 'walk' }),
    (err: unknown) =>
      err instanceof ResearchContainerError &&
      err.code === 'COPY_FILE_LIMIT_EXCEEDED' &&
      isDegradableResearchError(err),
  )
  const afterFiles = spawnSync('ls', ['-A', tempBaseDir], { encoding: 'utf8' }).stdout.trim()
  assert.equal(afterFiles, '', 'temp dir must be cleaned immediately on file count cap error')
})

test('openResearchContainer enforces --read-only, --network=none, 1g memory, non-root UID, zero credentials, redaction, timeout, and immediate cleanup (offline fake Docker)', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-research-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { repoDir } = createFixtureRepo(root)
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  // 1. Missing Docker -> degradable DOCKER_UNAVAILABLE, no temp copy created.
  await assert.rejects(
    openResearchContainer({
      repoDir,
      stateDir,
      image: 'orch-local/codex-node:0.171.0',
      docker: join(root, 'nonexistent-docker-bin'),
    }),
    (err: unknown) =>
      err instanceof ResearchContainerError &&
      err.code === 'DOCKER_UNAVAILABLE' &&
      isDegradableResearchError(err),
  )
  assert.equal(existsSync(join(stateDir, 'research-tmp')), false)

  // 2. Unreachable Docker daemon -> degradable DOCKER_UNAVAILABLE.
  const downLog = join(root, 'down.jsonl')
  const downDocker = writeFakeResearchDocker(root, downLog, { failVersion: true })
  await assert.rejects(
    openResearchContainer({
      repoDir,
      stateDir,
      image: 'orch-local/codex-node:0.171.0',
      docker: downDocker,
    }),
    (err: unknown) => err instanceof ResearchContainerError && err.code === 'DOCKER_UNAVAILABLE' && err.degradable,
  )

  // 3. Reject mutable :latest image tag.
  await assert.rejects(
    openResearchContainer({
      repoDir,
      stateDir,
      image: 'orch-local/codex-node:latest',
      docker: downDocker,
    }),
    (err: unknown) => err instanceof ResearchContainerError && err.code === 'INVALID_IMAGE' && !err.degradable,
  )

  // 4. Full offline container run verifying exact Docker flags, zero secrets, output redaction, 64 KiB cap, and immediate cleanup.
  const logPath = join(root, 'docker-calls.jsonl')
  const bigSensitiveOutput =
    'api_key=supersecret123 ghp_1234567890abcdef sk-proj-999999 CUSTOM_SECRET_TOKEN\n' + 'A'.repeat(70_000)
  const fakeDocker = writeFakeResearchDocker(root, logPath, { execOutput: bigSensitiveOutput })

  const prevOpenAi = process.env.OPENAI_API_KEY
  const prevGh = process.env.GH_TOKEN
  process.env.OPENAI_API_KEY = 'sk-host-must-not-leak'
  process.env.GH_TOKEN = 'ghp_host_must_not_leak'
  t.after(() => {
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevOpenAi
    if (prevGh === undefined) delete process.env.GH_TOKEN
    else process.env.GH_TOKEN = prevGh
  })

  const rt = await openResearchContainer({
    repoDir,
    stateDir,
    image: 'orch-local/codex-node:0.171.0',
    docker: fakeDocker,
    secrets: ['CUSTOM_SECRET_TOKEN'],
  })
  const tempRoot = rt.tempRootDir
  assert.equal(existsSync(tempRoot), true)

  const execRes = await rt.exec('rg answer /repo')
  assert.equal(execRes.code, 0)
  assert.equal(execRes.timedOut, false)
  assert.equal(execRes.truncated, true)
  assert.ok(Buffer.byteLength(execRes.output, 'utf8') <= 64 * 1024)
  assert.equal(execRes.output.includes('supersecret123'), false)
  assert.equal(execRes.output.includes('ghp_1234567890abcdef'), false)
  assert.equal(execRes.output.includes('sk-proj-999999'), false)
  assert.equal(execRes.output.includes('CUSTOM_SECRET_TOKEN'), false)
  assert.ok(execRes.output.includes('[redacted]'))

  await rt.close()
  assert.equal(rt.closed, true)
  assert.equal(existsSync(tempRoot), false, 'sanitized temp dir must be deleted immediately on close()')
  await assert.rejects(rt.exec('echo hi'), (err: unknown) => err instanceof ResearchContainerError && err.code === 'CONTAINER_CLOSED')

  const calls = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args: string[]; envKeys: string[] })
  const runCall = calls.find((c) => c.args[0] === 'run')!
  assert.ok(runCall, 'expected docker run call')
  assert.ok(runCall.args.includes('--pull=never'))
  assert.ok(runCall.args.includes('--read-only'))
  assert.ok(runCall.args.includes('--network=none'))
  assert.ok(runCall.args.includes('--memory=1g'))
  assert.ok(runCall.args.includes('--cap-drop') && runCall.args.includes('ALL'))
  assert.ok(runCall.args.includes('--security-opt') && runCall.args.includes('no-new-privileges'))
  assert.ok(runCall.args.includes(RESEARCH_LABEL_KIND))
  const userIdx = runCall.args.indexOf('--user')
  assert.ok(userIdx >= 0)
  assert.equal(runCall.args[userIdx + 1], `${process.getuid!()}:${process.getgid!()}`)
  const mountArg = runCall.args[runCall.args.indexOf('--mount') + 1]
  assert.ok(mountArg.endsWith(`,dst=${RESEARCH_CONTAINER_REPO_PATH},readonly`))
  // Zero API key, zero Sidecar, zero GitHub credentials passed to docker or container!
  const joinedArgs = runCall.args.join(' ')
  assert.equal(joinedArgs.includes('sk-host-must-not-leak'), false)
  assert.equal(joinedArgs.includes('ghp_host_must_not_leak'), false)
  assert.equal(joinedArgs.includes('proxy.mjs'), false)
  assert.equal(joinedArgs.includes('http_proxy'), false)
  assert.equal(runCall.envKeys.includes('OPENAI_API_KEY'), false)
  assert.equal(runCall.envKeys.includes('GH_TOKEN'), false)

  // 5. Timeout & reapResearchContainers verification.
  const slowLog = join(root, 'slow.jsonl')
  const slowDocker = writeFakeResearchDocker(root, slowLog, { execSleepMs: 5000 })
  const rtSlow = await openResearchContainer({
    repoDir,
    stateDir,
    image: 'orch-local/codex-node:0.171.0',
    docker: slowDocker,
  })
  const timedRes = await rtSlow.exec('sleep 10', { timeoutMs: 100 })
  assert.equal(timedRes.timedOut, true)
  assert.equal(timedRes.code, null)
  // Leave orphan temp dir + container to verify reapResearchContainers cleans both.
  const orphanDir = join(stateDir, 'research-tmp', 'research-orphan-1')
  mkdirSync(orphanDir, { recursive: true })
  const reaped = await reapResearchContainers({ stateDir, docker: slowDocker })
  assert.ok(reaped.containersRemoved >= 1)
  assert.ok(reaped.tempDirsRemoved >= 2)
  assert.equal(existsSync(orphanDir), false)
  await rtSlow.close()

  // 6. Total container lifetime expiry automatically destroys container & cleans temp copy.
  const expLog = join(root, 'exp.jsonl')
  const expDocker = writeFakeResearchDocker(root, expLog)
  const rtExp = await openResearchContainer({
    repoDir,
    stateDir,
    image: 'orch-local/codex-node:0.171.0',
    lifetimeMs: 80,
    docker: expDocker,
  })
  const expTemp = rtExp.tempRootDir
  await new Promise((ok) => setTimeout(ok, 140))
  await assert.rejects(
    rtExp.exec('echo late'),
    (err: unknown) => err instanceof ResearchContainerError && err.code === 'CONTAINER_LIFETIME_EXCEEDED',
  )
  assert.equal(existsSync(expTemp), false)
})

const realDockerImage = detectDockerImage()

test(
  'real Docker research container enforces --read-only, --network=none, non-root UID, physical stripping, command timeout, and immediate temp cleanup (SEC-003, AC-010)',
  { skip: !realDockerImage, timeout: 60_000 },
  async (t) => {
    const root = mkdtempSync(join(homedir(), '.orch-research-docker-'))
    const stateDir = join(root, 'state')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const { repoDir } = createFixtureRepo(root)
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const rt = await openResearchContainer({
      repoDir,
      stateDir,
      image: realDockerImage!,
      lifetimeMs: 60_000,
    })
    const tempRoot = rt.tempRootDir
    t.after(() => rt.close())

    // 1. Non-root UID reads sanitized source files without EACCES; sensitive files & .git physically absent.
    const check = await rt.exec(
      [
        'set -eu',
        `test "$(id -u)" = "${process.getuid!()}"`,
        'test "$(id -u)" != "0"',
        'test -r /repo/src/app.ts',
        'grep -q "answer = 42" /repo/src/app.ts',
        'test ! -e /repo/.git',
        'test ! -e /repo/.env',
        'test ! -e /repo/.env.local',
        'test ! -e /repo/.envrc',
        'test ! -e /repo/.env_local',
        'test ! -e /repo/certs/tls.pem',
        'test ! -e /repo/certs/server.key',
        'test ! -e /repo/keys/id_rsa',
        'test ! -e /repo/config/db_credentials.json',
        'test ! -e /repo/node_modules',
        'test ! -e /repo/escape-link.txt',
        'test ! -e /repo/env-alias.txt',
        'test -z "${OPENAI_API_KEY:-}${DEEPSEEK_API_KEY:-}${GH_TOKEN:-}${GITHUB_TOKEN:-}${TICKET_MODEL_LEASE:-}${HTTP_PROXY:-}"',
        'test ! -e /relay',
        'test ! -e /private',
        'test -z "$(ls -A /sys/class/net | grep -v ^lo$)"',
      ].join('; '),
    )
    assert.equal(check.code, 0, check.output)

    // 2. --read-only rootfs and readonly /repo bind mount reject ALL writes by kernel.
    const writeRepo = await rt.exec('touch /repo/pwned.txt')
    assert.notEqual(writeRepo.code, 0)
    assert.match(writeRepo.output, /Read-only file system|Permission denied/i)

    const writeRoot = await rt.exec('touch /pwned-root.txt')
    assert.notEqual(writeRoot.code, 0)
    assert.match(writeRoot.output, /Read-only file system|Permission denied/i)

    // 3. --network=none blocks outbound network attempts immediately.
    const netAttempt = await rt.exec(
      'node -e "fetch(\'https://example.com\').then(()=>process.exit(0),()=>process.exit(42))"',
    )
    assert.equal(netAttempt.code, 42)

    // 4. Per-command timeout kills runaway command promptly.
    const timeoutRes = await rt.exec('sleep 30', { timeoutMs: 400 })
    assert.equal(timeoutRes.timedOut, true)
    assert.equal(timeoutRes.code, null)

    // 5. close() destroys container and IMMEDIATELY removes sanitized temp copy.
    const containerName = rt.containerName
    await rt.close()
    assert.equal(existsSync(tempRoot), false)
    const inspectAfter = spawnSync('docker', ['container', 'inspect', containerName], { stdio: 'ignore' })
    assert.notEqual(inspectAfter.status, 0)
  },
)
