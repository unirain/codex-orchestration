import assert from 'node:assert/strict'
import {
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
  InitiativeSecurityError,
  listFiles,
  listInitiativeDocs,
  MAX_INITIATIVE_DOC_BYTES,
  readFile,
  readInitiativeDoc,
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
    // Attempt via beta/spec.md
    assert.throws(
      () => writeDoc(repoDir, 'alpha', 'beta/spec.md', '# cross', { expectedSlug: 'alpha', onViolation }),
      (err: unknown) => err instanceof InitiativeSecurityError && err.code === 'CROSS_INITIATIVE_WRITE',
    )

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
