import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import type { ToolContext } from '../src/codex/session.ts'
import { checked } from '../src/executor/process.ts'
import { handoffMountArgs, HANDOFF_CONTAINER_PATH, openTicketRuntime } from '../src/executor/runtime.ts'
import { prepareTicket, ticketKey } from '../src/executor/workspace.ts'
import { instanceDir, loadConfig } from '../src/host/config.ts'
import {
  HANDOFF_MANIFEST_FILE,
  HANDOFF_MANIFEST_SCHEMA,
  HANDOFF_UPSTREAM_REPORTS_DIR,
  readHandoffManifest,
} from '../src/host/handoff.ts'
import {
  computeDocSha256,
  computePlanBundle,
  computePlanBundleSha256,
  listFiles,
  MAX_SEARCH_CANDIDATE_FILES,
  readFileLines,
  search,
  writeDoc,
} from '../src/host/initiative-fs.ts'
import {
  assertInitiativeStageTransition,
  InitiativeStore,
  PLAN_BUNDLE_DOC_PATH,
  type InitiativeStage,
} from '../src/host/initiatives.ts'
import { Host } from '../src/host/runtime.ts'
import { privateDir, serve } from '../src/host/server.ts'
import { formatVersion, prepareStore } from '../src/host/storage.ts'
import { RoleHandlers } from '../src/host/tools.ts'
import { createWebGateway } from '../src/web/gateway.ts'

const MISSING_RG = '/nonexistent/bin/rg-missing'
const REPO_ROOT = join(import.meta.dirname, '..')
const EVALUATE_PLAN_SCRIPT = join(
  REPO_ROOT,
  '.agents',
  'plugins',
  'sdlc-tickets',
  'skills',
  'plan-readiness',
  'scripts',
  'evaluate_plan.py',
)
const HAS_PYTHON3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0 && existsSync(EVALUATE_PLAN_SCRIPT)

function detectDockerImage(): string | null {
  const candidate = process.env.ORCH_TEST_IMAGE || 'orch-local/codex-node:0.171.0'
  const res = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', candidate], {
    timeout: 5000,
    stdio: 'ignore',
  })
  return res.status === 0 ? candidate : null
}

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=Acceptance', '-c', 'user.email=accept@example.com', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    },
  )
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout.trim()
}

function designToolCtx(initiativeId: string, tool: string, callId: string): ToolContext {
  return {
    role: 'design',
    initiativeId,
    threadId: 'mvp0-design-thread',
    turnId: 'mvp0-design-turn',
    assignmentId: 'mvp0-turn-1',
    tool,
    callId,
  }
}

async function authenticateGateway(url: string, launchToken: string) {
  const res = await fetch(url + '/auth/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: launchToken }),
  })
  assert.equal(res.status, 200)
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
  const json = (await res.json()) as { ok: boolean; csrfToken: string }
  assert.equal(json.ok, true)
  return { cookie, csrfToken: json.csrfToken }
}

