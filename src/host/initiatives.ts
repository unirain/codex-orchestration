import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export const INITIATIVE_STAGES = [
  'discovery',
  'intent',
  'spec',
  'plan',
  'awaiting_approval',
  'executing',
  'completed',
  'archived',
] as const

export type InitiativeStage = (typeof INITIATIVE_STAGES)[number]

export type InitiativeTurnState =
  | 'queued'
  | 'prepared'
  | 'active'
  | 'retry'
  | 'completed'
  | 'failed'
  | 'interrupted'

export interface InitiativeRecord {
  id: string
  title: string
  slug: string
  stage: InitiativeStage
  threadId: string | null
  model: string | null
  requestedModel: string | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

export interface InitiativeApproval {
  id: string
  initiativeId: string
  docPath: string
  sha256: string
  approver: string
  approvedAt: number
}

export interface InitiativeTicketLink {
  initiativeId: string
  ticketId: string
  approvalId: string
  taskTitle: string
  createdAt: number
}

export interface InitiativeTurn {
  id: string
  initiativeId: string
  triggerId: string | null
  text: string
  turn: string | null
  state: InitiativeTurnState
  attempt: number
  due: number
  payloadHash: string | null
}

export interface InitiativeSpawnRecord {
  id: string
  initiativeId: string
  payloadHash: string
  receipt: unknown
  createdAt: number
}

export interface InitiativeMessageReceiptRecord {
  id: string
  initiativeId: string
  payloadHash: string
  receipt: unknown
  createdAt: number
}

export interface ProposedTicketTask {
  tempId: string
  title: string
  scope: string
  selected: boolean
}

export type DocApprovalStatus = 'valid' | 'stale' | 'unapproved'

/**
 * Reserved approval key for the aggregate plan bundle (`plan.md` + `plans/**\/*.md`), stored in
 * `host_initiative_approvals.docPath` together with the bundle_sha256 (DR-002, MVP-0 keeps v4).
 */
export const PLAN_BUNDLE_DOC_PATH = '__plan_bundle__'
/** Pre-MVP-0 single-file plan approvals. They are fail-closed and must be re-approved once as a bundle. */
export const LEGACY_PLAN_DOC_PATH = 'plan.md'
export const INVALID_PLAN_APPROVAL_TARGET = 'INVALID_PLAN_APPROVAL_TARGET'
export const IDEMPOTENCY_CONFLICT = 'IDEMPOTENCY_CONFLICT'
export const STALE_GATE_PLAN_BUNDLE = 'STALE_GATE_PLAN_BUNDLE'
export const DEFAULT_REVISION_ID = 'rev-1'

export const WAIVER_KINDS = [
  'stage',
  'structure',
  'eval',
  'verifier',
  'dependency',
  'base_drift',
] as const

export type InitiativeWaiverKind = (typeof WAIVER_KINDS)[number]

export interface InitiativeWaiver {
  id: string
  initiativeId: string
  kind: InitiativeWaiverKind
  target: string
  targetSha256: string | null
  reason: string
  waivedBy: string
  waiverHash: string
  idempotencyKey: string | null
  payloadHash: string | null
  createdAt: number
}

export interface RecordWaiverInput {
  id?: string
  initiativeId: string
  kind: InitiativeWaiverKind
  target: string
  targetSha256?: string | null
  reason: string
  waivedBy: string
  waiverHash?: string
  idempotencyKey?: string | null
  payloadHash?: string | null
}

export const EVAL_VERDICTS = ['READY', 'NOT READY', 'infra_error'] as const
export type InitiativeEvalVerdict = (typeof EVAL_VERDICTS)[number]

export const EVAL_BLOCKER_CLASSES = [
  'none',
  'doc_omission',
  'human_decision',
  'contradiction',
] as const
export type InitiativeEvalBlockerClass = (typeof EVAL_BLOCKER_CLASSES)[number]

export interface InitiativeEvalRecord {
  id: string
  initiativeId: string
  docPath: string
  targetSha256: string
  verdict: InitiativeEvalVerdict
  score: number | null
  dimensionScores: Record<string, unknown>
  findings: unknown[]
  needsHumanDecision: boolean
  blockerClass: InitiativeEvalBlockerClass
  round: number
  whatWasNotChecked: string
  reportPath: string | null
  report: string
  threadId: string | null
  model: string | null
  idempotencyKey: string | null
  payloadHash: string | null
  createdAt: number
}

export interface RecordEvalInput {
  id?: string
  initiativeId: string
  docPath: string
  targetSha256: string
  verdict: InitiativeEvalVerdict
  score?: number | null
  dimensionScores?: Record<string, unknown>
  findings?: readonly unknown[]
  needsHumanDecision?: boolean
  blockerClass?: InitiativeEvalBlockerClass
  round?: number
  whatWasNotChecked?: string
  reportPath?: string | null
  report?: string
  threadId?: string | null
  model?: string | null
  idempotencyKey?: string | null
  payloadHash?: string | null
}

export const DELIVERABLE_STATUSES = [
  'pending',
  'waiting_gate',
  'waiting_dependency',
  'blocked_base_drift',
  'blocked_upstream',
  'spawned',
  'merged',
  'superseded',
] as const

export type InitiativeDeliverableStatus = (typeof DELIVERABLE_STATUSES)[number]

export interface InitiativeDeliverable {
  id: string
  initiativeId: string
  deliverableId: string
  revisionId: string
  planBundleSha256: string
  summary: string
  tasks: string[]
  dependsOn: string[]
  gateAfter: string | null
  expectedWriteSet: string[]
  protectedFiles: string[]
  allowedTestPaths: string[]
  verifyCommands: string[]
  status: InitiativeDeliverableStatus
  ticketId: string | null
  behindBase: boolean
  humanNarrowing: string | null
  supersededByTicketId: string | null
  blockedReason: string | null
  createdAt: number
  updatedAt: number
}

export interface CreateDeliverableInput {
  id?: string
  initiativeId: string
  deliverableId: string
  revisionId?: string
  planBundleSha256: string
  summary: string
  tasks: readonly string[]
  dependsOn?: readonly string[]
  gateAfter?: string | null
  expectedWriteSet?: readonly string[]
  protectedFiles?: readonly string[]
  allowedTestPaths?: readonly string[]
  verifyCommands?: readonly string[]
  status?: InitiativeDeliverableStatus
  ticketId?: string | null
  behindBase?: boolean
  humanNarrowing?: string | null
  supersededByTicketId?: string | null
  blockedReason?: string | null
}

export type UpsertDeliverableInput = CreateDeliverableInput

export interface UpdateDeliverablePatch {
  status?: InitiativeDeliverableStatus
  ticketId?: string | null
  behindBase?: boolean
  humanNarrowing?: string | null
  supersededByTicketId?: string | null
  blockedReason?: string | null
}

export const GATE_STATUSES = ['pending', 'approved'] as const
export type InitiativeGateStatus = (typeof GATE_STATUSES)[number]

export interface InitiativeGate {
  id: string
  initiativeId: string
  gateId: string
  revisionId: string
  planBundleSha256: string
  dependsOn: string[]
  evidence: string
  unlocks: string[]
  status: InitiativeGateStatus
  approvedBy: string | null
  approvedAt: number | null
  approvalNote: string | null
  idempotencyKey: string | null
  payloadHash: string | null
  createdAt: number
  updatedAt: number
}

export interface CreateGateInput {
  id?: string
  initiativeId: string
  gateId: string
  revisionId?: string
  planBundleSha256: string
  dependsOn?: readonly string[]
  evidence?: string
  unlocks?: readonly string[]
  status?: InitiativeGateStatus
  approvedBy?: string | null
  approvedAt?: number | null
  approvalNote?: string | null
  idempotencyKey?: string | null
  payloadHash?: string | null
}

export type UpsertGateInput = CreateGateInput

export interface ApproveGateInput {
  id?: string
  initiativeId?: string
  gateId?: string
  revisionId?: string
  approvedBy: string
  approvalNote?: string | null
  expectedPlanBundleSha256?: string | null
  idempotencyKey?: string | null
  payloadHash?: string | null
}

export type ExecutionTestEntry =
  | string
  | {
      command: string
      status?: string
      summary?: string
      [key: string]: unknown
    }

export interface InitiativeExecutionReport {
  id: string
  initiativeId: string
  deliverableId: string
  ticketId: string
  revisionId: string
  summary: string
  filesChanged: string[]
  testsRun: ExecutionTestEntry[]
  followups: string[]
  reportMarkdown: string
  createdAt: number
}

export interface RecordReportInput {
  id?: string
  initiativeId: string
  deliverableId: string
  ticketId: string
  revisionId?: string
  summary: string
  filesChanged?: readonly string[]
  testsRun?: readonly ExecutionTestEntry[]
  followups?: readonly string[]
  reportMarkdown?: string
}

/**
 * True for documents that belong to the plan bundle and therefore can only be approved through
 * `docPath = '__plan_bundle__'` (`plan.md` itself and anything below `plans/`).
 */
export function isPlanBundleMember(docPath: string): boolean {
  const normalized = String(docPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .toLowerCase()
  return normalized === LEGACY_PLAN_DOC_PATH || normalized.startsWith('plans/')
}

export interface PlanBundleApprovalStatus {
  status: DocApprovalStatus
  latestApproval: InitiativeApproval | null
  /** Latest legacy single-file `plan.md` approval, if any (informational, never authorizes spawn). */
  legacyApproval: InitiativeApproval | null
  /** True when only a legacy `plan.md` approval exists: a one-time `__plan_bundle__` re-approval is required. */
  requiresReapproval: boolean
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const SHA256_RE = /^[a-f0-9]{64}$/i

const GENERIC_PLAN_HEADINGS = new Set([
  'plan',
  'overview',
  'summary',
  'context',
  'background',
  'goals',
  'non-goals',
  'risks',
  'testing',
  'tests',
  'verification',
  'rollback',
  'rollout',
  'dependencies',
  'human approval',
  'approval',
  'tasks',
  'tickets',
  'milestones',
  'phases',
  '计划',
  '概述',
  '背景',
  '目标',
  '非目标',
  '风险',
  '测试',
  '验证',
  '回滚',
  '任务',
  '工单',
  '任务清单',
  '审批',
])

function stripMarkdownFormatting(input: string): string {
  return input
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitTitleAndScope(raw: string): { title: string; scope: string } {
  const clean = stripMarkdownFormatting(raw)
  const sepMatch = /^(.{2,80}?)\s*(?:：|:|—|--|\s-\s)\s*(.+)$/.exec(clean)
  if (sepMatch && sepMatch[1].trim() && sepMatch[2].trim()) {
    return { title: sepMatch[1].trim(), scope: sepMatch[2].trim() }
  }
  const title = clean.length > 80 ? clean.slice(0, 77).trimEnd() + '...' : clean
  return { title, scope: clean }
}

export function extractPlanTasks(markdown: string, fallbackTitle: string): ProposedTicketTask[] {
  const lines = String(markdown ?? '').split(/\r?\n/)
  const tasks: Array<{ title: string; scope: string }> = []
  let inCodeBlock = false

  // Strategy 1: Checkbox task items (- [ ] / * [ ] / 1. [ ])
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*```/.test(line)) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) continue
    const cbMatch = /^\s*(?:[-*+]|\d+\.)\s+\[[ xX]\]\s+(.+)$/.exec(line)
    if (cbMatch) {
      const base = splitTitleAndScope(cbMatch[1])
      const extras: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const next = lines[j]
        if (/^\s*```/.test(next) || /^\s*(?:[-*+]|\d+\.)\s+\[[ xX]\]/.test(next) || /^\s*#{1,6}\s/.test(next)) break
        if (/^\s{2,}(?:[-*+]|\d+\.)\s+(.+)$/.test(next)) {
          extras.push(stripMarkdownFormatting(next.replace(/^\s+(?:[-*+]|\d+\.)\s+/, '')))
          j++
        } else if (!next.trim()) {
          break
        } else {
          break
        }
      }
      const scope = extras.length > 0 ? `${base.scope}; ${extras.join('; ')}` : base.scope
      if (base.title) tasks.push({ title: base.title, scope: scope || base.title })
    }
  }

  // Strategy 2: Markdown tables with task/title/scope columns
  if (tasks.length === 0) {
    inCodeBlock = false
    for (let i = 0; i < lines.length - 2; i++) {
      if (/^\s*```/.test(lines[i])) {
        inCodeBlock = !inCodeBlock
        continue
      }
      if (inCodeBlock) continue
      const header = lines[i].trim()
      const divider = lines[i + 1]?.trim() ?? ''
      if (!header.startsWith('|') || !/^\|?\s*:?-{2,}/.test(divider)) continue
      const headers = header
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => stripMarkdownFormatting(c).toLowerCase())
      if (headers.length < 2) continue
      const titleIdx = headers.findIndex((h) => /(title|task|ticket|name|标题|任务|工单|名称)/.test(h))
      const scopeIdx = headers.findIndex((h) => /(scope|desc|summary|detail|goal|范围|描述|目标|内容)/.test(h))
      if (titleIdx < 0 && scopeIdx < 0) continue
      const resolvedTitleIdx = titleIdx >= 0 ? titleIdx : 0
      const resolvedScopeIdx = scopeIdx >= 0 ? scopeIdx : Math.min(resolvedTitleIdx + 1, headers.length - 1)
      let rowIdx = i + 2
      while (rowIdx < lines.length && lines[rowIdx].trim().startsWith('|')) {
        const cols = lines[rowIdx]
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => stripMarkdownFormatting(c))
        const rawTitle = cols[resolvedTitleIdx] ?? ''
        const rawScope = cols[resolvedScopeIdx] ?? rawTitle
        if (rawTitle && !/^-+$/.test(rawTitle)) {
          tasks.push({ title: rawTitle, scope: rawScope || rawTitle })
        }
        rowIdx++
      }
      if (tasks.length > 0) break
    }
  }

  // Strategy 3: Structured headings (### TASK-001 · ... / ## 1. ...)
  if (tasks.length === 0) {
    inCodeBlock = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/^\s*```/.test(line)) {
        inCodeBlock = !inCodeBlock
        continue
      }
      if (inCodeBlock) continue
      const hMatch = /^\s*#{2,4}\s+(.+)$/.exec(line)
      if (!hMatch) continue
      const cleanHeading = stripMarkdownFormatting(hMatch[1])
      if (!cleanHeading || GENERIC_PLAN_HEADINGS.has(cleanHeading.toLowerCase())) continue
      const bodyParts: string[] = []
      for (let j = i + 1; j < lines.length; j++) {
        const bodyLine = lines[j]
        if (/^\s*#{1,6}\s/.test(bodyLine)) break
        if (/^\s*```/.test(bodyLine)) break
        const stripped = stripMarkdownFormatting(bodyLine.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ''))
        if (stripped) bodyParts.push(stripped)
        if (bodyParts.join(' ').length >= 320) break
      }
      const parsed = splitTitleAndScope(cleanHeading)
      const scope = bodyParts.length > 0 ? bodyParts.join('; ') : parsed.scope
      tasks.push({ title: parsed.title, scope })
    }
  }

  // Strategy 4: Top-level bullet or numbered list items
  if (tasks.length === 0) {
    inCodeBlock = false
    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        inCodeBlock = !inCodeBlock
        continue
      }
      if (inCodeBlock) continue
      const bulletMatch = /^\s*(?:[-*+]|\d+\.)\s+(.+)$/.exec(line)
      if (!bulletMatch) continue
      const parsed = splitTitleAndScope(bulletMatch[1])
      if (parsed.title) tasks.push(parsed)
    }
  }

  // Strategy 5: Deterministic single-ticket fallback based on initiative title
  if (tasks.length === 0) {
    const cleanFallback = stripMarkdownFormatting(fallbackTitle) || 'Implement approved plan'
    const summaryLines = lines
      .filter((l) => l.trim() && !/^\s*#/.test(l) && !/^\s*```/.test(l))
      .map((l) => stripMarkdownFormatting(l))
      .filter(Boolean)
    const scope = summaryLines.slice(0, 3).join(' ').slice(0, 400) || cleanFallback
    tasks.push({ title: cleanFallback, scope })
  }

  const seen = new Set<string>()
  const deduped: ProposedTicketTask[] = []
  for (const item of tasks) {
    if (deduped.length >= 50) break
    const title = item.title.trim()
    const scope = item.scope.trim() || title
    if (!title) continue
    const sig = `${title}\0${scope}`
    if (seen.has(sig)) continue
    seen.add(sig)
    deduped.push({
      tempId: `task-${deduped.length + 1}`,
      title,
      scope,
      selected: true,
    })
  }
  return deduped
}

const ALLOWED_TRANSITIONS: Record<InitiativeStage, ReadonlySet<InitiativeStage>> = {
  discovery: new Set(['discovery', 'intent', 'spec', 'plan', 'awaiting_approval', 'archived']),
  intent: new Set(['intent', 'discovery', 'spec', 'plan', 'awaiting_approval', 'archived']),
  spec: new Set(['spec', 'intent', 'plan', 'awaiting_approval', 'archived']),
  plan: new Set(['plan', 'intent', 'spec', 'awaiting_approval', 'executing', 'archived']),
  awaiting_approval: new Set(['awaiting_approval', 'intent', 'spec', 'plan', 'executing', 'archived']),
  executing: new Set(['executing', 'completed', 'archived']),
  completed: new Set(['completed', 'archived']),
  archived: new Set([]),
}

/**
 * Single source of truth for Initiative stage transitions (backed by ALLOWED_TRANSITIONS).
 * Returns true when `from -> to` is a legal transition (self-transitions are legal except from archived).
 */
export function canTransitionInitiativeStage(from: InitiativeStage, to: InitiativeStage): boolean {
  if (!isValidStage(from) || !isValidStage(to)) return false
  return ALLOWED_TRANSITIONS[from].has(to)
}

/**
 * Throws the canonical `Illegal initiative stage transition` error when `from -> to` is not allowed.
 * Used by InitiativeStore.updateStage and by callers that must validate before side effects
 * (e.g. initiative_write_doc validates before touching the disk).
 */
export function assertInitiativeStageTransition(from: InitiativeStage, to: InitiativeStage): void {
  if (!isValidStage(to)) throw new Error('Unknown initiative stage: ' + String(to))
  if (!canTransitionInitiativeStage(from, to)) {
    throw new Error(`Illegal initiative stage transition: ${from} -> ${to}`)
  }
}

export function validateSlug(slug: string): string {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    throw new Error(
      'Invalid initiative slug: must be 1-63 lowercase alphanumeric or hyphen characters starting with a letter or digit',
    )
  }
  return slug
}

export function isValidStage(stage: string): stage is InitiativeStage {
  return (INITIATIVE_STAGES as readonly string[]).includes(stage)
}

export function isValidWaiverKind(kind: string): kind is InitiativeWaiverKind {
  return (WAIVER_KINDS as readonly string[]).includes(kind)
}

export function isValidEvalVerdict(verdict: string): verdict is InitiativeEvalVerdict {
  return (EVAL_VERDICTS as readonly string[]).includes(verdict)
}

export function isValidEvalBlockerClass(blockerClass: string): blockerClass is InitiativeEvalBlockerClass {
  return (EVAL_BLOCKER_CLASSES as readonly string[]).includes(blockerClass)
}

export function isValidDeliverableStatus(status: string): status is InitiativeDeliverableStatus {
  return (DELIVERABLE_STATUSES as readonly string[]).includes(status)
}

export function isValidGateStatus(status: string): status is InitiativeGateStatus {
  return (GATE_STATUSES as readonly string[]).includes(status)
}

const DELIVERABLE_TRANSITIONS: Record<InitiativeDeliverableStatus, ReadonlySet<InitiativeDeliverableStatus>> = {
  pending: new Set([
    'pending',
    'waiting_gate',
    'waiting_dependency',
    'blocked_base_drift',
    'blocked_upstream',
    'spawned',
    'superseded',
  ]),
  waiting_dependency: new Set([
    'waiting_dependency',
    'pending',
    'waiting_gate',
    'blocked_base_drift',
    'blocked_upstream',
    'spawned',
    'superseded',
  ]),
  waiting_gate: new Set([
    'waiting_gate',
    'pending',
    'waiting_dependency',
    'blocked_base_drift',
    'blocked_upstream',
    'spawned',
    'superseded',
  ]),
  blocked_upstream: new Set([
    'blocked_upstream',
    'pending',
    'waiting_dependency',
    'waiting_gate',
    'blocked_base_drift',
    'spawned',
    'superseded',
  ]),
  blocked_base_drift: new Set([
    'blocked_base_drift',
    'pending',
    'waiting_dependency',
    'waiting_gate',
    'spawned',
    'superseded',
  ]),
  spawned: new Set(['spawned', 'merged', 'superseded']),
  merged: new Set(['merged']),
  superseded: new Set(['superseded']),
}

const IMMUTABLE_DELIVERABLE_STATUSES = new Set<InitiativeDeliverableStatus>(['spawned', 'merged', 'superseded'])

export function canTransitionDeliverableStatus(
  from: InitiativeDeliverableStatus,
  to: InitiativeDeliverableStatus,
): boolean {
  if (!isValidDeliverableStatus(from) || !isValidDeliverableStatus(to)) return false
  return DELIVERABLE_TRANSITIONS[from].has(to)
}

export function assertDeliverableStatusTransition(
  from: InitiativeDeliverableStatus,
  to: InitiativeDeliverableStatus,
): void {
  if (!isValidDeliverableStatus(to)) throw new Error('Unknown deliverable status: ' + String(to))
  if (!canTransitionDeliverableStatus(from, to)) {
    throw new Error(`Illegal deliverable status transition: ${from} -> ${to}`)
  }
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

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`)
  }
  return value.trim()
}

function requireSha256(value: unknown, label: string): string {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!normalized || !SHA256_RE.test(normalized)) {
    throw new Error(`${label} requires a valid SHA-256 hex digest`)
  }
  return normalized
}

function optionalSha256(value: string | null | undefined, label: string): string | null {
  if (value === undefined || value === null) return null
  return requireSha256(value, label)
}

function normalizeStringList(values: readonly string[] | undefined, label: string): string[] {
  if (values === undefined) return []
  if (!Array.isArray(values)) throw new Error(`${label} must be an array of strings`)
  const out: string[] = []
  for (const item of values) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error(`${label} entries must be non-empty strings`)
    }
    out.push(item.trim())
  }
  return out
}

function normalizeTestsRun(values: readonly ExecutionTestEntry[] | undefined): ExecutionTestEntry[] {
  if (values === undefined) return []
  if (!Array.isArray(values)) throw new Error('testsRun must be an array')
  const out: ExecutionTestEntry[] = []
  for (const item of values) {
    if (typeof item === 'string') {
      if (!item.trim()) throw new Error('testsRun string entries must be non-empty')
      out.push(item.trim())
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      if (typeof rec.command !== 'string' || !rec.command.trim()) {
        throw new Error('testsRun object entries require a non-empty command')
      }
      out.push({ ...rec, command: rec.command.trim() })
    } else {
      throw new Error('testsRun entries must be strings or command objects')
    }
  }
  return out
}

function normalizeRevisionId(revisionId?: string): string {
  if (revisionId === undefined) return DEFAULT_REVISION_ID
  return requireNonEmpty(revisionId, 'revisionId')
}

export class InitiativeStore {
  private readonly db: DatabaseSync
  private readonly now: () => number
  private savepointSeq = 0

  constructor(db: DatabaseSync, options: { now?: () => number } = {}) {
    this.db = db
    this.now = options.now ?? (() => Date.now())
    db.exec(`
      CREATE TABLE IF NOT EXISTS host_initiatives(
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        slug TEXT UNIQUE NOT NULL,
        stage TEXT NOT NULL,
        threadId TEXT,
        model TEXT,
        requestedModel TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        archivedAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS host_initiative_approvals(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        docPath TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        approver TEXT NOT NULL,
        approvedAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS host_initiative_approvals_idx
        ON host_initiative_approvals(initiativeId, docPath, approvedAt DESC);
      CREATE TABLE IF NOT EXISTS host_initiative_tickets(
        initiativeId TEXT NOT NULL,
        ticketId TEXT NOT NULL,
        approvalId TEXT NOT NULL,
        taskTitle TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        PRIMARY KEY(initiativeId, ticketId)
      );
      CREATE INDEX IF NOT EXISTS host_initiative_tickets_ticket_idx
        ON host_initiative_tickets(ticketId);
      CREATE TABLE IF NOT EXISTS host_initiative_turns(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        triggerId TEXT,
        text TEXT NOT NULL,
        turn TEXT,
        state TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        due INTEGER NOT NULL DEFAULT 0,
        payloadHash TEXT
      );
      CREATE INDEX IF NOT EXISTS host_initiative_turns_state_idx
        ON host_initiative_turns(initiativeId, state, due);
      CREATE TABLE IF NOT EXISTS host_initiative_spawns(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        payloadHash TEXT NOT NULL,
        receipt TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS host_initiative_messages(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        payloadHash TEXT NOT NULL,
        receipt TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS host_initiative_waivers(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        targetSha256 TEXT,
        reason TEXT NOT NULL,
        waivedBy TEXT NOT NULL,
        waiverHash TEXT NOT NULL,
        idempotencyKey TEXT,
        payloadHash TEXT,
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS host_initiative_waivers_init_idx
        ON host_initiative_waivers(initiativeId, kind, target, createdAt DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_waivers_idem_idx
        ON host_initiative_waivers(initiativeId, idempotencyKey)
        WHERE idempotencyKey IS NOT NULL;
      CREATE TABLE IF NOT EXISTS host_initiative_evals(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        docPath TEXT NOT NULL,
        targetSha256 TEXT NOT NULL,
        verdict TEXT NOT NULL,
        score INTEGER,
        dimensionScoresJson TEXT NOT NULL,
        findingsJson TEXT NOT NULL,
        needsHumanDecision INTEGER NOT NULL DEFAULT 0,
        blockerClass TEXT NOT NULL,
        round INTEGER NOT NULL,
        whatWasNotChecked TEXT NOT NULL,
        reportPath TEXT,
        report TEXT NOT NULL,
        threadId TEXT,
        model TEXT,
        idempotencyKey TEXT,
        payloadHash TEXT,
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS host_initiative_evals_lookup_idx
        ON host_initiative_evals(initiativeId, docPath, createdAt DESC);
      CREATE INDEX IF NOT EXISTS host_initiative_evals_hash_idx
        ON host_initiative_evals(initiativeId, docPath, targetSha256, createdAt DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_evals_idem_idx
        ON host_initiative_evals(initiativeId, idempotencyKey)
        WHERE idempotencyKey IS NOT NULL;
      CREATE TABLE IF NOT EXISTS host_initiative_deliverables(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        deliverableId TEXT NOT NULL,
        revisionId TEXT NOT NULL DEFAULT 'rev-1',
        planBundleSha256 TEXT NOT NULL,
        summary TEXT NOT NULL,
        tasksJson TEXT NOT NULL,
        dependsOnJson TEXT NOT NULL,
        gateAfter TEXT,
        expectedWriteSetJson TEXT NOT NULL,
        protectedFilesJson TEXT NOT NULL,
        allowedTestPathsJson TEXT NOT NULL,
        verifyCommandsJson TEXT NOT NULL,
        status TEXT NOT NULL,
        ticketId TEXT,
        behindBase INTEGER NOT NULL DEFAULT 0,
        humanNarrowing TEXT,
        supersededByTicketId TEXT,
        blockedReason TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        UNIQUE(initiativeId, revisionId, deliverableId)
      );
      CREATE INDEX IF NOT EXISTS host_initiative_deliverables_init_idx
        ON host_initiative_deliverables(initiativeId, revisionId, status);
      CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_deliverables_ticket_idx
        ON host_initiative_deliverables(ticketId)
        WHERE ticketId IS NOT NULL;
      CREATE TABLE IF NOT EXISTS host_initiative_gates(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        gateId TEXT NOT NULL,
        revisionId TEXT NOT NULL DEFAULT 'rev-1',
        planBundleSha256 TEXT NOT NULL,
        dependsOnJson TEXT NOT NULL,
        evidence TEXT NOT NULL,
        unlocksJson TEXT NOT NULL,
        status TEXT NOT NULL,
        approvedBy TEXT,
        approvedAt INTEGER,
        approvalNote TEXT,
        idempotencyKey TEXT,
        payloadHash TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        UNIQUE(initiativeId, revisionId, gateId)
      );
      CREATE INDEX IF NOT EXISTS host_initiative_gates_init_idx
        ON host_initiative_gates(initiativeId, revisionId, status);
      CREATE UNIQUE INDEX IF NOT EXISTS host_initiative_gates_idem_idx
        ON host_initiative_gates(initiativeId, idempotencyKey)
        WHERE idempotencyKey IS NOT NULL;
      CREATE TABLE IF NOT EXISTS host_initiative_reports(
        id TEXT PRIMARY KEY,
        initiativeId TEXT NOT NULL,
        deliverableId TEXT NOT NULL,
        ticketId TEXT NOT NULL,
        revisionId TEXT NOT NULL DEFAULT 'rev-1',
        summary TEXT NOT NULL,
        filesChangedJson TEXT NOT NULL,
        testsRunJson TEXT NOT NULL,
        followupsJson TEXT NOT NULL,
        reportMarkdown TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS host_initiative_reports_init_idx
        ON host_initiative_reports(initiativeId, deliverableId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS host_initiative_reports_ticket_idx
        ON host_initiative_reports(ticketId, createdAt DESC);
    `)
  }

  private withSavepoint<T>(fn: () => T): T {
    const name = 'sp_init_' + ++this.savepointSeq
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

  private mapInitiative(row: Record<string, unknown> | undefined): InitiativeRecord | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      title: String(row.title),
      slug: String(row.slug),
      stage: String(row.stage) as InitiativeStage,
      threadId: row.threadId === null || row.threadId === undefined ? null : String(row.threadId),
      model: row.model === null || row.model === undefined ? null : String(row.model),
      requestedModel:
        row.requestedModel === null || row.requestedModel === undefined ? null : String(row.requestedModel),
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      archivedAt: row.archivedAt === null || row.archivedAt === undefined ? null : Number(row.archivedAt),
    }
  }

  private mapApproval(row: Record<string, unknown> | undefined): InitiativeApproval | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      docPath: String(row.docPath),
      sha256: String(row.sha256),
      approver: String(row.approver),
      approvedAt: Number(row.approvedAt),
    }
  }

  private mapTurn(row: Record<string, unknown> | undefined): InitiativeTurn | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      triggerId: row.triggerId === null || row.triggerId === undefined ? null : String(row.triggerId),
      text: String(row.text),
      turn: row.turn === null || row.turn === undefined ? null : String(row.turn),
      state: String(row.state) as InitiativeTurnState,
      attempt: Number(row.attempt),
      due: Number(row.due),
      payloadHash: row.payloadHash === null || row.payloadHash === undefined ? null : String(row.payloadHash),
    }
  }

  create(input: {
    id?: string
    title: string
    slug: string
    stage?: InitiativeStage
    requestedModel?: string | null
  }): InitiativeRecord {
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (!title) throw new Error('Initiative requires a non-empty title')
    const slug = validateSlug(input.slug)
    const stage: InitiativeStage = input.stage ?? 'discovery'
    if (!isValidStage(stage) || stage === 'executing' || stage === 'completed' || stage === 'archived') {
      throw new Error(`Invalid initial initiative stage: ${String(input.stage)}`)
    }
    if (this.db.prepare('SELECT 1 FROM host_initiatives WHERE slug=?').get(slug)) {
      throw new Error(`Initiative slug already exists: ${slug}`)
    }
    const id = input.id?.trim() || randomUUID()
    if (this.db.prepare('SELECT 1 FROM host_initiatives WHERE id=?').get(id)) {
      throw new Error(`Initiative ID already exists: ${id}`)
    }
    const ts = this.now()
    this.db
      .prepare(
        `INSERT INTO host_initiatives(id, title, slug, stage, threadId, model, requestedModel, createdAt, updatedAt, archivedAt)
         VALUES(?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL)`,
      )
      .run(id, title, slug, stage, input.requestedModel ?? null, ts, ts)
    return this.get(id)!
  }

  get(id: string): InitiativeRecord | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiatives WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapInitiative(row)
  }

  getBySlug(slug: string): InitiativeRecord | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiatives WHERE slug=?').get(slug) as
      | Record<string, unknown>
      | undefined
    return this.mapInitiative(row)
  }

  getByIdOrSlug(idOrSlug: string): InitiativeRecord | undefined {
    const trimmed = typeof idOrSlug === 'string' ? idOrSlug.trim() : ''
    if (!trimmed) return undefined
    return this.get(trimmed) ?? this.getBySlug(trimmed)
  }

  list(options: { includeArchived?: boolean } = {}): InitiativeRecord[] {
    const rows = (
      options.includeArchived === false
        ? this.db
            .prepare("SELECT * FROM host_initiatives WHERE stage <> 'archived' ORDER BY updatedAt DESC, rowid DESC")
            .all()
        : this.db.prepare('SELECT * FROM host_initiatives ORDER BY updatedAt DESC, rowid DESC').all()
    ) as Record<string, unknown>[]
    return rows.map((r) => this.mapInitiative(r)!)
  }

  updateStage(id: string, nextStage: InitiativeStage): InitiativeRecord {
    const current = this.get(id)
    if (!current) throw new Error('Unknown initiative: ' + id)
    assertInitiativeStageTransition(current.stage, nextStage)
    const ts = this.now()
    const archivedAt = nextStage === 'archived' ? (current.archivedAt ?? ts) : current.archivedAt
    this.db
      .prepare('UPDATE host_initiatives SET stage=?, updatedAt=?, archivedAt=? WHERE id=?')
      .run(nextStage, ts, archivedAt, id)
    return this.get(id)!
  }

  bindThread(
    id: string,
    binding: { threadId: string; model?: string | null; requestedModel?: string | null },
  ): InitiativeRecord {
    const current = this.get(id)
    if (!current) throw new Error('Unknown initiative: ' + id)
    if (current.stage === 'archived') throw new Error('Cannot bind thread to an archived initiative')
    if (!binding.threadId?.trim()) throw new Error('Thread ID is required')
    const ts = this.now()
    this.db
      .prepare(
        'UPDATE host_initiatives SET threadId=?, model=?, requestedModel=COALESCE(?, requestedModel), updatedAt=? WHERE id=?',
      )
      .run(
        binding.threadId.trim(),
        binding.model ?? current.model,
        binding.requestedModel ?? null,
        ts,
        id,
      )
    return this.get(id)!
  }

  archive(id: string): InitiativeRecord {
    const current = this.get(id)
    if (!current) throw new Error('Unknown initiative: ' + id)
    if (current.stage === 'archived') return current
    return this.updateStage(id, 'archived')
  }

  recordApproval(input: {
    id?: string
    initiativeId: string
    docPath: string
    sha256: string
    approver: string
  }): InitiativeApproval {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    if (current.stage === 'archived') throw new Error('Cannot approve documents of an archived initiative')
    const docPath = input.docPath?.trim()
    const sha256 = input.sha256?.trim().toLowerCase()
    const approver = input.approver?.trim()
    if (!docPath) throw new Error('Approval requires a document path')
    if (!sha256 || !SHA256_RE.test(sha256)) throw new Error('Approval requires a valid SHA-256 hex digest')
    if (!approver) throw new Error('Approval requires an approver')
    if (isPlanBundleMember(docPath)) {
      throw new Error(
        `${INVALID_PLAN_APPROVAL_TARGET}: plan documents must be approved as the aggregate ${PLAN_BUNDLE_DOC_PATH}`,
      )
    }

    const id = input.id?.trim() || randomUUID()
    const ts = this.now()
    this.db
      .prepare(
        'INSERT INTO host_initiative_approvals(id, initiativeId, docPath, sha256, approver, approvedAt) VALUES(?, ?, ?, ?, ?, ?)',
      )
      .run(id, input.initiativeId, docPath, sha256, approver, ts)
    this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
    return this.getApproval(id)!
  }

  getApproval(approvalId: string): InitiativeApproval | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_approvals WHERE id=?').get(approvalId) as
      | Record<string, unknown>
      | undefined
    return this.mapApproval(row)
  }

  latestApproval(initiativeId: string, docPath: string): InitiativeApproval | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM host_initiative_approvals WHERE initiativeId=? AND docPath=? ORDER BY approvedAt DESC, rowid DESC LIMIT 1',
      )
      .get(initiativeId, docPath) as Record<string, unknown> | undefined
    return this.mapApproval(row)
  }

  listApprovals(initiativeId: string): InitiativeApproval[] {
    const rows = this.db
      .prepare('SELECT * FROM host_initiative_approvals WHERE initiativeId=? ORDER BY approvedAt DESC, rowid DESC')
      .all(initiativeId) as Record<string, unknown>[]
    return rows.map((r) => this.mapApproval(r)!)
  }

  docApprovalStatus(
    initiativeId: string,
    docPath: string,
    currentSha256: string,
  ): { status: DocApprovalStatus; latestApproval: InitiativeApproval | null } {
    const latest = this.latestApproval(initiativeId, docPath) ?? null
    if (!latest) return { status: 'unapproved', latestApproval: null }
    const valid = latest.sha256.toLowerCase() === currentSha256.trim().toLowerCase()
    return { status: valid ? 'valid' : 'stale', latestApproval: latest }
  }

  /**
   * Aggregate plan bundle status. Only `docPath = '__plan_bundle__'` approvals can be `valid`;
   * a legacy `plan.md` approval without any bundle approval is reported as `stale` with
   * `requiresReapproval = true` (fail-closed, one-time re-approval as a bundle).
   */
  planBundleApprovalStatus(initiativeId: string, currentBundleSha256: string | null): PlanBundleApprovalStatus {
    const latest = this.latestApproval(initiativeId, PLAN_BUNDLE_DOC_PATH) ?? null
    const legacy = this.latestApproval(initiativeId, LEGACY_PLAN_DOC_PATH) ?? null
    if (latest) {
      const valid =
        currentBundleSha256 !== null && latest.sha256.toLowerCase() === currentBundleSha256.trim().toLowerCase()
      return { status: valid ? 'valid' : 'stale', latestApproval: latest, legacyApproval: legacy, requiresReapproval: false }
    }
    if (legacy) return { status: 'stale', latestApproval: null, legacyApproval: legacy, requiresReapproval: true }
    return { status: 'unapproved', latestApproval: null, legacyApproval: null, requiresReapproval: false }
  }

  linkTicket(input: {
    initiativeId: string
    ticketId: string
    approvalId: string
    taskTitle: string
  }): InitiativeTicketLink {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    const approval = this.getApproval(input.approvalId)
    if (!approval || approval.initiativeId !== input.initiativeId) {
      throw new Error('Approval does not belong to this initiative')
    }
    const ticketId = input.ticketId?.trim()
    const taskTitle = input.taskTitle?.trim()
    if (!ticketId || !taskTitle) throw new Error('Ticket link requires ticketId and taskTitle')

    const existing = this.db
      .prepare('SELECT * FROM host_initiative_tickets WHERE initiativeId=? AND ticketId=?')
      .get(input.initiativeId, ticketId) as Record<string, unknown> | undefined
    if (existing) {
      if (String(existing.approvalId) !== input.approvalId) {
        throw new Error(`Conflicting ticket link for ${ticketId}`)
      }
      return {
        initiativeId: String(existing.initiativeId),
        ticketId: String(existing.ticketId),
        approvalId: String(existing.approvalId),
        taskTitle: String(existing.taskTitle),
        createdAt: Number(existing.createdAt),
      }
    }

    const ts = this.now()
    this.db
      .prepare(
        'INSERT INTO host_initiative_tickets(initiativeId, ticketId, approvalId, taskTitle, createdAt) VALUES(?, ?, ?, ?, ?)',
      )
      .run(input.initiativeId, ticketId, input.approvalId, taskTitle, ts)
    return {
      initiativeId: input.initiativeId,
      ticketId,
      approvalId: input.approvalId,
      taskTitle,
      createdAt: ts,
    }
  }

  listTickets(initiativeId: string): InitiativeTicketLink[] {
    const rows = this.db
      .prepare('SELECT * FROM host_initiative_tickets WHERE initiativeId=? ORDER BY createdAt ASC, rowid ASC')
      .all(initiativeId) as Record<string, unknown>[]
    return rows.map((r) => ({
      initiativeId: String(r.initiativeId),
      ticketId: String(r.ticketId),
      approvalId: String(r.approvalId),
      taskTitle: String(r.taskTitle),
      createdAt: Number(r.createdAt),
    }))
  }

  findByTicket(ticketId: string): InitiativeTicketLink[] {
    const rows = this.db
      .prepare('SELECT * FROM host_initiative_tickets WHERE ticketId=? ORDER BY createdAt ASC, rowid ASC')
      .all(ticketId) as Record<string, unknown>[]
    return rows.map((r) => ({
      initiativeId: String(r.initiativeId),
      ticketId: String(r.ticketId),
      approvalId: String(r.approvalId),
      taskTitle: String(r.taskTitle),
      createdAt: Number(r.createdAt),
    }))
  }

  listAllTicketLinks(): InitiativeTicketLink[] {
    const rows = this.db
      .prepare('SELECT * FROM host_initiative_tickets ORDER BY createdAt ASC, rowid ASC')
      .all() as Record<string, unknown>[]
    return rows.map((r) => ({
      initiativeId: String(r.initiativeId),
      ticketId: String(r.ticketId),
      approvalId: String(r.approvalId),
      taskTitle: String(r.taskTitle),
      createdAt: Number(r.createdAt),
    }))
  }

  enqueueTurn(input: {
    id?: string
    initiativeId: string
    triggerId?: string | null
    text: string
    state?: InitiativeTurnState
    due?: number
    payloadHash?: string | null
  }): InitiativeTurn {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    if (current.stage === 'archived') throw new Error('Cannot queue turns for an archived initiative')
    if (typeof input.text !== 'string' || !input.text.trim()) {
      throw new Error('Initiative turn requires non-empty text')
    }
    const id = input.id?.trim() || randomUUID()
    const state: InitiativeTurnState = input.state ?? 'queued'
    const due = input.due ?? 0
    this.db
      .prepare(
        `INSERT INTO host_initiative_turns(id, initiativeId, triggerId, text, turn, state, attempt, due, payloadHash)
         VALUES(?, ?, ?, ?, NULL, ?, 0, ?, ?)`,
      )
      .run(id, input.initiativeId, input.triggerId ?? null, input.text, state, due, input.payloadHash ?? null)
    return this.getTurn(id)!
  }

  getTurn(id: string): InitiativeTurn | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_turns WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapTurn(row)
  }

  listTurns(
    initiativeId: string,
    options: { states?: readonly InitiativeTurnState[] } = {},
  ): InitiativeTurn[] {
    if (options.states && options.states.length > 0) {
      const placeholders = options.states.map(() => '?').join(',')
      const rows = this.db
        .prepare(
          `SELECT * FROM host_initiative_turns WHERE initiativeId=? AND state IN (${placeholders}) ORDER BY rowid ASC`,
        )
        .all(initiativeId, ...options.states) as Record<string, unknown>[]
      return rows.map((r) => this.mapTurn(r)!)
    }
    const rows = this.db
      .prepare('SELECT * FROM host_initiative_turns WHERE initiativeId=? ORDER BY rowid ASC')
      .all(initiativeId) as Record<string, unknown>[]
    return rows.map((r) => this.mapTurn(r)!)
  }

  listRunnableTurns(now = this.now()): InitiativeTurn[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM host_initiative_turns WHERE state IN ('queued', 'retry') AND due <= ? ORDER BY due ASC, rowid ASC",
      )
      .all(now) as Record<string, unknown>[]
    return rows.map((r) => this.mapTurn(r)!)
  }

  updateTurn(
    id: string,
    patch: { state?: InitiativeTurnState; turn?: string | null; attempt?: number; due?: number },
  ): InitiativeTurn {
    const existing = this.getTurn(id)
    if (!existing) throw new Error('Unknown initiative turn: ' + id)
    const nextState = patch.state ?? existing.state
    const nextTurn = patch.turn !== undefined ? patch.turn : existing.turn
    const nextAttempt = patch.attempt !== undefined ? patch.attempt : existing.attempt
    const nextDue = patch.due !== undefined ? patch.due : existing.due
    this.db
      .prepare('UPDATE host_initiative_turns SET state=?, turn=?, attempt=?, due=? WHERE id=?')
      .run(nextState, nextTurn, nextAttempt, nextDue, id)
    return this.getTurn(id)!
  }

  getSpawnReceipt(id: string): InitiativeSpawnRecord | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_spawns WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      payloadHash: String(row.payloadHash),
      receipt: JSON.parse(String(row.receipt)),
      createdAt: Number(row.createdAt),
    }
  }

  saveSpawnReceipt(input: {
    id: string
    initiativeId: string
    payloadHash: string
    receipt: unknown
  }): void {
    this.db
      .prepare(
        'INSERT INTO host_initiative_spawns(id, initiativeId, payloadHash, receipt, createdAt) VALUES(?, ?, ?, ?, ?)',
      )
      .run(input.id, input.initiativeId, input.payloadHash, JSON.stringify(input.receipt), this.now())
  }

  getMessageReceipt(id: string): InitiativeMessageReceiptRecord | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_messages WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      payloadHash: String(row.payloadHash),
      receipt: JSON.parse(String(row.receipt)),
      createdAt: Number(row.createdAt),
    }
  }

  saveMessageReceipt(input: {
    id: string
    initiativeId: string
    payloadHash: string
    receipt: unknown
  }): void {
    this.db
      .prepare(
        'INSERT INTO host_initiative_messages(id, initiativeId, payloadHash, receipt, createdAt) VALUES(?, ?, ?, ?, ?)',
      )
      .run(input.id, input.initiativeId, input.payloadHash, JSON.stringify(input.receipt), this.now())
  }

  private mapWaiver(row: Record<string, unknown> | undefined): InitiativeWaiver | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      kind: String(row.kind) as InitiativeWaiverKind,
      target: String(row.target),
      targetSha256: row.targetSha256 === null || row.targetSha256 === undefined ? null : String(row.targetSha256),
      reason: String(row.reason),
      waivedBy: String(row.waivedBy),
      waiverHash: String(row.waiverHash),
      idempotencyKey:
        row.idempotencyKey === null || row.idempotencyKey === undefined ? null : String(row.idempotencyKey),
      payloadHash: row.payloadHash === null || row.payloadHash === undefined ? null : String(row.payloadHash),
      createdAt: Number(row.createdAt),
    }
  }

  private mapEval(row: Record<string, unknown> | undefined): InitiativeEvalRecord | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      docPath: String(row.docPath),
      targetSha256: String(row.targetSha256),
      verdict: String(row.verdict) as InitiativeEvalVerdict,
      score: row.score === null || row.score === undefined ? null : Number(row.score),
      dimensionScores: JSON.parse(String(row.dimensionScoresJson)) as Record<string, unknown>,
      findings: JSON.parse(String(row.findingsJson)) as unknown[],
      needsHumanDecision: Number(row.needsHumanDecision) !== 0,
      blockerClass: String(row.blockerClass) as InitiativeEvalBlockerClass,
      round: Number(row.round),
      whatWasNotChecked: String(row.whatWasNotChecked),
      reportPath: row.reportPath === null || row.reportPath === undefined ? null : String(row.reportPath),
      report: String(row.report),
      threadId: row.threadId === null || row.threadId === undefined ? null : String(row.threadId),
      model: row.model === null || row.model === undefined ? null : String(row.model),
      idempotencyKey:
        row.idempotencyKey === null || row.idempotencyKey === undefined ? null : String(row.idempotencyKey),
      payloadHash: row.payloadHash === null || row.payloadHash === undefined ? null : String(row.payloadHash),
      createdAt: Number(row.createdAt),
    }
  }

  private mapDeliverable(row: Record<string, unknown> | undefined): InitiativeDeliverable | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      deliverableId: String(row.deliverableId),
      revisionId: String(row.revisionId),
      planBundleSha256: String(row.planBundleSha256),
      summary: String(row.summary),
      tasks: JSON.parse(String(row.tasksJson)) as string[],
      dependsOn: JSON.parse(String(row.dependsOnJson)) as string[],
      gateAfter: row.gateAfter === null || row.gateAfter === undefined ? null : String(row.gateAfter),
      expectedWriteSet: JSON.parse(String(row.expectedWriteSetJson)) as string[],
      protectedFiles: JSON.parse(String(row.protectedFilesJson)) as string[],
      allowedTestPaths: JSON.parse(String(row.allowedTestPathsJson)) as string[],
      verifyCommands: JSON.parse(String(row.verifyCommandsJson)) as string[],
      status: String(row.status) as InitiativeDeliverableStatus,
      ticketId: row.ticketId === null || row.ticketId === undefined ? null : String(row.ticketId),
      behindBase: Number(row.behindBase) !== 0,
      humanNarrowing:
        row.humanNarrowing === null || row.humanNarrowing === undefined ? null : String(row.humanNarrowing),
      supersededByTicketId:
        row.supersededByTicketId === null || row.supersededByTicketId === undefined
          ? null
          : String(row.supersededByTicketId),
      blockedReason:
        row.blockedReason === null || row.blockedReason === undefined ? null : String(row.blockedReason),
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
    }
  }

  private mapGate(row: Record<string, unknown> | undefined): InitiativeGate | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      gateId: String(row.gateId),
      revisionId: String(row.revisionId),
      planBundleSha256: String(row.planBundleSha256),
      dependsOn: JSON.parse(String(row.dependsOnJson)) as string[],
      evidence: String(row.evidence),
      unlocks: JSON.parse(String(row.unlocksJson)) as string[],
      status: String(row.status) as InitiativeGateStatus,
      approvedBy: row.approvedBy === null || row.approvedBy === undefined ? null : String(row.approvedBy),
      approvedAt: row.approvedAt === null || row.approvedAt === undefined ? null : Number(row.approvedAt),
      approvalNote: row.approvalNote === null || row.approvalNote === undefined ? null : String(row.approvalNote),
      idempotencyKey:
        row.idempotencyKey === null || row.idempotencyKey === undefined ? null : String(row.idempotencyKey),
      payloadHash: row.payloadHash === null || row.payloadHash === undefined ? null : String(row.payloadHash),
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
    }
  }

  private mapReport(row: Record<string, unknown> | undefined): InitiativeExecutionReport | undefined {
    if (!row) return undefined
    return {
      id: String(row.id),
      initiativeId: String(row.initiativeId),
      deliverableId: String(row.deliverableId),
      ticketId: String(row.ticketId),
      revisionId: String(row.revisionId),
      summary: String(row.summary),
      filesChanged: JSON.parse(String(row.filesChangedJson)) as string[],
      testsRun: JSON.parse(String(row.testsRunJson)) as ExecutionTestEntry[],
      followups: JSON.parse(String(row.followupsJson)) as string[],
      reportMarkdown: String(row.reportMarkdown),
      createdAt: Number(row.createdAt),
    }
  }

  // ---- v5: host_initiative_waivers -----------------------------------------

  recordWaiver(input: RecordWaiverInput): InitiativeWaiver {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    if (current.stage === 'archived') throw new Error('Cannot record waivers for an archived initiative')
    if (!isValidWaiverKind(input.kind)) throw new Error('Unknown waiver kind: ' + String(input.kind))
    const target = requireNonEmpty(input.target, 'Waiver target')
    const targetSha256 = optionalSha256(input.targetSha256, 'Waiver targetSha256')
    const reason = requireNonEmpty(input.reason, 'Waiver reason')
    const waivedBy = requireNonEmpty(input.waivedBy, 'Waiver actor')
    const idempotencyKey =
      input.idempotencyKey === undefined || input.idempotencyKey === null
        ? null
        : requireNonEmpty(input.idempotencyKey, 'Waiver idempotencyKey')
    const payloadHash =
      input.payloadHash !== undefined && input.payloadHash !== null
        ? requireNonEmpty(input.payloadHash, 'Waiver payloadHash')
        : sha256Of({ kind: input.kind, target, targetSha256, reason, waivedBy })

    if (idempotencyKey !== null) {
      const existing = this.getWaiverByIdempotencyKey(input.initiativeId, idempotencyKey)
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          throw new Error(`${IDEMPOTENCY_CONFLICT}: waiver idempotencyKey reused with different payload`)
        }
        return existing
      }
    }

    const id = input.id?.trim() || randomUUID()
    if (this.getWaiver(id)) throw new Error(`Waiver ID already exists: ${id}`)
    const waiverHash =
      input.waiverHash !== undefined
        ? requireSha256(input.waiverHash, 'Waiver hash')
        : sha256Of({ id, initiativeId: input.initiativeId, kind: input.kind, target, targetSha256, reason, waivedBy })

    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `INSERT INTO host_initiative_waivers(
            id, initiativeId, kind, target, targetSha256, reason, waivedBy, waiverHash, idempotencyKey, payloadHash, createdAt
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.initiativeId,
          input.kind,
          target,
          targetSha256,
          reason,
          waivedBy,
          waiverHash,
          idempotencyKey,
          payloadHash,
          ts,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getWaiver(id)!
    })
  }

  getWaiver(id: string): InitiativeWaiver | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_waivers WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapWaiver(row)
  }

  getWaiverByIdempotencyKey(initiativeId: string, idempotencyKey: string): InitiativeWaiver | undefined {
    const row = this.db
      .prepare('SELECT * FROM host_initiative_waivers WHERE initiativeId=? AND idempotencyKey=?')
      .get(initiativeId, idempotencyKey) as Record<string, unknown> | undefined
    return this.mapWaiver(row)
  }

  listWaivers(
    initiativeId: string,
    filter: { kind?: InitiativeWaiverKind; target?: string } = {},
  ): InitiativeWaiver[] {
    const clauses = ['initiativeId=?']
    const params: unknown[] = [initiativeId]
    if (filter.kind !== undefined) {
      clauses.push('kind=?')
      params.push(filter.kind)
    }
    if (filter.target !== undefined) {
      clauses.push('target=?')
      params.push(filter.target)
    }
    const rows = this.db
      .prepare(`SELECT * FROM host_initiative_waivers WHERE ${clauses.join(' AND ')} ORDER BY createdAt DESC, rowid DESC`)
      .all(...(params as string[])) as Record<string, unknown>[]
    return rows.map((r) => this.mapWaiver(r)!)
  }

  /**
   * Look up the newest waiver for `(initiativeId, kind, target)`. When `targetSha256` is provided,
   * only waivers bound to that exact digest match (fail-closed if the underlying document changed).
   */
  findActiveWaiver(
    initiativeId: string,
    kind: InitiativeWaiverKind,
    target: string,
    targetSha256?: string | null,
  ): InitiativeWaiver | undefined {
    if (targetSha256 !== undefined && targetSha256 !== null) {
      const sha = requireSha256(targetSha256, 'targetSha256')
      const row = this.db
        .prepare(
          `SELECT * FROM host_initiative_waivers
           WHERE initiativeId=? AND kind=? AND target=? AND LOWER(targetSha256)=?
           ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
        )
        .get(initiativeId, kind, target, sha) as Record<string, unknown> | undefined
      return this.mapWaiver(row)
    }
    const row = this.db
      .prepare(
        `SELECT * FROM host_initiative_waivers
         WHERE initiativeId=? AND kind=? AND target=?
         ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
      )
      .get(initiativeId, kind, target) as Record<string, unknown> | undefined
    return this.mapWaiver(row)
  }

  /**
   * Anti-forgery check for deterministic waiver headers in spec.md / plan.md (FR-008 / BR-009).
   * Returns the persisted waiver only when id, initiativeId, optional kind/target, and optional
   * hash prefix all match a genuine persisted row.
   */
  verifyWaiverHeader(
    initiativeId: string,
    waiverId: string,
    options: { kind?: InitiativeWaiverKind; target?: string; hashPrefix?: string } = {},
  ): InitiativeWaiver | null {
    const waiver = this.getWaiver(waiverId)
    if (!waiver || waiver.initiativeId !== initiativeId) return null
    if (options.kind !== undefined && waiver.kind !== options.kind) return null
    if (options.target !== undefined && waiver.target !== options.target) return null
    if (options.hashPrefix !== undefined) {
      const prefix = options.hashPrefix.trim().toLowerCase()
      if (!prefix || !waiver.waiverHash.toLowerCase().startsWith(prefix)) return null
    }
    return waiver
  }

  // ---- v5: host_initiative_evals -------------------------------------------

  recordEval(input: RecordEvalInput): InitiativeEvalRecord {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    if (current.stage === 'archived') throw new Error('Cannot record evaluations for an archived initiative')
    const docPath = requireNonEmpty(input.docPath, 'Evaluation docPath')
    const targetSha256 = requireSha256(input.targetSha256, 'Evaluation targetSha256')
    if (!isValidEvalVerdict(input.verdict)) throw new Error('Unknown eval verdict: ' + String(input.verdict))
    const blockerClass: InitiativeEvalBlockerClass = input.blockerClass ?? 'none'
    if (!isValidEvalBlockerClass(blockerClass)) {
      throw new Error('Unknown eval blockerClass: ' + String(blockerClass))
    }

    let score: number | null
    if (input.verdict === 'infra_error') {
      if (input.score === undefined || input.score === null) {
        score = null
      } else {
        if (!Number.isSafeInteger(input.score) || input.score < 0 || input.score > 100) {
          throw new Error('Evaluation score must be an integer between 0 and 100')
        }
        score = input.score
      }
    } else {
      if (typeof input.score !== 'number' || !Number.isSafeInteger(input.score) || input.score < 0 || input.score > 100) {
        throw new Error('Evaluation score must be an integer between 0 and 100')
      }
      score = input.score
    }

    const round = input.round ?? (input.verdict === 'infra_error' ? 0 : 1)
    if (!Number.isSafeInteger(round) || round < 0) {
      throw new Error('Evaluation round must be a non-negative integer')
    }
    const dimensionScores = input.dimensionScores ?? {}
    if (!dimensionScores || typeof dimensionScores !== 'object' || Array.isArray(dimensionScores)) {
      throw new Error('Evaluation dimensionScores must be a plain object')
    }
    const findings = input.findings ?? []
    if (!Array.isArray(findings)) {
      throw new Error('Evaluation findings must be an array')
    }
    const needsHumanDecision = input.needsHumanDecision === true
    const whatWasNotChecked = typeof input.whatWasNotChecked === 'string' ? input.whatWasNotChecked : ''
    const reportPath =
      input.reportPath === undefined || input.reportPath === null ? null : requireNonEmpty(input.reportPath, 'reportPath')
    const report = typeof input.report === 'string' ? input.report : ''
    const threadId =
      input.threadId === undefined || input.threadId === null ? null : requireNonEmpty(input.threadId, 'threadId')
    const model = input.model === undefined || input.model === null ? null : requireNonEmpty(input.model, 'model')
    const idempotencyKey =
      input.idempotencyKey === undefined || input.idempotencyKey === null
        ? null
        : requireNonEmpty(input.idempotencyKey, 'Evaluation idempotencyKey')
    const payloadHash =
      input.payloadHash !== undefined && input.payloadHash !== null
        ? requireNonEmpty(input.payloadHash, 'Evaluation payloadHash')
        : sha256Of({
            docPath,
            targetSha256,
            verdict: input.verdict,
            score,
            dimensionScores,
            findings,
            needsHumanDecision,
            blockerClass,
            round,
            whatWasNotChecked,
            reportPath,
            report,
          })

    if (idempotencyKey !== null) {
      const existing = this.getEvalByIdempotencyKey(input.initiativeId, idempotencyKey)
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          throw new Error(`${IDEMPOTENCY_CONFLICT}: eval idempotencyKey reused with different payload`)
        }
        return existing
      }
    }

    const id = input.id?.trim() || randomUUID()
    if (this.getEval(id)) throw new Error(`Eval ID already exists: ${id}`)

    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `INSERT INTO host_initiative_evals(
            id, initiativeId, docPath, targetSha256, verdict, score,
            dimensionScoresJson, findingsJson, needsHumanDecision, blockerClass,
            round, whatWasNotChecked, reportPath, report, threadId, model,
            idempotencyKey, payloadHash, createdAt
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.initiativeId,
          docPath,
          targetSha256,
          input.verdict,
          score,
          JSON.stringify(dimensionScores),
          JSON.stringify(findings),
          needsHumanDecision ? 1 : 0,
          blockerClass,
          round,
          whatWasNotChecked,
          reportPath,
          report,
          threadId,
          model,
          idempotencyKey,
          payloadHash,
          ts,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getEval(id)!
    })
  }

  getEval(id: string): InitiativeEvalRecord | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_evals WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapEval(row)
  }

  getEvalByIdempotencyKey(initiativeId: string, idempotencyKey: string): InitiativeEvalRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM host_initiative_evals WHERE initiativeId=? AND idempotencyKey=?')
      .get(initiativeId, idempotencyKey) as Record<string, unknown> | undefined
    return this.mapEval(row)
  }

  latestEval(
    initiativeId: string,
    docPath: string,
    targetSha256?: string,
  ): InitiativeEvalRecord | undefined {
    if (targetSha256 !== undefined) {
      const sha = requireSha256(targetSha256, 'targetSha256')
      const row = this.db
        .prepare(
          `SELECT * FROM host_initiative_evals
           WHERE initiativeId=? AND docPath=? AND LOWER(targetSha256)=?
           ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
        )
        .get(initiativeId, docPath, sha) as Record<string, unknown> | undefined
      return this.mapEval(row)
    }
    const row = this.db
      .prepare(
        `SELECT * FROM host_initiative_evals
         WHERE initiativeId=? AND docPath=?
         ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
      )
      .get(initiativeId, docPath) as Record<string, unknown> | undefined
    return this.mapEval(row)
  }

  listEvals(
    initiativeId: string,
    filter: { docPath?: string; targetSha256?: string; verdict?: InitiativeEvalVerdict } = {},
  ): InitiativeEvalRecord[] {
    const clauses = ['initiativeId=?']
    const params: string[] = [initiativeId]
    if (filter.docPath !== undefined) {
      clauses.push('docPath=?')
      params.push(filter.docPath)
    }
    if (filter.targetSha256 !== undefined) {
      clauses.push('LOWER(targetSha256)=?')
      params.push(requireSha256(filter.targetSha256, 'targetSha256'))
    }
    if (filter.verdict !== undefined) {
      clauses.push('verdict=?')
      params.push(filter.verdict)
    }
    const rows = this.db
      .prepare(`SELECT * FROM host_initiative_evals WHERE ${clauses.join(' AND ')} ORDER BY createdAt DESC, rowid DESC`)
      .all(...params) as Record<string, unknown>[]
    return rows.map((r) => this.mapEval(r)!)
  }

  /** Counts evaluation rounds for a docPath; excludes `infra_error` attempts by default. */
  countEvalRounds(
    initiativeId: string,
    docPath: string,
    options: { verdict?: InitiativeEvalVerdict; excludeInfraErrors?: boolean } = {},
  ): number {
    const clauses = ['initiativeId=?', 'docPath=?']
    const params: string[] = [initiativeId, docPath]
    if (options.verdict !== undefined) {
      clauses.push('verdict=?')
      params.push(options.verdict)
    } else if (options.excludeInfraErrors !== false) {
      clauses.push("verdict <> 'infra_error'")
    }
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM host_initiative_evals WHERE ${clauses.join(' AND ')}`)
      .get(...params) as { n: number }
    return Number(row.n)
  }

  // ---- v5: host_initiative_deliverables ------------------------------------

  private validateDeliverableInput(input: CreateDeliverableInput) {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    if (current.stage === 'archived') throw new Error('Cannot modify deliverables for an archived initiative')
    const deliverableId = requireNonEmpty(input.deliverableId, 'deliverableId')
    const revisionId = normalizeRevisionId(input.revisionId)
    const planBundleSha256 = requireSha256(input.planBundleSha256, 'planBundleSha256')
    const summary = requireNonEmpty(input.summary, 'Deliverable summary')
    const tasks = normalizeStringList(input.tasks, 'tasks')
    const dependsOn = normalizeStringList(input.dependsOn, 'dependsOn')
    const gateAfter =
      input.gateAfter === undefined || input.gateAfter === null ? null : requireNonEmpty(input.gateAfter, 'gateAfter')
    const expectedWriteSet = normalizeStringList(input.expectedWriteSet, 'expectedWriteSet')
    const protectedFiles = normalizeStringList(input.protectedFiles, 'protectedFiles')
    const allowedTestPaths = normalizeStringList(input.allowedTestPaths, 'allowedTestPaths')
    const verifyCommands = normalizeStringList(input.verifyCommands, 'verifyCommands')
    const status: InitiativeDeliverableStatus = input.status ?? 'pending'
    if (!isValidDeliverableStatus(status)) throw new Error('Unknown deliverable status: ' + String(status))
    const ticketId =
      input.ticketId === undefined || input.ticketId === null ? null : requireNonEmpty(input.ticketId, 'ticketId')
    if (status === 'spawned' && !ticketId) {
      throw new Error('Spawned deliverable requires a ticketId')
    }
    const behindBase = input.behindBase === true
    const humanNarrowing =
      input.humanNarrowing === undefined || input.humanNarrowing === null
        ? null
        : requireNonEmpty(input.humanNarrowing, 'humanNarrowing')
    const supersededByTicketId =
      input.supersededByTicketId === undefined || input.supersededByTicketId === null
        ? null
        : requireNonEmpty(input.supersededByTicketId, 'supersededByTicketId')
    const blockedReason =
      input.blockedReason === undefined || input.blockedReason === null
        ? null
        : requireNonEmpty(input.blockedReason, 'blockedReason')
    return {
      deliverableId,
      revisionId,
      planBundleSha256,
      summary,
      tasks,
      dependsOn,
      gateAfter,
      expectedWriteSet,
      protectedFiles,
      allowedTestPaths,
      verifyCommands,
      status,
      ticketId,
      behindBase,
      humanNarrowing,
      supersededByTicketId,
      blockedReason,
    }
  }

  createDeliverable(input: CreateDeliverableInput): InitiativeDeliverable {
    const v = this.validateDeliverableInput(input)
    const id = input.id?.trim() || randomUUID()
    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `INSERT INTO host_initiative_deliverables(
            id, initiativeId, deliverableId, revisionId, planBundleSha256, summary,
            tasksJson, dependsOnJson, gateAfter, expectedWriteSetJson, protectedFilesJson,
            allowedTestPathsJson, verifyCommandsJson, status, ticketId, behindBase,
            humanNarrowing, supersededByTicketId, blockedReason, createdAt, updatedAt
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.initiativeId,
          v.deliverableId,
          v.revisionId,
          v.planBundleSha256,
          v.summary,
          JSON.stringify(v.tasks),
          JSON.stringify(v.dependsOn),
          v.gateAfter,
          JSON.stringify(v.expectedWriteSet),
          JSON.stringify(v.protectedFiles),
          JSON.stringify(v.allowedTestPaths),
          JSON.stringify(v.verifyCommands),
          v.status,
          v.ticketId,
          v.behindBase ? 1 : 0,
          v.humanNarrowing,
          v.supersededByTicketId,
          v.blockedReason,
          ts,
          ts,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getDeliverable(id)!
    })
  }

  upsertDeliverable(input: UpsertDeliverableInput): InitiativeDeliverable {
    const v = this.validateDeliverableInput(input)
    const existing = this.getDeliverableByKey(input.initiativeId, v.deliverableId, v.revisionId)
    if (!existing) return this.createDeliverable(input)
    if (IMMUTABLE_DELIVERABLE_STATUSES.has(existing.status)) {
      throw new Error(
        `Cannot overwrite deliverable ${v.deliverableId} in immutable status ${existing.status}`,
      )
    }
    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `UPDATE host_initiative_deliverables
           SET planBundleSha256=?, summary=?, tasksJson=?, dependsOnJson=?, gateAfter=?,
               expectedWriteSetJson=?, protectedFilesJson=?, allowedTestPathsJson=?, verifyCommandsJson=?,
               status=?, ticketId=?, behindBase=?, humanNarrowing=?, supersededByTicketId=?, blockedReason=?, updatedAt=?
           WHERE id=?`,
        )
        .run(
          v.planBundleSha256,
          v.summary,
          JSON.stringify(v.tasks),
          JSON.stringify(v.dependsOn),
          v.gateAfter,
          JSON.stringify(v.expectedWriteSet),
          JSON.stringify(v.protectedFiles),
          JSON.stringify(v.allowedTestPaths),
          JSON.stringify(v.verifyCommands),
          v.status,
          v.ticketId,
          v.behindBase ? 1 : 0,
          v.humanNarrowing,
          v.supersededByTicketId,
          v.blockedReason,
          ts,
          existing.id,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getDeliverable(existing.id)!
    })
  }

  getDeliverable(id: string): InitiativeDeliverable | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_deliverables WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapDeliverable(row)
  }

  getDeliverableByKey(
    initiativeId: string,
    deliverableId: string,
    revisionId = DEFAULT_REVISION_ID,
  ): InitiativeDeliverable | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM host_initiative_deliverables WHERE initiativeId=? AND revisionId=? AND deliverableId=?',
      )
      .get(initiativeId, revisionId, deliverableId) as Record<string, unknown> | undefined
    return this.mapDeliverable(row)
  }

  getDeliverableByTicket(ticketId: string): InitiativeDeliverable | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_deliverables WHERE ticketId=?').get(ticketId) as
      | Record<string, unknown>
      | undefined
    return this.mapDeliverable(row)
  }

  listDeliverables(
    initiativeId: string,
    filter: {
      revisionId?: string
      status?: InitiativeDeliverableStatus | readonly InitiativeDeliverableStatus[]
    } = {},
  ): InitiativeDeliverable[] {
    const clauses = ['initiativeId=?']
    const params: string[] = [initiativeId]
    if (filter.revisionId !== undefined) {
      clauses.push('revisionId=?')
      params.push(filter.revisionId)
    }
    if (filter.status !== undefined) {
      const statuses = Array.isArray(filter.status) ? filter.status : [filter.status]
      if (statuses.length > 0) {
        clauses.push(`status IN (${statuses.map(() => '?').join(',')})`)
        params.push(...statuses)
      }
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM host_initiative_deliverables WHERE ${clauses.join(' AND ')} ORDER BY deliverableId ASC, rowid ASC`,
      )
      .all(...params) as Record<string, unknown>[]
    return rows.map((r) => this.mapDeliverable(r)!)
  }

  updateDeliverable(id: string, patch: UpdateDeliverablePatch): InitiativeDeliverable {
    const existing = this.getDeliverable(id)
    if (!existing) throw new Error('Unknown deliverable: ' + id)
    const nextStatus = patch.status ?? existing.status
    assertDeliverableStatusTransition(existing.status, nextStatus)

    const nextTicketId =
      patch.ticketId === undefined
        ? existing.ticketId
        : patch.ticketId === null
          ? null
          : requireNonEmpty(patch.ticketId, 'ticketId')
    if (existing.ticketId !== null && nextTicketId !== existing.ticketId) {
      throw new Error(`Cannot rebind ticketId on deliverable ${existing.deliverableId}`)
    }
    if (nextStatus === 'spawned' && !nextTicketId) {
      throw new Error(`Deliverable ${existing.deliverableId} requires ticketId when transitioning to spawned`)
    }

    const nextBehindBase = patch.behindBase !== undefined ? patch.behindBase : existing.behindBase
    const nextHumanNarrowing =
      patch.humanNarrowing === undefined
        ? existing.humanNarrowing
        : patch.humanNarrowing === null
          ? null
          : requireNonEmpty(patch.humanNarrowing, 'humanNarrowing')
    if (
      patch.humanNarrowing !== undefined &&
      patch.humanNarrowing !== existing.humanNarrowing &&
      (existing.status === 'merged' || existing.status === 'superseded')
    ) {
      throw new Error(`Cannot modify humanNarrowing on terminal deliverable ${existing.deliverableId}`)
    }
    const nextSupersededByTicketId =
      patch.supersededByTicketId === undefined
        ? existing.supersededByTicketId
        : patch.supersededByTicketId === null
          ? null
          : requireNonEmpty(patch.supersededByTicketId, 'supersededByTicketId')
    const nextBlockedReason =
      patch.blockedReason === undefined
        ? existing.blockedReason
        : patch.blockedReason === null
          ? null
          : requireNonEmpty(patch.blockedReason, 'blockedReason')

    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `UPDATE host_initiative_deliverables
           SET status=?, ticketId=?, behindBase=?, humanNarrowing=?, supersededByTicketId=?, blockedReason=?, updatedAt=?
           WHERE id=?`,
        )
        .run(
          nextStatus,
          nextTicketId,
          nextBehindBase ? 1 : 0,
          nextHumanNarrowing,
          nextSupersededByTicketId,
          nextBlockedReason,
          ts,
          id,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, existing.initiativeId)
      return this.getDeliverable(id)!
    })
  }

  /**
   * Mark open sibling deliverables (`status = 'spawned'`) in the same initiative/revision as
   * `behindBase = true` after another sibling PR merges into the target base branch (FR-010).
   */
  markSiblingDeliverablesBehindBase(
    initiativeId: string,
    mergedDeliverableId: string,
    revisionId = DEFAULT_REVISION_ID,
  ): number {
    return this.withSavepoint(() => {
      const ts = this.now()
      const res = this.db
        .prepare(
          `UPDATE host_initiative_deliverables
           SET behindBase=1, updatedAt=?
           WHERE initiativeId=? AND revisionId=? AND deliverableId<>? AND status='spawned' AND behindBase=0`,
        )
        .run(ts, initiativeId, revisionId, mergedDeliverableId)
      if (Number(res.changes) > 0) {
        this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, initiativeId)
      }
      return Number(res.changes)
    })
  }

  // ---- v5: host_initiative_gates -------------------------------------------

  private validateGateInput(input: CreateGateInput) {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    if (current.stage === 'archived') throw new Error('Cannot modify gates for an archived initiative')
    const gateId = requireNonEmpty(input.gateId, 'gateId')
    const revisionId = normalizeRevisionId(input.revisionId)
    const planBundleSha256 = requireSha256(input.planBundleSha256, 'planBundleSha256')
    const dependsOn = normalizeStringList(input.dependsOn, 'dependsOn')
    const evidence = typeof input.evidence === 'string' ? input.evidence.trim() : ''
    const unlocks = normalizeStringList(input.unlocks, 'unlocks')
    const status: InitiativeGateStatus = input.status ?? 'pending'
    if (!isValidGateStatus(status)) throw new Error('Unknown gate status: ' + String(status))
    const approvedBy =
      input.approvedBy === undefined || input.approvedBy === null
        ? null
        : requireNonEmpty(input.approvedBy, 'approvedBy')
    if (status === 'approved' && !approvedBy) {
      throw new Error('Approved gate requires approvedBy')
    }
    const approvedAt = status === 'approved' ? (input.approvedAt ?? this.now()) : null
    const approvalNote =
      input.approvalNote === undefined || input.approvalNote === null
        ? null
        : requireNonEmpty(input.approvalNote, 'approvalNote')
    const idempotencyKey =
      input.idempotencyKey === undefined || input.idempotencyKey === null
        ? null
        : requireNonEmpty(input.idempotencyKey, 'idempotencyKey')
    const payloadHash =
      input.payloadHash === undefined || input.payloadHash === null
        ? null
        : requireNonEmpty(input.payloadHash, 'payloadHash')
    return {
      gateId,
      revisionId,
      planBundleSha256,
      dependsOn,
      evidence,
      unlocks,
      status,
      approvedBy,
      approvedAt,
      approvalNote,
      idempotencyKey,
      payloadHash,
    }
  }

  createGate(input: CreateGateInput): InitiativeGate {
    const v = this.validateGateInput(input)
    const id = input.id?.trim() || randomUUID()
    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `INSERT INTO host_initiative_gates(
            id, initiativeId, gateId, revisionId, planBundleSha256, dependsOnJson, evidence, unlocksJson,
            status, approvedBy, approvedAt, approvalNote, idempotencyKey, payloadHash, createdAt, updatedAt
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.initiativeId,
          v.gateId,
          v.revisionId,
          v.planBundleSha256,
          JSON.stringify(v.dependsOn),
          v.evidence,
          JSON.stringify(v.unlocks),
          v.status,
          v.approvedBy,
          v.approvedAt,
          v.approvalNote,
          v.idempotencyKey,
          v.payloadHash,
          ts,
          ts,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getGate(id)!
    })
  }

  upsertGate(input: UpsertGateInput): InitiativeGate {
    const v = this.validateGateInput(input)
    const existing = this.getGateByKey(input.initiativeId, v.gateId, v.revisionId)
    if (!existing) return this.createGate(input)
    if (existing.status === 'approved') {
      throw new Error(`Cannot overwrite already-approved gate ${v.gateId}`)
    }
    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `UPDATE host_initiative_gates
           SET planBundleSha256=?, dependsOnJson=?, evidence=?, unlocksJson=?, status=?,
               approvedBy=?, approvedAt=?, approvalNote=?, idempotencyKey=?, payloadHash=?, updatedAt=?
           WHERE id=?`,
        )
        .run(
          v.planBundleSha256,
          JSON.stringify(v.dependsOn),
          v.evidence,
          JSON.stringify(v.unlocks),
          v.status,
          v.approvedBy,
          v.approvedAt,
          v.approvalNote,
          v.idempotencyKey,
          v.payloadHash,
          ts,
          existing.id,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getGate(existing.id)!
    })
  }

  getGate(id: string): InitiativeGate | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_gates WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapGate(row)
  }

  getGateByKey(
    initiativeId: string,
    gateId: string,
    revisionId = DEFAULT_REVISION_ID,
  ): InitiativeGate | undefined {
    const row = this.db
      .prepare('SELECT * FROM host_initiative_gates WHERE initiativeId=? AND revisionId=? AND gateId=?')
      .get(initiativeId, revisionId, gateId) as Record<string, unknown> | undefined
    return this.mapGate(row)
  }

  getGateByIdempotencyKey(initiativeId: string, idempotencyKey: string): InitiativeGate | undefined {
    const row = this.db
      .prepare('SELECT * FROM host_initiative_gates WHERE initiativeId=? AND idempotencyKey=?')
      .get(initiativeId, idempotencyKey) as Record<string, unknown> | undefined
    return this.mapGate(row)
  }

  listGates(
    initiativeId: string,
    filter: { revisionId?: string; status?: InitiativeGateStatus } = {},
  ): InitiativeGate[] {
    const clauses = ['initiativeId=?']
    const params: string[] = [initiativeId]
    if (filter.revisionId !== undefined) {
      clauses.push('revisionId=?')
      params.push(filter.revisionId)
    }
    if (filter.status !== undefined) {
      clauses.push('status=?')
      params.push(filter.status)
    }
    const rows = this.db
      .prepare(`SELECT * FROM host_initiative_gates WHERE ${clauses.join(' AND ')} ORDER BY gateId ASC, rowid ASC`)
      .all(...params) as Record<string, unknown>[]
    return rows.map((r) => this.mapGate(r)!)
  }

  approveGate(input: ApproveGateInput): InitiativeGate {
    const gate = input.id
      ? this.getGate(input.id)
      : input.initiativeId && input.gateId
        ? this.getGateByKey(input.initiativeId, input.gateId, normalizeRevisionId(input.revisionId))
        : undefined
    if (!gate) throw new Error('Unknown initiative gate')
    const init = this.get(gate.initiativeId)
    if (!init) throw new Error('Unknown initiative: ' + gate.initiativeId)
    if (init.stage === 'archived') throw new Error('Cannot approve gates for an archived initiative')

    const approvedBy = requireNonEmpty(input.approvedBy, 'approvedBy')
    const approvalNote =
      input.approvalNote === undefined || input.approvalNote === null
        ? null
        : requireNonEmpty(input.approvalNote, 'approvalNote')
    const expectedSha = optionalSha256(input.expectedPlanBundleSha256, 'expectedPlanBundleSha256')
    const idempotencyKey =
      input.idempotencyKey === undefined || input.idempotencyKey === null
        ? null
        : requireNonEmpty(input.idempotencyKey, 'Gate approval idempotencyKey')
    const payloadHash =
      input.payloadHash !== undefined && input.payloadHash !== null
        ? requireNonEmpty(input.payloadHash, 'Gate approval payloadHash')
        : sha256Of({
            gateId: gate.gateId,
            revisionId: gate.revisionId,
            approvedBy,
            approvalNote,
            expectedPlanBundleSha256: expectedSha ?? gate.planBundleSha256,
          })

    if (idempotencyKey !== null) {
      const existingByKey = this.getGateByIdempotencyKey(gate.initiativeId, idempotencyKey)
      if (existingByKey) {
        if (existingByKey.id !== gate.id || existingByKey.payloadHash !== payloadHash) {
          throw new Error(`${IDEMPOTENCY_CONFLICT}: gate approval idempotencyKey reused with different payload`)
        }
        return existingByKey
      }
    }

    if (expectedSha !== null && gate.planBundleSha256.toLowerCase() !== expectedSha) {
      throw new Error(`${STALE_GATE_PLAN_BUNDLE}: gate ${gate.gateId} is bound to an older plan bundle`)
    }
    if (gate.status === 'approved') {
      return gate
    }

    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `UPDATE host_initiative_gates
           SET status='approved', approvedBy=?, approvedAt=?, approvalNote=?, idempotencyKey=?, payloadHash=?, updatedAt=?
           WHERE id=?`,
        )
        .run(approvedBy, ts, approvalNote, idempotencyKey, payloadHash, ts, gate.id)
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, gate.initiativeId)
      return this.getGate(gate.id)!
    })
  }

  /**
   * Prune unspawned deliverables and unapproved gates not present in the latest parsed plan
   * bundle for a given revision. Never deletes spawned/merged/superseded deliverables or approved gates.
   */
  prunePendingPlanGraph(
    initiativeId: string,
    revisionId: string,
    keepDeliverableIds: readonly string[],
    keepGateIds: readonly string[],
  ): { deliverablesDeleted: number; gatesDeleted: number } {
    const rev = normalizeRevisionId(revisionId)
    return this.withSavepoint(() => {
      let deliverablesDeleted = 0
      let gatesDeleted = 0
      if (keepDeliverableIds.length > 0) {
        const placeholders = keepDeliverableIds.map(() => '?').join(',')
        deliverablesDeleted = Number(
          this.db
            .prepare(
              `DELETE FROM host_initiative_deliverables
               WHERE initiativeId=? AND revisionId=?
                 AND status NOT IN ('spawned', 'merged', 'superseded')
                 AND deliverableId NOT IN (${placeholders})`,
            )
            .run(initiativeId, rev, ...keepDeliverableIds).changes,
        )
      } else {
        deliverablesDeleted = Number(
          this.db
            .prepare(
              `DELETE FROM host_initiative_deliverables
               WHERE initiativeId=? AND revisionId=?
                 AND status NOT IN ('spawned', 'merged', 'superseded')`,
            )
            .run(initiativeId, rev).changes,
        )
      }
      if (keepGateIds.length > 0) {
        const placeholders = keepGateIds.map(() => '?').join(',')
        gatesDeleted = Number(
          this.db
            .prepare(
              `DELETE FROM host_initiative_gates
               WHERE initiativeId=? AND revisionId=?
                 AND status <> 'approved'
                 AND gateId NOT IN (${placeholders})`,
            )
            .run(initiativeId, rev, ...keepGateIds).changes,
        )
      } else {
        gatesDeleted = Number(
          this.db
            .prepare(
              `DELETE FROM host_initiative_gates
               WHERE initiativeId=? AND revisionId=?
                 AND status <> 'approved'`,
            )
            .run(initiativeId, rev).changes,
        )
      }
      if (deliverablesDeleted > 0 || gatesDeleted > 0) {
        this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(this.now(), initiativeId)
      }
      return { deliverablesDeleted, gatesDeleted }
    })
  }

  // ---- v5: host_initiative_reports -----------------------------------------

  recordReport(input: RecordReportInput): InitiativeExecutionReport {
    const current = this.get(input.initiativeId)
    if (!current) throw new Error('Unknown initiative: ' + input.initiativeId)
    const deliverableId = requireNonEmpty(input.deliverableId, 'Report deliverableId')
    const ticketId = requireNonEmpty(input.ticketId, 'Report ticketId')
    const revisionId = normalizeRevisionId(input.revisionId)
    const summary = requireNonEmpty(input.summary, 'Report summary')
    const filesChanged = normalizeStringList(input.filesChanged, 'filesChanged')
    const testsRun = normalizeTestsRun(input.testsRun)
    const followups = normalizeStringList(input.followups, 'followups')
    const reportMarkdown = typeof input.reportMarkdown === 'string' ? input.reportMarkdown : ''
    const id = input.id?.trim() || randomUUID()
    if (this.getReport(id)) throw new Error(`Execution report ID already exists: ${id}`)

    return this.withSavepoint(() => {
      const ts = this.now()
      this.db
        .prepare(
          `INSERT INTO host_initiative_reports(
            id, initiativeId, deliverableId, ticketId, revisionId,
            summary, filesChangedJson, testsRunJson, followupsJson, reportMarkdown, createdAt
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.initiativeId,
          deliverableId,
          ticketId,
          revisionId,
          summary,
          JSON.stringify(filesChanged),
          JSON.stringify(testsRun),
          JSON.stringify(followups),
          reportMarkdown,
          ts,
        )
      this.db.prepare('UPDATE host_initiatives SET updatedAt=? WHERE id=?').run(ts, input.initiativeId)
      return this.getReport(id)!
    })
  }

