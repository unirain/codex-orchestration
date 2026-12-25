import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  computeDocSha256,
  computePlanBundle,
  computePlanBundleSha256,
  InitiativeSecurityError,
  isSensitiveSegment,
  listFiles,
  listInitiativeDocs,
  MAX_INITIATIVE_DOC_BYTES,
  MAX_INITIATIVE_TOTAL_BYTES,
  MAX_READ_FILE_BYTES,
  MAX_SEARCH_CANDIDATE_FILES,
  planBundleDigest,
  readFile,
  readFileLines,
  readInitiativeDoc,
  scanInitiativeDocs,
  search,
  writeDoc,
  type InitiativeFsViolation,
} from '../src/host/initiative-fs.ts'

function setupSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'orch-init-fs-'))
  const repoDir = join(root, 'repo')
  const outsideDir = join(root, 'outside')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  writeFileSync(join(repoDir, 'src', 'index.ts'), 'export const hello = "world"\n', 'utf8')
  writeFileSync(join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET=top-secret-value\n', 'utf8')
  return {
    root,
    repoDir,
    outsideDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('1. blocks ../ and mixed-slash path traversal on read, list, search, and write', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    const traversalInputs = [
      '../outside/secret.txt',
      'src/../../outside/secret.txt',
      '..\\outside\\secret.txt',
      'src\\..\\..\\outside\\secret.txt',
      '/etc/passwd',
      'src/index.ts\0.md',
    ]

    for (const p of traversalInputs) {
      assert.throws(
        () => readFile(repoDir, p, { onViolation }),
        (err: unknown) => err instanceof InitiativeSecurityError,
      )
      assert.throws(
        () => listFiles(repoDir, { subPath: p, onViolation }),
        (err: unknown) => err instanceof InitiativeSecurityError,
      )
      assert.throws(
        () => search(repoDir, 'secret', { subPath: p, onViolation }),
        (err: unknown) => err instanceof InitiativeSecurityError,
      )
    }

    assert.throws(
      () => writeDoc(repoDir, '../outside', 'evil.md', '# evil', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'PATH_TRAVERSAL',
    )
    assert.throws(
      () => writeDoc(repoDir, 'alpha', '..\\evil.md', '# evil', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'PATH_TRAVERSAL',
    )

    assert.ok(violations.length >= traversalInputs.length * 3 + 2)
  } finally {
    cleanup()
  }
})

test('2. blocks symlinks pointing outside repoDir (files, intermediate dirs, dangling links, and writeDoc symlink targets)', () => {
  const { repoDir, outsideDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    // File symlink to outside
    symlinkSync(join(outsideDir, 'secret.txt'), join(repoDir, 'escape-file.txt'))
    // Directory symlink to outside
    symlinkSync(outsideDir, join(repoDir, 'escape-dir'))
    // Dangling symlink to outside
    symlinkSync(join(outsideDir, 'nonexistent.txt'), join(repoDir, 'dangling-escape.txt'))

    // listFiles & search must silently skip escaping symlinks without leaking outside files
    const listed = listFiles(repoDir)
    assert.deepEqual(listed.files, ['src/index.ts'])
    const found = search(repoDir, 'OUTSIDE_SECRET')
    assert.equal(found.matches.length, 0)

    // Explicit read/subPath on symlink escapes must throw SYMLINK_ESCAPE and audit
    assert.throws(
      () => readFile(repoDir, 'escape-file.txt', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SYMLINK_ESCAPE',
    )
    assert.throws(
      () => readFile(repoDir, 'escape-dir/secret.txt', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SYMLINK_ESCAPE',
    )
    assert.throws(
      () => readFile(repoDir, 'dangling-escape.txt', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SYMLINK_ESCAPE',
    )
    assert.throws(
      () => listFiles(repoDir, { subPath: 'escape-dir', onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SYMLINK_ESCAPE',
    )

    // Intermediate symlink in docs/initiatives/escaped-slug -> outsideDir
    mkdirSync(join(repoDir, 'docs', 'initiatives'), { recursive: true })
    symlinkSync(outsideDir, join(repoDir, 'docs', 'initiatives', 'escaped-slug'))
    assert.throws(
      () => writeDoc(repoDir, 'escaped-slug', 'plan.md', '# escaped', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SYMLINK_ESCAPE',
    )

    // Existing file symlink inside a valid slug directory
    mkdirSync(join(repoDir, 'docs', 'initiatives', 'valid-slug'), { recursive: true })
    symlinkSync(join(outsideDir, 'secret.txt'), join(repoDir, 'docs', 'initiatives', 'valid-slug', 'intent.md'))
    assert.throws(
      () => writeDoc(repoDir, 'valid-slug', 'intent.md', '# overwrite symlink', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SYMLINK_ESCAPE',
    )
    assert.equal(readFileSync(join(outsideDir, 'secret.txt'), 'utf8'), 'OUTSIDE_SECRET=top-secret-value\n')
    assert.ok(violations.every((v) => !v.reason.includes('top-secret-value')))
  } finally {
    cleanup()
  }
})

test('3. excludes and blocks sensitive files & case variants (.env, .ENV, .env.local, .git/config, *.key, *.pem, id_rsa*, *credentials*)', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    mkdirSync(join(repoDir, '.git'), { recursive: true })
    writeFileSync(join(repoDir, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8')
    writeFileSync(join(repoDir, '.env'), 'API_SECRET=super-secret-123\n', 'utf8')
    writeFileSync(join(repoDir, '.env.local'), 'LOCAL_TOKEN=tok-123\n', 'utf8')
    writeFileSync(join(repoDir, 'server.key'), 'PRIVATE KEY DATA\n', 'utf8')
    writeFileSync(join(repoDir, 'cert.pem'), 'CERT DATA\n', 'utf8')
    writeFileSync(join(repoDir, 'id_rsa'), 'SSH PRIVATE KEY\n', 'utf8')
    writeFileSync(join(repoDir, 'aws-credentials.json'), '{"secret":"aws-xyz"}\n', 'utf8')
    // Also a symlink inside repo pointing to .env
    symlinkSync(join(repoDir, '.env'), join(repoDir, 'harmless-readme.txt'))

    const listed = listFiles(repoDir)
    assert.deepEqual(listed.files, ['src/index.ts'])

    const searched = search(repoDir, 'super-secret-123')
    assert.equal(searched.matches.length, 0)

    const sensitiveTargets = [
      '.env',
      '.ENV',
      '.env.local',
      '.ENV.production',
      '.git/config',
      '.GIT/HEAD',
      'server.key',
      'SERVER.KEY',
      'cert.pem',
      'id_rsa',
      'id_rsa.pub',
      'aws-credentials.json',
      'My-Credentials.txt',
      'harmless-readme.txt',
    ]

    for (const target of sensitiveTargets) {
      assert.throws(
        () => readFile(repoDir, target, { onViolation }),
        (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'SENSITIVE_PATH',
        `Expected SENSITIVE_PATH for ${target}`,
      )
    }

    assert.equal(violations.length, sensitiveTargets.length)
    for (const v of violations) {
      assert.equal(v.code, 'SENSITIVE_PATH')
      assert.ok(!v.reason.includes('super-secret-123'))
      assert.ok(!v.reason.includes('PRIVATE KEY'))
    }
  } finally {
    cleanup()
  }
})

test('4. blocks attempts to write source paths or escape docs/initiatives/{slug}/', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    assert.throws(
      () => writeDoc(repoDir, 'src', 'a.ts', 'evil', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'INVALID_FILENAME',
    )
    assert.throws(
      () => writeDoc(repoDir, 'alpha', '../../src/index.ts', 'evil', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'PATH_TRAVERSAL',
    )
    assert.throws(
      () => writeDoc(repoDir, 'other/../evil', 'plan.md', 'evil', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'PATH_TRAVERSAL',
    )
    assert.throws(
      () => writeDoc(repoDir, 'Invalid_Slug', 'plan.md', 'evil', { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'INVALID_SLUG',
    )

    assert.equal(readFileSync(join(repoDir, 'src', 'index.ts'), 'utf8'), 'export const hello = "world"\n')
    assert.equal(violations.length, 4)
  } finally {
    cleanup()
  }
})

test('5. blocks non-.md extensions (.txt, .sh, .ts, plan.md.bak, .MD, hidden .md)', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    const badNames = ['notes.txt', 'run.sh', 'patch.ts', 'plan.md.bak', 'PLAN.MD', '.hidden.md', '.md']
    for (const name of badNames) {
      assert.throws(
        () => writeDoc(repoDir, 'alpha', name, '# bad', { onViolation }),
        (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'INVALID_FILENAME',
        `Expected INVALID_FILENAME for ${name}`,
      )
    }
    assert.equal(violations.length, badNames.length)
  } finally {
    cleanup()
  }
})

test('6. blocks cross-initiative writes when expectedSlug is enforced or filename targets another directory', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    // Attempt to write beta while bound to alpha
    assert.throws(
      () => writeDoc(repoDir, 'beta', 'spec.md', '# cross', { expectedSlug: 'alpha', onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'CROSS_INITIATIVE_WRITE',
    )
    // Attempt via ../beta/spec.md
    assert.throws(
      () => writeDoc(repoDir, 'alpha', '../beta/spec.md', '# cross', { expectedSlug: 'alpha', onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'PATH_TRAVERSAL',
    )
    // Attempt via an absolute path into beta
    assert.throws(
      () => writeDoc(repoDir, 'alpha', '/docs/initiatives/beta/spec.md', '# cross', { expectedSlug: 'alpha', onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'PATH_TRAVERSAL',
    )
    // FR-005: a relative sub-path such as beta/spec.md is a safe sub-directory of alpha and can
    // never reach the beta initiative.
    const nested = writeDoc(repoDir, 'alpha', 'beta/spec.md', '# nested', { expectedSlug: 'alpha', onViolation })
    assert.equal(nested.path, 'docs/initiatives/alpha/beta/spec.md')

    assert.equal(listInitiativeDocs(repoDir, 'beta').length, 0)
    assert.equal(violations.length, 3)
  } finally {
    cleanup()
  }
})

test('7. blocks document writes exceeding 256 KiB limit', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)

    const oversized = 'a'.repeat(MAX_INITIATIVE_DOC_BYTES + 1)
    assert.throws(
      () => writeDoc(repoDir, 'alpha', 'spec.md', oversized, { onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'DOC_TOO_LARGE',
    )
    assert.equal(violations[0]?.code, 'DOC_TOO_LARGE')

    // Exact 256 KiB succeeds
    const exact = 'b'.repeat(MAX_INITIATIVE_DOC_BYTES)
    const ok = writeDoc(repoDir, 'alpha', 'spec.md', exact)
    assert.equal(ok.bytes, MAX_INITIATIVE_DOC_BYTES)
  } finally {
    cleanup()
  }
})

test('8. redacts embedded credentials in readFile/search and performs atomic writeDoc + deterministic computeDocSha256', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const modelSecret = 'ds-live-secret-998877665544'
    writeFileSync(
      join(repoDir, 'src', 'config-sample.ts'),
      [
        'export const authHeader = "Authorization: Bearer my-bearer-secret-token"',
        'export const ghToken = "ghp_1234567890abcdef123456"',
        'export const openaiToken = "sk-proj1234567890abcdef"',
        'export const dbUrl = "https://admin:hunter2pass@db.example.com/app"',
        `export const modelKey = "${modelSecret}"`,
        'export const safeFlag = "FEATURE_ENABLED=true"',
      ].join('\n'),
      'utf8',
    )

    const readRes = readFile(repoDir, 'src/config-sample.ts', { secrets: [modelSecret] })
    assert.ok(!readRes.content.includes('my-bearer-secret-token'))
    assert.ok(!readRes.content.includes('ghp_1234567890abcdef123456'))
    assert.ok(!readRes.content.includes('sk-proj1234567890abcdef'))
    assert.ok(!readRes.content.includes('hunter2pass'))
    assert.ok(!readRes.content.includes(modelSecret))
    assert.ok(readRes.content.includes('[REDACTED]'))
    assert.ok(readRes.content.includes('FEATURE_ENABLED=true'))

    const searchRes = search(repoDir, 'export const', { secrets: [modelSecret] })
    assert.ok(searchRes.matches.length >= 5)
    for (const m of searchRes.matches) {
      assert.ok(!m.text.includes('my-bearer-secret-token'))
      assert.ok(!m.text.includes('ghp_1234567890abcdef123456'))
      assert.ok(!m.text.includes('sk-proj1234567890abcdef'))
      assert.ok(!m.text.includes('hunter2pass'))
      assert.ok(!m.text.includes(modelSecret))
    }

    // Valid atomic writeDoc to docs/initiatives/{slug}/intent.md
    const docV1 = '# Intent · 达人知识图谱\n\n第一版目标。\n'
    const res1 = writeDoc(repoDir, 'creator-kg', 'intent.md', docV1, { expectedSlug: 'creator-kg' })
    assert.equal(res1.path, 'docs/initiatives/creator-kg/intent.md')
    assert.equal(res1.sha256, computeDocSha256(docV1))
    assert.equal(computeDocSha256(docV1), computeDocSha256(docV1))

    // Single-byte mutation changes SHA-256
    const docV2 = '# Intent · 达人知识图谱\n\n第一版目标!\n'
    assert.notEqual(computeDocSha256(docV1), computeDocSha256(docV2))

    // Verify no leftover temp files and other workspace files unchanged
    const dirFiles = readdirSync(join(repoDir, 'docs', 'initiatives', 'creator-kg'))
    assert.deepEqual(dirFiles, ['intent.md'])
    assert.equal(readFileSync(join(repoDir, 'src', 'index.ts'), 'utf8'), 'export const hello = "world"\n')

    // Read back via listInitiativeDocs & readInitiativeDoc
    const docs = listInitiativeDocs(repoDir, 'creator-kg', { expectedSlug: 'creator-kg' })
    assert.equal(docs.length, 1)
    assert.equal(docs[0].sha256, res1.sha256)

    const docRead = readInitiativeDoc(repoDir, 'creator-kg', 'intent.md', { expectedSlug: 'creator-kg' })
    assert.equal(docRead.content, docV1)
    assert.equal(docRead.sha256, res1.sha256)

    // Single-file subPath in search succeeds without raising INVALID_PATH while preserving redaction
    const singleFileSearch = search(repoDir, 'FEATURE_ENABLED', {
      subPath: 'src/config-sample.ts',
      secrets: [modelSecret],
    })
    assert.equal(singleFileSearch.matches.length, 1)
    assert.equal(singleFileSearch.matches[0].path, 'src/config-sample.ts')

    // UTF-8 safe truncation check in readFile
    writeFileSync(join(repoDir, 'src', 'chinese.txt'), '你好世界ABCD', 'utf8')
    const truncRes = readFile(repoDir, 'src/chinese.txt', { maxBytes: 7 })
    assert.equal(truncRes.truncated, true)
    assert.ok(!truncRes.content.includes('\uFFFD'))
    assert.equal(truncRes.content, '你好')
  } finally {
    cleanup()
  }
})

// ---------------------------------------------------------------------------
// TASK-001 (FR-001 / FR-002 / FR-005 / DR-004 / SEC-002 / NFR-002)
// ---------------------------------------------------------------------------

function git(cwd: string, ...args: string[]) {
  const res = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout
}

function setupGitRepo() {
  const sb = setupSandbox()
  const { repoDir } = sb
  git(repoDir, 'init', '-q', '-b', 'main')
  writeFileSync(join(repoDir, '.gitignore'), 'dist/\n*.log\n!keep.log\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'service.ts'), 'export function computeGraphEdges() {\n  return 1\n}\n', 'utf8')
  writeFileSync(join(repoDir, 'src', 'util.ts'), 'export const helper = () => computeGraphEdges()\n', 'utf8')
  mkdirSync(join(repoDir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(repoDir, 'node_modules', 'pkg', 'index.js'), 'function computeGraphEdges() {}\n', 'utf8')
  mkdirSync(join(repoDir, 'dist'), { recursive: true })
  writeFileSync(join(repoDir, 'dist', 'bundle.js'), 'computeGraphEdges()\n', 'utf8')
  writeFileSync(join(repoDir, 'debug.log'), 'computeGraphEdges log\n', 'utf8')
  writeFileSync(join(repoDir, 'keep.log'), 'kept computeGraphEdges\n', 'utf8')
  git(repoDir, 'add', '.')
  git(repoDir, 'commit', '-q', '-m', 'init')
  // Sensitive files NOT covered by .gitignore and left untracked.
  writeFileSync(join(repoDir, '.env'), 'computeGraphEdges=super-secret-env\n', 'utf8')
  writeFileSync(join(repoDir, 'server.key'), 'computeGraphEdges PRIVATE\n', 'utf8')
  writeFileSync(join(repoDir, 'aws-credentials.json'), '{"computeGraphEdges":"x"}\n', 'utf8')
  // Untracked, non-ignored source file.
  writeFileSync(join(repoDir, 'src', 'new-file.ts'), '// computeGraphEdges usage\n', 'utf8')
  return sb
}

const MISSING_RG = '/nonexistent/bin/rg-missing'

test('9. git-aware listFiles/search honour .gitignore, skip node_modules and the sensitive blacklist, and the walker/JS fallbacks are equivalent', () => {
  const { repoDir, cleanup } = setupGitRepo()
  try {
    const expected = ['.gitignore', 'keep.log', 'src/index.ts', 'src/new-file.ts', 'src/service.ts', 'src/util.ts']
    const viaGit = listFiles(repoDir)
    assert.equal(viaGit.source, 'git')
    assert.deepEqual(viaGit.files, expected)
    assert.equal(viaGit.truncated, false)

    const viaWalk = listFiles(repoDir, { engine: 'walk' })
    assert.equal(viaWalk.source, 'walk')
    assert.deepEqual(viaWalk.files, expected)

    const limited = listFiles(repoDir, { limit: 2 })
    assert.deepEqual(limited.files, expected.slice(0, 2))
    assert.equal(limited.truncated, true)
    assert.equal(listFiles(repoDir, { limit: 6 }).truncated, false)

    assert.deepEqual(listFiles(repoDir, { glob: 'src/**/*.ts' }).files, expected.filter((f) => f.startsWith('src/')))
    assert.deepEqual(listFiles(repoDir, { glob: '*.{log,ts}', engine: 'walk' }).files, expected.filter((f) => f !== '.gitignore'))

    const rg = search(repoDir, 'computeGraphEdges')
    assert.equal(rg.engine, 'rg')
    assert.deepEqual(
      rg.matches.map((m) => `${m.path}:${m.line}`),
      ['keep.log:1', 'src/new-file.ts:1', 'src/service.ts:1', 'src/util.ts:1'],
    )
    assert.equal(rg.truncated, false)
    for (const m of rg.matches) assert.ok(!m.text.includes('super-secret-env'))

    const js = search(repoDir, 'computeGraphEdges', { rgPath: MISSING_RG })
    assert.equal(js.engine, 'js')
    assert.deepEqual(js.matches, rg.matches)
    assert.equal(js.truncated, rg.truncated)

    const walkJs = search(repoDir, 'computeGraphEdges', { engine: 'js', listEngine: 'walk' })
    assert.deepEqual(walkJs.matches, rg.matches)

    // Match-count truncation is reported (and is not reported when the cap is exactly met).
    for (const opts of [{}, { rgPath: MISSING_RG }]) {
      const cut = search(repoDir, 'computeGraphEdges', { ...opts, maxResults: 2 })
      assert.equal(cut.matches.length, 2)
      assert.equal(cut.truncated, true)
      const exact = search(repoDir, 'computeGraphEdges', { ...opts, maxResults: 4 })
      assert.equal(exact.matches.length, 4)
      assert.equal(exact.truncated, false)
      const bytesCut = search(repoDir, 'computeGraphEdges', { ...opts, maxTotalBytes: 40 })
      assert.equal(bytesCut.matches.length, 1)
      assert.equal(bytesCut.truncated, true)
    }

    // Explicit requests for ignored or sensitive locations never leak content.
    assert.deepEqual(listFiles(repoDir, { subPath: 'node_modules' }).files, [])
    assert.deepEqual(listFiles(repoDir, { subPath: 'node_modules', engine: 'walk' }).files, [])
    assert.throws(() => search(repoDir, 'x', { subPath: '.env' }), (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SENSITIVE_PATH')

    // Even a force-tracked node_modules file stays excluded.
    git(repoDir, 'add', '-f', 'node_modules/pkg/index.js')
    assert.deepEqual(listFiles(repoDir).files, expected)
  } finally {
    cleanup()
  }
})

test('10. regex, glob and contextLines produce identical results with ripgrep and the JS fallback', () => {
  const { repoDir, cleanup } = setupGitRepo()
  try {
    writeFileSync(
      join(repoDir, 'src', 'multi.ts'),
      ['// header', 'const alpha = 1', 'const beta = 2', 'function gammaHandler() {}', 'const delta = 4', '// footer'].join('\r\n') + '\r\n',
      'utf8',
    )
    writeFileSync(join(repoDir, 'src', 'blob.bin'), Buffer.from([0x63, 0x6f, 0x6e, 0x73, 0x74, 0x00, 0x01, 0x02]))
    const cases: Array<[string, Parameters<typeof search>[2]]> = [
      ['^const (alpha|delta)', { regex: true, contextLines: 1 }],
      ['GAMMA', { glob: '*.ts', contextLines: 2 }],
      ['GAMMA', { caseSensitive: true }],
      ['const', { glob: 'src/m*.ts' }],
      ['Handler\\(\\)', { regex: true, subPath: 'src' }],
      ['const', {}],
    ]
    for (const [query, opts] of cases) {
      const viaRg = search(repoDir, query, opts)
      const viaJs = search(repoDir, query, { ...opts, rgPath: MISSING_RG })
      assert.equal(viaRg.engine, 'rg')
      assert.equal(viaJs.engine, 'js')
      assert.deepEqual(viaJs.matches, viaRg.matches, `engines diverge for ${query}`)
      assert.equal(viaJs.truncated, viaRg.truncated)
      assert.ok(viaRg.matches.every((m) => m.path !== 'src/blob.bin'))
    }
    const ctx = search(repoDir, '^const (alpha|delta)', { regex: true, contextLines: 1 })
    assert.deepEqual(ctx.matches.map((m) => [m.line, m.before, m.after]), [
      [2, ['// header'], ['const beta = 2']],
      [5, ['function gammaHandler() {}'], ['// footer']],
    ])
    assert.throws(() => search(repoDir, '(unclosed', { regex: true }), /Invalid regex/)
  } finally {
    cleanup()
  }
})

test('11. search reports truncated when candidate enumeration exceeds MAX_SEARCH_CANDIDATE_FILES', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    git(repoDir, 'init', '-q', '-b', 'main')
    const bulk = join(repoDir, 'bulk')
    mkdirSync(bulk)
    for (let i = 0; i <= MAX_SEARCH_CANDIDATE_FILES; i++) {
      writeFileSync(join(bulk, `f${String(i).padStart(5, '0')}.txt`), i === 7 ? 'needle\n' : 'hay\n')
    }
    mkdirSync(join(repoDir, 'node_modules', 'big'), { recursive: true })
    for (let i = 0; i < 500; i++) writeFileSync(join(repoDir, 'node_modules', 'big', `m${i}.js`), 'needle\n')
    const started = performance.now()
    const res = search(repoDir, 'needle')
    const elapsed = performance.now() - started
    assert.equal(res.truncated, true)
    assert.deepEqual(res.matches.map((m) => m.path), ['bulk/f00007.txt'])
    console.log(`search over ${MAX_SEARCH_CANDIDATE_FILES + 1} files + node_modules: ${elapsed.toFixed(0)} ms (${res.engine})`)
  } finally {
    cleanup()
  }
})

test('12. readFileLines pages true lines after seeking to offset (tail of a >3000-line, >100 KiB file) within budget', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const lines = Array.from({ length: 3200 }, (_, i) => `line ${String(i + 1).padStart(5, '0')} ${'x'.repeat(30)}`)
    writeFileSync(join(repoDir, 'src', 'big.ts'), lines.join('\n') + '\n', 'utf8')
    assert.ok(Buffer.byteLength(lines.join('\n')) > 100 * 1024)

    const page = readFileLines(repoDir, 'src/big.ts', { offset: 2600, limit: 10 })
    assert.equal(page.startLine, 2600)
    assert.equal(page.endLine, 2609)
    assert.equal(page.totalLines, 3200)
    assert.equal(page.content, lines.slice(2599, 2609).join('\n'))
    assert.equal(page.truncated, false)
    assert.equal(page.eof, false)

    const tail = readFileLines(repoDir, 'src/big.ts', { offset: 3195 })
    assert.deepEqual([tail.startLine, tail.endLine, tail.eof, tail.truncated], [3195, 3200, true, false])
    assert.equal(tail.content, lines.slice(3194).join('\n'))

    const head = readFileLines(repoDir, 'src/big.ts')
    assert.equal(head.truncated, true)
    assert.equal(head.eof, false)
    assert.ok(head.bytes <= MAX_READ_FILE_BYTES)
    assert.equal(head.content, lines.slice(0, head.endLine).join('\n'))

    const beyond = readFileLines(repoDir, 'src/big.ts', { offset: 5000, limit: 5 })
    assert.deepEqual([beyond.content, beyond.endLine, beyond.eof], ['', 4999, true])

    // 10,000-line file tail read latency (NFR-001 target < 200 ms).
    const many = Array.from({ length: 10_000 }, (_, i) => `row ${i + 1}`)
    writeFileSync(join(repoDir, 'src', 'many.txt'), many.join('\n'), 'utf8')
    const started = performance.now()
    const last = readFileLines(repoDir, 'src/many.txt', { offset: 9_998, limit: 50 })
    const elapsed = performance.now() - started
    assert.equal(last.content, 'row 9998\nrow 9999\nrow 10000')
    assert.equal(last.totalLines, 10_000)
    assert.equal(last.eof, true)
    assert.ok(elapsed < 200, `tail read took ${elapsed} ms`)

    // CRLF, no trailing newline, redaction and UTF-8.
    writeFileSync(join(repoDir, 'src', 'crlf.txt'), 'a\r\ntoken=abc123\r\n你好', 'utf8')
    const crlf = readFileLines(repoDir, 'src/crlf.txt', { offset: 2 })
    assert.equal(crlf.content, 'token=[REDACTED]\n你好')
    assert.equal(crlf.totalLines, 3)
    assert.equal(crlf.eof, true)

    // A single line larger than the cap is cut UTF-8 safely and reported.
    writeFileSync(join(repoDir, 'src', 'wide.txt'), '界'.repeat(30_000) + '\nnext\n', 'utf8')
    const wide = readFileLines(repoDir, 'src/wide.txt')
    assert.deepEqual([wide.endLine, wide.truncated, wide.eof], [1, true, false])
    assert.ok(wide.bytes <= MAX_READ_FILE_BYTES)
    assert.ok(!wide.content.includes('\uFFFD'))

    writeFileSync(join(repoDir, 'src', 'bin.dat'), Buffer.from([1, 2, 0, 3]))
    assert.throws(() => readFileLines(repoDir, 'src/bin.dat'), (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'INVALID_PATH')
    assert.throws(() => readFileLines(repoDir, '.env'), (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SENSITIVE_PATH')
  } finally {
    cleanup()
  }
})

test('13. safe relative sub-directory docs: nested writes/listing/reads succeed; traversal, hidden, symlink and non-.md paths are blocked', () => {
  const { repoDir, outsideDir, cleanup } = setupSandbox()
  try {
    const violations: InitiativeFsViolation[] = []
    const onViolation = (v: InitiativeFsViolation) => violations.push(v)
    const opts = { expectedSlug: 'alpha', onViolation }

    writeDoc(repoDir, 'alpha', 'plan.md', '# Plan\n', opts)
    const task = writeDoc(repoDir, 'alpha', 'plans/tasks/TASK-001.md', '# TASK-001\n', opts)
    assert.equal(task.path, 'docs/initiatives/alpha/plans/tasks/TASK-001.md')
    const read = readInitiativeDoc(repoDir, 'alpha', 'plans/tasks/TASK-001.md', opts)
    assert.equal(read.content, '# TASK-001\n')
    assert.equal(read.filename, 'plans/tasks/TASK-001.md')

    // Noise that must never be listed: hidden dirs/files, non-.md, symlinks.
    const slugDir = join(repoDir, 'docs', 'initiatives', 'alpha')
    mkdirSync(join(slugDir, '.drafts'), { recursive: true })
    writeFileSync(join(slugDir, '.drafts', 'secret.md'), 'hidden')
    writeFileSync(join(slugDir, 'plans', 'notes.txt'), 'txt')
    writeFileSync(join(outsideDir, 'leak.md'), 'outside')
    symlinkSync(join(outsideDir, 'leak.md'), join(slugDir, 'plans', 'link.md'))
    symlinkSync(outsideDir, join(slugDir, 'plans', 'linkdir'))
    assert.deepEqual(
      listInitiativeDocs(repoDir, 'alpha', opts).map((d) => d.filename),
      ['plan.md', 'plans/tasks/TASK-001.md'],
    )

    const blocked: Array<[string, string]> = [
      ['plans/../../beta/plan.md', 'PATH_TRAVERSAL'],
      ['/plans/x.md', 'PATH_TRAVERSAL'],
      ['.hidden/x.md', 'INVALID_FILENAME'],
      ['plans/.tasks/x.md', 'INVALID_FILENAME'],
      ['plans/x.txt', 'INVALID_FILENAME'],
      ['plans//x.md', 'INVALID_FILENAME'],
      ['plans/./x.md', 'INVALID_FILENAME'],
      ['plans\\x.md', 'INVALID_FILENAME'],
      ['plans/.env/x.md', 'INVALID_FILENAME'],
      ['plans/credentials/x.md', 'SENSITIVE_PATH'],
      ['plans/linkdir/x.md', 'SYMLINK_ESCAPE'],
      ['plans/link.md', 'SYMLINK_ESCAPE'],
      ['a/b/c/d/e/f/g/h/i.md', 'INVALID_FILENAME'],
    ]
    for (const [name, code] of blocked) {
      assert.throws(
        () => writeDoc(repoDir, 'alpha', name, '# x', opts),
        (e: unknown) => e instanceof InitiativeSecurityError && e.code === code,
        `expected ${code} for ${name}`,
      )
    }
    assert.throws(
      () => readInitiativeDoc(repoDir, 'alpha', 'plans/link.md', opts),
      (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SYMLINK_ESCAPE',
    )
    assert.equal(readFileSync(join(outsideDir, 'leak.md'), 'utf8'), 'outside')
    assert.equal(readdirSync(outsideDir).sort().join(','), 'leak.md,secret.txt')

    // Intermediate symlinked directory inside the repo is blocked as well.
    mkdirSync(join(repoDir, 'elsewhere'))
    symlinkSync(join(repoDir, 'elsewhere'), join(slugDir, 'specs'))
    assert.throws(
      () => writeDoc(repoDir, 'alpha', 'specs/x.md', '# x', opts),
      (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SYMLINK_ESCAPE',
    )
    assert.deepEqual(readdirSync(join(repoDir, 'elsewhere')), [])
    assert.equal(violations.length, blocked.length + 2)
  } finally {
    cleanup()
  }
})

test('14. 2 MiB aggregate cap per initiative and same-directory atomic temp files', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const chunk = 'a'.repeat(MAX_INITIATIVE_DOC_BYTES)
    for (let i = 0; i < 8; i++) writeDoc(repoDir, 'big', `plans/p${i}.md`, chunk)
    // 8 × 256 KiB = 2 MiB exactly; overwriting in place stays within the cap.
    writeDoc(repoDir, 'big', 'plans/p0.md', chunk)
    assert.throws(
      () => writeDoc(repoDir, 'big', 'plans/p8.md', 'x'),
      (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'DOC_TOO_LARGE',
    )
    assert.equal(existsSync(join(repoDir, 'docs', 'initiatives', 'big', 'plans', 'p8.md')), false)
    const scan = scanInitiativeDocs(repoDir, 'big')
    assert.equal(scan.docs.length, 8)
    assert.equal(scan.totalBytes, MAX_INITIATIVE_TOTAL_BYTES)
    assert.equal(scan.truncated, false)

    // An out-of-band file pushing the tree over 2 MiB is reported, not silently listed.
    writeFileSync(join(repoDir, 'docs', 'initiatives', 'big', 'zz.md'), 'overflow')
    const over = scanInitiativeDocs(repoDir, 'big')
    assert.equal(over.truncated, true)
    assert.equal(over.docs.length, 8)

    // The temp file is created in dirname(target): writing into a writable sub-directory works
    // even when the slug directory itself is read-only, and no temp files are left behind.
    writeDoc(repoDir, 'atomic', 'plans/tasks/TASK-001.md', '# one\n')
    const slugDir = join(repoDir, 'docs', 'initiatives', 'atomic')
    chmodSync(slugDir, 0o555)
    try {
      const res = writeDoc(repoDir, 'atomic', 'plans/tasks/TASK-001.md', '# two\n')
      assert.equal(res.sha256, computeDocSha256('# two\n'))
    } finally {
      chmodSync(slugDir, 0o755)
    }
    assert.deepEqual(readdirSync(join(slugDir, 'plans', 'tasks')), ['TASK-001.md'])
    assert.deepEqual(readdirSync(slugDir), ['plans'])
  } finally {
    cleanup()
  }
})

const EVALUATE_PLAN = join(import.meta.dirname, '..', '.agents', 'plugins', 'sdlc-tickets', 'skills', 'plan-readiness', 'scripts', 'evaluate_plan.py')

function upstreamBundle(slugDir: string): string {
  const res = spawnSync('python3', [EVALUATE_PLAN, '.', '--type', 'feature'], { cwd: slugDir, encoding: 'utf8' })
  const parsed = JSON.parse(res.stdout)
  assert.match(parsed.bundle_sha256, /^[a-f0-9]{64}$/)
  return parsed.bundle_sha256
}

const hasPython = spawnSync('python3', ['--version']).status === 0

test('15. computePlanBundleSha256 is byte-identical to evaluate_plan.py bundle_sha256', { skip: !hasPython && 'python3 unavailable' }, () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const slugDir = join(repoDir, 'docs', 'initiatives', 'bundle')
    writeDoc(repoDir, 'bundle', 'plan.md', '# Plan\n\n中文内容\n')
    // plans/ absent ⇒ single entry plan.md:{sha}
    const single = computePlanBundleSha256(repoDir, 'bundle')
    assert.equal(single, upstreamBundle(slugDir))
    assert.equal(single, createHash('sha256').update(`plan.md:${computeDocSha256('# Plan\n\n中文内容\n')}`).digest('hex'))

    writeDoc(repoDir, 'bundle', 'plans/tasks/TASK-001.md', '# TASK-001\n')
    writeDoc(repoDir, 'bundle', 'plans/tasks/TASK-010.md', '# TASK-010\n')
    writeDoc(repoDir, 'bundle', 'plans/a-b.md', 'dash')
    writeDoc(repoDir, 'bundle', 'plans/a/b.md', 'slash')
    writeDoc(repoDir, 'bundle', 'plans/任务.md', 'unicode')
    writeDoc(repoDir, 'bundle', 'plans/Z.md', 'upper')
    writeDoc(repoDir, 'bundle', 'intent.md', 'not part of the bundle')
    writeFileSync(join(slugDir, 'plans', 'notes.txt'), 'ignored by both')
    const bundle = computePlanBundle(repoDir, 'bundle')
    assert.equal(bundle.bundleSha256, upstreamBundle(slugDir))
    assert.deepEqual(bundle.entries.map((e) => e.path), [
      'plan.md',
      'plans/Z.md',
      'plans/a-b.md',
      'plans/a/b.md',
      'plans/tasks/TASK-001.md',
      'plans/tasks/TASK-010.md',
      'plans/任务.md',
    ])
    assert.equal(planBundleDigest([...bundle.entries].reverse()), bundle.bundleSha256)

    // Fail closed when upstream hashing would diverge or be unsafe.
    symlinkSync(join(slugDir, 'plan.md'), join(slugDir, 'plans', 'alias.md'))
    assert.throws(() => computePlanBundleSha256(repoDir, 'bundle'), (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SYMLINK_ESCAPE')
    rmSync(join(slugDir, 'plans', 'alias.md'))
    writeFileSync(join(slugDir, 'plans', '.hidden.md'), 'x')
    assert.throws(() => computePlanBundleSha256(repoDir, 'bundle'), (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'INVALID_FILENAME')
    rmSync(join(slugDir, 'plans', '.hidden.md'))
    assert.equal(computePlanBundleSha256(repoDir, 'bundle'), bundle.bundleSha256)
    assert.throws(() => computePlanBundleSha256(repoDir, 'missing'), (e: unknown) => (e as { code?: string }).code === 'ENOENT')
  } finally {
    cleanup()
  }
})

test('16. search preserves blank context lines and empty matches as "" (never "Activity") across rg and JS fallback', () => {
  const { repoDir, cleanup } = setupGitRepo()
  try {
    const longBody = 'x'.repeat(320)
    writeFileSync(
      join(repoDir, 'src', 'blanks.ts'),
      [
        'const a = 1;',
        '',
        'const TARGET = 2;',
        '   ',
        'const b = 3;',
        `\x1b[31mconst secretLine = token=my-inline-secret\x1b[0m`,
        `const longLine = "${longBody}";`,
      ].join('\n') + '\n',
      'utf8',
    )

    // Blank and whitespace-only context lines adjacent to a match must return "" (not "Activity")
    for (const opts of [{ subPath: 'src/blanks.ts', contextLines: 1 }, { subPath: 'src/blanks.ts', contextLines: 1, rgPath: MISSING_RG }]) {
      const res = search(repoDir, 'TARGET', opts)
      assert.equal(res.engine, opts.rgPath ? 'js' : 'rg')
      assert.deepEqual(res.matches, [
        {
          path: 'src/blanks.ts',
          line: 3,
          text: 'const TARGET = 2;',
          before: [''],
          after: [''],
        },
      ])
    }

    // Empty-line regex match (^$) must return text: "" (not "Activity") on both engines
    const emptyRg = search(repoDir, '^$', { subPath: 'src/blanks.ts', regex: true, contextLines: 1 })
    const emptyJs = search(repoDir, '^$', { subPath: 'src/blanks.ts', regex: true, contextLines: 1, rgPath: MISSING_RG })
    assert.equal(emptyRg.engine, 'rg')
    assert.equal(emptyJs.engine, 'js')
    assert.deepEqual(emptyRg.matches, [
      {
        path: 'src/blanks.ts',
        line: 2,
        text: '',
        before: ['const a = 1;'],
        after: ['const TARGET = 2;'],
      },
    ])
    assert.deepEqual(emptyJs.matches, emptyRg.matches)

    // Whitespace-only query does not turn into "Activity" and matches line 4 as ""
    const wsRg = search(repoDir, '   ', { subPath: 'src/blanks.ts' })
    const wsJs = search(repoDir, '   ', { subPath: 'src/blanks.ts', rgPath: MISSING_RG })
    assert.equal(wsRg.query, '')
    assert.deepEqual(wsRg.matches, [{ path: 'src/blanks.ts', line: 4, text: '' }])
    assert.deepEqual(wsJs.matches, wsRg.matches)

    // ANSI stripping, secret redaction, and 280-char capping remain enforced
    for (const opts of [{ subPath: 'src/blanks.ts', secrets: ['my-inline-secret'] }, { subPath: 'src/blanks.ts', secrets: ['my-inline-secret'], rgPath: MISSING_RG }]) {
      const red = search(repoDir, 'secretLine', opts)
      assert.equal(red.matches.length, 1)
      assert.equal(red.matches[0].text, 'const secretLine = token=[REDACTED]')
      assert.ok(!red.matches[0].text.includes('\x1b'))

      const capped = search(repoDir, 'longLine', opts)
      assert.equal(capped.matches.length, 1)
      assert.ok(capped.matches[0].text.length <= 280)
      assert.ok(capped.matches[0].text.endsWith('...'))
    }
  } finally {
    cleanup()
  }
})

test('17. computePlanBundle fails closed with SENSITIVE_PATH on sensitive intermediate directories or files under plans/', () => {
  const { repoDir, cleanup } = setupSandbox()
  try {
    const slugDir = join(repoDir, 'docs', 'initiatives', 'sens')
    writeDoc(repoDir, 'sens', 'plan.md', '# Plan\n')
    writeDoc(repoDir, 'sens', 'plans/tasks/TASK-001.md', '# TASK-001\n')
    const baseline = computePlanBundleSha256(repoDir, 'sens')

    const assertBlocked = (setup: () => void, teardown: () => void, expectedCode: 'SENSITIVE_PATH' | 'INVALID_FILENAME', label: string) => {
      const violations: InitiativeFsViolation[] = []
      setup()
      try {
        assert.throws(
          () => computePlanBundle(repoDir, 'sens', { onViolation: (v) => violations.push(v) }),
          (e: unknown) => e instanceof InitiativeSecurityError && e.code === expectedCode,
          `expected ${expectedCode} for ${label}`,
        )
        assert.equal(violations[0]?.code, expectedCode)
      } finally {
        teardown()
      }
    }

    // Out-of-band plans/credentials/leak.md is hidden from listInitiativeDocs AND rejected by computePlanBundle
    assertBlocked(
      () => {
        mkdirSync(join(slugDir, 'plans', 'credentials'), { recursive: true })
        writeFileSync(join(slugDir, 'plans', 'credentials', 'leak.md'), '# leaked\n')
        assert.deepEqual(
          listInitiativeDocs(repoDir, 'sens').map((d) => d.filename),
          ['plan.md', 'plans/tasks/TASK-001.md'],
        )
      },
      () => rmSync(join(slugDir, 'plans', 'credentials'), { recursive: true, force: true }),
      'SENSITIVE_PATH',
      'plans/credentials/leak.md',
    )

    // Nested sensitive directory
    assertBlocked(
      () => {
        mkdirSync(join(slugDir, 'plans', 'tasks', 'my-credentials'), { recursive: true })
        writeFileSync(join(slugDir, 'plans', 'tasks', 'my-credentials', 'leak.md'), '# nested leak\n')
      },
      () => rmSync(join(slugDir, 'plans', 'tasks', 'my-credentials'), { recursive: true, force: true }),
      'SENSITIVE_PATH',
      'plans/tasks/my-credentials/leak.md',
    )

    // Out-of-band plans/.git/ fails closed immediately without recursing
    assertBlocked(
      () => {
        mkdirSync(join(slugDir, 'plans', '.git'), { recursive: true })
        writeFileSync(join(slugDir, 'plans', '.git', 'HEAD'), 'ref: refs/heads/main\n')
      },
      () => rmSync(join(slugDir, 'plans', '.git'), { recursive: true, force: true }),
      'SENSITIVE_PATH',
      'plans/.git/HEAD',
    )

    // Out-of-band plans/.env/ or plans/.envrc
    assertBlocked(
      () => {
        mkdirSync(join(slugDir, 'plans', '.env'), { recursive: true })
        writeFileSync(join(slugDir, 'plans', '.env', 'leak.md'), '# env leak\n')
      },
      () => rmSync(join(slugDir, 'plans', '.env'), { recursive: true, force: true }),
      'SENSITIVE_PATH',
      'plans/.env/leak.md',
    )

    assertBlocked(
      () => writeFileSync(join(slugDir, 'plans', '.envrc'), 'export SECRET=1\n'),
      () => rmSync(join(slugDir, 'plans', '.envrc'), { force: true }),
      'SENSITIVE_PATH',
      'plans/.envrc',
    )

    // Out-of-band sensitive leaf .md
    assertBlocked(
      () => writeFileSync(join(slugDir, 'plans', 'tasks', 'credentials.md'), '# creds\n'),
      () => rmSync(join(slugDir, 'plans', 'tasks', 'credentials.md'), { force: true }),
      'SENSITIVE_PATH',
      'plans/tasks/credentials.md',
    )

    // Hidden non-sensitive directory containing .md fails closed with INVALID_FILENAME
    assertBlocked(
      () => {
        mkdirSync(join(slugDir, 'plans', '.drafts'), { recursive: true })
        writeFileSync(join(slugDir, 'plans', '.drafts', 'hidden.md'), '# hidden\n')
      },
      () => rmSync(join(slugDir, 'plans', '.drafts'), { recursive: true, force: true }),
      'INVALID_FILENAME',
      'plans/.drafts/hidden.md',
    )

    assert.equal(computePlanBundleSha256(repoDir, 'sens'), baseline)
  } finally {
    cleanup()
  }
})

test('18. isSensitiveSegment blocks dotless .env* variants (.envrc, .env_local, .env-prod) while keeping normal env* files readable', () => {
  const { repoDir, cleanup } = setupGitRepo()
  try {
    assert.equal(isSensitiveSegment('.envrc'), true)
    assert.equal(isSensitiveSegment('.ENVRC'), true)
    assert.equal(isSensitiveSegment('.env_local'), true)
    assert.equal(isSensitiveSegment('.env-prod'), true)
    assert.equal(isSensitiveSegment('env.ts'), false)
    assert.equal(isSensitiveSegment('dotenv.config.ts'), false)

    writeFileSync(join(repoDir, '.envrc'), 'export DIRENV_SECRET=envrc-secret-needle\n', 'utf8')
    writeFileSync(join(repoDir, '.env_local'), 'LOCAL_SECRET=envrc-secret-needle\n', 'utf8')
    writeFileSync(join(repoDir, '.env-prod'), 'PROD_SECRET=envrc-secret-needle\n', 'utf8')
    writeFileSync(join(repoDir, 'src', 'env.ts'), 'export const envFlag = true\n', 'utf8')

    for (const engine of ['git', 'walk'] as const) {
      const listed = listFiles(repoDir, { engine })
      assert.ok(listed.files.includes('src/env.ts'))
      assert.ok(!listed.files.includes('.envrc'))
      assert.ok(!listed.files.includes('.env_local'))
      assert.ok(!listed.files.includes('.env-prod'))
    }

    for (const opts of [{}, { rgPath: MISSING_RG }]) {
      assert.equal(search(repoDir, 'envrc-secret-needle', opts).matches.length, 0)
    }

    for (const target of ['.envrc', '.ENVRC', '.env_local', '.env-prod']) {
      assert.throws(
        () => readFile(repoDir, target),
        (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SENSITIVE_PATH',
        `expected SENSITIVE_PATH for readFile(${target})`,
      )
      assert.throws(
        () => readFileLines(repoDir, target),
        (e: unknown) => e instanceof InitiativeSecurityError && e.code === 'SENSITIVE_PATH',
        `expected SENSITIVE_PATH for readFileLines(${target})`,
      )
    }
    assert.equal(readFile(repoDir, 'src/env.ts').content, 'export const envFlag = true\n')
  } finally {
    cleanup()
  }
})
