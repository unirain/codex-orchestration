import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareTicket, ticketKey } from '../src/executor/workspace.ts'
import { checked } from '../src/executor/process.ts'

test('empty/custom preparations are owned, isolated and reused; failed nonempty work survives', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orch-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const opts = { repoDir: dir, stateDir: join(dir, 'state'), ticketId: 'A / punctuation' }
  const [a, b] = await Promise.all([prepareTicket(opts), prepareTicket(opts)])
  assert.deepEqual(a, b)
  assert.deepEqual(await readdir(a.directory), [])
  await writeFile(join(a.directory, 'uncommitted'), 'evidence')
  assert.deepEqual(await prepareTicket(opts), a)
  assert.equal(await readFile(join(a.directory, 'uncommitted'), 'utf8'), 'evidence')
  const failed = {
    ...opts,
    ticketId: 'B',
    prepare: {
      kind: 'command' as const,
      command: 'mkdir "$TICKET_DIR"; echo preserve > "$TICKET_DIR/failure"; exit 1',
    },
  }
  await assert.rejects(prepareTicket(failed), /exited 1/)
  await assert.rejects(prepareTicket(failed), /unverified/)
  const empty = {
    ...opts,
    ticketId: 'C',
    prepare: { kind: 'command' as const, command: 'mkdir "$TICKET_DIR"; exit 1' },
  }
  await assert.rejects(prepareTicket(empty), /exited 1/)
  assert.deepEqual(await readdir(join(opts.stateDir, 'tickets', ticketKey('C'))), [])
  await rm(a.directory, { recursive: true })
  await assert.rejects(prepareTicket(opts), /missing/)
  await symlink(dir, a.directory)
  await assert.rejects(prepareTicket(opts), /ownership changed/)
})
test('Git uses remote HEAD and private metadata; dirty operator checkout is preserved', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orch-git-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const remote = join(dir, 'origin'),
    repo = join(dir, 'checkout')
  const git = (cwd: string, ...args: string[]) =>
    checked('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    })
  await git(dir, 'init', '-q', '--bare', '-b', 'trunk', remote)
  await git(dir, 'init', '-q', '-b', 'trunk', repo)
  await writeFile(join(repo, 'code'), 'base')
  await git(repo, 'add', 'code')
  await git(repo, 'commit', '-qm', 'base')
  const base = await git(repo, 'rev-parse', 'HEAD')
  await git(repo, 'remote', 'add', 'origin', remote)
  await git(repo, 'push', 'origin', 'trunk')
  await git(repo, 'switch', '-qc', 'feature/mail')
  await writeFile(join(repo, 'code'), 'dirty')
  const o = { repoDir: repo, stateDir: join(dir, 'state'), prepare: { kind: 'git' as const } }
  const a = await prepareTicket({ ...o, ticketId: 'A' }),
    b = await prepareTicket({ ...o, ticketId: 'B' })
  assert.equal(a.baseBranch, 'trunk')
  assert.equal(a.baseCommit, base)
  assert.notEqual(a.branch, b.branch)
  assert.notEqual(a.gitDir, b.gitDir)
  assert.ok(!a.gitDir!.startsWith(a.directory + '/'))
  assert.equal(await git(a.directory, 'rev-parse', 'HEAD'), base)
  assert.equal(await readFile(join(repo, 'code'), 'utf8'), 'dirty')
  await writeFile(join(a.directory, 'new'), 'stay')
  assert.equal((await prepareTicket({ ...o, ticketId: 'A' })).directory, a.directory)
  assert.equal(await git(repo, 'branch', '--show-current'), 'feature/mail')
  await git(a.directory, 'add', 'new')
  await git(a.directory, 'commit', '-qm', 'Ticket checkpoint')
  const checkpoint = await git(a.directory, 'rev-parse', 'HEAD')
  await rm(a.directory, { recursive: true })
  await assert.rejects(
    prepareTicket({ ...o, ticketId: 'A' }),
    (err) =>
      String(err).includes(checkpoint) &&
      String(err).includes('verified branch ' + a.branch) &&
      String(err).includes('uncommitted changes cannot be verified'),
  )
  assert.equal(await readFile(join(b.directory, 'code'), 'utf8'), 'base')
})

