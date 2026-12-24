import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_VERIFIER_TEST_PATHS, validateVerifierTestPaths } from './config.ts'
import {
  compareCodePoints,
  computeDocSha256,
  hasSensitiveSegment,
  isSensitiveSegment,
  MAX_INITIATIVE_DOC_BYTES,
  MAX_INITIATIVE_DOC_DEPTH,
  MAX_INITIATIVE_TOTAL_BYTES,
  planBundleDigest,
} from './initiative-fs.ts'

/**
 * Single-source strict plan-graph parser and conflict detector (FR-009, BR-002, DR-005, DEC-002, AC-005).
 * Replaces fuzzy `extractPlanTasks` heuristics with canonical parsing of:
 * - `plan.md`: `### Deliverable Map` (fixed 5 columns) under accepted parent headings + `## Human Checkpoints` `### GATE-\d{3}`
 * - `plans/tasks/TASK-*.md`: fixed metadata headers (with machine-readable path/glob validation on both
 *   `Expected write set` AND `Protected files/surfaces`) + `## Tests and Evals` bullet fields
 * - Deterministic `allowedTestPaths = (verifierTestPaths ∪ taskTestFiles) \ protectedFiles`
 * - Orphan task detection, unknown dependencies, dependency cycles, and path/glob write-set collision detection
 */

export const DELIVERABLE_MAP_PARENT_HEADINGS = [
  'Task Map and Dependencies',
  'Execution Orchestration',
  'Dependency Graph and Task Plan',
] as const

export const ALLOWED_TASK_STATUSES = [
  'BLOCKED',
  'READY FOR ENGINEER',
  'READY FOR AGENT',
] as const

export type PlanTaskStatus = (typeof ALLOWED_TASK_STATUSES)[number]

export type PlanGraphIssueCode =
  | 'MISSING_PLAN_MD'
  | 'UNSAFE_PLAN_PATH'
  | 'MISSING_DELIVERABLE_MAP'
  | 'INVALID_DELIVERABLE_MAP_COLUMNS'
  | 'EMPTY_DELIVERABLE_MAP'
  | 'INVALID_DELIVERABLE_ROW'
  | 'DUPLICATE_DELIVERABLE_ID'
  | 'DUPLICATE_GATE_ID'
  | 'MISSING_GATE_FIELD'
  | 'INVALID_GATE_FIELD'
  | 'ORPHAN_TASK_FILE'
  | 'DUPLICATE_TASK_ID'
  | 'MISSING_TASK_FILE'
  | 'TASK_MULTI_DELIVERABLE'
  | 'INVALID_TASK_METADATA'
  | 'INVALID_TASK_STATUS'
  | 'INVALID_WRITE_SET'
  | 'INVALID_PROTECTED_FILES'
  | 'MISSING_TESTS_SECTION'
  | 'INVALID_TEST_COMMANDS'
  | 'INVALID_TEST_FILES'
  | 'UNKNOWN_DEPENDENCY'
  | 'DEPENDENCY_CYCLE'
  | 'WRITE_SET_COLLISION'

export interface PlanGraphIssue {
  code: PlanGraphIssueCode
  message: string
  file?: string
  id?: string
  details?: Record<string, unknown>
}

export class PlanGraphError extends Error {
  readonly code: PlanGraphIssueCode
  readonly issues: PlanGraphIssue[]

  constructor(issues: PlanGraphIssue[]) {
    const first = issues[0] ?? { code: 'INVALID_DELIVERABLE_ROW' as const, message: 'Invalid plan graph' }
    super(`${first.code}: ${first.message}${issues.length > 1 ? ` (+${issues.length - 1} more issues)` : ''}`)
    this.name = 'PlanGraphError'
    this.code = first.code
    this.issues = issues
  }
}

export interface PlanTaskNode {
  id: string
  file: string
  title: string
  status: PlanTaskStatus
  deliverableId: string
  parent: string | null
  dependsOn: string[]
  parallelGroup: string | null
  expectedWriteSet: string[]
  protectedFiles: string[]
  verifyCommands: string[]
  testFiles: string[]
  allowedTestPaths: string[]
  readonlyTestOnly: boolean
}

export interface PlanDeliverableNode {
  id: string
  summary: string
  taskIds: string[]
  tasks: PlanTaskNode[]
  dependsOn: string[]
  gateAfter: string | null
  expectedWriteSet: string[]
  protectedFiles: string[]
  verifyCommands: string[]
  testFiles: string[]
  allowedTestPaths: string[]
  readonlyTestOnly: boolean
}

export interface PlanGateNode {
  id: string
  dependsOn: string[]
  evidence: string
  unlocks: string[]
  isTerminal: boolean
}

export interface PlanGraph {
  planType: string | null
  deliverableMapHeading: string
  bundleSha256: string
  deliverables: PlanDeliverableNode[]
  gates: PlanGateNode[]
  tasks: PlanTaskNode[]
  deliverablesById: Record<string, PlanDeliverableNode>
  gatesById: Record<string, PlanGateNode>
  tasksById: Record<string, PlanTaskNode>
}

export interface PlanGraphInput {
  /** Contents of `plan.md`. */
  masterMarkdown: string
  /** Map of relative POSIX path under planning root (e.g. `plans/tasks/TASK-001.md`) -> UTF-8 markdown. */
  childFiles: Record<string, string>
  /** Optional precomputed bundle_sha256; computed automatically when omitted. */
  bundleSha256?: string
}

export interface PlanGraphOptions {
  // Repository test path globs from Config.verifierTestPaths (default: tests/**, **/*.test.*, **/*.spec.*).
  verifierTestPaths?: readonly string[]
}

export type PlanGraphValidationResult =
  | { ok: true; graph: PlanGraph; issues: [] }
  | { ok: false; graph: null; issues: PlanGraphIssue[] }

