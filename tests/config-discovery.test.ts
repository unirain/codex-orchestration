import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverBindings, loadConfig } from '../src/host/config.ts'
import { connectHost, connectOrStartHost } from '../src/host/launch.ts'

function writeBinding(file: string, repo: string, repoDir: string, extra: Record<string, unknown> = {}) {
  writeFileSync(
    file,
    JSON.stringify({
      repository: repo,
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv: 'TEST_KEY',
      provider: 'openai',
      ...extra,
    }),
    { mode: 0o600 },
  )
}

test('discoverBindings loads default binding.json + repos/*.json in sorted order with defaultSelected on first', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-disc-default-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevHome = process.env.HOME
  const prevCfg = process.env.ORCH_CONFIG
  process.env.HOME = root
  delete process.env.ORCH_CONFIG
  t.after(() => {
    process.env.HOME = prevHome
    if (prevCfg === undefined) delete process.env.ORCH_CONFIG
    else process.env.ORCH_CONFIG = prevCfg
  })

  const cfgRoot = join(root, '.config', 'codex-orchestration')
  const reposDir = join(cfgRoot, 'repos')
  const repoA = join(root, 'repo-a')
  const repoB = join(root, 'repo-b')
  const repoC = join(root, 'repo-c')
  mkdirSync(reposDir, { recursive: true, mode: 0o700 })
  chmodSync(cfgRoot, 0o700)
  mkdirSync(repoA, { recursive: true })
  mkdirSync(repoB, { recursive: true })
  mkdirSync(repoC, { recursive: true })

  writeBinding(join(cfgRoot, 'binding.json'), 'org/primary', repoA)
  writeBinding(join(reposDir, '20-beta.json'), 'org/beta', repoC)
  writeBinding(join(reposDir, '10-alpha.json'), 'org/alpha', repoB)
  writeFileSync(join(reposDir, 'ignore.txt'), 'not json', { mode: 0o600 })

  const res = discoverBindings()
  assert.equal(res.warnings.length, 0)
  assert.deepEqual(
    res.bindings.map((b) => [b.config.repository, b.defaultSelected]),
    [
      ['org/primary', true],
      ['org/alpha', false],
      ['org/beta', false],
    ],
  )
})

test('discoverBindings rejects symlinks, wrong permissions, and duplicate repositories with clear warnings', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-disc-sec-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cfgDir = join(root, 'cfg')
  const repo1 = join(root, 'r1')
  const repo2 = join(root, 'r2')
  const repo3 = join(root, 'r3')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repo1, { recursive: true })
  mkdirSync(repo2, { recursive: true })
  mkdirSync(repo3, { recursive: true })

  // Valid file
  writeBinding(join(cfgDir, '01-valid.json'), 'org/good', repo1)
  // World-writable file
  const badPerm = join(cfgDir, '02-badperm.json')
  writeBinding(badPerm, 'org/badperm', repo2)
  chmodSync(badPerm, 0o666)
  // Symlinked config file
  const realTarget = join(root, 'external.json')
  writeBinding(realTarget, 'org/symlinked', repo3)
  symlinkSync(realTarget, join(cfgDir, '03-sym.json'))
  // Duplicate repository across two valid files -> BOTH rejected
  writeBinding(join(cfgDir, '04-dup-a.json'), 'org/dup', repo1)
  writeBinding(join(cfgDir, '05-dup-b.json'), 'org/dup', repo2)

  const res = discoverBindings(cfgDir)
  assert.deepEqual(
    res.bindings.map((b) => b.config.repository),
    ['org/good'],
  )
  assert.equal(res.bindings[0].defaultSelected, true)
  assert.equal(res.warnings.length, 4)
  assert.ok(res.warnings.some((w) => w.path.endsWith('02-badperm.json') && /writable/i.test(w.reason)))
  assert.ok(res.warnings.some((w) => w.path.endsWith('03-sym.json') && /symbolic link/i.test(w.reason)))
  assert.equal(res.warnings.filter((w) => /Duplicate repository/.test(w.reason)).length, 2)

  // Group-writable directory rejected wholesale
  chmodSync(cfgDir, 0o775)
  const badDirRes = discoverBindings(cfgDir)
  assert.equal(badDirRes.bindings.length, 0)
  assert.ok(badDirRes.warnings.some((w) => /directory.*writable/i.test(w.reason)))
  chmodSync(cfgDir, 0o700)

  // Symlinked directory rejected
  const symDir = join(root, 'sym-cfg')
  symlinkSync(cfgDir, symDir)
  const symDirRes = discoverBindings(symDir)
  assert.equal(symDirRes.bindings.length, 0)
  assert.ok(symDirRes.warnings.some((w) => /symbolic link/i.test(w.reason)))

  // Missing default dir is non-fatal
  const prevHome = process.env.HOME
  const prevCfg = process.env.ORCH_CONFIG
  process.env.HOME = join(root, 'empty-home')
  delete process.env.ORCH_CONFIG
  t.after(() => {
    process.env.HOME = prevHome
    if (prevCfg !== undefined) process.env.ORCH_CONFIG = prevCfg
  })
  assert.deepEqual(discoverBindings(), { bindings: [], warnings: [] })
})

test('connectOrStartHost launches a daemon on demand and reuses existing instance', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-launch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prevState = process.env.ORCH_STATE_ROOT
  process.env.ORCH_STATE_ROOT = join(root, 'state')
  t.after(() => {
    if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
    else process.env.ORCH_STATE_ROOT = prevState
  })

  const repoDir = join(root, 'repo')
  mkdirSync(repoDir, { recursive: true })
  const cfgPath = join(root, 'binding.json')
  writeBinding(cfgPath, 'org/launch-demo', repoDir)
  const cfg = loadConfig(cfgPath)

  assert.equal(await connectHost(cfg), undefined)
  const ep1 = await connectOrStartHost(cfg, cfgPath)
  t.after(async () => {
    await fetch(ep1.url + '/stop', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + ep1.key, 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => {})
  })
  const ep2 = await connectOrStartHost(cfg, cfgPath)
  assert.equal(ep1.url, ep2.url)
  assert.equal(ep1.key, ep2.key)
})
