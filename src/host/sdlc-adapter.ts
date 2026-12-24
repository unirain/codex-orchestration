import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateTrustedDesignSkillsDir } from './config.ts'
import { redact } from './supervision.ts'

/**
 * Trusted adapter for upstream `unirain/sdlc-tickets` (FR-007, FR-008, BR-001, IR-001, SEC-001, DEC-001):
 * - Strict 6-skill & path whitelist (`SKILL.md`, `references/*.md`, `assets/templates/*.md`) with realpath containment
 * - Host-side isolated runner for `evaluate_intent.py`, `evaluate_spec.py`, `evaluate_plan.py` (5s timeout, fail-closed `PYTHON_UNAVAILABLE`)
 * - Deterministic waiver header builders + anti-forgery parser/validator
 */

export const ALLOWED_SDLC_SKILLS = [
  'intent-readiness',
  'spec-readiness',
  'plan-readiness',
  'readiness-eval',
  'independent-test',
  'implementation-check',
] as const

export type SdlcSkillName = (typeof ALLOWED_SDLC_SKILLS)[number]

export type StructureEvalKind = 'intent' | 'spec' | 'plan'
export type WorkType = 'project' | 'feature' | 'improvement' | 'bug'

export const ALLOWED_WORK_TYPES = ['project', 'feature', 'improvement', 'bug'] as const

export const DEFAULT_EVAL_TIMEOUT_MS = 5_000
export const MAX_EVAL_TIMEOUT_MS = 30_000
export const MAX_SKILL_DOC_BYTES = 512 * 1024
export const MAX_EVAL_STDOUT_BYTES = 4 * 1024 * 1024

const SKILL_SET: ReadonlySet<string> = new Set(ALLOWED_SDLC_SKILLS)
const WORK_TYPE_SET: ReadonlySet<string> = new Set(ALLOWED_WORK_TYPES)
const SAFE_MD_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/
const SAFE_WAIVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SHA256_PREFIX8_RE = /^[a-f0-9]{8}$/
const INTENT_WAIVER_RE = /^Waived by human \(([A-Za-z0-9][A-Za-z0-9._-]{0,127}), sha256: ([a-f0-9]{8})\)$/
const SPEC_WAIVER_RE = /^Waived by human \(([A-Za-z0-9][A-Za-z0-9._-]{0,127})\)$/
const SPEC_VERSION_WAIVER_RE = /^waived-([a-f0-9]{8})$/
const WAIVER_SIGNAL_RE = /\bwaiv(?:ed|er|ing)?\b/i

const EVAL_SCRIPTS: Record<StructureEvalKind, { skill: SdlcSkillName; relScript: string; defaultTarget: string }> = {
  intent: {
    skill: 'intent-readiness',
    relScript: 'intent-readiness/scripts/evaluate_intent.py',
    defaultTarget: 'intent.md',
  },
  spec: {
    skill: 'spec-readiness',
    relScript: 'spec-readiness/scripts/evaluate_spec.py',
    defaultTarget: 'spec.md',
  },
  plan: {
    skill: 'plan-readiness',
    relScript: 'plan-readiness/scripts/evaluate_plan.py',
    defaultTarget: '.',
  },
}

export type SdlcAdapterErrorCode =
  | 'SKILL_NOT_ALLOWED'
  | 'SKILL_PATH_NOT_ALLOWED'
  | 'SKILL_SYMLINK_ESCAPE'
  | 'SKILL_NOT_FOUND'
  | 'SKILL_DOC_TOO_LARGE'
  | 'SKILLS_SOURCE_UNAVAILABLE'
  | 'UNTRUSTED_SKILLS_DIR'
  | 'INVALID_EVAL_INPUT'
  | 'INVALID_WAIVER'

export class SdlcAdapterError extends Error {
  readonly code: SdlcAdapterErrorCode

  constructor(code: SdlcAdapterErrorCode, message: string) {
    super(`${code}: ${message}`)
    this.name = 'SdlcAdapterError'
    this.code = code
  }
}

export interface SdlcSourceOptions {
  /** Optional trusted operator override from Config.designSkillsDir. */
  designSkillsDir?: string
  /** Target repository dir — when supplied, `designSkillsDir` is verified not to point inside it. */
  repoDir?: string
  /** Optional override for the default bundled `vendor/sdlc-tickets` root (primarily for tests). */
  vendorRoot?: string
  secrets?: readonly string[]
}

export interface ResolvedSdlcSource {
  source: 'vendor' | 'designSkillsDir'
  /** Canonical root directory of the configured source (e.g. `<repo>/vendor/sdlc-tickets` or `designSkillsDir`). */
  root: string
  /** Canonical directory directly containing `<skill>/SKILL.md` (either `<root>/skills` or `<root>`). */
  skillsDir: string
  /** Locked git commit SHA when detectable from `.git` metadata, otherwise `null`. */
  revision: string | null
}

