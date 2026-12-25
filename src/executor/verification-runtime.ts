import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { authority } from './container/proxy.mjs'
import { checked, redact, run } from './process.ts'
import { handoffMountArgs } from './runtime.ts'
import { ticketKey } from './workspace.ts'

export const DEFAULT_VERIFICATION_ROUND_TIMEOUT_MS = 20 * 60 * 1000 // 20 minutes
export const MAX_VERIFICATION_ROUND_TIMEOUT_MS = 20 * 60 * 1000
export const VERIFICATION_LABEL_KIND = 'local.codex-orchestration.kind=verification'
export const VERIFICATION_STATE_LABEL_KEY = 'local.codex-orchestration.state'
export const VERIFIER_STAGE1_PATCH_FILE = 'verifier-stage1.patch'
export const VERIFIER_STAGE1_LOG_FILE = 'verifier-stage1.log'
export const VERIFIER_STAGE1_AUDIT_FILE = 'verifier-stage1-audit.json'

function canonicalStateDir(stateDir: string): string {
  const resolved = resolve(stateDir)
  try {
    return realpathSync(resolved)
  } catch {
    const tail: string[] = []
    let cur = resolved
    while (true) {
      const parent = dirname(cur)
      if (parent === cur) return resolved
      tail.unshift(basename(cur))
      cur = parent
      try {
        return join(realpathSync(cur), ...tail)
      } catch {
        continue
      }
    }
  }
}

export function verificationStateLabel(stateDir: string): string {
  const hash = createHash('sha256').update(canonicalStateDir(stateDir)).digest('hex').slice(0, 24)
  return `${VERIFICATION_STATE_LABEL_KEY}=${hash}`
}

const serviceUid = '61000'
const gatewayUid = '61001'
const helperDir = fileURLToPath(new URL('./container/', import.meta.url))
const localProxy = 'http://127.0.0.1:4020'
const MAX_BRACE_EXPANSIONS = 64

const repoEnv = [
  '-e',
  'HOME=/tmp/project',
  '-e',
  'CODEX_HOME=/tmp/project/codex',
  ...['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'].flatMap((key) => [
    '-e',
    key + '=' + localProxy,
  ]),
  '-e',
  'NO_PROXY=',
  '-e',
  'no_proxy=',
  ...[
    'CURL_CA_BUNDLE',
    'REQUESTS_CA_BUNDLE',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'GIT_SSL_CAINFO',
  ].flatMap((k) => ['-e', k + '=/relay/ca.pem']),
]

const ISOLATED_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.excludesFile=/dev/null',
  '-c', 'core.attributesFile=/dev/null',
  '-c', 'core.quotePath=false',
  '-c', 'color.ui=false',
]

export type VerificationRuntimeErrorCode =
  | 'DOCKER_UNAVAILABLE'
  | 'DOCKER_IMAGE_UNAVAILABLE'
  | 'INVALID_IMAGE'
  | 'INVALID_UID'
  | 'INVALID_COMMIT'
  | 'INVALID_SOURCE_GIT_DIR'
  | 'COMMIT_NOT_FOUND'
  | 'VERIFICATION_RUNTIME_CLOSED'
  | 'ROUND_TIMEOUT'
  | 'CONTAINER_START_FAILED'

