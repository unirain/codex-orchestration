import { sanitizeDetail, sanitizeSummary } from './activity.ts'
import {
  capUtf8,
  hasSensitiveSegment,
  parseRelativeSegments,
  resolveRealRepoDir,
  runIsolatedGit,
  type InitiativeFsCommonOptions,
  type IsolatedGitResult,
} from './initiative-fs.ts'

/**
 * Read-only git baseline for the Design role (`initiative_git_info`).
 *
 * Only four whitelisted operations exist (`head`, `status`, `log`, `show`); there is no code path
 * that can issue a git write. Every invocation runs through `runIsolatedGit` (minimal env,
 * GIT_CONFIG_NOSYSTEM=1, GIT_CONFIG_GLOBAL=/dev/null, core.hooksPath=/dev/null, no optional
 * locks, 10 s timeout). User-supplied refs are validated, never start with `-`, and are resolved
 * to a full commit id before use; paths go through the repository path guard (no traversal, no
 * sensitive paths). All textual output is redacted.
 */

export type GitInfoOp = 'head' | 'status' | 'log' | 'show'
export const GIT_INFO_OPS: readonly GitInfoOp[] = ['head', 'status', 'log', 'show']

export const DEFAULT_GIT_LOG_COUNT = 10
export const MAX_GIT_LOG_COUNT = 50
export const MAX_GIT_SHOW_BYTES = 64 * 1024
export const MAX_GIT_MESSAGE_BYTES = 16 * 1024
export const MAX_GIT_STATUS_ENTRIES = 200
export const MAX_GIT_SHOW_FILES = 500
export const MAX_GIT_REF_CHARS = 200

export type InitiativeGitErrorCode =
  | 'INVALID_ARGUMENT'
  | 'GIT_UNAVAILABLE'
  | 'NOT_A_GIT_REPOSITORY'
  | 'UNKNOWN_REVISION'
  | 'GIT_TIMEOUT'
  | 'GIT_FAILED'

export class InitiativeGitError extends Error {
  readonly code: InitiativeGitErrorCode
  constructor(code: InitiativeGitErrorCode, message: string) {
    super(`${code}: ${message}`)
    this.name = 'InitiativeGitError'
    this.code = code
  }
}

export interface GitInfoOptions extends InitiativeFsCommonOptions {
  /** Revision for log/show (default HEAD). Must not start with '-', contain ':' or '..'. */
  ref?: string
  /** log only: number of commits (1..50, default 10). */
  maxCount?: number
  /** log: limit history to a path; show: include the (64 KiB capped) patch for this path. */
  path?: string
  timeoutMs?: number
  gitPath?: string
}

export interface GitHeadInfo {
  op: 'head'
  head: string | null
  shortHead: string | null
  branch: string | null
  detached: boolean
  subject: string | null
  committedAt: string | null
}

export interface GitStatusEntry {
  status: string
  path: string
  origPath?: string
}

export interface GitStatusInfo {
  op: 'status'
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  dirty: boolean
  counts: { staged: number; unstaged: number; untracked: number; conflicted: number }
  entries: GitStatusEntry[]
  /** Entries whose paths hit the sensitive blacklist (counted, never listed). */
  hiddenSensitive: number
  truncated: boolean
}

export interface GitLogCommit {
  sha: string
  author: string
  date: string
  subject: string
}

export interface GitLogInfo {
  op: 'log'
  ref: string
  commits: GitLogCommit[]
  truncated: boolean
}

export interface GitShowFile {
  path: string
  additions: number | null
  deletions: number | null
  binary: boolean
}

export interface GitShowInfo {
  op: 'show'
  sha: string
  parents: string[]
  author: string
  date: string
  subject: string
  body: string
  files: GitShowFile[]
  hiddenSensitive: number
  patch?: string
  truncated: boolean
}

export type GitInfoResult = GitHeadInfo | GitStatusInfo | GitLogInfo | GitShowInfo

const REF_RE = /^[A-Za-z0-9._/@{}~^+-]+$/
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/