export interface ReadSkillDocResult {
  skill: SdlcSkillName
  path: string
  content: string
  bytes: number
  sha256: string
  source: 'vendor' | 'designSkillsDir'
  sourceRoot: string
  sourceRevision: string | null
}

export type StructureEvalErrorCode =
  | 'PYTHON_UNAVAILABLE'
  | 'EVALUATOR_TIMEOUT'
  | 'EVALUATOR_INPUT_ERROR'
  | 'EVALUATOR_FAILED'
  | 'SKILLS_SOURCE_UNAVAILABLE'

export interface RunStructureEvalOptions extends SdlcSourceOptions {
  /** Relative target inside `initiativeDir` (defaults to `intent.md`, `spec.md`, or `.` for plan). */
  target?: string
  /** Optional explicit `--type` flag (`project` | `feature` | `improvement` | `bug`). */
  workType?: WorkType
  /** Subprocess timeout in milliseconds (default 5000, max 30000). */
  timeoutMs?: number
  /** Override python executable (default `python3`; tests inject a nonexistent path to test fail-closed). */
  pythonPath?: string
  /** Optional override PATH for clean subprocess env. */
  envPath?: string
}

export interface StructureEvalResult {
  kind: StructureEvalKind
  ok: boolean
  structurallyComplete: boolean
  exitCode: number | null
  errorCode: StructureEvalErrorCode | null
  error: string | null
  report: Record<string, unknown> | null
  artifactSha256: string | null
  bundleSha256: string | null
  source: 'vendor' | 'designSkillsDir' | null
  sourceRevision: string | null
  durationMs: number
}

export interface WaiverIdentity {
  id: string
  initiativeId: string
  stage: 'intent' | 'spec' | string
  actor: string
  reason: string
  /** Optional persisted full/8-char sha256 digest; if omitted, deterministically computed from record fields. */
  sha256?: string
}

export interface ParsedWaiverHeader {
  kind: 'intent' | 'spec'
  present: boolean
  isWaived: boolean
  validFormat: boolean
  waiverId: string | null
  waiverHash8: string | null
  raw: string | null
  rawVersion?: string | null
  error: string | null
}

export type WaiverVerificationErrorCode =
  | 'WAIVER_HEADER_MALFORMED'
  | 'WAIVER_FORGED_OR_UNKNOWN'
  | 'WAIVER_HASH_MISMATCH'

export interface WaiverVerificationResult {
  kind: 'intent' | 'spec'
  isWaived: boolean
  valid: boolean
  waiverId: string | null
  waiverHash8: string | null
  matchedWaiver: WaiverIdentity | null
  errorCode: WaiverVerificationErrorCode | null
  error: string | null
}

export function defaultVendorSdlcRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  return resolve(here, '..', '..', 'vendor', 'sdlc-tickets')
}

export function isAllowedSdlcSkill(skill: string): skill is SdlcSkillName {
  return typeof skill === 'string' && SKILL_SET.has(skill)
}

function isWithinRealRoot(realRoot: string, realTarget: string): boolean {
  const normRoot = realRoot.length > 1 && realRoot.endsWith(sep) ? realRoot.slice(0, -1) : realRoot
  if (realTarget === normRoot) return true
  const prefix = normRoot === sep ? sep : normRoot + sep
  return realTarget.startsWith(prefix)
}

