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
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  computePlanBundle,
  computeDocSha256,
  hasSensitiveSegment,
  MAX_INITIATIVE_DOC_BYTES,
  planBundleDigest,
  readInitiativeDoc,
  type InitiativeDocMeta,
  type PlanBundleEntry,
} from './initiative-fs.ts'
import { gitInfo } from './initiative-git.ts'
import {
  isPlanBundleMember,
  PLAN_BUNDLE_DOC_PATH,
  validateSlug,
  type DocApprovalStatus,
  type InitiativeApproval,
  type InitiativeStore,
} from './initiatives.ts'
import { redact } from './supervision.ts'

/**
 * MVP-0 Handoff (FR-006, DR-001, IR-004, SEC-004): full-chain approval freshness check and immutable
 * frozen snapshots under `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/` that are mounted
 * read-only into the Worker container at `/handoff`.
 */

export const HANDOFF_MOUNT_POINT = '/handoff'
export const HANDOFF_MANIFEST_SCHEMA = 'codex-orchestration/handoff-manifest@1'
export const HANDOFF_MANIFEST_FILE = 'manifest.json'
export const HANDOFF_UPSTREAM_REPORTS_DIR = 'upstream-reports'

/** Upstream gate documents that are single-file approvals (checked only when present in MVP-0). */
export const UPSTREAM_GATE_DOCS = ['intent.md', 'spec.md'] as const
export type UpstreamGateDoc = (typeof UPSTREAM_GATE_DOCS)[number]

const INITIATIVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const REVISION_ID_RE = /^rev-([1-9][0-9]{0,8})$/

export interface DocTreeNode {
  name: string
  path: string
  kind: 'dir' | 'file'
  approvalStatus?: DocApprovalStatus
  inPlanBundle?: boolean
  children?: DocTreeNode[]
}

const ROOT_DOC_PRIORITY: Record<string, number> = {
  'intent.md': 0,
  'spec.md': 1,
  'plan.md': 2,
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Builds a deterministic hierarchical tree from relative initiative doc paths
 * (e.g. `intent.md`, `spec.md`, `plan.md`, `plans/tasks/TASK-001.md`).
 */
export function buildDocTree(
  docs: ReadonlyArray<{ filename: string; approvalStatus: DocApprovalStatus; inPlanBundle: boolean }>,
): DocTreeNode[] {
  interface MutableDir {
    name: string
    path: string
    files: DocTreeNode[]
    dirs: Map<string, MutableDir>
  }
  const root: MutableDir = { name: '', path: '', files: [], dirs: new Map() }
  for (const doc of docs) {
    const parts = doc.filename.split('/').filter(Boolean)
    if (parts.length === 0) continue
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      const dirPath = cur.path ? `${cur.path}/${seg}` : seg
      let child = cur.dirs.get(seg)
      if (!child) {
        child = { name: seg, path: dirPath, files: [], dirs: new Map() }
        cur.dirs.set(seg, child)
      }
      cur = child
    }
    cur.files.push({
      name: parts[parts.length - 1],
      path: doc.filename,
      kind: 'file',
      approvalStatus: doc.approvalStatus,
      inPlanBundle: doc.inPlanBundle,
    })
  }
  const finalize = (dir: MutableDir, isRoot: boolean): DocTreeNode[] => {
    const files = [...dir.files].sort((a, b) => {
      if (isRoot) {
        const pa = ROOT_DOC_PRIORITY[a.name] ?? 100
        const pb = ROOT_DOC_PRIORITY[b.name] ?? 100
        if (pa !== pb) return pa - pb
      }
      return compareCodePoints(a.name, b.name)
    })
    const dirs = Array.from(dir.dirs.values())
      .sort((a, b) => compareCodePoints(a.name, b.name))
      .map(
        (d): DocTreeNode => ({
          name: d.name,
          path: d.path,
          kind: 'dir',
          inPlanBundle: d.path === 'plans' || d.path.startsWith('plans/'),
          children: finalize(d, false),
        }),
      )
    return [...files, ...dirs]
  }
  return finalize(root, true)
}

