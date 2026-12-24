import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { sanitizeDetail, sanitizeSummary } from './activity.ts'
import { redact } from './supervision.ts'

export const MAX_READ_FILE_BYTES = 64 * 1024
export const MAX_SEARCH_RESULTS = 50
/** Files larger than this are not searched; they are reported via `skippedLargeFiles`. */
export const MAX_SEARCH_FILE_BYTES = 1024 * 1024
export const MAX_SEARCH_TOTAL_BYTES = 64 * 1024
/** Upper bound of candidate files enumerated for one search (enumeration truncation ⇒ `truncated: true`). */
export const MAX_SEARCH_CANDIDATE_FILES = 20_000
export const MAX_SEARCH_CONTEXT_LINES = 5
export const MAX_SEARCH_QUERY_CHARS = 2048
export const MAX_GLOB_CHARS = 256
export const MAX_INITIATIVE_DOC_BYTES = 256 * 1024
/** Aggregate cap of all Markdown docs under one docs/initiatives/{slug}/ tree. */
export const MAX_INITIATIVE_TOTAL_BYTES = 2 * 1024 * 1024
export const MAX_INITIATIVE_DOC_DEPTH = 8
export const DEFAULT_LIST_FILES_LIMIT = 500
export const MAX_LIST_FILES_LIMIT = 2000
/** Hard ceiling for a full line scan in readFileLines. */
export const MAX_READ_SCAN_BYTES = 128 * 1024 * 1024
export const GIT_COMMAND_TIMEOUT_MS = 10_000

/**
 * Directory names that are always excluded from listing/search (in addition to `.gitignore`
 * and the sensitive blacklist), even when tracked or when no `.gitignore` exists.
 */
export const DEFAULT_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '__pycache__',
  '.venv',
  '.tox',
  '.pytest_cache',
  '.mypy_cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.parcel-cache',
  '.cache',
  '.gradle',
])

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/
const MAX_LINE_CHARS = 280
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g
// eslint-disable-next-line no-control-regex
const LINE_CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/g

/**
 * Sanitizes a single line for search results or git metadata: strips ANSI escapes, redacts
 * secrets, collapses whitespace/control characters onto one line, caps length at 280 chars,
 * and preserves `""` for empty or whitespace-only lines.
 */
export function sanitizeLine(
  text: string,
  secrets: readonly string[] = [],
  maxChars = MAX_LINE_CHARS,
): string {
  const strippedAnsi = text.replace(ANSI_ESCAPE_RE, '')
  const redacted = redact(strippedAnsi, secrets)
  const singleLine = redacted
    .replace(/[\r\n\t]+/g, ' ')
    .replace(LINE_CONTROL_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!singleLine) return ''
  if (singleLine.length <= maxChars) return singleLine
  return singleLine.slice(0, maxChars - 3).trimEnd() + '...'
}

export type InitiativeFsOperation =
  | 'listFiles'
  | 'readFile'
  | 'search'
  | 'writeDoc'
  | 'listDocs'
  | 'readDoc'
  | 'planBundle'
  | 'gitInfo'

export type InitiativeViolationCode =
  | 'INVALID_REPO_DIR'
  | 'INVALID_PATH'
  | 'PATH_TRAVERSAL'
  | 'SYMLINK_ESCAPE'
  | 'SENSITIVE_PATH'
  | 'INVALID_SLUG'
  | 'INVALID_FILENAME'
  | 'CROSS_INITIATIVE_WRITE'
  | 'DOC_TOO_LARGE'

export interface InitiativeFsViolation {
  code: InitiativeViolationCode
  operation: InitiativeFsOperation
  target: string
  reason: string
  timestamp: string
}

export class InitiativeSecurityError extends Error {
  readonly code: InitiativeViolationCode
  readonly violation: InitiativeFsViolation

  constructor(violation: InitiativeFsViolation) {
    super(`${violation.code}: ${violation.reason}`)
    this.name = 'InitiativeSecurityError'
    this.code = violation.code
    this.violation = violation
  }
}

export interface InitiativeFsCommonOptions {
  secrets?: readonly string[]
  onViolation?: (violation: InitiativeFsViolation) => void
}

export type ListEngine = 'auto' | 'git' | 'walk'

export interface ListFilesOptions extends InitiativeFsCommonOptions {
  subPath?: string
  limit?: number
  /** Optional glob filter: with a `/` it matches the repo-relative path, otherwise the basename. */
  glob?: string
  /** `auto` (default): isolated `git ls-files`, falling back to the `.gitignore`-aware walker. */
  engine?: ListEngine
  /** Override the git binary (tests). */
  gitPath?: string
}

export interface ListFilesResult {
  files: string[]
  truncated: boolean
  source: 'git' | 'walk'
}

export interface ReadFileOptions extends InitiativeFsCommonOptions {
  maxBytes?: number
}

export interface ReadFileResult {
  path: string
  content: string
  bytes: number
  truncated: boolean
}

export interface ReadFileLinesOptions extends InitiativeFsCommonOptions {
  /** 1-based first line to return (0 is treated as 1). */
  offset?: number
  /** Maximum number of lines to return (default: until the byte cap or EOF). */
  limit?: number
  /** Output byte cap applied after seeking to `offset` (default and max 64 KiB). */
  maxBytes?: number
}

export interface ReadFileLinesResult extends ReadFileResult {
  startLine: number
  /** Last returned line (startLine - 1 when no line was returned). */
  endLine: number
  totalLines: number
  /** True when the returned window reaches the last line of the file (and no line was cut). */
  eof: boolean
}

export type SearchEngine = 'auto' | 'rg' | 'js'

export interface SearchOptions extends InitiativeFsCommonOptions {
  subPath?: string
  maxResults?: number
  maxFileBytes?: number
  maxTotalBytes?: number
  caseSensitive?: boolean
  glob?: string
  /** Treat the query as a regular expression (default: fixed string). */
  regex?: boolean
  /** Lines of context before/after each match (0..5). */
  contextLines?: number
  /** `auto` (default): ripgrep when available, safe JS matcher otherwise. */
  engine?: SearchEngine
  /** Override the ripgrep binary (tests; a missing binary triggers the JS fallback). */
  rgPath?: string
  listEngine?: ListEngine
  gitPath?: string
}

export interface SearchMatch {
  path: string
  line: number
  text: string
  before?: string[]
  after?: string[]
}

export interface SearchResult {
  query: string
  matches: SearchMatch[]
  truncated: boolean
  engine: 'rg' | 'js'
  filesSearched: number
  skippedLargeFiles: number
}

export interface WriteDocOptions extends InitiativeFsCommonOptions {
  expectedSlug?: string
}

export interface WriteDocResult {
  path: string
  sha256: string
  bytes: number
}

export interface InitiativeDocMeta {
  /** POSIX path relative to docs/initiatives/{slug}/ (e.g. `plans/tasks/TASK-001.md`). */
  filename: string
  path: string
  bytes: number
  sha256: string
}

export interface InitiativeDocScan {
  docs: InitiativeDocMeta[]
  totalBytes: number
  /** True when the 2 MiB aggregate cap stopped the enumeration. */
  truncated: boolean
  /** Docs skipped because they individually exceed 256 KiB. */
  skippedOversize: number
}

export interface ReadInitiativeDocResult {
  filename: string
  path: string
  content: string
  bytes: number
  sha256: string
  truncated: boolean
}

export interface PlanBundleEntry {
  /** Normalized POSIX path relative to docs/initiatives/{slug}/ (`plan.md`, `plans/...`). */
  path: string
  sha256: string
  bytes: number
}

export interface PlanBundle {
  bundleSha256: string
  entries: PlanBundleEntry[]
  totalBytes: number
}

export function computeDocSha256(content: string | Buffer): string {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
  return createHash('sha256').update(buf).digest('hex')
}