function readGitRevisionOffline(rootDir: string): string | null {
  try {
    const dotGit = join(rootDir, '.git')
    const st = lstatSync(dotGit)
    let gitDir: string
    if (st.isFile()) {
      const content = readFileSync(dotGit, 'utf8').trim()
      const m = /^gitdir:\s*(.+)$/i.exec(content)
      if (!m) return null
      gitDir = resolve(rootDir, m[1].trim())
    } else if (st.isDirectory()) {
      gitDir = dotGit
    } else {
      return null
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    if (/^[a-f0-9]{40}$/i.test(head)) return head.toLowerCase()
    const refMatch = /^ref:\s*(.+)$/i.exec(head)
    if (!refMatch) return null
    const refName = refMatch[1].trim()
    const looseRef = join(gitDir, refName)
    try {
      const sha = readFileSync(looseRef, 'utf8').trim()
      if (/^[a-f0-9]{40}$/i.test(sha)) return sha.toLowerCase()
    } catch {
      // Fallback to packed-refs
      try {
        const packed = readFileSync(join(gitDir, 'packed-refs'), 'utf8')
        for (const line of packed.split(/\r?\n/)) {
          if (!line || line.startsWith('#') || line.startsWith('^')) continue
          const parts = line.trim().split(/\s+/)
          if (parts.length >= 2 && parts[1] === refName && /^[a-f0-9]{40}$/i.test(parts[0])) {
            return parts[0].toLowerCase()
          }
        }
      } catch {
        return null
      }
    }
    return null
  } catch {
    return null
  }
}

function hasWhitelistedSkillDirs(candidateDir: string): boolean {
  try {
    const st = lstatSync(candidateDir)
    if (st.isSymbolicLink() || !st.isDirectory()) return false
    return ALLOWED_SDLC_SKILLS.some((skill) => {
      try {
        const skillMd = join(candidateDir, skill, 'SKILL.md')
        const sst = lstatSync(skillMd)
        return !sst.isSymbolicLink() && sst.isFile()
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

/**
 * Resolves the trusted SDLC skills root:
 * 1. If `options.designSkillsDir` is set, re-validates full ancestor path-chain and `repoDir` boundary.
 * 2. Otherwise uses the locked `vendor/sdlc-tickets` submodule.
 * Supports both `<root>/skills/<skill>/SKILL.md` (upstream repo root) and `<root>/<skill>/SKILL.md` (direct skills dir).
 */
export function resolveSdlcSource(options: SdlcSourceOptions = {}): ResolvedSdlcSource {
  let source: 'vendor' | 'designSkillsDir'
  let realRoot: string

  if (options.designSkillsDir !== undefined) {
    source = 'designSkillsDir'
    try {
      realRoot = validateTrustedDesignSkillsDir(options.designSkillsDir, options.repoDir)
    } catch (err) {
      throw new SdlcAdapterError(
        'UNTRUSTED_SKILLS_DIR',
        err instanceof Error ? err.message : String(err),
      )
    }
  } else {
    source = 'vendor'
    const candidate = options.vendorRoot ? resolve(options.vendorRoot) : defaultVendorSdlcRoot()
    try {
      const st = lstatSync(candidate)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new SdlcAdapterError(
          'SKILLS_SOURCE_UNAVAILABLE',
          `vendor/sdlc-tickets is not a real directory (${candidate}); run \`git submodule update --init --recursive\``,
        )
      }
      realRoot = realpathSync(candidate)
    } catch (err) {
      if (err instanceof SdlcAdapterError) throw err
      throw new SdlcAdapterError(
        'SKILLS_SOURCE_UNAVAILABLE',
        `vendor/sdlc-tickets is missing or uninitialized (${candidate}); run \`git submodule update --init --recursive\` or configure trusted designSkillsDir`,
      )
    }
  }

  // Prefer `<root>/skills` (canonical upstream layout), else allow `<root>` directly (operator override pointing at skills/).
  const skillsSubdir = join(realRoot, 'skills')
  let skillsDir: string | null = null
  if (hasWhitelistedSkillDirs(skillsSubdir)) {
    const realSkills = realpathSync(skillsSubdir)
    if (!isWithinRealRoot(realRoot, realSkills)) {
      throw new SdlcAdapterError('SKILL_SYMLINK_ESCAPE', 'skills subdirectory escapes trusted root')
    }
    skillsDir = realSkills
  } else if (hasWhitelistedSkillDirs(realRoot)) {
    skillsDir = realRoot
  }

  if (!skillsDir) {
    throw new SdlcAdapterError(
      'SKILLS_SOURCE_UNAVAILABLE',
      source === 'vendor'
        ? `vendor/sdlc-tickets at ${realRoot} does not contain expected skills (run \`git submodule update --init --recursive\`)`
        : `designSkillsDir at ${realRoot} does not contain whitelisted sdlc-tickets skills`,
    )
  }

  return {
    source,
    root: realRoot,
    skillsDir,
    revision: readGitRevisionOffline(realRoot),
  }
}

/**
 * Validates and normalizes a skill document relative path against the strict whitelist:
 * - `SKILL.md`
 * - `references/<filename>.md`
 * - `assets/templates/<filename>.md`
 */
export function validateSkillDocPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw new SdlcAdapterError('SKILL_PATH_NOT_ALLOWED', 'Skill document path must be a non-empty string')
  }
  const trimmed = rawPath.trim()
  if (trimmed.includes('\\') || trimmed.startsWith('/') || isAbsolute(trimmed)) {
    throw new SdlcAdapterError('SKILL_PATH_NOT_ALLOWED', `Absolute or backslash skill path is prohibited: ${trimmed}`)
  }
  const segments = trimmed.split('/')
  if (segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) {
    throw new SdlcAdapterError('SKILL_PATH_NOT_ALLOWED', `Unsafe skill path segments are prohibited: ${trimmed}`)
  }

  if (segments.length === 1 && segments[0] === 'SKILL.md') {
    return 'SKILL.md'
  }
  if (segments.length === 2 && segments[0] === 'references' && SAFE_MD_BASENAME_RE.test(segments[1])) {
    return `references/${segments[1]}`
  }
  if (
    segments.length === 3 &&
    segments[0] === 'assets' &&
    segments[1] === 'templates' &&
    SAFE_MD_BASENAME_RE.test(segments[2])
  ) {
    return `assets/templates/${segments[2]}`
  }

  throw new SdlcAdapterError(
    'SKILL_PATH_NOT_ALLOWED',
    `Skill path "${trimmed}" is not in whitelist (SKILL.md, references/*.md, assets/templates/*.md)`,
  )
}

function assertNoSymlinkChain(realRoot: string, segments: readonly string[]): string {
  let cur = realRoot
  for (const seg of segments) {
    cur = join(cur, seg)
    let st
    try {
      st = lstatSync(cur)
    } catch {
      throw new SdlcAdapterError('SKILL_NOT_FOUND', `Skill path not found: ${segments.join('/')}`)
    }
    if (st.isSymbolicLink()) {
      throw new SdlcAdapterError('SKILL_SYMLINK_ESCAPE', `Symbolic links are prohibited inside skill path: ${segments.join('/')}`)
    }
  }
  const realTarget = realpathSync(cur)
  if (!isWithinRealRoot(realRoot, realTarget)) {
    throw new SdlcAdapterError('SKILL_SYMLINK_ESCAPE', `Resolved skill path escapes trusted root: ${segments.join('/')}`)
  }
  const rel = relative(realRoot, realTarget)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new SdlcAdapterError('SKILL_SYMLINK_ESCAPE', `Resolved skill path escapes trusted root: ${segments.join('/')}`)
  }
  return realTarget
}

/**
 * Reads a whitelisted Markdown document from one of the 6 allowed upstream `sdlc-tickets` skills.
 */
export function readSkillDoc(
  skill: string,
  docPath = 'SKILL.md',
  options: SdlcSourceOptions = {},
): ReadSkillDocResult {
  if (!isAllowedSdlcSkill(skill)) {
    throw new SdlcAdapterError(
      'SKILL_NOT_ALLOWED',
      `Skill "${String(skill)}" is not in the 6-skill whitelist (${ALLOWED_SDLC_SKILLS.join(', ')})`,
    )
  }
  const normalizedPath = validateSkillDocPath(docPath)
  const resolved = resolveSdlcSource(options)

  const segments = [skill, ...normalizedPath.split('/')]
  const realTarget = assertNoSymlinkChain(resolved.skillsDir, segments)
  const skillRoot = realpathSync(join(resolved.skillsDir, skill))
  if (!isWithinRealRoot(skillRoot, realTarget)) {
    throw new SdlcAdapterError('SKILL_SYMLINK_ESCAPE', `Resolved skill path escapes skill directory: ${skill}/${normalizedPath}`)
  }

  const st = lstatSync(realTarget)
  if (!st.isFile()) {
    throw new SdlcAdapterError('SKILL_PATH_NOT_ALLOWED', `Skill target is not a regular file: ${skill}/${normalizedPath}`)
  }
  if (st.size > MAX_SKILL_DOC_BYTES) {
    throw new SdlcAdapterError(
      'SKILL_DOC_TOO_LARGE',
      `Skill document exceeds ${MAX_SKILL_DOC_BYTES} byte cap: ${skill}/${normalizedPath}`,
    )
  }

  const rawBuf = readFileSync(realTarget)
  if (rawBuf.subarray(0, Math.min(8192, rawBuf.length)).includes(0)) {
    throw new SdlcAdapterError('SKILL_PATH_NOT_ALLOWED', `Binary skill file is prohibited: ${skill}/${normalizedPath}`)
  }
  const sha256 = createHash('sha256').update(rawBuf).digest('hex')
  const content = redact(rawBuf.toString('utf8'), options.secrets ?? [])

  return {
    skill,
    path: normalizedPath,
    content,
    bytes: rawBuf.length,
    sha256,
    source: resolved.source,
    sourceRoot: resolved.root,
    sourceRevision: resolved.revision,
  }
}

/**
 * Lists all available whitelisted Markdown docs for an allowed skill (sorted deterministically).
 */
export function listSkillDocs(skill: string, options: SdlcSourceOptions = {}): string[] {
  if (!isAllowedSdlcSkill(skill)) {
    throw new SdlcAdapterError(
      'SKILL_NOT_ALLOWED',
      `Skill "${String(skill)}" is not in the 6-skill whitelist (${ALLOWED_SDLC_SKILLS.join(', ')})`,
    )
  }
  const resolved = resolveSdlcSource(options)
  const skillRoot = assertNoSymlinkChain(resolved.skillsDir, [skill])
  const results: string[] = []

  const checkFile = (rel: string) => {
    try {
      const target = assertNoSymlinkChain(skillRoot, rel.split('/'))
      if (lstatSync(target).isFile()) results.push(rel)
    } catch {
      /* ignore missing */
    }
  }

  checkFile('SKILL.md')

  const scanSubdir = (subParts: readonly string[]) => {
    let dir: string
    try {
      dir = assertNoSymlinkChain(skillRoot, subParts)
      if (!lstatSync(dir).isDirectory()) return
    } catch {
      return
    }
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue
      if (!SAFE_MD_BASENAME_RE.test(entry.name)) continue
      const rel = `${subParts.join('/')}/${entry.name}`
      try {
        assertNoSymlinkChain(skillRoot, rel.split('/'))
        results.push(rel)
      } catch {
        /* ignore unsafe */
      }
    }
  }

  scanSubdir(['references'])
  scanSubdir(['assets', 'templates'])
  return results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function validateEvalTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', `Invalid evaluation target: ${rawTarget}`)
  }
  if (trimmed === '.') return '.'
  if (trimmed.startsWith('-') || trimmed.startsWith('/') || isAbsolute(trimmed)) {
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', `Evaluation target must be a safe relative path: ${rawTarget}`)
  }
  const parts = trimmed.split('/')
  if (parts.some((p) => !p || p === '..' || p.startsWith('.'))) {
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', `Unsafe evaluation target path: ${rawTarget}`)
  }
  return trimmed
}