export interface ChainDocState {
  /** `intent.md`, `spec.md` or `__plan_bundle__`. */
  docPath: string
  present: boolean
  /** Raw single-file sha256 (intent/spec) or bundle_sha256 (plan). Null when absent or unreadable. */
  sha256: string | null
  /** `stale` also covers fail-closed unreadable docs (see `error`). Absent docs report `unapproved`. */
  status: DocApprovalStatus
  latestApproval: InitiativeApproval | null
  error: string | null
}

export interface PlanBundleChainState extends ChainDocState {
  entries: PlanBundleEntry[]
  legacyApproval: InitiativeApproval | null
  requiresReapproval: boolean
}

export interface ApprovalChain {
  intent: ChainDocState
  spec: ChainDocState
  plan: PlanBundleChainState
  /** True only when plan.md exists, its bundle approval is valid and every present upstream doc is valid. */
  chainValid: boolean
  /** Present gate docs whose approval no longer matches (or that cannot be verified). */
  staleDocs: string[]
  /** Present gate docs without any approval. */
  unapprovedDocs: string[]
}

export interface ChainBlocker {
  code: 'APPROVAL_STALE' | 'APPROVAL_REQUIRED'
  docPath: string
  message: string
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function isMissing(e: unknown): boolean {
  return Boolean(e && typeof e === 'object' && (e as { code?: unknown }).code === 'ENOENT')
}

function upstreamState(
  repoDir: string,
  store: InitiativeStore,
  init: { id: string; slug: string },
  docPath: UpstreamGateDoc,
  secrets: readonly string[],
): ChainDocState {
  let sha256: string
  try {
    sha256 = readInitiativeDoc(repoDir, init.slug, docPath, { expectedSlug: init.slug, secrets }).sha256
  } catch (e) {
    if (isMissing(e)) {
      return { docPath, present: false, sha256: null, status: 'unapproved', latestApproval: null, error: null }
    }
    // Fail closed: something exists at the gate path but cannot be verified (symlink, oversize, ...).
    const latest = store.latestApproval(init.id, docPath) ?? null
    return { docPath, present: true, sha256: null, status: 'stale', latestApproval: latest, error: errorMessage(e) }
  }
  const info = store.docApprovalStatus(init.id, docPath, sha256)
  return { docPath, present: true, sha256, status: info.status, latestApproval: info.latestApproval, error: null }
}

function finishChain(intent: ChainDocState, spec: ChainDocState, plan: PlanBundleChainState): ApprovalChain {
  const gates = [intent, spec, plan]
  const staleDocs = gates.filter((d) => d.present && d.status === 'stale').map((d) => d.docPath)
  const unapprovedDocs = gates.filter((d) => d.present && d.status === 'unapproved').map((d) => d.docPath)
  const chainValid =
    plan.present && plan.status === 'valid' && [intent, spec].every((d) => !d.present || d.status === 'valid')
  return { intent, spec, plan, chainValid, staleDocs, unapprovedDocs }
}

/**
 * Strict chain evaluation used by `initiative-show` and `initiative-spawn`: reads intent.md / spec.md
 * through the controlled-directory guards and recomputes the plan bundle_sha256 (fail-closed).
 */
export function readApprovalChain(
  repoDir: string,
  store: InitiativeStore,
  init: { id: string; slug: string },
  secrets: readonly string[] = [],
): ApprovalChain {
  const intent = upstreamState(repoDir, store, init, 'intent.md', secrets)
  const spec = upstreamState(repoDir, store, init, 'spec.md', secrets)
  let plan: PlanBundleChainState
  try {
    const bundle = computePlanBundle(repoDir, init.slug, { expectedSlug: init.slug, secrets })
    const info = store.planBundleApprovalStatus(init.id, bundle.bundleSha256)
    plan = {
      docPath: PLAN_BUNDLE_DOC_PATH,
      present: true,
      sha256: bundle.bundleSha256,
      status: info.status,
      latestApproval: info.latestApproval,
      error: null,
      entries: bundle.entries,
      legacyApproval: info.legacyApproval,
      requiresReapproval: info.requiresReapproval,
    }
  } catch (e) {
    const info = store.planBundleApprovalStatus(init.id, null)
    const missing = isMissing(e)
    plan = {
      docPath: PLAN_BUNDLE_DOC_PATH,
      present: !missing,
      sha256: null,
      status: missing ? 'unapproved' : 'stale',
      latestApproval: info.latestApproval,
      error: missing ? null : errorMessage(e),
      entries: [],
      legacyApproval: info.legacyApproval,
      requiresReapproval: info.requiresReapproval,
    }
  }
  return finishChain(intent, spec, plan)
}

/**
 * Cheap chain evaluation from an existing doc listing (used for the `pendingApproval` badge that is
 * polled frequently). Display-only: spawn always re-runs the strict `readApprovalChain`.
 */
export function chainFromDocMetas(
  store: InitiativeStore,
  initiativeId: string,
  metas: readonly InitiativeDocMeta[],
): ApprovalChain {
  const single = (docPath: UpstreamGateDoc): ChainDocState => {
    const meta = metas.find((m) => m.filename === docPath)
    if (!meta) return { docPath, present: false, sha256: null, status: 'unapproved', latestApproval: null, error: null }
    const info = store.docApprovalStatus(initiativeId, docPath, meta.sha256)
    return { docPath, present: true, sha256: meta.sha256, status: info.status, latestApproval: info.latestApproval, error: null }
  }
  const members = metas.filter((m) => isPlanBundleMember(m.filename))
  const hasPlan = metas.some((m) => m.filename === 'plan.md')
  const entries = members.map((m) => ({ path: m.filename, sha256: m.sha256, bytes: m.bytes }))
  const sha256 = hasPlan ? planBundleDigest(entries) : null
  const info = store.planBundleApprovalStatus(initiativeId, sha256)
  const plan: PlanBundleChainState = {
    docPath: PLAN_BUNDLE_DOC_PATH,
    present: hasPlan,
    sha256,
    status: hasPlan ? info.status : 'unapproved',
    latestApproval: info.latestApproval,
    error: null,
    entries,
    legacyApproval: info.legacyApproval,
    requiresReapproval: info.requiresReapproval,
  }
  return finishChain(single('intent.md'), single('spec.md'), plan)
}

/** First upstream (intent.md, spec.md) blocker that must stop `initiative-spawn`, if any. */
export function upstreamChainBlocker(chain: ApprovalChain): ChainBlocker | undefined {
  for (const doc of [chain.intent, chain.spec]) {
    if (!doc.present || doc.status === 'valid') continue
    if (doc.status === 'unapproved') {
      return {
        code: 'APPROVAL_REQUIRED',
        docPath: doc.docPath,
        message: `APPROVAL_REQUIRED: upstream ${doc.docPath} exists but has not been approved; approve it before spawning`,
      }
    }
    return {
      code: 'APPROVAL_STALE',
      docPath: doc.docPath,
      message: doc.error
        ? `APPROVAL_STALE: upstream ${doc.docPath} cannot be verified (${doc.error}); spawn is blocked`
        : `APPROVAL_STALE: upstream ${doc.docPath} was modified after approval; re-approval is required`,
    }
  }
  return undefined
}

/** Best-effort repository HEAD for `manifest.plannedBaseCommit` (null outside a git repository). */
export function plannedBaseCommit(repoDir: string, secrets: readonly string[] = []): string | null {
  try {
    const info = gitInfo(repoDir, 'head', { secrets })
    return info.op === 'head' ? info.head : null
  } catch {
    return null
  }
}

export interface HandoffFileRecord {
  /** POSIX path relative to the snapshot root (and to docs/initiatives/{slug}/). */
  path: string
  /** sha256 of the approved source bytes. */
  sha256: string
  bytes: number
  /** True when host secrets were replaced by `[REDACTED]` in the frozen copy. */
  redacted: boolean
  /** sha256 of the frozen copy (equals `sha256` unless `redacted`). */
  snapshotSha256: string
}

export interface HandoffManifest {
  schema: typeof HANDOFF_MANIFEST_SCHEMA
  initiativeId: string
  initiativeSlug: string
  revisionId: string
  revision: number
  /** The `__plan_bundle__` approval that authorized this spawn. */
  approvalId: string
  approvals: Record<string, string | null>
  spawnId: string
  intentSha256: string | null
  specSha256: string | null
  planBundleSha256: string
  plannedBaseCommit: string | null
  actualBaseCommit: string | null
  baseDriftSummary: string | null
  confirmedMandate: { tasks: Array<{ title: string; scope: string }> }
  humanNarrowing: { deselectedTasks: Array<{ title: string; scope: string }> }
  expectedWriteSet: string[]
  protectedFiles: string[]
  /** MVP-0: always empty (no outer-loop verifier yet). */
  allowedTestPaths: string[]
  verifyCommands: string[]
  waivers: unknown[]
  evalReceipts: unknown[]
  files: HandoffFileRecord[]
  planBundleEntries: PlanBundleEntry[]
  upstreamReports: string[]
  createdAt: string
}

export interface FreezeHandoffInput {
  stateDir: string
  repoDir: string
  initiativeId: string
  slug: string
  chain: ApprovalChain
  planApprovalId: string
  spawnId: string
  confirmedTasks: Array<{ title: string; scope: string }>
  deselectedTasks?: Array<{ title: string; scope: string }>
  plannedBaseCommit?: string | null
  secrets?: readonly string[]
  now?: () => number
}

export interface FrozenHandoff {
  revision: number
  revisionId: string
  dir: string
  manifest: HandoffManifest
  manifestSha256: string
}

export class HandoffError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.name = 'HandoffError'
    this.code = code
  }
}

