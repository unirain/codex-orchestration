import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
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

export const MAX_READ_FILE_BYTES = 64 * 1024
export const MAX_SEARCH_RESULTS = 50
export const MAX_SEARCH_FILE_BYTES = 256 * 1024
export const MAX_SEARCH_TOTAL_BYTES = 64 * 1024
export const MAX_INITIATIVE_DOC_BYTES = 256 * 1024
export const DEFAULT_LIST_FILES_LIMIT = 500
export const MAX_LIST_FILES_LIMIT = 2000

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/

export type InitiativeFsOperation =
  | 'listFiles'
  | 'readFile'
  | 'search'
  | 'writeDoc'
  | 'listDocs'
  | 'readDoc'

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

export interface ListFilesOptions extends InitiativeFsCommonOptions {
  subPath?: string
  limit?: number
}

export interface ListFilesResult {
  files: string[]
  truncated: boolean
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

export interface SearchOptions extends InitiativeFsCommonOptions {
  subPath?: string
  maxResults?: number
  maxFileBytes?: number
  maxTotalBytes?: number
  caseSensitive?: boolean
}

export interface SearchMatch {
  path: string
  line: number
  text: string
}

export interface SearchResult {
  query: string
  matches: SearchMatch[]
  truncated: boolean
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
  filename: string
  path: string
  bytes: number
  sha256: string
}

export interface ReadInitiativeDocResult {
  filename: string
  path: string
  content: string
  bytes: number
  sha256: string
  truncated: boolean
}

export function computeDocSha256(content: string | Buffer): string {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
  return createHash('sha256').update(buf).digest('hex')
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

function isSensitiveSegment(segment: string): boolean {
  const lower = segment.trim().toLowerCase()
  if (!lower) return false
  if (lower === '.git') return true
  if (lower === '.env' || lower.startsWith('.env.')) return true
  if (lower.endsWith('.pem') || lower.endsWith('.key')) return true
  if (lower.startsWith('id_rsa')) return true
  if (lower.includes('credentials')) return true
  return false
}

function hasSensitiveSegment(segments: readonly string[]): boolean {
  return segments.some((seg) => isSensitiveSegment(seg))
}

function isWithinRealRoot(realRoot: string, realTarget: string): boolean {
  const rootNorm = realRoot.endsWith(sep) && realRoot.length > 1 ? realRoot.slice(0, -1) : realRoot
  if (realTarget === rootNorm) return true
  const prefix = rootNorm === sep ? sep : rootNorm + sep
  return realTarget.startsWith(prefix)
}

function resolveRealRepoDir(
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

function parseRelativeSegments(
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

export function listFiles(repoDir: string, options: ListFilesOptions = {}): ListFilesResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'listFiles', options)
  const limit =
    typeof options.limit === 'number' && Number.isSafeInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, MAX_LIST_FILES_LIMIT)
      : DEFAULT_LIST_FILES_LIMIT

  let startDir = realRepoDir
  let startRelPrefix = ''
  if (options.subPath !== undefined && options.subPath !== '' && options.subPath !== '.') {
    const segments = parseRelativeSegments(options.subPath, 'listFiles', options, false)
    const realSub = walkAndVerifySegments(realRepoDir, segments, options.subPath, 'listFiles', options)
    const subStat = lstatSync(realSub)
    if (!subStat.isDirectory()) {
      failSecurity(options, 'INVALID_PATH', 'listFiles', options.subPath, 'subPath is not a directory')
    }
    startDir = realSub
    startRelPrefix = segments.join('/')
  }

  const files: string[] = []
  let truncated = false
  const visitedDirs = new Set<string>([startDir])

  const walk = (absDir: string, relDir: string) => {
    if (truncated) return
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const entry of entries) {
      if (truncated) return
      if (isSensitiveSegment(entry.name)) continue

      const absEntry = join(absDir, entry.name)
      const relEntry = relDir ? `${relDir}/${entry.name}` : entry.name

      if (entry.isSymbolicLink()) {
        const realEntry = safeRealPathIfInsideRepo(realRepoDir, absEntry)
        if (!realEntry) continue
        let targetStat
        try {
          targetStat = lstatSync(realEntry)
        } catch {
          continue
        }
        if (targetStat.isDirectory()) {
          if (visitedDirs.has(realEntry)) continue
          visitedDirs.add(realEntry)
          walk(realEntry, relEntry)
        } else if (targetStat.isFile()) {
          if (files.length >= limit) {
            truncated = true
            return
          }
          files.push(relEntry)
        }
        continue
      }

      if (entry.isDirectory()) {
        const realSub = safeRealPathIfInsideRepo(realRepoDir, absEntry)
        if (!realSub || visitedDirs.has(realSub)) continue
        visitedDirs.add(realSub)
        walk(absEntry, relEntry)
      } else if (entry.isFile()) {
        if (files.length >= limit) {
          truncated = true
          return
        }
        files.push(relEntry)
      }
    }
  }

