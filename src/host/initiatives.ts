import { randomUUID } from 'node:crypto'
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

export class InitiativeStore {
  private readonly db: DatabaseSync
  private readonly now: () => number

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
    `)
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
}