function invalid(message: string): never {
  throw new InitiativeGitError('INVALID_ARGUMENT', message)
}

/** Validates a user-supplied revision string (rejects option injection and blob/range syntax). */
export function validateGitRef(ref: unknown): string {
  if (typeof ref !== 'string') invalid('ref must be a string')
  const value = ref.trim()
  if (!value) invalid('ref must not be empty')
  if (value.length > MAX_GIT_REF_CHARS) invalid('ref is too long')
  if (value.startsWith('-')) invalid('ref must not start with "-"')
  if (value.includes('..')) invalid('ref ranges are not supported')
  if (value.includes(':')) invalid('ref must not address paths or blobs')
  if (!REF_RE.test(value)) invalid('ref contains unsupported characters')
  return value
}

function git(
  realRepoDir: string,
  args: string[],
  options: GitInfoOptions,
  maxBuffer?: number,
): IsolatedGitResult {
  const res = runIsolatedGit(realRepoDir, args, {
    timeoutMs: options.timeoutMs,
    gitPath: options.gitPath,
    maxBuffer,
  })
  if (res.unavailable) throw new InitiativeGitError('GIT_UNAVAILABLE', 'git is not available on the host')
  if (res.timedOut) throw new InitiativeGitError('GIT_TIMEOUT', 'git command timed out')
  return res
}

function ensureRepository(realRepoDir: string, options: GitInfoOptions): void {
  const res = git(realRepoDir, ['rev-parse', '--is-inside-work-tree'], options)
  if (!res.ok || res.stdout.toString('utf8').trim() !== 'true') {
    throw new InitiativeGitError('NOT_A_GIT_REPOSITORY', 'Repository root is not a git work tree')
  }
}

function resolveCommit(realRepoDir: string, ref: string, options: GitInfoOptions): string | null {
  const res = git(realRepoDir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], options)
  const sha = res.stdout.toString('utf8').trim()
  if (!res.ok || !SHA_RE.test(sha)) return null
  return sha
}

function literalPathspec(rawPath: string, options: GitInfoOptions): string {
  const segments = parseRelativeSegments(rawPath, 'gitInfo', options, false)
  return `:(literal)${segments.join('/')}`
}

function single(text: string, secrets: readonly string[]): string {
  return sanitizeSummary(text, secrets)
}

function failed(res: IsolatedGitResult, secrets: readonly string[]): never {
  const detail = sanitizeSummary(res.stderr || `exit ${res.status}`, secrets)
  throw new InitiativeGitError('GIT_FAILED', detail)
}

function headInfo(realRepoDir: string, options: GitInfoOptions, secrets: readonly string[]): GitHeadInfo {
  const head = resolveCommit(realRepoDir, 'HEAD', options)
  const sym = git(realRepoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], options)
  const branch = sym.ok ? sym.stdout.toString('utf8').trim() || null : null
  let subject: string | null = null
  let committedAt: string | null = null
  if (head) {
    const log = git(realRepoDir, ['log', '-1', '--no-color', '--format=%s%x00%cI', head, '--'], options)
    if (log.ok) {
      const [s, d] = log.stdout.toString('utf8').replace(/\n$/, '').split('\0')
      subject = single(s ?? '', secrets)
      committedAt = (d ?? '').trim() || null
    }
  }
  return {
    op: 'head',
    head,
    shortHead: head ? head.slice(0, 12) : null,
    branch: branch ? single(branch, secrets) : null,
    detached: !branch,
    subject,
    committedAt,
  }
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