  walk(startDir, startRelPrefix)
  return { files, truncated }
}

export function readFile(
  repoDir: string,
  relPath: string,
  options: ReadFileOptions = {},
): ReadFileResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'readFile', options)
  const segments = parseRelativeSegments(relPath, 'readFile', options, false)
  const realTarget = walkAndVerifySegments(realRepoDir, segments, relPath, 'readFile', options)

  const maxBytes =
    typeof options.maxBytes === 'number' && Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0
      ? Math.min(options.maxBytes, MAX_READ_FILE_BYTES)
      : MAX_READ_FILE_BYTES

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

export function search(
  repoDir: string,
  query: string,
  options: SearchOptions = {},
): SearchResult {
  if (typeof query !== 'string' || !query.length) {
    throw new Error('Search query must be a non-empty string')
  }
  const realRepoDir = resolveRealRepoDir(repoDir, 'search', options)
  const maxResults =
    typeof options.maxResults === 'number' && Number.isSafeInteger(options.maxResults) && options.maxResults > 0
      ? Math.min(options.maxResults, MAX_SEARCH_RESULTS)
      : MAX_SEARCH_RESULTS
  const maxFileBytes =
    typeof options.maxFileBytes === 'number' && Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
      ? Math.min(options.maxFileBytes, MAX_SEARCH_FILE_BYTES)
      : MAX_SEARCH_FILE_BYTES
  const maxTotalBytes =
    typeof options.maxTotalBytes === 'number' && Number.isSafeInteger(options.maxTotalBytes) && options.maxTotalBytes > 0
      ? Math.min(options.maxTotalBytes, MAX_SEARCH_TOTAL_BYTES)
      : MAX_SEARCH_TOTAL_BYTES

  const caseSensitive = options.caseSensitive ?? false
  const needle = caseSensitive ? query : query.toLowerCase()
  const secrets = options.secrets ?? []

  let candidateFiles: string[]
  if (options.subPath !== undefined && options.subPath !== '' && options.subPath !== '.') {
    const segments = parseRelativeSegments(options.subPath, 'search', options, false)
    const realSub = walkAndVerifySegments(realRepoDir, segments, options.subPath, 'search', options)
    const subStat = lstatSync(realSub)
    if (subStat.isFile()) {
      candidateFiles = [segments.join('/')]
    } else if (subStat.isDirectory()) {
      candidateFiles = listFiles(repoDir, {
        subPath: options.subPath,
        limit: MAX_LIST_FILES_LIMIT,
        secrets: options.secrets,
        onViolation: options.onViolation,
      }).files
    } else {
      failSecurity(options, 'INVALID_PATH', 'search', options.subPath, 'subPath is neither a file nor a directory')
    }
  } else {
    candidateFiles = listFiles(repoDir, {
      limit: MAX_LIST_FILES_LIMIT,
      secrets: options.secrets,
      onViolation: options.onViolation,
    }).files
  }

  const matches: SearchMatch[] = []
  let totalBytes = 0
  let truncated = false

  for (const relPath of candidateFiles) {
    if (matches.length >= maxResults || totalBytes >= maxTotalBytes) {
      truncated = true
      break
    }

    const absPath = join(realRepoDir, ...relPath.split('/'))
    const realTarget = safeRealPathIfInsideRepo(realRepoDir, absPath)
    if (!realTarget) continue

    let st
    try {
      st = lstatSync(realTarget)
    } catch {
      continue
    }
    if (!st.isFile() || st.size > maxFileBytes) continue

    let rawBuf: Buffer
    try {
      rawBuf = readFileSync(realTarget)
    } catch {
      continue
    }
    if (rawBuf.subarray(0, Math.min(8192, rawBuf.length)).includes(0)) continue

    const lines = rawBuf.toString('utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i]
      const hay = caseSensitive ? lineText : lineText.toLowerCase()
      if (!hay.includes(needle)) continue

      const cleanText = sanitizeSummary(lineText, secrets)
      const entryBytes = Buffer.byteLength(cleanText, 'utf8') + Buffer.byteLength(relPath, 'utf8')
      if (matches.length > 0 && totalBytes + entryBytes > maxTotalBytes) {
        truncated = true
        break
      }

      matches.push({
        path: relPath,
        line: i + 1,
        text: cleanText,
      })
      totalBytes += entryBytes
      if (matches.length >= maxResults) {
        truncated = true
        break
      }
    }
  }

  return {
    query: sanitizeSummary(query, secrets),
    matches,
    truncated,
  }
}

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