/** Code-point (== UTF-8 byte) order, matching Python's default `str` sort. */
export function compareCodePoints(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

function failSecurity(
  options: InitiativeFsCommonOptions | undefined,
  code: InitiativeViolationCode,
  operation: InitiativeFsOperation,
  rawTarget: string,
  rawReason: string,
): never {
  const secrets = options?.secrets ?? []
  const violation: InitiativeFsViolation = {
    code,
    operation,
    target: sanitizeSummary(rawTarget || '(empty)', secrets),
    reason: sanitizeSummary(rawReason, secrets),
    timestamp: new Date().toISOString(),
  }
  options?.onViolation?.(violation)
  throw new InitiativeSecurityError(violation)
}

/** Sensitive blacklist (always enforced): .git, .env*, *.pem, *.key, id_rsa*, *credentials*. */
export function isSensitiveSegment(segment: string): boolean {
  const lower = segment.trim().toLowerCase()
  if (!lower) return false
  if (lower === '.git') return true
  if (lower.startsWith('.env')) return true
  if (lower.endsWith('.pem') || lower.endsWith('.key')) return true
  if (lower.startsWith('id_rsa')) return true
  if (lower.includes('credentials')) return true
  return false
}

export function hasSensitiveSegment(segments: readonly string[]): boolean {
  return segments.some((seg) => isSensitiveSegment(seg))
}

function hasExcludedDirSegment(segments: readonly string[]): boolean {
  for (let i = 0; i < segments.length - 1; i++) {
    if (DEFAULT_EXCLUDED_DIRS.has(segments[i])) return true
  }
  return false
}

function isWithinRealRoot(realRoot: string, realTarget: string): boolean {
  const rootNorm = realRoot.endsWith(sep) && realRoot.length > 1 ? realRoot.slice(0, -1) : realRoot
  if (realTarget === rootNorm) return true
  const prefix = rootNorm === sep ? sep : rootNorm + sep
  return realTarget.startsWith(prefix)
}

/** Validates the repository root and returns its real path (throws INVALID_REPO_DIR). */
export function resolveRealRepoDir(
  repoDir: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): string {
  if (typeof repoDir !== 'string' || !repoDir.trim() || repoDir.includes('\0')) {
    failSecurity(options, 'INVALID_REPO_DIR', operation, String(repoDir), 'Repository root path is invalid')
  }
  let st
  try {
    st = lstatSync(repoDir)
  } catch {
    failSecurity(options, 'INVALID_REPO_DIR', operation, repoDir, 'Repository root directory does not exist')
  }
  if (!st.isDirectory()) {
    failSecurity(options, 'INVALID_REPO_DIR', operation, repoDir, 'Repository root is not a directory')
  }
  try {
    const real = realpathSync(repoDir)
    const realSt = lstatSync(real)
    if (!realSt.isDirectory()) {
      failSecurity(options, 'INVALID_REPO_DIR', operation, repoDir, 'Resolved repository root is not a directory')
    }
    return real
  } catch {
    failSecurity(options, 'INVALID_REPO_DIR', operation, repoDir, 'Failed to resolve repository root directory')
  }
}

/**
 * Parses a repository-relative path into safe segments (rejects absolute paths, `..`, NUL,
 * and sensitive segments). Exported for initiative-git.ts.
 */
export function parseRelativeSegments(
  rawPath: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
  allowEmpty = false,
): string[] {
  if (typeof rawPath !== 'string' || rawPath.includes('\0')) {
    failSecurity(options, 'INVALID_PATH', operation, String(rawPath), 'Path must be a valid string without NUL bytes')
  }
  const trimmed = rawPath.trim()
  if (!trimmed) {
    if (allowEmpty) return []
    failSecurity(options, 'INVALID_PATH', operation, rawPath, 'Path must not be empty')
  }
  if (
    isAbsolute(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    WINDOWS_DRIVE_RE.test(trimmed)
  ) {
    failSecurity(options, 'PATH_TRAVERSAL', operation, rawPath, 'Absolute paths are prohibited')
  }

  const parts = trimmed.split(/[\\/]+/).filter((p) => p.length > 0 && p !== '.')
  for (const part of parts) {
    if (part === '..') {
      failSecurity(options, 'PATH_TRAVERSAL', operation, rawPath, 'Parent directory traversal (..) is prohibited')
    }
  }
  if (parts.length === 0 && !allowEmpty) {
    failSecurity(options, 'INVALID_PATH', operation, rawPath, 'Path resolves to empty relative target')
  }
  if (hasSensitiveSegment(parts)) {
    failSecurity(options, 'SENSITIVE_PATH', operation, rawPath, 'Access to sensitive paths is prohibited')
  }
  return parts
}

function verifyRealTarget(
  realRepoDir: string,
  candidatePath: string,
  rawTarget: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): string {
  let realTarget: string
  try {
    realTarget = realpathSync(candidatePath)
  } catch {
    // Check if candidatePath is a dangling symlink pointing outside repoDir or into sensitive path
    try {
      const st = lstatSync(candidatePath)
      if (st.isSymbolicLink()) {
        const linkDest = readlinkSync(candidatePath)
        const resolvedDest = resolve(realpathSync(dirname(candidatePath)), linkDest)
        if (!isWithinRealRoot(realRepoDir, resolvedDest)) {
          failSecurity(
            options,
            'SYMLINK_ESCAPE',
            operation,
            rawTarget,
            'Symbolic link target escapes repository boundary',
          )
        }
        const relDest = relative(realRepoDir, resolvedDest).split(sep).filter(Boolean)
        if (hasSensitiveSegment(relDest)) {
          failSecurity(
            options,
            'SENSITIVE_PATH',
            operation,
            rawTarget,
            'Symbolic link points to a sensitive path',
          )
        }
      }
    } catch (inner) {
      if (inner instanceof InitiativeSecurityError) throw inner
    }
    throw Object.assign(new Error(`Path not found: ${sanitizeSummary(rawTarget, options?.secrets)}`), {
      code: 'ENOENT',
    })
  }

  if (!isWithinRealRoot(realRepoDir, realTarget)) {
    failSecurity(
      options,
      'SYMLINK_ESCAPE',
      operation,
      rawTarget,
      'Resolved path escapes repository boundary',
    )
  }

  const relFromRoot = relative(realRepoDir, realTarget)
  if (relFromRoot) {
    const relSegments = relFromRoot.split(sep).filter(Boolean)
    if (relSegments.some((s) => s === '..') || isAbsolute(relFromRoot)) {
      failSecurity(
        options,
        'SYMLINK_ESCAPE',
        operation,
        rawTarget,
        'Resolved relative path escapes repository boundary',
      )
    }
    if (hasSensitiveSegment(relSegments)) {
      failSecurity(
        options,
        'SENSITIVE_PATH',
        operation,
        rawTarget,
        'Resolved target points to a sensitive path',
      )
    }
  }

  return realTarget
}

function walkAndVerifySegments(
  realRepoDir: string,
  segments: readonly string[],
  rawTarget: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): string {
  let cur = realRepoDir
  for (const seg of segments) {
    cur = join(cur, seg)
    let st
    try {
      st = lstatSync(cur)
    } catch {
      throw Object.assign(new Error(`Path not found: ${sanitizeSummary(rawTarget, options?.secrets)}`), {
        code: 'ENOENT',
      })
    }
    if (st.isSymbolicLink()) {
      verifyRealTarget(realRepoDir, cur, rawTarget, operation, options)
    }
  }
  return verifyRealTarget(realRepoDir, cur, rawTarget, operation, options)
}

function safeRealPathIfInsideRepo(realRepoDir: string, entryPath: string): string | null {
  try {
    const real = realpathSync(entryPath)
    if (!isWithinRealRoot(realRepoDir, real)) return null
    const rel = relative(realRepoDir, real)
    if (rel) {
      const segs = rel.split(sep).filter(Boolean)
      if (segs.some((s) => s === '..') || hasSensitiveSegment(segs)) return null
    }
    return real
  } catch {
    return null
  }
}

function headUtf8Bytes(buf: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  if (buf.length <= maxBytes) {
    return { text: buf.toString('utf8'), truncated: false }
  }
  let end = Math.max(0, maxBytes)
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end--
  }
  // Also step back over multi-byte UTF-8 lead byte if the character itself would exceed maxBytes
  if (end > 0) {
    let lead = end - 1
    while (lead >= 0 && (buf[lead] & 0xc0) === 0x80) lead--
    if (lead >= 0) {
      const b = buf[lead]
      let charLen = 1
      if ((b & 0xe0) === 0xc0) charLen = 2
      else if ((b & 0xf0) === 0xe0) charLen = 3
      else if ((b & 0xf8) === 0xf0) charLen = 4
      if (lead + charLen > end) {
        end = lead
      }
    }
  }
  return { text: buf.toString('utf8', 0, end), truncated: true }
}

/** UTF-8 safe head of a string, capped at `maxBytes`. */
export function capUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  return headUtf8Bytes(Buffer.from(text, 'utf8'), maxBytes)
}