function minimalPythonEnv(envPath?: string): Record<string, string> {
  return {
    PATH: envPath ?? process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin',
    HOME: '/dev/null',
    LC_ALL: 'C.UTF-8',
    LANG: 'C.UTF-8',
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONIOENCODING: 'utf-8',
  }
}

/**
 * Executes upstream `evaluate_intent.py`, `evaluate_spec.py`, or `evaluate_plan.py` directly on the
 * host with `cwd = initiativeDir`, minimal clean environment, and a 5s default timeout.
 * Strictly fail-closed: missing `python3` returns `errorCode: 'PYTHON_UNAVAILABLE'`, `ok: false`,
 * `structurallyComplete: false`.
 */
export function runStructureEvaluator(
  kind: StructureEvalKind,
  initiativeDir: string,
  options: RunStructureEvalOptions = {},
): StructureEvalResult {
  const startedAt = Date.now()
  const secrets = options.secrets ?? []
  const spec = EVAL_SCRIPTS[kind]
  if (!spec) {
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', `Unknown structure evaluator kind: ${String(kind)}`)
  }
  if (options.workType !== undefined && !WORK_TYPE_SET.has(options.workType)) {
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', `Unknown workType: ${String(options.workType)}`)
  }
  if (typeof initiativeDir !== 'string' || !initiativeDir.trim() || initiativeDir.includes('\0')) {
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', 'initiativeDir must be a non-empty directory path')
  }

  let realCwd: string
  try {
    const st = lstatSync(initiativeDir)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new SdlcAdapterError('INVALID_EVAL_INPUT', `initiativeDir must be a real directory: ${initiativeDir}`)
    }
    realCwd = realpathSync(initiativeDir)
  } catch (err) {
    if (err instanceof SdlcAdapterError) throw err
    throw new SdlcAdapterError('INVALID_EVAL_INPUT', `initiativeDir does not exist: ${initiativeDir}`)
  }

  const target = validateEvalTarget(options.target ?? spec.defaultTarget)

  let resolved: ResolvedSdlcSource
  try {
    resolved = resolveSdlcSource(options)
  } catch (err) {
    const msg = redact(err instanceof Error ? err.message : String(err), secrets)
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: null,
      errorCode: 'SKILLS_SOURCE_UNAVAILABLE',
      error: msg,
      report: null,
      artifactSha256: null,
      bundleSha256: null,
      source: null,
      sourceRevision: null,
      durationMs: Date.now() - startedAt,
    }
  }

  let realScript: string
  try {
    realScript = assertNoSymlinkChain(resolved.skillsDir, spec.relScript.split('/'))
    if (!lstatSync(realScript).isFile()) {
      throw new SdlcAdapterError('SKILLS_SOURCE_UNAVAILABLE', `Evaluator script is not a regular file: ${spec.relScript}`)
    }
  } catch (err) {
    const msg = redact(err instanceof Error ? err.message : String(err), secrets)
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: null,
      errorCode: 'SKILLS_SOURCE_UNAVAILABLE',
      error: msg,
      report: null,
      artifactSha256: null,
      bundleSha256: null,
      source: resolved.source,
      sourceRevision: resolved.revision,
      durationMs: Date.now() - startedAt,
    }
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
      ? Math.min(options.timeoutMs, MAX_EVAL_TIMEOUT_MS)
      : DEFAULT_EVAL_TIMEOUT_MS
  const pythonBin = options.pythonPath ?? 'python3'
  const args = [realScript, target]
  if (options.workType) args.push('--type', options.workType)

  const res = spawnSync(pythonBin, args, {
    cwd: realCwd,
    env: minimalPythonEnv(options.envPath),
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: MAX_EVAL_STDOUT_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  const durationMs = Date.now() - startedAt
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code
  const stdoutText = Buffer.isBuffer(res.stdout) ? res.stdout.toString('utf8').trim() : ''
  const stderrText = Buffer.isBuffer(res.stderr) ? redact(res.stderr.toString('utf8').trim(), secrets) : ''

  if (errCode === 'ENOENT' || errCode === 'EACCES' || res.status === 127) {
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: res.status,
      errorCode: 'PYTHON_UNAVAILABLE',
      error: redact(`PYTHON_UNAVAILABLE: python3 executable "${pythonBin}" is not available`, secrets),
      report: null,
      artifactSha256: null,
      bundleSha256: null,
      source: resolved.source,
      sourceRevision: resolved.revision,
      durationMs,
    }
  }

  if (errCode === 'ETIMEDOUT') {
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: res.status,
      errorCode: 'EVALUATOR_TIMEOUT',
      error: `Structure evaluator timed out after ${timeoutMs}ms`,
      report: null,
      artifactSha256: null,
      bundleSha256: null,
      source: resolved.source,
      sourceRevision: resolved.revision,
      durationMs,
    }
  }

  let parsed: Record<string, unknown> | null = null
  if (stdoutText) {
    try {
      const obj = JSON.parse(stdoutText)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>
      }
    } catch {
      parsed = null
    }
  }

  if (res.error || !parsed) {
    const reason = res.error?.message || stderrText || 'Evaluator produced non-JSON output'
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: res.status,
      errorCode: 'EVALUATOR_FAILED',
      error: redact(reason, secrets),
      report: parsed,
      artifactSha256: null,
      bundleSha256: null,
      source: resolved.source,
      sourceRevision: resolved.revision,
      durationMs,
    }
  }

  if (res.status === 2 || (typeof parsed.error === 'string' && res.status !== 0 && res.status !== 1)) {
    const errMsg = typeof parsed.error === 'string' ? parsed.error : stderrText || 'Evaluator rejected input'
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: res.status,
      errorCode: 'EVALUATOR_INPUT_ERROR',
      error: redact(errMsg, secrets),
      report: parsed,
      artifactSha256: typeof parsed.artifact_sha256 === 'string' ? parsed.artifact_sha256 : null,
      bundleSha256: typeof parsed.bundle_sha256 === 'string' ? parsed.bundle_sha256 : null,
      source: resolved.source,
      sourceRevision: resolved.revision,
      durationMs,
    }
  }

  if (res.status !== 0 && res.status !== 1) {
    return {
      kind,
      ok: false,
      structurallyComplete: false,
      exitCode: res.status,
      errorCode: 'EVALUATOR_FAILED',
      error: redact(stderrText || `Evaluator exited with unexpected status ${String(res.status)}`, secrets),
      report: parsed,
      artifactSha256: typeof parsed.artifact_sha256 === 'string' ? parsed.artifact_sha256 : null,
      bundleSha256: typeof parsed.bundle_sha256 === 'string' ? parsed.bundle_sha256 : null,
      source: resolved.source,
      sourceRevision: resolved.revision,
      durationMs,
    }
  }

  const structurallyComplete = res.status === 0 && parsed.structurally_complete === true
  return {
    kind,
    ok: true,
    structurallyComplete,
    exitCode: res.status,
    errorCode: null,
    error: null,
    report: parsed,
    artifactSha256: typeof parsed.artifact_sha256 === 'string' ? parsed.artifact_sha256 : null,
    bundleSha256: typeof parsed.bundle_sha256 === 'string' ? parsed.bundle_sha256 : null,
    source: resolved.source,
    sourceRevision: resolved.revision,
    durationMs,
  }
}