function makeMvp0TaskCard(id: string, title: string, writeFile: string, testFile: string, extraBody = ''): string {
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
Repository: org/mvp0-demo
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

function makeMvp0PlanMd(rows: string[], specHeaders = 'Specification: [Spec](spec.md)\nSpecification version: 0.1', baseRevision = '073a9af910d561b2c614202ba601a547983a9520'): string {
  return `# Feature Execution Plan: MVP-0 Acceptance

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
Repository: org/mvp0-demo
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

async function waiveMvp0Doc(host: Host, initId: string, docPath: string, sha256: string, tag: string) {
  await host.command('initiative-waive', {
    id: `mvp0-ws-${tag}`,
    initiative: initId,
    kind: 'structure',
    target: docPath,
    targetSha256: sha256,
    reason: 'mvp0 acceptance fixture structure waiver',
  })
  await host.command('initiative-waive', {
    id: `mvp0-we-${tag}`,
    initiative: initId,
    kind: 'eval',
    target: docPath,
    targetSha256: sha256,
    reason: 'mvp0 acceptance fixture eval waiver',
  })
}

function upstreamEvaluatePlanBundleSha(slugDir: string): string {
  const res = spawnSync('python3', [EVALUATE_PLAN_SCRIPT, '.', '--type', 'feature'], {
    cwd: slugDir,
    encoding: 'utf8',
  })
  assert.equal(res.error, undefined, `python3 execution failed: ${String(res.error)}`)
  const parsed = JSON.parse(res.stdout) as { bundle_sha256?: string }
  assert.match(parsed.bundle_sha256 ?? '', /^[a-f0-9]{64}$/)
  return parsed.bundle_sha256!
}

// ---------------------------------------------------------------------------
// AC-001 (Part A): 20,000+ file git repo exploration, <1s rg search & list,
// sensitive/ignored exclusion, JS fallback parity, 10k-line / >100 KiB tail
// pagination (<200ms), and read-only Git baseline.
// ---------------------------------------------------------------------------

test(
  'AC-001 (Part A): 20,000+ file repo list/search (<1s rg + JS fallback parity), 10k-line tail paging (<200ms), and read-only git baseline',
  { timeout: 60_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'orch-mvp0-ac001-'))
    const repoDir = join(root, 'repo')
    const stateDir = join(root, 'state')
    mkdirSync(join(repoDir, 'src', 'host'), { recursive: true })
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const secret = 'sk-mvp0-ac001-secret-99887766'

    runGit(repoDir, 'init', '-q', '-b', 'main')
    writeFileSync(join(repoDir, '.gitignore'), 'dist/\n*.log\n!keep.log\n', 'utf8')

    // Populate 20,000 files in node_modules/ (200 packages x 100 files) all containing the needle
    for (let pkg = 0; pkg < 200; pkg++) {
      const pkgDir = join(repoDir, 'node_modules', `pkg-${String(pkg).padStart(3, '0')}`)
      mkdirSync(pkgDir, { recursive: true })
      for (let f = 0; f < 100; f++) {
        writeFileSync(
          join(pkgDir, `mod-${String(f).padStart(2, '0')}.js`),
          `export const ignored = "MVP0_ACCEPTANCE_NEEDLE_${pkg}_${f}"\n`,
          'utf8',
        )
      }
    }

    // Populate ignored dist/ build artifacts and ignored/negated log files
    mkdirSync(join(repoDir, 'dist'), { recursive: true })
    for (let i = 0; i < 100; i++) {
      writeFileSync(join(repoDir, 'dist', `chunk-${i}.js`), `// MVP0_ACCEPTANCE_NEEDLE dist ${i}\n`, 'utf8')
    }
    writeFileSync(join(repoDir, 'debug.log'), 'MVP0_ACCEPTANCE_NEEDLE ignored log\n', 'utf8')
    writeFileSync(join(repoDir, 'keep.log'), 'MVP0_ACCEPTANCE_NEEDLE kept log\n', 'utf8')

    // Populate 200 tracked source files (4 matching MVP0_ACCEPTANCE_NEEDLE)
    const needleSources = new Set([5, 42, 111, 199])
    for (let i = 0; i < 200; i++) {
      const name = `mod-${String(i).padStart(3, '0')}.ts`
      const body = needleSources.has(i)
        ? `// module ${i}\nexport function resolveNeedle${i}() {\n  return "MVP0_ACCEPTANCE_NEEDLE"\n}\n`
        : `export const mod${i} = ${i}\n`
      writeFileSync(join(repoDir, 'src', name), body, 'utf8')
    }

    // 3,109-line (>100 KiB) fixture mirroring src/host/runtime.ts scale + 10,000-line (>400 KiB) tail-paging fixture
    const runtimeLines = Array.from(
      { length: 3109 },
      (_, i) => `// runtime line ${String(i + 1).padStart(4, '0')} ${'x'.repeat(28)}`,
    )
    const runtimeContent = runtimeLines.join('\n') + '\n'
    assert.ok(Buffer.byteLength(runtimeContent, 'utf8') > 100 * 1024)
    writeFileSync(join(repoDir, 'src', 'host', 'runtime-fixture.ts'), runtimeContent, 'utf8')

    const tenKLines = Array.from({ length: 10_000 }, (_, i) =>
      i === 9998
        ? `line ${String(i + 1).padStart(5, '0')} secret=${secret} ${'y'.repeat(24)}`
        : `line ${String(i + 1).padStart(5, '0')} payload ${'y'.repeat(30)}`,
    )
    const tenKContent = tenKLines.join('\n') + '\n'
    assert.ok(Buffer.byteLength(tenKContent, 'utf8') > 400 * 1024)
    writeFileSync(join(repoDir, 'src', 'big-10k.ts'), tenKContent, 'utf8')

    // Binary file for binary-rejection coverage
    writeFileSync(join(repoDir, 'src', 'blob.bin'), Buffer.from([0x4d, 0x56, 0x50, 0x00, 0x01, 0x02]))

    // Commit baseline (only non-ignored tracked files enter commit; node_modules is still excluded by default)
    runGit(repoDir, 'add', '.gitignore', 'keep.log', 'src')
    runGit(repoDir, 'commit', '-q', '-m', 'mvp0 baseline commit')
    const baseHead = runGit(repoDir, 'rev-parse', 'HEAD')

    // Add second commit with a secret in diff to verify show redaction & log ordering
    writeFileSync(join(repoDir, 'src', 'mod-000.ts'), `export const mod0 = 0\n// token=${secret}\n`, 'utf8')
    runGit(repoDir, 'add', 'src/mod-000.ts')
    runGit(repoDir, 'commit', '-q', '-m', 'second baseline commit')
    const latestHead = runGit(repoDir, 'rev-parse', 'HEAD')
    assert.notEqual(latestHead, baseHead)

    // Unignored sensitive files (intentionally NOT in .gitignore) containing needle + secret
    const sensitiveFiles = [
      '.env',
      '.env.local',
      'server.key',
      'cert.pem',
      'id_rsa',
      'service-credentials.json',
    ]
    for (const sf of sensitiveFiles) {
      writeFileSync(join(repoDir, sf), `MVP0_ACCEPTANCE_NEEDLE=${secret}\n`, 'utf8')
    }

    // Untracked non-ignored source file to verify status dirty detection & search inclusion
    writeFileSync(join(repoDir, 'src', 'untracked-feature.ts'), 'export const tag = "MVP0_ACCEPTANCE_NEEDLE"\n', 'utf8')

    // Wire real Host + RoleHandlers for Design tool invocation
    const host = new Host(
      {
        actor: 'me',
        repository: 'org/mvp0-ac001',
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
    const init = store.create({ title: 'MVP-0 AC-001', slug: 'mvp0-ac001', stage: 'discovery' })
    const handlers = new RoleHandlers(host.domain, {
      valid: () => true,
      runTest: async () => {
        throw new Error('unexpected runTest')
      },
      deliver: async () => {
        throw new Error('unexpected deliver')
      },
      mayReportReady: async () => false,
      pause: () => {},
      designContext: (id) =>
        id === init.id
          ? { initiativeId: init.id, slug: init.slug, stage: 'discovery', repoDir, secrets: [secret] }
          : undefined,
    })

    let seq = 0
    const callDesign = (tool: string, args: Record<string, unknown>) =>
      handlers.call(designToolCtx(init.id, tool, `ac001-${++seq}`), args) as Promise<Record<string, any>>

    // 1. initiative_list_files skips node_modules/, dist/, debug.log & unignored sensitive files in <1s
    const tList0 = performance.now()
    const listed = await callDesign('initiative_list_files', { limit: 500 })
    const listMs = performance.now() - tList0
    assert.equal(listed.ok, true)
    assert.equal(listed.source, 'git')
    assert.equal(listed.truncated, false)
    assert.ok(listMs < 1000, `initiative_list_files took ${listMs.toFixed(1)} ms (limit 1000 ms)`)
    assert.ok(listed.files.includes('keep.log'))
    assert.ok(listed.files.includes('src/untracked-feature.ts'))
    assert.ok(!listed.files.includes('debug.log'))
    assert.ok(listed.files.every((f: string) => !f.startsWith('node_modules/') && !f.startsWith('dist/')))
    for (const sf of sensitiveFiles) {
      assert.ok(!listed.files.includes(sf), `sensitive file ${sf} must never appear in listFiles`)
    }
    const listedTrunc = await callDesign('initiative_list_files', { limit: 25 })
    assert.equal(listedTrunc.files.length, 25)
    assert.equal(listedTrunc.truncated, true)

    // Walker parity check
    const walkList = listFiles(repoDir, { engine: 'walk', limit: 500 })
    assert.equal(walkList.source, 'walk')
    assert.deepEqual(walkList.files, listed.files)

    // 2. initiative_search (rg) hits ONLY source/kept files in <1s, zero sensitive/ignored leaks
    const tSearch0 = performance.now()
    const foundRg = await callDesign('initiative_search', { query: 'MVP0_ACCEPTANCE_NEEDLE' })
    const searchRgMs = performance.now() - tSearch0
    assert.equal(foundRg.ok, true)
    assert.equal(foundRg.engine, 'rg')
    assert.equal(foundRg.truncated, false)
    assert.ok(searchRgMs < 1000, `initiative_search (rg) over 20k+ files took ${searchRgMs.toFixed(1)} ms`)
    assert.deepEqual(
      foundRg.matches.map((m: { path: string }) => m.path),
      [
        'keep.log',
        'src/mod-005.ts',
        'src/mod-042.ts',
        'src/mod-111.ts',
        'src/mod-199.ts',
        'src/untracked-feature.ts',
      ],
    )
    assert.equal(JSON.stringify(foundRg).includes(secret), false)

    // JS fallback (missing rg) parity: exact matches, regex+glob+contextLines, and truncation semantics
    const tJs0 = performance.now()
    const foundJs = search(repoDir, 'MVP0_ACCEPTANCE_NEEDLE', { rgPath: MISSING_RG, secrets: [secret] })
    const searchJsMs = performance.now() - tJs0
    assert.equal(foundJs.engine, 'js')
    assert.deepEqual(foundJs.matches, foundRg.matches)
    assert.equal(foundJs.truncated, foundRg.truncated)

    const regexRg = search(repoDir, 'resolveNeedle(5|199)', {
      regex: true,
      glob: 'src/*.ts',
      contextLines: 1,
      secrets: [secret],
    })
    const regexJs = search(repoDir, 'resolveNeedle(5|199)', {
      regex: true,
      glob: 'src/*.ts',
      contextLines: 1,
      rgPath: MISSING_RG,
      secrets: [secret],
    })
    assert.equal(regexRg.engine, 'rg')
    assert.equal(regexJs.engine, 'js')
    assert.deepEqual(regexJs.matches, regexRg.matches)
    assert.deepEqual(
      regexRg.matches.map((m) => m.path),
      ['src/mod-005.ts', 'src/mod-199.ts'],
    )
    assert.equal(regexRg.matches[0].before?.length, 1)
    assert.equal(regexRg.matches[0].after?.length, 1)

    for (const opts of [{}, { rgPath: MISSING_RG }]) {
      const capped = search(repoDir, 'MVP0_ACCEPTANCE_NEEDLE', { ...opts, maxResults: 3 })
      assert.equal(capped.matches.length, 3)
      assert.equal(capped.truncated, true)
      const exact = search(repoDir, 'MVP0_ACCEPTANCE_NEEDLE', { ...opts, maxResults: 6 })
      assert.equal(exact.matches.length, 6)
      assert.equal(exact.truncated, false)
      const byteCapped = search(repoDir, 'MVP0_ACCEPTANCE_NEEDLE', { ...opts, maxTotalBytes: 60 })
      assert.equal(byteCapped.truncated, true)
    }

    // 3. initiative_read_file true line pagination: 3,109-line file offset 2600 + 10,000-line tail (<200ms)
    const runtimePage = await callDesign('initiative_read_file', {
      path: 'src/host/runtime-fixture.ts',
      offset: 2600,
      limit: 25,
    })
    assert.equal(runtimePage.ok, true)
    assert.deepEqual(
      [runtimePage.startLine, runtimePage.endLine, runtimePage.totalLines, runtimePage.truncated, runtimePage.eof],
      [2600, 2624, 3109, false, false],
    )
    assert.equal(runtimePage.content, runtimeLines.slice(2599, 2624).join('\n'))

    const tRead0 = performance.now()
    const tenKTail = await callDesign('initiative_read_file', {
      path: 'src/big-10k.ts',
      offset: 9991,
      limit: 20,
    })
    const readTailMs = performance.now() - tRead0
    assert.equal(tenKTail.ok, true)
    assert.deepEqual(
      [tenKTail.startLine, tenKTail.endLine, tenKTail.totalLines, tenKTail.truncated, tenKTail.eof],
      [9991, 10_000, 10_000, false, true],
    )
    assert.ok(readTailMs < 200, `10,000-line tail read took ${readTailMs.toFixed(1)} ms (limit 200 ms)`)
    assert.equal(tenKTail.content.includes(secret), false)
    assert.ok(tenKTail.content.includes('[REDACTED]'))
    assert.ok(tenKTail.content.includes('line 10000 payload'))

    // Binary & sensitive reads blocked cleanly
    const binBlocked = await callDesign('initiative_read_file', { path: 'src/blob.bin' })
    assert.deepEqual([binBlocked.ok, binBlocked.code], [false, 'INVALID_PATH'])
    const envBlocked = await callDesign('initiative_read_file', { path: '.env' })
    assert.deepEqual([envBlocked.ok, envBlocked.code], [false, 'SENSITIVE_PATH'])

    // Direct readFileLines benchmark sanity check
    const tDirect0 = performance.now()
    const directTail = readFileLines(repoDir, 'src/big-10k.ts', { offset: 9995, limit: 10, secrets: [secret] })
    const directTailMs = performance.now() - tDirect0
    assert.equal(directTail.eof, true)
    assert.ok(directTailMs < 200, `direct readFileLines tail took ${directTailMs.toFixed(1)} ms`)

    // 4. initiative_git_info: head, status (hiding sensitive files), log, show (redacted), and injection/write rejection
    const headInfo = await callDesign('initiative_git_info', { op: 'head' })
    assert.equal(headInfo.ok, true)
    assert.equal(headInfo.head, latestHead)
    assert.equal(headInfo.branch, 'main')
    assert.equal(headInfo.detached, false)
    assert.equal(headInfo.subject, 'second baseline commit')

    const statusInfo = await callDesign('initiative_git_info', { op: 'status' })
    assert.equal(statusInfo.ok, true)
    assert.equal(statusInfo.dirty, true)
    assert.ok(statusInfo.entries.some((e: { path: string }) => e.path === 'src/untracked-feature.ts'))
    assert.ok(statusInfo.hiddenSensitive >= sensitiveFiles.length)
    for (const sf of sensitiveFiles) {
      assert.ok(
        statusInfo.entries.every((e: { path: string }) => e.path !== sf),
        `sensitive path ${sf} leaked in git status`,
      )
    }

    const logInfo = await callDesign('initiative_git_info', { op: 'log', maxCount: 10 })
    assert.equal(logInfo.ok, true)
    assert.equal(logInfo.commits.length, 2)
    assert.equal(logInfo.commits[0].sha, latestHead)
    assert.equal(logInfo.commits[1].sha, baseHead)

    const showInfo = await callDesign('initiative_git_info', { op: 'show', ref: 'HEAD', path: 'src/mod-000.ts' })
    assert.equal(showInfo.ok, true)
    assert.equal(showInfo.sha, latestHead)
    assert.equal(showInfo.patch.includes(secret), false)
    assert.ok(showInfo.patch.includes('[REDACTED]'))

    for (const badRef of ['--output=/tmp/evil', '-n', '--exec=touch /tmp/pwn']) {
      const rejectedRef = await callDesign('initiative_git_info', { op: 'show', ref: badRef })
      assert.deepEqual([rejectedRef.ok, rejectedRef.code], [false, 'INVALID_ARGUMENT'])
    }
    const overMax = await callDesign('initiative_git_info', { op: 'log', maxCount: 51 })
    assert.deepEqual([overMax.ok, overMax.code], [false, 'INVALID_ARGUMENT'])
    const sensShow = await callDesign('initiative_git_info', { op: 'show', path: '.env' })
    assert.deepEqual([sensShow.ok, sensShow.code], [false, 'SENSITIVE_PATH'])
    for (const writeOp of ['commit', 'push', 'checkout', 'reset', 'clean', 'add']) {
      await assert.rejects(callDesign('initiative_git_info', { op: writeOp }), /Invalid git op/)
    }

    console.log(
      `[MVP-0 BENCHMARK AC-001A] 20,300+ files (20k node_modules + 200+ src): listFiles=${listMs.toFixed(1)}ms, rg_search=${searchRgMs.toFixed(1)}ms, js_fallback=${searchJsMs.toFixed(1)}ms, 10k_tail_read=${readTailMs.toFixed(1)}ms (direct=${directTailMs.toFixed(1)}ms)`,
    )
  },
)

// ---------------------------------------------------------------------------
// AC-001 (Part B): Candidate-enumeration truncation (>20,000 non-ignored files)
// returns accurate truncated: true on both rg (<1s) and JS fallback.
// ---------------------------------------------------------------------------

test(
  'AC-001 (Part B): candidate enumeration >20,000 non-ignored files reports truncated=true in <1s with rg and matches JS fallback',
  { timeout: 60_000 },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'orch-mvp0-ac001-enum-'))
    const repoDir = join(root, 'repo')
    mkdirSync(join(repoDir, 'bulk'), { recursive: true })
    mkdirSync(join(repoDir, 'node_modules', 'dep'), { recursive: true })
    try {
      runGit(repoDir, 'init', '-q', '-b', 'main')
      for (let i = 0; i <= MAX_SEARCH_CANDIDATE_FILES; i++) {
        writeFileSync(
          join(repoDir, 'bulk', `f${String(i).padStart(5, '0')}.txt`),
          i === 42 ? 'ENUM_TRUNC_NEEDLE\n' : 'filler\n',
        )
      }
      for (let i = 0; i < 300; i++) {
        writeFileSync(join(repoDir, 'node_modules', 'dep', `n${i}.js`), 'ENUM_TRUNC_NEEDLE\n')
      }

      const tRg0 = performance.now()
      const rgRes = search(repoDir, 'ENUM_TRUNC_NEEDLE')
      const rgMs = performance.now() - tRg0
      assert.equal(rgRes.engine, 'rg')
      assert.equal(rgRes.truncated, true)
      assert.deepEqual(
        rgRes.matches.map((m) => m.path),
        ['bulk/f00042.txt'],
      )
      assert.ok(rgMs < 1000, `20,001-candidate rg search took ${rgMs.toFixed(1)} ms (limit 1000 ms)`)

      const tJs0 = performance.now()
      const jsRes = search(repoDir, 'ENUM_TRUNC_NEEDLE', { rgPath: MISSING_RG })
      const jsMs = performance.now() - tJs0
      assert.equal(jsRes.engine, 'js')
      assert.equal(jsRes.truncated, true)
      assert.deepEqual(jsRes.matches, rgRes.matches)

      console.log(
        `[MVP-0 BENCHMARK AC-001B] 20,001 non-ignored files + 300 node_modules: rg_search=${rgMs.toFixed(1)}ms, js_fallback=${jsMs.toFixed(1)}ms, truncated=true`,
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

// ---------------------------------------------------------------------------
// AC-002: Pre-write stage guard (executing -> spec zero disk change & zero
// orphan receipt), nested plans/tasks/TASK-001.md in initiative-show, 5 path
// attack classes 100% blocked, and computePlanBundleSha256 byte-identical to
// real evaluate_plan.py . --type feature.
// ---------------------------------------------------------------------------

test('AC-002: pre-write stage guard, nested plans/tasks/*.md, 5 path attacks blocked, and evaluate_plan.py bundle_sha256 parity', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-mvp0-ac002-'))
  const repoDir = join(root, 'repo')
  const outsideDir = join(root, 'outside')
  const stateDir = join(root, 'state')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  runGit(repoDir, 'init', '-q', '-b', 'main')
  writeFileSync(join(repoDir, 'README.md'), '# AC-002 Repo\n')
  runGit(repoDir, 'add', 'README.md')
  runGit(repoDir, 'commit', '-q', '-m', 'init')

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/mvp0-ac002',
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
  const init = store.create({ title: 'AC-002 Pipeline', slug: 'ac002-pipe', stage: 'discovery' })
  const sibling = store.create({ title: 'Sibling Init', slug: 'sibling-pipe', stage: 'plan' })

  const handlers = new RoleHandlers(host.domain, {
    valid: () => true,
    runTest: async () => {
      throw new Error('unexpected runTest')
    },
    deliver: async () => {
      throw new Error('unexpected deliver')
    },
    mayReportReady: async () => false,
    pause: () => {},
    designContext: (id) => {
      const cur = store.get(id)
      if (!cur) return undefined
      return { initiativeId: cur.id, slug: cur.slug, stage: cur.stage, repoDir, secrets: [] }
    },
    updateDesignStage: (id, next: InitiativeStage) => {
      const cur = store.get(id)!
      assertInitiativeStageTransition(cur.stage, next)
      return store.updateStage(id, next).stage
    },
  })

  let seq = 0
  const callWrite = (initiativeId: string, args: Record<string, unknown>) =>
    handlers.call(designToolCtx(initiativeId, 'initiative_write_doc', `ac002-${++seq}`), args) as Promise<
      Record<string, any>
    >

  // 1. Write intent.md -> spec.md -> plan.md + nested plans/tasks/TASK-001.md legally
  const intentRes = await callWrite(init.id, { filename: 'intent.md', content: '# Intent\nAC-002\n', stage: 'intent' })
  assert.equal(intentRes.ok, true)
  const specRes = await callWrite(init.id, { filename: 'spec.md', content: '# Spec\nFrozen v1\n', stage: 'spec' })
  assert.equal(specRes.ok, true)
  const ac002HeadSha = runGit(repoDir, 'rev-parse', 'HEAD')
  const planRes = await callWrite(init.id, {
    filename: 'plan.md',
    content: makeMvp0PlanMd(
      ['| `D-001` | `TASK-001` | None | None | Implement TASK-001 |'],
      'Specification: [Spec](spec.md)\nSpecification version: 0.1',
      ac002HeadSha,
    ),
    stage: 'plan',
  })
  assert.equal(planRes.ok, true)

  // Verify plan-only bundle_sha256 matches real evaluate_plan.py BEFORE plans/ exists
  const slugDir = join(repoDir, 'docs', 'initiatives', init.slug)
  const singleBundleSha = computePlanBundleSha256(repoDir, init.slug, { expectedSlug: init.slug })
  assert.equal(
    singleBundleSha,
    createHash('sha256').update(`plan.md:${planRes.sha256}`).digest('hex'),
  )
  if (HAS_PYTHON3) {
    assert.equal(singleBundleSha, upstreamEvaluatePlanBundleSha(slugDir))
  }

  // Write nested plans/tasks/TASK-001.md and additional paths to test sorting & unicode parity
  const task1Res = await callWrite(init.id, {
    filename: 'plans/tasks/TASK-001.md',
    content: makeMvp0TaskCard('TASK-001', 'Deliver nested doc support', 'src/nested.ts', 'tests/nested.test.ts'),
    stage: 'plan',
  })
  assert.equal(task1Res.ok, true)
  assert.equal(task1Res.path, 'docs/initiatives/ac002-pipe/plans/tasks/TASK-001.md')
  await callWrite(init.id, { filename: 'plans/a-b.md', content: 'dash-entry\n', stage: 'plan' })
  await callWrite(init.id, { filename: 'plans/a/b.md', content: 'slash-entry\n', stage: 'plan' })
  await callWrite(init.id, { filename: 'plans/中文任务.md', content: 'unicode-entry\n', stage: 'plan' })
  // Non-md file in plans/ must be ignored by both computePlanBundleSha256 and evaluate_plan.py
  writeFileSync(join(slugDir, 'plans', 'ignored.txt'), 'not markdown\n', 'utf8')

  const multiBundle = computePlanBundle(repoDir, init.slug, { expectedSlug: init.slug })
  if (HAS_PYTHON3) {
    assert.equal(multiBundle.bundleSha256, upstreamEvaluatePlanBundleSha(slugDir))
    console.log(
      `[MVP-0 PYTHON AC-002] computePlanBundleSha256 byte-identical to evaluate_plan.py (single=${singleBundleSha.slice(0, 12)}, multi=${multiBundle.bundleSha256.slice(0, 12)})`,
    )
  } else {
    console.log('[MVP-0 PYTHON AC-002] evaluate_plan.py parity skipped (python3 unavailable)')
  }

  // 2. Hierarchical initiative-show exposes nested docTree and planBundleSha256
  const shown: any = await host.command('initiative-show', { initiative: init.id })
  assert.equal(shown.planBundleSha256, multiBundle.bundleSha256)
  assert.ok(shown.docs.some((d: any) => d.filename === 'plans/tasks/TASK-001.md' && d.inPlanBundle === true))
  const plansNode = shown.docTree.find((n: any) => n.kind === 'dir' && n.path === 'plans')
  assert.ok(plansNode)
  const tasksNode = plansNode.children.find((n: any) => n.kind === 'dir' && n.path === 'plans/tasks')
  assert.ok(tasksNode)
  assert.ok(tasksNode.children.some((n: any) => n.kind === 'file' && n.path === 'plans/tasks/TASK-001.md'))

  // 3. Approve full chain and spawn so initiative enters executing legitimately
  await waiveMvp0Doc(host, init.id, 'intent.md', intentRes.sha256, 'ac002-intent')
  await host.command('initiative-approve', { initiative: init.id, docPath: 'intent.md', sha256: intentRes.sha256 })
  await waiveMvp0Doc(host, init.id, 'spec.md', specRes.sha256, 'ac002-spec')
  await host.command('initiative-approve', { initiative: init.id, docPath: 'spec.md', sha256: specRes.sha256 })
  await waiveMvp0Doc(host, init.id, PLAN_BUNDLE_DOC_PATH, multiBundle.bundleSha256, 'ac002-plan')
  const appr: any = await host.command('initiative-approve', {
    initiative: init.id,
    docPath: PLAN_BUNDLE_DOC_PATH,
    sha256: multiBundle.bundleSha256,
  })
  const spawned: any = await host.command('initiative-spawn', {
    id: 'ac002-spawn-1',
    initiative: init.id,
    approvalId: appr.approval.id,
    tasks: [{ title: 'D-001: Deliver nested doc support', scope: 'Implement TASK-001', selected: true }],
  })
  assert.equal(spawned.stage, 'executing')
  assert.equal(store.get(init.id)?.stage, 'executing')

  // 4. executing -> spec MUST be rejected BEFORE any disk write with zero byte/SHA change & zero orphan receipt
  const specDiskPath = join(slugDir, 'spec.md')
  const specBytesBefore = readFileSync(specDiskPath)
  const specShaBefore = computeDocSha256(specBytesBefore)
  const slugEntriesBefore = readdirSync(slugDir).sort()
  const receiptsBefore = Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()!.n)

  await assert.rejects(
    callWrite(init.id, { filename: 'spec.md', content: '# Tampered in executing\n', stage: 'spec' }),
    /Illegal initiative stage transition: executing -> spec/,
  )
  await assert.rejects(
    callWrite(init.id, { filename: 'spec.md', content: '# Silent tamper without stage\n' }),
    /frozen while stage is executing/,
  )

  assert.deepEqual(readFileSync(specDiskPath), specBytesBefore)
  assert.equal(computeDocSha256(readFileSync(specDiskPath)), specShaBefore)
  assert.deepEqual(readdirSync(slugDir).sort(), slugEntriesBefore)
  assert.equal(Number(host.domain.db.prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()!.n), receiptsBefore)
  assert.equal(store.get(init.id)?.stage, 'executing')

  // 5. All 5 path-attack classes 100% blocked on active plan-stage sibling initiative
  const siblingDir = join(repoDir, 'docs', 'initiatives', sibling.slug)
  mkdirSync(join(siblingDir, 'plans'), { recursive: true })
  const insideOther = join(repoDir, 'other-dir')
  mkdirSync(insideOther, { recursive: true })
  writeFileSync(join(outsideDir, 'target.md'), 'ORIGINAL_OUTSIDE\n')
  symlinkSync(outsideDir, join(siblingDir, 'plans', 'extlink'))
  symlinkSync(insideOther, join(siblingDir, 'plans', 'intlink'))
  symlinkSync(join(outsideDir, 'target.md'), join(siblingDir, 'plans', 'filelink.md'))

  const attacks: Array<{ label: string; filename: string; code: string }> = [
    { label: 'dot-dot traversal (parent)', filename: '../ac002-pipe/spec.md', code: 'PATH_TRAVERSAL' },
    { label: 'dot-dot traversal (nested)', filename: 'plans/../../ac002-pipe/evil.md', code: 'PATH_TRAVERSAL' },
    { label: 'absolute path (root)', filename: '/etc/passwd.md', code: 'PATH_TRAVERSAL' },
    { label: 'absolute path (plans)', filename: '/plans/evil.md', code: 'PATH_TRAVERSAL' },
    { label: 'hidden root segment', filename: '.hidden/doc.md', code: 'INVALID_FILENAME' },
    { label: 'hidden nested dir', filename: 'plans/.secret/doc.md', code: 'INVALID_FILENAME' },
    { label: 'hidden filename', filename: 'plans/.hidden.md', code: 'INVALID_FILENAME' },
    { label: 'non-.md txt', filename: 'plans/tasks/TASK-001.txt', code: 'INVALID_FILENAME' },
    { label: 'non-.md shell script', filename: 'plans/exploit.sh', code: 'INVALID_FILENAME' },
    { label: 'intermediate symlink (outside)', filename: 'plans/extlink/pwn.md', code: 'SYMLINK_ESCAPE' },
    { label: 'intermediate symlink (in-repo)', filename: 'plans/intlink/pwn.md', code: 'SYMLINK_ESCAPE' },
    { label: 'symlink target file', filename: 'plans/filelink.md', code: 'SYMLINK_ESCAPE' },
  ]

  for (const atk of attacks) {
    const res = await callWrite(sibling.id, { filename: atk.filename, content: '# attack\n', stage: 'plan' })
    assert.equal(res.ok, false, `attack "${atk.label}" (${atk.filename}) must fail`)
    assert.equal(res.blocked, true, `attack "${atk.label}" must be marked blocked`)
    assert.equal(res.code, atk.code, `attack "${atk.label}" expected ${atk.code}, got ${res.code}`)
  }

  // Cross-initiative slug injection also blocked
  const cross = await callWrite(sibling.id, {
    slug: init.slug,
    filename: 'spec.md',
    content: '# cross\n',
    stage: 'plan',
  })
  assert.deepEqual([cross.ok, cross.blocked, cross.code], [false, true, 'CROSS_INITIATIVE_WRITE'])

  // Zero side-effects on outside dir, in-repo target dir, and sibling initiative
  assert.equal(readFileSync(join(outsideDir, 'target.md'), 'utf8'), 'ORIGINAL_OUTSIDE\n')
  assert.deepEqual(readdirSync(outsideDir), ['target.md'])
  assert.deepEqual(readdirSync(insideOther), [])
  assert.deepEqual(readFileSync(specDiskPath), specBytesBefore)
})