function readCappedUtf8(
  filePath: string,
  maxBytes: number,
  rawTarget: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): { rawText: string; truncated: boolean; size: number } {
  const st = lstatSync(filePath)
  if (!st.isFile()) {
    failSecurity(options, 'INVALID_PATH', operation, rawTarget, 'Target is not a regular file')
  }
  const fd = openSync(filePath, 'r')
  try {
    const readCap = Math.min(st.size, maxBytes + 4)
    const buf = Buffer.allocUnsafe(readCap)
    let totalRead = 0
    while (totalRead < readCap) {
      const n = readSync(fd, buf, totalRead, readCap - totalRead, totalRead)
      if (n <= 0) break
      totalRead += n
    }
    const slice = buf.subarray(0, totalRead)
    if (slice.subarray(0, Math.min(8192, slice.length)).includes(0)) {
      failSecurity(options, 'INVALID_PATH', operation, rawTarget, 'Binary files cannot be read as text')
    }
    const overLimit = st.size > maxBytes
    const head = headUtf8Bytes(slice, maxBytes)
    return {
      rawText: head.text,
      truncated: overLimit || head.truncated,
      size: st.size,
    }
  } finally {
    closeSync(fd)
  }
}

function positiveIntOr(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? Math.min(value, max) : fallback
}

// ---------------------------------------------------------------------------
// Isolated git runner (shared with initiative-git.ts)
// ---------------------------------------------------------------------------

/** `-c` overrides applied to every host git invocation (no hooks, no fsmonitor, no global excludes). */
export const ISOLATED_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.excludesFile=/dev/null',
  '-c', 'core.attributesFile=/dev/null',
  '-c', 'core.quotePath=false',
  '-c', 'color.ui=false',
  '-c', 'log.showSignature=false',
  '-c', 'diff.external=',
]

/** Minimal environment for host git: no inherited GIT_* variables, no system/global config. */
export function isolatedGitEnv(realRepoDir: string): Record<string, string> {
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
    GIT_CEILING_DIRECTORIES: dirname(realRepoDir),
  }
}

export interface IsolatedGitResult {
  ok: boolean
  status: number | null
  stdout: Buffer
  stderr: string
  timedOut: boolean
  /** git binary missing or failed to spawn. */
  unavailable: boolean
  /** stdout exceeded maxBuffer (partial stdout retained). */
  overflow: boolean
}

/**
 * Runs a read-only git command with an isolated environment, `-c core.hooksPath=/dev/null`,
 * a hard timeout (default 10 s) and a bounded stdout buffer. Never throws for git failures.
 */
export function runIsolatedGit(
  realRepoDir: string,
  args: readonly string[],
  options: { timeoutMs?: number; maxBuffer?: number; gitPath?: string } = {},
): IsolatedGitResult {
  const res = spawnSync(options.gitPath ?? 'git', [...ISOLATED_GIT_CONFIG, ...args], {
    cwd: realRepoDir,
    env: isolatedGitEnv(realRepoDir),
    timeout: options.timeoutMs ?? GIT_COMMAND_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code
  const stdout = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.alloc(0)
  const stderr = Buffer.isBuffer(res.stderr) ? res.stderr.toString('utf8') : ''
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout,
    stderr,
    timedOut: errCode === 'ETIMEDOUT',
    unavailable: errCode === 'ENOENT' || errCode === 'EACCES',
    overflow: errCode === 'ENOBUFS',
  }
}

// ---------------------------------------------------------------------------
// Glob / .gitignore matching
// ---------------------------------------------------------------------------

function escapeRegExpChar(c: string): string {
  return /[\\^$.*+?()[\]{}|/]/.test(c) ? '\\' + c : c
}

function globBodyToRegex(p: string, braces: boolean): string {
  let out = ''
  let braceDepth = 0
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === '\\' && i + 1 < p.length) {
      out += escapeRegExpChar(p[i + 1])
      i++
      continue
    }
    if (c === '*') {
      if (p[i + 1] === '*') {
        const atSegStart = i === 0 || p[i - 1] === '/'
        const atSegEnd = i + 2 === p.length || p[i + 2] === '/'
        if (atSegStart && atSegEnd) {
          if (i + 2 === p.length) {
            out += '.*'
            i += 1
          } else {
            out += '(?:[^/]*/)*'
            i += 2
          }
          continue
        }
        out += '[^/]*'
        i += 1
        continue
      }
      out += '[^/]*'
      continue
    }
    if (c === '?') {
      out += '[^/]'
      continue
    }
    if (c === '[') {
      const close = p.indexOf(']', i + 2)
      if (close === -1) {
        out += '\\['
        continue
      }
      let body = p.slice(i + 1, close)
      let negate = false
      if (body.startsWith('!') || body.startsWith('^')) {
        negate = true
        body = body.slice(1)
      }
      body = body.replace(/\\/g, '\\\\').replace(/\]/g, '\\]')
      out += (negate ? '[^/' : '[') + body + ']'
      i = close
      continue
    }
    if (braces && c === '{') {
      braceDepth++
      out += '(?:'
      continue
    }
    if (braces && c === '}' && braceDepth > 0) {
      braceDepth--
      out += ')'
      continue
    }
    if (braces && c === ',' && braceDepth > 0) {
      out += '|'
      continue
    }
    out += escapeRegExpChar(c)
  }
  while (braceDepth-- > 0) out += ')'
  return out
}