// ---------------------------------------------------------------------------
// Deterministic waiver headers & anti-forgery verification (FR-008, DEC-001)
// ---------------------------------------------------------------------------

function assertValidWaiverId(id: string): string {
  const trimmed = typeof id === 'string' ? id.trim() : ''
  if (!SAFE_WAIVER_ID_RE.test(trimmed)) {
    throw new SdlcAdapterError(
      'INVALID_WAIVER',
      `Waiver ID must match ${SAFE_WAIVER_ID_RE.source}: "${String(id)}"`,
    )
  }
  return trimmed
}

/**
 * Computes the deterministic 8-hex-char waiver digest bound to a persisted human waiver record.
 */
export function computeWaiverHash8(waiver: WaiverIdentity): string {
  const id = assertValidWaiverId(waiver.id)
  if (waiver.sha256 !== undefined) {
    const clean = waiver.sha256.trim().toLowerCase()
    if (!/^[a-f0-9]{8,64}$/.test(clean)) {
      throw new SdlcAdapterError('INVALID_WAIVER', 'Waiver sha256 must be 8-64 lowercase hex characters')
    }
    return clean.slice(0, 8)
  }
  if (!waiver.initiativeId?.trim() || !waiver.stage?.trim() || !waiver.actor?.trim() || !waiver.reason?.trim()) {
    throw new SdlcAdapterError('INVALID_WAIVER', 'Waiver identity requires id, initiativeId, stage, actor, and reason')
  }
  return createHash('sha256')
    .update(
      JSON.stringify([
        id,
        waiver.initiativeId.trim(),
        waiver.stage.trim().toLowerCase(),
        waiver.actor.trim(),
        waiver.reason.trim(),
      ]),
    )
    .digest('hex')
    .slice(0, 8)
}