function statusInfo(realRepoDir: string, options: GitInfoOptions, secrets: readonly string[]): GitStatusInfo {
  const res = git(
    realRepoDir,
    ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=normal', '--no-renames'],
    options,
    16 * 1024 * 1024,
  )
  if (!res.ok && !res.overflow) failed(res, secrets)
  const records = res.stdout.toString('utf8').split('\0')
  const info: GitStatusInfo = {
    op: 'status',
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    dirty: false,
    counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
    entries: [],
    hiddenSensitive: 0,
    truncated: res.overflow,
  }
  for (const rec of records) {
    if (!rec) continue
    if (rec.startsWith('## ')) {
      const header = rec.slice(3)
      const bracket = header.match(/\[(.*)\]\s*$/)
      if (bracket) {
        const ahead = bracket[1].match(/ahead (\d+)/)
        const behind = bracket[1].match(/behind (\d+)/)
        if (ahead) info.ahead = Number(ahead[1])
        if (behind) info.behind = Number(behind[1])
      }
      const names = header.replace(/\s*\[.*\]\s*$/, '')
      if (names.startsWith('No commits yet on ')) {
        info.branch = single(names.slice('No commits yet on '.length), secrets)
      } else if (names.startsWith('HEAD (no branch)')) {
        info.branch = null
      } else {
        const [local, upstream] = names.split('...')
        info.branch = local ? single(local, secrets) : null
        info.upstream = upstream ? single(upstream, secrets) : null
      }
      continue
    }
    if (rec.length < 4) continue
    const code = rec.slice(0, 2)
    const path = rec.slice(3)
    if (code === '!!') continue
    info.dirty = true
    if (code === '??') info.counts.untracked++
    else if (CONFLICT_CODES.has(code)) info.counts.conflicted++
    else {
      if (code[0] !== ' ') info.counts.staged++
      if (code[1] !== ' ') info.counts.unstaged++
    }
    if (hasSensitiveSegment(path.split('/').filter(Boolean))) {
      info.hiddenSensitive++
      continue
    }
    if (info.entries.length >= MAX_GIT_STATUS_ENTRIES) {
      info.truncated = true
      continue
    }
    info.entries.push({ status: code, path: single(path, secrets) })
  }
  return info
}

function logInfo(realRepoDir: string, options: GitInfoOptions, secrets: readonly string[]): GitLogInfo {
  let maxCount = DEFAULT_GIT_LOG_COUNT
  if (options.maxCount !== undefined) {
    if (typeof options.maxCount !== 'number' || !Number.isSafeInteger(options.maxCount) || options.maxCount < 1) {
      invalid('maxCount must be a positive integer')
    }
    if (options.maxCount > MAX_GIT_LOG_COUNT) invalid(`maxCount must be <= ${MAX_GIT_LOG_COUNT}`)
    maxCount = options.maxCount
  }
  const ref = options.ref === undefined ? 'HEAD' : validateGitRef(options.ref)
  const pathspec = options.path === undefined ? undefined : literalPathspec(options.path, options)
  const sha = resolveCommit(realRepoDir, ref, options)
  if (!sha) {
    if (options.ref === undefined) return { op: 'log', ref, commits: [], truncated: false }
    throw new InitiativeGitError('UNKNOWN_REVISION', `Unknown revision: ${single(ref, secrets)}`)
  }
  const args = ['log', '--no-color', `--max-count=${maxCount + 1}`, '--format=%H%x1f%an%x1f%aI%x1f%s%x1e', sha, '--']
  if (pathspec) args.push(pathspec)
  const res = git(realRepoDir, args, options, 4 * 1024 * 1024)
  if (!res.ok) failed(res, secrets)
  const commits: GitLogCommit[] = []
  for (const rec of res.stdout.toString('utf8').split('\x1e')) {
    const trimmed = rec.replace(/^\n+/, '')
    if (!trimmed) continue
    const [h, author, date, subject] = trimmed.split('\x1f')
    if (!h || !SHA_RE.test(h)) continue
    commits.push({ sha: h, author: single(author ?? '', secrets), date: (date ?? '').trim(), subject: single(subject ?? '', secrets) })
  }
  const truncated = commits.length > maxCount
  return { op: 'log', ref: single(ref, secrets), commits: commits.slice(0, maxCount), truncated }
}