const DELIVERABLE_ID_RE = /^D-\d{3}$/
const TASK_ID_RE = /^TASK-\d{3}$/
const GATE_ID_RE = /^GATE-\d{3}$/
const DELIVERABLE_OR_GATE_ID_RE = /\b(?:D|GATE)-\d{3}\b/g
const PLACEHOLDER_RES = [/\[[^\]\n]+\](?!\()/, /\bTBD\b/i, /\bTODO\b/i, /\bFIXME\b/i, /<[^>]+>/]
const EXPECTED_COLUMNS = ['deliverable', 'tasks', 'depends on', 'gate after', 'summary'] as const
const PARENT_HEADING_SET: ReadonlySet<string> = new Set(
  DELIVERABLE_MAP_PARENT_HEADINGS.map((h) => h.toLowerCase()),
)
const STATUS_SET: ReadonlySet<string> = new Set(ALLOWED_TASK_STATUSES)
const KNOWN_ROOT_FILES: ReadonlySet<string> = new Set([
  'dockerfile',
  'makefile',
  'license',
  'procfile',
  'justfile',
  'brewfile',
  'gemfile',
  'rakefile',
  'vagrantfile',
  'jenkinsfile',
])
const VALID_PATH_CHARS_RE = /^[A-Za-z0-9_.*{}/@+~?,[\]!^-]+$/
const NONE_OR_NA_RE = /^(?:none|not\s+applicable)(?:\s*(?:$|[-—:(（,.;]))/i
const TERMINAL_UNLOCKS_RE = /^(?:none|initiative\s+completion|completion|terminal|release\s+completion)(?:\s*(?:$|[-—:(（,.;]))/i
const MAX_BRACE_EXPANSIONS = 64

function hasPlaceholder(text: string): boolean {
  return PLACEHOLDER_RES.some((re) => re.test(text))
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .trim()
}

function stripTrailingParenthetical(raw: string): string {
  const trimmed = raw.trim()
  const idx = trimmed.search(/[（(]/)
  if (idx > 0) return trimmed.slice(0, idx).trim()
  return trimmed
}

function dedupePreserveOrder(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Path / glob normalization, matching, subsumption, and exact intersection DP
// ---------------------------------------------------------------------------

/**
 * Normalizes a POSIX relative path or glob pattern.
 * Trailing `/` is normalized to `/**` so directory patterns cover their subtrees.
 * Returns `null` when the pattern is invalid or not machine-readable.
 */
export function normalizePathPattern(raw: string): string | null {
  if (typeof raw !== 'string' || raw.includes('\0')) return null
  let cleaned = raw.trim()
  if (cleaned.startsWith('`') && cleaned.endsWith('`') && cleaned.length >= 2) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  if (!cleaned || /\s/.test(cleaned)) return null
  if (hasPlaceholder(cleaned)) return null
  cleaned = cleaned.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/')
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return null
  if (cleaned.endsWith('/')) cleaned = cleaned + '**'
  const segments = cleaned.split('/')
  if (segments.some((s) => !s || s === '.' || s === '..')) return null
  if (!VALID_PATH_CHARS_RE.test(cleaned)) return null

  const hasSlash = cleaned.includes('/')
  const hasWildcard = /[*?]/.test(cleaned)
  const hasDot = cleaned.includes('.')
  const isKnownRootFile = KNOWN_ROOT_FILES.has(cleaned.toLowerCase())
  if (!hasSlash && !hasWildcard && !hasDot && !isKnownRootFile) {
    return null
  }
  return cleaned
}

/**
 * Expands top-level brace alternations such as `tests/mvp{0,1,2}.test.ts` (capped at 64 variants).
 */
export function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{')
  if (open === -1) return [pattern]
  let depth = 0
  let close = -1
  const alts: string[] = []
  let start = open + 1
  for (let i = open; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '{') {
      depth++
    } else if (ch === '}') {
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

function splitRespectingBracesAndBackticks(raw: string): string[] {
  const items: string[] = []
  let cur = ''
  let braceDepth = 0
  let inBacktick = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '`') {
      inBacktick = !inBacktick
      cur += ch
      continue
    }
    if (!inBacktick) {
      if (ch === '{') braceDepth++
      else if (ch === '}' && braceDepth > 0) braceDepth--
    }
    if (!inBacktick && braceDepth === 0 && (ch === ',' || ch === ';' || ch === '、')) {
      const piece = cur.trim()
      if (piece) items.push(piece)
      cur = ''
      continue
    }
    cur += ch
  }
  const tail = cur.trim()
  if (tail) items.push(tail)
  return items
}

/**
 * Parses and strictly validates a machine-readable path/glob list field
 * (`Expected write set`, `Protected files/surfaces`, `- Test files to add/update:`).
 * Rejects unstructured prose (e.g. `"Core domain invariants and delivery logic"`).
 */
export function parseMachineReadablePathList(
  rawValue: string,
  options: { allowNone?: boolean } = {},
): { ok: true; paths: string[]; isNone: boolean } | { ok: false; invalidTokens: string[]; reason: string } {
  const cleaned = typeof rawValue === 'string' ? rawValue.trim() : ''
  if (!cleaned) {
    return { ok: false, invalidTokens: [], reason: 'Field is empty' }
  }
  if (hasPlaceholder(cleaned)) {
    return { ok: false, invalidTokens: [cleaned], reason: 'Field contains unresolved placeholder markers' }
  }
  if (NONE_OR_NA_RE.test(cleaned)) {
    if (options.allowNone !== false) {
      return { ok: true, paths: [], isNone: true }
    }
    return { ok: false, invalidTokens: [cleaned], reason: 'Field cannot be None/Not applicable' }
  }

  // Strip trailing sentence punctuation (e.g. `.` or `。`) only when outside backticks.
  const stripped = cleaned.replace(/[。]+$/, '').trim()
  const rawItems = splitRespectingBracesAndBackticks(stripped)
  if (rawItems.length === 0) {
    return { ok: false, invalidTokens: [], reason: 'No path/glob entries found' }
  }

  const paths: string[] = []
  const invalidTokens: string[] = []
  for (const item of rawItems) {
    const norm = normalizePathPattern(item)
    if (!norm) {
      invalidTokens.push(item)
      continue
    }
    // Validate brace expansions too if braces are present.
    const expanded = expandBraces(norm)
    if (expanded.some((e) => normalizePathPattern(e) === null)) {
      invalidTokens.push(item)
      continue
    }
    paths.push(norm)
  }

  if (invalidTokens.length > 0) {
    return {
      ok: false,
      invalidTokens,
      reason: `Non-machine-readable path/glob entries: ${invalidTokens.join(', ')}`,
    }
  }
  return { ok: true, paths: dedupePreserveOrder(paths), isNone: false }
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

function singleCharTokensOverlap(a: CharToken, b: CharToken): boolean {
  if (a.kind === 'qmark' || b.kind === 'qmark') return true
  if (a.kind === 'lit' && b.kind === 'lit') return a.char === b.char
  if (a.kind === 'lit') return charTokenMatchesChar(b, a.char!)
  if (b.kind === 'lit') return charTokenMatchesChar(a, b.char!)
  // Two character classes: test printable ASCII excluding `/` (and any explicit chars).
  for (let code = 33; code <= 126; code++) {
    const ch = String.fromCharCode(code)
    if (ch !== '/' && charTokenMatchesChar(a, ch) && charTokenMatchesChar(b, ch)) return true
  }
  for (const ch of a.chars ?? []) {
    if (ch !== '/' && charTokenMatchesChar(a, ch) && charTokenMatchesChar(b, ch)) return true
  }
  for (const ch of b.chars ?? []) {
    if (ch !== '/' && charTokenMatchesChar(a, ch) && charTokenMatchesChar(b, ch)) return true
  }
  return false
}

/**
 * Exact DP deciding whether two single-segment glob patterns match at least one common non-empty filename segment.
 */
export function segmentPatternsIntersect(segA: string, segB: string): boolean {
  const a = tokenizeSegment(segA)
  const b = tokenizeSegment(segB)
  const memo = new Map<number, boolean>()
  const strideB = b.length + 1

  const dp = (i: number, j: number, nonEmpty: boolean): boolean => {
    if (i === a.length && j === b.length) return nonEmpty
    const key = ((i * strideB + j) << 1) | (nonEmpty ? 1 : 0)
    const cached = memo.get(key)
    if (cached !== undefined) return cached

    let res = false
    const ta = i < a.length ? a[i] : undefined
    const tb = j < b.length ? b[j] : undefined

    if (ta?.kind === 'star' && tb?.kind === 'star') {
      // Either star can end now (having matched 0 or 1+ chars); consuming >=1 char sets nonEmpty=true.
      res = dp(i + 1, j, nonEmpty) || dp(i, j + 1, nonEmpty) || dp(i + 1, j, true) || dp(i, j + 1, true)
    } else if (ta?.kind === 'star') {
      res = dp(i + 1, j, nonEmpty) || (tb !== undefined && dp(i, j + 1, true))
    } else if (tb?.kind === 'star') {
      res = dp(i, j + 1, nonEmpty) || (ta !== undefined && dp(i + 1, j, true))
    } else if (ta !== undefined && tb !== undefined && singleCharTokensOverlap(ta, tb)) {
      res = dp(i + 1, j + 1, true)
    }

    memo.set(key, res)
    return res
  }

  return dp(0, 0, false)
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

function segmentArraysIntersect(segsA: readonly string[], segsB: readonly string[]): boolean {
  const memo = new Map<number, boolean>()
  const strideB = segsB.length + 1
  const dp = (i: number, j: number): boolean => {
    if (i === segsA.length && j === segsB.length) return true
    const key = i * strideB + j
    const cached = memo.get(key)
    if (cached !== undefined) return cached

    let res = false
    const sa = i < segsA.length ? segsA[i] : undefined
    const sb = j < segsB.length ? segsB[j] : undefined

    if (sa === '**' && sb === '**') {
      res = dp(i + 1, j) || dp(i, j + 1)
    } else if (sa === '**') {
      res = dp(i + 1, j) || (sb !== undefined && dp(i, j + 1))
    } else if (sb === '**') {
      res = dp(i, j + 1) || (sa !== undefined && dp(i + 1, j))
    } else if (sa !== undefined && sb !== undefined && segmentPatternsIntersect(sa, sb)) {
      res = dp(i + 1, j + 1)
    }

    memo.set(key, res)
    return res
  }
  return dp(0, 0)
}

/**
 * Returns true if two normalized POSIX paths/globs can touch the same file or directory subtree
 * (exact paths, directory prefixes, single-star `*`, double-star `**`, character classes, braces).
 */
export function pathPatternsIntersect(rawA: string, rawB: string): boolean {
  const normA = normalizePathPattern(rawA)
  const normB = normalizePathPattern(rawB)
  if (!normA || !normB) return false
  const listA = expandBraces(normA)
  const listB = expandBraces(normB)
  for (const a of listA) {
    const segsA = a.split('/')
    for (const b of listB) {
      const segsB = b.split('/')
      if (
        segmentArraysIntersect(segsA, segsB) ||
        isLiteralPrefix(segsA, segsB) ||
        isLiteralPrefix(segsB, segsA)
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Tests whether a concrete relative POSIX path matches a normalized path/glob pattern.
 */
export function matchPathPattern(relPath: string, rawPattern: string): boolean {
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

function segmentSubsumes(broaderSeg: string, narrowerSeg: string): boolean {
  if (broaderSeg === '*' || broaderSeg === narrowerSeg) return true
  if (!hasGlobChars(narrowerSeg)) return segmentMatchesLiteral(narrowerSeg, broaderSeg)
  // Handle simple prefix/suffix wildcards like `*.test.*` subsuming `*.test.ts` or `foo-*.ts`
  if (broaderSeg.startsWith('*') && broaderSeg.endsWith('*')) {
    const mid = broaderSeg.slice(1, -1)
    if (!hasGlobChars(mid) && narrowerSeg.includes(mid)) return true
  }
  if (broaderSeg.startsWith('*') && !hasGlobChars(broaderSeg.slice(1))) {
    const suffix = broaderSeg.slice(1)
    if (narrowerSeg.endsWith(suffix)) return true
  }
  if (broaderSeg.endsWith('*') && !hasGlobChars(broaderSeg.slice(0, -1))) {
    const prefix = broaderSeg.slice(0, -1)
    if (narrowerSeg.startsWith(prefix)) return true
  }
  return false
}

/**
 * Sound conservative subsumption check: returns true only when every path matched by `narrower`
 * is guaranteed to also be matched by `broader`.
 */
export function patternSubsumes(rawBroader: string, rawNarrower: string): boolean {
  const broader = normalizePathPattern(rawBroader)
  const narrower = normalizePathPattern(rawNarrower)
  if (!broader || !narrower) return false
  if (broader === narrower) return true

  // Every expansion of `narrower` must be subsumed by at least one expansion of `broader`.
  const broadList = expandBraces(broader)
  const narrowList = expandBraces(narrower)

  return narrowList.every((n) => {
    const nSegs = n.split('/')
    const nIsLiteral = !nSegs.some(hasGlobChars)
    return broadList.some((b) => {
      if (b === n || b === '**' || b === '**/*') return true
      if (nIsLiteral) return matchPathPattern(n, b)
      const bSegs = b.split('/')
      // Literal directory prefix `b` covers every `n` starting with `b/...`
      if (!bSegs.some(hasGlobChars) && nSegs.length > bSegs.length) {
        if (bSegs.every((seg, idx) => nSegs[idx] === seg)) return true
      }
      // `prefix/**` covers any `n` with the same literal prefix and >= 1 trailing segment (or `**`)
      if (bSegs[bSegs.length - 1] === '**') {
        const bPrefix = bSegs.slice(0, -1)
        if (bPrefix.length === 0) return true
        if (nSegs.length >= bPrefix.length && bPrefix.every((seg, idx) => segmentSubsumes(seg, nSegs[idx]))) {
          return true
        }
      }
      // `**/tail` covers any `n` whose final segment is subsumed by `tail` (when tail has no `/`)
      if (bSegs.length === 2 && bSegs[0] === '**' && nSegs.length >= 1) {
        const lastN = nSegs[nSegs.length - 1]
        if (lastN !== '**' && segmentSubsumes(bSegs[1], lastN)) return true
      }
      // Equal-length segment-by-segment subsumption
      if (bSegs.length === nSegs.length) {
        return bSegs.every((seg, idx) => seg === '**' || (nSegs[idx] !== '**' && segmentSubsumes(seg, nSegs[idx])))
      }
      return false
    })
  })
}

/**
 * Deterministic `allowedTestPaths` formula (FR-009 #4):
 * `(verifierTestPaths ∪ non-"Not applicable" taskTestFiles) \ protectedFiles`.
 * If empty, stage-1 `verifier-test` is restricted to read-only test execution only.
 */
export function computeAllowedTestPaths(
  verifierTestPaths: readonly string[],
  taskTestFiles: readonly string[],
  protectedFiles: readonly string[],
): string[] {
  const candidates = dedupePreserveOrder(
    [...verifierTestPaths, ...taskTestFiles]
      .map((p) => normalizePathPattern(p))
      .filter((p): p is string => p !== null),
  )
  const normProtected = dedupePreserveOrder(
    protectedFiles
      .map((p) => normalizePathPattern(p))
      .filter((p): p is string => p !== null),
  )
  return candidates.filter((cand) => !normProtected.some((prot) => patternSubsumes(prot, cand)))
}

/**
 * Runtime membership helper for stage-1 `verifier-test` write-boundary verification:
 * a concrete file path is writable iff it matches at least one `allowedTestPaths` pattern
 * AND does not match any `protectedFiles` pattern.
 */
export function isPathAllowedForVerifierTest(
  relPath: string,
  allowedTestPaths: readonly string[],
  protectedFiles: readonly string[],
): boolean {
  if (allowedTestPaths.length === 0) return false
  if (protectedFiles.some((prot) => matchPathPattern(relPath, prot))) return false
  return allowedTestPaths.some((allowed) => matchPathPattern(relPath, allowed))
}

// ---------------------------------------------------------------------------
// Markdown section / table / header parsers
// ---------------------------------------------------------------------------

interface MarkdownSection {
  heading: string
  body: string
}

function parseH2Sections(markdown: string): MarkdownSection[] {
  const lines = markdown.split(/\r?\n/)
  const sections: MarkdownSection[] = []
  let inFence = false
  let curHeading: string | null = null
  let curLines: string[] = []

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      if (curHeading !== null) curLines.push(line)
      continue
    }
    if (!inFence) {
      const m = /^##\s+(.+?)\s*$/.exec(line)
      if (m) {
        if (curHeading !== null) {
          sections.push({ heading: curHeading, body: curLines.join('\n').trim() })
        }
        curHeading = m[1].trim()
        curLines = []
        continue
      }
    }
    if (curHeading !== null) curLines.push(line)
  }
  if (curHeading !== null) {
    sections.push({ heading: curHeading, body: curLines.join('\n').trim() })
  }
  return sections
}

function parseH3Subsections(sectionBody: string): MarkdownSection[] {
  const lines = sectionBody.split(/\r?\n/)
  const subs: MarkdownSection[] = []
  let inFence = false
  let curHeading: string | null = null
  let curLines: string[] = []

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      if (curHeading !== null) curLines.push(line)
      continue
    }
    if (!inFence) {
      const m = /^###\s+(.+?)\s*$/.exec(line)
      if (m) {
        if (curHeading !== null) {
          subs.push({ heading: curHeading, body: curLines.join('\n').trim() })
        }
        curHeading = m[1].trim()
        curLines = []
        continue
      }
    }
    if (curHeading !== null) curLines.push(line)
  }
  if (curHeading !== null) {
    subs.push({ heading: curHeading, body: curLines.join('\n').trim() })
  }
  return subs
}

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|'
      i++
      continue
    }
    if (trimmed[i] === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += trimmed[i]
  }
  cells.push(cur.trim())
  return cells
}

function parseFirstMarkdownTable(body: string): { headers: string[]; rows: string[][] } | null {
  const lines = body.split(/\r?\n/)
  let inFence = false
  for (let i = 0; i < lines.length - 1; i++) {
    if (/^\s*```/.test(lines[i])) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const headerLine = lines[i].trim()
    const dividerLine = lines[i + 1]?.trim() ?? ''
    if (!headerLine.startsWith('|') || !/^\|?\s*:?-{2,}/.test(dividerLine)) continue
    const headers = splitMarkdownTableRow(headerLine).map((h) => stripInlineMarkdown(h))
    const rows: string[][] = []
    for (let j = i + 2; j < lines.length; j++) {
      const rowLine = lines[j].trim()
      if (!rowLine.startsWith('|')) break
      rows.push(splitMarkdownTableRow(rowLine))
    }
    return { headers, rows }
  }
  return null
}

function extractFrontMetadata(markdown: string): { title: string; fields: Map<string, string> } {
  const lines = markdown.split(/\r?\n/)
  const fields = new Map<string, string>()
  let title = ''
  let inFence = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (/^##\s+/.test(line)) break
    if (!title) {
      const h1 = /^#\s+(.+?)\s*$/.exec(line)
      if (h1) {
        title = h1[1].replace(/^Task Plan:\s*/i, '').trim()
        continue
      }
    }
    const fm = /^([A-Za-z][A-Za-z0-9 /_-]*?):\s*(.*?)\s*$/.exec(line)
    if (fm) {
      const key = fm[1].trim().toLowerCase()
      if (!fields.has(key)) fields.set(key, fm[2].trim())
    }
  }
  return { title, fields }
}

function parseBulletOrLabelField(sectionBody: string, labels: readonly string[]): string | null {
  const lines = sectionBody.split(/\r?\n/)
  let inFence = false
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`^\\s*(?:[-*]\\s+)?${escaped}:\\s*(.*?)\\s*$`, 'i')
    inFence = false
    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const m = re.exec(line)
      if (m) return m[1].trim()
    }
  }
  return null
}

function parseCommandsField(rawValue: string): { ok: true; commands: string[] } | { ok: false; reason: string } {
  const trimmed = rawValue.trim()
  if (!trimmed) return { ok: false, reason: 'Commands field is empty' }
  if (hasPlaceholder(trimmed)) return { ok: false, reason: 'Commands field contains unresolved placeholder' }
  if (NONE_OR_NA_RE.test(trimmed)) return { ok: true, commands: [] }

  // Strip trailing parenthetical annotations like `（健康信号：`0 failed`）。` before extracting commands.
  const withoutNotes = stripTrailingParenthetical(trimmed).replace(/[。]+$/, '').trim()
  if (!withoutNotes) return { ok: false, reason: 'Commands field contains no executable commands' }

  const backticked: string[] = []
  const btRe = /`([^`]+)`/g
  let m: RegExpExecArray | null
  while ((m = btRe.exec(withoutNotes)) !== null) {
    const cmd = m[1].trim()
    if (cmd) backticked.push(cmd)
  }
  if (backticked.length > 0) {
    return { ok: true, commands: dedupePreserveOrder(backticked) }
  }

  const parts = withoutNotes
    .split(/\s*(?:&&|;)\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0) return { ok: false, reason: 'Commands field contains no executable commands' }
  return { ok: true, commands: dedupePreserveOrder(parts) }
}

function parseIdTokenList(
  rawCell: string,
  allowedRe: RegExp,
  options: { allowNone?: boolean } = {},
): { ok: true; ids: string[] } | { ok: false; invalidTokens: string[] } {
  const cleaned = stripInlineMarkdown(rawCell).trim()
  if (!cleaned) return { ok: false, invalidTokens: ['(empty)'] }
  if (hasPlaceholder(cleaned)) return { ok: false, invalidTokens: [cleaned] }
  if (options.allowNone && NONE_OR_NA_RE.test(cleaned)) {
    return { ok: true, ids: [] }
  }
  const tokens = cleaned
    .split(/[,;、\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (tokens.length === 0) return { ok: false, invalidTokens: ['(empty)'] }
  const ids: string[] = []
  const invalidTokens: string[] = []
  for (const tok of tokens) {
    if (!allowedRe.test(tok)) {
      invalidTokens.push(tok)
    } else {
      ids.push(tok)
    }
  }
  if (invalidTokens.length > 0) return { ok: false, invalidTokens }
  return { ok: true, ids: dedupePreserveOrder(ids) }
}

function findGraphCycles(adjacency: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const cycles: string[][] = []
  const seenSig = new Set<string>()
  const visiting: string[] = []
  const visitingSet = new Set<string>()
  const visited = new Set<string>()

  const dfs = (node: string) => {
    if (visitingSet.has(node)) {
      const idx = visiting.indexOf(node)
      const cycle = [...visiting.slice(idx), node]
      const sig = cycle.join(' -> ')
      if (!seenSig.has(sig)) {
        seenSig.add(sig)
        cycles.push(cycle)
      }
      return
    }
    if (visited.has(node)) return
    visiting.push(node)
    visitingSet.add(node)
    for (const next of adjacency.get(node) ?? []) {
      if (adjacency.has(next)) dfs(next)
    }
    visiting.pop()
    visitingSet.delete(node)
    visited.add(node)
  }

  for (const node of adjacency.keys()) dfs(node)
  return cycles
}

function computeReachability(adjacency: ReadonlyMap<string, ReadonlySet<string>>): Map<string, Set<string>> {
  const reach = new Map<string, Set<string>>()
  for (const start of adjacency.keys()) {
    const visited = new Set<string>()
    const stack = [...(adjacency.get(start) ?? [])]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (visited.has(cur)) continue
      visited.add(cur)
      for (const nxt of adjacency.get(cur) ?? []) {
        if (!visited.has(nxt)) stack.push(nxt)
      }
    }
    reach.set(start, visited)
  }
  return reach
}

// ---------------------------------------------------------------------------
// Core parser & validator
// ---------------------------------------------------------------------------

/**
 * Validates and parses a plan bundle in memory, returning either `{ ok: true, graph }` or
 * `{ ok: false, issues }` with every detected structural, dependency, or write-set collision error.
 */
export function validatePlanGraph(
  input: PlanGraphInput,
  options: PlanGraphOptions = {},
): PlanGraphValidationResult {
  const issues: PlanGraphIssue[] = []
  const verifierTestPaths =
    options.verifierTestPaths !== undefined
      ? validateVerifierTestPaths(options.verifierTestPaths)
      : [...DEFAULT_VERIFIER_TEST_PATHS]

  const masterMarkdown = typeof input.masterMarkdown === 'string' ? input.masterMarkdown : ''
  if (!masterMarkdown.trim()) {
    issues.push({ code: 'MISSING_PLAN_MD', message: 'plan.md is empty or missing', file: 'plan.md' })
    return { ok: false, graph: null, issues }
  }

  const masterMeta = extractFrontMetadata(masterMarkdown)
  const planType = masterMeta.fields.get('type')?.toLowerCase() ?? null
  const h2Sections = parseH2Sections(masterMarkdown)

  // 1. Locate `### Deliverable Map` under an accepted parent `##` heading.
  let deliverableMapHeading: string | null = null
  let deliverableMapBody: string | null = null
  for (const sec of h2Sections) {
    if (!PARENT_HEADING_SET.has(sec.heading.toLowerCase())) continue
    const subs = parseH3Subsections(sec.body)
    const mapSub = subs.find((s) => s.heading.toLowerCase() === 'deliverable map')
    if (mapSub) {
      deliverableMapHeading = sec.heading
      deliverableMapBody = mapSub.body
      break
    }
  }

  if (!deliverableMapHeading || deliverableMapBody === null) {
    issues.push({
      code: 'MISSING_DELIVERABLE_MAP',
      file: 'plan.md',
      message: `plan.md must contain a "### Deliverable Map" subsection under one of: ${DELIVERABLE_MAP_PARENT_HEADINGS.join(', ')}`,
    })
  }

  interface RawDeliverable {
    id: string
    taskIds: string[]
    dependsOn: string[]
    gateAfter: string | null
    summary: string
  }
  const rawDeliverables: RawDeliverable[] = []
  const deliverableIdSet = new Set<string>()
  const taskToDeliverable = new Map<string, string>()

  if (deliverableMapBody !== null) {
    const table = parseFirstMarkdownTable(deliverableMapBody)
    if (!table) {
      issues.push({
        code: 'MISSING_DELIVERABLE_MAP',
        file: 'plan.md',
        message: '"### Deliverable Map" must contain a Markdown table with 5 fixed columns: Deliverable | Tasks | Depends on | Gate after | Summary',
      })
    } else {
      const normalizedHeaders = table.headers.map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim())
      const columnsValid =
        normalizedHeaders.length === EXPECTED_COLUMNS.length &&
        EXPECTED_COLUMNS.every((col, idx) => normalizedHeaders[idx] === col)
      if (!columnsValid) {
        issues.push({
          code: 'INVALID_DELIVERABLE_MAP_COLUMNS',
          file: 'plan.md',
          message: `Deliverable Map columns must be exactly "Deliverable | Tasks | Depends on | Gate after | Summary" (found: ${table.headers.join(' | ')})`,
        })
      } else if (table.rows.length === 0) {
        issues.push({
          code: 'EMPTY_DELIVERABLE_MAP',
          file: 'plan.md',
          message: 'Deliverable Map table must contain at least one deliverable row',
        })
      } else {
        for (let rowIdx = 0; rowIdx < table.rows.length; rowIdx++) {
          const row = table.rows[rowIdx]
          if (row.length !== 5) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              message: `Deliverable Map row ${rowIdx + 1} has ${row.length} columns (expected 5)`,
            })
            continue
          }
          const id = stripInlineMarkdown(row[0]).trim()
          if (!DELIVERABLE_ID_RE.test(id)) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              message: `Invalid Deliverable ID "${id}" in row ${rowIdx + 1} (expected D-NNN)`,
            })
            continue
          }
          if (deliverableIdSet.has(id)) {
            issues.push({
              code: 'DUPLICATE_DELIVERABLE_ID',
              file: 'plan.md',
              id,
              message: `Duplicate Deliverable ID "${id}" in Deliverable Map`,
            })
            continue
          }
          deliverableIdSet.add(id)

          const parsedTasks = parseIdTokenList(row[1], TASK_ID_RE, { allowNone: false })
          if (!parsedTasks.ok) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              id,
              message: `Deliverable ${id} has invalid Tasks column (${parsedTasks.invalidTokens.join(', ')})`,
            })
            continue
          }
          const rawTaskTokens = stripInlineMarkdown(row[1])
            .trim()
            .split(/[,;、\s]+/)
            .map((t) => t.trim())
            .filter(Boolean)
          if (rawTaskTokens.length !== parsedTasks.ids.length) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              id,
              message: `Deliverable ${id} lists duplicate task IDs in Tasks column`,
            })
            continue
          }
          let multiOwnerError = false
          for (const tid of parsedTasks.ids) {
            const existingOwner = taskToDeliverable.get(tid)
            if (existingOwner && existingOwner !== id) {
              issues.push({
                code: 'TASK_MULTI_DELIVERABLE',
                file: 'plan.md',
                id: tid,
                message: `Task ${tid} is assigned to multiple Deliverables (${existingOwner} and ${id})`,
              })
              multiOwnerError = true
            } else {
              taskToDeliverable.set(tid, id)
            }
          }
          if (multiOwnerError) continue

          const parsedDeps = parseIdTokenList(row[2], /^(?:D|GATE)-\d{3}$/, { allowNone: true })
          if (!parsedDeps.ok) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              id,
              message: `Deliverable ${id} has invalid Depends on entries (${parsedDeps.invalidTokens.join(', ')})`,
            })
            continue
          }

          const rawGateAfter = stripInlineMarkdown(row[3]).trim()
          let gateAfter: string | null = null
          if (!rawGateAfter || hasPlaceholder(rawGateAfter)) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              id,
              message: `Deliverable ${id} has missing or placeholder Gate after cell`,
            })
            continue
          }
          if (!NONE_OR_NA_RE.test(rawGateAfter)) {
            if (!GATE_ID_RE.test(rawGateAfter)) {
              issues.push({
                code: 'INVALID_DELIVERABLE_ROW',
                file: 'plan.md',
                id,
                message: `Deliverable ${id} has invalid Gate after value "${rawGateAfter}" (expected GATE-NNN or None)`,
              })
              continue
            }
            gateAfter = rawGateAfter
          }

          const summary = stripInlineMarkdown(row[4]).trim()
          if (!summary || hasPlaceholder(summary)) {
            issues.push({
              code: 'INVALID_DELIVERABLE_ROW',
              file: 'plan.md',
              id,
              message: `Deliverable ${id} has empty or placeholder Summary`,
            })
            continue
          }

          rawDeliverables.push({
            id,
            taskIds: parsedTasks.ids,
            dependsOn: parsedDeps.ids,
            gateAfter,
            summary,
          })
        }
      }
    }
  }

  // 2. Parse `## Human Checkpoints` -> `### GATE-\d{3}` subsections.
  const gates: PlanGateNode[] = []
  const gatesById: Record<string, PlanGateNode> = {}
  const checkpointsSection = h2Sections.find((s) => s.heading.toLowerCase() === 'human checkpoints')
  if (checkpointsSection) {
    const subs = parseH3Subsections(checkpointsSection.body)
    for (const sub of subs) {
      const gateMatch = /^(GATE-\d{3})(?:\b|$)/.exec(sub.heading)
      if (!gateMatch) continue
      const gateId = gateMatch[1]
      if (gatesById[gateId]) {
        issues.push({
          code: 'DUPLICATE_GATE_ID',
          file: 'plan.md',
          id: gateId,
          message: `Duplicate checkpoint definition "${gateId}" under Human Checkpoints`,
        })
        continue
      }

      const rawDeps = parseBulletOrLabelField(sub.body, ['Depends on'])
      const rawEvidence = parseBulletOrLabelField(sub.body, ['Evidence'])
      const rawUnlocks = parseBulletOrLabelField(sub.body, ['Unlocks'])

      if (rawDeps === null || !rawDeps.trim()) {
        issues.push({
          code: 'MISSING_GATE_FIELD',
          file: 'plan.md',
          id: gateId,
          message: `${gateId} is missing required "- Depends on:" field`,
        })
      }
      if (rawEvidence === null || !rawEvidence.trim() || hasPlaceholder(rawEvidence)) {
        issues.push({
          code: 'MISSING_GATE_FIELD',
          file: 'plan.md',
          id: gateId,
          message: `${gateId} is missing or has placeholder "- Evidence:" field`,
        })
      }
      if (rawUnlocks === null || !rawUnlocks.trim() || hasPlaceholder(rawUnlocks)) {
        issues.push({
          code: 'MISSING_GATE_FIELD',
          file: 'plan.md',
          id: gateId,
          message: `${gateId} is missing or has placeholder "- Unlocks:" field`,
        })
      }
      if (!rawDeps?.trim() || !rawEvidence?.trim() || !rawUnlocks?.trim()) continue

      // Parse gate Depends on (strict ID list or None)
      let gateDeps: string[] = []
      const depsHead = stripTrailingParenthetical(stripInlineMarkdown(rawDeps))
      if (hasPlaceholder(rawDeps)) {
        issues.push({
          code: 'INVALID_GATE_FIELD',
          file: 'plan.md',
          id: gateId,
          message: `${gateId} "- Depends on:" contains unresolved placeholder`,
        })
        continue
      }
      const parsedGateDeps = parseIdTokenList(depsHead, /^(?:D|GATE|TASK)-\d{3}$/, { allowNone: true })
      if (!parsedGateDeps.ok) {
        issues.push({
          code: 'INVALID_GATE_FIELD',
          file: 'plan.md',
          id: gateId,
          message: `${gateId} "- Depends on:" has invalid entries (${parsedGateDeps.invalidTokens.join(', ')})`,
        })
        continue
      }
      gateDeps = parsedGateDeps.ids

      // Parse gate Unlocks (binding plan.md approval condition #5: extract D-\d{3} and treat
      // terminal `Initiative completion` / `None` as an empty downstream list).
      const unlocksHead = stripTrailingParenthetical(stripInlineMarkdown(rawUnlocks))
      const unlocksIds = dedupePreserveOrder(
        [...unlocksHead.matchAll(DELIVERABLE_OR_GATE_ID_RE)].map((m) => m[0]),
      )
      let isTerminal = false
      if (unlocksIds.length === 0) {
        if (TERMINAL_UNLOCKS_RE.test(unlocksHead)) {
          isTerminal = true
        } else {
          issues.push({
            code: 'INVALID_GATE_FIELD',
            file: 'plan.md',
            id: gateId,
            message: `${gateId} "- Unlocks:" must list D-NNN IDs or terminal "Initiative completion" / "None" (found: "${rawUnlocks}")`,
          })
          continue
        }
      }

      const gateNode: PlanGateNode = {
        id: gateId,
        dependsOn: gateDeps,
        evidence: rawEvidence.trim(),
        unlocks: unlocksIds,
        isTerminal,
      }
      gates.push(gateNode)
      gatesById[gateId] = gateNode
    }
  }

  // 3. Parse `plans/tasks/TASK-*.md` (and any `plans/**/*.md` defining `ID: TASK-\d{3}`).
  const sortedChildPaths = Object.keys(input.childFiles).sort(compareCodePoints)
  const parsedTasksById = new Map<string, PlanTaskNode>()

  for (const relPath of sortedChildPaths) {
    const content = input.childFiles[relPath]
    const meta = extractFrontMetadata(content)
    const rawId = meta.fields.get('id') ?? ''
    const isTaskFilename = /^plans\/tasks\/TASK-[^/]+\.md$/i.test(relPath)
    const isTaskById = TASK_ID_RE.test(rawId)
    if (!isTaskFilename && !isTaskById) continue

    if (!TASK_ID_RE.test(rawId)) {
      issues.push({
        code: 'INVALID_TASK_METADATA',
        file: relPath,
        message: `Task file "${relPath}" has missing or invalid ID "${rawId}" (expected TASK-NNN)`,
      })
      continue
    }
    const taskId = rawId
    if (parsedTasksById.has(taskId)) {
      issues.push({
        code: 'DUPLICATE_TASK_ID',
        file: relPath,
        id: taskId,
        message: `Duplicate task ID "${taskId}" across multiple task files`,
      })
      continue
    }

    const ownerDeliverableId = taskToDeliverable.get(taskId)
    if (!ownerDeliverableId) {
      issues.push({
        code: 'ORPHAN_TASK_FILE',
        file: relPath,
        id: taskId,
        message: `Orphan task file "${relPath}" (${taskId}) does not belong to any Deliverable in plan.md`,
      })
      continue
    }

    // Status (strictly BLOCKED | READY FOR ENGINEER | READY FOR AGENT)
    const rawStatus = (meta.fields.get('status') ?? '').trim().toUpperCase()
    if (!STATUS_SET.has(rawStatus)) {
      issues.push({
        code: 'INVALID_TASK_STATUS',
        file: relPath,
        id: taskId,
        message: `${taskId} has invalid Status "${meta.fields.get('status') ?? ''}" (must be one of: ${ALLOWED_TASK_STATUSES.join(', ')})`,
      })
      continue
    }
    const status = rawStatus as PlanTaskStatus

    // Depends on
    const rawDependsOn = meta.fields.get('depends on')
    if (rawDependsOn === undefined || !rawDependsOn.trim()) {
      issues.push({
        code: 'INVALID_TASK_METADATA',
        file: relPath,
        id: taskId,
        message: `${taskId} is missing required "Depends on:" header`,
      })
      continue
    }
    const parsedTaskDeps = parseIdTokenList(rawDependsOn, /^(?:TASK|GATE|D)-\d{3}$/, { allowNone: true })
    if (!parsedTaskDeps.ok) {
      issues.push({
        code: 'INVALID_TASK_METADATA',
        file: relPath,
        id: taskId,
        message: `${taskId} has invalid "Depends on:" entries (${parsedTaskDeps.invalidTokens.join(', ')})`,
      })
      continue
    }

    // Parallel group
    const rawParallelGroup = meta.fields.get('parallel group')
    if (rawParallelGroup === undefined || !rawParallelGroup.trim() || hasPlaceholder(rawParallelGroup)) {
      issues.push({
        code: 'INVALID_TASK_METADATA',
        file: relPath,
        id: taskId,
        message: `${taskId} is missing or has placeholder "Parallel group:" header`,
      })
      continue
    }
    const parallelGroup = NONE_OR_NA_RE.test(rawParallelGroup.trim()) ? null : rawParallelGroup.trim()

    // Expected write set (machine-readable path/glob validation)
    const rawWriteSet = meta.fields.get('expected write set')
    if (rawWriteSet === undefined) {
      issues.push({
        code: 'INVALID_WRITE_SET',
        file: relPath,
        id: taskId,
        message: `${taskId} is missing required "Expected write set:" header`,
      })
      continue
    }
    const parsedWriteSet = parseMachineReadablePathList(rawWriteSet, { allowNone: true })
    if (!parsedWriteSet.ok) {
      issues.push({
        code: 'INVALID_WRITE_SET',
        file: relPath,
        id: taskId,
        message: `${taskId} "Expected write set:" must list machine-readable paths/globs (${parsedWriteSet.reason})`,
      })
      continue
    }

    // Protected files/surfaces (binding approval constraint #2: machine-readable path/glob validation!)
    const rawProtected = meta.fields.get('protected files/surfaces')
    if (rawProtected === undefined) {
      issues.push({
        code: 'INVALID_PROTECTED_FILES',
        file: relPath,
        id: taskId,
        message: `${taskId} is missing required "Protected files/surfaces:" header`,
      })
      continue
    }
    const parsedProtected = parseMachineReadablePathList(rawProtected, { allowNone: true })
    if (!parsedProtected.ok) {
      issues.push({
        code: 'INVALID_PROTECTED_FILES',
        file: relPath,
        id: taskId,
        message: `${taskId} "Protected files/surfaces:" must list machine-readable paths/globs (${parsedProtected.reason})`,
      })
      continue
    }

    // ## Tests and Evals section
    const taskSections = parseH2Sections(content)
    const testsSection = taskSections.find((s) => s.heading.toLowerCase() === 'tests and evals')
    if (!testsSection || !testsSection.body.trim()) {
      issues.push({
        code: 'MISSING_TESTS_SECTION',
        file: relPath,
        id: taskId,
        message: `${taskId} is missing required "## Tests and Evals" section`,
      })
      continue
    }

    const rawCommands = parseBulletOrLabelField(testsSection.body, ['Commands'])
    if (rawCommands === null) {
      issues.push({
        code: 'INVALID_TEST_COMMANDS',
        file: relPath,
        id: taskId,
        message: `${taskId} "## Tests and Evals" is missing "- Commands:"`,
      })
      continue
    }
    const parsedCommands = parseCommandsField(rawCommands)
    if (!parsedCommands.ok) {
      issues.push({
        code: 'INVALID_TEST_COMMANDS',
        file: relPath,
        id: taskId,
        message: `${taskId} has invalid "- Commands:" (${parsedCommands.reason})`,
      })
      continue
    }

    const rawTestFiles = parseBulletOrLabelField(testsSection.body, [
      'Test files to add/update',
      'Test files',
    ])
    if (rawTestFiles === null) {
      issues.push({
        code: 'INVALID_TEST_FILES',
        file: relPath,
        id: taskId,
        message: `${taskId} "## Tests and Evals" is missing "- Test files to add/update:" (or "- Test files:")`,
      })
      continue
    }
    const parsedTestFiles = parseMachineReadablePathList(rawTestFiles, { allowNone: true })
    if (!parsedTestFiles.ok) {
      issues.push({
        code: 'INVALID_TEST_FILES',
        file: relPath,
        id: taskId,
        message: `${taskId} has invalid "- Test files to add/update:" (${parsedTestFiles.reason})`,
      })
      continue
    }

    const taskAllowedTestPaths = computeAllowedTestPaths(
      verifierTestPaths,
      parsedTestFiles.paths,
      parsedProtected.paths,
    )

    parsedTasksById.set(taskId, {
      id: taskId,
      file: relPath,
      title: meta.title || taskId,
      status,
      deliverableId: ownerDeliverableId,
      parent: meta.fields.get('parent')?.trim() || null,
      dependsOn: parsedTaskDeps.ids,
      parallelGroup,
      expectedWriteSet: parsedWriteSet.paths,
      protectedFiles: parsedProtected.paths,
      verifyCommands: parsedCommands.commands,
      testFiles: parsedTestFiles.paths,
      allowedTestPaths: taskAllowedTestPaths,
      readonlyTestOnly: taskAllowedTestPaths.length === 0,
    })
  }

  // 4. Verify every TASK listed in Deliverable Map has a parsed task file.
  for (const rawDel of rawDeliverables) {
    for (const tid of rawDel.taskIds) {
      if (!parsedTasksById.has(tid)) {
        // Only emit MISSING_TASK_FILE if we didn't already fail parsing a file for this taskId.
        const alreadyReported = issues.some((iss) => iss.id === tid)
        if (!alreadyReported) {
          issues.push({
            code: 'MISSING_TASK_FILE',
            file: 'plan.md',
            id: tid,
            message: `Deliverable ${rawDel.id} references ${tid}, but no valid plans/tasks/ file defines ${tid}`,
          })
        }
      }
    }
  }

  // 5. Verify all dependency references across Deliverables, Gates, and Tasks exist.
  for (const rawDel of rawDeliverables) {
    for (const dep of rawDel.dependsOn) {
      const exists = DELIVERABLE_ID_RE.test(dep) ? deliverableIdSet.has(dep) : Boolean(gatesById[dep])
      if (!exists) {
        issues.push({
          code: 'UNKNOWN_DEPENDENCY',
          file: 'plan.md',
          id: rawDel.id,
          message: `Deliverable ${rawDel.id} depends on unknown ID "${dep}"`,
        })
      }
    }
    if (rawDel.gateAfter && !gatesById[rawDel.gateAfter]) {
      issues.push({
        code: 'UNKNOWN_DEPENDENCY',
        file: 'plan.md',
        id: rawDel.id,
        message: `Deliverable ${rawDel.id} references unknown Gate after "${rawDel.gateAfter}"`,
      })
    }
  }

  for (const gate of gates) {
    for (const dep of gate.dependsOn) {
      const exists = DELIVERABLE_ID_RE.test(dep)
        ? deliverableIdSet.has(dep)
        : GATE_ID_RE.test(dep)
          ? Boolean(gatesById[dep])
          : parsedTasksById.has(dep)
      if (!exists) {
        issues.push({
          code: 'UNKNOWN_DEPENDENCY',
          file: 'plan.md',
          id: gate.id,
          message: `Checkpoint ${gate.id} depends on unknown ID "${dep}"`,
        })
      }
    }
    for (const target of gate.unlocks) {
      const exists = DELIVERABLE_ID_RE.test(target) ? deliverableIdSet.has(target) : Boolean(gatesById[target])
      if (!exists) {
        issues.push({
          code: 'UNKNOWN_DEPENDENCY',
          file: 'plan.md',
          id: gate.id,
          message: `Checkpoint ${gate.id} unlocks unknown ID "${target}"`,
        })
      }
    }
  }

  for (const task of parsedTasksById.values()) {
    for (const dep of task.dependsOn) {
      const exists = TASK_ID_RE.test(dep)
        ? parsedTasksById.has(dep)
        : GATE_ID_RE.test(dep)
          ? Boolean(gatesById[dep])
          : deliverableIdSet.has(dep)
      if (!exists) {
        issues.push({
          code: 'UNKNOWN_DEPENDENCY',
          file: task.file,
          id: task.id,
          message: `Task ${task.id} depends on unknown ID "${dep}"`,
        })
      }
    }
  }

  // 6. Build Deliverable + Gate dependency graph (edge u -> v means u must finish before v).
  const orchestrationAdj = new Map<string, Set<string>>()
  const ensureOrchNode = (id: string) => {
    if (!orchestrationAdj.has(id)) orchestrationAdj.set(id, new Set())
    return orchestrationAdj.get(id)!
  }
  for (const rawDel of rawDeliverables) ensureOrchNode(rawDel.id)
  for (const gate of gates) ensureOrchNode(gate.id)

  for (const rawDel of rawDeliverables) {
    for (const dep of rawDel.dependsOn) {
      if (orchestrationAdj.has(dep)) ensureOrchNode(dep).add(rawDel.id)
    }
    if (rawDel.gateAfter && orchestrationAdj.has(rawDel.gateAfter)) {
      ensureOrchNode(rawDel.id).add(rawDel.gateAfter)
    }
  }
  for (const gate of gates) {
    for (const dep of gate.dependsOn) {
      if (orchestrationAdj.has(dep)) {
        ensureOrchNode(dep).add(gate.id)
      } else if (TASK_ID_RE.test(dep)) {
        const owner = taskToDeliverable.get(dep)
        if (owner && orchestrationAdj.has(owner)) ensureOrchNode(owner).add(gate.id)
      }
    }
    for (const unlocked of gate.unlocks) {
      if (orchestrationAdj.has(unlocked)) ensureOrchNode(gate.id).add(unlocked)
    }
  }

  for (const cycle of findGraphCycles(orchestrationAdj)) {
    issues.push({
      code: 'DEPENDENCY_CYCLE',
      file: 'plan.md',
      message: `Dependency cycle in Deliverable/Gate graph: ${cycle.join(' -> ')}`,
      details: { cycle },
    })
  }

  // 7. Build Task + Gate dependency graph and check for task cycles.
  const taskAdj = new Map<string, Set<string>>()
  const ensureTaskNode = (id: string) => {
    if (!taskAdj.has(id)) taskAdj.set(id, new Set())
    return taskAdj.get(id)!
  }
  for (const tid of parsedTasksById.keys()) ensureTaskNode(tid)
  for (const gate of gates) ensureTaskNode(gate.id)

  const deliverableTasksMap = new Map<string, string[]>()
  for (const rawDel of rawDeliverables) deliverableTasksMap.set(rawDel.id, rawDel.taskIds)

  for (const task of parsedTasksById.values()) {
    for (const dep of task.dependsOn) {
      if (taskAdj.has(dep)) {
        ensureTaskNode(dep).add(task.id)
      } else if (DELIVERABLE_ID_RE.test(dep)) {
        for (const depTask of deliverableTasksMap.get(dep) ?? []) {
          if (taskAdj.has(depTask)) ensureTaskNode(depTask).add(task.id)
        }
      }
    }
  }
  for (const gate of gates) {
    for (const dep of gate.dependsOn) {
      if (taskAdj.has(dep)) {
        ensureTaskNode(dep).add(gate.id)
      } else if (DELIVERABLE_ID_RE.test(dep)) {
        for (const depTask of deliverableTasksMap.get(dep) ?? []) {
          if (taskAdj.has(depTask)) ensureTaskNode(depTask).add(gate.id)
        }
      }
    }
  }
  for (const rawDel of rawDeliverables) {
    if (rawDel.gateAfter && taskAdj.has(rawDel.gateAfter)) {
      for (const tid of rawDel.taskIds) {
        if (taskAdj.has(tid)) ensureTaskNode(tid).add(rawDel.gateAfter)
      }
    }
  }

  for (const cycle of findGraphCycles(taskAdj)) {
    issues.push({
      code: 'DEPENDENCY_CYCLE',
      message: `Dependency cycle in Task/Gate graph: ${cycle.join(' -> ')}`,
      details: { cycle },
    })
  }

  // 7b. Detect cross-layer cycles where a Task in Deliverable B depends on a Task in Deliverable A
  // while Deliverable A already depends on Deliverable B.
  const orchReachPre = computeReachability(orchestrationAdj)
  for (const task of parsedTasksById.values()) {
    for (const dep of task.dependsOn) {
      const depDeliverable = TASK_ID_RE.test(dep)
        ? taskToDeliverable.get(dep)
        : DELIVERABLE_ID_RE.test(dep)
          ? dep
          : undefined
      if (!depDeliverable || depDeliverable === task.deliverableId) continue
      if (orchReachPre.get(task.deliverableId)?.has(depDeliverable)) {
        issues.push({
          code: 'DEPENDENCY_CYCLE',
          file: task.file,
          id: task.id,
          message: `Cross-layer dependency cycle: ${task.id} (${task.deliverableId}) depends on ${dep} (${depDeliverable}), but ${depDeliverable} depends on ${task.deliverableId}`,
          details: { task: task.id, taskDeliverable: task.deliverableId, dep, depDeliverable },
        })
      }
    }
  }

  // 8. Assemble Deliverable nodes & check write-set collisions.
  const deliverables: PlanDeliverableNode[] = []
  const deliverablesById: Record<string, PlanDeliverableNode> = {}
  const tasks: PlanTaskNode[] = []
  const tasksById: Record<string, PlanTaskNode> = {}

  for (const rawDel of rawDeliverables) {
    const delTasks = rawDel.taskIds
      .map((tid) => parsedTasksById.get(tid))
      .filter((t): t is PlanTaskNode => t !== undefined)
    const expectedWriteSet = dedupePreserveOrder(delTasks.flatMap((t) => t.expectedWriteSet))
    const protectedFiles = dedupePreserveOrder(delTasks.flatMap((t) => t.protectedFiles))
    const verifyCommands = dedupePreserveOrder(delTasks.flatMap((t) => t.verifyCommands))
    const testFiles = dedupePreserveOrder(delTasks.flatMap((t) => t.testFiles))
    const allowedTestPaths = computeAllowedTestPaths(verifierTestPaths, testFiles, protectedFiles)

    const node: PlanDeliverableNode = {
      id: rawDel.id,
      summary: rawDel.summary,
      taskIds: rawDel.taskIds,
      tasks: delTasks,
      dependsOn: rawDel.dependsOn,
      gateAfter: rawDel.gateAfter,
      expectedWriteSet,
      protectedFiles,
      verifyCommands,
      testFiles,
      allowedTestPaths,
      readonlyTestOnly: allowedTestPaths.length === 0,
    }
    deliverables.push(node)
    deliverablesById[node.id] = node
    for (const t of delTasks) {
      tasks.push(t)
      tasksById[t.id] = t
    }
  }

  // 8a. Write-set collision check across Deliverables with no ordering dependency.
  const orchReach = computeReachability(orchestrationAdj)
  for (let i = 0; i < deliverables.length; i++) {
    for (let j = i + 1; j < deliverables.length; j++) {
      const a = deliverables[i]
      const b = deliverables[j]
      const ordered = Boolean(orchReach.get(a.id)?.has(b.id) || orchReach.get(b.id)?.has(a.id))
      if (ordered) continue
      outerDel: for (const pa of a.expectedWriteSet) {
        for (const pb of b.expectedWriteSet) {
          if (pathPatternsIntersect(pa, pb)) {
            issues.push({
              code: 'WRITE_SET_COLLISION',
              message: `Parallel Deliverables ${a.id} and ${b.id} have overlapping Expected write sets: "${pa}" vs "${pb}"`,
              details: { left: a.id, right: b.id, patternA: pa, patternB: pb },
            })
            break outerDel
          }
        }
      }
    }
  }

  // 8b. Write-set collision check across tasks sharing the same `Parallel group`.
  const byParallelGroup = new Map<string, PlanTaskNode[]>()
  for (const task of tasks) {
    if (!task.parallelGroup) continue
    const list = byParallelGroup.get(task.parallelGroup) ?? []
    list.push(task)
    byParallelGroup.set(task.parallelGroup, list)
  }
  for (const [group, members] of byParallelGroup) {
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i]
        const b = members[j]
        outerTask: for (const pa of a.expectedWriteSet) {
          for (const pb of b.expectedWriteSet) {
            if (pathPatternsIntersect(pa, pb)) {
              issues.push({
                code: 'WRITE_SET_COLLISION',
                message: `Tasks ${a.id} and ${b.id} in Parallel group "${group}" have overlapping Expected write sets: "${pa}" vs "${pb}"`,
                details: { parallelGroup: group, left: a.id, right: b.id, patternA: pa, patternB: pb },
              })
              break outerTask
            }
          }
        }
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, graph: null, issues }
  }

  const bundleSha256 =
    input.bundleSha256 ??
    planBundleDigest([
      { path: 'plan.md', sha256: computeDocSha256(masterMarkdown) },
      ...sortedChildPaths.map((p) => ({ path: p, sha256: computeDocSha256(input.childFiles[p]) })),
    ])

  return {
    ok: true,
    issues: [],
    graph: {
      planType,
      deliverableMapHeading: deliverableMapHeading!,
      bundleSha256,
      deliverables,
      gates,
      tasks,
      deliverablesById,
      gatesById,
      tasksById,
    },
  }
}

