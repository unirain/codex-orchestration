import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { checked, redact, run } from './process.ts'

export const RESEARCH_CONTAINER_REPO_PATH = '/repo'
export const MAX_RESEARCH_COPY_BYTES = 256 * 1024 * 1024 // 256 MiB
export const MAX_RESEARCH_COPY_FILES = 20_000
export const RESEARCH_MEMORY_LIMIT = '1g'
export const DEFAULT_RESEARCH_COMMAND_TIMEOUT_MS = 30_000
export const MAX_RESEARCH_COMMAND_TIMEOUT_MS = 30_000
export const DEFAULT_RESEARCH_LIFETIME_MS = 300_000 // 5 minutes
export const MAX_RESEARCH_LIFETIME_MS = 300_000
export const MAX_RESEARCH_OUTPUT_BYTES = 64 * 1024
export const RESEARCH_LABEL_KIND = 'local.codex-orchestration.kind=research'
export const RESEARCH_STATE_LABEL_KEY = 'local.codex-orchestration.state'

function canonicalStateDir(stateDir: string): string {
  const resolved = resolve(stateDir)
  try {
    return realpathSync(resolved)
  } catch {
    // Walk up to the nearest existing ancestor so symlinked prefixes (e.g. /var -> /private/var on macOS)
    // canonicalize identically before and after stateDir is created.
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

export function researchStateLabel(stateDir: string): string {
  const hash = createHash('sha256').update(canonicalStateDir(stateDir)).digest('hex').slice(0, 24)
  return `${RESEARCH_STATE_LABEL_KEY}=${hash}`
}

const FORBIDDEN_UIDS = new Set(['0', '61000', '61001'])

/**
 * Directories always excluded from the sanitized research copy, even when tracked or
 * when no `.gitignore` exists (aligned with `src/host/initiative-fs.ts`).
 */
const DEFAULT_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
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

const ISOLATED_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.excludesFile=/dev/null',
  '-c', 'core.attributesFile=/dev/null',
  '-c', 'core.quotePath=false',
  '-c', 'color.ui=false',
]

export type ResearchContainerErrorCode =
  | 'DOCKER_UNAVAILABLE'
  | 'COPY_SIZE_LIMIT_EXCEEDED'
  | 'COPY_FILE_LIMIT_EXCEEDED'
  | 'INVALID_REPO_DIR'
  | 'INVALID_IMAGE'
  | 'INVALID_UID'
  | 'CONTAINER_LIFETIME_EXCEEDED'
  | 'CONTAINER_CLOSED'
  | 'CONTAINER_START_FAILED'

const DEGRADABLE_CODES: ReadonlySet<ResearchContainerErrorCode> = new Set([
  'DOCKER_UNAVAILABLE',
  'COPY_SIZE_LIMIT_EXCEEDED',
  'COPY_FILE_LIMIT_EXCEEDED',
])

export class ResearchContainerError extends Error {
  readonly code: ResearchContainerErrorCode
  readonly degradable: boolean
  readonly details?: Record<string, unknown>

  constructor(
    code: ResearchContainerErrorCode,
    message: string,
    options?: { degradable?: boolean; details?: Record<string, unknown> },
  ) {
    super(`${code}: ${message}`)
    this.name = 'ResearchContainerError'
    this.code = code
    this.degradable = options?.degradable ?? DEGRADABLE_CODES.has(code)
    this.details = options?.details
  }
}

export function isDegradableResearchError(error: unknown): error is ResearchContainerError {
  return error instanceof ResearchContainerError && error.degradable
}

export interface SanitizedCopyOptions {
  repoDir: string
  tempBaseDir: string
  /** Optional byte limit (clamped to <= 256 MiB). */
  maxCopyBytes?: number
  /** Optional file count limit (clamped to <= 20,000). */
  maxCopyFiles?: number
  gitPath?: string
  engine?: 'auto' | 'git' | 'walk'
}

export interface SanitizedCopyResult {
  /** Private `0700` host parent directory owned by the operator UID. */
  parentDir: string
  /** Inner readable sanitized repo directory mounted read-only at `/repo`. */
  repoCopyDir: string
  copiedFiles: number
  copiedBytes: number
  skippedSensitive: number
  skippedSymlinks: number
  source: 'git' | 'walk'
  cleanup: () => void
}

export interface ResearchContainerOptions {
  repoDir: string
  stateDir: string
  image: string
  /** Override base directory for temporary sanitized copies (default `<stateDir>/research-tmp`). */
  tempBaseDir?: string
  /** Optional identifier used in container name & label. */
  runId?: string
  /** Docker binary override (for offline tests). */
  docker?: string
  /** Git binary override (for tests). */
  gitPath?: string
  /** Copy enumeration strategy override (`'auto' | 'git' | 'walk'`). */
  listEngine?: 'auto' | 'git' | 'walk'
  /** Optional copy cap overrides (clamped to <= 256 MiB / <= 20,000 files). */
  maxCopyBytes?: number
  maxCopyFiles?: number
  /** Total container lifetime in ms (default & hard cap 5 minutes = 300_000 ms). */
  lifetimeMs?: number
  /** Default per-command timeout in ms (default & hard cap 30 seconds = 30_000 ms). */
  commandTimeoutMs?: number
  /** Optional session-level abort signal that tears down the entire container when aborted. */
  sessionSignal?: AbortSignal
  /** Extra secret literals to redact from command outputs. */
  secrets?: readonly string[]
}

export interface ResearchExecOptions {
  /** Per-command timeout in ms (clamped to <= 30s and remaining container lifetime). */
  timeoutMs?: number
  signal?: AbortSignal
}

export interface ResearchExecResult {
  code: number | null
  output: string
  truncated: boolean
  timedOut: boolean
  durationMs: number
}

export interface ResearchContainer {
  readonly containerName: string
  readonly imageId: string
  readonly repoMountPath: string
  /** Host path of the private temporary copy root (immediately removed on `close()`). */
  readonly tempRootDir: string
  readonly copiedFiles: number
  readonly copiedBytes: number
  readonly deadlineAt: number
  readonly closed: boolean
  exec(command: string, options?: ResearchExecOptions): Promise<ResearchExecResult>
  close(): Promise<void>
}

// ---------------------------------------------------------------------------
// Path hygiene, sensitive blacklist, and .gitignore matcher
// ---------------------------------------------------------------------------

/** Sensitive blacklist (always physically stripped): .git, .env*, *.pem, *.key, id_rsa*, *credentials*. */
function isSensitiveSegment(segment: string): boolean {
  const lower = segment.trim().toLowerCase()
  if (!lower) return false
  if (lower === '.git') return true
  if (lower.startsWith('.env')) return true
  if (lower.endsWith('.pem') || lower.endsWith('.key')) return true
  if (lower.startsWith('id_rsa')) return true
  if (lower.includes('credentials')) return true
  return false
}

function hasSensitiveSegment(segments: readonly string[]): boolean {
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

function compareCodePoints(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

function escapeRegExpChar(c: string): string {
  return /[\\^$.*+?()[\]{}|/]/.test(c) ? '\\' + c : c
}

function globBodyToRegex(p: string): string {
  let out = ''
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
    out += escapeRegExpChar(c)
  }
  return out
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
    try {
      const source = globBodyToRegex(body)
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

function safeRealFileInsideRepo(realRepoDir: string, absPath: string): string | null {
  try {
    const real = realpathSync(absPath)
    if (!isWithinRealRoot(realRepoDir, real)) return null
    const rel = relative(realRepoDir, real)
    if (!rel || isAbsolute(rel)) return null
    const segs = rel.split(sep).filter(Boolean)
    if (segs.some((s) => s === '..') || hasSensitiveSegment(segs)) return null
    const st = lstatSync(real)
    if (!st.isFile()) return null
    return real
  } catch {
    return null
  }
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

function runHeadCapped(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeoutMs: number; outputLimit: number; signal?: AbortSignal },
): Promise<{ code: number | null; output: string; truncated: boolean; timedOut: boolean; aborted: boolean }> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (options.signal?.aborted) {
      resolvePromise({ code: null, output: '', truncated: false, timedOut: true, aborted: true })
      return
    }
    const proc = spawn(command, args, { env: options.env, detached: true, stdio: 'pipe' })
    const limit = Math.max(1024, options.outputLimit)
    const chunks: Buffer[] = []
    let collected = 0
    let truncated = false
    let timedOut = false
    let aborted = false
    const killTree = () => {
      if (proc.pid) {
        try {
          process.kill(-proc.pid, 'SIGKILL')
        } catch {
          /* already exited */
        }
      }
    }
    const append = (chunk: Buffer) => {
      if (collected >= limit) {
        truncated = true
        return
      }
      const remaining = limit - collected
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining))
        collected = limit
        truncated = true
      } else {
        chunks.push(chunk)
        collected += chunk.length
      }
    }
    proc.stdout.on('data', append)
    proc.stderr.on('data', append)
    proc.stdin.on('error', () => {})
    proc.stdin.end()
    const onAbort = () => {
      aborted = true
      timedOut = true
      killTree()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, options.timeoutMs)
    const cleanup = () => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
    proc.once('error', (error) => {
      cleanup()
      rejectPromise(error)
    })
    proc.once('close', (code) => {
      cleanup()
      const output = Buffer.concat(chunks, collected).toString('utf8').trimEnd()
      resolvePromise({ code: timedOut || aborted ? null : code, output, truncated, timedOut, aborted })
    })
  })
}

function capUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return { text, truncated: false }
  let end = Math.max(0, maxBytes)
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  if (end > 0) {
    let lead = end - 1
    while (lead >= 0 && (buf[lead] & 0xc0) === 0x80) lead--
    if (lead >= 0) {
      const b = buf[lead]
      let charLen = 1
      if ((b & 0xe0) === 0xc0) charLen = 2
      else if ((b & 0xf0) === 0xe0) charLen = 3
      else if ((b & 0xf8) === 0xf0) charLen = 4
      if (lead + charLen > end) end = lead
    }
  }
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true }
}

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

function isolatedGitEnv(realRepoDir: string): Record<string, string> {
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
    GIT_CEILING_DIRECTORIES: dirname(realRepoDir),
  }
}

function listWithGit(realRepoDir: string, gitPath?: string): string[] | null {
  const res = spawnSync(
    gitPath ?? 'git',
    [...ISOLATED_GIT_CONFIG, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'],
    {
      cwd: realRepoDir,
      env: isolatedGitEnv(realRepoDir),
      timeout: 15_000,
      killSignal: 'SIGKILL',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  if (res.error || res.status !== 0 || !Buffer.isBuffer(res.stdout)) return null
  const seen = new Set<string>()
  const out: string[] = []
  for (const rel of res.stdout.toString('utf8').split('\0')) {
    if (!rel || seen.has(rel)) continue
    seen.add(rel)
    out.push(rel)
  }
  out.sort(compareCodePoints)
  return out
}

// ---------------------------------------------------------------------------
// Sanitized copy builder (SEC-003)
// ---------------------------------------------------------------------------

/**
 * Builds a clean sanitized read-only copy of `repoDir` under a private `0700` host parent directory.
 * Honors `.gitignore` (excluding `node_modules/` and build caches), physically strips `.git/`,
 * `.env*`, `*.pem`, `*.key`, `id_rsa*`, `*credentials*`, and escaping/sensitive symlinks, and
 * enforces the 256 MiB / 20,000 file copy caps.
 */
export function buildSanitizedResearchCopy(options: SanitizedCopyOptions): SanitizedCopyResult {
  if (typeof options.repoDir !== 'string' || !options.repoDir.trim() || options.repoDir.includes('\0')) {
    throw new ResearchContainerError('INVALID_REPO_DIR', 'Repository directory path is invalid', {
      degradable: false,
    })
  }
  let realRepoDir: string
  try {
    const st = lstatSync(options.repoDir)
    if (!st.isDirectory()) {
      throw new ResearchContainerError('INVALID_REPO_DIR', 'Repository path is not a directory', {
        degradable: false,
      })
    }
    realRepoDir = realpathSync(options.repoDir)
  } catch (err) {
    if (err instanceof ResearchContainerError) throw err
    throw new ResearchContainerError('INVALID_REPO_DIR', 'Repository directory does not exist', {
      degradable: false,
    })
  }

  const maxCopyBytes =
    typeof options.maxCopyBytes === 'number' && Number.isFinite(options.maxCopyBytes) && options.maxCopyBytes > 0
      ? Math.min(Math.floor(options.maxCopyBytes), MAX_RESEARCH_COPY_BYTES)
      : MAX_RESEARCH_COPY_BYTES
  const maxCopyFiles =
    typeof options.maxCopyFiles === 'number' && Number.isSafeInteger(options.maxCopyFiles) && options.maxCopyFiles > 0
      ? Math.min(options.maxCopyFiles, MAX_RESEARCH_COPY_FILES)
      : MAX_RESEARCH_COPY_FILES

  const baseDir = resolve(options.tempBaseDir)
  mkdirSync(baseDir, { recursive: true, mode: 0o700 })
  const parentDir = mkdtempSync(join(baseDir, 'research-'))
  chmodSync(parentDir, 0o700)
  // Inner mount directory is 0o755 (files 0o644) beneath a 0o700 host parent dir so both
  // operator-UID Linux containers and macOS Docker Desktop never hit EACCES (plan.md Condition 4).
  const repoCopyDir = join(parentDir, 'repo')
  mkdirSync(repoCopyDir, { mode: 0o755 })

  let copiedFiles = 0
  let copiedBytes = 0
  let skippedSensitive = 0
  let skippedSymlinks = 0
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    forceRemoveDir(parentDir)
  }

  const copyOne = (rel: string, realSrc: string, size: number) => {
    if (copiedFiles + 1 > maxCopyFiles) {
      throw new ResearchContainerError(
        'COPY_FILE_LIMIT_EXCEEDED',
        `Sanitized repository copy exceeded ${maxCopyFiles} file cap`,
        { degradable: true, details: { maxCopyFiles, copiedFiles } },
      )
    }
    if (copiedBytes + size > maxCopyBytes) {
      throw new ResearchContainerError(
        'COPY_SIZE_LIMIT_EXCEEDED',
        `Sanitized repository copy exceeded ${maxCopyBytes} byte cap`,
        { degradable: true, details: { maxCopyBytes, copiedBytes, nextFileBytes: size } },
      )
    }
    const segs = rel.split('/')
    const destPath = join(repoCopyDir, ...segs)
    const destParent = dirname(destPath)
    mkdirSync(destParent, { recursive: true, mode: 0o755 })
    copyFileSync(realSrc, destPath)
    chmodSync(destPath, 0o644)
    copiedFiles++
    copiedBytes += size
  }

  try {
    const gitListed = options.engine === 'walk' ? null : listWithGit(realRepoDir, options.gitPath)
    if (gitListed !== null) {
      const safeDirCache = new Map<string, boolean>()
      const verifyParentChain = (parentSegs: readonly string[]): boolean => {
        const key = parentSegs.join('/')
        const cached = safeDirCache.get(key)
        if (cached !== undefined) return cached
        let cur = realRepoDir
        for (const seg of parentSegs) {
          cur = join(cur, seg)
          try {
            const st = lstatSync(cur)
            if (st.isSymbolicLink() || !st.isDirectory()) {
              safeDirCache.set(key, false)
              return false
            }
          } catch {
            safeDirCache.set(key, false)
            return false
          }
        }
        safeDirCache.set(key, true)
        return true
      }

      for (const rel of gitListed) {
        if (!rel || rel.includes('\0')) continue
        const segs = rel.split('/')
        if (segs.some((s) => !s || s === '.' || s === '..')) continue
        if (hasSensitiveSegment(segs)) {
          skippedSensitive++
          continue
        }
        if (hasExcludedDirSegment(segs)) continue
        if (!verifyParentChain(segs.slice(0, -1))) {
          skippedSymlinks++
          continue
        }
        const abs = join(realRepoDir, ...segs)
        let st
        try {
          st = lstatSync(abs)
        } catch {
          continue
        }
        if (st.isSymbolicLink()) {
          const safeTarget = safeRealFileInsideRepo(realRepoDir, abs)
          if (!safeTarget) {
            skippedSymlinks++
            continue
          }
          const targetStat = lstatSync(safeTarget)
          copyOne(rel, safeTarget, targetStat.size)
          continue
        }
        if (!st.isFile()) continue
        copyOne(rel, abs, st.size)
      }
      return {
        parentDir,
        repoCopyDir,
        copiedFiles,
        copiedBytes,
        skippedSensitive,
        skippedSymlinks,
        source: 'git',
        cleanup,
      }
    }

    // Fallback: .gitignore-aware recursive walk (used for non-git repos or engine: 'walk')
    const rootRules: IgnoreRule[] = [
      ...readGitignoreFile(join(realRepoDir, '.git', 'info', 'exclude'), ''),
      ...readGitignoreFile(join(realRepoDir, '.gitignore'), ''),
    ]
    const walk = (absDir: string, relDir: string, dirRules: IgnoreRule[]) => {
      let entries
      try {
        entries = readdirSync(absDir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => compareCodePoints(a.name, b.name))
      for (const entry of entries) {
        if (isSensitiveSegment(entry.name)) {
          skippedSensitive++
          continue
        }
        const absEntry = join(absDir, entry.name)
        const relEntry = relDir ? `${relDir}/${entry.name}` : entry.name

        if (entry.isSymbolicLink()) {
          if (isIgnored(dirRules, relEntry, false)) continue
          const safeTarget = safeRealFileInsideRepo(realRepoDir, absEntry)
          if (!safeTarget) {
            skippedSymlinks++
            continue
          }
          const targetStat = lstatSync(safeTarget)
          copyOne(relEntry, safeTarget, targetStat.size)
          continue
        }
        if (entry.isDirectory()) {
          if (DEFAULT_EXCLUDED_DIRS.has(entry.name)) continue
          if (isIgnored(dirRules, relEntry, true)) continue
          const childRules = dirRules.concat(readGitignoreFile(join(absEntry, '.gitignore'), relEntry))
          walk(absEntry, relEntry, childRules)
          continue
        }
        if (!entry.isFile()) continue
        if (isIgnored(dirRules, relEntry, false)) continue
        let st
        try {
          st = lstatSync(absEntry)
        } catch {
          continue
        }
        copyOne(relEntry, absEntry, st.size)
      }
    }
    walk(realRepoDir, '', rootRules)
    return {
      parentDir,
      repoCopyDir,
      copiedFiles,
      copiedBytes,
      skippedSensitive,
      skippedSymlinks,
      source: 'walk',
      cleanup,
    }
  } catch (err) {
    cleanup()
    throw err
  }
}

// ---------------------------------------------------------------------------
// Read-only zero-network zero-credential Research container (FR-014, SEC-003)
// ---------------------------------------------------------------------------

function validateImageRef(image: string): void {
  if (
    !image ||
    typeof image !== 'string' ||
    image.startsWith('-') ||
    /[\s\0\r\n]/.test(image) ||
    (!/(?:@sha256:|^sha256:)[a-f0-9]{64}$/.test(image) &&
      (!image.split('/').at(-1)?.includes(':') || image.endsWith(':latest')))
  ) {
    throw new ResearchContainerError(
      'INVALID_IMAGE',
      'Research container requires a fixed immutable image tag or digest',
      { degradable: false },
    )
  }
}

function resolveOperatorIdentity(): { uid: string; gid: string } {
  const uid = String(process.getuid?.() ?? 0)
  const gid = String(process.getgid?.() ?? 0)
  if (FORBIDDEN_UIDS.has(uid)) {
    throw new ResearchContainerError(
      'INVALID_UID',
      'Research container requires a dedicated non-root operator UID',
      { degradable: false },
    )
  }
  return { uid, gid }
}

/**
 * Opens a short-lived, zero-network (`--network=none`), `--read-only`, zero-credential
 * research command container mounting a sanitized repository copy at `/repo`.
 *
 * Throws degradable `ResearchContainerError` (`DOCKER_UNAVAILABLE`, `COPY_SIZE_LIMIT_EXCEEDED`,
 * `COPY_FILE_LIMIT_EXCEEDED`) so `Researcher` degrades cleanly to host read-only mode.
 */
export async function openResearchContainer(
  options: ResearchContainerOptions,
): Promise<ResearchContainer> {
  validateImageRef(options.image)
  const { uid, gid } = resolveOperatorIdentity()

  const bin = options.docker ?? 'docker'
  const env = dockerClientEnv()
  const lifetimeMs =
    typeof options.lifetimeMs === 'number' && Number.isFinite(options.lifetimeMs) && options.lifetimeMs > 0
      ? Math.min(Math.floor(options.lifetimeMs), MAX_RESEARCH_LIFETIME_MS)
      : DEFAULT_RESEARCH_LIFETIME_MS
  const defaultCommandTimeoutMs =
    typeof options.commandTimeoutMs === 'number' &&
    Number.isFinite(options.commandTimeoutMs) &&
    options.commandTimeoutMs > 0
      ? Math.min(Math.floor(options.commandTimeoutMs), MAX_RESEARCH_COMMAND_TIMEOUT_MS)
      : DEFAULT_RESEARCH_COMMAND_TIMEOUT_MS

  // 1. Check Docker daemon availability BEFORE copying the repo (fast degradable exit).
  try {
    const probe = await run(bin, ['version', '--format', '{{.Server.Version}}'], {
      env,
      timeoutMs: 5000,
    })
    if (probe.code !== 0) {
      throw new ResearchContainerError(
        'DOCKER_UNAVAILABLE',
        `Docker daemon is unavailable: ${redact(probe.output) || 'non-zero exit'}`,
        { degradable: true },
      )
    }
  } catch (err) {
    if (err instanceof ResearchContainerError) throw err
    throw new ResearchContainerError(
      'DOCKER_UNAVAILABLE',
      `Docker binary or daemon is unavailable: ${redact(err instanceof Error ? err.message : String(err))}`,
      { degradable: true },
    )
  }

  // 2. Inspect immutable local image (no network pull).
  let imageInfo: { Os?: string; Id?: string; Config?: { Volumes?: Record<string, unknown> | null } }
  try {
    const raw = await checked(bin, ['image', 'inspect', '--format', '{{json .}}', options.image], {
      env,
      timeoutMs: 10_000,
    })
    imageInfo = JSON.parse(raw)
  } catch (err) {
    throw new ResearchContainerError(
      'DOCKER_UNAVAILABLE',
      `Local research container image unavailable: ${redact(err instanceof Error ? err.message : String(err))}`,
      { degradable: true },
    )
  }
  if (
    imageInfo.Os !== 'linux' ||
    typeof imageInfo.Id !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(imageInfo.Id) ||
    Object.keys(imageInfo.Config?.Volumes ?? {}).length > 0
  ) {
    throw new ResearchContainerError(
      'INVALID_IMAGE',
      'Research container requires a local immutable Linux image without implicit volumes',
      { degradable: false },
    )
  }

  // 3. Build sanitized repository copy under private 0700 temp parent directory.
  const tempBaseDir = options.tempBaseDir
    ? resolve(options.tempBaseDir)
    : join(resolve(options.stateDir), 'research-tmp')
  const copy = buildSanitizedResearchCopy({
    repoDir: options.repoDir,
    tempBaseDir,
    maxCopyBytes: options.maxCopyBytes,
    maxCopyFiles: options.maxCopyFiles,
    gitPath: options.gitPath,
    engine: options.listEngine,
  })

  const realRepoCopyDir = realpathSync(copy.repoCopyDir)
  if (realRepoCopyDir.includes(',')) {
    copy.cleanup()
    throw new ResearchContainerError(
      'CONTAINER_START_FAILED',
      'Sanitized copy path contains a comma incompatible with Docker --mount',
      { degradable: false },
    )
  }

  const runSeed = options.runId ?? randomUUID()
  const canonicalDir = canonicalStateDir(options.stateDir)
  const stateLabel = researchStateLabel(options.stateDir)
  const runTag = createHash('sha256').update(`${canonicalDir}\0${runSeed}`).digest('hex').slice(0, 24)
  const containerName = `orch-research-${runTag}`
  const lifetimeSeconds = Math.max(1, Math.ceil(lifetimeMs / 1000))

  const removeContainer = async () => {
    const res = await run(bin, ['rm', '-f', containerName], { env, timeoutMs: 10_000 }).catch(() => null)
    if (res && res.code !== 0 && !/no such container|no such object/i.test(res.output)) {
      // Best-effort second attempt by label-checked inspect if needed; never leave temp dir behind.
      await run(bin, ['container', 'rm', '-f', containerName], { env, timeoutMs: 10_000 }).catch(() => {})
    }
  }

  try {
    await checked(
      bin,
      [
        'run',
        '-d',
        '--pull=never',
        '--name',
        containerName,
        '--read-only',
        '--network=none',
        `--memory=${RESEARCH_MEMORY_LIMIT}`,
        '--security-opt',
        'no-new-privileges',
        '--cap-drop',
        'ALL',
        '--pids-limit',
        '200',
        '--log-opt',
        'max-size=1m',
        '--log-opt',
        'max-file=2',
        '--label',
        RESEARCH_LABEL_KIND,
        '--label',
        stateLabel,
        '--label',
        `local.codex-orchestration.research=${runTag}`,
        '--user',
        `${uid}:${gid}`,
        '--tmpfs',
        '/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777',
        '--mount',
        `type=bind,src=${realRepoCopyDir},dst=${RESEARCH_CONTAINER_REPO_PATH},readonly`,
        '-w',
        RESEARCH_CONTAINER_REPO_PATH,
        '-e',
        'PATH=/usr/local/bin:/usr/bin:/bin',
        '-e',
        'HOME=/tmp',
        '-e',
        'LANG=C',
        '-e',
        'LC_ALL=C',
        '--entrypoint',
        'sleep',
        imageInfo.Id,
        String(lifetimeSeconds),
      ],
      { env, timeoutMs: 20_000 },
    )
  } catch (err) {
    try {
      await removeContainer()
    } finally {
      copy.cleanup()
    }
    throw new ResearchContainerError(
      'CONTAINER_START_FAILED',
      `Failed to start research container: ${redact(err instanceof Error ? err.message : String(err))}`,
      { degradable: false },
    )
  }

  const deadlineAt = Date.now() + lifetimeMs
  let isClosed = false
  let lifetimeExpired = false
  let closingPromise: Promise<void> | undefined
  const extraSecrets = (options.secrets ?? []).filter((s) => typeof s === 'string' && s.length > 0)

  const redactOutput = (raw: string): { text: string; truncated: boolean } => {
    let cleaned = redact(raw)
    for (const secret of extraSecrets) {
      cleaned = cleaned.replaceAll(secret, '[redacted]')
    }
    return capUtf8(cleaned, MAX_RESEARCH_OUTPUT_BYTES)
  }

  const onSessionAbort = () => {
    void close()
  }

  const close = (): Promise<void> => {
    if (closingPromise) return closingPromise
    isClosed = true
    clearTimeout(lifetimeTimer)
    options.sessionSignal?.removeEventListener('abort', onSessionAbort)
    closingPromise = (async () => {
      try {
        await removeContainer()
      } finally {
        copy.cleanup()
      }
    })()
    return closingPromise
  }

  if (options.sessionSignal?.aborted) {
    await close()
    throw new ResearchContainerError('CONTAINER_CLOSED', 'Research session aborted before start', {
      degradable: false,
    })
  }
  options.sessionSignal?.addEventListener('abort', onSessionAbort, { once: true })

  const lifetimeTimer = setTimeout(() => {
    lifetimeExpired = true
    void close()
  }, lifetimeMs)
  lifetimeTimer.unref?.()

  return {
    containerName,
    imageId: imageInfo.Id,
    repoMountPath: RESEARCH_CONTAINER_REPO_PATH,
    tempRootDir: copy.parentDir,
    copiedFiles: copy.copiedFiles,
    copiedBytes: copy.copiedBytes,
    deadlineAt,
    get closed() {
      return isClosed
    },
    exec: async (command: string, execOpts?: ResearchExecOptions): Promise<ResearchExecResult> => {
      if (typeof command !== 'string' || !command.trim() || command.includes('\0')) {
        throw new Error('Research command must be a non-empty string without NUL bytes')
      }
      if (lifetimeExpired || Date.now() >= deadlineAt) {
        lifetimeExpired = true
        await close()
        throw new ResearchContainerError(
          'CONTAINER_LIFETIME_EXCEEDED',
          'Research container exceeded its maximum 5-minute lifetime',
          { degradable: false },
        )
      }
      if (isClosed) {
        throw new ResearchContainerError('CONTAINER_CLOSED', 'Research container is already closed', {
          degradable: false,
        })
      }
      const remaining = deadlineAt - Date.now()
      execOpts?.signal?.throwIfAborted()

      const requested =
        typeof execOpts?.timeoutMs === 'number' && Number.isFinite(execOpts.timeoutMs) && execOpts.timeoutMs > 0
          ? Math.floor(execOpts.timeoutMs)
          : defaultCommandTimeoutMs
      const effectiveTimeoutMs = Math.max(50, Math.min(requested, MAX_RESEARCH_COMMAND_TIMEOUT_MS, remaining))
      const containerTimeoutSec = (effectiveTimeoutMs / 1000).toFixed(3)

      const startedAt = Date.now()
      const wrapper =
        'if command -v timeout >/dev/null 2>&1; then exec timeout -k 1 "$1" /bin/sh -c "$2"; else exec /bin/sh -c "$2"; fi'
      const execArgs = [
        'exec',
        '--user',
        `${uid}:${gid}`,
        '-w',
        RESEARCH_CONTAINER_REPO_PATH,
        containerName,
        '/bin/sh',
        '-c',
        wrapper,
        'research',
        containerTimeoutSec,
        command,
      ]

      // Per-command signal ONLY terminates this single `docker exec` child process;
      // it MUST NEVER close or destroy the Research container (session lifetime handles teardown).
      const res = await runHeadCapped(bin, execArgs, {
        env,
        timeoutMs: effectiveTimeoutMs + 1000,
        outputLimit: MAX_RESEARCH_OUTPUT_BYTES + 1024,
        signal: execOpts?.signal,
      })
      const durationMs = Date.now() - startedAt
      const timedOut =
        res.timedOut ||
        res.aborted ||
        res.code === 124 ||
        (res.code === 137 && durationMs >= effectiveTimeoutMs - 50)
      const capped = redactOutput(res.output)
      return {
        code: timedOut ? null : res.code,
        output: capped.text,
        truncated: res.truncated || capped.truncated,
        timedOut,
        durationMs,
      }
    },
    close,
  }
}

/**
 * Startup/orphan cleanup hook: destroys leftover containers labeled as research containers
 * (scoped to `stateDir` whenever provided) and removes stale `research-*` temporary copies
 * under `<stateDir>/research-tmp`.
 */
export async function reapResearchContainers(
  options: { stateDir?: string; tempBaseDir?: string; docker?: string } = {},
): Promise<{ containersRemoved: number; tempDirsRemoved: number }> {
  const bin = options.docker ?? 'docker'
  const env = dockerClientEnv()
  let containersRemoved = 0
  let tempDirsRemoved = 0

  const filters = ['--filter', `label=${RESEARCH_LABEL_KIND}`]
  if (options.stateDir) {
    filters.push('--filter', `label=${researchStateLabel(options.stateDir)}`)
  }
  const listed = await run(
    bin,
    ['ps', '-aq', ...filters],
    { env, timeoutMs: 10_000 },
  ).catch(() => null)
  if (listed && listed.code === 0 && listed.output.trim()) {
    const ids = listed.output
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    for (const id of ids) {
      const rmRes = await run(bin, ['rm', '-f', id], { env, timeoutMs: 10_000 }).catch(() => null)
      if (rmRes && rmRes.code === 0) containersRemoved++
    }
  }

  const tempBaseDir = options.tempBaseDir
    ? resolve(options.tempBaseDir)
    : options.stateDir
      ? join(resolve(options.stateDir), 'research-tmp')
      : null
  if (tempBaseDir && existsSync(tempBaseDir)) {
    try {
      for (const entry of readdirSync(tempBaseDir)) {
        if (!entry.startsWith('research-')) continue
        forceRemoveDir(join(tempBaseDir, entry))
        tempDirsRemoved++
      }
    } catch {
      /* best effort */
    }
  }

  return { containersRemoved, tempDirsRemoved }
}
