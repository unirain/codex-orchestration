import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Domain } from '../domain.ts'
import {
  readHandoffManifest,
  resolveHandoffDir,
  validateInitiativeId,
  validateRevisionId,
  type HandoffManifest,
} from './handoff.ts'
import {
  capUtf8,
  compareCodePoints,
  computeDocSha256,
  hasSensitiveSegment,
  isSensitiveSegment,
  MAX_INITIATIVE_DOC_BYTES,
  MAX_INITIATIVE_DOC_DEPTH,
  MAX_INITIATIVE_TOTAL_BYTES,
  resolveRealRepoDir,
  runIsolatedGit,
} from './initiative-fs.ts'
import {
  DEFAULT_REVISION_ID,
  IDEMPOTENCY_CONFLICT,
  validateSlug,
  type InitiativeDeliverable,
  type InitiativeDeliverableStatus,
  type InitiativeStore,
} from './initiatives.ts'
import type { PlanDeliverableNode, PlanGraph } from './plan-graph.ts'
import { redact } from './supervision.ts'

/**
 * Immutable Design Revisions Manager (`FR-012`, `BR-005`, `DR-001`, `DR-002`, `SEC-002`, `SEC-005`, `AC-008`).
 *
 * Manages SQLite v6 table `host_initiative_revisions` and lifecycle transitions:
 * - `createRevision`: creates `rev-(n+1)` in `status = 'draft'` with an isolated `draftStage`, immediately freezing
 *   pending downstream Deliverable unlocks of the active approved revision (`rev-n`).
 * - `cancelRevision`: transitions `rev-(n+1)` to `cancelled`, atomically restores `docs/initiatives/{slug}/`
 *   byte-for-byte from the frozen snapshot `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/`
 *   (with full symlink/path-chain validation and cleanup of draft-only extra files), and unfreezes `rev-n`.
 * - `approveRevision`: transitions draft to `approved`, marks previous revision `superseded`, rearranges ONLY
 *   unspawned Deliverables while keeping all running/paused tickets 100% immutable on their original revision.
 * - `supersedeTicket`: explicitly replaces an affected ticket via `stop` semantics (never closing remote PR or
 *   deleting remote branch), records `supersededBy` linkage, and optionally exports redacted read-only
 *   `prior-attempt/patch.diff` for the replacement ticket's `/handoff/prior-attempt/patch.diff`.
 */

export const REVISION_STATUSES = ['draft', 'approved', 'superseded', 'cancelled'] as const
export type RevisionStatus = (typeof REVISION_STATUSES)[number]

export const REVISION_DRAFT_STAGES = ['intent', 'spec', 'plan', 'awaiting_approval'] as const
export type RevisionDraftStage = (typeof REVISION_DRAFT_STAGES)[number]

export const INTEGRATION_BRANCH_MODES = ['none', 'created', 'attached'] as const
export type IntegrationBranchMode = (typeof INTEGRATION_BRANCH_MODES)[number]

export const MAX_PRIOR_PATCH_BYTES = 256 * 1024

export type RevisionErrorCode =
  | 'INITIATIVE_NOT_FOUND'
  | 'INITIATIVE_ARCHIVED'
  | 'REVISION_NOT_FOUND'
  | 'REVISION_PRECONDITION_FAILED'
  | 'DRAFT_REVISION_ALREADY_EXISTS'
  | 'NO_ACTIVE_DRAFT_REVISION'
  | 'ILLEGAL_DRAFT_STAGE_TRANSITION'
  | 'IDEMPOTENCY_CONFLICT'
  | 'SNAPSHOT_UNAVAILABLE'
  | 'SNAPSHOT_CORRUPTED'
  | 'SYMLINK_ESCAPE'
  | 'UNSAFE_PATH'
  | 'TICKET_NOT_FOUND'
  | 'TICKET_ALREADY_MERGED'
  | 'INVALID_ARGUMENT'

export class RevisionError extends Error {
  readonly code: RevisionErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: RevisionErrorCode, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`)
    this.name = 'RevisionError'
    this.code = code
    this.details = details
  }
}

export interface InitiativeRevision {
  id: string
  initiativeId: string
  revisionNumber: number
  revisionId: string
  status: RevisionStatus
  draftStage: RevisionDraftStage | null
  snapshotDir: string | null
  planBundleSha256: string | null
  baseCommit: string | null
  integrationBranch: string | null
  integrationBranchMode: IntegrationBranchMode | null
  integrationBranchCreatedByHost: boolean
  reason: string | null
  actor: string | null
  createdAt: number
  updatedAt: number
  approvedAt: number | null
  cancelledAt: number | null
  supersededAt: number | null
  idempotencyKey: string | null
  payloadHash: string | null
}

export interface AffectedRunningDeliverable {
  deliverableId: string
  oldRevisionId: string
  ticketId: string
  changedInNewRevision: boolean
  summary: string
}

export interface CreateRevisionInput {
  id?: string
  initiativeId: string
  draftStage?: RevisionDraftStage
  reason?: string | null
  actor?: string | null
  baseCommit?: string | null
  idempotencyKey?: string | null
}

export interface CreateRevisionResult {
  revision: InitiativeRevision
  frozenRevision: InitiativeRevision
  downstreamFrozen: true
}

export interface CancelRevisionInput {
  id?: string
  initiativeId: string
  revisionId?: string
  reason?: string | null
  actor?: string | null
  idempotencyKey?: string | null
}

export interface CancelRevisionResult {
  cancelledRevision: InitiativeRevision
  restoredRevision: InitiativeRevision
  restoredFiles: string[]
  removedFiles: string[]
  downstreamFrozen: false
}

export interface ApproveRevisionInput {
  id?: string
  initiativeId: string
  revisionId?: string
  snapshotDir: string
  planBundleSha256: string
  baseCommit?: string | null
  actor?: string | null
  planGraph?: PlanGraph | null
  idempotencyKey?: string | null
}

export interface ApproveRevisionResult {
  approvedRevision: InitiativeRevision
  supersededRevision: InitiativeRevision
  immutableRunningDeliverables: InitiativeDeliverable[]
  affectedRunningDeliverables: AffectedRunningDeliverable[]
  supersededUnspawnedDeliverables: InitiativeDeliverable[]
  rearrangedDeliverables: InitiativeDeliverable[]
  downstreamFrozen: false
}

export interface PriorAttemptWorkspace {
  directory: string
  gitDir?: string
  baseCommit?: string | null
  baseBranch?: string | null
  branch?: string | null
}

export interface PriorAttemptPatchResult {
  exported: boolean
  patchPath: string | null
  patchDiff: string | null
  bytes: number
  truncated: boolean
  hiddenSensitiveFiles: number
  reason?: string
}

export interface SupersedeTicketInput {
  id: string
  initiativeId: string
  oldTicketId: string
  reason: string
  actor: string
  targetRevisionId?: string
  includePriorPatch?: boolean
  priorWorkspace?: PriorAttemptWorkspace | null
  replacementTicketId?: string
  replacementDeliverable?: PlanDeliverableNode | null
  replacementTitle?: string
  replacementScope?: string
  stopTicket?: (ticketId: string, reason: string) => Promise<void> | void
  spawnReplacement?: (ctx: {
    initiativeId: string
    oldTicketId: string
    oldDeliverable: InitiativeDeliverable | null
    targetRevision: InitiativeRevision
    priorPatchPath: string | null
    priorPatchDiff: string | null
    reason: string
  }) => Promise<{ ticketId: string; deliverableId?: string }> | { ticketId: string; deliverableId?: string }
}

export interface SupersedeTicketResult {
  ok: true
  id: string
  initiativeId: string
  oldTicketId: string
  newTicketId: string
  oldRevisionId: string | null
  targetRevisionId: string
  deliverableId: string | null
  stopped: true
  remotePrClosed: false
  remoteBranchDeleted: false
  priorPatchPath: string | null
  priorPatchBytes: number
  priorPatchTruncated: boolean
  reason: string
  actor: string
  createdAt: number
}

export interface SetIntegrationBranchInput {
  initiativeId: string
  revisionId?: string
  branch: string | null
  mode: IntegrationBranchMode
  createdByHost: boolean
}

export interface RevisionManagerOptions {
  db: DatabaseSync
  initiatives: InitiativeStore
  repoDir: string
  stateDir: string
  domain?: Domain
  secrets?: () => readonly string[]
  now?: () => number
  gitPath?: string
}

const SHA256_RE = /^[a-f0-9]{64}$/i
const SHA40_RE = /^[a-f0-9]{40}$/i
const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/@{}~^+-]+$/
const SAFE_TICKET_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const ALLOWED_DRAFT_STAGE_TRANSITIONS: Record<RevisionDraftStage, ReadonlySet<RevisionDraftStage>> = {
  intent: new Set(['intent', 'spec', 'plan', 'awaiting_approval']),
  spec: new Set(['intent', 'spec', 'plan', 'awaiting_approval']),
  plan: new Set(['intent', 'spec', 'plan', 'awaiting_approval']),
  awaiting_approval: new Set(['intent', 'spec', 'plan', 'awaiting_approval']),
}

export function isValidRevisionStatus(value: string): value is RevisionStatus {
  return (REVISION_STATUSES as readonly string[]).includes(value)
}

export function isValidRevisionDraftStage(value: string): value is RevisionDraftStage {
  return (REVISION_DRAFT_STAGES as readonly string[]).includes(value)
}

export function isValidIntegrationBranchMode(value: string): value is IntegrationBranchMode {
  return (INTEGRATION_BRANCH_MODES as readonly string[]).includes(value)
}

export function canTransitionRevisionDraftStage(from: RevisionDraftStage, to: string): to is RevisionDraftStage {
  if (!isValidRevisionDraftStage(from) || !isValidRevisionDraftStage(to)) return false
  return ALLOWED_DRAFT_STAGE_TRANSITIONS[from].has(to)
}

/** Unified frozen snapshot path: `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}` (spec NIT #6). */
export function revisionSnapshotPath(stateDir: string, initiativeId: string, revisionId: string): string {
  const safeId = validateInitiativeId(initiativeId)
  validateRevisionId(revisionId)
  return join(realpathSync(stateDir), 'initiatives', safeId, 'revisions', revisionId)
}

/**
 * Idempotently creates SQLite v6 `host_initiative_revisions` table and indexes without touching `domain_*`.
 */
export function ensureRevisionsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS host_initiative_revisions(
      id TEXT PRIMARY KEY,
      initiativeId TEXT NOT NULL,
      revisionNumber INTEGER NOT NULL,
      revisionId TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','approved','superseded','cancelled')),
      draftStage TEXT CHECK(draftStage IS NULL OR draftStage IN ('intent','spec','plan','awaiting_approval')),
      snapshotDir TEXT,
      planBundleSha256 TEXT,
      baseCommit TEXT,
      integrationBranch TEXT,
      integrationBranchMode TEXT CHECK(integrationBranchMode IS NULL OR integrationBranchMode IN ('none','created','attached')),
      integrationBranchCreatedByHost INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      actor TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      approvedAt INTEGER,
      cancelledAt INTEGER,
      supersededAt INTEGER,
      idempotencyKey TEXT,
      payloadHash TEXT,
      UNIQUE(initiativeId, revisionNumber),
      UNIQUE(initiativeId, revisionId)
    );
    CREATE INDEX IF NOT EXISTS host_initiative_revisions_init_idx
      ON host_initiative_revisions(initiativeId, status, revisionNumber DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_revisions_idem_idx
      ON host_initiative_revisions(initiativeId, idempotencyKey)
      WHERE idempotencyKey IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_revisions_single_draft_idx
      ON host_initiative_revisions(initiativeId)
      WHERE status = 'draft';
    CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_revisions_single_approved_idx
      ON host_initiative_revisions(initiativeId)
      WHERE status = 'approved';
  `)
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']'
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalStringify(v)).join(',') + '}'
}

