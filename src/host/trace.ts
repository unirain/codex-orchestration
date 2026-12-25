import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { TokenUsageBreakdown } from '../codex/session.ts'
import { ROLES, type Role } from '../codex/tools.ts'
import { key } from '../core/ids.ts'
import type { Domain } from '../domain.ts'
import type { Config } from './config.ts'
import { sanitizeDetail, sanitizeSummary } from './activity.ts'
import type { InitiativeRecord, InitiativeStore, InitiativeTurn } from './initiatives.ts'
import { redact, tailBytes, type Supervision, type TestRun } from './supervision.ts'

const MAX_TRACE_SPANS = 2000
const MAX_PAYLOAD_BYTES = 8 * 1024

export type TraceRole = 'engine' | Role | 'system'
export type TraceSpanKind = 'turn' | 'tool' | 'decision' | 'error'
export type TraceStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted'

export interface RecordSpanStartInput {
  id?: string
  owner: string
  role: TraceRole
  component: string
  kind: TraceSpanKind
  name: string
  triggerId?: string | null
  initiativeId?: string | null
  ticketId?: string | null
  assignmentId?: string | null
  sessionRef?: string | null
  runRef?: string | null
  provider?: string | null
  model?: string | null
  requestedModel?: string | null
  status?: TraceStatus
  startedAt?: number
  request?: unknown
}

export interface RecordSpanFinishInput {
  status: TraceStatus
  endedAt?: number
  tokens?: number | null
  model?: string | null
  runRef?: string | null
  sessionRef?: string | null
  response?: unknown
  error?: string | null
}

export interface RecordCompletedSpanInput extends RecordSpanStartInput {
  status: TraceStatus
  endedAt?: number
  durationMs?: number
  tokens?: number | null
  response?: unknown
  error?: string | null
}

export interface TraceModelSummary {
  component: string
  role: string
  provider: string
  model: string
}

export interface TraceUsage {
  totalTokens: number
  inputTokens: number | null
  cachedInputTokens: number | null
  cacheWriteInputTokens: number | null
  outputTokens: number | null
  reasoningOutputTokens: number | null
  cacheHitRate: number | null
}

export interface ChatEventMetrics {
  durationMs: number | null
  totalTokens: number
  inputTokens: number | null
  cachedInputTokens: number | null
  cacheWriteInputTokens: number | null
  outputTokens: number | null
  reasoningOutputTokens: number | null
  cacheHitRate: number | null
  totalToolCalls: number
  components: string[]
  models: string[]
  status: TraceStatus
}

export interface RecordTurnUsageInput {
  threadId?: string | null
  totalTokens: number
  totalUsage?: TokenUsageBreakdown
  lastUsage?: TokenUsageBreakdown
}

export interface QuestionTraceSummary {
  id: string
  chatMessageId?: string | null
  outputMessageIds: string[]
  source: 'chat' | 'initiative_followup' | 'answer'
  question: string
  createdAt: number
  status: TraceStatus
  durationMs: number | null
  routeKind: string | null
  routeReason: string | null
  initiative: { id: string; title: string; slug: string; stage: string } | null
  ticketIds: string[]
  components: string[]
  models: TraceModelSummary[]
  toolCounts: Record<string, number>
  totalToolCalls: number
  totalTokens: number
  usage: TraceUsage | null
  errorCount: number
  hasRecordedSpans: boolean
}

export interface TraceToolSpan {
  id: string
  seq: number
  component: string
  role: string
  tool: string
  provider: string | null
  model: string | null
  status: TraceStatus
  startedAt: number
  endedAt: number | null
  durationMs: number | null
  request: unknown
  requestTruncated: boolean
  response: unknown
  responseTruncated: boolean
  error: string | null
  inferred: boolean
}

export interface TraceTurnGroup {
  id: string
  seq: number
  component: string
  role: string
  owner: string
  name: string
  provider: string | null
  model: string | null
  requestedModel: string | null
  status: TraceStatus
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  tokens: number | null
  usage: TraceUsage | null
  assignmentId: string | null
  initiativeId: string | null
  ticketId: string | null
  request: unknown
  requestTruncated: boolean
  error: string | null
  inferred: boolean
  tools: TraceToolSpan[]
}

export interface QuestionTraceDetail {
  repo: string
  summary: QuestionTraceSummary
  decision: {
    id: string
    evalId: string | null
    kind: string
    reason: string | null
    ticketId: string | null
    at: string
  } | null
  turns: TraceTurnGroup[]
  outputs: Array<{
    id: string
    seq: number
    kind: string
    text: string
    ticket?: string | null
    initiative?: string | null
  }>
  tests: TestRun[]
  faults: Array<{ owner: string; message: string }>
}

interface SpanRow {
  id: string
  seq: number
  owner: string
  role: string
  component: string
  kind: string
  name: string
  triggerId: string | null
  initiativeId: string | null
  ticketId: string | null
  assignmentId: string | null
  sessionRef: string | null
  runRef: string | null
  provider: string | null
  model: string | null
  requestedModel: string | null
  status: string
  startedAt: number
  endedAt: number | null
  durationMs: number | null
  tokens: number | null
  usageJson: string | null
  requestJson: string | null
  responseJson: string | null
  error: string | null
}

function serializeRedactedPayload(
  value: unknown,
  secrets: readonly string[],
): { json: string | null; truncated: boolean } {
  if (value === undefined) return { json: null, truncated: false }
  let raw: string
  try {
    raw = JSON.stringify(value)
  } catch {
    raw = JSON.stringify(String(value))
  }
  const clean = sanitizeDetail(raw, secrets)
  if (Buffer.byteLength(clean, 'utf8') <= MAX_PAYLOAD_BYTES) {
    return { json: clean, truncated: false }
  }
  // Keep head + tail preview wrapped as structured JSON so callers can still parse cleanly
  const half = Math.floor((MAX_PAYLOAD_BYTES - 256) / 2)
  const head = Buffer.from(clean, 'utf8').subarray(0, half).toString('utf8')
  const tail = tailBytes(clean, half).text
  const preview = JSON.stringify({
    _truncated: true,
    originalBytes: Buffer.byteLength(clean, 'utf8'),
    preview: `${head}\n… [truncated] …\n${tail}`,
  })
  return { json: preview, truncated: true }
}

function parseStoredPayload(
  raw: string | null,
  secrets: readonly string[],
): { value: unknown; truncated: boolean } {
  if (!raw) return { value: null, truncated: false }
  const clean = redact(raw, secrets)
  try {
    const parsed = JSON.parse(clean) as Record<string, unknown> | null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed._truncated === true) {
      return { value: parsed, truncated: true }
    }
    return { value: parsed, truncated: false }
  } catch {
    return { value: clean, truncated: false }
  }
}