/**
 * Strict parser that throws `PlanGraphError` if any validation issue is detected.
 */
export function parsePlanGraph(input: PlanGraphInput, options: PlanGraphOptions = {}): PlanGraph {
  const result = validatePlanGraph(input, options)
  if (!result.ok) throw new PlanGraphError(result.issues)
  return result.graph
}

function loadPlanDirectoryFiles(planningDir: string): PlanGraphInput {
  let rootSt
  try {
    rootSt = lstatSync(planningDir)
  } catch {
    throw new PlanGraphError([
      { code: 'MISSING_PLAN_MD', message: `Planning directory does not exist: ${planningDir}` },
    ])
  }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new PlanGraphError([
      { code: 'UNSAFE_PLAN_PATH', message: `Planning directory must be a real directory: ${planningDir}` },
    ])
  }
  const realRoot = realpathSync(planningDir)
  const masterPath = join(realRoot, 'plan.md')
  let masterSt
  try {
    masterSt = lstatSync(masterPath)
  } catch {
    throw new PlanGraphError([
      { code: 'MISSING_PLAN_MD', file: 'plan.md', message: `Missing plan.md in ${planningDir}` },
    ])
  }
  if (masterSt.isSymbolicLink() || !masterSt.isFile()) {
    throw new PlanGraphError([
      { code: 'UNSAFE_PLAN_PATH', file: 'plan.md', message: 'plan.md must be a regular non-symlink file' },
    ])
  }
  const masterBuf = readFileSync(masterPath)
  if (masterBuf.length > MAX_INITIATIVE_DOC_BYTES) {
    throw new PlanGraphError([
      { code: 'UNSAFE_PLAN_PATH', file: 'plan.md', message: 'plan.md exceeds 256 KiB limit' },
    ])
  }

  let totalBytes = masterBuf.length
  const bundleEntries: Array<{ path: string; sha256: string }> = [
    { path: 'plan.md', sha256: computeDocSha256(masterBuf) },
  ]
  const childFiles: Record<string, string> = {}

  const plansDir = join(realRoot, 'plans')
  let plansSt
  try {
    plansSt = lstatSync(plansDir)
  } catch {
    plansSt = undefined
  }
  if (plansSt) {
    if (plansSt.isSymbolicLink() || !plansSt.isDirectory()) {
      throw new PlanGraphError([
        { code: 'UNSAFE_PLAN_PATH', file: 'plans', message: 'plans/ must be a real directory' },
      ])
    }
    const walk = (absDir: string, relDir: string, depth: number) => {
      const entries = readdirSync(absDir, { withFileTypes: true })
      for (const entry of entries) {
        const abs = join(absDir, entry.name)
        const rel = `${relDir}/${entry.name}`
        if (entry.isSymbolicLink()) {
          throw new PlanGraphError([
            { code: 'UNSAFE_PLAN_PATH', file: rel, message: `Symbolic links are prohibited inside plans/: ${rel}` },
          ])
        }
        if (isSensitiveSegment(entry.name)) {
          throw new PlanGraphError([
            { code: 'UNSAFE_PLAN_PATH', file: rel, message: `Sensitive path is prohibited inside plans/: ${rel}` },
          ])
        }
        if (entry.isDirectory()) {
          if (depth + 1 >= MAX_INITIATIVE_DOC_DEPTH) {
            throw new PlanGraphError([
              { code: 'UNSAFE_PLAN_PATH', file: rel, message: `plans/ directory nesting too deep: ${rel}` },
            ])
          }
          walk(abs, rel, depth + 1)
          continue
        }
        if (!entry.name.endsWith('.md')) continue
        const segs = rel.split('/')
        if (hasSensitiveSegment(segs) || segs.some((s) => s.startsWith('.'))) {
          throw new PlanGraphError([
            { code: 'UNSAFE_PLAN_PATH', file: rel, message: `Hidden or sensitive Markdown file prohibited: ${rel}` },
          ])
        }
        if (!entry.isFile()) {
          throw new PlanGraphError([
            { code: 'UNSAFE_PLAN_PATH', file: rel, message: `Plan bundle entry must be a regular file: ${rel}` },
          ])
        }
        const buf = readFileSync(abs)
        if (buf.length > MAX_INITIATIVE_DOC_BYTES) {
          throw new PlanGraphError([
            { code: 'UNSAFE_PLAN_PATH', file: rel, message: `Plan document exceeds 256 KiB limit: ${rel}` },
          ])
        }
        totalBytes += buf.length
        if (totalBytes > MAX_INITIATIVE_TOTAL_BYTES) {
          throw new PlanGraphError([
            { code: 'UNSAFE_PLAN_PATH', file: rel, message: 'Plan bundle exceeds 2 MiB aggregate limit' },
          ])
        }
        bundleEntries.push({ path: rel, sha256: computeDocSha256(buf) })
        childFiles[rel] = buf.toString('utf8')
      }
    }
    walk(plansDir, 'plans', 1)
  }

  return {
    masterMarkdown: masterBuf.toString('utf8'),
    childFiles,
    bundleSha256: planBundleDigest(bundleEntries),
  }
}

/**
 * Validates and parses a planning directory (`plan.md` + `plans/**\/*.md`) from disk without throwing
 * on plan-level validation errors (returns `{ ok: false, issues }`).
 */
export function validatePlanGraphFromDir(
  planningDir: string,
  options: PlanGraphOptions = {},
): PlanGraphValidationResult {
  try {
    const input = loadPlanDirectoryFiles(planningDir)
    return validatePlanGraph(input, options)
  } catch (err) {
    if (err instanceof PlanGraphError) {
      return { ok: false, graph: null, issues: err.issues }
    }
    throw err
  }
}

/**
 * Strictly parses a planning directory (`plan.md` + `plans/**\/*.md`) from disk, throwing `PlanGraphError` on any violation.
 */
export function parsePlanGraphFromDir(planningDir: string, options: PlanGraphOptions = {}): PlanGraph {
  const input = loadPlanDirectoryFiles(planningDir)
  return parsePlanGraph(input, options)
}