function sha256Of(value: unknown): string {
  return createHash('sha256').update(canonicalStringify(value)).digest('hex')
}

function isWithinRealRoot(realRoot: string, realTarget: string): boolean {
  const rootNorm = realRoot.endsWith(sep) && realRoot.length > 1 ? realRoot.slice(0, -1) : realRoot
  if (realTarget === rootNorm) return true
  const prefix = rootNorm === sep ? sep : rootNorm + sep
  return realTarget.startsWith(prefix)
}

/**
 * Validates (and optionally creates) every directory component under `realRoot` without ever
 * following or allowing symbolic links (mirrors `initiative-fs.ts` `ensureSafeDirectoryChain`).
 */
function ensureSafeDirectoryChain(
  realRoot: string,
  segments: readonly string[],
  createMissing: boolean,
  mode = 0o755,
): string | null {
  let cur = realRoot
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\0')) {
      throw new RevisionError('UNSAFE_PATH', `Invalid directory segment: ${String(seg)}`)
    }
    cur = join(cur, seg)
    let st
    try {
      st = lstatSync(cur)
    } catch {
      if (!createMissing) return null
      mkdirSync(cur, { recursive: false, mode })
      st = lstatSync(cur)
    }
    if (st.isSymbolicLink()) {
      throw new RevisionError('SYMLINK_ESCAPE', `Symbolic link prohibited in path component (${seg})`)
    }
    if (!st.isDirectory()) {
      throw new RevisionError('UNSAFE_PATH', `Path component is not a directory (${seg})`)
    }
    const realCur = realpathSync(cur)
    if (!isWithinRealRoot(realRoot, realCur)) {
      throw new RevisionError('SYMLINK_ESCAPE', `Directory ${seg} escapes root boundary`)
    }
  }
  return cur
}

function ensurePrivateStateDir(stateDir: string, segments: readonly string[]): string {
  const realState = realpathSync(stateDir)
  const uid = process.getuid?.()
  let cur = realState
  for (const seg of segments) {
    cur = join(cur, seg)
    try {
      mkdirSync(cur, { mode: 0o700 })
    } catch (err) {
      if ((err as { code?: unknown }).code !== 'EEXIST') throw err
    }
    const st = lstatSync(cur)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new RevisionError('SYMLINK_ESCAPE', `State directory component is unsafe: ${seg}`)
    }
    if (uid !== undefined && st.uid !== uid) {
      throw new RevisionError('UNSAFE_PATH', `State directory component is not owned by host user: ${seg}`)
    }
    chmodSync(cur, 0o700)
    const realCur = realpathSync(cur)
    if (!isWithinRealRoot(realState, realCur)) {
      throw new RevisionError('SYMLINK_ESCAPE', `State directory escapes state root: ${seg}`)
    }
  }
  return cur
}

function readRegularFileNoFollow(filePath: string, maxBytes: number): Buffer {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
  const fd = openSync(filePath, flags)
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      throw new RevisionError('UNSAFE_PATH', `Expected regular file at ${filePath}`)
    }
    if (st.size > maxBytes) {
      throw new RevisionError('SNAPSHOT_CORRUPTED', `Snapshot file exceeds ${maxBytes} bytes: ${filePath}`)
    }
    const buf = Buffer.alloc(st.size)
    let off = 0
    while (off < buf.length) {
      const n = readSync(fd, buf, off, buf.length - off, off)
      if (n === 0) break
      off += n
    }
    return buf.subarray(0, off)
  } finally {
    closeSync(fd)
  }
}

function writeFileAtomic(targetPath: string, data: Buffer, mode: number): void {
  const targetDir = dirname(targetPath)
  const baseName = targetPath.slice(targetDir.length + 1)
  const tmpPath = join(targetDir, `.${baseName}.${process.pid}.${randomUUID()}.tmp`)
  let fd: number | undefined
  try {
    fd = openSync(tmpPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, mode)
    let off = 0
    while (off < data.length) {
      off += writeSync(fd, data, off, data.length - off)
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    chmodSync(tmpPath, mode)
    renameSync(tmpPath, targetPath)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      /* ignore */
    }
  }
}

function validateSafeDocRelPath(relPath: string): string[] {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0') || relPath.includes('\\')) {
    throw new RevisionError('UNSAFE_PATH', `Invalid snapshot document path: ${String(relPath)}`)
  }
  if (isAbsolute(relPath) || relPath.startsWith('/') || relPath.includes('..')) {
    throw new RevisionError('UNSAFE_PATH', `Unsafe snapshot document path: ${relPath}`)
  }
  const segments = relPath.split('/')
  if (segments.length === 0 || segments.length > MAX_INITIATIVE_DOC_DEPTH) {
    throw new RevisionError('UNSAFE_PATH', `Invalid snapshot path depth: ${relPath}`)
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.') || isSensitiveSegment(seg)) {
      throw new RevisionError('UNSAFE_PATH', `Prohibited snapshot path segment (${seg}) in ${relPath}`)
    }
  }
  if (!segments[segments.length - 1].endsWith('.md')) {
    throw new RevisionError('UNSAFE_PATH', `Snapshot document must be .md: ${relPath}`)
  }
  return segments
}

interface ScannedWorkspaceTree {
  files: Array<{ rel: string; abs: string }>
  dirs: Array<{ rel: string; abs: string; depth: number }>
}

/**
 * Walks an existing `docs/initiatives/{slug}/` tree and fails closed if ANY symlink or escape exists.
 */