function inferToolFromReceipt(
  role: string,
  responseObj: unknown,
): { tool: string; inferredRequest: unknown } {
  if (!responseObj || typeof responseObj !== 'object' || Array.isArray(responseObj)) {
    return { tool: role === 'design' ? 'initiative_tool' : 'orchestrator_tool', inferredRequest: null }
  }
  const obj = responseObj as Record<string, unknown>
  if (role === 'main') {
    if ('evalId' in obj && 'triggers' in obj) {
      return { tool: 'orchestrator_read', inferredRequest: {} }
    }
    if ('routed' in obj && obj.routed === 'initiative') {
      return {
        tool: 'orchestrator_route',
        inferredRequest: {
          kind: 'initiative',
          mode: obj.mode,
          ...(obj.title ? { title: obj.title } : {}),
          ...(obj.slug ? { slug: obj.slug } : {}),
          ...(obj.initiativeId ? { initiativeId: obj.initiativeId } : {}),
        },
      }
    }
    if ('kind' in obj && typeof obj.kind === 'string') {
      return {
        tool: 'orchestrator_route',
        inferredRequest: {
          kind: obj.kind,
          ...(obj.ticketId ? { ticketId: obj.ticketId } : {}),
          ...(obj.reason ? { reason: obj.reason } : {}),
        },
      }
    }
    return { tool: 'orchestrator_route', inferredRequest: null }
  }
  if (role === 'design' || role === 'evaluator' || role === 'researcher' || role === 'verifier-check') {
    if ('evidence' in obj && 'mode' in obj && typeof obj.runId === 'string') {
      return { tool: 'initiative_research', inferredRequest: null }
    }
    if ('exitCode' in obj && 'stdout' in obj) {
      return { tool: 'researcher_exec_readonly', inferredRequest: null }
    }
    if (typeof obj.checkSubmitted === 'boolean' || ('verdict' in obj && 'driftItems' in obj)) {
      return { tool: 'verifier_submit_check', inferredRequest: null }
    }
    if ('baseRef' in obj && 'diff' in obj) {
      return { tool: 'verifier_read_diff', inferredRequest: { baseRef: obj.baseRef, ...(obj.path ? { path: obj.path } : {}) } }
    }
    if (Array.isArray(obj.files)) {
      return { tool: 'initiative_list_files', inferredRequest: null }
    }
    if (typeof obj.skill === 'string' && typeof obj.content === 'string') {
      return { tool: 'initiative_read_skill', inferredRequest: { skill: obj.skill, path: obj.path } }
    }
    if ('structurallyComplete' in obj && typeof obj.kind === 'string') {
      return { tool: 'initiative_eval_structure', inferredRequest: { target: obj.kind } }
    }
    if ('op' in obj && typeof obj.op === 'string') {
      return { tool: 'initiative_git_info', inferredRequest: { op: obj.op } }
    }
    if (typeof obj.evalSubmitted === 'boolean' || ('verdict' in obj && 'score' in obj)) {
      return { tool: 'initiative_submit_eval', inferredRequest: null }
    }
    if (typeof obj.path === 'string' && typeof obj.content === 'string') {
      return {
        tool: role === 'verifier-check' ? 'verifier_read_handoff' : 'initiative_read_file',
        inferredRequest: {
          path: obj.path,
          ...(typeof obj.startLine === 'number' ? { startLine: obj.startLine } : {}),
          ...(typeof obj.endLine === 'number' ? { endLine: obj.endLine } : {}),
        },
      }
    }
    if (typeof obj.query === 'string' && Array.isArray(obj.matches)) {
      return {
        tool: 'initiative_search',
        inferredRequest: { query: obj.query },
      }
    }
    if (typeof obj.path === 'string' && typeof obj.sha256 === 'string') {
      return {
        tool: 'initiative_write_doc',
        inferredRequest: { path: obj.path },
      }
    }
    if (typeof obj.messageId === 'string' && typeof obj.stage === 'string') {
      return {
        tool: 'initiative_reply',
        inferredRequest: { stage: obj.stage },
      }
    }
    return { tool: 'initiative_tool', inferredRequest: null }
  }
  if (role === 'verifier-test') {
    return { tool: 'verifier_submit_test', inferredRequest: null }
  }
  // worker
  if (typeof obj.runId === 'string' && typeof obj.status === 'string' && !('run' in obj)) {
    return { tool: 'orchestrator_request_verify', inferredRequest: null }
  }
  if (typeof obj.reportId === 'string' && typeof obj.recorded === 'boolean') {
    return { tool: 'orchestrator_execution_report', inferredRequest: null }
  }
  if (typeof obj.run === 'string' && typeof obj.status === 'string') {
    return { tool: 'orchestrator_test', inferredRequest: null }
  }
  if ('pr' in obj || 'push_state' in obj || 'operation' in obj) {
    return { tool: 'orchestrator_deliver', inferredRequest: null }
  }
  if ('acknowledged' in obj || 'ack' in obj) {
    return { tool: 'orchestrator_ack', inferredRequest: null }
  }
  if ('handedBack' in obj || 'handback' in obj) {
    return { tool: 'orchestrator_trigger_handback', inferredRequest: null }
  }
  return { tool: 'orchestrator_report', inferredRequest: null }
}

function normalizeStatus(raw: string | null | undefined): TraceStatus {
  if (raw === 'queued' || raw === 'prepared' || raw === 'retry') return 'queued'
  if (raw === 'active' || raw === 'running' || raw === 'inProgress' || raw === 'started') return 'running'
  if (raw === 'failed' || raw === 'error') return 'failed'
  if (raw === 'interrupted') return 'interrupted'
  return 'completed'
}

function calcCacheHitRate(inputTokens: number | null, cachedInputTokens: number | null): number | null {
  if (inputTokens === null || inputTokens <= 0 || cachedInputTokens === null) return null
  return Math.min(1, Math.max(0, cachedInputTokens / inputTokens))
}

function breakdownToTraceUsage(b: TokenUsageBreakdown): TraceUsage {
  const inputTokens = typeof b.inputTokens === 'number' ? b.inputTokens : null
  const cachedInputTokens = typeof b.cachedInputTokens === 'number' ? b.cachedInputTokens : null
  const cacheWriteInputTokens = typeof b.cacheWriteInputTokens === 'number' ? b.cacheWriteInputTokens : null
  const outputTokens = typeof b.outputTokens === 'number' ? b.outputTokens : null
  const reasoningOutputTokens = typeof b.reasoningOutputTokens === 'number' ? b.reasoningOutputTokens : null
  return {
    totalTokens: b.totalTokens,
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningOutputTokens,
    cacheHitRate: calcCacheHitRate(inputTokens, cachedInputTokens),
  }
}

function parseStoredBreakdown(raw: string | null): TokenUsageBreakdown | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (!o || typeof o !== 'object' || typeof o.totalTokens !== 'number') return null
    return {
      totalTokens: o.totalTokens,
      ...(typeof o.inputTokens === 'number' ? { inputTokens: o.inputTokens } : {}),
      ...(typeof o.cachedInputTokens === 'number' ? { cachedInputTokens: o.cachedInputTokens } : {}),
      ...(typeof o.cacheWriteInputTokens === 'number' ? { cacheWriteInputTokens: o.cacheWriteInputTokens } : {}),
      ...(typeof o.outputTokens === 'number' ? { outputTokens: o.outputTokens } : {}),
      ...(typeof o.reasoningOutputTokens === 'number' ? { reasoningOutputTokens: o.reasoningOutputTokens } : {}),
    }
  } catch {
    return null
  }
}

function parseStoredTraceUsage(raw: string | null): TraceUsage | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (!o || typeof o !== 'object' || typeof o.totalTokens !== 'number') return null
    const optNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const inputTokens = optNum(o.inputTokens)
    const cachedInputTokens = optNum(o.cachedInputTokens)
    return {
      totalTokens: o.totalTokens,
      inputTokens,
      cachedInputTokens,
      cacheWriteInputTokens: optNum(o.cacheWriteInputTokens),
      outputTokens: optNum(o.outputTokens),
      reasoningOutputTokens: optNum(o.reasoningOutputTokens),
      cacheHitRate: calcCacheHitRate(inputTokens, cachedInputTokens),
    }
  } catch {
    return null
  }
}

function computeTurnUsageDelta(
  curr: TokenUsageBreakdown,
  base: TokenUsageBreakdown | null,
  lastUsage?: TokenUsageBreakdown,
): TraceUsage {
  if (!base) return breakdownToTraceUsage(curr)
  if (curr.totalTokens > base.totalTokens) {
    const diffOpt = (c?: number, b?: number): number | null => {
      if (typeof c !== 'number') return null
      const prev = typeof b === 'number' ? b : 0
      return c >= prev ? c - prev : c
    }
    const inputTokens = diffOpt(curr.inputTokens, base.inputTokens)
    const cachedInputTokens = diffOpt(curr.cachedInputTokens, base.cachedInputTokens)
    const cacheWriteInputTokens = diffOpt(curr.cacheWriteInputTokens, base.cacheWriteInputTokens)
    const outputTokens = diffOpt(curr.outputTokens, base.outputTokens)
    const reasoningOutputTokens = diffOpt(curr.reasoningOutputTokens, base.reasoningOutputTokens)
    return {
      totalTokens: curr.totalTokens - base.totalTokens,
      inputTokens,
      cachedInputTokens,
      cacheWriteInputTokens,
      outputTokens,
      reasoningOutputTokens,
      cacheHitRate: calcCacheHitRate(inputTokens, cachedInputTokens),
    }
  }
  if (curr.totalTokens === base.totalTokens && lastUsage) {
    return {
      totalTokens: 0,
      inputTokens: curr.inputTokens !== undefined ? 0 : null,
      cachedInputTokens: curr.cachedInputTokens !== undefined ? 0 : null,
      cacheWriteInputTokens: curr.cacheWriteInputTokens !== undefined ? 0 : null,
      outputTokens: curr.outputTokens !== undefined ? 0 : null,
      reasoningOutputTokens: curr.reasoningOutputTokens !== undefined ? 0 : null,
      cacheHitRate: null,
    }
  }
  return breakdownToTraceUsage(lastUsage && lastUsage.totalTokens > 0 ? lastUsage : curr)
}