export function validateInitiativeId(id: string): string {
  if (typeof id !== 'string' || !INITIATIVE_ID_RE.test(id) || id.includes('..')) {
    throw new HandoffError('HANDOFF_INVALID_ID', 'initiative id is not safe for a state directory path')
  }
  return id
}

export function validateRevisionId(revisionId: string): number {
  const match = typeof revisionId === 'string' ? REVISION_ID_RE.exec(revisionId) : null
  if (!match) throw new HandoffError('HANDOFF_INVALID_REVISION', 'revision id must look like rev-{n}')
  return Number(match[1])
}

/** Creates (or verifies) a private 0700 directory that must not be a symlink. */
function ensurePrivateDir(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'EEXIST') throw e
  }
  const st = lstatSync(path)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new HandoffError('HANDOFF_UNSAFE_PATH', `${path} is not a private directory`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && st.uid !== uid) {
    throw new HandoffError('HANDOFF_UNSAFE_PATH', `${path} is not owned by the host user`)
  }
  chmodSync(path, 0o700)
}

function revisionsRoot(stateDir: string, initiativeId: string, create: boolean): string {
  const realState = realpathSync(stateDir)
  const uid = process.getuid?.()
  const parts = ['initiatives', validateInitiativeId(initiativeId), 'revisions']
  let cur = realState
  for (const part of parts) {
    cur = join(cur, part)
    if (create) ensurePrivateDir(cur)
    else {
      const st = lstatSync(cur)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new HandoffError('HANDOFF_UNSAFE_PATH', `${cur} is not a private directory`)
      }
      if (uid !== undefined && st.uid !== uid) {
        throw new HandoffError('HANDOFF_UNSAFE_PATH', `${cur} is not owned by the host user`)
      }
      if ((st.mode & 0o022) !== 0) {
        throw new HandoffError('HANDOFF_UNSAFE_PATH', `${cur} must not be group/world writable`)
      }
    }
  }
  return cur
}