/** Compiles an optional user glob filter for listFiles/search. */
function compileGlobFilter(glob: string | undefined): ((rel: string) => boolean) | undefined {
  if (glob === undefined || glob === '') return undefined
  if (typeof glob !== 'string' || glob.length > MAX_GLOB_CHARS || glob.includes('\0')) {
    throw new Error('Invalid glob')
  }
  const trimmed = glob.trim().replace(/^\.\//, '').replace(/^\/+/, '')
  if (!trimmed) return undefined
  let re: RegExp
  try {
    re = new RegExp('^' + globBodyToRegex(trimmed, true) + '$')
  } catch {
    throw new Error('Invalid glob')
  }
  if (trimmed.includes('/')) return (rel) => re.test(rel)
  return (rel) => re.test(rel.slice(rel.lastIndexOf('/') + 1))
}

interface IgnoreRule {
  base: string
  negate: boolean
  dirOnly: boolean
  re: RegExp
}

function parseGitignore(content: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = []
  for (let raw of content.split(/\r?\n/)) {
    if (!raw || raw.startsWith('#')) continue
    // Trailing spaces are ignored unless escaped.
    raw = raw.replace(/(?<!\\)\s+$/, '')
    if (!raw) continue
    let negate = false
    if (raw.startsWith('!')) {
      negate = true
      raw = raw.slice(1)
    } else if (raw.startsWith('\\!') || raw.startsWith('\\#')) {
      raw = raw.slice(1)
    }
    let dirOnly = false
    if (raw.endsWith('/') && !raw.endsWith('\\/')) {
      dirOnly = true
      raw = raw.replace(/\/+$/, '')
    }
    if (!raw) continue
    const anchored = raw.includes('/')
    const body = raw.replace(/^\/+/, '')
    if (!body) continue
    let source: string
    try {
      source = globBodyToRegex(body, false)
      const re = new RegExp(anchored ? '^' + source + '$' : '^(?:.*/)?' + source + '$')
      rules.push({ base, negate, dirOnly, re })
    } catch {
      continue
    }
  }
  return rules
}

function isIgnored(rules: readonly IgnoreRule[], rel: string, isDir: boolean): boolean {
  let ignored = false
  for (const rule of rules) {
    let sub = rel
    if (rule.base) {
      if (!rel.startsWith(rule.base + '/')) continue
      sub = rel.slice(rule.base.length + 1)
    }
    if (rule.dirOnly && !isDir) continue
    if (rule.re.test(sub)) ignored = !rule.negate
  }
  return ignored
}

function readGitignoreFile(absPath: string, base: string): IgnoreRule[] {
  try {
    const st = lstatSync(absPath)
    if (!st.isFile() || st.size > 1024 * 1024) return []
    return parseGitignore(readFileSync(absPath, 'utf8'), base)
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// Repository file enumeration (git ls-files or .gitignore-aware walker)
// ---------------------------------------------------------------------------

interface CandidateFile {
  rel: string
  real: string
  size: number
}

interface Enumeration {
  entries: CandidateFile[]
  truncated: boolean
  source: 'git' | 'walk'
}

function verifyListedFile(
  realRepoDir: string,
  rel: string,
  dirCache: Map<string, boolean>,
): CandidateFile | null {
  const segs = rel.split('/')
  const parentRel = segs.slice(0, -1).join('/')
  let parentOk = dirCache.get(parentRel)
  if (parentOk === undefined) {
    const expected = parentRel ? join(realRepoDir, ...segs.slice(0, -1)) : realRepoDir
    try {
      parentOk = realpathSync(expected) === expected
    } catch {
      parentOk = false
    }
    dirCache.set(parentRel, parentOk)
  }
  if (!parentOk) return null
  const abs = join(realRepoDir, ...segs)
  let st
  try {
    st = lstatSync(abs)
  } catch {
    return null
  }
  if (st.isSymbolicLink()) {
    const real = safeRealPathIfInsideRepo(realRepoDir, abs)
    if (!real) return null
    try {
      const tst = lstatSync(real)
      if (!tst.isFile()) return null
      return { rel, real, size: tst.size }
    } catch {
      return null
    }
  }
  if (!st.isFile()) return null
  return { rel, real: abs, size: st.size }
}

function isListablePath(rel: string, globFilter?: (rel: string) => boolean): boolean {
  if (!rel || rel.includes('\0')) return false
  const segs = rel.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) return false
  if (hasSensitiveSegment(segs) || hasExcludedDirSegment(segs)) return false
  if (globFilter && !globFilter(rel)) return false
  return true
}

function enumerateWithGit(
  realRepoDir: string,
  startSegments: readonly string[],
  limit: number,
  globFilter: ((rel: string) => boolean) | undefined,
  gitPath: string | undefined,
): Enumeration | null {
  const pathspec = startSegments.length ? `:(literal)${startSegments.join('/')}` : '.'
  const res = runIsolatedGit(
    realRepoDir,
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', pathspec],
    { gitPath, maxBuffer: 256 * 1024 * 1024 },
  )
  if (!res.ok) return null
  const seen = new Set<string>()
  const listed: string[] = []
  for (const rel of res.stdout.toString('utf8').split('\0')) {
    if (!rel || seen.has(rel)) continue
    seen.add(rel)
    if (isListablePath(rel, globFilter)) listed.push(rel)
  }
  listed.sort(compareCodePoints)
  const entries: CandidateFile[] = []
  const dirCache = new Map<string, boolean>()
  let truncated = false
  for (const rel of listed) {
    const entry = verifyListedFile(realRepoDir, rel, dirCache)
    if (!entry) continue
    if (entries.length >= limit) {
      truncated = true
      break
    }
    entries.push(entry)
  }
  return { entries, truncated, source: 'git' }
}

function enumerateWithWalker(
  realRepoDir: string,
  startSegments: readonly string[],
  limit: number,
  globFilter: ((rel: string) => boolean) | undefined,
): Enumeration {
  // Root-level rules: .git/info/exclude + ancestor .gitignore files down to the start dir.
  let rules: IgnoreRule[] = readGitignoreFile(join(realRepoDir, '.git', 'info', 'exclude'), '')
  rules = rules.concat(readGitignoreFile(join(realRepoDir, '.gitignore'), ''))
  for (let i = 0; i < startSegments.length; i++) {
    const rel = startSegments.slice(0, i + 1).join('/')
    if (DEFAULT_EXCLUDED_DIRS.has(startSegments[i]) || isIgnored(rules, rel, true)) {
      return { entries: [], truncated: false, source: 'walk' }
    }
    rules = rules.concat(readGitignoreFile(join(realRepoDir, ...startSegments.slice(0, i + 1), '.gitignore'), rel))
  }

  // Collect up to a hard ceiling, then sort globally so the result order (and the subset kept
  // under `limit`) matches the git ls-files path.
  const ceiling = Math.max(limit, MAX_SEARCH_CANDIDATE_FILES) + 1
  const collected: CandidateFile[] = []
  let hitCeiling = false

  const walk = (absDir: string, relDir: string, dirRules: IgnoreRule[]) => {
    if (hitCeiling) return
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => compareCodePoints(a.name, b.name))
    for (const entry of entries) {
      if (hitCeiling) return
      if (isSensitiveSegment(entry.name)) continue
      const absEntry = join(absDir, entry.name)
      const relEntry = relDir ? `${relDir}/${entry.name}` : entry.name

      if (entry.isDirectory()) {
        if (DEFAULT_EXCLUDED_DIRS.has(entry.name)) continue
        if (isIgnored(dirRules, relEntry, true)) continue
        const childRules = dirRules.concat(readGitignoreFile(join(absEntry, '.gitignore'), relEntry))
        walk(absEntry, relEntry, childRules)
        continue
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      if (isIgnored(dirRules, relEntry, false)) continue
      if (globFilter && !globFilter(relEntry)) continue
      let real = absEntry
      let size: number
      if (entry.isSymbolicLink()) {
        // Symlinked directories are not traversed (git semantics); file links must stay inside.
        const resolved = safeRealPathIfInsideRepo(realRepoDir, absEntry)
        if (!resolved) continue
        try {
          const tst = lstatSync(resolved)
          if (!tst.isFile()) continue
          real = resolved
          size = tst.size
        } catch {
          continue
        }
      } else {
        try {
          size = lstatSync(absEntry).size
        } catch {
          continue
        }
      }
      if (collected.length >= ceiling) {
        hitCeiling = true
        return
      }
      collected.push({ rel: relEntry, real, size })
    }
  }

  const startDir = startSegments.length ? join(realRepoDir, ...startSegments) : realRepoDir
  walk(startDir, startSegments.join('/'), rules)
  collected.sort((a, b) => compareCodePoints(a.rel, b.rel))
  const truncated = hitCeiling || collected.length > limit
  return { entries: collected.slice(0, limit), truncated, source: 'walk' }
}

function enumerateRepoFiles(
  realRepoDir: string,
  startSegments: readonly string[],
  limit: number,
  globFilter: ((rel: string) => boolean) | undefined,
  engine: ListEngine | undefined,
  gitPath: string | undefined,
): Enumeration {
  if (engine !== 'walk') {
    const viaGit = enumerateWithGit(realRepoDir, startSegments, limit, globFilter, gitPath)
    if (viaGit) return viaGit
  }
  return enumerateWithWalker(realRepoDir, startSegments, limit, globFilter)
}

/**
 * Lists non-sensitive files. Uses isolated `git ls-files --cached --others --exclude-standard`
 * when the repo root is a git work tree, else a `.gitignore`-aware walker. Always excludes the
 * sensitive blacklist and DEFAULT_EXCLUDED_DIRS; `truncated` is true when `limit` was exceeded.
 */
export function listFiles(repoDir: string, options: ListFilesOptions = {}): ListFilesResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'listFiles', options)
  const limit = positiveIntOr(options.limit, DEFAULT_LIST_FILES_LIMIT, MAX_LIST_FILES_LIMIT)
  const globFilter = compileGlobFilter(options.glob)

  let startSegments: string[] = []
  if (options.subPath !== undefined && options.subPath !== '' && options.subPath !== '.') {
    const segments = parseRelativeSegments(options.subPath, 'listFiles', options, false)
    const realSub = walkAndVerifySegments(realRepoDir, segments, options.subPath, 'listFiles', options)
    const subStat = lstatSync(realSub)
    if (!subStat.isDirectory()) {
      failSecurity(options, 'INVALID_PATH', 'listFiles', options.subPath, 'subPath is not a directory')
    }
    if (realSub !== join(realRepoDir, ...segments)) {
      failSecurity(options, 'INVALID_PATH', 'listFiles', options.subPath, 'subPath must not traverse symbolic links')
    }
    startSegments = segments
  }

  const result = enumerateRepoFiles(realRepoDir, startSegments, limit, globFilter, options.engine, options.gitPath)
  return { files: result.entries.map((e) => e.rel), truncated: result.truncated, source: result.source }
}

export function readFile(
  repoDir: string,
  relPath: string,
  options: ReadFileOptions = {},
): ReadFileResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'readFile', options)
  const segments = parseRelativeSegments(relPath, 'readFile', options, false)
  const realTarget = walkAndVerifySegments(realRepoDir, segments, relPath, 'readFile', options)

  const maxBytes = positiveIntOr(options.maxBytes, MAX_READ_FILE_BYTES, MAX_READ_FILE_BYTES)

  const { rawText, truncated: readTruncated } = readCappedUtf8(
    realTarget,
    maxBytes,
    relPath,
    'readFile',
    options,
  )
  const sanitized = sanitizeDetail(rawText, options.secrets ?? [])
  const finalHead = headUtf8Bytes(Buffer.from(sanitized, 'utf8'), maxBytes)

  return {
    path: segments.join('/'),
    content: finalHead.text,
    bytes: Buffer.byteLength(finalHead.text, 'utf8'),
    truncated: readTruncated || finalHead.truncated,
  }
}

/**
 * True line paging: streams the file, seeks to line `offset` (1-based) and only then applies the
 * `limit` (lines) and the 64 KiB output cap. Lines are split on `\n` (a trailing `\r` is dropped).
 * `truncated` means the window was cut by the byte cap; `eof` means the last line was returned.
 */