function scanWorkspaceTreeForRestore(realRepoDir: string, slugDir: string): ScannedWorkspaceTree {
  const files: Array<{ rel: string; abs: string }> = []
  const dirs: Array<{ rel: string; abs: string; depth: number }> = []

  const walk = (absDir: string, relDir: string, depth: number) => {
    const dirStat = lstatSync(absDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new RevisionError('SYMLINK_ESCAPE', `Unsafe non-directory or symlink in initiative workspace: ${relDir || '.'}`)
    }
    const realDir = realpathSync(absDir)
    if (!isWithinRealRoot(realRepoDir, realDir)) {
      throw new RevisionError('SYMLINK_ESCAPE', `Workspace directory escapes repository root: ${relDir || '.'}`)
    }
    const entries = readdirSync(absDir, { withFileTypes: true })
    for (const entry of entries) {
      const abs = join(absDir, entry.name)
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      const st = lstatSync(abs)
      if (st.isSymbolicLink()) {
        throw new RevisionError('SYMLINK_ESCAPE', `Refusing restore: symbolic link detected at ${rel}`)
      }
      if (st.isDirectory()) {
        dirs.push({ rel, abs, depth: depth + 1 })
        walk(abs, rel, depth + 1)
      } else if (st.isFile()) {
        files.push({ rel, abs })
      } else {
        throw new RevisionError('UNSAFE_PATH', `Refusing restore: non-regular filesystem entry at ${rel}`)
      }
    }
  }

  walk(slugDir, '', 0)
  return { files, dirs }
}

/**
 * Strips unified diff sections whose `a/` or `b/` paths hit the sensitive blacklist (`.env*`, `.git/`, `*.key`, etc.).
 */
function filterSensitiveDiffSections(rawDiff: string): { filtered: string; hiddenSensitiveFiles: number } {
  if (!rawDiff) return { filtered: '', hiddenSensitiveFiles: 0 }
  const lines = rawDiff.split('\n')
  const keptSections: string[] = []
  let current: string[] = []
  let currentSensitive = false
  let hiddenSensitiveFiles = 0

  const flush = () => {
    if (current.length === 0) return
    if (currentSensitive) {
      hiddenSensitiveFiles++
    } else {
      keptSections.push(current.join('\n'))
    }
    current = []
    currentSensitive = false
  }

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush()
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
      if (m) {
        const segsA = m[1].split('/').filter(Boolean)
        const segsB = m[2].split('/').filter(Boolean)
        currentSensitive = hasSensitiveSegment(segsA) || hasSensitiveSegment(segsB)
      }
    }
    current.push(line)
  }
  flush()

  return {
    filtered: keptSections.join('\n'),
    hiddenSensitiveFiles,
  }
}

function validateSafeGitRef(ref: string, label: string): string {
  const trimmed = ref.trim()
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    trimmed.includes(':') ||
    !SAFE_GIT_REF_RE.test(trimmed)
  ) {
    throw new RevisionError('INVALID_ARGUMENT', `Invalid ${label}: ${ref}`)
  }
  return trimmed
}

function isSeparateWorktreeGitDir(directory: string, gitDir: string | undefined): gitDir is string {
  if (!gitDir) return false
  try {
    const realDir = realpathSync(directory)
    const realGit = realpathSync(gitDir)
    return realGit !== realDir && !realGit.startsWith(realDir + sep) && realDir === resolve(directory)
  } catch {
    return false
  }
}

/**
 * Exports a redacted, sensitive-file-stripped, size-capped `prior-attempt/patch.diff` via read-only
 * isolated local git (never modifying the worktree or touching remotes).
 */
export async function exportPriorAttemptPatch(input: {
  stateDir: string
  initiativeId: string
  oldTicketId: string
  workspace: PriorAttemptWorkspace
  secrets?: readonly string[]
  gitPath?: string
  maxBytes?: number
  outputPath?: string
}): Promise<PriorAttemptPatchResult> {
  const secrets = input.secrets ?? []
  const maxBytes = input.maxBytes ?? MAX_PRIOR_PATCH_BYTES
  const safeInitId = validateInitiativeId(input.initiativeId)

  let realDir: string
  try {
    const st = lstatSync(input.workspace.directory)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return {
        exported: false,
        patchPath: null,
        patchDiff: null,
        bytes: 0,
        truncated: false,
        hiddenSensitiveFiles: 0,
        reason: 'Prior workspace directory is missing or unsafe',
      }
    }
    realDir = realpathSync(input.workspace.directory)
  } catch {
    return {
      exported: false,
      patchPath: null,
      patchDiff: null,
      bytes: 0,
      truncated: false,
      hiddenSensitiveFiles: 0,
      reason: 'Prior workspace directory does not exist',
    }
  }

  const useSeparateGitDir = isSeparateWorktreeGitDir(input.workspace.directory, input.workspace.gitDir)
  const realGitDir = useSeparateGitDir ? realpathSync(input.workspace.gitDir!) : null
  const runGitReadonly = async (args: string[]): Promise<{ ok: boolean; stdout: string }> => {
    const gitArgs = realGitDir ? ['--git-dir=' + realGitDir, '--work-tree=' + realDir, ...args] : args
    const cwd = realGitDir ?? realDir
    const res = runIsolatedGit(cwd, gitArgs, { gitPath: input.gitPath, maxBuffer: 16 * 1024 * 1024 })
    return { ok: res.ok, stdout: res.stdout.toString('utf8') }
  }

  // Determine diff base safely: explicit baseCommit > merge-base(baseBranch, HEAD) > HEAD~1.
  let diffBase: string | null = null
  if (input.workspace.baseCommit && input.workspace.baseCommit.trim()) {
    const candidate = validateSafeGitRef(input.workspace.baseCommit, 'baseCommit')
    const check = await runGitReadonly(['rev-parse', '--verify', '--quiet', '--end-of-options', `${candidate}^{commit}`])
    if (check.ok && SHA40_RE.test(check.stdout.trim())) {
      diffBase = check.stdout.trim()
    }
  }
  if (!diffBase && input.workspace.baseBranch && input.workspace.baseBranch.trim()) {
    const branchRef = validateSafeGitRef(input.workspace.baseBranch, 'baseBranch')
    const mb = await runGitReadonly(['merge-base', '--end-of-options', branchRef, 'HEAD'])
    if (mb.ok && SHA40_RE.test(mb.stdout.trim())) {
      diffBase = mb.stdout.trim()
    }
  }
  if (!diffBase) {
    const parent = await runGitReadonly(['rev-parse', '--verify', '--quiet', 'HEAD~1^{commit}'])
    if (parent.ok && SHA40_RE.test(parent.stdout.trim())) {
      diffBase = parent.stdout.trim()
    }
  }
  if (!diffBase) {
    return {
      exported: false,
      patchPath: null,
      patchDiff: null,
      bytes: 0,
      truncated: false,
      hiddenSensitiveFiles: 0,
      reason: 'Could not resolve a base commit for prior-attempt diff',
    }
  }

  const diffRes = await runGitReadonly([
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    diffBase,
  ])
  if (!diffRes.ok) {
    return {
      exported: false,
      patchPath: null,
      patchDiff: null,
      bytes: 0,
      truncated: false,
      hiddenSensitiveFiles: 0,
      reason: 'Git diff failed while exporting prior-attempt patch',
    }
  }

  const { filtered, hiddenSensitiveFiles } = filterSensitiveDiffSections(diffRes.stdout)
  const redacted = redact(filtered, secrets)
  const normalized = redacted.trim() ? redacted.trimEnd() + '\n' : ''
  if (!normalized) {
    return {
      exported: false,
      patchPath: null,
      patchDiff: null,
      bytes: 0,
      truncated: false,
      hiddenSensitiveFiles,
      reason: 'Prior attempt had no non-sensitive diff relative to base',
    }
  }

  const capped = capUtf8(normalized, maxBytes)
  const finalPatch = capped.truncated ? capped.text.trimEnd() + '\n# [TRUNCATED]\n' : capped.text
  const finalBuf = Buffer.from(finalPatch, 'utf8')

  let targetPath: string
  if (input.outputPath) {
    const realState = realpathSync(input.stateDir)
    const resolvedOut = resolve(input.outputPath)
    if (!isWithinRealRoot(realState, dirname(resolvedOut))) {
      throw new RevisionError('SYMLINK_ESCAPE', 'Prior patch output path must stay inside stateDir')
    }
    const relParent = relative(realState, dirname(resolvedOut)).split(sep).filter(Boolean)
    const safeDir = ensurePrivateStateDir(input.stateDir, relParent)
    targetPath = join(safeDir, resolvedOut.slice(dirname(resolvedOut).length + 1))
  } else {
    const patchDir = ensurePrivateStateDir(input.stateDir, ['initiatives', safeInitId, 'prior-attempts'])
    const safeFileBase = SAFE_TICKET_FILE_RE.test(input.oldTicketId)
      ? input.oldTicketId
      : createHash('sha256').update(input.oldTicketId).digest('hex').slice(0, 16)
    targetPath = join(patchDir, `${safeFileBase}.patch.diff`)
  }

  // Never overwrite a symlink
  try {
    const existing = lstatSync(targetPath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new RevisionError('SYMLINK_ESCAPE', `Prior patch target is unsafe: ${targetPath}`)
    }
  } catch (err) {
    if (err instanceof RevisionError) throw err
  }

  writeFileAtomic(targetPath, finalBuf, 0o600)
  return {
    exported: true,
    patchPath: targetPath,
    patchDiff: finalPatch,
    bytes: finalBuf.length,
    truncated: capped.truncated,
    hiddenSensitiveFiles,
  }
}