function aggregateTraceUsage(usages: Array<TraceUsage | null>, totalTokens: number): TraceUsage | null {
  const present = usages.filter((u): u is TraceUsage => u !== null)
  if (present.length === 0 && totalTokens <= 0) return null
  const sumField = (pick: (u: TraceUsage) => number | null): number | null => {
    let any = false
    let acc = 0
    for (const u of present) {
      const v = pick(u)
      if (v !== null) {
        any = true
        acc += v
      }
    }
    return any ? acc : null
  }
  const inputTokens = sumField((u) => u.inputTokens)
  const cachedInputTokens = sumField((u) => u.cachedInputTokens)
  const cacheWriteInputTokens = sumField((u) => u.cacheWriteInputTokens)
  const outputTokens = sumField((u) => u.outputTokens)
  const reasoningOutputTokens = sumField((u) => u.reasoningOutputTokens)
  return {
    totalTokens,
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningOutputTokens,
    cacheHitRate: calcCacheHitRate(inputTokens, cachedInputTokens),
  }
}

function summaryToChatMetrics(summary: QuestionTraceSummary): ChatEventMetrics {
  const models: string[] = []
  for (const m of summary.models) {
    if (m.model && !models.includes(m.model)) models.push(m.model)
  }
  return {
    durationMs: summary.durationMs,
    totalTokens: summary.totalTokens,
    inputTokens: summary.usage?.inputTokens ?? null,
    cachedInputTokens: summary.usage?.cachedInputTokens ?? null,
    cacheWriteInputTokens: summary.usage?.cacheWriteInputTokens ?? null,
    outputTokens: summary.usage?.outputTokens ?? null,
    reasoningOutputTokens: summary.usage?.reasoningOutputTokens ?? null,
    cacheHitRate: summary.usage?.cacheHitRate ?? null,
    totalToolCalls: summary.totalToolCalls,
    components: summary.components,
    models,
    status: summary.status,
  }
}

export class TraceRecorder {
  private readonly db: DatabaseSync
  private readonly domain: Domain
  private readonly config: Config
  private readonly initiatives: InitiativeStore
  private readonly supervision: Supervision
  private readonly secrets: () => readonly string[]
  private nextSeq: number