export function readFileLines(
  repoDir: string,
  relPath: string,
  options: ReadFileLinesOptions = {},
): ReadFileLinesResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'readFile', options)
  const segments = parseRelativeSegments(relPath, 'readFile', options, false)
  const realTarget = walkAndVerifySegments(realRepoDir, segments, relPath, 'readFile', options)
  const st = lstatSync(realTarget)
  if (!st.isFile()) {
    failSecurity(options, 'INVALID_PATH', 'readFile', relPath, 'Target is not a regular file')
  }
  if (st.size > MAX_READ_SCAN_BYTES) {
    failSecurity(options, 'INVALID_PATH', 'readFile', relPath, 'File exceeds the 128 MiB paging scan limit')
  }

  const maxBytes = positiveIntOr(options.maxBytes, MAX_READ_FILE_BYTES, MAX_READ_FILE_BYTES)
  const startLine =
    typeof options.offset === 'number' && Number.isSafeInteger(options.offset) && options.offset > 0
      ? options.offset
      : 1
  const limit =
    typeof options.limit === 'number' && Number.isSafeInteger(options.limit) && options.limit > 0
      ? options.limit
      : Number.POSITIVE_INFINITY
  const lastWanted = startLine + limit - 1

  const collected: Buffer[] = []
  let collectedBytes = 0
  let endLine = startLine - 1
  let stopCollect = false
  let cutByCap = false
  let lineCut = false

  let lineNo = 1
  let cur: Buffer[] = []
  let curBytes = 0
  let bytesSinceNewline = 0

  const finishLine = () => {
    if (!stopCollect && lineNo >= startLine && lineNo <= lastWanted) {
      let line = Buffer.concat(cur, Math.min(curBytes, maxBytes + 4))
      if (line.length && line[line.length - 1] === 13 && curBytes <= maxBytes + 4) line = line.subarray(0, -1)
      const add = (collected.length ? 1 : 0) + line.length
      if (curBytes <= maxBytes + 4 && collectedBytes + add <= maxBytes) {
        if (collected.length) collected.push(Buffer.from('\n'))
        collected.push(line)
        collectedBytes += add
        endLine = lineNo
      } else if (!collected.length) {
        const head = headUtf8Bytes(line, maxBytes)
        collected.push(Buffer.from(head.text, 'utf8'))
        collectedBytes = Buffer.byteLength(head.text, 'utf8')
        endLine = lineNo
        lineCut = true
        cutByCap = true
        stopCollect = true
      } else {
        cutByCap = true
        stopCollect = true
      }
      if (lineNo >= lastWanted) stopCollect = true
    }
    cur = []
    curBytes = 0
  }

  const fd = openSync(realTarget, 'r')
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024)
    let pos = 0
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, pos)
      if (n <= 0) break
      const view = chunk.subarray(0, n)
      if (pos === 0 && view.subarray(0, Math.min(8192, n)).includes(0)) {
        failSecurity(options, 'INVALID_PATH', 'readFile', relPath, 'Binary files cannot be read as text')
      }
      pos += n
      let s = 0
      for (;;) {
        const nl = view.indexOf(10, s)
        const segEnd = nl === -1 ? n : nl
        const collecting = !stopCollect && lineNo >= startLine && lineNo <= lastWanted
        if (collecting && segEnd > s && curBytes <= maxBytes + 4) {
          cur.push(Buffer.from(view.subarray(s, segEnd)))
        }
        if (collecting) curBytes += segEnd - s
        if (nl === -1) {
          bytesSinceNewline += n - s
          break
        }
        finishLine()
        lineNo++
        bytesSinceNewline = 0
        s = nl + 1
      }
    }
  } finally {
    closeSync(fd)
  }
  let totalLines = lineNo - 1
  if (bytesSinceNewline > 0) {
    finishLine()
    totalLines = lineNo
  }

  const raw = Buffer.concat(collected).toString('utf8')
  const sanitized = sanitizeDetail(raw, options.secrets ?? [])
  const finalHead = headUtf8Bytes(Buffer.from(sanitized, 'utf8'), maxBytes)
  const truncated = cutByCap || finalHead.truncated
  return {
    path: segments.join('/'),
    content: finalHead.text,
    bytes: Buffer.byteLength(finalHead.text, 'utf8'),
    startLine,
    endLine,
    totalLines,
    truncated,
    eof: endLine >= totalLines && !lineCut && !finalHead.truncated,
  }
}

// ---------------------------------------------------------------------------
// Search (ripgrep with safe JS fallback over the same candidate set)
// ---------------------------------------------------------------------------

interface FileHits {
  /** Matched line numbers in ascending order. */
  lines: number[]
  /** Line texts (matches + context) by line number. */
  text: Map<number, string>
}

function escapeRegExp(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
}

function compileJsMatcher(query: string, regex: boolean, caseSensitive: boolean): RegExp {
  const source = regex ? query : escapeRegExp(query)
  const flags = caseSensitive ? '' : 'i'
  try {
    return new RegExp(source, flags + 'u')
  } catch {
    try {
      return new RegExp(source, flags)
    } catch {
      throw new Error('Invalid regex query')
    }
  }
}

function splitLines(buf: Buffer): string[] {
  let text = buf.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const lines = text.split(/\r?\n/)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function isBinaryFile(realPath: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(realPath, 'r')
    const buf = Buffer.allocUnsafe(8192)
    const n = readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, n).includes(0)
  } catch {
    return true
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function jsSearchFile(
  file: CandidateFile,
  matcher: RegExp,
  maxPerFile: number,
  context: number,
): FileHits | null {
  let buf: Buffer
  try {
    buf = readFileSync(file.real)
  } catch {
    return null
  }
  if (buf.subarray(0, Math.min(8192, buf.length)).includes(0)) return null
  const lines = splitLines(buf)
  const hits: FileHits = { lines: [], text: new Map() }
  for (let i = 0; i < lines.length && hits.lines.length < maxPerFile; i++) {
    matcher.lastIndex = 0
    if (!matcher.test(lines[i])) continue
    hits.lines.push(i + 1)
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) {
      hits.text.set(j + 1, lines[j])
    }
  }
  return hits.lines.length ? hits : null
}

function decodeRgText(field: unknown): string | undefined {
  if (!field || typeof field !== 'object') return undefined
  const f = field as { text?: unknown; bytes?: unknown }
  if (typeof f.text === 'string') return f.text
  if (typeof f.bytes === 'string') return Buffer.from(f.bytes, 'base64').toString('utf8')
  return undefined
}