function showInfo(realRepoDir: string, options: GitInfoOptions, secrets: readonly string[]): GitShowInfo {
  const ref = options.ref === undefined ? 'HEAD' : validateGitRef(options.ref)
  const pathspec = options.path === undefined ? undefined : literalPathspec(options.path, options)
  const sha = resolveCommit(realRepoDir, ref, options)
  if (!sha) throw new InitiativeGitError('UNKNOWN_REVISION', `Unknown revision: ${single(ref, secrets)}`)

  const meta = git(realRepoDir, ['log', '-1', '--no-color', '--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%b', sha, '--'], options, 4 * 1024 * 1024)
  if (!meta.ok) failed(meta, secrets)
  const [, parentsRaw, author, date, subject, ...bodyParts] = meta.stdout.toString('utf8').split('\0')
  const parents = (parentsRaw ?? '').trim().split(/\s+/).filter((p) => SHA_RE.test(p))
  const bodyCap = capUtf8(sanitizeDetail((bodyParts.join('\0') ?? '').replace(/\n+$/, ''), secrets), MAX_GIT_MESSAGE_BYTES)
  let truncated = bodyCap.truncated

  const base = parents.length ? [parents[0], sha] : ['--root', sha]
  const stat = git(realRepoDir, ['diff-tree', '-r', '-z', '--numstat', '--no-renames', '--no-commit-id', ...base], options, 8 * 1024 * 1024)
  if (!stat.ok && !stat.overflow) failed(stat, secrets)
  if (stat.overflow) truncated = true
  const files: GitShowFile[] = []
  let hiddenSensitive = 0
  for (const rec of stat.stdout.toString('utf8').split('\0')) {
    if (!rec) continue
    const m = rec.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s)
    if (!m) continue
    const path = m[3]
    if (hasSensitiveSegment(path.split('/').filter(Boolean))) {
      hiddenSensitive++
      continue
    }
    if (files.length >= MAX_GIT_SHOW_FILES) {
      truncated = true
      continue
    }
    const binary = m[1] === '-' && m[2] === '-'
    files.push({
      path: single(path, secrets),
      additions: m[1] === '-' ? null : Number(m[1]),
      deletions: m[2] === '-' ? null : Number(m[2]),
      binary,
    })
  }

  const result: GitShowInfo = {
    op: 'show',
    sha,
    parents,
    author: single(author ?? '', secrets),
    date: (date ?? '').trim(),
    subject: single(subject ?? '', secrets),
    body: bodyCap.text,
    files,
    hiddenSensitive,
    truncated,
  }
  if (pathspec) {
    const budget = Math.max(0, MAX_GIT_SHOW_BYTES - Buffer.byteLength(result.body, 'utf8'))
    const patch = git(
      realRepoDir,
      ['diff-tree', '-p', '-r', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-commit-id', ...base, '--', pathspec],
      options,
      MAX_GIT_SHOW_BYTES * 4,
    )
    if (!patch.ok && !patch.overflow) failed(patch, secrets)
    const capped = capUtf8(sanitizeDetail(patch.stdout.toString('utf8'), secrets), budget)
    result.patch = capped.text
    if (capped.truncated || patch.overflow) result.truncated = true
  }
  return result
}

/**
 * Executes one whitelisted read-only git query against the bound repository root.
 * Throws InitiativeGitError for invalid arguments / git failures and InitiativeSecurityError for
 * unsafe paths.
 */
export function gitInfo(repoDir: string, op: GitInfoOp, options: GitInfoOptions = {}): GitInfoResult {
  if (!GIT_INFO_OPS.includes(op)) invalid('op must be one of head, status, log, show')
  if (op !== 'log' && options.maxCount !== undefined) invalid('maxCount is only valid for op=log')
  if ((op === 'head' || op === 'status') && (options.ref !== undefined || options.path !== undefined)) {
    invalid(`ref/path are not valid for op=${op}`)
  }
  const realRepoDir = resolveRealRepoDir(repoDir, 'gitInfo', options)
  const secrets = options.secrets ?? []
  ensureRepository(realRepoDir, options)
  if (op === 'head') return headInfo(realRepoDir, options, secrets)
  if (op === 'status') return statusInfo(realRepoDir, options, secrets)
  if (op === 'log') return logInfo(realRepoDir, options, secrets)
  return showInfo(realRepoDir, options, secrets)
}