export class VerificationRuntimeError extends Error {
  readonly code: VerificationRuntimeErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: VerificationRuntimeErrorCode, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`)
    this.name = 'VerificationRuntimeError'
    this.code = code
    this.details = details
  }
}

export type VerificationAnomalyCode =
  | 'HEAD_MISMATCH'
  | 'GIT_METADATA_TAMPERED'
  | 'READONLY_WORKSPACE_VIOLATION'
  | 'OUT_OF_SCOPE_PATH_VIOLATION'
  | 'PROTECTED_PATH_VIOLATION'
  | 'SYMLINK_ESCAPE_VIOLATION'

export interface VerificationSecurityAnomaly {
  code: VerificationAnomalyCode
  message: string
  path?: string
  expectedCommit?: string
  actualCommit?: string
}

export interface VerificationWorkspaceAudit {
  valid: boolean
  verifiedCommit: string
  actualHead: string | null
  changedPaths: string[]
  allowedPaths: string[]
  violatingPaths: string[]
  anomalies: VerificationSecurityAnomaly[]
  /** Clean unified diff of allowed test changes against verifiedCommit (empty when invalid or unchanged). */
  patch: string
}

export interface VerificationAuditResult extends VerificationWorkspaceAudit {
  artifacts: {
    patchPath: string | null
    logPath: string | null
    reportPath: string | null
  }
  /** Always true once finalize() completes (verifying immediate clone worktree deletion). */
  workspaceCleaned: boolean
  timedOut: boolean
}

export interface VerificationFinalizeOptions {
  /** Override artifact output directory (defaults to `options.artifactDir`). */
  artifactDir?: string
  /** Optional extra redacted logs to append to `verifier-stage1.log`. */
  extraLogs?: string
  /** Optional structured stage-1 report payload embedded in `verifier-stage1-audit.json`. */
  reportJson?: unknown
}

export interface VerificationRuntimeOptions {
  ticketId: string
  runId?: string
  stateDir: string
  /**
   * Read-only source Git store to clone from (e.g. Builder's `workspace.gitDir` or a git repository dir).
   * NEVER modified by verification.
   */
  sourceGitDir: string
  /** Exact 40-char hexadecimal commit SHA to verify. */
  verifiedCommit: string
  /** Fixed immutable container image tag or digest. */
  image: string
  /** Model provider API key injected into gatewayUid `/private/provider-key`. */
  apiKey: string
  /** Allowed outbound host:port entries for repository egress whitelist proxy. */
  allow?: string[]
  /** Model provider HTTPS base URL (default https://api.openai.com/v1). */
  providerBaseUrl?: string
  /** Optional frozen handoff snapshot directory under stateDir, mounted read-only at `/handoff`. */
  handoffDir?: string
  /** Allowed writable test path globs from manifest.json; empty array = strict read-only test run. */
  allowedTestPaths: readonly string[]
  /** Defense-in-depth protected path globs (never writable even if overlapping allowedTestPaths). */
  protectedFiles?: readonly string[]
  /** Optional directory where `verifier-stage1.patch`, logs, and audit JSON are exported before cleanup. */
  artifactDir?: string
  /** Override base directory for temporary verification clones (default `<stateDir>/verification-tmp`). */
  tempBaseDir?: string
  /** Round timeout in ms (default & max 20 minutes = 1_200_000 ms). */
  roundTimeoutMs?: number
  /** Docker binary override (for offline tests). */
  docker?: string
  /** Git binary override (for tests). */
  gitPath?: string
  /** Extra secret literals to redact from logs and outputs. */
  secrets?: readonly string[]
}

export interface VerificationRuntime {
  readonly runId: string
  readonly ticketId: string
  readonly verifiedCommit: string
  readonly containerName: string
  readonly sidecarName: string
  readonly imageId: string
  readonly codexVersion: string
  /** Host path of the cloned verification workspace (deleted immediately on `finalize()`/`close()`). */
  readonly workspaceDir: string
  /** Host path of the verification temporary root containing workspace & reference.git. */
  readonly tempRootDir: string
  readonly roundTimeoutMs: number
  readonly deadlineAt: number
  readonly roundSignal: AbortSignal
  readonly timedOut: boolean
  readonly closed: boolean
  appServer(): {
    externallySandboxed: true
    command: string
    args: string[]
    env: NodeJS.ProcessEnv
  }
  runTest(
    command: string,
    signal?: AbortSignal,
  ): Promise<{ code: number | null; output: string; truncated: boolean }>
  deniedTargets(): Promise<string[]>
  /**
   * Stops containers, audits BOTH `HEAD === verifiedCommit` and `git status --porcelain` against
   * `allowedTestPaths`, exports `verifier-stage1.patch`/logs/report, and IMMEDIATELY removes the
   * cloned verification worktree in `finally`.
   */
  finalize(options?: VerificationFinalizeOptions): Promise<VerificationAuditResult>
  /** Destroys containers and immediately removes the cloned verification worktree. */
  close(): Promise<void>
}

// ---------------------------------------------------------------------------
// Path & glob matching (aligned 1:1 with src/host/plan-graph.ts)
// ---------------------------------------------------------------------------

function normalizePathPattern(raw: string): string | null {
  if (typeof raw !== 'string' || raw.includes('\0')) return null
  let cleaned = raw.trim()
  if (cleaned.startsWith('`') && cleaned.endsWith('`') && cleaned.length >= 2) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  if (!cleaned) return null
  cleaned = cleaned.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/')
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return null
  if (cleaned.endsWith('/')) cleaned = cleaned + '**'
  const segs = cleaned.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) return null
  return cleaned
}

function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{')
  if (open === -1) return [pattern]
  let depth = 0
  let close = -1
  const alts: string[] = []
  let start = open + 1
  for (let i = open; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        alts.push(pattern.slice(start, i))
        close = i
        break
      }
    } else if (ch === ',' && depth === 1) {
      alts.push(pattern.slice(start, i))
      start = i + 1
    }
  }
  if (close === -1 || alts.length <= 1) return [pattern]
  const prefix = pattern.slice(0, open)
  const suffix = pattern.slice(close + 1)
  const out: string[] = []
  for (const alt of alts) {
    for (const expanded of expandBraces(prefix + alt + suffix)) {
      out.push(expanded)
      if (out.length >= MAX_BRACE_EXPANSIONS) return out
    }
  }
  return out
}

interface CharToken {
  kind: 'star' | 'qmark' | 'lit' | 'class'
  char?: string
  negate?: boolean
  chars?: Set<string>
  ranges?: Array<[number, number]>
}

function tokenizeSegment(seg: string): CharToken[] {
  const tokens: CharToken[] = []
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i]
    if (ch === '*') {
      if (tokens[tokens.length - 1]?.kind !== 'star') tokens.push({ kind: 'star' })
      continue
    }
    if (ch === '?') {
      tokens.push({ kind: 'qmark' })
      continue
    }
    if (ch === '[') {
      const close = seg.indexOf(']', i + 2)
      if (close !== -1) {
        let body = seg.slice(i + 1, close)
        let negate = false
        if (body.startsWith('!') || body.startsWith('^')) {
          negate = true
          body = body.slice(1)
        }
        const chars = new Set<string>()
        const ranges: Array<[number, number]> = []
        for (let k = 0; k < body.length; k++) {
          if (k + 2 < body.length && body[k + 1] === '-') {
            const lo = body.charCodeAt(k)
            const hi = body.charCodeAt(k + 2)
            ranges.push(lo <= hi ? [lo, hi] : [hi, lo])
            k += 2
          } else {
            chars.add(body[k])
          }
        }
        tokens.push({ kind: 'class', negate, chars, ranges })
        i = close
        continue
      }
    }
    tokens.push({ kind: 'lit', char: ch })
  }
  return tokens
}

function charTokenMatchesChar(tok: CharToken, ch: string): boolean {
  if (ch === '/') return false
  if (tok.kind === 'qmark' || tok.kind === 'star') return true
  if (tok.kind === 'lit') return tok.char === ch
  const code = ch.charCodeAt(0)
  const hit =
    Boolean(tok.chars?.has(ch)) ||
    Boolean(tok.ranges?.some(([lo, hi]) => code >= lo && code <= hi))
  return tok.negate ? !hit : hit
}

function segmentMatchesLiteral(literal: string, segPattern: string): boolean {
  if (!literal) return false
  const pat = tokenizeSegment(segPattern)
  const memo = new Map<number, boolean>()
  const strideP = pat.length + 1
  const dp = (i: number, j: number): boolean => {
    if (i === literal.length && j === pat.length) return true
    if (j === pat.length) return false
    const key = i * strideP + j
    const cached = memo.get(key)
    if (cached !== undefined) return cached
    const tok = pat[j]
    let res = false
    if (tok.kind === 'star') {
      res = dp(i, j + 1) || (i < literal.length && dp(i + 1, j))
    } else if (i < literal.length && charTokenMatchesChar(tok, literal[i])) {
      res = dp(i + 1, j + 1)
    }
    memo.set(key, res)
    return res
  }
  return dp(0, 0)
}

function hasGlobChars(seg: string): boolean {
  return /[*?[\]{}]/.test(seg)
}

function isLiteralPrefix(prefixSegs: readonly string[], fullSegs: readonly string[]): boolean {
  if (prefixSegs.length === 0 || prefixSegs.length >= fullSegs.length) return false
  if (prefixSegs.some(hasGlobChars)) return false
  for (let i = 0; i < prefixSegs.length; i++) {
    const other = fullSegs[i]
    if (other === '**') return true
    if (!segmentMatchesLiteral(prefixSegs[i], other)) return false
  }
  return true
}

function matchPathPattern(relPath: string, rawPattern: string): boolean {
  const normPath = normalizePathPattern(relPath)
  const normPat = normalizePathPattern(rawPattern)
  if (!normPath || !normPat) return false
  const pathSegs = normPath.split('/')
  for (const pat of expandBraces(normPat)) {
    const patSegs = pat.split('/')
    if (isLiteralPrefix(patSegs, pathSegs)) return true
    const memo = new Map<number, boolean>()
    const strideP = patSegs.length + 1
    const dp = (i: number, j: number): boolean => {
      if (i === pathSegs.length && j === patSegs.length) return true
      if (j === patSegs.length) return false
      const key = i * strideP + j
      const cached = memo.get(key)
      if (cached !== undefined) return cached
      let res = false
      if (patSegs[j] === '**') {
        res = dp(i, j + 1) || (i < pathSegs.length && dp(i + 1, j))
      } else if (i < pathSegs.length && segmentMatchesLiteral(pathSegs[i], patSegs[j])) {
        res = dp(i + 1, j + 1)
      }
      memo.set(key, res)
      return res
    }
    if (dp(0, 0)) return true
  }
  return false
}

/**
 * Checks whether a concrete repository-relative path is writable by stage-1 `verifier-test`.
 * Empty `allowedTestPaths` rejects every path (strict read-only test execution).
 */
export function isVerificationPathAllowed(
  relPath: string,
  allowedTestPaths: readonly string[],
  protectedFiles: readonly string[] = [],
): boolean {
  if (allowedTestPaths.length === 0) return false
  if (protectedFiles.some((prot) => matchPathPattern(relPath, prot))) return false
  return allowedTestPaths.some((allowed) => matchPathPattern(relPath, allowed))
}

// ---------------------------------------------------------------------------
// Git helpers & porcelain parser
// ---------------------------------------------------------------------------

function isolatedGitEnv(extra?: Record<string, string>): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin',
    HOME: '/dev/null',
    LC_ALL: 'C',
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    ...extra,
  }
}

function runGitSync(
  args: readonly string[],
  options: { cwd?: string; extraEnv?: Record<string, string>; gitPath?: string; timeoutMs?: number } = {},
): { ok: boolean; status: number | null; stdout: string; stdoutBuf: Buffer; stderr: string } {
  const res = spawnSync(options.gitPath ?? 'git', [...ISOLATED_GIT_CONFIG, ...args], {
    cwd: options.cwd,
    env: isolatedGitEnv(options.extraEnv),
    timeout: options.timeoutMs ?? 60_000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const stdoutBuf = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.alloc(0)
  const stderr = Buffer.isBuffer(res.stderr) ? res.stderr.toString('utf8') : ''
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: stdoutBuf.toString('utf8'),
    stdoutBuf,
    stderr,
  }
}

/**
 * Parses `git status --porcelain=v1 -z -uall` output into sorted deduplicated repository-relative paths.
 * For rename/copy entries (`R`/`C`), BOTH the destination and original source paths are included.
 */
export function parsePorcelainZ(raw: Buffer | string): string[] {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw
  if (!text) return []
  const tokens = text.split('\0')
  const paths = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token || token.length < 4) continue
    const x = token[0]
    const y = token[1]
    const path = token.slice(3)
    if (path) paths.add(path.replace(/\/+$/, ''))
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const orig = tokens[i + 1]
      if (orig) paths.add(orig.replace(/\/+$/, ''))
      i++
    }
  }
  return Array.from(paths).sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
}

function forceRemoveDir(dir: string): void {
  if (!dir || !existsSync(dir)) return
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    const relax = (current: string) => {
      try {
        const st = lstatSync(current)
        if (st.isSymbolicLink()) return
        if (st.isDirectory()) {
          try {
            chmodSync(current, 0o700)
          } catch {
            /* ignore */
          }
          for (const entry of readdirSync(current)) {
            relax(join(current, entry))
          }
        } else {
          try {
            chmodSync(current, 0o600)
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
    }
    relax(dir)
    rmSync(dir, { recursive: true, force: true })
  }
}

function isWithinRealRoot(realRoot: string, realTarget: string): boolean {
  const rootNorm = realRoot.endsWith(sep) && realRoot.length > 1 ? realRoot.slice(0, -1) : realRoot
  if (realTarget === rootNorm) return true
  const prefix = rootNorm === sep ? sep : rootNorm + sep
  return realTarget.startsWith(prefix)
}

function checkSymlinkEscape(realWorkDir: string, relPath: string): boolean {
  const segs = relPath.split('/').filter(Boolean)
  let cur = realWorkDir
  for (const seg of segs) {
    cur = join(cur, seg)
    let st
    try {
      st = lstatSync(cur)
    } catch {
      return false // Deleted file
    }
    if (st.isSymbolicLink()) {
      try {
        const target = realpathSync(cur)
        if (!isWithinRealRoot(realWorkDir, target)) return true
      } catch {
        // Dangling symlink inside verification workspace is treated as unsafe escape
        return true
      }
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Host-side post-run audit (Spec Approval Constraint #1 + SEC-004)
// ---------------------------------------------------------------------------

/**
 * Independently audits a verification workspace after container execution:
 * 1. Verifies `.git` integrity AND `HEAD === verifiedCommit` (plus `HEAD^{tree}` against host-owned
 *    `referenceGitDir`) so rogue `git commit` / `git reset` attempts to clean `git status` are caught 100%.
 * 2. Audits BOTH in-workspace `git status --porcelain=v1 -z -uall` AND host-owned `referenceGitDir`
 *    status against `verifiedCommit` (preventing `.git/info/exclude` or index tampering bypasses).
 * 3. Validates every changed/added/deleted/renamed/untracked path lies strictly within `allowedTestPaths`
 *    and outside `protectedFiles` (when `allowedTestPaths` is empty, ANY change is a violation).
 * 4. Generates a clean unified diff (`patch`) of allowed test changes only when the audit passes with zero anomalies.
 */
export function auditVerificationWorkspace(params: {
  workDir: string
  referenceGitDir: string
  verifiedCommit: string
  allowedTestPaths: readonly string[]
  protectedFiles?: readonly string[]
  gitPath?: string
}): VerificationWorkspaceAudit {
  const verifiedCommit = params.verifiedCommit.toLowerCase()
  const protectedFiles = params.protectedFiles ?? []
  const anomalies: VerificationSecurityAnomaly[] = []
  const realWorkDir = realpathSync(params.workDir)
  const realRefGit = realpathSync(params.referenceGitDir)

  // Step 1: Verify .git integrity & HEAD === verifiedCommit + HEAD^{tree} matches host reference.
  let actualHead: string | null = null
  const workGitEntry = join(realWorkDir, '.git')
  let gitEntryOk = false
  try {
    const gst = lstatSync(workGitEntry)
    gitEntryOk = gst.isDirectory() && !gst.isSymbolicLink()
  } catch {
    gitEntryOk = false
  }

  const refTreeRes = runGitSync(
    ['--git-dir', realRefGit, 'rev-parse', '--verify', `${verifiedCommit}^{tree}`],
    { gitPath: params.gitPath },
  )
  const expectedTree = refTreeRes.ok ? refTreeRes.stdout.trim() : null

  if (!gitEntryOk) {
    anomalies.push({
      code: 'GIT_METADATA_TAMPERED',
      message: 'Verification workspace .git metadata is missing, removed, or replaced by a symlink',
      expectedCommit: verifiedCommit,
    })
  } else {
    const headRes = runGitSync(
      ['--git-dir', workGitEntry, '--work-tree', realWorkDir, 'rev-parse', '--verify', 'HEAD^{commit}'],
      { cwd: realWorkDir, gitPath: params.gitPath },
    )
    if (!headRes.ok) {
      anomalies.push({
        code: 'GIT_METADATA_TAMPERED',
        message: 'Failed to resolve HEAD commit in verification workspace',
        expectedCommit: verifiedCommit,
      })
    } else {
      actualHead = headRes.stdout.trim().toLowerCase()
      if (actualHead !== verifiedCommit) {
        anomalies.push({
          code: 'HEAD_MISMATCH',
          message: `Verification workspace HEAD moved from ${verifiedCommit} to ${actualHead} (possible rogue commit or checkout)`,
          expectedCommit: verifiedCommit,
          actualCommit: actualHead,
        })
      } else if (expectedTree) {
        const treeRes = runGitSync(
          ['--git-dir', workGitEntry, '--work-tree', realWorkDir, 'rev-parse', '--verify', 'HEAD^{tree}'],
          { cwd: realWorkDir, gitPath: params.gitPath },
        )
        const actualTree = treeRes.ok ? treeRes.stdout.trim() : null
        if (actualTree !== expectedTree) {
          anomalies.push({
            code: 'GIT_METADATA_TAMPERED',
            message: 'Verification workspace HEAD tree does not match immutable host reference tree',
            expectedCommit: verifiedCommit,
            actualCommit: actualHead,
          })
        }
      }
    }
  }

  // Step 2: Collect changed/untracked paths from BOTH workspace git and host-owned reference.git.
  const allChanged = new Set<string>()
  if (gitEntryOk) {
    const wsStatus = runGitSync(
      ['--git-dir', workGitEntry, '--work-tree', realWorkDir, 'status', '--porcelain=v1', '-z', '-uall'],
      { cwd: realWorkDir, gitPath: params.gitPath },
    )
    if (!wsStatus.ok) {
      anomalies.push({
        code: 'GIT_METADATA_TAMPERED',
        message: 'Failed to read git status --porcelain from verification workspace',
        expectedCommit: verifiedCommit,
        actualCommit: actualHead ?? undefined,
      })
    } else {
      for (const p of parsePorcelainZ(wsStatus.stdoutBuf)) allChanged.add(p)
    }
  }

  // Independent host-owned reference.git check against verifiedCommit (independent of reference.git HEAD).
  const tempIndexDir = mkdtempSync(join(dirname(realRefGit), 'audit-idx-'))
  chmodSync(tempIndexDir, 0o700)
  const tempIndexFile = join(tempIndexDir, 'index')
  try {
    const readTree = runGitSync(
      ['-c', 'core.bare=false', '--git-dir', realRefGit, 'read-tree', verifiedCommit],
      {
        extraEnv: { GIT_INDEX_FILE: tempIndexFile },
        gitPath: params.gitPath,
      },
    )
    if (!readTree.ok) {
      anomalies.push({
        code: 'GIT_METADATA_TAMPERED',
        message: 'Host reference index initialization failed during verification audit',
        expectedCommit: verifiedCommit,
        actualCommit: actualHead ?? undefined,
      })
    } else {
      // 2a. All tracked modifications/deletions on disk vs immutable verifiedCommit.
      const diffIdx = runGitSync(
        [
          '-c',
          'core.bare=false',
          '--git-dir',
          realRefGit,
          '--work-tree',
          realWorkDir,
          'diff',
          '--no-ext-diff',
          '--name-only',
          '-z',
          verifiedCommit,
        ],
        { cwd: realWorkDir, extraEnv: { GIT_INDEX_FILE: tempIndexFile }, gitPath: params.gitPath },
      )
      // 2b. All untracked non-ignored files on disk vs immutable verifiedCommit index.
      const untracked = runGitSync(
        [
          '-c',
          'core.bare=false',
          '--git-dir',
          realRefGit,
          '--work-tree',
          realWorkDir,
          'ls-files',
          '--others',
          '--exclude-standard',
          '-z',
        ],
        { cwd: realWorkDir, extraEnv: { GIT_INDEX_FILE: tempIndexFile }, gitPath: params.gitPath },
      )
      if (!diffIdx.ok || !untracked.ok) {
        anomalies.push({
          code: 'GIT_METADATA_TAMPERED',
          message: 'Host reference worktree audit failed during verification',
          expectedCommit: verifiedCommit,
          actualCommit: actualHead ?? undefined,
        })
      } else {
        for (const rawBuf of [diffIdx.stdoutBuf, untracked.stdoutBuf]) {
          for (const p of rawBuf.toString('utf8').split('\0')) {
            const clean = p.replace(/\/+$/, '')
            if (clean) allChanged.add(clean)
          }
        }
      }
    }

    const changedPaths = Array.from(allChanged).sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')),
    )
    const allowedPaths: string[] = []
    const violatingPaths: string[] = []

    for (const relPath of changedPaths) {
      if (checkSymlinkEscape(realWorkDir, relPath)) {
        violatingPaths.push(relPath)
        anomalies.push({
          code: 'SYMLINK_ESCAPE_VIOLATION',
          message: `Verification change "${relPath}" introduces an escaping or dangling symlink`,
          path: relPath,
        })
        continue
      }
      if (params.allowedTestPaths.length === 0) {
        violatingPaths.push(relPath)
        anomalies.push({
          code: 'READONLY_WORKSPACE_VIOLATION',
          message: `Verification run modified "${relPath}" while allowedTestPaths is empty (read-only mode)`,
          path: relPath,
        })
        continue
      }
      if (protectedFiles.some((prot) => matchPathPattern(relPath, prot))) {
        violatingPaths.push(relPath)
        anomalies.push({
          code: 'PROTECTED_PATH_VIOLATION',
          message: `Verification run modified protected path "${relPath}"`,
          path: relPath,
        })
        continue
      }
      if (!isVerificationPathAllowed(relPath, params.allowedTestPaths, protectedFiles)) {
        violatingPaths.push(relPath)
        anomalies.push({
          code: 'OUT_OF_SCOPE_PATH_VIOLATION',
          message: `Verification run modified "${relPath}" outside allowedTestPaths`,
          path: relPath,
        })
        continue
      }
      allowedPaths.push(relPath)
    }

    const valid = anomalies.length === 0
    let patch = ''
    if (valid && allowedPaths.length > 0 && readTree.ok) {
      const addRes = runGitSync(
        [
          '-c',
          'core.bare=false',
          '--git-dir',
          realRefGit,
          '--work-tree',
          realWorkDir,
          'add',
          '--all',
          '--',
          ...allowedPaths,
        ],
        { cwd: realWorkDir, extraEnv: { GIT_INDEX_FILE: tempIndexFile }, gitPath: params.gitPath },
      )
      if (addRes.ok) {
        const diffRes = runGitSync(
          [
            '-c',
            'core.bare=false',
            '--git-dir',
            realRefGit,
            '--work-tree',
            realWorkDir,
            'diff',
            '--cached',
            '--no-ext-diff',
            '--binary',
            verifiedCommit,
          ],
          { cwd: realWorkDir, extraEnv: { GIT_INDEX_FILE: tempIndexFile }, gitPath: params.gitPath },
        )
        if (diffRes.ok) patch = diffRes.stdout
      }
    }

    return {
      valid,
      verifiedCommit,
      actualHead,
      changedPaths,
      allowedPaths,
      violatingPaths,
      anomalies,
      patch,
    }
  } finally {
    forceRemoveDir(tempIndexDir)
  }
}

// ---------------------------------------------------------------------------
// Docker client helpers & container launch
// ---------------------------------------------------------------------------

function dockerClientEnv(): NodeJS.ProcessEnv {
  // Never inherit application secrets, API keys, or GitHub credentials.
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'HOME',
    'DOCKER_CONFIG',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH',
    'XDG_RUNTIME_DIR',
    'TMPDIR',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function bind(src: string, dst: string, readonly = false): string[] {
  if (src.includes(',') || dst.includes(',')) throw Error('Docker mount path contains a comma')
  return ['--mount', `type=bind,src=${src},dst=${dst}${readonly ? ',readonly' : ''}`]
}

function validateImageRef(image: string): void {
  if (
    !image ||
    typeof image !== 'string' ||
    image.startsWith('-') ||
    /[\s\0\r\n]/.test(image) ||
    (!/(?:@sha256:|^sha256:)[a-f0-9]{64}$/.test(image) &&
      (!image.split('/').at(-1)?.includes(':') || image.endsWith(':latest')))
  ) {
    throw new VerificationRuntimeError(
      'INVALID_IMAGE',
      'Verification runtime requires a fixed immutable image tag or digest',
    )
  }
}

function resolveCommonGitDir(sourceGitDir: string, gitPath?: string): string {
  if (typeof sourceGitDir !== 'string' || !sourceGitDir.trim() || sourceGitDir.includes('\0')) {
    throw new VerificationRuntimeError('INVALID_SOURCE_GIT_DIR', 'Source Git directory path is invalid')
  }
  let realSource: string
  try {
    const st = lstatSync(sourceGitDir)
    if (!st.isDirectory()) {
      throw new VerificationRuntimeError('INVALID_SOURCE_GIT_DIR', 'Source Git path is not a directory')
    }
    realSource = realpathSync(sourceGitDir)
  } catch (err) {
    if (err instanceof VerificationRuntimeError) throw err
    throw new VerificationRuntimeError('INVALID_SOURCE_GIT_DIR', 'Source Git directory does not exist')
  }

  // Support either a working tree root (containing .git) or a bare/linked gitDir directly.
  const viaWorktree = existsSync(join(realSource, '.git'))
    ? runGitSync(['-C', realSource, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { gitPath })
    : null
  const res =
    viaWorktree && viaWorktree.ok
      ? viaWorktree
      : runGitSync(['--git-dir', realSource, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
          gitPath,
        })
  if (!res.ok || !res.stdout.trim()) {
    throw new VerificationRuntimeError(
      'INVALID_SOURCE_GIT_DIR',
      'Could not resolve Git object store from sourceGitDir',
    )
  }
  return realpathSync(res.stdout.trim())
}

function cloneVerificationWorktree(params: {
  sourceGitDir: string
  verifiedCommit: string
  tempBaseDir: string
  gitPath?: string
}): { verifyRoot: string; referenceGitDir: string; workDir: string } {
  const commonGitDir = resolveCommonGitDir(params.sourceGitDir, params.gitPath)
  const commit = params.verifiedCommit.toLowerCase()

  const verifyCommit = runGitSync(
    ['--git-dir', commonGitDir, 'rev-parse', '--verify', `${commit}^{commit}`],
    { gitPath: params.gitPath },
  )
  if (!verifyCommit.ok || verifyCommit.stdout.trim().toLowerCase() !== commit) {
    throw new VerificationRuntimeError(
      'COMMIT_NOT_FOUND',
      `Verified commit ${commit} does not exist in source Git store`,
      { verifiedCommit: commit },
    )
  }

  mkdirSync(params.tempBaseDir, { recursive: true, mode: 0o700 })
  const verifyRoot = mkdtempSync(join(params.tempBaseDir, 'verify-'))
  chmodSync(verifyRoot, 0o700)
  const referenceGitDir = join(verifyRoot, 'reference.git')
  const workDir = join(verifyRoot, 'workspace')

  try {
    // 1. Bare local clone with --no-hardlinks guarantees 100% physical isolation from Builder's git objects.
    const bareClone = runGitSync(
      ['clone', '--bare', '--no-hardlinks', '--quiet', '--', commonGitDir, referenceGitDir],
      { gitPath: params.gitPath },
    )
    if (!bareClone.ok) {
      throw new VerificationRuntimeError(
        'CONTAINER_START_FAILED',
        `Failed to clone isolated verification reference store: ${redact(bareClone.stderr)}`,
      )
    }
    // Ensure detached commits not reachable from refs are also fetched into reference.git.
    const refHasCommit = runGitSync(
      ['--git-dir', referenceGitDir, 'rev-parse', '--verify', `${commit}^{commit}`],
      { gitPath: params.gitPath },
    )
    if (!refHasCommit.ok) {
      const fetchCommit = runGitSync(
        ['--git-dir', referenceGitDir, 'fetch', '--no-tags', '--', commonGitDir, commit],
        { gitPath: params.gitPath },
      )
      if (!fetchCommit.ok) {
        throw new VerificationRuntimeError(
          'COMMIT_NOT_FOUND',
          `Failed to fetch detached commit ${commit} into verification store`,
          { verifiedCommit: commit },
        )
      }
    }

    // 2. Standalone worktree clone checked out at detached verifiedCommit (origin removed so host paths never leak).
    const wsClone = runGitSync(
      ['clone', '--no-hardlinks', '--no-checkout', '--quiet', '--', referenceGitDir, workDir],
      { gitPath: params.gitPath },
    )
    if (!wsClone.ok) {
      throw new VerificationRuntimeError(
        'CONTAINER_START_FAILED',
        `Failed to clone isolated verification worktree: ${redact(wsClone.stderr)}`,
      )
    }
    const checkout = runGitSync(['-C', workDir, 'checkout', '--detach', '--quiet', commit], {
      gitPath: params.gitPath,
    })
    if (!checkout.ok) {
      throw new VerificationRuntimeError(
        'CONTAINER_START_FAILED',
        `Failed to checkout verified commit ${commit}: ${redact(checkout.stderr)}`,
      )
    }
    runGitSync(['-C', workDir, 'remote', 'remove', 'origin'], { gitPath: params.gitPath })
    chmodSync(workDir, 0o700)

    return { verifyRoot, referenceGitDir, workDir }
  } catch (err) {
    forceRemoveDir(verifyRoot)
    throw err
  }
}

/**
 * Opens an isolated stage-1 verification container (`verifier-test`) against an independent
 * clone of `verifiedCommit`.
 *
 * - Strictly fail-closed (`DOCKER_UNAVAILABLE`) when Docker is missing/unreachable — NEVER falls back to host shell.
 * - Zero touch on Builder's worktree, branch, or git storage.
 * - Zero GitHub credentials; reuses repo egress whitelist proxy + model relay Sidecar.
 * - Enforces 20-minute round timeout and immediately deletes the cloned verification worktree on `finalize()`/`close()`.
 */
export async function openVerificationRuntime(
  options: VerificationRuntimeOptions,
): Promise<VerificationRuntime> {
  if (!options.ticketId?.trim()) {
    throw new VerificationRuntimeError('CONTAINER_START_FAILED', 'Missing ticketId')
  }
  if (typeof options.verifiedCommit !== 'string' || !/^[0-9a-f]{40}$/i.test(options.verifiedCommit)) {
    throw new VerificationRuntimeError(
      'INVALID_COMMIT',
      'verifiedCommit must be a valid 40-character hexadecimal Git commit SHA',
    )
  }
  const verifiedCommit = options.verifiedCommit.toLowerCase()
  validateImageRef(options.image)

  const uid = String(process.getuid?.() ?? 0)
  if (['0', serviceUid, gatewayUid].includes(uid)) {
    throw new VerificationRuntimeError(
      'INVALID_UID',
      'Run verification host under a dedicated, non-root operator UID',
    )
  }
  if (!options.apiKey || /[\r\n\0]/.test(options.apiKey)) {
    throw new VerificationRuntimeError(
      'CONTAINER_START_FAILED',
      'Missing or invalid project model credential',
    )
  }
  const provider = new URL(options.providerBaseUrl ?? 'https://api.openai.com/v1')
  if (
    provider.protocol !== 'https:' ||
    provider.search ||
    provider.hash ||
    provider.username ||
    provider.password
  ) {
    throw new VerificationRuntimeError('CONTAINER_START_FAILED', 'Require HTTPS model provider base URL')
  }

  const allow = (options.allow ?? []).map(authority)
  const stateDir = resolve(options.stateDir)
  const handoffMount =
    options.handoffDir === undefined ? [] : await handoffMountArgs(stateDir, options.handoffDir)

  const bin = options.docker ?? 'docker'
  const env = dockerClientEnv()
  const docker = (args: string[], input?: string) => checked(bin, args, { input, env })

  // 1. STRICT FAIL-CLOSED: verify Docker daemon before cloning or doing any work.
  try {
    const probe = await run(bin, ['version', '--format', '{{.Server.Version}}'], {
      env,
      timeoutMs: 5000,
    })
    if (probe.code !== 0) {
      throw new VerificationRuntimeError(
        'DOCKER_UNAVAILABLE',
        `Docker daemon is unavailable; verification cannot fall back to host shell (${redact(probe.output) || 'non-zero exit'})`,
      )
    }
  } catch (err) {
    if (err instanceof VerificationRuntimeError) throw err
    throw new VerificationRuntimeError(
      'DOCKER_UNAVAILABLE',
      `Docker binary or daemon is unavailable; verification cannot fall back to host shell (${redact(err instanceof Error ? err.message : String(err))})`,
    )
  }

  // 2. Inspect local immutable image.
  let info: { Os?: string; Id?: string; Config?: { Volumes?: Record<string, unknown> | null } }
  try {
    info = JSON.parse(await docker(['image', 'inspect', '--format', '{{json .}}', options.image]))
  } catch (err) {
    const msg = redact(err instanceof Error ? err.message : String(err))
    if (/cannot connect|docker daemon|is the docker daemon running|permission denied/i.test(msg)) {
      throw new VerificationRuntimeError('DOCKER_UNAVAILABLE', `Docker daemon unavailable: ${msg}`)
    }
    throw new VerificationRuntimeError('DOCKER_IMAGE_UNAVAILABLE', `Verification image unavailable: ${msg}`)
  }
  if (
    info.Os !== 'linux' ||
    typeof info.Id !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(info.Id) ||
    Object.keys(info.Config?.Volumes ?? {}).length > 0
  ) {
    throw new VerificationRuntimeError(
      'INVALID_IMAGE',
      'Expected a local immutable Linux development image without implicit volumes',
    )
  }

  // 3. Clone independent verification worktree at verifiedCommit.
  const tempBaseDir = options.tempBaseDir
    ? resolve(options.tempBaseDir)
    : join(stateDir, 'verification-tmp')
  const { verifyRoot, referenceGitDir, workDir } = cloneVerificationWorktree({
    sourceGitDir: options.sourceGitDir,
    verifiedCommit,
    tempBaseDir,
    gitPath: options.gitPath,
  })
  const realWorkDir = realpathSync(workDir)

  const runId = options.runId ?? randomUUID()
  const canonicalDir = canonicalStateDir(stateDir)
  const stateLabel = verificationStateLabel(stateDir)
  const ticketTag = ticketKey(canonicalDir + '\0' + options.ticketId).slice(0, 24)
  const runTag = createHash('sha256')
    .update(`${canonicalDir}\0${options.ticketId}\0${runId}`)
    .digest('hex')
    .slice(0, 24)
  const containerName = `orch-verify-${runTag}`
  const sidecarName = `${containerName}-egress`
  const relayVolume = `${containerName}-relay`
  const verifyLabel = `local.codex-orchestration.verification=${runTag}`
  const ticketLabel = `local.codex-orchestration.ticket=${ticketTag}`

  const roundTimeoutMs =
    typeof options.roundTimeoutMs === 'number' &&
    Number.isFinite(options.roundTimeoutMs) &&
    options.roundTimeoutMs > 0
      ? Math.min(Math.floor(options.roundTimeoutMs), MAX_VERIFICATION_ROUND_TIMEOUT_MS)
      : DEFAULT_VERIFICATION_ROUND_TIMEOUT_MS

  const removeOwned = async (kind: 'container' | 'volume', id: string) => {
    const inspection = await run(bin, [kind, 'inspect', '--format', '{{json .}}', id], { env })
    if (inspection.code !== 0) {
      if (/no such (container|volume|object)/i.test(inspection.output)) return false
      return false
    }
    try {
      const data = JSON.parse(inspection.output)
      const labels = data.Config?.Labels ?? data.Labels ?? {}
      if (labels['local.codex-orchestration.verification'] !== runTag) return false
      await docker([
        kind,
        'rm',
        ...(kind === 'container' ? ['-f'] : []),
        kind === 'container' ? data.Id : id,
      ])
      return true
    } catch {
      return false
    }
  }

  let containersStopped = false
  const stopContainers = async () => {
    if (containersStopped) return
    containersStopped = true
    await removeOwned('container', containerName).catch(() => {})
    await removeOwned('container', sidecarName).catch(() => {})
    await removeOwned('volume', relayVolume).catch(() => {})
  }

  const limits = [
    '--read-only',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '--pids-limit',
    '400',
    '--log-opt',
    'max-size=1m',
    '--log-opt',
    'max-file=2',
    '--label',
    VERIFICATION_LABEL_KIND,
    '--label',
    stateLabel,
    '--label',
    verifyLabel,
    '--label',
    ticketLabel,
  ]
  const workerBin = (args: string[], user: string) => [
    'exec',
    '--user',
    user,
    ...(user === uid ? repoEnv : []),
    containerName,
    ...args,
  ]

  let codexVersion = ''
  try {
    await docker([
      'volume',
      'create',
      '--label',
      VERIFICATION_LABEL_KIND,
      '--label',
      stateLabel,
      '--label',
      verifyLabel,
      '--label',
      ticketLabel,
      relayVolume,
    ])
    await docker([
      'run',
      '-d',
      '--pull=never',
      '--name',
      sidecarName,
      ...limits,
      '--user',
      '0:0',
      '--cap-add',
      'CHOWN',
      '--tmpfs',
      '/ca:rw,nosuid,nodev,noexec,mode=0700',
      '--mount',
      `type=volume,src=${relayVolume},dst=/relay`,
      ...bind(helperDir, '/opt/orch', true),
      '--entrypoint',
      'node',
      info.Id,
      '/opt/orch/proxy.mjs',
      'outbound',
      JSON.stringify({ allow, providerBaseUrl: provider.href, serviceUid: Number(gatewayUid) }),
    ])
    await docker([
      'run',
      '-d',
      '--pull=never',
      '--name',
      containerName,
      ...limits,
      '--network',
      'none',
      '--user',
      '0:0',
      '--cap-add',
      'CHOWN',
      '--cap-add',
      'DAC_OVERRIDE',
      '--cap-add',
      'FOWNER',
      '--cap-add',
      'SETUID',
      '--cap-add',
      'SETGID',
      '--cap-add',
      'KILL',
      '--tmpfs',
      '/test-control:rw,nosuid,nodev,noexec,mode=0700',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,mode=1777',
      '--tmpfs',
      '/private:rw,nosuid,nodev,noexec,mode=0700',
      '--tmpfs',
      '/service:rw,nosuid,nodev,noexec,mode=0700',
      '--tmpfs',
      '/history:rw,nosuid,nodev,noexec,mode=0700',
      '--mount',
      `type=volume,src=${relayVolume},dst=/relay,readonly`,
      ...bind(realWorkDir, '/workspace'),
      ...bind(helperDir, '/opt/orch', true),
      ...handoffMount,
      '--entrypoint',
      'sleep',
      info.Id,
      String(Math.max(60, Math.ceil(roundTimeoutMs / 1000) + 60)),
    ])

    const init =
      'umask 077; mkdir -p /tmp/project; chown "$1" /tmp/project; chmod 700 /history /private /service; chown "$2" /history /service; chown "$3" /private; test -S /relay/model.sock && test -S /relay/repo.sock'
    let ready = false
    for (let i = 0; i < 40 && !ready; i++) {
      ready =
        (
          await run(bin, workerBin(['sh', '-eu', '-c', init, 'init', uid, serviceUid, gatewayUid], '0'), {
            env,
          })
        ).code === 0
      if (!ready) await delay(100)
    }
    if (!ready) {
      throw new VerificationRuntimeError(
        'CONTAINER_START_FAILED',
        'Verification proxy or private state initialization failed: ' +
          redact(await docker(['logs', '--tail', '10', sidecarName]).catch(() => '')),
      )
    }

    const token = randomBytes(32).toString('hex')
    const secretFile = (user: string, file: string, secret: string) =>
      docker(
        ['exec', '-i', '--user', user, containerName, 'sh', '-eu', '-c', 'umask 077; cat > "$1"', 'secret', file],
        secret,
      )
    await secretFile(gatewayUid, '/private/provider-key', options.apiKey)
    await secretFile(gatewayUid, '/private/proxy-token', token)
    await secretFile(serviceUid, '/service/proxy-token', token)
    await secretFile(serviceUid, '/service/app-cap', randomBytes(32).toString('hex'))
    await docker(['exec', '-d', '--user', gatewayUid, containerName, 'node', '/opt/orch/proxy.mjs', 'local'])
    codexVersion = await docker(workerBin(['codex', '--version'], uid))
    await docker([
      'exec',
      '-d',
      '--user',
      uid,
      ...repoEnv,
      '-w',
      '/workspace',
      containerName,
      'codex',
      'exec-server',
      '--listen',
      'ws://127.0.0.1:4022',
    ])
    const probe =
      'const net=require("node:net"); const ports=[4020,4021,4022]; Promise.all(ports.map(port=>new Promise((ok,fail)=>{const s=net.connect(port,"127.0.0.1",()=>{s.destroy();ok()}); s.on("error",fail)}))).catch(()=>process.exitCode=1)'
    ready = false
    for (let i = 0; i < 30 && !ready; i++) {
      ready = (await run(bin, workerBin(['node', '-e', probe], uid), { env })).code === 0
      if (!ready) await delay(100)
    }
    if (!ready) {
      throw new VerificationRuntimeError(
        'CONTAINER_START_FAILED',
        'Verification exec-server or egress relay unavailable: ' + redact(codexVersion),
      )
    }
    await docker(['exec', '-d', '--user', serviceUid, '-w', '/history', containerName, 'node', '/opt/orch/app.mjs'])
    const waitForControl =
      'const n=require("node:net");let tries=0;function check(){const s=n.connect(4023,"127.0.0.1",()=>s.end());s.on("error",()=>++tries<100?setTimeout(check,50):process.exit(1))}check()'
    await docker(workerBin(['node', '-e', waitForControl], serviceUid))
    await docker(workerBin(['node', '/opt/orch/preflight.mjs'], serviceUid))
  } catch (err) {
    try {
      await stopContainers()
    } finally {
      forceRemoveDir(verifyRoot)
    }
    if (err instanceof VerificationRuntimeError) throw err
    throw new VerificationRuntimeError(
      'CONTAINER_START_FAILED',
      `Failed to initialize verification runtime: ${redact(err instanceof Error ? err.message : String(err))}`,
    )
  }

  const deadlineAt = Date.now() + roundTimeoutMs
  const roundAbort = new AbortController()
  let timedOut = false
  let closed = false
  let finalizedResult: VerificationAuditResult | null = null
  let finalizing: Promise<VerificationAuditResult> | undefined
  let closing: Promise<void> | undefined
  const logEntries: string[] = []
  const extraSecrets = [options.apiKey, ...(options.secrets ?? [])].filter(
    (s) => typeof s === 'string' && s.length > 0,
  )

  const scrub = (text: string): string => {
    let out = redact(text)
    for (const secret of extraSecrets) out = out.replaceAll(secret, '[redacted]')
    return out
  }

  const roundTimer = setTimeout(() => {
    timedOut = true
    roundAbort.abort(
      new VerificationRuntimeError(
        'ROUND_TIMEOUT',
        `Verification round exceeded its ${roundTimeoutMs}ms time limit`,
      ),
    )
    void stopContainers()
  }, roundTimeoutMs)
  roundTimer.unref?.()

  const close = (): Promise<void> => {
    if (closing) return closing
    closed = true
    clearTimeout(roundTimer)
    closing = (async () => {
      try {
        await stopContainers()
      } finally {
        forceRemoveDir(verifyRoot)
      }
    })()
    return closing
  }

  const finalize = (finalizeOpts?: VerificationFinalizeOptions): Promise<VerificationAuditResult> => {
    if (finalizedResult) return Promise.resolve(finalizedResult)
    if (finalizing) return finalizing
    closed = true
    clearTimeout(roundTimer)
    finalizing = (async () => {
      try {
        // 1. Stop containers BEFORE auditing so no in-container process can race the host audit.
        await stopContainers()

        // 2. Audit HEAD === verifiedCommit & git status --porcelain against allowedTestPaths.
        const audit = auditVerificationWorkspace({
          workDir: realWorkDir,
          referenceGitDir,
          verifiedCommit,
          allowedTestPaths: options.allowedTestPaths,
          protectedFiles: options.protectedFiles,
          gitPath: options.gitPath,
        })

        // 3. Export verifier-stage1.patch, logs, and audit JSON before deleting the clone.
        const outDir = finalizeOpts?.artifactDir ?? options.artifactDir
        const artifacts: VerificationAuditResult['artifacts'] = {
          patchPath: null,
          logPath: null,
          reportPath: null,
        }
        const combinedLogs = [
          ...logEntries,
          ...(finalizeOpts?.extraLogs ? [scrub(finalizeOpts.extraLogs)] : []),
        ]
          .filter(Boolean)
          .join('\n')

        if (outDir) {
          mkdirSync(outDir, { recursive: true, mode: 0o700 })
          if (audit.valid && audit.patch.length > 0) {
            const patchPath = join(outDir, VERIFIER_STAGE1_PATCH_FILE)
            writeFileSync(patchPath, audit.patch, { mode: 0o600 })
            artifacts.patchPath = patchPath
          }
          if (combinedLogs.length > 0) {
            const logPath = join(outDir, VERIFIER_STAGE1_LOG_FILE)
            writeFileSync(logPath, combinedLogs + '\n', { mode: 0o600 })
            artifacts.logPath = logPath
          }
          const reportPath = join(outDir, VERIFIER_STAGE1_AUDIT_FILE)
          writeFileSync(
            reportPath,
            JSON.stringify(
              {
                runId,
                ticketId: options.ticketId,
                verifiedCommit,
                actualHead: audit.actualHead,
                valid: audit.valid,
                timedOut,
                changedPaths: audit.changedPaths,
                allowedPaths: audit.allowedPaths,
                violatingPaths: audit.violatingPaths,
                anomalies: audit.anomalies,
                patchBytes: Buffer.byteLength(audit.patch, 'utf8'),
                report: finalizeOpts?.reportJson ?? null,
              },
              null,
              2,
            ) + '\n',
            { mode: 0o600 },
          )
          artifacts.reportPath = reportPath
        }

        const result: VerificationAuditResult = {
          ...audit,
          artifacts,
          workspaceCleaned: false,
          timedOut,
        }
        finalizedResult = result
        return result
      } finally {
        // Spec Approval Constraint #5: IMMEDIATELY delete the cloned verification worktree!
        forceRemoveDir(verifyRoot)
        if (finalizedResult) {
          finalizedResult.workspaceCleaned = !existsSync(verifyRoot)
        }
      }
    })()
    return finalizing
  }

  return {
    runId,
    ticketId: options.ticketId,
    verifiedCommit,
    containerName,
    sidecarName,
    imageId: info.Id,
    codexVersion,
    workspaceDir: realWorkDir,
    tempRootDir: verifyRoot,
    roundTimeoutMs,
    deadlineAt,
    roundSignal: roundAbort.signal,
    get timedOut() {
      return timedOut
    },
    get closed() {
      return closed
    },
    appServer: () => ({
      externallySandboxed: true as const,
      command: bin,
      args: ['exec', '-i', '--user', serviceUid, '-w', '/history', containerName, 'node', '/opt/orch/control.mjs'],
      env,
    }),
    runTest: async (command: string, signal?: AbortSignal) => {
      if (closed) {
        throw new VerificationRuntimeError(
          'VERIFICATION_RUNTIME_CLOSED',
          'Verification runtime is already closed',
        )
      }
      if (timedOut || Date.now() >= deadlineAt) {
        throw new VerificationRuntimeError(
          'ROUND_TIMEOUT',
          `Verification round exceeded its ${roundTimeoutMs}ms time limit`,
        )
      }
      signal?.throwIfAborted()
      roundAbort.signal.throwIfAborted()

      const id = randomUUID()
      let finished = false
      const cancel = async () => {
        while (!finished) {
          await run(bin, workerBin(['python3', '-I', '/opt/orch/test.py', uid, 'cancel', id], '0'), {
            env,
          }).catch(() => {})
          if (!finished) await delay(70)
        }
      }
      const onAbort = () => {
        void cancel()
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      roundAbort.signal.addEventListener('abort', onAbort, { once: true })
      try {
        const result = await run(
          bin,
          [
            'exec',
            '-i',
            '--user',
            '0',
            ...repoEnv,
            containerName,
            'python3',
            '-I',
            '/opt/orch/test.py',
            uid,
            'run',
            id,
          ],
          { env, input: command, timeoutMs: null },
        )
        const cleanOutput = scrub(result.output)
        logEntries.push(`$ ${scrub(command)}\n[exit ${result.code}]\n${cleanOutput}`)
        return { ...result, output: cleanOutput }
      } finally {
        finished = true
        signal?.removeEventListener('abort', onAbort)
        roundAbort.signal.removeEventListener('abort', onAbort)
      }
    },
    deniedTargets: async () => {
      const logs = await docker(['logs', '--tail', '200', sidecarName]).catch(() => '')
      return logs.split('\n').flatMap((line) => {
        try {
          const e = JSON.parse(line)
          return typeof e.denied === 'string' ? [e.denied] : []
        } catch {
          return []
        }
      })
    },
    finalize,
    close,
  }
}

/**
 * Startup/orphan cleanup hook: removes leftover containers/volumes labeled as verification
 * runtimes (scoped to `stateDir` whenever provided) and deletes stale `verify-*` cloned
 * worktrees under `<stateDir>/verification-tmp`.
 */
export async function reapVerificationRuntimes(
  options: { stateDir?: string; tempBaseDir?: string; docker?: string } = {},
): Promise<{ containersRemoved: number; volumesRemoved: number; tempDirsRemoved: number }> {
  const bin = options.docker ?? 'docker'
  const env = dockerClientEnv()
  let containersRemoved = 0
  let volumesRemoved = 0
  let tempDirsRemoved = 0

  const filters = ['--filter', `label=${VERIFICATION_LABEL_KIND}`]
  if (options.stateDir) {
    filters.push('--filter', `label=${verificationStateLabel(options.stateDir)}`)
  }

  const listedContainers = await run(
    bin,
    ['ps', '-aq', ...filters],
    { env, timeoutMs: 10_000 },
  ).catch(() => null)
  if (listedContainers && listedContainers.code === 0 && listedContainers.output.trim()) {
    for (const id of listedContainers.output.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      const rmRes = await run(bin, ['rm', '-f', id], { env, timeoutMs: 10_000 }).catch(() => null)
      if (rmRes && rmRes.code === 0) containersRemoved++
    }
  }

  const listedVolumes = await run(
    bin,
    ['volume', 'ls', '-q', ...filters],
    { env, timeoutMs: 10_000 },
  ).catch(() => null)
  if (listedVolumes && listedVolumes.code === 0 && listedVolumes.output.trim()) {
    for (const vol of listedVolumes.output.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      const rmRes = await run(bin, ['volume', 'rm', '-f', vol], { env, timeoutMs: 10_000 }).catch(() => null)
      if (rmRes && rmRes.code === 0) volumesRemoved++
    }
  }

  const tempBaseDir = options.tempBaseDir
    ? resolve(options.tempBaseDir)
    : options.stateDir
      ? join(resolve(options.stateDir), 'verification-tmp')
      : null
  if (tempBaseDir && existsSync(tempBaseDir)) {
    try {
      for (const entry of readdirSync(tempBaseDir)) {
        if (!entry.startsWith('verify-')) continue
        forceRemoveDir(join(tempBaseDir, entry))
        tempDirsRemoved++
      }
    } catch {
      /* best effort */
    }
  }

  return { containersRemoved, volumesRemoved, tempDirsRemoved }
}