function writePrivateFile(path: string, data: Buffer | string): void {
  const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600)
  try {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    let off = 0
    while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  chmodSync(path, 0o600)
}

/** Reads a regular file without following a final symlink and without blocking on FIFOs. */
function readRegularFile(path: string): Buffer {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
  const fd = openSync(path, flags)
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new HandoffError('HANDOFF_UNSAFE_PATH', `${path} is not a regular file`)
    if (st.size > MAX_INITIATIVE_DOC_BYTES) throw new HandoffError('HANDOFF_UNSAFE_PATH', `${path} exceeds 256 KiB`)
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

function assertSafeSourceDirChain(realRepo: string, segments: readonly string[]): void {
  let cur = realRepo
  for (const seg of segments) {
    cur = join(cur, seg)
    const st = lstatSync(cur)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new HandoffError('HANDOFF_UNSAFE_PATH', `source directory ${cur} is not a real directory`)
    }
  }
}

function redactSecrets(buf: Buffer, secrets: readonly string[]): { data: Buffer; redacted: boolean } {
  const original = buf.toString('utf8')
  const cleaned = redact(original, secrets)
  if (cleaned === original) return { data: buf, redacted: false }
  return { data: Buffer.from(cleaned, 'utf8'), redacted: true }
}

function nextRevision(root: string): number {
  let max = 0
  for (const name of readdirSync(root)) {
    const m = REVISION_ID_RE.exec(name)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}

function stale(message: string): never {
  throw new HandoffError('APPROVAL_STALE', message)
}

/**
 * Freezes the approved chain into a new immutable `rev-{n}` snapshot. Every frozen file is re-read
 * from disk (no symlink following) and must hash to the approved value, otherwise APPROVAL_STALE.
 * Host secrets are never copied into the snapshot.
 */
export function freezeHandoffSnapshot(input: FreezeHandoffInput): FrozenHandoff {
  const { chain } = input
  if (!chain.chainValid || !chain.plan.sha256) stale('approval chain is not valid; snapshot refused')
  const slug = validateSlug(input.slug)
  const secrets = input.secrets ?? []
  const realRepo = realpathSync(input.repoDir)
  const baseChain = ['docs', 'initiatives', slug]
  assertSafeSourceDirChain(realRepo, baseChain)
  const slugDir = join(realRepo, ...baseChain)

  const sources: Array<{ path: string; sha256: string }> = []
  for (const doc of [chain.intent, chain.spec]) {
    if (!doc.present) continue
    if (doc.status !== 'valid' || !doc.sha256) stale(`${doc.docPath} is not approved`)
    sources.push({ path: doc.docPath, sha256: doc.sha256 })
  }
  for (const entry of chain.plan.entries) sources.push({ path: entry.path, sha256: entry.sha256 })

  const collected: Array<{ record: HandoffFileRecord; data: Buffer }> = []
  for (const source of sources) {
    const segments = source.path.split('/')
    if (hasSensitiveSegment(segments)) {
      throw new HandoffError('HANDOFF_UNSAFE_PATH', `sensitive document path is prohibited in snapshot: ${source.path}`)
    }
    if (
      source.path.includes('\\') ||
      source.path.includes('\0') ||
      !segments.length ||
      segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.')) ||
      !source.path.endsWith('.md')
    ) {
      throw new HandoffError('HANDOFF_UNSAFE_PATH', `unsafe document path ${source.path}`)
    }
    const targetAbs = join(slugDir, ...segments)
    let raw: Buffer
    try {
      assertSafeSourceDirChain(realRepo, [...baseChain, ...segments.slice(0, -1)])
      raw = readRegularFile(targetAbs)
      if (realpathSync(targetAbs) !== targetAbs) {
        throw new HandoffError('HANDOFF_UNSAFE_PATH', `source path ${source.path} traverses a symlink`)
      }
    } catch (e) {
      if (e instanceof HandoffError) throw e
      stale(`${source.path} cannot be read for the snapshot (${errorMessage(e)})`)
    }
    const sha256 = computeDocSha256(raw)
    if (sha256 !== source.sha256) stale(`${source.path} changed after approval`)
    const { data, redacted } = redactSecrets(raw, secrets)
    collected.push({
      record: {
        path: source.path,
        sha256,
        bytes: raw.length,
        redacted,
        snapshotSha256: redacted ? computeDocSha256(data) : sha256,
      },
      data,
    })
  }
  const planEntries = collected
    .filter((c) => c.record.path === 'plan.md' || c.record.path.startsWith('plans/'))
    .map((c) => ({ path: c.record.path, sha256: c.record.sha256, bytes: c.record.bytes }))
  if (planBundleDigest(planEntries) !== chain.plan.sha256) stale('plan bundle changed after approval')

  const root = revisionsRoot(input.stateDir, input.initiativeId, true)
  const tmp = join(root, `.tmp-${randomUUID()}`)
  mkdirSync(tmp, { mode: 0o700 })
  chmodSync(tmp, 0o700)
  try {
    for (const { record, data } of collected) {
      const segments = record.path.split('/')
      let dir = tmp
      for (const seg of segments.slice(0, -1)) {
        dir = join(dir, seg)
        ensurePrivateDir(dir)
      }
      writePrivateFile(join(dir, segments[segments.length - 1]), data)
    }
    ensurePrivateDir(join(tmp, HANDOFF_UPSTREAM_REPORTS_DIR))

    const createdAt = new Date((input.now ?? Date.now)()).toISOString()
    for (let attempt = 0; attempt < 5; attempt++) {
      const revision = nextRevision(root)
      const revisionId = `rev-${revision}`
      const manifest: HandoffManifest = {
        schema: HANDOFF_MANIFEST_SCHEMA,
        initiativeId: input.initiativeId,
        initiativeSlug: slug,
        revisionId,
        revision,
        approvalId: input.planApprovalId,
        approvals: {
          'intent.md': chain.intent.present ? (chain.intent.latestApproval?.id ?? null) : null,
          'spec.md': chain.spec.present ? (chain.spec.latestApproval?.id ?? null) : null,
          [PLAN_BUNDLE_DOC_PATH]: input.planApprovalId,
        },
        spawnId: input.spawnId,
        intentSha256: chain.intent.present ? chain.intent.sha256 : null,
        specSha256: chain.spec.present ? chain.spec.sha256 : null,
        planBundleSha256: chain.plan.sha256!,
        plannedBaseCommit: input.plannedBaseCommit ?? null,
        actualBaseCommit: null,
        baseDriftSummary: null,
        confirmedMandate: { tasks: input.confirmedTasks.map((t) => ({ title: t.title, scope: t.scope })) },
        humanNarrowing: {
          deselectedTasks: (input.deselectedTasks ?? []).map((t) => ({ title: t.title, scope: t.scope })),
        },
        expectedWriteSet: [],
        protectedFiles: [],
        allowedTestPaths: [],
        verifyCommands: [],
        waivers: [],
        evalReceipts: [],
        files: collected.map((c) => c.record),
        planBundleEntries: planEntries,
        upstreamReports: [],
        createdAt,
      }
      const manifestText = JSON.stringify(manifest, null, 2) + '\n'
      const manifestPath = join(tmp, HANDOFF_MANIFEST_FILE)
      rmSync(manifestPath, { force: true })
      writePrivateFile(manifestPath, manifestText)
      const dir = join(root, revisionId)
      try {
        lstatSync(dir)
        continue
      } catch {
        /* free slot */
      }
      try {
        renameSync(tmp, dir)
      } catch (e) {
        const code = (e as { code?: unknown }).code
        if (code === 'EEXIST' || code === 'ENOTEMPTY') continue
        throw e
      }
      return {
        revision,
        revisionId,
        dir,
        manifest,
        manifestSha256: createHash('sha256').update(manifestText).digest('hex'),
      }
    }
    throw new HandoffError('HANDOFF_REVISION_CONFLICT', 'could not allocate a new snapshot revision')
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  }
}

/**
 * Removes a snapshot that was never referenced (the spawn transaction failed). Referenced snapshots
 * are retained for audit (DR-003) and must not be discarded.
 */
export function discardUnreferencedHandoff(frozen: FrozenHandoff): void {
  rmSync(frozen.dir, { recursive: true, force: true })
}

/** Ticket trigger metadata that binds a spawned Ticket to its frozen snapshot. */
export interface TicketHandoffRef {
  initiativeId: string
  revisionId: string
}

export function ticketHandoffRef(meta: Record<string, unknown> | undefined | null): TicketHandoffRef | undefined {
  if (!meta || meta.handoffRevision === undefined || meta.handoffRevision === null) return undefined
  return { initiativeId: String(meta.initiativeId ?? ''), revisionId: String(meta.handoffRevision) }
}

/**
 * Resolves and verifies the snapshot directory of a Ticket (fail-closed): safe ids, no symlink in
 * the `{stateDir}/initiatives/{id}/revisions/rev-{n}` chain, private directory and a manifest that
 * matches the reference.
 */
export function resolveHandoffDir(stateDir: string, ref: TicketHandoffRef): string {
  validateInitiativeId(ref.initiativeId)
  const revision = validateRevisionId(ref.revisionId)
  let root: string
  try {
    root = revisionsRoot(stateDir, ref.initiativeId, false)
  } catch (e) {
    if (e instanceof HandoffError) throw e
    throw new HandoffError('HANDOFF_UNAVAILABLE', `snapshot root is missing (${errorMessage(e)})`)
  }
  const dir = join(root, ref.revisionId)
  let st
  try {
    st = lstatSync(dir)
  } catch (e) {
    throw new HandoffError('HANDOFF_UNAVAILABLE', `snapshot ${ref.revisionId} is missing (${errorMessage(e)})`)
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new HandoffError('HANDOFF_UNSAFE_PATH', `snapshot ${ref.revisionId} is not a private directory`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && st.uid !== uid) {
    throw new HandoffError('HANDOFF_UNSAFE_PATH', `snapshot ${ref.revisionId} is not owned by the host user`)
  }
  if ((st.mode & 0o022) !== 0) {
    throw new HandoffError('HANDOFF_UNSAFE_PATH', `snapshot ${ref.revisionId} must not be group/world writable`)
  }
  let manifest: Partial<HandoffManifest>
  try {
    manifest = JSON.parse(readRegularFile(join(dir, HANDOFF_MANIFEST_FILE)).toString('utf8'))
  } catch (e) {
    throw new HandoffError('HANDOFF_UNAVAILABLE', `snapshot manifest is unreadable (${errorMessage(e)})`)
  }
  if (
    manifest.schema !== HANDOFF_MANIFEST_SCHEMA ||
    manifest.initiativeId !== ref.initiativeId ||
    manifest.revisionId !== ref.revisionId ||
    manifest.revision !== revision
  ) {
    throw new HandoffError('HANDOFF_UNAVAILABLE', 'snapshot manifest does not match the Ticket reference')
  }
  const rel = relative(realpathSync(stateDir), realpathSync(dir))
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep)[0] !== 'initiatives') {
    throw new HandoffError('HANDOFF_UNSAFE_PATH', 'snapshot escapes the host state directory')
  }
  return resolve(dir)
}

/** Read a frozen manifest (tests, trace and diagnostics). */
export function readHandoffManifest(dir: string): HandoffManifest {
  return JSON.parse(readFileSync(join(dir, HANDOFF_MANIFEST_FILE), 'utf8')) as HandoffManifest
}

/** Structured `/handoff` reference embedded into every Worker turn prompt of a spawned Ticket. */
export function workerHandoffBrief(revisionId: string) {
  return {
    mount: HANDOFF_MOUNT_POINT,
    revisionId,
    manifest: `${HANDOFF_MOUNT_POINT}/${HANDOFF_MANIFEST_FILE}`,
    plan: `${HANDOFF_MOUNT_POINT}/plan.md`,
    instructions:
      'Before changing code, read /handoff/manifest.json and /handoff/plan.md (and the intent.md, spec.md and plans/** files listed in manifest.files). /handoff is the read-only frozen approved design: never modify it; the mandate stays authoritative.',
  }
}