function deliverableChanged(prev: InitiativeDeliverable, next: PlanDeliverableNode): boolean {
  if (prev.summary !== next.summary) return true
  if (JSON.stringify(prev.tasks) !== JSON.stringify(next.taskIds)) return true
  if (JSON.stringify(prev.dependsOn) !== JSON.stringify(next.dependsOn)) return true
  if (prev.gateAfter !== next.gateAfter) return true
  if (JSON.stringify(prev.expectedWriteSet) !== JSON.stringify(next.expectedWriteSet)) return true
  if (JSON.stringify(prev.protectedFiles) !== JSON.stringify(next.protectedFiles)) return true
  return false
}

export class RevisionManager {
  private readonly db: DatabaseSync
  private readonly initiatives: InitiativeStore
  private readonly repoDir: string
  private readonly stateDir: string
  private readonly domain?: Domain
  private readonly secrets: () => readonly string[]
  private readonly now: () => number
  private readonly gitPath?: string
  private savepointSeq = 0

  constructor(options: RevisionManagerOptions) {
    this.db = options.db
    this.initiatives = options.initiatives
    this.repoDir = options.repoDir
    this.stateDir = options.stateDir
    this.domain = options.domain
    this.secrets = options.secrets ?? (() => [])
    this.now = options.now ?? (() => Date.now())
    this.gitPath = options.gitPath
    ensureRevisionsSchema(this.db)
  }

  private withSavepoint<T>(fn: () => T): T {
    const name = 'sp_rev_' + ++this.savepointSeq
    this.db.exec('SAVEPOINT ' + name)
    try {
      const result = fn()
      this.db.exec('RELEASE SAVEPOINT ' + name)
      return result
    } catch (error) {
      this.db.exec('ROLLBACK TO SAVEPOINT ' + name)
      this.db.exec('RELEASE SAVEPOINT ' + name)
      throw error
    }
  }