test('Git preparation decouples optional sourceBranch from PR target baseBranch (FR-015, IR-004)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orch-git-source-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const remote = join(dir, 'origin'),
    repo = join(dir, 'checkout')
  const git = (cwd: string, ...args: string[]) =>
    checked('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    })
  await git(dir, 'init', '-q', '--bare', '-b', 'master', remote)
  await git(dir, 'init', '-q', '-b', 'master', repo)
  await writeFile(join(repo, 'app.txt'), 'master-v1\n')
  await git(repo, 'add', 'app.txt')
  await git(repo, 'commit', '-qm', 'master base')
  const masterCommit = await git(repo, 'rev-parse', 'HEAD')
  await git(repo, 'remote', 'add', 'origin', remote)
  await git(repo, 'push', 'origin', 'master')

  // Create an integration branch ahead of master with integrated commits.
  await git(repo, 'switch', '-qc', 'initiative/demo')
  await writeFile(join(repo, 'integrated.txt'), 'from-integration-branch\n')
  await git(repo, 'add', 'integrated.txt')
  await git(repo, 'commit', '-qm', 'integration work')
  const integrationCommit = await git(repo, 'rev-parse', 'HEAD')
  assert.notEqual(integrationCommit, masterCommit)
  await git(repo, 'push', 'origin', 'initiative/demo')
  await git(repo, 'switch', '-q', 'master')

  const stateDir = join(dir, 'state')

  // 1. Explicit sourceBranch + baseBranch: pulls integration commit while recording PR target master.
  const closing = await prepareTicket({
    repoDir: repo,
    stateDir,
    ticketId: 'closing-ticket',
    prepare: { kind: 'git', sourceBranch: 'initiative/demo', baseBranch: 'master' },
  })
  assert.equal(closing.baseBranch, 'master')
  assert.equal(closing.sourceBranch, 'initiative/demo')
  assert.equal(closing.baseCommit, integrationCommit)
  assert.match(closing.branch ?? '', /^ticket\/[a-f0-9]{24}$/)
  assert.equal(await git(closing.directory, 'rev-parse', 'HEAD'), integrationCommit)
  assert.equal(await readFile(join(closing.directory, 'integrated.txt'), 'utf8'), 'from-integration-branch\n')

  // 2. Explicit sourceBranch with omitted baseBranch: resolves default remote HEAD as PR target.
  const autoBase = await prepareTicket({
    repoDir: repo,
    stateDir,
    ticketId: 'auto-base-ticket',
    prepare: { kind: 'git', sourceBranch: 'initiative/demo' },
  })
  assert.equal(autoBase.baseBranch, 'master')
  assert.equal(autoBase.sourceBranch, 'initiative/demo')
  assert.equal(autoBase.baseCommit, integrationCommit)

  // 3. Omitted sourceBranch defaults to baseBranch (backward compatible).
  const defaultSource = await prepareTicket({
    repoDir: repo,
    stateDir,
    ticketId: 'default-source-ticket',
    prepare: { kind: 'git', baseBranch: 'master' },
  })
  assert.equal(defaultSource.baseBranch, 'master')
  assert.equal(defaultSource.sourceBranch, 'master')
  assert.equal(defaultSource.baseCommit, masterCommit)

  // 4. Reject invalid, dash-prefixed, empty, or nonexistent sourceBranch.
  await assert.rejects(
    prepareTicket({
      repoDir: repo,
      stateDir,
      ticketId: 'bad-dash',
      prepare: { kind: 'git', baseBranch: 'master', sourceBranch: '--upload-pack=evil' },
    }),
    /invalid source branch/,
  )
  await assert.rejects(
    prepareTicket({
      repoDir: repo,
      stateDir,
      ticketId: 'bad-empty',
      prepare: { kind: 'git', baseBranch: 'master', sourceBranch: '   ' },
    }),
    /invalid source branch/,
  )
  await assert.rejects(
    prepareTicket({
      repoDir: repo,
      stateDir,
      ticketId: 'bad-ref',
      prepare: { kind: 'git', baseBranch: 'master', sourceBranch: 'initiative/bad..ref' },
    }),
    /exited/,
  )
  await assert.rejects(
    prepareTicket({
      repoDir: repo,
      stateDir,
      ticketId: 'missing-branch',
      prepare: { kind: 'git', baseBranch: 'master', sourceBranch: 'initiative/does-not-exist' },
    }),
    /exited/,
  )
})