/** Returns per-file hits for one chunk, or null when ripgrep is unusable for this chunk. */
function rgSearchChunk(
  realRepoDir: string,
  chunk: readonly CandidateFile[],
  rgPath: string,
  query: string,
  regex: boolean,
  caseSensitive: boolean,
  maxPerFile: number,
  context: number,
): { hits: Map<string, FileHits>; unavailable: boolean } | null {
  const args = [
    '--json',
    '--no-follow',
    '--no-config',
    '--no-ignore',
    '--hidden',
    '--text',
    '--crlf',
    '--no-messages',
    '--max-count',
    String(maxPerFile),
    caseSensitive ? '--case-sensitive' : '--ignore-case',
  ]
  if (!regex) args.push('--fixed-strings')
  if (context > 0) args.push('--context', String(context))
  args.push('-e', query, '--', ...chunk.map((f) => f.real))
  const res = spawnSync(rgPath, args, {
    cwd: realRepoDir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin', LC_ALL: 'C' },
    timeout: 10_000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code
  if (errCode === 'ENOENT' || errCode === 'EACCES') return { hits: new Map(), unavailable: true }
  if (res.error || (res.status !== 0 && res.status !== 1)) return null
  const hits = new Map<string, FileHits>()
  const stdout = Buffer.isBuffer(res.stdout) ? res.stdout.toString('utf8') : ''
  for (const line of stdout.split('\n')) {
    if (!line) continue
    let msg: { type?: string; data?: Record<string, unknown> }
    try {
      msg = JSON.parse(line)
    } catch {
      return null
    }
    if (msg.type !== 'match' && msg.type !== 'context') continue
    const data = msg.data ?? {}
    const path = decodeRgText(data.path)
    const lineNumber = data.line_number
    const text = decodeRgText(data.lines)
    if (path === undefined || typeof lineNumber !== 'number' || text === undefined) continue
    let fh = hits.get(path)
    if (!fh) {
      fh = { lines: [], text: new Map() }
      hits.set(path, fh)
    }
    let clean = text.replace(/\r?\n$/, '')
    if (lineNumber === 1 && clean.charCodeAt(0) === 0xfeff) clean = clean.slice(1)
    fh.text.set(lineNumber, clean)
    if (msg.type === 'match') fh.lines.push(lineNumber)
  }
  for (const fh of hits.values()) fh.lines.sort((a, b) => a - b)
  return { hits, unavailable: false }
}

/**
 * Searches non-sensitive, non-ignored text files. Candidate files come from the same enumeration
 * as listFiles (git ls-files / .gitignore-aware walker); matching uses `rg --json --no-follow`
 * when available and an equivalent JS matcher otherwise. `truncated` is true whenever candidate
 * enumeration, the match count cap or the output byte cap cut the result.
 */
export function search(
  repoDir: string,
  query: string,
  options: SearchOptions = {},
): SearchResult {
  if (typeof query !== 'string' || !query.length) {
    throw new Error('Search query must be a non-empty string')
  }
  if (query.length > MAX_SEARCH_QUERY_CHARS || query.includes('\0')) {
    throw new Error('Search query is too long or contains NUL bytes')
  }
  const realRepoDir = resolveRealRepoDir(repoDir, 'search', options)
  const maxResults = positiveIntOr(options.maxResults, MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS)
  const maxFileBytes = positiveIntOr(options.maxFileBytes, MAX_SEARCH_FILE_BYTES, MAX_SEARCH_FILE_BYTES)
  const maxTotalBytes = positiveIntOr(options.maxTotalBytes, MAX_SEARCH_TOTAL_BYTES, MAX_SEARCH_TOTAL_BYTES)
  const context =
    typeof options.contextLines === 'number' && Number.isSafeInteger(options.contextLines) && options.contextLines > 0
      ? Math.min(options.contextLines, MAX_SEARCH_CONTEXT_LINES)
      : 0
  const caseSensitive = options.caseSensitive ?? false
  const regex = options.regex === true
  const secrets = options.secrets ?? []
  const globFilter = compileGlobFilter(options.glob)
  // Validate the pattern up front so both engines reject the same malformed queries.
  const matcher = compileJsMatcher(query, regex, caseSensitive)

  let candidates: CandidateFile[]
  let truncated = false
  if (options.subPath !== undefined && options.subPath !== '' && options.subPath !== '.') {
    const segments = parseRelativeSegments(options.subPath, 'search', options, false)
    const realSub = walkAndVerifySegments(realRepoDir, segments, options.subPath, 'search', options)
    const subStat = lstatSync(realSub)
    if (subStat.isFile()) {
      const rel = segments.join('/')
      candidates = !globFilter || globFilter(rel) ? [{ rel, real: realSub, size: subStat.size }] : []
    } else if (subStat.isDirectory()) {
      if (realSub !== join(realRepoDir, ...segments)) {
        failSecurity(options, 'INVALID_PATH', 'search', options.subPath, 'subPath must not traverse symbolic links')
      }
      const en = enumerateRepoFiles(realRepoDir, segments, MAX_SEARCH_CANDIDATE_FILES, globFilter, options.listEngine, options.gitPath)
      candidates = en.entries
      truncated = en.truncated
    } else {
      failSecurity(options, 'INVALID_PATH', 'search', options.subPath, 'subPath is neither a file nor a directory')
    }
  } else {
    const en = enumerateRepoFiles(realRepoDir, [], MAX_SEARCH_CANDIDATE_FILES, globFilter, options.listEngine, options.gitPath)
    candidates = en.entries
    truncated = en.truncated
  }

  let skippedLargeFiles = 0
  const searchable: CandidateFile[] = []
  const seenReal = new Set<string>()
  for (const c of candidates) {
    if (c.size > maxFileBytes) {
      skippedLargeFiles++
      continue
    }
    if (seenReal.has(c.real)) continue
    seenReal.add(c.real)
    searchable.push(c)
  }

  const matches: SearchMatch[] = []
  let totalBytes = 0
  let done = false
  let useRg = options.engine !== 'js'
  let usedJs = !useRg
  const rgPath = options.rgPath ?? 'rg'
  const perFile = maxResults + 1
  // Growing chunks keep early termination cheap while amortizing ripgrep start-up cost on large
  // repositories; each chunk's argv is also bounded in bytes (well below ARG_MAX).
  const MAX_CHUNK_FILES = 4096
  const MAX_CHUNK_ARG_BYTES = 256 * 1024
  let chunkTarget = 512

  const consume = (file: CandidateFile, fh: FileHits) => {
    for (const lineNo of fh.lines) {
      if (done) return
      if (matches.length >= maxResults) {
        truncated = true
        done = true
        return
      }
      const cleanText = sanitizeLine(fh.text.get(lineNo) ?? '', secrets)
      const match: SearchMatch = { path: file.rel, line: lineNo, text: cleanText }
      let entryBytes = Buffer.byteLength(cleanText, 'utf8') + Buffer.byteLength(file.rel, 'utf8')
      if (context > 0) {
        const before: string[] = []
        const after: string[] = []
        for (let l = lineNo - context; l < lineNo; l++) {
          const t = fh.text.get(l)
          if (t !== undefined && l >= 1) before.push(sanitizeLine(t, secrets))
        }
        for (let l = lineNo + 1; l <= lineNo + context; l++) {
          const t = fh.text.get(l)
          if (t !== undefined) after.push(sanitizeLine(t, secrets))
        }
        match.before = before
        match.after = after
        for (const t of [...before, ...after]) entryBytes += Buffer.byteLength(t, 'utf8')
      }
      if (matches.length > 0 && totalBytes + entryBytes > maxTotalBytes) {
        truncated = true
        done = true
        return
      }
      matches.push(match)
      totalBytes += entryBytes
    }
  }

  for (let i = 0; i < searchable.length && !done; ) {
    let end = i
    let argBytes = 0
    while (end < searchable.length && end - i < chunkTarget && argBytes < MAX_CHUNK_ARG_BYTES) {
      argBytes += Buffer.byteLength(searchable[end].real, 'utf8') + 1
      end++
    }
    const chunk = searchable.slice(i, end)
    i = end
    chunkTarget = Math.min(chunkTarget * 2, MAX_CHUNK_FILES)
    let chunkHits: Map<string, FileHits> | null = null
    if (useRg) {
      const res = rgSearchChunk(realRepoDir, chunk, rgPath, query, regex, caseSensitive, perFile, context)
      if (res && res.unavailable) {
        useRg = false
      } else if (res) {
        chunkHits = res.hits
      }
    }
    for (const file of chunk) {
      if (done) break
      let fh: FileHits | null
      if (chunkHits) {
        fh = chunkHits.get(file.real) ?? null
        // Same binary policy as the JS path: NUL within the first 8 KiB ⇒ not text.
        if (fh && isBinaryFile(file.real)) fh = null
      } else {
        usedJs = true
        fh = jsSearchFile(file, matcher, perFile, context)
      }
      if (fh) consume(file, fh)
    }
  }

  return {
    query: sanitizeLine(query, secrets),
    matches,
    truncated,
    engine: usedJs ? 'js' : 'rg',
    filesSearched: searchable.length,
    skippedLargeFiles,
  }
}

// ---------------------------------------------------------------------------
// Controlled initiative docs: docs/initiatives/{slug}/**.md
// ---------------------------------------------------------------------------

function validateSlug(
  slug: string,
  operation: InitiativeFsOperation,
  options?: WriteDocOptions,
): string {
  if (typeof slug !== 'string' || slug.includes('\0')) {
    failSecurity(options, 'INVALID_SLUG', operation, String(slug), 'Slug must be a non-empty string')
  }
  if (slug.includes('/') || slug.includes('\\') || slug.includes('..')) {
    failSecurity(options, 'PATH_TRAVERSAL', operation, slug, 'Slug must not contain path separators or traversal')
  }
  if (!SLUG_RE.test(slug)) {
    failSecurity(
      options,
      'INVALID_SLUG',
      operation,
      slug,
      'Slug must match ^[a-z0-9][a-z0-9-]{0,62}$',
    )
  }
  if (options?.expectedSlug !== undefined && slug !== options.expectedSlug) {
    failSecurity(
      options,
      'CROSS_INITIATIVE_WRITE',
      operation,
      slug,
      `Cross-initiative access denied (expected ${options.expectedSlug})`,
    )
  }
  return slug
}

/**
 * Validates a doc path relative to docs/initiatives/{slug}/: POSIX `/` separators only, no `..`,
 * no absolute path, no empty/`.`/hidden segment, no sensitive segment, depth <= 8, final segment
 * a non-hidden `*.md`. Returns the path segments.
 */
function validateDocRelPath(
  filename: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): string[] {
  if (typeof filename !== 'string' || !filename.trim() || filename.includes('\0')) {
    failSecurity(options, 'INVALID_FILENAME', operation, String(filename), 'Filename is invalid')
  }
  if (filename.includes('..')) {
    failSecurity(options, 'PATH_TRAVERSAL', operation, filename, 'Filename must not contain ..')
  }
  if (filename.startsWith('/') || filename.startsWith('\\') || isAbsolute(filename) || WINDOWS_DRIVE_RE.test(filename)) {
    failSecurity(options, 'PATH_TRAVERSAL', operation, filename, 'Absolute document paths are prohibited')
  }
  if (filename.includes('\\')) {
    failSecurity(options, 'INVALID_FILENAME', operation, filename, 'Use POSIX "/" separators in document paths')
  }
  if (filename.length > 512 || CONTROL_CHARS_RE.test(filename)) {
    failSecurity(options, 'INVALID_FILENAME', operation, filename, 'Document path is too long or contains control characters')
  }
  const segments = filename.split('/')
  if (segments.length > MAX_INITIATIVE_DOC_DEPTH) {
    failSecurity(options, 'INVALID_FILENAME', operation, filename, `Document path exceeds ${MAX_INITIATIVE_DOC_DEPTH} segments`)
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg.trim() !== seg) {
      failSecurity(options, 'INVALID_FILENAME', operation, filename, 'Document path contains an empty or invalid segment')
    }
    if (seg.startsWith('.')) {
      failSecurity(
        options,
        'INVALID_FILENAME',
        operation,
        filename,
        'Only non-hidden .md files are allowed inside docs/initiatives/{slug}/',
      )
    }
    if (isSensitiveSegment(seg)) {
      failSecurity(options, 'SENSITIVE_PATH', operation, filename, 'Sensitive filename is prohibited')
    }
  }
  const name = segments[segments.length - 1]
  if (name === '.md' || !name.endsWith('.md')) {
    failSecurity(
      options,
      'INVALID_FILENAME',
      operation,
      filename,
      'Only non-hidden .md files are allowed inside docs/initiatives/{slug}/',
    )
  }
  return segments
}

function ensureSafeDirectoryChain(
  realRepoDir: string,
  segments: readonly string[],
  createMissing: boolean,
  rawTarget: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): string | null {
  let cur = realRepoDir
  for (const seg of segments) {
    cur = join(cur, seg)
    let st
    try {
      st = lstatSync(cur)
    } catch {
      if (!createMissing) return null
      mkdirSync(cur, { recursive: false, mode: 0o755 })
      st = lstatSync(cur)
    }
    if (st.isSymbolicLink()) {
      failSecurity(
        options,
        'SYMLINK_ESCAPE',
        operation,
        rawTarget,
        `Symbolic link prohibited in controlled initiative path (${seg})`,
      )
    }
    if (!st.isDirectory()) {
      failSecurity(
        options,
        'INVALID_PATH',
        operation,
        rawTarget,
        `Controlled initiative path component is not a directory (${seg})`,
      )
    }
    const realCur = realpathSync(cur)
    if (!isWithinRealRoot(realRepoDir, realCur)) {
      failSecurity(
        options,
        'SYMLINK_ESCAPE',
        operation,
        rawTarget,
        'Controlled initiative directory escapes repository boundary',
      )
    }
  }
  return cur
}

interface DocFileRef {
  rel: string
  abs: string
  size: number
}

/** Safe recursive enumeration of `*.md` regular files (skips symlinks, hidden and sensitive entries). */
function collectDocFiles(slugDir: string): DocFileRef[] {
  const out: DocFileRef[] = []
  const walk = (absDir: string, relDir: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || isSensitiveSegment(entry.name)) continue
      if (entry.isSymbolicLink()) continue
      const abs = join(absDir, entry.name)
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (depth + 1 < MAX_INITIATIVE_DOC_DEPTH) walk(abs, rel, depth + 1)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name === '.md') continue
      try {
        const st = lstatSync(abs)
        if (st.isSymbolicLink() || !st.isFile()) continue
        out.push({ rel, abs, size: st.size })
      } catch {
        continue
      }
    }
  }
  walk(slugDir, '', 0)
  out.sort((a, b) => compareCodePoints(a.rel, b.rel))
  return out
}