  private mapRevision(row: Record<string, unknown> | undefined): InitiativeRevision | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      revisionNumber: Number(row.revisionNumber),
      revisionId: String(row.revisionId),
      status: String(row.status) as RevisionStatus,
      draftStage: row.draftStage === null || row.draftStage === undefined ? null : (String(row.draftStage) as RevisionDraftStage),
      snapshotDir: row.snapshotDir === null || row.snapshotDir === undefined ? null : String(row.snapshotDir),
      planBundleSha256:
        row.planBundleSha256 === null || row.planBundleSha256 === undefined ? null : String(row.planBundleSha256),
      baseCommit: row.baseCommit === null || row.baseCommit === undefined ? null : String(row.baseCommit),
      integrationBranch:
        row.integrationBranch === null || row.integrationBranch === undefined ? null : String(row.integrationBranch),
      integrationBranchMode:
        row.integrationBranchMode === null || row.integrationBranchMode === undefined
          ? null
          : (String(row.integrationBranchMode) as IntegrationBranchMode),
      integrationBranchCreatedByHost: Number(row.integrationBranchCreatedByHost) !== 0,
      reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
      actor: row.actor === null || row.actor === undefined ? null : String(row.actor),
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      approvedAt: row.approvedAt === null || row.approvedAt === undefined ? null : Number(row.approvedAt),
      cancelledAt: row.cancelledAt === null || row.cancelledAt === undefined ? null : Number(row.cancelledAt),
      supersededAt: row.supersededAt === null || row.supersededAt === undefined ? null : Number(row.supersededAt),
      idempotencyKey:
        row.idempotencyKey === null || row.idempotencyKey === undefined ? null : String(row.idempotencyKey),
      payloadHash: row.payloadHash === null || row.payloadHash === undefined ? null : String(row.payloadHash),
    }
  }

  private requireInitiative(initiativeId: string) {
    const init = this.initiatives.get(initiativeId)
    if (!init) throw new RevisionError('INITIATIVE_NOT_FOUND', `Unknown initiative: ${initiativeId}`)
    if (init.stage === 'archived') {
      throw new RevisionError('INITIATIVE_ARCHIVED', `Initiative ${init.slug} is archived`)
    }
    return init
  }

  getRevision(id: string): InitiativeRevision | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_revisions WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapRevision(row)
  }

  getRevisionByKey(initiativeId: string, revisionId: string): InitiativeRevision | undefined {
    const row = this.db
      .prepare('SELECT * FROM host_initiative_revisions WHERE initiativeId=? AND revisionId=?')
      .get(initiativeId, revisionId) as Record<string, unknown> | undefined
    return this.mapRevision(row)
  }

  getRevisionByIdempotencyKey(initiativeId: string, idempotencyKey: string): InitiativeRevision | undefined {
    const row = this.db
      .prepare('SELECT * FROM host_initiative_revisions WHERE initiativeId=? AND idempotencyKey=?')
      .get(initiativeId, idempotencyKey) as Record<string, unknown> | undefined
    return this.mapRevision(row)
  }

  listRevisions(initiativeId: string): InitiativeRevision[] {
    const rows = this.db
      .prepare('SELECT * FROM host_initiative_revisions WHERE initiativeId=? ORDER BY revisionNumber ASC')
      .all(initiativeId) as Record<string, unknown>[]
    return rows.map((r) => this.mapRevision(r)!)
  }

  getActiveDraftRevision(initiativeId: string): InitiativeRevision | undefined {
    const row = this.db
      .prepare("SELECT * FROM host_initiative_revisions WHERE initiativeId=? AND status='draft' LIMIT 1")
      .get(initiativeId) as Record<string, unknown> | undefined
    return this.mapRevision(row)
  }

  getActiveApprovedRevision(initiativeId: string): InitiativeRevision | undefined {
    const row = this.db
      .prepare("SELECT * FROM host_initiative_revisions WHERE initiativeId=? AND status='approved' LIMIT 1")
      .get(initiativeId) as Record<string, unknown> | undefined
    return this.mapRevision(row)
  }

  /**
   * True when an active `draft` revision (`rev-(n+1)`) exists, which IMMEDIATELY freezes
   * pending downstream Deliverable unlocks of the active approved revision (`rev-n`).
   */
  isDownstreamUnlockFrozen(initiativeId: string): boolean {
    return this.getActiveDraftRevision(initiativeId) !== undefined
  }

  /**
   * Validates whether `initiative_write_doc` is allowed while `Initiative.stage === 'executing'`.
   * When no draft revision exists, returns `{ allowed: false }` (preserving FR-004 / AC-002).
   */
  validateDraftWriteStage(
    initiativeId: string,
    requestedStage?: string,
  ): { allowed: true; draftRevision: InitiativeRevision; nextDraftStage: RevisionDraftStage } | { allowed: false; reason: string } {
    const draft = this.getActiveDraftRevision(initiativeId)
    if (!draft || !draft.draftStage) {
      return {
        allowed: false,
        reason: 'Initiative documents are frozen while stage is executing without an active draft revision',
      }
    }
    if (requestedStage === undefined) {
      return { allowed: true, draftRevision: draft, nextDraftStage: draft.draftStage }
    }
    if (!canTransitionRevisionDraftStage(draft.draftStage, requestedStage)) {
      return {
        allowed: false,
        reason: `Illegal draft revision stage transition: ${draft.draftStage} -> ${requestedStage}`,
      }
    }
    return { allowed: true, draftRevision: draft, nextDraftStage: requestedStage }
  }

  updateDraftStage(initiativeId: string, nextStage: RevisionDraftStage): InitiativeRevision {
    const draft = this.getActiveDraftRevision(initiativeId)
    if (!draft || !draft.draftStage) {
      throw new RevisionError('NO_ACTIVE_DRAFT_REVISION', `No active draft revision for initiative ${initiativeId}`)
    }
    if (!canTransitionRevisionDraftStage(draft.draftStage, nextStage)) {
      throw new RevisionError(
        'ILLEGAL_DRAFT_STAGE_TRANSITION',
        `Illegal draft revision stage transition: ${draft.draftStage} -> ${nextStage}`,
      )
    }
    const ts = this.now()
    this.db
      .prepare('UPDATE host_initiative_revisions SET draftStage=?, updatedAt=? WHERE id=?')
      .run(nextStage, ts, draft.id)
    return this.getRevision(draft.id)!
  }

  /**
   * Registers an already-frozen approved revision (e.g. `rev-1` when Wave 1 spawns, or backfilling a v5 initiative on v6).
   */
  registerApprovedRevision(input: {
    id?: string
    initiativeId: string
    revisionId?: string
    snapshotDir: string
    planBundleSha256: string
    baseCommit?: string | null
    integrationBranch?: string | null
    integrationBranchMode?: IntegrationBranchMode | null
    integrationBranchCreatedByHost?: boolean
    actor?: string | null
    reason?: string | null
  }): InitiativeRevision {
    this.requireInitiative(input.initiativeId)
    const revId = input.revisionId?.trim() || DEFAULT_REVISION_ID
    const revNum = validateRevisionId(revId)
    if (!SHA256_RE.test(input.planBundleSha256.trim())) {
      throw new RevisionError('INVALID_ARGUMENT', 'planBundleSha256 must be a valid 64-character hex SHA-256 digest')
    }
    const existing = this.getRevisionByKey(input.initiativeId, revId)
    if (existing) return existing

    const resolvedSnap = resolveHandoffDir(this.stateDir, {
      initiativeId: input.initiativeId,
      revisionId: revId,
    })
    if (realpathSync(input.snapshotDir) !== realpathSync(resolvedSnap)) {
      throw new RevisionError(
        'UNSAFE_PATH',
        `snapshotDir must match unified revision path ${resolvedSnap}`,
      )
    }

    return this.withSavepoint(() => {
      const ts = this.now()
      const prevApproved = this.getActiveApprovedRevision(input.initiativeId)
      if (prevApproved) {
        this.db
          .prepare("UPDATE host_initiative_revisions SET status='superseded', supersededAt=?, updatedAt=? WHERE id=?")
          .run(ts, ts, prevApproved.id)
      }
      const id = input.id?.trim() || randomUUID()
      this.db
        .prepare(
          `INSERT INTO host_initiative_revisions(
            id, initiativeId, revisionNumber, revisionId, status, draftStage,
            snapshotDir, planBundleSha256, baseCommit, integrationBranch,
            integrationBranchMode, integrationBranchCreatedByHost, reason, actor,
            createdAt, updatedAt, approvedAt, cancelledAt, supersededAt, idempotencyKey, payloadHash
          ) VALUES(?, ?, ?, ?, 'approved', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
        )
        .run(
          id,
          input.initiativeId,
          revNum,
          revId,
          resolvedSnap,
          input.planBundleSha256.trim().toLowerCase(),
          input.baseCommit ?? null,
          input.integrationBranch ?? null,
          input.integrationBranchMode ?? null,
          input.integrationBranchCreatedByHost ? 1 : 0,
          input.reason ?? null,
          input.actor ?? null,
          ts,
          ts,
          ts,
        )
      return this.getRevision(id)!
    })
  }

  /**
   * Ensures an upgraded v5 initiative that already froze `rev-1` on disk has its baseline
   * `approved` revision row in `host_initiative_revisions`.
   */
  ensureBaselineRevision(initiativeId: string): InitiativeRevision | undefined {
    const active = this.getActiveApprovedRevision(initiativeId)
    if (active) return active
    const existing = this.listRevisions(initiativeId)
    if (existing.length > 0) return undefined

    const latestRev = this.initiatives.latestDeliverableRevision(initiativeId)
    let snapDir: string
    try {
      snapDir = resolveHandoffDir(this.stateDir, { initiativeId, revisionId: latestRev })
    } catch {
      return undefined
    }
    const manifest = readHandoffManifest(snapDir)
    return this.registerApprovedRevision({
      initiativeId,
      revisionId: manifest.revisionId,
      snapshotDir: snapDir,
      planBundleSha256: manifest.planBundleSha256,
      baseCommit: manifest.actualBaseCommit ?? manifest.plannedBaseCommit ?? null,
      reason: 'Backfilled baseline revision from frozen snapshot',
    })
  }

  /**
   * Creates draft revision `rev-(n+1)` and IMMEDIATELY freezes pending downstream unlocks of `rev-n` (FR-012).
   */
  createRevision(input: CreateRevisionInput): CreateRevisionResult {
    const init = this.requireInitiative(input.initiativeId)
    const draftStage: RevisionDraftStage = input.draftStage ?? 'spec'
    if (!isValidRevisionDraftStage(draftStage)) {
      throw new RevisionError('INVALID_ARGUMENT', `Invalid draftStage: ${String(input.draftStage)}`)
    }
    const reason = input.reason?.trim() || null
    const actor = input.actor?.trim() || null
    const baseCommit = input.baseCommit?.trim() || null
    const idempotencyKey = input.idempotencyKey?.trim() || null
    const payloadHash = sha256Of({
      op: 'createRevision',
      initiativeId: init.id,
      draftStage,
      reason,
      actor,
      baseCommit,
    })

    if (idempotencyKey !== null) {
      const existing = this.getRevisionByIdempotencyKey(init.id, idempotencyKey)
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          throw new RevisionError(
            'IDEMPOTENCY_CONFLICT',
            `${IDEMPOTENCY_CONFLICT}: createRevision idempotencyKey reused with different payload`,
          )
        }
        const approved = this.getActiveApprovedRevision(init.id) ?? this.ensureBaselineRevision(init.id)
        if (!approved) {
          throw new RevisionError('REVISION_PRECONDITION_FAILED', 'No active approved revision found')
        }
        return { revision: existing, frozenRevision: approved, downstreamFrozen: true }
      }
    }

    if (this.getActiveDraftRevision(init.id)) {
      throw new RevisionError(
        'DRAFT_REVISION_ALREADY_EXISTS',
        `Initiative ${init.slug} already has an active draft revision; approve or cancel it first`,
      )
    }

    const activeApproved = this.getActiveApprovedRevision(init.id) ?? this.ensureBaselineRevision(init.id)
    if (!activeApproved) {
      throw new RevisionError(
        'REVISION_PRECONDITION_FAILED',
        `Initiative ${init.slug} has no approved baseline revision to branch a new draft from`,
      )
    }
    // Fail-closed: verify the active approved revision's frozen snapshot is intact before opening a draft.
    try {
      resolveHandoffDir(this.stateDir, {
        initiativeId: init.id,
        revisionId: activeApproved.revisionId,
      })
    } catch (err) {
      throw new RevisionError(
        'SNAPSHOT_UNAVAILABLE',
        `Active approved revision ${activeApproved.revisionId} snapshot is missing or invalid: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    return this.withSavepoint(() => {
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(revisionNumber), 0) AS maxNum FROM host_initiative_revisions WHERE initiativeId=?')
        .get(init.id) as { maxNum: number }
      let diskMax = 0
      try {
        const revRoot = join(realpathSync(this.stateDir), 'initiatives', validateInitiativeId(init.id), 'revisions')
        for (const name of readdirSync(revRoot)) {
          const m = /^rev-([1-9][0-9]{0,8})$/.exec(name)
          if (m) diskMax = Math.max(diskMax, Number(m[1]))
        }
      } catch {
        /* revisions dir already validated via resolveHandoffDir */
      }
      const nextNumber = Math.max(Number(maxRow.maxNum), diskMax) + 1
      const nextRevisionId = `rev-${nextNumber}`
      const id = input.id?.trim() || randomUUID()
      const ts = this.now()

      this.db
        .prepare(
          `INSERT INTO host_initiative_revisions(
            id, initiativeId, revisionNumber, revisionId, status, draftStage,
            snapshotDir, planBundleSha256, baseCommit, integrationBranch,
            integrationBranchMode, integrationBranchCreatedByHost, reason, actor,
            createdAt, updatedAt, approvedAt, cancelledAt, supersededAt, idempotencyKey, payloadHash
          ) VALUES(?, ?, ?, ?, 'draft', ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          id,
          init.id,
          nextNumber,
          nextRevisionId,
          draftStage,
          baseCommit ?? activeApproved.baseCommit,
          activeApproved.integrationBranch,
          activeApproved.integrationBranchMode,
          activeApproved.integrationBranchCreatedByHost ? 1 : 0,
          reason,
          actor,
          ts,
          ts,
          idempotencyKey,
          payloadHash,
        )
      return {
        revision: this.getRevision(id)!,
        frozenRevision: activeApproved,
        downstreamFrozen: true,
      }
    })
  }

  /**
   * Cancels the active unapproved draft revision, atomically restores `docs/initiatives/{slug}/`
   * from the frozen `rev-n` snapshot (validating every path component against symlinks and deleting
   * extra draft-only files), and unfreezes `rev-n` pending downstream unlocks (FR-012, AC-008).
   */
  cancelRevision(input: CancelRevisionInput): CancelRevisionResult {
    const init = this.requireInitiative(input.initiativeId)
    const slug = validateSlug(init.slug)
    const idempotencyKey = input.idempotencyKey?.trim() || input.id?.trim() || null
    const reason = input.reason?.trim() || null
    const actor = input.actor?.trim() || null
    const payloadHash = sha256Of({
      op: 'cancelRevision',
      initiativeId: init.id,
      revisionId: input.revisionId ?? null,
      reason,
      actor,
    })

    if (idempotencyKey !== null) {
      const receipt = this.initiatives.getActionReceipt('revision-cancel', init.id, idempotencyKey)
      if (receipt) {
        if (receipt.payloadHash !== payloadHash) {
          throw new RevisionError(
            'IDEMPOTENCY_CONFLICT',
            `${IDEMPOTENCY_CONFLICT}: cancelRevision idempotencyKey reused with different payload`,
          )
        }
        return receipt.receipt as CancelRevisionResult
      }
    }

    const draft = this.getActiveDraftRevision(init.id)
    if (!draft) {
      throw new RevisionError('NO_ACTIVE_DRAFT_REVISION', `No active draft revision to cancel for ${init.slug}`)
    }
    if (input.revisionId && input.revisionId.trim() !== draft.revisionId) {
      throw new RevisionError(
        'REVISION_NOT_FOUND',
        `Active draft revision is ${draft.revisionId}, not ${input.revisionId}`,
      )
    }

    const activeApproved = this.getActiveApprovedRevision(init.id)
    if (!activeApproved) {
      throw new RevisionError(
        'REVISION_PRECONDITION_FAILED',
        `No active approved revision exists to restore from for ${init.slug}`,
      )
    }

    // 1. Validate frozen snapshot directory & load all frozen files into memory with integrity checks BEFORE touching disk.
    let snapshotDir: string
    let manifest: HandoffManifest
    try {
      snapshotDir = resolveHandoffDir(this.stateDir, {
        initiativeId: init.id,
        revisionId: activeApproved.revisionId,
      })
      manifest = readHandoffManifest(snapshotDir)
    } catch (err) {
      throw new RevisionError(
        'SNAPSHOT_UNAVAILABLE',
        `Cannot restore from ${activeApproved.revisionId}: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    const frozenEntries: Array<{ rel: string; segments: string[]; data: Buffer }> = []
    let totalBytes = 0
    for (const fileRec of manifest.files) {
      const segments = validateSafeDocRelPath(fileRec.path)
      const rel = segments.join('/')
      const srcAbs = join(snapshotDir, ...segments)
      let raw: Buffer
      try {
        ensureSafeDirectoryChain(snapshotDir, segments.slice(0, -1), false)
        raw = readRegularFileNoFollow(srcAbs, MAX_INITIATIVE_DOC_BYTES)
        if (realpathSync(srcAbs) !== srcAbs) {
          throw new RevisionError('SYMLINK_ESCAPE', `Snapshot file traverses symlink: ${rel}`)
        }
      } catch (err) {
        if (err instanceof RevisionError) throw err
        throw new RevisionError(
          'SNAPSHOT_CORRUPTED',
          `Frozen file ${rel} is missing or unreadable in ${activeApproved.revisionId}`,
        )
      }
      const actualSha = computeDocSha256(raw)
      const expectedSha = fileRec.snapshotSha256 || fileRec.sha256
      if (actualSha !== expectedSha) {
        throw new RevisionError(
          'SNAPSHOT_CORRUPTED',
          `Frozen file ${rel} digest mismatch in ${activeApproved.revisionId}`,
        )
      }
      totalBytes += raw.length
      if (totalBytes > MAX_INITIATIVE_TOTAL_BYTES) {
        throw new RevisionError('SNAPSHOT_CORRUPTED', 'Frozen revision exceeds 2 MiB aggregate limit')
      }
      frozenEntries.push({ rel, segments, data: raw })
    }
    frozenEntries.sort((a, b) => compareCodePoints(a.rel, b.rel))

    // 2. Validate destination repo + `docs/initiatives/{slug}` directory chain and pre-scan for ANY symlinks!
    const realRepoDir = resolveRealRepoDir(this.repoDir, 'writeDoc', { secrets: this.secrets() })
    const baseChain = ['docs', 'initiatives', slug]
    const existingSlugDir = ensureSafeDirectoryChain(realRepoDir, baseChain, false)
    let scanned: ScannedWorkspaceTree = { files: [], dirs: [] }
    if (existingSlugDir) {
      scanned = scanWorkspaceTreeForRestore(realRepoDir, existingSlugDir)
    }

    // 3. Create destination root safely if it was deleted, then atomically replace every frozen file.
    const slugDir = ensureSafeDirectoryChain(realRepoDir, baseChain, true, 0o755)!
    const restoredSet = new Set<string>()
    const requiredDirSet = new Set<string>()

    for (const entry of frozenEntries) {
      const parentSegs = entry.segments.slice(0, -1)
      let acc = ''
      for (const seg of parentSegs) {
        acc = acc ? `${acc}/${seg}` : seg
        requiredDirSet.add(acc)
      }
      const parentDir = ensureSafeDirectoryChain(realRepoDir, [...baseChain, ...parentSegs], true, 0o755)!
      const targetPath = join(parentDir, entry.segments[entry.segments.length - 1])
      try {
        const st = lstatSync(targetPath)
        if (st.isSymbolicLink()) {
          throw new RevisionError('SYMLINK_ESCAPE', `Refusing to overwrite symlink at ${entry.rel}`)
        }
        if (!st.isFile()) {
          throw new RevisionError('UNSAFE_PATH', `Expected file at ${entry.rel} during restore`)
        }
      } catch (err) {
        if (err instanceof RevisionError) throw err
      }
      writeFileAtomic(targetPath, entry.data, 0o644)
      restoredSet.add(entry.rel)
    }

    // 4. Delete extra files that only existed in the cancelled draft.
    const removedFiles: string[] = []
    for (const file of scanned.files) {
      if (restoredSet.has(file.rel)) continue
      const st = lstatSync(file.abs)
      if (st.isSymbolicLink()) {
        throw new RevisionError('SYMLINK_ESCAPE', `Refusing to remove symlink at ${file.rel}`)
      }
      rmSync(file.abs, { force: true })
      removedFiles.push(file.rel)
    }
    removedFiles.sort(compareCodePoints)

    // 5. Prune now-empty draft-only subdirectories (deepest-first; never deleting slugDir itself).
    const sortedDirs = [...scanned.dirs].sort((a, b) => b.depth - a.depth || compareCodePoints(a.rel, b.rel))
    for (const dir of sortedDirs) {
      if (requiredDirSet.has(dir.rel)) continue
      try {
        const st = lstatSync(dir.abs)
        if (!st.isSymbolicLink() && st.isDirectory() && readdirSync(dir.abs).length === 0) {
          rmdirSync(dir.abs)
        }
      } catch {
        /* ignore if already removed or non-empty */
      }
    }

    // Final sanity check: slugDir still points cleanly inside repoDir.
    if (!isWithinRealRoot(realRepoDir, realpathSync(slugDir))) {
      throw new RevisionError('SYMLINK_ESCAPE', 'Initiative directory escaped repository root')
    }

    // 6. Mark draft cancelled (automatically unfreezes active approved revision!) and persist idempotent receipt.
    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `UPDATE host_initiative_revisions
           SET status='cancelled', draftStage=NULL, cancelledAt=?, updatedAt=?, reason=COALESCE(?, reason), actor=COALESCE(?, actor)
           WHERE id=?`,
        )
        .run(ts, ts, reason, actor, draft.id)
      const result: CancelRevisionResult = {
        cancelledRevision: this.getRevision(draft.id)!,
        restoredRevision: activeApproved,
        restoredFiles: frozenEntries.map((e) => e.rel),
        removedFiles,
        downstreamFrozen: false,
      }
      if (idempotencyKey !== null) {
        this.initiatives.saveActionReceipt('revision-cancel', init.id, idempotencyKey, payloadHash, result)
      }
      return result
    })
  }

  /**
   * Approves the active draft revision (`rev-(n+1)`), supersedes the prior revision (`rev-n`),
   * rearranges ONLY unspawned Deliverables/Gates, and leaves all running/paused tickets 100% immutable (FR-012, BR-005).
   */
  approveRevision(input: ApproveRevisionInput): ApproveRevisionResult {
    const init = this.requireInitiative(input.initiativeId)
    const idempotencyKey = input.idempotencyKey?.trim() || input.id?.trim() || null
    const actor = input.actor?.trim() || null
    const bundleSha = input.planBundleSha256?.trim().toLowerCase() ?? ''
    if (!SHA256_RE.test(bundleSha)) {
      throw new RevisionError('INVALID_ARGUMENT', 'planBundleSha256 must be a valid SHA-256 hex digest')
    }
    const payloadHash = sha256Of({
      op: 'approveRevision',
      initiativeId: init.id,
      revisionId: input.revisionId ?? null,
      planBundleSha256: bundleSha,
      baseCommit: input.baseCommit ?? null,
      actor,
    })

    if (idempotencyKey !== null) {
      const receipt = this.initiatives.getActionReceipt('revision-approve', init.id, idempotencyKey)
      if (receipt) {
        if (receipt.payloadHash !== payloadHash) {
          throw new RevisionError(
            'IDEMPOTENCY_CONFLICT',
            `${IDEMPOTENCY_CONFLICT}: approveRevision idempotencyKey reused with different payload`,
          )
        }
        return receipt.receipt as ApproveRevisionResult
      }
    }

    const draft = this.getActiveDraftRevision(init.id)
    if (!draft) {
      throw new RevisionError('NO_ACTIVE_DRAFT_REVISION', `No active draft revision to approve for ${init.slug}`)
    }
    if (input.revisionId && input.revisionId.trim() !== draft.revisionId) {
      throw new RevisionError(
        'REVISION_NOT_FOUND',
        `Active draft revision is ${draft.revisionId}, not ${input.revisionId}`,
      )
    }

    const prevApproved = this.getActiveApprovedRevision(init.id)
    if (!prevApproved) {
      throw new RevisionError('REVISION_PRECONDITION_FAILED', `No active approved revision found for ${init.slug}`)
    }

    // Verify new revision snapshot exists at the unified path and matches bundleSha256.
    let resolvedSnap: string
    let snapManifest: HandoffManifest
    try {
      resolvedSnap = resolveHandoffDir(this.stateDir, {
        initiativeId: init.id,
        revisionId: draft.revisionId,
      })
      if (realpathSync(input.snapshotDir) !== realpathSync(resolvedSnap)) {
        throw new RevisionError('UNSAFE_PATH', `snapshotDir must match unified revision path ${resolvedSnap}`)
      }
      snapManifest = readHandoffManifest(resolvedSnap)
    } catch (err) {
      if (err instanceof RevisionError) throw err
      throw new RevisionError(
        'SNAPSHOT_UNAVAILABLE',
        `Draft revision ${draft.revisionId} snapshot is missing or invalid: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    if (snapManifest.planBundleSha256.toLowerCase() !== bundleSha) {
      throw new RevisionError(
        'SNAPSHOT_CORRUPTED',
        `Snapshot planBundleSha256 (${snapManifest.planBundleSha256}) does not match expected (${bundleSha})`,
      )
    }

    return this.withSavepoint(() => {
      const ts = this.now()

      // 1. Mark previous approved revision superseded, then approve draft revision.
      this.db
        .prepare("UPDATE host_initiative_revisions SET status='superseded', supersededAt=?, updatedAt=? WHERE id=?")
        .run(ts, ts, prevApproved.id)
      this.db
        .prepare(
          `UPDATE host_initiative_revisions
           SET status='approved', draftStage=NULL, snapshotDir=?, planBundleSha256=?,
               baseCommit=COALESCE(?, baseCommit), actor=COALESCE(?, actor),
               approvedAt=?, updatedAt=?
           WHERE id=?`,
        )
        .run(resolvedSnap, bundleSha, input.baseCommit ?? null, actor, ts, ts, draft.id)

      // 2. Inspect all existing deliverables across prior revisions.
      //    Running (`spawned`), `merged`, and `superseded` deliverables are 100% IMMUTABLE (BR-005).
      const prevDeliverables = this.initiatives.listDeliverables(init.id, { revisionId: prevApproved.revisionId })
      const allExistingDeliverables = this.initiatives.listDeliverables(init.id)
      const immutableRunningDeliverables: InitiativeDeliverable[] = []
      const supersededUnspawnedDeliverables: InitiativeDeliverable[] = []

      const runningByDelId = new Map<string, InitiativeDeliverable>()
      const mergedDelIds = new Set<string>()
      for (const d of allExistingDeliverables) {
        if (d.status === 'merged') mergedDelIds.add(d.deliverableId)
        if (d.status === 'spawned') {
          runningByDelId.set(d.deliverableId, d)
          immutableRunningDeliverables.push(d)
        }
      }

      // Supersede ONLY unspawned deliverables of the superseded revision so they never unlock from rev-n.
      for (const d of prevDeliverables) {
        if (d.status === 'spawned' || d.status === 'merged' || d.status === 'superseded') continue
        const updated = this.initiatives.updateDeliverable(d.id, {
          status: 'superseded',
          blockedReason: `Superseded by approved revision ${draft.revisionId}`,
        })
        supersededUnspawnedDeliverables.push(updated)
      }

      // 3. Rearrange ONLY unspawned deliverables & gates from the new planGraph into `draft.revisionId`.
      const rearrangedDeliverables: InitiativeDeliverable[] = []
      const affectedRunningDeliverables: AffectedRunningDeliverable[] = []

      if (input.planGraph) {
        const gateIdSet = new Set(input.planGraph.gates.map((g) => g.id))

        for (const gate of input.planGraph.gates) {
          this.initiatives.upsertGate({
            initiativeId: init.id,
            gateId: gate.id,
            revisionId: draft.revisionId,
            planBundleSha256: bundleSha,
            dependsOn: gate.dependsOn,
            evidence: gate.evidence,
            unlocks: gate.unlocks,
            status: 'pending',
          })
        }

        // Compute gate readiness strictly against the new revision's own gates (which start pending),
        // never carrying over rev-(n-1) approvals into rev-n initialStatus.
        const newRevGates = this.initiatives.listGates(init.id, { revisionId: draft.revisionId })
        const approvedGateIds = new Set(newRevGates.filter((g) => g.status === 'approved').map((g) => g.gateId))

        for (const delNode of input.planGraph.deliverables) {
          const running = runningByDelId.get(delNode.id)
          if (running) {
            // NEVER touch running/paused ticket! Report it as an affected running deliverable for explicit human decision.
            affectedRunningDeliverables.push({
              deliverableId: delNode.id,
              oldRevisionId: running.revisionId,
              ticketId: running.supersededByTicketId ?? running.ticketId!,
              changedInNewRevision: deliverableChanged(running, delNode),
              summary: delNode.summary,
            })
            continue
          }
          if (mergedDelIds.has(delNode.id)) {
            // Already merged in an earlier revision: do not re-spawn!
            continue
          }

          const hasUnmetDep = delNode.dependsOn.some((dep) => !gateIdSet.has(dep) && !mergedDelIds.has(dep))
          const hasUnmetGate = delNode.dependsOn.some((dep) => gateIdSet.has(dep) && !approvedGateIds.has(dep))
          const initialStatus: InitiativeDeliverableStatus = hasUnmetDep
            ? 'waiting_dependency'
            : hasUnmetGate
              ? 'waiting_gate'
              : 'pending'

          const created = this.initiatives.upsertDeliverable({
            initiativeId: init.id,
            deliverableId: delNode.id,
            revisionId: draft.revisionId,
            planBundleSha256: bundleSha,
            summary: delNode.summary,
            tasks: delNode.taskIds,
            dependsOn: delNode.dependsOn,
            gateAfter: delNode.gateAfter,
            expectedWriteSet: delNode.expectedWriteSet,
            protectedFiles: delNode.protectedFiles,
            allowedTestPaths: delNode.allowedTestPaths,
            verifyCommands: delNode.verifyCommands,
            status: initialStatus,
          })
          rearrangedDeliverables.push(created)
        }
      }

      const result: ApproveRevisionResult = {
        approvedRevision: this.getRevision(draft.id)!,
        supersededRevision: this.getRevision(prevApproved.id)!,
        immutableRunningDeliverables,
        affectedRunningDeliverables,
        supersededUnspawnedDeliverables,
        rearrangedDeliverables,
        downstreamFrozen: false,
      }
      if (idempotencyKey !== null) {
        this.initiatives.saveActionReceipt('revision-approve', init.id, idempotencyKey, payloadHash, result)
      }
      return result
    })
  }

  /**
   * Explicitly replaces an affected Ticket using `stop` semantics (BR-005, SEC-005, AC-008):
   * - Stops the old ticket via `stop` semantics (NEVER closing remote PR or deleting remote branch!).
   * - Exports optional redacted `prior-attempt/patch.diff` via read-only isolated local git.
   * - Records `supersededByTicketId` linkage on the old Deliverable and links the replacement Ticket.
   */
  async supersedeTicket(input: SupersedeTicketInput): Promise<SupersedeTicketResult> {
    const init = this.requireInitiative(input.initiativeId)
    const id = input.id?.trim()
    const oldTicketId = input.oldTicketId?.trim()
    const reason = input.reason?.trim()
    const actor = input.actor?.trim()
    if (!id) throw new RevisionError('INVALID_ARGUMENT', 'supersedeTicket requires a stable idempotency id')
    if (!oldTicketId) throw new RevisionError('INVALID_ARGUMENT', 'supersedeTicket requires oldTicketId')
    if (!reason) throw new RevisionError('INVALID_ARGUMENT', 'supersedeTicket requires a non-empty reason')
    if (!actor) throw new RevisionError('INVALID_ARGUMENT', 'supersedeTicket requires actor')

    const payloadHash = sha256Of({
      op: 'supersedeTicket',
      initiativeId: init.id,
      oldTicketId,
      targetRevisionId: input.targetRevisionId ?? null,
      reason,
      actor,
      includePriorPatch: input.includePriorPatch !== false,
      replacementTicketId: input.replacementTicketId ?? null,
    })

    const existingReceipt = this.initiatives.getActionReceipt('ticket-supersede', init.id, id)
    if (existingReceipt) {
      if (existingReceipt.payloadHash !== payloadHash) {
        throw new RevisionError(
          'IDEMPOTENCY_CONFLICT',
          `${IDEMPOTENCY_CONFLICT}: supersedeTicket id reused with different payload`,
        )
      }
      return existingReceipt.receipt as SupersedeTicketResult
    }

    const targetRevision = input.targetRevisionId
      ? this.getRevisionByKey(init.id, input.targetRevisionId.trim())
      : (this.getActiveApprovedRevision(init.id) ?? this.ensureBaselineRevision(init.id))
    if (!targetRevision || targetRevision.status !== 'approved') {
      throw new RevisionError(
        'REVISION_PRECONDITION_FAILED',
        `Superseding a ticket requires an approved target revision (got ${targetRevision?.status ?? 'none'})`,
      )
    }

    // Validate old ticket state if Domain is attached (never supersede an already-merged ticket).
    const oldDeliverable = this.initiatives.getDeliverableByAnyTicket(oldTicketId) ?? null
    if (oldDeliverable && oldDeliverable.initiativeId !== init.id) {
      throw new RevisionError('TICKET_NOT_FOUND', `Ticket ${oldTicketId} does not belong to initiative ${init.slug}`)
    }
    if (oldDeliverable?.status === 'merged') {
      throw new RevisionError('TICKET_ALREADY_MERGED', `Cannot supersede already-merged ticket ${oldTicketId}`)
    }
    if (this.domain) {
      const ticket = this.domain.store.tickets.get(oldTicketId)
      if (!ticket) {
        throw new RevisionError('TICKET_NOT_FOUND', `Unknown ticket: ${oldTicketId}`)
      }
      if (ticket.ended?.outcome === 'merged') {
        throw new RevisionError('TICKET_ALREADY_MERGED', `Cannot supersede already-merged ticket ${oldTicketId}`)
      }
    }

    // 1. Export optional read-only prior-attempt/patch.diff BEFORE stopping (worktree is untouched & read-only).
    let patchResult: PriorAttemptPatchResult = {
      exported: false,
      patchPath: null,
      patchDiff: null,
      bytes: 0,
      truncated: false,
      hiddenSensitiveFiles: 0,
    }
    if (input.includePriorPatch !== false && input.priorWorkspace) {
      patchResult = await exportPriorAttemptPatch({
        stateDir: this.stateDir,
        initiativeId: init.id,
        oldTicketId,
        workspace: input.priorWorkspace,
        secrets: this.secrets(),
        gitPath: this.gitPath,
      })
    }

    // 2. Terminate old ticket using strict `stop` semantics (NEVER closing remote PR or deleting remote branch!).
    const stopReason = `Superseded under ${targetRevision.revisionId} by ${actor}: ${reason}`
    if (input.stopTicket) {
      await input.stopTicket(oldTicketId, stopReason)
    } else if (this.domain) {
      const ticket = this.domain.store.tickets.get(oldTicketId)
      if (ticket && !ticket.ended) {
        this.domain.engine.stopTicket(oldTicketId, stopReason)
      }
    }

    // 3. Spawn or bind replacement ticket.
    let newTicketId = input.replacementTicketId?.trim() || ''
    let targetDeliverableId = oldDeliverable?.deliverableId ?? input.replacementDeliverable?.id ?? null
    if (!newTicketId) {
      if (!input.spawnReplacement) {
        throw new RevisionError(
          'INVALID_ARGUMENT',
          'supersedeTicket requires either replacementTicketId or spawnReplacement callback',
        )
      }
      const spawned = await input.spawnReplacement({
        initiativeId: init.id,
        oldTicketId,
        oldDeliverable,
        targetRevision,
        priorPatchPath: patchResult.patchPath,
        priorPatchDiff: patchResult.patchDiff,
        reason,
      })
      newTicketId = spawned.ticketId.trim()
      if (spawned.deliverableId) targetDeliverableId = spawned.deliverableId.trim()
    }
    if (!newTicketId || newTicketId === oldTicketId) {
      throw new RevisionError('INVALID_ARGUMENT', 'Replacement ticket ID must be non-empty and distinct from oldTicketId')
    }

    // 4. Atomically update deliverable supersession linkage & persist idempotent receipt.
    return this.withSavepoint(() => {
      const ts = this.now()
      if (oldDeliverable) {
        if (oldDeliverable.revisionId === targetRevision.revisionId) {
          if (oldDeliverable.status === 'spawned') {
            this.initiatives.replaceDeliverableTicket(oldDeliverable.id, newTicketId)
          }
        } else {
          // Cross-revision supersession: mark old revision deliverable `superseded` with `supersededByTicketId`.
          if (oldDeliverable.status !== 'superseded') {
            this.initiatives.updateDeliverable(oldDeliverable.id, {
              status: 'superseded',
              supersededByTicketId: newTicketId,
              blockedReason: `Explicitly superseded by ${newTicketId} under ${targetRevision.revisionId}`,
            })
          }
          // Ensure target revision has the replacement deliverable row bound to `newTicketId`.
          const delId = targetDeliverableId ?? oldDeliverable.deliverableId
          const existingTargetDel = this.initiatives.getDeliverableByKey(init.id, delId, targetRevision.revisionId)
          if (existingTargetDel) {
            if (existingTargetDel.status !== 'spawned' && existingTargetDel.status !== 'merged') {
              this.initiatives.updateDeliverable(existingTargetDel.id, {
                status: 'spawned',
                ticketId: newTicketId,
                blockedReason: null,
              })
            }
          } else if (targetRevision.planBundleSha256) {
            const spec = input.replacementDeliverable
            this.initiatives.createDeliverable({
              initiativeId: init.id,
              deliverableId: delId,
              revisionId: targetRevision.revisionId,
              planBundleSha256: targetRevision.planBundleSha256,
              summary: input.replacementScope ?? spec?.summary ?? oldDeliverable.summary,
              tasks: spec?.taskIds ?? oldDeliverable.tasks,
              dependsOn: spec?.dependsOn ?? oldDeliverable.dependsOn,
              gateAfter: spec ? spec.gateAfter : oldDeliverable.gateAfter,
              expectedWriteSet: spec?.expectedWriteSet ?? oldDeliverable.expectedWriteSet,
              protectedFiles: spec?.protectedFiles ?? oldDeliverable.protectedFiles,
              allowedTestPaths: spec?.allowedTestPaths ?? oldDeliverable.allowedTestPaths,
              verifyCommands: spec?.verifyCommands ?? oldDeliverable.verifyCommands,
              status: 'spawned',
              ticketId: newTicketId,
            })
          }
        }
      }

      const result: SupersedeTicketResult = {
        ok: true,
        id,
        initiativeId: init.id,
        oldTicketId,
        newTicketId,
        oldRevisionId: oldDeliverable?.revisionId ?? null,
        targetRevisionId: targetRevision.revisionId,
        deliverableId: targetDeliverableId,
        stopped: true,
        remotePrClosed: false,
        remoteBranchDeleted: false,
        priorPatchPath: patchResult.patchPath,
        priorPatchBytes: patchResult.bytes,
        priorPatchTruncated: patchResult.truncated,
        reason,
        actor,
        createdAt: ts,
      }
      this.initiatives.saveActionReceipt('ticket-supersede', init.id, id, payloadHash, result)
      return result
    })
  }

  /**
   * Persists optional remote integration branch metadata on the active revision (FR-015, DR-002).
   */
  setIntegrationBranch(input: SetIntegrationBranchInput): InitiativeRevision {
    const init = this.requireInitiative(input.initiativeId)
    if (!isValidIntegrationBranchMode(input.mode)) {
      throw new RevisionError('INVALID_ARGUMENT', `Invalid integrationBranchMode: ${String(input.mode)}`)
    }
    const target = input.revisionId
      ? this.getRevisionByKey(init.id, input.revisionId.trim())
      : (this.getActiveApprovedRevision(init.id) ??
        this.getActiveDraftRevision(init.id) ??
        this.ensureBaselineRevision(init.id))
    if (!target) {
      throw new RevisionError('REVISION_NOT_FOUND', `No revision found for initiative ${init.slug}`)
    }
    const branch = input.branch === null ? null : input.branch.trim()
    if (input.mode !== 'none' && !branch) {
      throw new RevisionError('INVALID_ARGUMENT', `integrationBranch is required when mode is ${input.mode}`)
    }
    if (branch !== null && (branch.startsWith('-') || branch.includes('..') || !SAFE_GIT_REF_RE.test(branch))) {
      throw new RevisionError('INVALID_ARGUMENT', `Invalid integration branch name: ${branch}`)
    }
    const ts = this.now()
    this.db
      .prepare(
        `UPDATE host_initiative_revisions
         SET integrationBranch=?, integrationBranchMode=?, integrationBranchCreatedByHost=?, updatedAt=?
         WHERE id=?`,
      )
      .run(branch, input.mode, input.createdByHost ? 1 : 0, ts, target.id)
    return this.getRevision(target.id)!
  }

  getIntegrationBranch(initiativeId: string): {
    revisionId: string | null
    branch: string | null
    mode: IntegrationBranchMode
    createdByHost: boolean
  } {
    const rev =
      this.getActiveApprovedRevision(initiativeId) ??
      this.getActiveDraftRevision(initiativeId) ??
      this.ensureBaselineRevision(initiativeId)
    if (!rev) {
      return { revisionId: null, branch: null, mode: 'none', createdByHost: false }
    }
    return {
      revisionId: rev.revisionId,
      branch: rev.integrationBranch,
      mode: rev.integrationBranchMode ?? 'none',
      createdByHost: rev.integrationBranchCreatedByHost,
    }
  }
}