  constructor(options: {
    domain: Domain
    config: Config
    initiatives: InitiativeStore
    supervision: Supervision
    secrets: () => readonly string[]
  }) {
    this.domain = options.domain
    this.db = options.domain.db
    this.config = options.config
    this.initiatives = options.initiatives
    this.supervision = options.supervision
    this.secrets = options.secrets
    this.db.exec(`CREATE TABLE IF NOT EXISTS host_trace_spans(
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      owner TEXT NOT NULL,
      role TEXT NOT NULL,
      component TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      triggerId TEXT,
      initiativeId TEXT,
      ticketId TEXT,
      assignmentId TEXT,
      sessionRef TEXT,
      runRef TEXT,
      provider TEXT,
      model TEXT,
      requestedModel TEXT,
      status TEXT NOT NULL,
      startedAt INTEGER NOT NULL,
      endedAt INTEGER,
      durationMs INTEGER,
      tokens INTEGER,
      usageJson TEXT,
      requestJson TEXT,
      responseJson TEXT,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_host_trace_spans_trigger ON host_trace_spans(triggerId, seq);
    CREATE INDEX IF NOT EXISTS idx_host_trace_spans_assignment ON host_trace_spans(assignmentId, seq);
    CREATE INDEX IF NOT EXISTS idx_host_trace_spans_run ON host_trace_spans(runRef, seq);
    CREATE TABLE IF NOT EXISTS host_trace_thread_usage(
      threadId TEXT PRIMARY KEY,
      lastTurnId TEXT,
      baseJson TEXT,
      latestJson TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS host_message_traces(
      messageId TEXT PRIMARY KEY,
      traceId TEXT NOT NULL
    );`)
    const spanCols = this.db.prepare('PRAGMA table_info(host_trace_spans)').all() as Array<{ name?: string }>
    if (!spanCols.some((c) => c.name === 'usageJson')) {
      this.db.exec('ALTER TABLE host_trace_spans ADD COLUMN usageJson TEXT')
    }
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM host_trace_spans').get() as {
      n: number
    }
    this.nextSeq = Number(row?.n ?? 0)
  }

  private prune() {
    const countRow = this.db.prepare('SELECT COUNT(*) AS n FROM host_trace_spans').get() as { n: number }
    const count = Number(countRow?.n ?? 0)
    if (count > MAX_TRACE_SPANS) {
      const overflow = count - MAX_TRACE_SPANS
      this.db
        .prepare(
          'DELETE FROM host_trace_spans WHERE id IN (SELECT id FROM host_trace_spans ORDER BY seq ASC LIMIT ?)',
        )
        .run(overflow)
    }
  }

  startSpan(input: RecordSpanStartInput): string {
    const id = input.id ?? randomUUID()
    const seq = ++this.nextSeq
    const secrets = this.secrets()
    const startedAt = input.startedAt ?? Date.now()
    const req = serializeRedactedPayload(input.request, secrets)
    this.db
      .prepare(
        `INSERT OR REPLACE INTO host_trace_spans(
          id, seq, owner, role, component, kind, name,
          triggerId, initiativeId, ticketId, assignmentId, sessionRef, runRef,
          provider, model, requestedModel, status, startedAt, endedAt, durationMs, tokens,
          requestJson, responseJson, error
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,?,NULL,NULL)`,
      )
      .run(
        id,
        seq,
        input.owner,
        input.role,
        input.component,
        input.kind,
        input.name,
        input.triggerId ?? null,
        input.initiativeId ?? null,
        input.ticketId ?? null,
        input.assignmentId ?? null,
        input.sessionRef ?? null,
        input.runRef ?? null,
        input.provider ?? this.config.provider,
        input.model ?? null,
        input.requestedModel ?? null,
        input.status ?? 'running',
        startedAt,
        req.json,
      )
    this.prune()
    return id
  }

  bindTurnRun(assignmentId: string, owner: string, sessionRef: string | null, runRef: string | null, model?: string | null) {
    const row = this.db
      .prepare(
        "SELECT id FROM host_trace_spans WHERE kind='turn' AND owner=? AND assignmentId=? ORDER BY seq DESC LIMIT 1",
      )
      .get(owner, assignmentId) as { id: string } | undefined
    if (!row) return
    this.db
      .prepare(
        `UPDATE host_trace_spans
         SET sessionRef=COALESCE(?, sessionRef),
             runRef=COALESCE(?, runRef),
             model=COALESCE(?, model),
             status='running'
         WHERE id=?`,
      )
      .run(sessionRef, runRef, model ?? null, row.id)
  }

  linkMessageTrace(messageId: string, traceId: string) {
    if (!messageId || !traceId) return
    this.db
      .prepare('INSERT OR REPLACE INTO host_message_traces(messageId, traceId) VALUES(?,?)')
      .run(messageId, traceId)
  }

  recordTurnUsage(owner: string, runRef: string, input: number | RecordTurnUsageInput) {
    const normalized: RecordTurnUsageInput =
      typeof input === 'number'
        ? { totalTokens: input, totalUsage: { totalTokens: input } }
        : input
    const row = (normalized.threadId
      ? this.db
          .prepare(
            "SELECT id, sessionRef FROM host_trace_spans WHERE kind='turn' AND owner=? AND runRef=? AND (sessionRef IS NULL OR sessionRef=?) ORDER BY seq DESC LIMIT 1",
          )
          .get(owner, runRef, normalized.threadId)
      : this.db
          .prepare(
            "SELECT id, sessionRef FROM host_trace_spans WHERE kind='turn' AND owner=? AND runRef=? ORDER BY seq DESC LIMIT 1",
          )
          .get(owner, runRef)) as { id: string; sessionRef: string | null } | undefined
    const curr: TokenUsageBreakdown = normalized.totalUsage ?? { totalTokens: normalized.totalTokens }
    const threadId = normalized.threadId ?? row?.sessionRef ?? null
    let turnUsage: TraceUsage
    if (threadId) {
      const prev = this.db
        .prepare('SELECT lastTurnId, baseJson, latestJson FROM host_trace_thread_usage WHERE threadId=?')
        .get(threadId) as
        | { lastTurnId: string | null; baseJson: string | null; latestJson: string }
        | undefined
      let base: TokenUsageBreakdown | null = null
      if (!prev) {
        this.db
          .prepare('INSERT INTO host_trace_thread_usage(threadId, lastTurnId, baseJson, latestJson) VALUES(?,?,NULL,?)')
          .run(threadId, runRef, JSON.stringify(curr))
      } else if (prev.lastTurnId === runRef) {
        base = parseStoredBreakdown(prev.baseJson)
        this.db
          .prepare('UPDATE host_trace_thread_usage SET latestJson=? WHERE threadId=?')
          .run(JSON.stringify(curr), threadId)
      } else {
        const prevLatest = parseStoredBreakdown(prev.latestJson)
        if (
          prevLatest &&
          (curr.totalTokens > prevLatest.totalTokens ||
            (curr.totalTokens === prevLatest.totalTokens && Boolean(normalized.lastUsage)))
        ) {
          base = prevLatest
          this.db
            .prepare('UPDATE host_trace_thread_usage SET lastTurnId=?, baseJson=?, latestJson=? WHERE threadId=?')
            .run(runRef, JSON.stringify(prevLatest), JSON.stringify(curr), threadId)
        } else {
          base = null
          this.db
            .prepare('UPDATE host_trace_thread_usage SET lastTurnId=?, baseJson=NULL, latestJson=? WHERE threadId=?')
            .run(runRef, JSON.stringify(curr), threadId)
        }
      }
      turnUsage = computeTurnUsageDelta(curr, base, normalized.lastUsage)
    } else {
      turnUsage = breakdownToTraceUsage(curr)
    }
    if (!row) return
    this.db
      .prepare('UPDATE host_trace_spans SET tokens=?, usageJson=? WHERE id=?')
      .run(turnUsage.totalTokens, JSON.stringify(turnUsage), row.id)
  }

  finishTurnByRun(
    owner: string,
    runRef: string,
    input: RecordSpanFinishInput,
    sessionRef?: string | null,
  ) {
    const row = (sessionRef
      ? this.db
          .prepare(
            "SELECT id, startedAt FROM host_trace_spans WHERE kind='turn' AND owner=? AND runRef=? AND (sessionRef IS NULL OR sessionRef=?) ORDER BY seq DESC LIMIT 1",
          )
          .get(owner, runRef, sessionRef)
      : this.db
          .prepare("SELECT id, startedAt FROM host_trace_spans WHERE kind='turn' AND owner=? AND runRef=? ORDER BY seq DESC LIMIT 1")
          .get(owner, runRef)) as { id: string; startedAt: number } | undefined
    if (!row) return
    this.finishSpan(row.id, input)
  }

  finishTurnByAssignment(owner: string, assignmentId: string, input: RecordSpanFinishInput) {
    const row = this.db
      .prepare(
        "SELECT id, startedAt FROM host_trace_spans WHERE kind='turn' AND owner=? AND assignmentId=? ORDER BY seq DESC LIMIT 1",
      )
      .get(owner, assignmentId) as { id: string; startedAt: number } | undefined
    if (!row) return
    this.finishSpan(row.id, input)
  }

  finishSpan(id: string, input: RecordSpanFinishInput) {
    const row = this.db
      .prepare('SELECT startedAt FROM host_trace_spans WHERE id=?')
      .get(id) as { startedAt: number } | undefined
    if (!row) return
    const secrets = this.secrets()
    const endedAt = input.endedAt ?? Date.now()
    const durationMs = Math.max(0, endedAt - Number(row.startedAt))
    const resp = input.response !== undefined ? serializeRedactedPayload(input.response, secrets) : null
    const err = input.error ? sanitizeSummary(input.error, secrets) : null
    this.db
      .prepare(
        `UPDATE host_trace_spans
         SET status=?,
             endedAt=?,
             durationMs=?,
             tokens=COALESCE(?, tokens),
             model=COALESCE(?, model),
             sessionRef=COALESCE(?, sessionRef),
             runRef=COALESCE(?, runRef),
             responseJson=COALESCE(?, responseJson),
             error=COALESCE(?, error)
         WHERE id=?`,
      )
      .run(
        input.status,
        endedAt,
        durationMs,
        input.tokens ?? null,
        input.model ?? null,
        input.sessionRef ?? null,
        input.runRef ?? null,
        resp ? resp.json : null,
        err,
        id,
      )
  }

  recordCompletedSpan(input: RecordCompletedSpanInput): string {
    const id = input.id ?? randomUUID()
    const seq = ++this.nextSeq
    const secrets = this.secrets()
    const startedAt = input.startedAt ?? Date.now()
    const endedAt = input.endedAt ?? Date.now()
    const durationMs = input.durationMs ?? Math.max(0, endedAt - startedAt)
    const req = serializeRedactedPayload(input.request, secrets)
    const resp = serializeRedactedPayload(input.response, secrets)
    const err = input.error ? sanitizeSummary(input.error, secrets) : null
    this.db
      .prepare(
        `INSERT OR REPLACE INTO host_trace_spans(
          id, seq, owner, role, component, kind, name,
          triggerId, initiativeId, ticketId, assignmentId, sessionRef, runRef,
          provider, model, requestedModel, status, startedAt, endedAt, durationMs, tokens,
          requestJson, responseJson, error
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        seq,
        input.owner,
        input.role,
        input.component,
        input.kind,
        input.name,
        input.triggerId ?? null,
        input.initiativeId ?? null,
        input.ticketId ?? null,
        input.assignmentId ?? null,
        input.sessionRef ?? null,
        input.runRef ?? null,
        input.provider ?? this.config.provider,
        input.model ?? null,
        input.requestedModel ?? null,
        input.status,
        startedAt,
        endedAt,
        durationMs,
        input.tokens ?? null,
        req.json,
        resp.json,
        err,
      )
    this.prune()
    return id
  }

  private lookupUsageTokens(role: string, sessionRef: string | null, runRef: string | null): number | null {
    if (!runRef) return null
    const row = (sessionRef
      ? this.db
          .prepare('SELECT total FROM worker_usage WHERE role=? AND threadId=? AND turnId=? LIMIT 1')
          .get(role, sessionRef, runRef)
      : this.db
          .prepare('SELECT total FROM worker_usage WHERE role=? AND turnId=? LIMIT 1')
          .get(role, runRef)) as { total?: number } | undefined
    return typeof row?.total === 'number' ? row.total : null
  }

  private lookupReceiptsForRun(
    role: string,
    sessionRef: string | null,
    runRef: string | null,
    provider: string,
    model: string | null,
    secrets: readonly string[],
  ): TraceToolSpan[] {
    if (!sessionRef || !runRef) return []
    const prefix = JSON.stringify([sessionRef, runRef, '']).slice(0, -2) // '["session","run",'
    const rows = this.db
      .prepare('SELECT rowid, id, response FROM tool_receipts WHERE id LIKE ? ORDER BY rowid ASC')
      .all(prefix + '%') as Array<{ rowid: number; id: string; response: string | null }>
    return rows.map((row, idx) => {
      const parsedResp = parseStoredPayload(row.response, secrets)
      const inferred = inferToolFromReceipt(role, parsedResp.value)
      const respObj =
        parsedResp.value && typeof parsedResp.value === 'object' && !Array.isArray(parsedResp.value)
          ? (parsedResp.value as Record<string, unknown>)
          : null
      const failed = respObj?.accepted === false || respObj?.ok === false
      const errText =
        failed && typeof respObj?.reason === 'string'
          ? respObj.reason
          : failed && typeof respObj?.error === 'string'
            ? respObj.error
            : null
      let callId = `receipt-${row.rowid}`
      try {
        const tuple = JSON.parse(row.id)
        if (Array.isArray(tuple) && typeof tuple[2] === 'string') callId = tuple[2]
      } catch {
        /* keep fallback */
      }
      const component =
        role === 'main'
          ? 'Main'
          : role === 'design'
            ? 'Design'
            : role === 'evaluator'
              ? 'Evaluator'
              : role === 'researcher'
                ? 'Researcher'
                : role === 'verifier-test'
                  ? 'Verifier-Test'
                  : role === 'verifier-check'
                    ? 'Verifier-Check'
                    : 'Worker'
      return {
        id: `inferred:${callId}`,
        seq: idx + 1,
        component,
        role,
        tool: inferred.tool,
        provider,
        model,
        status: failed ? 'failed' : 'completed',
        startedAt: 0,
        endedAt: null,
        durationMs: null,
        request: inferred.inferredRequest,
        requestTruncated: false,
        response: parsedResp.value,
        responseTruncated: parsedResp.truncated,
        error: errText ? sanitizeSummary(errText, secrets) : null,
        inferred: true,
      }
    })
  }

  private spansByAssignmentOrRun(
    owner: string,
    assignmentId: string | null,
    sessionRef: string | null,
    runRef: string | null,
  ): SpanRow[] {
    const clauses: string[] = []
    const params: string[] = [owner]
    if (assignmentId) {
      clauses.push('assignmentId=?')
      params.push(assignmentId)
    }
    if (runRef) {
      if (sessionRef) {
        clauses.push('(runRef=? AND (sessionRef IS NULL OR sessionRef=?))')
        params.push(runRef, sessionRef)
      } else {
        clauses.push('runRef=?')
        params.push(runRef)
      }
    }
    if (clauses.length === 0) return []
    return this.db
      .prepare(
        `SELECT * FROM host_trace_spans WHERE owner=? AND (${clauses.join(' OR ')}) ORDER BY seq ASC`,
      )
      .all(...params) as unknown as SpanRow[]
  }

  private buildTurnGroup(params: {
    id: string
    seq: number
    owner: string
    component: string
    role: string
    name: string
    assignmentId: string | null
    initiativeId: string | null
    ticketId: string | null
    sessionRef: string | null
    runRef: string | null
    fallbackState: string
    fallbackModel: string | null
    fallbackRequestedModel: string | null
    fallbackRequest: unknown
    secrets: readonly string[]
  }): TraceTurnGroup {
    const rows = this.spansByAssignmentOrRun(
      params.owner,
      params.assignmentId,
      params.sessionRef,
      params.runRef,
    )
    const turnRows = rows.filter((r) => r.kind === 'turn')
    const turnRow =
      (params.runRef
        ? turnRows.findLast(
            (r) =>
              r.runRef === params.runRef &&
              (!params.sessionRef || !r.sessionRef || r.sessionRef === params.sessionRef),
          )
        : undefined) ??
      (params.sessionRef ? turnRows.findLast((r) => r.sessionRef === params.sessionRef) : undefined) ??
      turnRows.at(-1)
    const toolRows = rows.filter((r) => r.kind === 'tool')
    const provider = turnRow?.provider ?? this.config.provider
    const model = turnRow?.model ?? params.fallbackModel
    const requestedModel = turnRow?.requestedModel ?? params.fallbackRequestedModel
    const storedUsage = parseStoredTraceUsage(turnRow?.usageJson ?? null)
    const tokens =
      storedUsage?.totalTokens ??
      turnRow?.tokens ??
      this.lookupUsageTokens(
        params.role,
        turnRow?.sessionRef ?? params.sessionRef,
        turnRow?.runRef ?? params.runRef,
      )
    const usage: TraceUsage | null =
      storedUsage ??
      (tokens !== null
        ? {
            totalTokens: tokens,
            inputTokens: null,
            cachedInputTokens: null,
            cacheWriteInputTokens: null,
            outputTokens: null,
            reasoningOutputTokens: null,
            cacheHitRate: null,
          }
        : null)

    let tools: TraceToolSpan[]
    if (toolRows.length > 0) {
      tools = toolRows.map((tr) => {
        const reqParsed = parseStoredPayload(tr.requestJson, params.secrets)
        const respParsed = parseStoredPayload(tr.responseJson, params.secrets)
        return {
          id: tr.id,
          seq: tr.seq,
          component: tr.component,
          role: tr.role,
          tool: tr.name,
          provider: tr.provider ?? provider,
          model: tr.model ?? model,
          status: normalizeStatus(tr.status),
          startedAt: tr.startedAt,
          endedAt: tr.endedAt,
          durationMs: tr.durationMs,
          request: reqParsed.value,
          requestTruncated: reqParsed.truncated,
          response: respParsed.value,
          responseTruncated: respParsed.truncated,
          error: tr.error,
          inferred: false,
        }
      })
    } else {
      tools = this.lookupReceiptsForRun(
        params.role,
        turnRow?.sessionRef ?? params.sessionRef,
        turnRow?.runRef ?? params.runRef,
        provider,
        model,
        params.secrets,
      )
    }

    const reqParsed = turnRow?.requestJson
      ? parseStoredPayload(turnRow.requestJson, params.secrets)
      : { value: params.fallbackRequest, truncated: false }

    return {
      id: turnRow?.id ?? params.id,
      seq: turnRow?.seq ?? params.seq,
      component: params.component,
      role: params.role,
      owner: params.owner,
      name: turnRow?.name ?? params.name,
      provider,
      model,
      requestedModel,
      status: normalizeStatus(turnRow?.status ?? params.fallbackState),
      startedAt: turnRow?.startedAt ?? null,
      endedAt: turnRow?.endedAt ?? null,
      durationMs: turnRow?.durationMs ?? null,
      tokens,
      usage,
      assignmentId: params.assignmentId,
      initiativeId: params.initiativeId,
      ticketId: params.ticketId,
      request: reqParsed.value,
      requestTruncated: reqParsed.truncated,
      error: turnRow?.error ?? null,
      inferred: !turnRow,
      tools,
    }
  }

  private getSessionModel(owner: string): {
    thread: string | null
    model: string | null
    requestedModel: string | null
  } {
    const row = this.db
      .prepare(
        'SELECT hs.thread, hs.model, hm.requestedModel FROM host_sessions hs LEFT JOIN host_model_choice hm USING(owner) WHERE hs.owner=?',
      )
      .get(owner) as
      | { thread?: string | null; model?: string | null; requestedModel?: string | null }
      | undefined
    return {
      thread: row?.thread ? String(row.thread) : null,
      model: row?.model ? String(row.model) : null,
      requestedModel: row?.requestedModel ? String(row.requestedModel) : null,
    }
  }

  private buildTriggerTrace(triggerId: string, secrets: readonly string[]): QuestionTraceDetail | null {
    const { store } = this.domain
    const trigger = store.triggers.get(triggerId)
    if (!trigger) return null

    const disposition = store.triggers.disposition(triggerId)
    const decisions = store.decisions
      .byThread('terminal:default')
      .filter((d) => d.triggerIds.includes(triggerId))
    const latestDecision = decisions.at(-1) ?? null
    const evalId = latestDecision?.evalId ?? null

    // Find linked initiative turns triggered by this triggerId
    const initTurns = this.db
      .prepare('SELECT * FROM host_initiative_turns WHERE triggerId=? ORDER BY rowid ASC')
      .all(triggerId) as unknown as InitiativeTurn[]
    const linkedInit: InitiativeRecord | null = initTurns[0]
      ? (this.initiatives.get(initTurns[0].initiativeId) ?? null)
      : null

    // Find linked tickets
    const tickets = store.tickets
      .list()
      .filter(
        (t) =>
          t.origin.triggerIds.includes(triggerId) ||
          disposition?.fanout.includes(t.id) ||
          (latestDecision?.ticketId ? t.id === latestDecision.ticketId : false),
      )

    const turns: TraceTurnGroup[] = []
    let syntheticSeq = 1

    // 1. Main Router turn(s)
    const mainSession = this.getSessionModel('main')
    const mainTurnRows = evalId
      ? (this.db
          .prepare("SELECT * FROM host_turns WHERE owner='main' AND assignment=? ORDER BY rowid ASC")
          .all(evalId) as Array<{
          id: string
          assignment: string
          text: string
          turn: string | null
          state: string
          thread?: string | null
        }>)
      : (this.db
          .prepare("SELECT * FROM host_turns WHERE owner='main' AND ids LIKE ? ORDER BY rowid ASC")
          .all(`%${triggerId}%`) as Array<{
          id: string
          assignment: string
          text: string
          turn: string | null
          state: string
          thread?: string | null
        }>)

    for (const mt of mainTurnRows) {
      turns.push(
        this.buildTurnGroup({
          id: `main-turn:${mt.id}`,
          seq: syntheticSeq++,
          owner: 'main',
          component: 'Main',
          role: 'main',
          name: 'main.route',
          assignmentId: mt.assignment,
          initiativeId: linkedInit?.id ?? null,
          ticketId: latestDecision?.ticketId ?? null,
          sessionRef: mt.thread ?? mainSession.thread,
          runRef: mt.turn,
          fallbackState: mt.state,
          fallbackModel: mainSession.model ?? this.config.mainModel ?? null,
          fallbackRequestedModel: mainSession.requestedModel ?? this.config.mainModel ?? null,
          fallbackRequest: {
            evalId: mt.assignment,
            triggerId,
            text: sanitizeSummary(trigger.text, secrets),
          },
          secrets,
        }),
      )
    }

    // 2. Design Exploration turn(s)
    for (const it of initTurns) {
      const init = this.initiatives.get(it.initiativeId)
      const owner = 'initiative:' + it.initiativeId
      turns.push(
        this.buildTurnGroup({
          id: `design-turn:${it.id}`,
          seq: syntheticSeq++,
          owner,
          component: 'Design',
          role: 'design',
          name: 'design.explore',
          assignmentId: it.id,
          initiativeId: it.initiativeId,
          ticketId: null,
          sessionRef: init?.threadId ?? null,
          runRef: it.turn,
          fallbackState: it.state,
          fallbackModel: init?.model ?? this.config.designModel ?? this.config.mainModel ?? null,
          fallbackRequestedModel: init?.requestedModel ?? this.config.designModel ?? null,
          fallbackRequest: {
            initiative: init ? { id: init.id, slug: init.slug, title: init.title, stage: init.stage } : { id: it.initiativeId },
            message: sanitizeSummary(it.text, secrets),
          },
          secrets,
        }),
      )
    }

    // 3. Worker turn(s) for linked tickets
    const tests: TestRun[] = []
    for (const ticket of tickets) {
      const workerSession = this.getSessionModel(ticket.id)
      const workerRows = this.db
        .prepare('SELECT * FROM host_turns WHERE owner=? ORDER BY rowid ASC')
        .all(ticket.id) as Array<{
        id: string
        assignment: string
        ids: string
        text: string
        turn: string | null
        state: string
      }>
      for (const wt of workerRows) {
        let parsedIds: string[] = []
        try {
          parsedIds = JSON.parse(wt.ids)
        } catch {
          /* ignore */
        }
        const relevant =
          ticket.origin.triggerIds.includes(triggerId) ||
          parsedIds.includes(triggerId) ||
          workerRows.length === 1
        if (!relevant) continue
        turns.push(
          this.buildTurnGroup({
            id: `worker-turn:${wt.id}`,
            seq: syntheticSeq++,
            owner: ticket.id,
            component: 'Worker',
            role: 'worker',
            name: 'worker.execute',
            assignmentId: wt.assignment,
            initiativeId: linkedInit?.id ?? null,
            ticketId: ticket.id,
            sessionRef: workerSession.thread,
            runRef: wt.turn,
            fallbackState: wt.state,
            fallbackModel: workerSession.model ?? this.config.workerModel ?? null,
            fallbackRequestedModel: workerSession.requestedModel ?? this.config.workerModel ?? null,
            fallbackRequest: {
              ticketId: ticket.id,
              title: ticket.title,
              assignmentId: wt.assignment,
            },
            secrets,
          }),
        )
      }
      for (const run of this.supervision.tests(ticket.id)) {
        tests.push({
          ...run,
          command: sanitizeSummary(run.command, secrets),
        })
      }
    }

    // Collect outputs produced for this question (direct reply / clarify / initiative notice & reply / ticket acks)
    const outputIds = new Set<string>()
    for (const linked of this.db
      .prepare('SELECT messageId FROM host_message_traces WHERE traceId=?')
      .all(triggerId) as Array<{ messageId: string }>) {
      outputIds.add(String(linked.messageId))
    }
    if (evalId) {
      outputIds.add(key('reply-direct', evalId, triggerId))
      outputIds.add(key('clarify', evalId, triggerId))
      outputIds.add(key('init-route', evalId, triggerId))
    }
    for (const turn of turns) {
      for (const tool of turn.tools) {
        if (tool.tool === 'initiative_reply' && tool.response && typeof tool.response === 'object') {
          const mid = (tool.response as Record<string, unknown>).messageId
          if (typeof mid === 'string') outputIds.add(mid)
        }
      }
    }
    const outputs: QuestionTraceDetail['outputs'] = []
    const allMessages = this.db
      .prepare(
        `SELECT f.seq, m.id, m.kind, m.text, m.ticket, mi.initiativeId
         FROM chat_feed f
         JOIN host_messages m ON f.source='message' AND f.ref=m.id
         LEFT JOIN host_message_initiatives mi ON mi.messageId=m.id
         ORDER BY f.seq ASC`,
      )
      .all() as Array<{
      seq: number
      id: string
      kind: string
      text: string
      ticket: string | null
      initiativeId: string | null
    }>
    const ticketIdSet = new Set(tickets.map((t) => t.id))
    for (const m of allMessages) {
      if (outputIds.has(m.id) || (m.ticket && ticketIdSet.has(m.ticket))) {
        outputs.push({
          id: m.id,
          seq: Number(m.seq),
          kind: m.kind,
          text: redact(m.text, secrets),
          ticket: m.ticket,
          initiative: m.initiativeId,
        })
      }
    }

    // Aggregate component, model, tool, token, status, and duration metrics
    const components: string[] = ['Engine']
    const modelsMap = new Map<string, TraceModelSummary>()
    const toolCounts: Record<string, number> = {}
    let totalToolCalls = 0
    let totalTokens = 0
    let errorCount = 0
    let hasRecordedSpans = false

    for (const t of turns) {
      if (!components.includes(t.component)) components.push(t.component)
      if (!t.inferred) hasRecordedSpans = true
      if (t.model) {
        const mKey = `${t.component}:${t.provider ?? this.config.provider}:${t.model}`
        if (!modelsMap.has(mKey)) {
          modelsMap.set(mKey, {
            component: t.component,
            role: t.role,
            provider: t.provider ?? this.config.provider,
            model: t.model,
          })
        }
      }
      if (typeof t.tokens === 'number') totalTokens += t.tokens
      if (t.status === 'failed' || t.error) errorCount++
      for (const tool of t.tools) {
        if (!tool.inferred) hasRecordedSpans = true
        toolCounts[tool.tool] = (toolCounts[tool.tool] ?? 0) + 1
        totalToolCalls++
        if (tool.status === 'failed' || tool.error) errorCount++
      }
    }
    if (tests.length > 0 && !components.includes('TestRunner')) components.push('TestRunner')

    const createdAt = Date.parse(trigger.at) || Date.now()
    const startedTimes = turns.map((t) => t.startedAt).filter((x): x is number => typeof x === 'number' && x > 0)
    const endedTimes = turns.map((t) => t.endedAt).filter((x): x is number => typeof x === 'number' && x > 0)
    let durationMs: number | null = null
    if (startedTimes.length > 0 && endedTimes.length > 0) {
      durationMs = Math.max(0, Math.max(...endedTimes) - Math.min(...startedTimes))
    } else if (turns.some((t) => typeof t.durationMs === 'number')) {
      durationMs = turns.reduce((acc, t) => acc + (t.durationMs ?? 0), 0)
    }

    let status: TraceStatus = 'completed'
    if (turns.some((t) => t.status === 'running')) status = 'running'
    else if (turns.some((t) => t.status === 'queued') || (!latestDecision && turns.length === 0)) status = 'queued'
    else if (turns.some((t) => t.status === 'failed')) status = 'failed'
    else if (turns.some((t) => t.status === 'interrupted')) status = 'interrupted'

    const routeKind = linkedInit
      ? 'initiative'
      : latestDecision?.kind ?? null
    const extractReasonText = (raw: unknown): string | null => {
      if (!raw) return null
      if (typeof raw === 'string') return raw
      if (Array.isArray(raw)) {
        const parts = raw
          .map((item) => extractReasonText(item))
          .filter((s): s is string => Boolean(s && s.trim()))
        return parts.length > 0 ? parts.join('；') : null
      }
      if (typeof raw === 'object') {
        const obj = raw as Record<string, unknown>
        if (obj.values && typeof obj.values === 'object') {
          const v = obj.values as Record<string, unknown>
          if (typeof v.text === 'string' && v.text.trim()) return v.text
          if (typeof v.reason === 'string' && v.reason.trim()) return v.reason
          if (typeof v.message === 'string' && v.message.trim()) return v.message
        }
        if (typeof obj.text === 'string' && obj.text.trim()) return obj.text
        if (typeof obj.summary === 'string' && obj.summary.trim()) return obj.summary
        if (typeof obj.message === 'string' && obj.message.trim()) return obj.message
        if (typeof obj.detail === 'string' && obj.detail.trim()) return obj.detail
        if (typeof obj.code === 'string' && obj.code.trim()) return obj.code
        return JSON.stringify(obj)
      }
      return String(raw)
    }
    const reasonText = extractReasonText(latestDecision?.reason)
    const routeReason = reasonText ? sanitizeSummary(reasonText, secrets) : null

    const relevantOwners = new Set<string>(['main'])
    if (linkedInit) relevantOwners.add('initiative:' + linkedInit.id)
    for (const tk of tickets) relevantOwners.add(tk.id)
    const faults = (
      this.db.prepare('SELECT owner, message FROM host_faults').all() as Array<{
        owner: string
        message: string
      }>
    )
      .filter((f) => relevantOwners.has(f.owner))
      .map((f) => ({ owner: f.owner, message: sanitizeSummary(f.message, secrets) }))

    const source: QuestionTraceSummary['source'] = trigger.meta?.attentionId ? 'answer' : 'chat'

    return {
      repo: this.config.repository,
      summary: {
        id: trigger.id,
        chatMessageId: trigger.id,
        outputMessageIds: outputs.map((o) => o.id),
        source,
        question: redact(trigger.text, secrets),
        createdAt,
        status,
        durationMs,
        routeKind,
        routeReason,
        initiative: linkedInit
          ? {
              id: linkedInit.id,
              title: linkedInit.title,
              slug: linkedInit.slug,
              stage: linkedInit.stage,
            }
          : null,
        ticketIds: tickets.map((t) => t.id),
        components,
        models: Array.from(modelsMap.values()),
        toolCounts,
        totalToolCalls,
        totalTokens,
        usage: aggregateTraceUsage(
          turns.map((t) => t.usage),
          totalTokens,
        ),
        errorCount,
        hasRecordedSpans,
      },
      decision: latestDecision
        ? {
            id: latestDecision.id,
            evalId: latestDecision.evalId ?? null,
            kind: latestDecision.kind,
            reason: routeReason,
            ticketId: latestDecision.ticketId ?? null,
            at: latestDecision.at,
          }
        : null,
      turns,
      outputs,
      tests,
      faults,
    }
  }

  private buildInitiativeFollowupTrace(
    turn: InitiativeTurn,
    secrets: readonly string[],
  ): QuestionTraceDetail {
    const init = this.initiatives.get(turn.initiativeId)
    const owner = 'initiative:' + turn.initiativeId
    const receiptRow = this.db
      .prepare('SELECT id, receipt, createdAt FROM host_initiative_messages WHERE initiativeId=? ORDER BY createdAt DESC')
      .all(turn.initiativeId) as Array<{ id: string; receipt: string; createdAt: number }>
    let chatMessageId: string | null = null
    let createdAt = init?.updatedAt ?? Date.now()
    for (const r of receiptRow) {
      try {
        const parsed = JSON.parse(r.receipt) as { turnQueueId?: string; messageId?: string }
        if (parsed.turnQueueId === turn.id) {
          chatMessageId = parsed.messageId ?? null
          createdAt = Number(r.createdAt) || createdAt
          break
        }
      } catch {
        /* ignore */
      }
    }

    const group = this.buildTurnGroup({
      id: `design-turn:${turn.id}`,
      seq: 1,
      owner,
      component: 'Design',
      role: 'design',
      name: 'design.explore',
      assignmentId: turn.id,
      initiativeId: turn.initiativeId,
      ticketId: null,
      sessionRef: init?.threadId ?? null,
      runRef: turn.turn,
      fallbackState: turn.state,
      fallbackModel: init?.model ?? this.config.designModel ?? this.config.mainModel ?? null,
      fallbackRequestedModel: init?.requestedModel ?? this.config.designModel ?? null,
      fallbackRequest: {
        initiative: init ? { id: init.id, slug: init.slug, title: init.title, stage: init.stage } : { id: turn.initiativeId },
        message: sanitizeSummary(turn.text, secrets),
      },
      secrets,
    })

    const toolCounts: Record<string, number> = {}
    let errorCount = group.status === 'failed' || group.error ? 1 : 0
    for (const tool of group.tools) {
      toolCounts[tool.tool] = (toolCounts[tool.tool] ?? 0) + 1
      if (tool.status === 'failed' || tool.error) errorCount++
    }

    const models: TraceModelSummary[] = group.model
      ? [
          {
            component: 'Design',
            role: 'design',
            provider: group.provider ?? this.config.provider,
            model: group.model,
          },
        ]
      : []

    const faults = (
      this.db.prepare('SELECT owner, message FROM host_faults WHERE owner=?').all(owner) as Array<{
        owner: string
        message: string
      }>
    ).map((f) => ({ owner: f.owner, message: sanitizeSummary(f.message, secrets) }))

    const outputIds = new Set<string>()
    for (const linked of this.db
      .prepare('SELECT messageId FROM host_message_traces WHERE traceId=?')
      .all(turn.id) as Array<{ messageId: string }>) {
      outputIds.add(String(linked.messageId))
    }
    for (const tool of group.tools) {
      if (tool.tool === 'initiative_reply' && tool.response && typeof tool.response === 'object') {
        const mid = (tool.response as Record<string, unknown>).messageId
        if (typeof mid === 'string') outputIds.add(mid)
      }
    }
    const outputs: QuestionTraceDetail['outputs'] = []
    if (outputIds.size > 0) {
      const allMessages = this.db
        .prepare(
          `SELECT f.seq, m.id, m.kind, m.text, m.ticket, mi.initiativeId
           FROM chat_feed f
           JOIN host_messages m ON f.source='message' AND f.ref=m.id
           LEFT JOIN host_message_initiatives mi ON mi.messageId=m.id
           ORDER BY f.seq ASC`,
        )
        .all() as Array<{
        seq: number
        id: string
        kind: string
        text: string
        ticket: string | null
        initiativeId: string | null
      }>
      for (const m of allMessages) {
        if (outputIds.has(m.id)) {
          outputs.push({
            id: m.id,
            seq: Number(m.seq),
            kind: m.kind,
            text: redact(m.text, secrets),
            ticket: m.ticket,
            initiative: m.initiativeId,
          })
        }
      }
    }

    const totalTokens = group.tokens ?? 0

    return {
      repo: this.config.repository,
      summary: {
        id: turn.id,
        chatMessageId,
        outputMessageIds: outputs.map((o) => o.id),
        source: 'initiative_followup',
        question: redact(turn.text, secrets),
        createdAt,
        status: group.status,
        durationMs: group.durationMs,
        routeKind: 'initiative_followup',
        routeReason: init ? `Direct follow-up in initiative ${init.slug}` : 'Direct initiative follow-up',
        initiative: init
          ? { id: init.id, title: init.title, slug: init.slug, stage: init.stage }
          : null,
        ticketIds: [],
        components: ['Design'],
        models,
        toolCounts,
        totalToolCalls: group.tools.length,
        totalTokens,
        usage: aggregateTraceUsage([group.usage], totalTokens),
        errorCount,
        hasRecordedSpans: !group.inferred || group.tools.some((t) => !t.inferred),
      },
      decision: null,
      turns: [group],
      outputs,
      tests: [],
      faults,
    }
  }

  latencyByRole(): Record<Role, { count: number; totalDurationMs: number; avgDurationMs: number | null }> {
    const out = Object.fromEntries(
      ROLES.map((r) => [r, { count: 0, totalDurationMs: 0, avgDurationMs: null as number | null }]),
    ) as Record<Role, { count: number; totalDurationMs: number; avgDurationMs: number | null }>
    const rows = this.db
      .prepare(
        `SELECT role, COUNT(*) AS cnt, COALESCE(SUM(durationMs), 0) AS totalMs
         FROM host_trace_spans
         WHERE kind='turn' AND durationMs IS NOT NULL
         GROUP BY role`,
      )
      .all() as Array<{ role: string; cnt: number; totalMs: number }>
    for (const row of rows) {
      if ((ROLES as readonly string[]).includes(row.role)) {
        const count = Number(row.cnt)
        const totalDurationMs = Number(row.totalMs)
        out[row.role as Role] = {
          count,
          totalDurationMs,
          avgDurationMs: count > 0 ? Math.round(totalDurationMs / count) : null,
        }
      }
    }
    return out
  }

  listTraces(limit = 50): {
    repo: string
    provider: string
    usageByRole: Record<Role, number>
    latencyByRole: Record<Role, { count: number; totalDurationMs: number; avgDurationMs: number | null }>
    traces: QuestionTraceSummary[]
  } {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)))
    const secrets = this.secrets()
    const summaries: QuestionTraceSummary[] = []

    const triggerRows = this.db
      .prepare(
        "SELECT id FROM domain_trigger WHERE json_extract(value,'$.source')='terminal' ORDER BY rowid DESC LIMIT ?",
      )
      .all(safeLimit) as Array<{ id: string }>

    for (const row of triggerRows) {
      const detail = this.buildTriggerTrace(String(row.id), secrets)
      if (detail) summaries.push(detail.summary)
    }

    const followupRows = this.db
      .prepare('SELECT * FROM host_initiative_turns WHERE triggerId IS NULL ORDER BY rowid DESC LIMIT ?')
      .all(safeLimit) as unknown as InitiativeTurn[]
    for (const turn of followupRows) {
      summaries.push(this.buildInitiativeFollowupTrace(turn, secrets).summary)
    }

    summaries.sort((a, b) => b.createdAt - a.createdAt)
    return {
      repo: this.config.repository,
      provider: this.config.provider,
      usageByRole: this.supervision.usageByRoles(),
      latencyByRole: this.latencyByRole(),
      traces: summaries.slice(0, safeLimit),
    }
  }

  getTrace(idOrMessageId: string): QuestionTraceDetail {
    const ref = idOrMessageId.trim()
    if (!ref) throw Error('Trace identifier is required')
    const secrets = this.secrets()

    const byTrigger = this.buildTriggerTrace(ref, secrets)
    if (byTrigger) return byTrigger

    const byTurn = this.initiatives.getTurn(ref)
    if (byTurn) {
      if (byTurn.triggerId) {
        const parent = this.buildTriggerTrace(byTurn.triggerId, secrets)
        if (parent) return parent
      }
      return this.buildInitiativeFollowupTrace(byTurn, secrets)
    }

    // Resolve via explicit assistant message -> trace link
    const linkedRow = this.db
      .prepare('SELECT traceId FROM host_message_traces WHERE messageId=?')
      .get(ref) as { traceId?: string } | undefined
    if (linkedRow?.traceId) {
      const target = String(linkedRow.traceId)
      const linkedTrigger = this.buildTriggerTrace(target, secrets)
      if (linkedTrigger) return linkedTrigger
      const linkedTurn = this.initiatives.getTurn(target)
      if (linkedTurn) {
        if (linkedTurn.triggerId) {
          const parent = this.buildTriggerTrace(linkedTurn.triggerId, secrets)
          if (parent) return parent
        }
        return this.buildInitiativeFollowupTrace(linkedTurn, secrets)
      }
    }

    // Resolve via initiative-message chatMessageId
    const receiptRows = this.db
      .prepare('SELECT receipt FROM host_initiative_messages')
      .all() as Array<{ receipt: string }>
    for (const r of receiptRows) {
      try {
        const parsed = JSON.parse(r.receipt) as { messageId?: string; turnQueueId?: string }
        if (parsed.messageId === ref && parsed.turnQueueId) {
          const matchedTurn = this.initiatives.getTurn(parsed.turnQueueId)
          if (matchedTurn) return this.buildInitiativeFollowupTrace(matchedTurn, secrets)
        }
      } catch {
        /* ignore */
      }
    }

    throw Error('Unknown trace: ' + ref)
  }

  resolveForChatEvents(
    events: readonly { id: string; kind: string; ticket?: string; initiative?: string }[],
  ): Map<string, { traceId: string; metrics: ChatEventMetrics }> {
    const result = new Map<string, { traceId: string; metrics: ChatEventMetrics }>()
    const candidates = events.filter(
      (ev) => ev.kind !== 'user' && ev.kind !== 'answer' && !(ev.kind === 'notice' && Boolean(ev.initiative)),
    )
    if (candidates.length === 0) return result

    const secrets = this.secrets()
    const explicitLinks = new Map<string, string>()
    for (const row of this.db.prepare('SELECT messageId, traceId FROM host_message_traces').all() as Array<{
      messageId: string
      traceId: string
    }>) {
      explicitLinks.set(String(row.messageId), String(row.traceId))
    }

    let decisionMessageToTrigger: Map<string, string> | null = null
    const ensureDecisionLookup = () => {
      if (decisionMessageToTrigger) return decisionMessageToTrigger
      decisionMessageToTrigger = new Map<string, string>()
      for (const d of this.domain.store.decisions.byThread('terminal:default')) {
        if (!d.evalId) continue
        for (const tid of d.triggerIds) {
          decisionMessageToTrigger.set(key('reply-direct', d.evalId, tid), tid)
          decisionMessageToTrigger.set(key('clarify', d.evalId, tid), tid)
          decisionMessageToTrigger.set(key('init-route', d.evalId, tid), tid)
        }
      }
      return decisionMessageToTrigger
    }

    let initiativeReplyToTrace: Map<string, string> | null = null
    const ensureInitReplyLookup = () => {
      if (initiativeReplyToTrace) return initiativeReplyToTrace
      initiativeReplyToTrace = new Map<string, string>()
      const spans = this.db
        .prepare(
          "SELECT assignmentId, triggerId, responseJson FROM host_trace_spans WHERE kind='tool' AND name='initiative_reply' AND responseJson IS NOT NULL",
        )
        .all() as Array<{ assignmentId: string | null; triggerId: string | null; responseJson: string }>
      for (const sp of spans) {
        try {
          const resp = JSON.parse(sp.responseJson) as { messageId?: string }
          if (typeof resp.messageId === 'string') {
            const turn = sp.assignmentId ? this.initiatives.getTurn(sp.assignmentId) : undefined
            const traceId = turn?.triggerId ?? sp.triggerId ?? sp.assignmentId
            if (traceId) initiativeReplyToTrace.set(resp.messageId, traceId)
          }
        } catch {
          /* ignore */
        }
      }
      return initiativeReplyToTrace
    }

    const detailCache = new Map<string, QuestionTraceDetail | null>()
    const loadDetail = (traceId: string): QuestionTraceDetail | null => {
      if (detailCache.has(traceId)) return detailCache.get(traceId) ?? null
      let detail: QuestionTraceDetail | null = null
      try {
        detail = this.getTrace(traceId)
      } catch {
        detail = null
      }
      detailCache.set(traceId, detail)
      return detail
    }

    for (const ev of candidates) {
      let traceId: string | undefined = explicitLinks.get(ev.id)
      if (!traceId) {
        traceId = ensureDecisionLookup().get(ev.id)
      }
      if (!traceId && ev.initiative) {
        traceId = ensureInitReplyLookup().get(ev.id)
      }
      if (!traceId && ev.ticket) {
        const ticket = this.domain.store.tickets.get(ev.ticket)
        if (ticket?.origin.triggerId) traceId = ticket.origin.triggerId
      }
      if (!traceId) continue
      const detail = loadDetail(traceId)
      if (!detail) continue
      result.set(ev.id, {
        traceId: detail.summary.id,
        metrics: summaryToChatMetrics(detail.summary),
      })
    }

    // Fallback: if any initiative reply from legacy DB wasn't in spans yet, check recent traces' outputs
    if (candidates.some((ev) => !result.has(ev.id) && Boolean(ev.initiative))) {
      const recent = this.listTraces(50).traces
      const byOutput = new Map<string, QuestionTraceSummary>()
      for (const s of recent) {
        for (const mid of s.outputMessageIds) {
          if (!byOutput.has(mid)) byOutput.set(mid, s)
        }
      }
      for (const ev of candidates) {
        if (result.has(ev.id)) continue
        const summary = byOutput.get(ev.id)
        if (summary) {
          result.set(ev.id, {
            traceId: summary.id,
            metrics: summaryToChatMetrics(summary),
          })
        }
      }
    }

    void secrets
    return result
  }
}