function resolveWaiverPair(input: WaiverIdentity | { id: string; hash8: string }): { id: string; hash8: string } {
  const id = assertValidWaiverId(input.id)
  if ('hash8' in input) {
    const hash8 = typeof input.hash8 === 'string' ? input.hash8.trim().toLowerCase() : ''
    if (!SHA256_PREFIX8_RE.test(hash8)) {
      throw new SdlcAdapterError('INVALID_WAIVER', 'Waiver hash8 must be an 8-character lowercase hex digest')
    }
    return { id, hash8 }
  }
  return { id, hash8: computeWaiverHash8(input) }
}

/**
 * Builds the deterministic `spec.md` header when human explicitly waived `intent` (FR-008).
 * Passes upstream `evaluate_spec.py` natively without modifying upstream scripts.
 */
export function buildIntentWaiverHeader(waiver: WaiverIdentity | { id: string; hash8: string }): string {
  const { id, hash8 } = resolveWaiverPair(waiver)
  return `Intent: Waived by human (${id}, sha256: ${hash8})`
}

/**
 * Builds the deterministic `plan.md` headers when human explicitly waived `spec` (FR-008).
 * Passes upstream `evaluate_plan.py` natively without modifying upstream scripts.
 */
export function buildSpecWaiverHeaders(waiver: WaiverIdentity | { id: string; hash8: string }): {
  specification: string
  specificationVersion: string
  lines: string
} {
  const { id, hash8 } = resolveWaiverPair(waiver)
  const specification = `Specification: Waived by human (${id})`
  const specificationVersion = `Specification version: waived-${hash8}`
  return {
    specification,
    specificationVersion,
    lines: `${specification}\n${specificationVersion}`,
  }
}