  getReport(id: string): InitiativeExecutionReport | undefined {
    const row = this.db.prepare('SELECT * FROM host_initiative_reports WHERE id=?').get(id) as
      | Record<string, unknown>
      | undefined
    return this.mapReport(row)
  }

  latestReport(
    initiativeId: string,
    deliverableId: string,
    revisionId?: string,
  ): InitiativeExecutionReport | undefined {
    if (revisionId !== undefined) {
      const row = this.db
        .prepare(
          `SELECT * FROM host_initiative_reports
           WHERE initiativeId=? AND deliverableId=? AND revisionId=?
           ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
        )
        .get(initiativeId, deliverableId, revisionId) as Record<string, unknown> | undefined
      return this.mapReport(row)
    }
    const row = this.db
      .prepare(
        `SELECT * FROM host_initiative_reports
         WHERE initiativeId=? AND deliverableId=?
         ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
      )
      .get(initiativeId, deliverableId) as Record<string, unknown> | undefined
    return this.mapReport(row)
  }

  latestReportByTicket(ticketId: string): InitiativeExecutionReport | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM host_initiative_reports
         WHERE ticketId=?
         ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
      )
      .get(ticketId) as Record<string, unknown> | undefined
    return this.mapReport(row)
  }

  listReports(
    initiativeId: string,
    filter: { deliverableId?: string; ticketId?: string; revisionId?: string } = {},
  ): InitiativeExecutionReport[] {
    const clauses = ['initiativeId=?']
    const params: string[] = [initiativeId]
    if (filter.deliverableId !== undefined) {
      clauses.push('deliverableId=?')
      params.push(filter.deliverableId)
    }
    if (filter.ticketId !== undefined) {
      clauses.push('ticketId=?')
      params.push(filter.ticketId)
    }
    if (filter.revisionId !== undefined) {
      clauses.push('revisionId=?')
      params.push(filter.revisionId)
    }
    const rows = this.db
      .prepare(`SELECT * FROM host_initiative_reports WHERE ${clauses.join(' AND ')} ORDER BY createdAt DESC, rowid DESC`)
      .all(...params) as Record<string, unknown>[]
    return rows.map((r) => this.mapReport(r)!)
  }
}