/**
 * Writes `docs/initiatives/{slug}/{filename}` atomically (temp file in the target directory +
 * rename). `filename` may be a safe relative sub-path such as `plans/tasks/TASK-001.md`.
 * Enforces 256 KiB per doc and 2 MiB per initiative; all validation happens before any mkdir.
 */
export function writeDoc(
  repoDir: string,
  slug: string,
  filename: string,
  content: string,
  options: WriteDocOptions = {},
): WriteDocResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'writeDoc', options)
  const validSlug = validateSlug(slug, 'writeDoc', options)
  const segments = validateDocRelPath(filename, 'writeDoc', options)
  const relName = segments.join('/')
  const relDisplayPath = `docs/initiatives/${validSlug}/${relName}`

  if (typeof content !== 'string') {
    failSecurity(options, 'INVALID_PATH', 'writeDoc', relDisplayPath, 'Document content must be a string')
  }
  const buf = Buffer.from(content, 'utf8')
  if (buf.length > MAX_INITIATIVE_DOC_BYTES) {
    failSecurity(
      options,
      'DOC_TOO_LARGE',
      'writeDoc',
      relDisplayPath,
      `Document exceeds 256 KiB limit (${buf.length} bytes)`,
    )
  }

  const baseChain = ['docs', 'initiatives', validSlug]
  const dirChain = [...baseChain, ...segments.slice(0, -1)]
  // Validate every existing component (no symlinks, real directories) before creating anything.
  const existingSlugDir = ensureSafeDirectoryChain(realRepoDir, baseChain, false, relDisplayPath, 'writeDoc', options)
  if (existingSlugDir) {
    ensureSafeDirectoryChain(realRepoDir, dirChain, false, relDisplayPath, 'writeDoc', options)
    let total = 0
    for (const doc of collectDocFiles(existingSlugDir)) {
      if (doc.rel !== relName) total += doc.size
    }
    if (total + buf.length > MAX_INITIATIVE_TOTAL_BYTES) {
      failSecurity(
        options,
        'DOC_TOO_LARGE',
        'writeDoc',
        relDisplayPath,
        `Initiative documents would exceed the 2 MiB aggregate limit (${total + buf.length} bytes)`,
      )
    }
  }

  const targetDir = ensureSafeDirectoryChain(realRepoDir, dirChain, true, relDisplayPath, 'writeDoc', options)!
  const targetName = segments[segments.length - 1]
  const targetPath = join(targetDir, targetName)
  try {
    const existingStat = lstatSync(targetPath)
    if (existingStat.isSymbolicLink()) {
      failSecurity(
        options,
        'SYMLINK_ESCAPE',
        'writeDoc',
        relDisplayPath,
        'Refusing to overwrite symbolic link target',
      )
    }
    if (!existingStat.isFile()) {
      failSecurity(
        options,
        'INVALID_PATH',
        'writeDoc',
        relDisplayPath,
        'Target exists and is not a regular file',
      )
    }
  } catch (err) {
    if (err instanceof InitiativeSecurityError) throw err
    // ENOENT is fine for new doc creation
  }

  // Temp file lives in dirname(targetPath) (same filesystem ⇒ atomic rename) and is hidden and
  // not `*.md`, so concurrent listings / bundle hashes never pick it up.
  const tmpPath = join(dirname(targetPath), `.${targetName}.${process.pid}.${randomUUID()}.tmp`)
  let fd: number | undefined
  try {
    fd = openSync(tmpPath, 'wx', 0o644)
    let written = 0
    while (written < buf.length) {
      written += writeSync(fd, buf, written, buf.length - written)
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmpPath, targetPath)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // ignore
      }
    }
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // ignore
    }
  }

  return {
    path: relDisplayPath,
    sha256: computeDocSha256(buf),
    bytes: buf.length,
  }
}

/**
 * Recursively and safely enumerates `*.md` docs under docs/initiatives/{slug}/ (code-point path
 * order; symlinks, hidden and sensitive entries skipped; docs > 256 KiB skipped; stops once the
 * 2 MiB aggregate cap would be exceeded and reports `truncated`).
 */
export function scanInitiativeDocs(
  repoDir: string,
  slug: string,
  options: WriteDocOptions = {},
): InitiativeDocScan {
  const realRepoDir = resolveRealRepoDir(repoDir, 'listDocs', options)
  const validSlug = validateSlug(slug, 'listDocs', options)
  const slugDir = ensureSafeDirectoryChain(
    realRepoDir,
    ['docs', 'initiatives', validSlug],
    false,
    `docs/initiatives/${validSlug}`,
    'listDocs',
    options,
  )
  const scan: InitiativeDocScan = { docs: [], totalBytes: 0, truncated: false, skippedOversize: 0 }
  if (!slugDir) return scan

  for (const ref of collectDocFiles(slugDir)) {
    if (ref.size > MAX_INITIATIVE_DOC_BYTES) {
      scan.skippedOversize++
      continue
    }
    let buf: Buffer
    try {
      buf = readFileSync(ref.abs)
    } catch {
      continue
    }
    if (buf.length > MAX_INITIATIVE_DOC_BYTES) {
      scan.skippedOversize++
      continue
    }
    if (scan.totalBytes + buf.length > MAX_INITIATIVE_TOTAL_BYTES) {
      scan.truncated = true
      break
    }
    scan.totalBytes += buf.length
    scan.docs.push({
      filename: ref.rel,
      path: `docs/initiatives/${validSlug}/${ref.rel}`,
      bytes: buf.length,
      sha256: computeDocSha256(buf),
    })
  }
  return scan
}