function extractTopHeader(markdown: string, fieldName: string): string | null {
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^${escaped}:\\s*(.*?)\\s*$`, 'i')
  let inFence = false
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (/^##\s+/.test(line)) break
    const match = re.exec(line)
    if (match) return match[1].trim()
  }
  return null
}

/**
 * Parses `Intent:` in `spec.md` to detect waived intent headers (including malformed/forged attempts).
 */
export function parseIntentWaiverHeader(specMarkdown: string): ParsedWaiverHeader {
  const raw = extractTopHeader(specMarkdown, 'Intent')
  if (raw === null) {
    return {
      kind: 'intent',
      present: false,
      isWaived: false,
      validFormat: true,
      waiverId: null,
      waiverHash8: null,
      raw: null,
      error: null,
    }
  }
  const strict = INTENT_WAIVER_RE.exec(raw)
  if (strict) {
    return {
      kind: 'intent',
      present: true,
      isWaived: true,
      validFormat: true,
      waiverId: strict[1],
      waiverHash8: strict[2],
      raw,
      error: null,
    }
  }
  if (WAIVER_SIGNAL_RE.test(raw)) {
    return {
      kind: 'intent',
      present: true,
      isWaived: true,
      validFormat: false,
      waiverId: null,
      waiverHash8: null,
      raw,
      error: 'Intent waiver header does not match required format "Intent: Waived by human ({waiverId}, sha256: {waiverHash8})"',
    }
  }
  return {
    kind: 'intent',
    present: true,
    isWaived: false,
    validFormat: true,
    waiverId: null,
    waiverHash8: null,
    raw,
    error: null,
  }
}

/**
 * Parses `Specification:` and `Specification version:` in `plan.md` to detect waived spec headers
 * (including partial, mismatched, or malformed/forged attempts).
 */
export function parseSpecWaiverHeaders(planMarkdown: string): ParsedWaiverHeader {
  const rawSpec = extractTopHeader(planMarkdown, 'Specification')
  const rawVersion = extractTopHeader(planMarkdown, 'Specification version')
  if (rawSpec === null && rawVersion === null) {
    return {
      kind: 'spec',
      present: false,
      isWaived: false,
      validFormat: true,
      waiverId: null,
      waiverHash8: null,
      raw: null,
      rawVersion: null,
      error: null,
    }
  }

  const specMatch = rawSpec !== null ? SPEC_WAIVER_RE.exec(rawSpec) : null
  const verMatch = rawVersion !== null ? SPEC_VERSION_WAIVER_RE.exec(rawVersion) : null
  const specLooksWaived = rawSpec !== null && WAIVER_SIGNAL_RE.test(rawSpec)
  const verLooksWaived = rawVersion !== null && WAIVER_SIGNAL_RE.test(rawVersion)

  if (specMatch && verMatch) {
    return {
      kind: 'spec',
      present: true,
      isWaived: true,
      validFormat: true,
      waiverId: specMatch[1],
      waiverHash8: verMatch[1],
      raw: rawSpec,
      rawVersion,
      error: null,
    }
  }

  if (specMatch || verMatch || specLooksWaived || verLooksWaived) {
    return {
      kind: 'spec',
      present: true,
      isWaived: true,
      validFormat: false,
      waiverId: specMatch ? specMatch[1] : null,
      waiverHash8: verMatch ? verMatch[1] : null,
      raw: rawSpec,
      rawVersion,
      error:
        'Specification waiver headers must match both "Specification: Waived by human ({waiverId})" and "Specification version: waived-{waiverHash8}"',
    }
  }

  return {
    kind: 'spec',
    present: true,
    isWaived: false,
    validFormat: true,
    waiverId: null,
    waiverHash8: null,
    raw: rawSpec,
    rawVersion,
    error: null,
  }
}

/**
 * Anti-forgery verification of a waiver header against persisted human waivers in `host_initiative_waivers`.
 * Rejects malformed waiver headers, unknown waiver IDs, stage mismatches, and hash mismatches.
 */
export function verifyWaiverHeader(
  kind: 'intent' | 'spec',
  markdown: string,
  persistedWaivers: readonly WaiverIdentity[],
): WaiverVerificationResult {
  const parsed = kind === 'intent' ? parseIntentWaiverHeader(markdown) : parseSpecWaiverHeaders(markdown)
  if (!parsed.isWaived) {
    return {
      kind,
      isWaived: false,
      valid: true,
      waiverId: null,
      waiverHash8: null,
      matchedWaiver: null,
      errorCode: null,
      error: null,
    }
  }
  if (!parsed.validFormat || !parsed.waiverId || !parsed.waiverHash8) {
    return {
      kind,
      isWaived: true,
      valid: false,
      waiverId: parsed.waiverId,
      waiverHash8: parsed.waiverHash8,
      matchedWaiver: null,
      errorCode: 'WAIVER_HEADER_MALFORMED',
      error: parsed.error ?? 'Malformed waiver header',
    }
  }

  const matched = persistedWaivers.find(
    (w) => w.id.trim() === parsed.waiverId && w.stage.trim().toLowerCase() === kind,
  )
  if (!matched) {
    return {
      kind,
      isWaived: true,
      valid: false,
      waiverId: parsed.waiverId,
      waiverHash8: parsed.waiverHash8,
      matchedWaiver: null,
      errorCode: 'WAIVER_FORGED_OR_UNKNOWN',
      error: `Waiver ID "${parsed.waiverId}" was not found in persisted human waivers for stage "${kind}"`,
    }
  }

  let expectedHash8: string
  try {
    expectedHash8 = computeWaiverHash8(matched)
  } catch (err) {
    return {
      kind,
      isWaived: true,
      valid: false,
      waiverId: parsed.waiverId,
      waiverHash8: parsed.waiverHash8,
      matchedWaiver: null,
      errorCode: 'WAIVER_HASH_MISMATCH',
      error: err instanceof Error ? err.message : String(err),
    }
  }

  if (expectedHash8 !== parsed.waiverHash8) {
    return {
      kind,
      isWaived: true,
      valid: false,
      waiverId: parsed.waiverId,
      waiverHash8: parsed.waiverHash8,
      matchedWaiver: null,
      errorCode: 'WAIVER_HASH_MISMATCH',
      error: `Waiver hash "${parsed.waiverHash8}" does not match persisted waiver "${matched.id}" (expected "${expectedHash8}")`,
    }
  }

  return {
    kind,
    isWaived: true,
    valid: true,
    waiverId: matched.id.trim(),
    waiverHash8: expectedHash8,
    matchedWaiver: matched,
    errorCode: null,
    error: null,
  }
}
