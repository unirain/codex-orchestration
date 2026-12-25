import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_VERIFIER_TEST_PATHS,
  discoverBindings,
  loadConfig,
  saveBinding,
  validateTrustedDesignSkillsDir,
} from '../src/host/config.ts'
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

test('loadConfig loads trusted designSkillsDir, default/custom verifierTestPaths, and all 4 new role model fields', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-cfg-trusted-'))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const repoDir = join(root, 'repo')
  const skillsParent = join(root, 'trusted-parent')
  const skillsDir = join(skillsParent, 'sdlc-skills')
  mkdirSync(repoDir, { recursive: true, mode: 0o700 })
  mkdirSync(skillsDir, { recursive: true, mode: 0o700 })
  chmodSync(skillsParent, 0o700)
  chmodSync(skillsDir, 0o700)

  // Defaults when optional fields omitted
  const defaultCfgPath = join(root, 'default.json')
  writeBinding(defaultCfgPath, 'org/defaults', repoDir)
  const defaultCfg = loadConfig(defaultCfgPath)
  assert.deepEqual(defaultCfg.verifierTestPaths, [...DEFAULT_VERIFIER_TEST_PATHS])
  assert.equal(defaultCfg.designSkillsDir, undefined)

  // Explicit trusted designSkillsDir + custom verifierTestPaths + 4 new role models
  const fullCfgPath = join(root, 'full.json')
  writeBinding(fullCfgPath, 'org/full', repoDir, {
    designSkillsDir: skillsDir,
    verifierTestPaths: ['tests/**', 'spec/**/*.spec.ts'],
    evaluatorModel: ' o3-eval ',
    researcherModel: 'gpt-5-research',
    verifierTestModel: 'gpt-5-test',
    verifierCheckModel: 'o3-check',
  })
  const fullCfg = loadConfig(fullCfgPath)
  assert.ok(fullCfg.designSkillsDir?.endsWith('/trusted-parent/sdlc-skills'))
  assert.deepEqual(fullCfg.verifierTestPaths, ['tests/**', 'spec/**/*.spec.ts'])
  assert.equal(fullCfg.evaluatorModel, 'o3-eval')
  assert.equal(fullCfg.researcherModel, 'gpt-5-research')
  assert.equal(fullCfg.verifierTestModel, 'gpt-5-test')
  assert.equal(fullCfg.verifierCheckModel, 'o3-check')

  // Also verify OS system root symlink (/tmp -> /private/tmp on macOS) is safely accepted
  const sysTmpRoot = mkdtempSync(join('/tmp', 'orch-cfg-systmp-'))
  chmodSync(sysTmpRoot, 0o700)
  t.after(() => rmSync(sysTmpRoot, { recursive: true, force: true }))
  const sysTmpSkills = join(sysTmpRoot, 'skills')
  mkdirSync(sysTmpSkills, { mode: 0o700 })
  chmodSync(sysTmpSkills, 0o700)
  assert.ok(validateTrustedDesignSkillsDir(sysTmpSkills, repoDir).endsWith('/skills'))

  // Invalid verifierTestPaths (absolute or parent traversal) rejected
  const badTestPathsCfg = join(root, 'bad-test-paths.json')
  writeBinding(badTestPathsCfg, 'org/bad-paths', repoDir, {
    verifierTestPaths: ['../escape/**'],
  })
  assert.throws(() => loadConfig(badTestPathsCfg), /parent traversal/i)

  // Empty new role model string rejected
  const badModelCfg = join(root, 'bad-model.json')
  writeBinding(badModelCfg, 'org/bad-model', repoDir, {
    evaluatorModel: '   ',
  })
  assert.throws(() => loadConfig(badModelCfg), /Invalid binding setting: evaluatorModel/)

  // saveBinding preserves new fields and rejects untrusted designSkillsDir
  const managedDir = join(root, 'managed')
  mkdirSync(managedDir, { mode: 0o700 })
  chmodSync(managedDir, 0o700)
  const saved = saveBinding(
    {
      repository: 'org/saved-new',
      repoDir,
      actor: 'me',
      image: 'unused:fixture',
      codex: '/bin/echo',
      modelKeyEnv: 'TEST_KEY',
      provider: 'openai',
      designSkillsDir: skillsDir,
      verifierTestPaths: ['tests/**'],
      evaluatorModel: 'eval-m',
      researcherModel: 'res-m',
      verifierTestModel: 'vt-m',
      verifierCheckModel: 'vc-m',
    },
    managedDir,
  )
  assert.equal(saved.binding.config.evaluatorModel, 'eval-m')
  assert.deepEqual(saved.binding.config.verifierTestPaths, ['tests/**'])
  assert.ok(saved.binding.config.designSkillsDir?.endsWith('/sdlc-skills'))
})