/** Backwards-compatible doc listing (see scanInitiativeDocs); `filename` is the relative sub-path. */
export function listInitiativeDocs(
  repoDir: string,
  slug: string,
  options: WriteDocOptions = {},
): InitiativeDocMeta[] {
  return scanInitiativeDocs(repoDir, slug, options).docs
}

export function readInitiativeDoc(
  repoDir: string,
  slug: string,
  filename: string,
  options: WriteDocOptions = {},
): ReadInitiativeDocResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'readDoc', options)
  const validSlug = validateSlug(slug, 'readDoc', options)
  const segments = validateDocRelPath(filename, 'readDoc', options)
  const relName = segments.join('/')
  const relDisplayPath = `docs/initiatives/${validSlug}/${relName}`

  const dir = ensureSafeDirectoryChain(
    realRepoDir,
    ['docs', 'initiatives', validSlug, ...segments.slice(0, -1)],
    false,
    relDisplayPath,
    'readDoc',
    options,
  )
  if (!dir) {
    throw Object.assign(new Error(`Document not found: ${relDisplayPath}`), { code: 'ENOENT' })
  }

  const targetPath = join(dir, segments[segments.length - 1])
  const st = lstatSync(targetPath)
  if (st.isSymbolicLink()) {
    failSecurity(options, 'SYMLINK_ESCAPE', 'readDoc', relDisplayPath, 'Symbolic link document is prohibited')
  }
  if (!st.isFile()) {
    failSecurity(options, 'INVALID_PATH', 'readDoc', relDisplayPath, 'Target is not a regular file')
  }
  if (st.size > MAX_INITIATIVE_DOC_BYTES) {
    failSecurity(
      options,
      'DOC_TOO_LARGE',
      'readDoc',
      relDisplayPath,
      `Document exceeds 256 KiB read cap (${st.size} bytes)`,
    )
  }

  const rawBuf = readFileSync(targetPath)
  const sha256 = computeDocSha256(rawBuf)
  const content = sanitizeDetail(rawBuf.toString('utf8'), options.secrets ?? [])

  return {
    filename: relName,
    path: relDisplayPath,
    content,
    bytes: rawBuf.length,
    sha256,
    truncated: false,
  }
}

/**
 * Pure digest used for plan bundles: entries sorted by code-point path order, joined as
 * `"{path}:{sha256}"` with `"\n"` (no trailing newline), SHA-256 over UTF-8. Byte-identical to
 * `evaluate_plan.py`'s `bundle_sha256` when run with cwd = docs/initiatives/{slug} and target `.`.
 */
export function planBundleDigest(entries: ReadonlyArray<{ path: string; sha256: string }>): string {
  const sorted = [...entries].sort((a, b) => compareCodePoints(a.path, b.path))
  const joined = sorted.map((e) => `${e.path}:${e.sha256}`).join('\n')
  return createHash('sha256').update(Buffer.from(joined, 'utf8')).digest('hex')
}

/**
 * Collects the plan bundle (`plan.md` + `plans/**\/*.md`) of an initiative and computes its
 * `bundle_sha256`. Fail-closed (InitiativeSecurityError) on symlinks, hidden or non-regular `*.md`
 * entries, a non-directory `plans`, docs > 256 KiB or a bundle > 2 MiB, because upstream hashing
 * would then diverge or be unsafe. Missing plan.md ⇒ Error with code ENOENT.
 */
export function computePlanBundle(
  repoDir: string,
  slug: string,
  options: WriteDocOptions = {},
): PlanBundle {
  const realRepoDir = resolveRealRepoDir(repoDir, 'planBundle', options)
  const validSlug = validateSlug(slug, 'planBundle', options)
  const display = `docs/initiatives/${validSlug}`
  const slugDir = ensureSafeDirectoryChain(realRepoDir, ['docs', 'initiatives', validSlug], false, display, 'planBundle', options)
  const missing = () =>
    Object.assign(new Error(`Missing master plan: ${display}/plan.md`), { code: 'ENOENT' })
  if (!slugDir) throw missing()

  const refs: DocFileRef[] = []
  const masterAbs = join(slugDir, 'plan.md')
  let masterSt
  try {
    masterSt = lstatSync(masterAbs)
  } catch {
    throw missing()
  }
  if (masterSt.isSymbolicLink()) {
    failSecurity(options, 'SYMLINK_ESCAPE', 'planBundle', `${display}/plan.md`, 'Symbolic link plan.md is prohibited')
  }
  if (!masterSt.isFile()) {
    failSecurity(options, 'INVALID_PATH', 'planBundle', `${display}/plan.md`, 'plan.md is not a regular file')
  }
  refs.push({ rel: 'plan.md', abs: masterAbs, size: masterSt.size })

  const plansAbs = join(slugDir, 'plans')
  let plansSt
  try {
    plansSt = lstatSync(plansAbs)
  } catch {
    plansSt = undefined
  }
  if (plansSt) {
    if (plansSt.isSymbolicLink()) {
      failSecurity(options, 'SYMLINK_ESCAPE', 'planBundle', `${display}/plans`, 'Symbolic link plans/ is prohibited')
    }
    if (!plansSt.isDirectory()) {
      failSecurity(options, 'INVALID_PATH', 'planBundle', `${display}/plans`, 'plans is not a directory')
    }
    const walk = (absDir: string, relDir: string, depth: number) => {
      const entries = readdirSync(absDir, { withFileTypes: true })
      for (const entry of entries) {
        const abs = join(absDir, entry.name)
        const rel = `${relDir}/${entry.name}`
        const target = `${display}/${rel}`
        if (entry.isSymbolicLink()) {
          failSecurity(options, 'SYMLINK_ESCAPE', 'planBundle', target, 'Symbolic links are prohibited inside plans/')
        }
        if (isSensitiveSegment(entry.name)) {
          failSecurity(options, 'SENSITIVE_PATH', 'planBundle', target, 'Sensitive path is prohibited inside plans/')
        }
        if (entry.isDirectory()) {
          if (depth + 1 >= MAX_INITIATIVE_DOC_DEPTH) {
            failSecurity(options, 'INVALID_PATH', 'planBundle', target, 'plans/ nesting is too deep')
          }
          walk(abs, rel, depth + 1)
          continue
        }
        if (!entry.name.endsWith('.md')) continue
        const segments = rel.split('/')
        if (hasSensitiveSegment(segments)) {
          failSecurity(options, 'SENSITIVE_PATH', 'planBundle', target, 'Sensitive path is prohibited inside plans/')
        }
        if (segments.some((s) => s.startsWith('.'))) {
          failSecurity(options, 'INVALID_FILENAME', 'planBundle', target, 'Hidden Markdown files are prohibited in plan bundles')
        }
        if (!entry.isFile()) {
          failSecurity(options, 'INVALID_PATH', 'planBundle', target, 'Plan bundle entry is not a regular file')
        }
        refs.push({ rel, abs, size: lstatSync(abs).size })
      }
    }
    walk(plansAbs, 'plans', 1)
  }

  const entries: PlanBundleEntry[] = []
  let totalBytes = 0
  for (const ref of refs) {
    const buf = readFileSync(ref.abs)
    if (buf.length > MAX_INITIATIVE_DOC_BYTES) {
      failSecurity(options, 'DOC_TOO_LARGE', 'planBundle', `${display}/${ref.rel}`, 'Plan bundle document exceeds 256 KiB')
    }
    totalBytes += buf.length
    if (totalBytes > MAX_INITIATIVE_TOTAL_BYTES) {
      failSecurity(options, 'DOC_TOO_LARGE', 'planBundle', display, 'Plan bundle exceeds the 2 MiB aggregate limit')
    }
    entries.push({ path: ref.rel, sha256: computeDocSha256(buf), bytes: buf.length })
  }
  entries.sort((a, b) => compareCodePoints(a.path, b.path))
  return { bundleSha256: planBundleDigest(entries), entries, totalBytes }
}

/** `bundle_sha256` of docs/initiatives/{slug}/ (see computePlanBundle). */
export function computePlanBundleSha256(
  repoDir: string,
  slug: string,
  options: WriteDocOptions = {},
): string {
  return computePlanBundle(repoDir, slug, options).bundleSha256
}
