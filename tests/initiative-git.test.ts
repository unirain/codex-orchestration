import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { InitiativeSecurityError, isolatedGitEnv, ISOLATED_GIT_CONFIG } from '../src/host/initiative-fs.ts'
import {
  gitInfo,
  InitiativeGitError,
  MAX_GIT_SHOW_BYTES,
  validateGitRef,
  type GitHeadInfo,
  type GitLogInfo,
  type GitShowInfo,
  type GitStatusInfo,
} from '../src/host/initiative-git.ts'

function git(cwd: string, ...args: string[]) {
  const res = spawnSync('git', ['-c', 'user.name=Fixture Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout.trim()
}

function setupRepo() {
  const root = mkdtempSync(join(tmpdir(), 'orch-init-git-'))
  const repoDir = join(root, 'repo')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  git(repoDir, 'init', '-q', '-b', 'main')
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 1\n')
  git(repoDir, 'add', '.')
  git(repoDir, 'commit', '-q', '-m', 'first commit')
  writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 2\n')
  writeFileSync(join(repoDir, '.env'), 'API_TOKEN=committed-by-mistake\n')
  git(repoDir, 'add', '.')
  git(repoDir, 'commit', '-q', '-m', 'second commit token=abc123secretvalue')
  writeFileSync(join(repoDir, 'src', 'big.ts'), Array.from({ length: 8000 }, (_, i) => `export const line${i} = ${i}`).join('\n') + '\n')
  git(repoDir, 'add', '.')
  git(repoDir, 'commit', '-q', '-m', 'third commit', '-m', 'Body line with ghp_abcdefghijklmnopqrstuvwx token')
  return { root, repoDir, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function gitError(code: string) {
  return (err: unknown) => err instanceof InitiativeGitError && err.code === code
}

test('initiative_git_info head/status/log/show return accurate, redacted, bounded data', () => {
  const { repoDir, cleanup } = setupRepo()
  try {
    const head = gitInfo(repoDir, 'head') as GitHeadInfo
    assert.equal(head.head, git(repoDir, 'rev-parse', 'HEAD'))
    assert.equal(head.branch, 'main')
    assert.equal(head.detached, false)
    assert.equal(head.subject, 'third commit')

    const clean = gitInfo(repoDir, 'status') as GitStatusInfo
    assert.equal(clean.branch, 'main')
    assert.equal(clean.dirty, false)
    assert.deepEqual(clean.entries, [])

    writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 3\n')
    writeFileSync(join(repoDir, 'src', 'new.ts'), 'new\n')
    writeFileSync(join(repoDir, 'server.key'), 'PRIVATE\n')
    const dirty = gitInfo(repoDir, 'status') as GitStatusInfo
    assert.equal(dirty.dirty, true)
    assert.deepEqual(dirty.counts, { staged: 0, unstaged: 1, untracked: 2, conflicted: 0 })
    assert.deepEqual(dirty.entries, [
      { status: ' M', path: 'src/app.ts' },
      { status: '??', path: 'src/new.ts' },
    ])
    assert.equal(dirty.hiddenSensitive, 1)

    const log = gitInfo(repoDir, 'log', { maxCount: 2 }) as GitLogInfo
    assert.equal(log.commits.length, 2)
    assert.equal(log.truncated, true)
    assert.equal(log.commits[0].sha, head.head)
    assert.equal(log.commits[0].author, 'Fixture Dev')
    assert.equal(log.commits[1].subject, 'second commit token=[REDACTED]')
    const full = gitInfo(repoDir, 'log', { maxCount: 50 }) as GitLogInfo
    assert.equal(full.commits.length, 3)
    assert.equal(full.truncated, false)
    const pathLog = gitInfo(repoDir, 'log', { path: 'src/big.ts' }) as GitLogInfo
    assert.deepEqual(pathLog.commits.map((c) => c.subject), ['third commit'])
    const fromRef = gitInfo(repoDir, 'log', { ref: 'HEAD~1', maxCount: 1 }) as GitLogInfo
    assert.equal(fromRef.commits[0].sha, git(repoDir, 'rev-parse', 'HEAD~1'))

    const second = gitInfo(repoDir, 'show', { ref: 'HEAD~1' }) as GitShowInfo
    assert.equal(second.sha, git(repoDir, 'rev-parse', 'HEAD~1'))
    assert.deepEqual(second.parents, [git(repoDir, 'rev-parse', 'HEAD~2')])
    assert.deepEqual(second.files, [{ path: 'src/app.ts', additions: 1, deletions: 1, binary: false }])
    assert.equal(second.hiddenSensitive, 1)
    assert.equal(second.patch, undefined)
    assert.ok(!JSON.stringify(second).includes('committed-by-mistake'))

    const third = gitInfo(repoDir, 'show', { ref: 'HEAD', path: 'src/big.ts', secrets: ['line7999'] }) as GitShowInfo
    assert.ok(third.body.includes('[REDACTED]'))
    assert.ok(!third.body.includes('ghp_abcdefghijklmnopqrstuvwx'))
    assert.ok(third.patch!.startsWith('diff --git a/src/big.ts b/src/big.ts'))
    assert.ok(Buffer.byteLength(third.patch!, 'utf8') <= MAX_GIT_SHOW_BYTES)
    assert.equal(third.truncated, true)

    const root = gitInfo(repoDir, 'show', { ref: 'HEAD~2' }) as GitShowInfo
    assert.deepEqual(root.parents, [])
    assert.deepEqual(root.files.map((f) => f.path), ['src/app.ts'])
  } finally {
    cleanup()
  }
})

test('initiative_git_info rejects option injection, ranges, blob paths, sensitive paths and oversize maxCount', () => {
  const { repoDir, cleanup } = setupRepo()
  try {
    for (const ref of ['-p', '--output=/tmp/pwned', '-c core.pager=sh', 'HEAD:.env', 'HEAD..main', 'main...HEAD', 'HEAD;rm', 'a b', '', '\0']) {
      assert.throws(() => gitInfo(repoDir, 'show', { ref }), gitError('INVALID_ARGUMENT'), `ref ${JSON.stringify(ref)}`)
      assert.throws(() => gitInfo(repoDir, 'log', { ref }), gitError('INVALID_ARGUMENT'))
    }
    assert.equal(validateGitRef('origin/main~2^'), 'origin/main~2^')
    assert.throws(() => gitInfo(repoDir, 'log', { maxCount: 51 }), gitError('INVALID_ARGUMENT'))
    assert.throws(() => gitInfo(repoDir, 'log', { maxCount: 0 }), gitError('INVALID_ARGUMENT'))
    assert.throws(() => gitInfo(repoDir, 'status', { ref: 'HEAD' }), gitError('INVALID_ARGUMENT'))
    assert.throws(() => gitInfo(repoDir, 'head', { maxCount: 1 }), gitError('INVALID_ARGUMENT'))
    assert.throws(() => gitInfo(repoDir, 'push' as never), gitError('INVALID_ARGUMENT'))
    assert.throws(() => gitInfo(repoDir, 'show', { ref: 'does-not-exist' }), gitError('UNKNOWN_REVISION'))
    for (const path of ['.env', '../outside', '/etc/passwd', 'src/../../x']) {
      assert.throws(() => gitInfo(repoDir, 'show', { path }), (e: unknown) => e instanceof InitiativeSecurityError)
      assert.throws(() => gitInfo(repoDir, 'log', { path }), (e: unknown) => e instanceof InitiativeSecurityError)
    }
    // A file literally named like an option is treated as a literal pathspec.
    const odd = gitInfo(repoDir, 'log', { path: 'src/--all' }) as GitLogInfo
    assert.deepEqual(odd.commits, [])
  } finally {
    cleanup()
  }
})

test('initiative_git_info runs isolated: no inherited GIT_* env, no hooks, no index writes, bounded time', () => {
  const { root, repoDir, cleanup } = setupRepo()
  const savedGitDir = process.env.GIT_DIR
  try {
    const env = isolatedGitEnv(repoDir)
    assert.equal(env.GIT_CONFIG_NOSYSTEM, '1')
    assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null')
    assert.equal(env.GIT_OPTIONAL_LOCKS, '0')
    assert.ok(ISOLATED_GIT_CONFIG.includes('core.hooksPath=/dev/null'))

    // A hostile inherited GIT_DIR must not redirect host git.
    process.env.GIT_DIR = join(root, 'nowhere')
    const head = gitInfo(repoDir, 'head') as GitHeadInfo
    assert.match(head.head!, /^[0-9a-f]{40}$/)
    delete process.env.GIT_DIR

    // Read-only: status does not rewrite the index (GIT_OPTIONAL_LOCKS=0).
    const indexPath = join(repoDir, '.git', 'index')
    writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 9\n')
    const before = statSync(indexPath).mtimeMs
    gitInfo(repoDir, 'status')
    gitInfo(repoDir, 'log')
    assert.equal(statSync(indexPath).mtimeMs, before)

    // Repo-local hooks are never executed (hooksPath=/dev/null and only read commands exist).
    const marker = join(root, 'hook-ran')
    writeFileSync(join(repoDir, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch ${marker}\n`)
    chmodSync(join(repoDir, '.git', 'hooks', 'post-checkout'), 0o755)
    gitInfo(repoDir, 'show')
    assert.throws(() => statSync(marker))

    // Timeout and missing git binary are reported as structured errors.
    const slowGit = join(root, 'slow-git')
    writeFileSync(slowGit, '#!/bin/sh\nsleep 5\n')
    chmodSync(slowGit, 0o755)
    const started = Date.now()
    assert.throws(() => gitInfo(repoDir, 'head', { gitPath: slowGit, timeoutMs: 300 }), gitError('GIT_TIMEOUT'))
    assert.ok(Date.now() - started < 3000)
    assert.throws(() => gitInfo(repoDir, 'head', { gitPath: join(root, 'missing-git') }), gitError('GIT_UNAVAILABLE'))

    // Non-repositories are rejected (and parent repositories are not discovered).
    const plain = join(repoDir, 'src')
    mkdirSync(join(root, 'plain'))
    assert.throws(() => gitInfo(join(root, 'plain'), 'status'), gitError('NOT_A_GIT_REPOSITORY'))
    assert.throws(() => gitInfo(plain, 'status'), gitError('NOT_A_GIT_REPOSITORY'))
  } finally {
    if (savedGitDir === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = savedGitDir
    cleanup()
  }
})

test('initiative_git_info preserves empty commit subject as "" (never "Activity") while stripping ANSI, redacting secrets, and capping length', () => {
  const { repoDir, cleanup } = setupRepo()
  try {
    // Commit with an empty subject (--allow-empty-message)
    writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 4\n')
    git(repoDir, 'add', 'src/app.ts')
    git(repoDir, 'commit', '-q', '--allow-empty-message', '-m', '')

    const head = gitInfo(repoDir, 'head') as GitHeadInfo
    assert.equal(head.subject, '')

    const log = gitInfo(repoDir, 'log', { maxCount: 2 }) as GitLogInfo
    assert.equal(log.commits[0].subject, '')
    assert.equal(log.commits[1].subject, 'third commit')

    const show = gitInfo(repoDir, 'show', { ref: 'HEAD' }) as GitShowInfo
    assert.equal(show.subject, '')

    // Commit with ANSI escapes, secret, and >280 chars still sanitizes cleanly
    const longMsg = `\x1b[31mfeat: token=my-commit-secret ${'a'.repeat(300)}\x1b[0m`
    writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const v = 5\n')
    git(repoDir, 'add', 'src/app.ts')
    git(repoDir, 'commit', '-q', '-m', longMsg)

    const headSanitized = gitInfo(repoDir, 'head', { secrets: ['my-commit-secret'] }) as GitHeadInfo
    assert.ok(headSanitized.subject !== null)
    assert.ok(!headSanitized.subject.includes('\x1b'))
    assert.ok(!headSanitized.subject.includes('my-commit-secret'))
    assert.ok(headSanitized.subject.includes('token=[REDACTED]'))
    assert.ok(headSanitized.subject.length <= 280)
    assert.ok(headSanitized.subject.endsWith('...'))
  } finally {
    cleanup()
  }
})