function validateDocFilename(
  filename: string,
  operation: InitiativeFsOperation,
  options?: InitiativeFsCommonOptions,
): string {
  if (typeof filename !== 'string' || !filename.trim() || filename.includes('\0')) {
    failSecurity(options, 'INVALID_FILENAME', operation, String(filename), 'Filename is invalid')
  }
  if (filename.includes('..')) {
    failSecurity(options, 'PATH_TRAVERSAL', operation, filename, 'Filename must not contain ..')
  }
  if (filename.includes('/') || filename.includes('\\')) {
    failSecurity(
      options,
      'CROSS_INITIATIVE_WRITE',
      operation,
      filename,
      'Filename must not contain path separators or target another directory',
    )
  }
  if (filename === '.md' || !filename.endsWith('.md') || filename.startsWith('.')) {
    failSecurity(
      options,
      'INVALID_FILENAME',
      operation,
      filename,
      'Only non-hidden .md files are allowed inside docs/initiatives/{slug}/',
    )
  }
  if (isSensitiveSegment(filename)) {
    failSecurity(options, 'SENSITIVE_PATH', operation, filename, 'Sensitive filename is prohibited')
  }
  return filename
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

export function writeDoc(
  repoDir: string,
  slug: string,
  filename: string,
  content: string,
  options: WriteDocOptions = {},
): WriteDocResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'writeDoc', options)
  const validSlug = validateSlug(slug, 'writeDoc', options)
  const validName = validateDocFilename(filename, 'writeDoc', options)

  if (typeof content !== 'string') {
    failSecurity(options, 'INVALID_PATH', 'writeDoc', `${validSlug}/${validName}`, 'Document content must be a string')
  }
  const buf = Buffer.from(content, 'utf8')
  if (buf.length > MAX_INITIATIVE_DOC_BYTES) {
    failSecurity(
      options,
      'DOC_TOO_LARGE',
      'writeDoc',
      `docs/initiatives/${validSlug}/${validName}`,
      `Document exceeds 256 KiB limit (${buf.length} bytes)`,
    )
  }

  const relDisplayPath = `docs/initiatives/${validSlug}/${validName}`
  const slugDir = ensureSafeDirectoryChain(
    realRepoDir,
    ['docs', 'initiatives', validSlug],
    true,
    relDisplayPath,
    'writeDoc',
    options,
  )!

  const targetPath = join(slugDir, validName)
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

  const tmpPath = join(slugDir, `.tmp-${process.pid}-${randomUUID()}.md`)
  let fd: number | undefined
  try {
    fd = openSync(tmpPath, 'wx', 0o644)
    let written = 0
    while (written < buf.length) {
      written += writeSync(fd, buf, written, buf.length - written)
    }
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

export function listInitiativeDocs(
  repoDir: string,
  slug: string,
  options: WriteDocOptions = {},
): InitiativeDocMeta[] {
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
  if (!slugDir) return []

  const entries = readdirSync(slugDir, { withFileTypes: true })
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const docs: InitiativeDocMeta[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue
    if (!entry.name.endsWith('.md') || entry.name.startsWith('.') || entry.name === '.md') continue
    if (isSensitiveSegment(entry.name)) continue

    const abs = join(slugDir, entry.name)
    let st
    try {
      st = lstatSync(abs)
    } catch {
      continue
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_INITIATIVE_DOC_BYTES) continue
    const buf = readFileSync(abs)
    docs.push({
      filename: entry.name,
      path: `docs/initiatives/${validSlug}/${entry.name}`,
      bytes: buf.length,
      sha256: computeDocSha256(buf),
    })
  }
  return docs
}

export function readInitiativeDoc(
  repoDir: string,
  slug: string,
  filename: string,
  options: WriteDocOptions = {},
): ReadInitiativeDocResult {
  const realRepoDir = resolveRealRepoDir(repoDir, 'readDoc', options)
  const validSlug = validateSlug(slug, 'readDoc', options)
  const validName = validateDocFilename(filename, 'readDoc', options)
  const relDisplayPath = `docs/initiatives/${validSlug}/${validName}`

  const slugDir = ensureSafeDirectoryChain(
    realRepoDir,
    ['docs', 'initiatives', validSlug],
    false,
    relDisplayPath,
    'readDoc',
    options,
  )
  if (!slugDir) {
    throw Object.assign(new Error(`Document not found: ${relDisplayPath}`), { code: 'ENOENT' })
  }

  const targetPath = join(slugDir, validName)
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
    filename: validName,
    path: relDisplayPath,
    content,
    bytes: rawBuf.length,
    sha256,
    truncated: false,
  }
}