test('designSkillsDir ancestor path-chain validation rejects writable leaf/ancestors, symlinks, and repoDir/.agents escapes 100%', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-skills-sec-'))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const cfgDir = join(root, 'cfg')
  const repoDir = join(root, 'repo')
  const repoAgents = join(repoDir, '.agents')
  const repoAgentsSkills = join(repoAgents, 'skills')
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
  mkdirSync(repoAgentsSkills, { recursive: true, mode: 0o700 })
  chmodSync(cfgDir, 0o700)
  chmodSync(repoDir, 0o700)
  chmodSync(repoAgents, 0o700)
  chmodSync(repoAgentsSkills, 0o700)

  // 1. Leaf directory 0o666 / 0o777 / 0o775 -> rejected
  const leafBad666 = join(root, 'leaf-666')
  mkdirSync(leafBad666, { mode: 0o700 })
  chmodSync(leafBad666, 0o666)
  t.after(() => {
    try { chmodSync(leafBad666, 0o700) } catch { /* ignore */ }
  })
  assert.throws(() => validateTrustedDesignSkillsDir(leafBad666, repoDir), /writable/i)

  const leafBad775 = join(root, 'leaf-775')
  mkdirSync(leafBad775, { mode: 0o700 })
  chmodSync(leafBad775, 0o775)
  assert.throws(() => validateTrustedDesignSkillsDir(leafBad775, repoDir), /writable/i)

  // 2. Leaf symbolic link -> rejected
  const goodSkills = join(root, 'good-skills')
  mkdirSync(goodSkills, { mode: 0o700 })
  chmodSync(goodSkills, 0o700)
  const leafSym = join(root, 'leaf-symlink')
  symlinkSync(goodSkills, leafSym)
  assert.throws(() => validateTrustedDesignSkillsDir(leafSym, repoDir), /symbolic link/i)

  // 3. Ancestor directory 0o777 (non-sticky world-writable) -> rejected even though leaf is 0o700
  const badAncestor777 = join(root, 'anc-777')
  const childUnderBadAnc = join(badAncestor777, 'clean-leaf')
  mkdirSync(childUnderBadAnc, { recursive: true, mode: 0o700 })
  chmodSync(childUnderBadAnc, 0o700)
  chmodSync(badAncestor777, 0o777)
  t.after(() => {
    try { chmodSync(badAncestor777, 0o700) } catch { /* ignore */ }
  })
  assert.throws(() => validateTrustedDesignSkillsDir(childUnderBadAnc, repoDir), /ancestor.*writable/i)

  // 4. User-space intermediate symlink pointing to clean external directory -> rejected
  const extParent = join(root, 'ext-parent')
  const extLeaf = join(extParent, 'skills')
  mkdirSync(extLeaf, { recursive: true, mode: 0o700 })
  chmodSync(extParent, 0o700)
  chmodSync(extLeaf, 0o700)
  const midSymExternal = join(root, 'mid-sym-ext')
  symlinkSync(extParent, midSymExternal)
  assert.throws(() => validateTrustedDesignSkillsDir(join(midSymExternal, 'skills'), repoDir), /ancestor.*symbolic link/i)

  // 5. Intermediate symlink pointing into repoDir/.agents/ -> rejected
  const midSymRepoAgents = join(root, 'mid-sym-repo-agents')
  symlinkSync(repoAgents, midSymRepoAgents)
  assert.throws(
    () => validateTrustedDesignSkillsDir(join(midSymRepoAgents, 'skills'), repoDir),
    /symbolic link|inside the target repository/i,
  )

  // 6. Direct path inside repoDir/.agents/skills or equal to repoDir -> rejected
  assert.throws(() => validateTrustedDesignSkillsDir(repoAgentsSkills, repoDir), /inside the target repository/i)
  assert.throws(() => validateTrustedDesignSkillsDir(repoDir, repoDir), /inside the target repository/i)

  // 7. Relative path or parent traversal segment -> rejected
  assert.throws(() => validateTrustedDesignSkillsDir('relative/skills', repoDir), /absolute/i)
  assert.throws(() => validateTrustedDesignSkillsDir(`${root}/good-skills/../repo/.agents/skills`, repoDir), /relative/i)

  // 8. discoverBindings rejects untrusted bindings and emits clear warnings while loading valid binding
  writeBinding(join(cfgDir, '01-valid.json'), 'org/ok', repoDir, { designSkillsDir: goodSkills })
  writeBinding(join(cfgDir, '02-leaf666.json'), 'org/bad-leaf', repoDir, { designSkillsDir: leafBad666 })
  writeBinding(join(cfgDir, '03-anc777.json'), 'org/bad-anc', repoDir, { designSkillsDir: childUnderBadAnc })
  writeBinding(join(cfgDir, '04-midsym.json'), 'org/bad-midsym', repoDir, {
    designSkillsDir: join(midSymRepoAgents, 'skills'),
  })
  writeBinding(join(cfgDir, '05-inrepo.json'), 'org/bad-inrepo', repoDir, {
    designSkillsDir: repoAgentsSkills,
  })

  const res = discoverBindings(cfgDir)
  assert.deepEqual(
    res.bindings.map((b) => b.config.repository),
    ['org/ok'],
  )
  assert.equal(res.warnings.length, 4)
  assert.ok(res.warnings.some((w) => w.path.endsWith('02-leaf666.json') && /writable/i.test(w.reason)))
  assert.ok(res.warnings.some((w) => w.path.endsWith('03-anc777.json') && /ancestor.*writable/i.test(w.reason)))
  assert.ok(res.warnings.some((w) => w.path.endsWith('04-midsym.json') && /symbolic link/i.test(w.reason)))
  assert.ok(res.warnings.some((w) => w.path.endsWith('05-inrepo.json') && /inside the target repository/i.test(w.reason)))
})