// ---------------------------------------------------------------------------
// AC-003: Full-chain approval freshness via Gateway + Host, legacy plan.md
// fail-closed & plan-only re-approval, immutable 0700/0600 frozen snapshot +
// DR-001 manifest (allowedTestPaths: []), offline mount-args check, and real
// Docker /handoff/:ro kernel enforcement.
// ---------------------------------------------------------------------------

const REAL_DOCKER_IMAGE = detectDockerImage()

test(
  'AC-003: full-chain freshness, legacy plan.md fail-closed + plan-only re-approval, immutable 0700/0600 rev-1 snapshot, and /handoff/:ro mount (offline + real Docker)',
  { timeout: 60_000 },
  async (t) => {
    // Use homedir() when Docker is available so Docker Desktop / OrbStack can bind-mount stateDir
    const baseTmp = REAL_DOCKER_IMAGE ? homedir() : tmpdir()
    const root = mkdtempSync(join(baseTmp, '.orch-mvp0-ac003-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const prevState = process.env.ORCH_STATE_ROOT
    const prevKey = process.env.MVP0_AC003_KEY
    const secret = 'sk-mvp0-ac003-secret-554433'
    process.env.ORCH_STATE_ROOT = join(root, 'state-root')
    process.env.MVP0_AC003_KEY = secret
    t.after(() => {
      if (prevState === undefined) delete process.env.ORCH_STATE_ROOT
      else process.env.ORCH_STATE_ROOT = prevState
      if (prevKey === undefined) delete process.env.MVP0_AC003_KEY
      else process.env.MVP0_AC003_KEY = prevKey
    })

    const cfgDir = join(root, 'cfg')
    const repoDir = join(root, 'repo')
    const distDir = join(root, 'dist')
    mkdirSync(cfgDir, { recursive: true, mode: 0o700 })
    mkdirSync(repoDir, { recursive: true })
    mkdirSync(distDir, { recursive: true })
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>mvp0-ac003</body></html>')

    runGit(repoDir, 'init', '-q', '-b', 'main')
    writeFileSync(join(repoDir, 'README.md'), '# AC-003 Fixture\n')
    runGit(repoDir, 'add', 'README.md')
    runGit(repoDir, 'commit', '-q', '-m', 'init ac003')
    const headSha = runGit(repoDir, 'rev-parse', 'HEAD')

    const cfgFile = join(cfgDir, '01-ac003.json')
    writeFileSync(
      cfgFile,
      JSON.stringify({
        repository: 'org/mvp0-ac003',
        repoDir,
        actor: 'me',
        image: REAL_DOCKER_IMAGE ?? 'unused:fixture',
        codex: '/bin/echo',
        modelKeyEnv: 'MVP0_AC003_KEY',
        provider: 'openai',
      }),
      { mode: 0o600 },
    )
    const cfg = loadConfig(cfgFile)
    const hostState = instanceDir(cfg)
    privateDir(hostState)

    const host = new Host(cfg, hostState)
    const stopHost = await serve(hostState, cfg.repository, (action, body) => host.command(action, body))
    const gw = await createWebGateway({ configPath: cfgDir, distDir, activePollMs: 100, idlePollMs: 300 })
    t.after(async () => {
      await gw.close()
      await stopHost()
      await host.close()
    })

    const { cookie, csrfToken } = await authenticateGateway(gw.url, gw.launchToken)
    const apiBase = `${gw.url}/api/v1/repos/org__mvp0-ac003`
    const postJson = (path: string, body: Record<string, unknown>) =>
      fetch(apiBase + path, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify({ repository: 'org/mvp0-ac003', ...body }),
      })

    const store = new InitiativeStore(host.domain.db)
    const init = store.create({ title: 'Full Chain Initiative', slug: 'full-chain', stage: 'plan' })

    const intentDoc = writeDoc(repoDir, init.slug, 'intent.md', '# Intent\nEnd-to-end MVP-0 handoff\n', {
      expectedSlug: init.slug,
    })
    const specV1 = writeDoc(repoDir, init.slug, 'spec.md', `# Spec v1\nContains secret ${secret}\n`, {
      expectedSlug: init.slug,
    })
    const planV1 = writeDoc(
      repoDir,
      init.slug,
      'plan.md',
      makeMvp0PlanMd(
        [
          '| `D-001` | `TASK-001` | None | None | Deliver core change |',
          '| `D-002` | `TASK-002` | None | None | Deferred optional item |',
        ],
        'Specification: [Spec](spec.md)\nSpecification version: 0.1',
        headSha,
      ),
      { expectedSlug: init.slug },
    )
    const task1V1 = writeDoc(
      repoDir,
      init.slug,
      'plans/tasks/TASK-001.md',
      makeMvp0TaskCard('TASK-001', 'Task A', 'src/task-a.ts', 'tests/task-a.test.ts', 'Nested task body v1'),
      { expectedSlug: init.slug },
    )
    writeDoc(
      repoDir,
      init.slug,
      'plans/tasks/TASK-002.md',
      makeMvp0TaskCard('TASK-002', 'Task B', 'src/task-b.ts', 'tests/task-b.test.ts'),
      { expectedSlug: init.slug },
    )
    const bundleShaV1 = computePlanBundleSha256(repoDir, init.slug, { expectedSlug: init.slug })

    // 1. Direct plan.md & plans/tasks/*.md approval MUST fail with 400 INVALID_PLAN_APPROVAL_TARGET
    for (const [docPath, sha256] of [
      ['plan.md', planV1.sha256],
      ['plans/tasks/TASK-001.md', task1V1.sha256],
    ] as const) {
      const bad = await postJson(`/initiatives/${init.id}/approve`, { docPath, sha256 })
      assert.equal(bad.status, 400)
      assert.equal((await bad.json()).code, 'INVALID_PLAN_APPROVAL_TARGET')
    }

    // 2. Approve intent.md, spec.md, and __plan_bundle__
    await waiveMvp0Doc(host, init.id, 'intent.md', intentDoc.sha256, 'ac003-intent')
    assert.equal((await postJson(`/initiatives/${init.id}/approve`, { docPath: 'intent.md', sha256: intentDoc.sha256 })).status, 200)
    await waiveMvp0Doc(host, init.id, 'spec.md', specV1.sha256, 'ac003-spec1')
    assert.equal((await postJson(`/initiatives/${init.id}/approve`, { docPath: 'spec.md', sha256: specV1.sha256 })).status, 200)
    await waiveMvp0Doc(host, init.id, PLAN_BUNDLE_DOC_PATH, bundleShaV1, 'ac003-plan1')
    const planApprRes = await postJson(`/initiatives/${init.id}/approve`, {
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: bundleShaV1,
    })
    assert.equal(planApprRes.status, 200)
    const planApprV1 = (await planApprRes.json()) as any
    assert.equal(planApprV1.approval.docPath, PLAN_BUNDLE_DOC_PATH)

    const validDetail = (await (await fetch(`${apiBase}/initiatives/${init.id}`, { headers: { cookie } })).json()) as any
    assert.equal(validDetail.chainValid, true)
    assert.deepEqual(validDetail.staleDocs, [])
    assert.deepEqual(validDetail.unapprovedDocs, [])
    const gwPlansNode = validDetail.docTree.find((n: any) => n.kind === 'dir' && n.path === 'plans')
    assert.ok(gwPlansNode?.children?.some((c: any) => c.path === 'plans/tasks'))

    // 3. Mutate spec.md while plan.md & plans/ remain untouched -> spec.md stale, spawn blocked with 409 APPROVAL_STALE
    const specV2 = writeDoc(repoDir, init.slug, 'spec.md', `# Spec v2\nUpdated contract with ${secret}\n`, {
      expectedSlug: init.slug,
    })
    assert.notEqual(specV2.sha256, specV1.sha256)

    const staleSpecDetail = (await (
      await fetch(`${apiBase}/initiatives/${init.id}`, { headers: { cookie } })
    ).json()) as any
    assert.equal(staleSpecDetail.chainValid, false)
    assert.deepEqual(staleSpecDetail.staleDocs, ['spec.md'])
    assert.equal(staleSpecDetail.approvalChain[PLAN_BUNDLE_DOC_PATH].status, 'valid')
    assert.equal(staleSpecDetail.planBundle.approvalStatus, 'valid')

    const blockedSpecSpawn = await postJson(`/initiatives/${init.id}/spawn`, {
      id: 'ac003-spawn-stale-spec',
      approvalId: planApprV1.approval.id,
      tasks: [{ title: 'D-001: Task A', scope: 'Deliver core change', selected: true }],
    })
    assert.equal(blockedSpecSpawn.status, 409)
    assert.equal((await blockedSpecSpawn.json()).code, 'APPROVAL_STALE')
    assert.equal(host.domain.store.tickets.list().length, 0)
    assert.equal(existsSync(join(hostState, 'initiatives', init.id, 'revisions', 'rev-1')), false)

    // 4. Re-approve spec.md, then mutate nested plans/tasks/TASK-001.md -> __plan_bundle__ stale, spawn blocked
    await waiveMvp0Doc(host, init.id, 'spec.md', specV2.sha256, 'ac003-spec2')
    assert.equal((await postJson(`/initiatives/${init.id}/approve`, { docPath: 'spec.md', sha256: specV2.sha256 })).status, 200)
    writeDoc(
      repoDir,
      init.slug,
      'plans/tasks/TASK-001.md',
      makeMvp0TaskCard('TASK-001', 'Task A', 'src/task-a.ts', 'tests/task-a.test.ts', 'Nested task body v2'),
      { expectedSlug: init.slug },
    )
    const bundleShaV2 = computePlanBundleSha256(repoDir, init.slug, { expectedSlug: init.slug })
    assert.notEqual(bundleShaV2, bundleShaV1)

    const blockedBundleSpawn = await postJson(`/initiatives/${init.id}/spawn`, {
      id: 'ac003-spawn-stale-bundle',
      approvalId: planApprV1.approval.id,
      tasks: [{ title: 'D-001: Task A', scope: 'Deliver core change', selected: true }],
    })
    assert.equal(blockedBundleSpawn.status, 409)
    assert.equal((await blockedBundleSpawn.json()).code, 'APPROVAL_STALE')

    // 5. Re-approve __plan_bundle__ v2 and spawn -> freezes immutable 0700/0600 rev-1 snapshot
    await waiveMvp0Doc(host, init.id, PLAN_BUNDLE_DOC_PATH, bundleShaV2, 'ac003-plan2')
    const planApprV2Res = await postJson(`/initiatives/${init.id}/approve`, {
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: bundleShaV2,
    })
    assert.equal(planApprV2Res.status, 200)
    const planApprV2 = (await planApprV2Res.json()) as any

    const spawnRes = await postJson(`/initiatives/${init.id}/spawn`, {
      id: 'ac003-spawn-ok',
      approvalId: planApprV2.approval.id,
      tasks: [
        { title: 'D-001: Task A', scope: 'Deliver core change', selected: true },
        { title: 'D-002: Task B', scope: 'Deferred optional item', selected: false },
      ],
    })
    assert.equal(spawnRes.status, 200)
    const spawned = (await spawnRes.json()) as any
    assert.equal(spawned.handoffRevision, 'rev-1')
    assert.equal(spawned.docPath, PLAN_BUNDLE_DOC_PATH)
    assert.equal(spawned.tickets.length, 1)

    const snapshotDir = join(hostState, 'initiatives', init.id, 'revisions', 'rev-1')
    assert.equal(statSync(snapshotDir).mode & 0o777, 0o700)
    assert.equal(statSync(join(snapshotDir, 'plans')).mode & 0o777, 0o700)
    assert.equal(statSync(join(snapshotDir, 'plans', 'tasks')).mode & 0o777, 0o700)
    assert.equal(statSync(join(snapshotDir, HANDOFF_UPSTREAM_REPORTS_DIR)).mode & 0o777, 0o700)
    for (const rel of [HANDOFF_MANIFEST_FILE, 'intent.md', 'spec.md', 'plan.md', 'plans/tasks/TASK-001.md']) {
      assert.equal(statSync(join(snapshotDir, rel)).mode & 0o777, 0o600, `${rel} must be 0600`)
    }

    const manifest = readHandoffManifest(snapshotDir)
    assert.equal(manifest.schema, HANDOFF_MANIFEST_SCHEMA)
    assert.equal(manifest.initiativeId, init.id)
    assert.equal(manifest.revisionId, 'rev-1')
    assert.equal(manifest.approvalId, planApprV2.approval.id)
    assert.equal(manifest.intentSha256, intentDoc.sha256)
    assert.equal(manifest.specSha256, specV2.sha256)
    assert.equal(manifest.planBundleSha256, bundleShaV2)
    assert.equal(manifest.plannedBaseCommit, headSha)
    assert.ok(manifest.allowedTestPaths.includes('tests/task-a.test.ts'))
    assert.equal(manifest.confirmedMandate.tasks[0].scope, 'Deliver core change')
    assert.deepEqual(manifest.humanNarrowing.deselectedDeliverables, ['D-002'])
    assert.equal(readFileSync(join(snapshotDir, 'spec.md'), 'utf8').includes(secret), false)
    assert.ok(readFileSync(join(snapshotDir, 'spec.md'), 'utf8').includes('[REDACTED]'))

    // Workspace doc mutation after spawn does NOT affect frozen rev-1 snapshot
    writeDoc(repoDir, init.slug, 'plan.md', '# Plan mutated post-spawn\n', { expectedSlug: init.slug })
    assert.ok(readFileSync(join(snapshotDir, 'plan.md'), 'utf8').includes('Deliver core change'))

    // 6. Offline handoffMountArgs check
    const mountArgs = await handoffMountArgs(hostState, snapshotDir)
    assert.deepEqual(mountArgs, [
      '--mount',
      `type=bind,src=${realpathSync(snapshotDir)},dst=${HANDOFF_CONTAINER_PATH},readonly`,
    ])
    await assert.rejects(() => handoffMountArgs(hostState, repoDir), /must live under/)

    // 7. Legacy plan-only initiative with docPath='plan.md' DB row fails closed, then succeeds after __plan_bundle__ re-approval
    const legacyInit = store.create({ title: 'Legacy Plan Only', slug: 'legacy-plan-only', stage: 'plan' })
    const legacySpecWaiver: any = await host.command('initiative-waive', {
      id: 'ac003-legacy-spec-stage',
      initiative: legacyInit.id,
      kind: 'stage',
      target: 'spec',
      reason: 'Legacy plan-only initiative with human stage waiver',
    })
    const legacyPlan = writeDoc(
      repoDir,
      legacyInit.slug,
      'plan.md',
      makeMvp0PlanMd(['| `D-001` | `TASK-001` | None | None | Keep compat |'], legacySpecWaiver.header.lines, headSha),
      { expectedSlug: legacyInit.slug },
    )
    writeDoc(
      repoDir,
      legacyInit.slug,
      'plans/tasks/TASK-001.md',
      makeMvp0TaskCard('TASK-001', 'Migrate safely', 'src/compat.ts', 'tests/compat.test.ts'),
      { expectedSlug: legacyInit.slug },
    )
    const legacyBundleSha = computePlanBundleSha256(repoDir, legacyInit.slug, { expectedSlug: legacyInit.slug })
    host.domain.db
      .prepare(
        'INSERT INTO host_initiative_approvals(id, initiativeId, docPath, sha256, approver, approvedAt) VALUES(?, ?, ?, ?, ?, ?)',
      )
      .run('legacy-plan-row-1', legacyInit.id, 'plan.md', legacyPlan.sha256, 'me', Date.now())

    const legacyShow = (await (
      await fetch(`${apiBase}/initiatives/${legacyInit.id}`, { headers: { cookie } })
    ).json()) as any
    assert.equal(legacyShow.chainValid, false)
    assert.equal(legacyShow.planBundle.requiresReapproval, true)

    const legacyBlockedSpawn = await postJson(`/initiatives/${legacyInit.id}/spawn`, {
      id: 'ac003-legacy-blocked',
      approvalId: 'legacy-plan-row-1',
      tasks: [{ title: 'D-001: Migrate safely', scope: 'Keep compat', selected: true }],
    })
    assert.equal(legacyBlockedSpawn.status, 409)
    assert.equal((await legacyBlockedSpawn.json()).code, 'APPROVAL_STALE')

    // Re-approve plan-only legacy initiative via __plan_bundle__ -> spawns cleanly without intent.md or spec.md
    await waiveMvp0Doc(host, legacyInit.id, PLAN_BUNDLE_DOC_PATH, legacyBundleSha, 'ac003-legacy-plan')
    const legacyReappr = (await (
      await postJson(`/initiatives/${legacyInit.id}/approve`, {
        docPath: PLAN_BUNDLE_DOC_PATH,
        sha256: legacyBundleSha,
      })
    ).json()) as any
    assert.equal(legacyReappr.ok, true)

    const legacySpawnRes = await postJson(`/initiatives/${legacyInit.id}/spawn`, {
      id: 'ac003-legacy-reapproved-ok',
      approvalId: legacyReappr.approval.id,
      tasks: [{ title: 'D-001: Migrate safely', scope: 'Keep compat', selected: true }],
    })
    assert.equal(legacySpawnRes.status, 200)
    const legacySpawned = (await legacySpawnRes.json()) as any
    assert.equal(legacySpawned.handoffRevision, 'rev-1')
    const legacyManifest = readHandoffManifest(join(hostState, 'initiatives', legacyInit.id, 'revisions', 'rev-1'))
    assert.equal(legacyManifest.intentSha256, null)
    assert.equal(legacyManifest.specSha256, null)
    assert.equal(legacyManifest.planBundleSha256, legacyBundleSha)
    assert.ok(legacyManifest.allowedTestPaths.includes('tests/compat.test.ts'))

    // 8. Real Docker /handoff/:ro kernel enforcement (executed when local Docker + Worker image are present)
    if (REAL_DOCKER_IMAGE) {
      const dockerTicketId = 'mvp0-ac003-docker-ro'
      const realState = realpathSync(hostState)
      const historyVol = 'orch-ticket-' + ticketKey(realState + '\0' + dockerTicketId).slice(0, 28) + '-history'
      t.after(async () => {
        await checked('docker', ['volume', 'rm', '-f', historyVol]).catch(() => {})
      })

      const workspace = await prepareTicket({ stateDir: hostState, repoDir, ticketId: dockerTicketId })
      const runtime = await openTicketRuntime({
        workspace,
        stateDir: hostState,
        image: REAL_DOCKER_IMAGE,
        apiKey: 'mvp0-ac003-docker-test-key',
        handoffDir: snapshotDir,
      })
      t.after(() => runtime.close())

      const readRes = await runtime.runTest(
        [
          'set -eu',
          'test -r /handoff/manifest.json',
          'test -r /handoff/intent.md',
          'test -r /handoff/spec.md',
          'test -r /handoff/plan.md',
          'test -r /handoff/plans/tasks/TASK-001.md',
          'test -d /handoff/upstream-reports',
          `node -e 'const fs=require("fs"); const m=JSON.parse(fs.readFileSync("/handoff/manifest.json","utf8")); if (m.planBundleSha256 !== ${JSON.stringify(bundleShaV2)} || m.specSha256 !== ${JSON.stringify(specV2.sha256)} || !Array.isArray(m.allowedTestPaths) || !m.allowedTestPaths.includes("tests/task-a.test.ts")) process.exit(2); const spec=fs.readFileSync("/handoff/spec.md","utf8"); if (spec.includes(${JSON.stringify(secret)}) || !spec.includes("[REDACTED]")) process.exit(3)'`,
          'grep -q "Nested task body v2" /handoff/plans/tasks/TASK-001.md',
        ].join('; '),
      )
      assert.equal(readRes.code, 0, readRes.output)

      for (const cmd of [
        'echo tampered >> /handoff/plan.md',
        'touch /handoff/injected.md',
        'rm /handoff/manifest.json',
        'mkdir /handoff/upstream-reports/evil',
      ]) {
        const writeAttempt = await runtime.runTest(cmd)
        assert.notEqual(writeAttempt.code, 0, `expected readonly failure for: ${cmd}`)
        assert.match(writeAttempt.output, /Read-only file system|Permission denied/i)
      }

      assert.equal(lstatSync(join(snapshotDir, 'plan.md')).isFile(), true)
      assert.equal(existsSync(join(snapshotDir, 'injected.md')), false)
      console.log(`[MVP-0 DOCKER AC-003] real container /handoff/:ro verified with image ${REAL_DOCKER_IMAGE}`)
    } else {
      console.log('[MVP-0 DOCKER AC-003] real container test skipped (Docker/image unavailable); offline mount args verified')
    }
  },
)

// ---------------------------------------------------------------------------
// NFR-003 / DR-002 / AC-012: SQLite formatVersion tracks MVP-1 v5 (zero v6 tables)
// and plan-wide Protected files/surfaces remain untouched.
// ---------------------------------------------------------------------------

test('NFR-003 / DR-002: SQLite formatVersion is 5 with zero v6 schema tables and Protected files/surfaces untouched', async (t) => {
  assert.equal(formatVersion, 5)

  const root = mkdtempSync(join(tmpdir(), 'orch-mvp0-sqlite-v5-'))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/mvp0-v5',
      repoDir,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'PATH',
      image: 'unused:fixture',
    },
    stateDir,
  )
  const dbPath = join(stateDir, 'state.sqlite')
  try {
    const uv = Number(host.domain.db.prepare('PRAGMA user_version').get()!.user_version)
    assert.equal(uv, 5)

    const tables = (
      host.domain.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    ).map((r) => r.name)
    for (const expectedV5Table of [
      'host_initiative_waivers',
      'host_initiative_evals',
      'host_initiative_deliverables',
      'host_initiative_gates',
      'host_initiative_reports',
    ]) {
      assert.ok(tables.includes(expectedV5Table), `MVP-1 v5 must include ${expectedV5Table}`)
    }
    for (const forbiddenFutureTable of [
      'host_initiative_revisions',
      'host_ticket_verifications',
    ]) {
      assert.ok(!tables.includes(forbiddenFutureTable), `MVP-1 must not create v6 table ${forbiddenFutureTable}`)
    }
  } finally {
    await host.close()
  }

  // Opening an existing v5 DB via prepareStore triggers zero migration/backup
  assert.equal(prepareStore(dbPath), undefined)

  // Verify plan-wide Protected files/surfaces have zero diff since approved ticket base commit (096457a)
  const baseCheck = spawnSync('git', ['cat-file', '-e', '096457a^{commit}'], { cwd: REPO_ROOT, stdio: 'ignore' })
  if (baseCheck.status === 0) {
    const changedFiles = execFileSync('git', ['diff', '--name-only', '096457a..HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)

    const protectedPrefixes = [
      'src/core/',
      'src/terminal/',
      'docs/project/',
    ]
    const protectedExact = new Set([
      'src/store.ts',
      'src/effects.ts',
      'src/host/delivery.ts',
      'docs/plans/design-to-impl-pipeline/intent.md',
      'docs/plans/design-to-impl-pipeline/spec.md',
      'docs/plans/design-to-impl-pipeline/plan.md',
    ])

    for (const f of changedFiles) {
      assert.equal(protectedExact.has(f), false, `Protected file modified on MVP-0 branch: ${f}`)
      for (const prefix of protectedPrefixes) {
        assert.equal(f.startsWith(prefix), false, `Protected surface ${prefix} modified on MVP-0 branch: ${f}`)
      }
      assert.equal(
        f.startsWith('docs/plans/design-to-impl-pipeline/plans/tasks/'),
        false,
        `Approved task card modified on MVP-0 branch: ${f}`,
      )
    }
  }
})
