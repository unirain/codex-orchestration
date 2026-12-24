import { randomUUID } from 'node:crypto'
import { ROLES, type Role } from '../codex/tools.ts'
import { key } from '../core/ids.ts'
import type { Mandate } from '../core/model.ts'
import { canRetry, ticketStage, type TicketStage } from '../core/stage.ts'
import { terminalTrigger, type Domain } from '../domain.ts'
import { sanitizeSummary } from './activity.ts'
import type { Config } from './config.ts'
import type { SdlcSourceSummary } from './deliverable-orchestrator.ts'
import type { Supervision, TestRun } from './supervision.ts'
import type { ChatEventMetrics } from './trace.ts'

export type AnswerMode = 'continue' | 'save'
export interface Question {
  id: string
  text: string
  mode: AnswerMode
}
export interface ChatTicket {
  id: string
  title: string
  status: string
  pauseCause?: string
  attention?: string
  question?: Question
}
export interface ChatView {
  version: 1
  stream: string
  repo: string
  latest: number
  tickets: ChatTicket[]
  faults: { owner: string; message: string }[]
}
export interface ChatEvent {
  seq: number
  id: string
  kind: string
  text: string
  ticket?: string
  initiative?: string
  traceId?: string
  metrics?: ChatEventMetrics
}

export type ChatEventTraceResolver = (
  events: readonly ChatEvent[],
) => Map<string, { traceId: string; metrics: ChatEventMetrics }>
export interface RoleLatencyMetrics {
  count: number
  totalDurationMs: number
  avgDurationMs: number | null
}
export interface TicketVerificationSummary {
  id: string
  stage: string
  verdict: string
  round: number
  maxRounds: number
  commit: string
  tree: string
  bundleSha256: string
  blockersCount: number
  driftItemsCount: number
  blockers: Array<{ severity: string; summary: string; file?: string }>
  driftItems: Array<{ kind: string; summary: string; file?: string; pattern?: string }>
  reportPath: string | null
  patchPath: string | null
  waiverId: string | null
  securityViolation: boolean
  activeJobStatus: string | null
  updatedAt: number
}
export interface WorkbenchInitiativeSummary {
  id: string
  title: string
  slug: string
  stage: string
  docCount?: number
  running?: boolean
  pendingApproval: boolean
  pendingGateCount?: number
  behindBaseCount?: number
  blockedDeliverableCount?: number
  deliverableCounts?: {
    total: number
    pending: number
    waiting: number
    blocked: number
    spawned: number
    merged: number
  }
  waiverCount?: number
  activeRevisionId?: string | null
  draftRevisionId?: string | null
  draftStage?: string | null
  downstreamFrozen?: boolean
  integrationBranch?: string | null
  integrationBranchMode?: 'none' | 'created' | 'attached'
  ticketIds: string[]
  updatedAt: number
}
export interface WorkbenchTicket extends ChatTicket {
  stage: TicketStage
  canRetry: boolean
  mandate: Mandate
  initiativeId: string | null
  initiativeSlug: string | null
  approvalId: string | null
  deliverableId?: string | null
  behindBase?: boolean
  revisionId?: string | null
  supersededByTicketId?: string | null
  supersedesTicketId?: string | null
  verification?: TicketVerificationSummary | null
  deniedTargets: string[]
  tests: TestRun[]
  pulls: { number: number; settled: boolean }[]
  deliveries: { commit_sha: string; push_state: string; pr: number | null; done: boolean }[]
  tokens: number
  createdAt: string
  updatedAt: string
}
export interface WorkbenchView {
  version: 1
  stream: string
  repo: string
  instanceId: string
  codeStamp?: string
  remoteWrites: boolean
  githubAccount: string | null
  sdlcSource?: SdlcSourceSummary
  pendingGateCount?: number
  behindBaseCount?: number
  slots: {
    worker: { occupied: number; limit: number; standardLimit: number }
    design: { active: number; limit: number }
    evaluator?: { active: number; limit: number }
    researcher?: { active: number; limit: number }
    verifier?: { active: number; limit: number }
  }
  tokens: Record<Role, number>
  usageByRole: Record<Role, number>
  latencyByRole?: Record<Role, RoleLatencyMetrics>
  models: Record<Role, string | null>
  tickets: WorkbenchTicket[]
  activeInitiatives: WorkbenchInitiativeSummary[]
  latestActivitySeq: number
  latestChatSeq: number
  faults: { owner: string; message: string }[]
  deniedTargets: { ticketId: string; target: string }[]
}
type Body = Record<string, unknown>

export class ChatHost {
  private domain: Domain
  private supervision: Supervision
  private config: Config
  private resolveMessageTraces?: ChatEventTraceResolver
  constructor(
    domain: Domain,
    supervision: Supervision,
    config: Config,
    resolveMessageTraces?: ChatEventTraceResolver,
  ) {
    this.domain = domain
    this.supervision = supervision
    this.config = config
    this.resolveMessageTraces = resolveMessageTraces
    domain.store.atomic(() => {
      const db = domain.db
      db.exec(`CREATE TABLE IF NOT EXISTS chat_feed(seq INTEGER PRIMARY KEY, source TEXT, ref TEXT, UNIQUE(source,ref));
        CREATE TABLE IF NOT EXISTS chat_answer(id TEXT PRIMARY KEY, ticket TEXT, question TEXT, mode TEXT, text TEXT, receipt TEXT,
          UNIQUE(ticket,question));
        CREATE TABLE IF NOT EXISTS host_message_initiatives(messageId TEXT PRIMARY KEY, initiativeId TEXT NOT NULL);`)
      if (!db.prepare("SELECT 1 FROM host_settings WHERE id='chat-stream'").get()) {
        // Existing terminals persisted the highest visible receipt when a Trigger arrived.
        // For older inputs without this metadata, keep input order and the original outbound receipt order.
        db.exec(`INSERT INTO chat_feed(source,ref)
          SELECT source, ref FROM (
            SELECT 'user' AS source,t.id AS ref,coalesce(json_extract(t.value,'$.meta.replyCursor'),0) AS boundary,1 AS lane,t.rowid AS ordinal
            FROM domain_trigger t JOIN domain_disposition d USING(id)
            WHERE json_extract(t.value,'$.source')='terminal' AND json_type(d.value,'$.filtered') IS NULL
            UNION ALL SELECT 'message',id,rowid,0,rowid FROM host_messages
          ) ORDER BY boundary,lane,ordinal`)
        db.prepare("INSERT INTO host_settings VALUES('chat-stream',?)").run(randomUUID())
      }
      db.exec(`CREATE TRIGGER IF NOT EXISTS chat_input AFTER INSERT ON domain_disposition
        WHEN json_type(NEW.value,'$.filtered') IS NULL AND EXISTS
          (SELECT 1 FROM domain_trigger t WHERE t.id=NEW.id AND json_extract(t.value,'$.source')='terminal')
        BEGIN INSERT OR IGNORE INTO chat_feed(source,ref) VALUES('user',NEW.id); END;
        CREATE TRIGGER IF NOT EXISTS chat_message AFTER INSERT ON host_messages
        BEGIN INSERT OR IGNORE INTO chat_feed(source,ref) VALUES('message',NEW.id); END;`)
    })
  }
  view(): ChatView {
    const { db, store } = this.domain
    const active = new Set(
      db
        .prepare("SELECT DISTINCT owner FROM host_turns WHERE state='active'")
        .all()
        .map((r) => r.owner),
    )
    return {
      version: 1,
      stream: String(db.prepare("SELECT value FROM host_settings WHERE id='chat-stream'").get()!.value),
      repo: this.config.repository,
      latest: Number(db.prepare('SELECT coalesce(max(seq),0) n FROM chat_feed').get()!.n),
      faults: db.prepare('SELECT owner,message FROM host_faults').all() as unknown as ChatView['faults'],
      tickets: store.tickets.list().map((t) => {
        const pause = this.supervision.pauseCause(t.id),
          q = t.ended ? undefined : t.attention
        const status =
          t.ended?.outcome ??
          (pause
            ? 'paused'
            : active.has(t.id)
              ? 'running'
              : t.undelivered.length
                ? 'queued'
                : (t.assignments.at(-1)?.report?.state ?? 'queued'))
        return {
          id: t.id,
          title: t.title,
          status,
          attention: q?.question,
          pauseCause: pause?.startsWith('question:') ? 'attention' : pause,
          question: q?.id
            ? { id: q.id, text: q.question, mode: pause === 'question:' + q.id ? 'continue' : 'save' }
            : undefined,
        }
      }),
    }
  }
  workbenchView(extras: {
    instanceId: string
    codeStamp?: string
    latestActivitySeq: number
    deniedTargetsByTicket: ReadonlyMap<string, readonly string[]>
    secrets: readonly string[]
    ticketInitiatives?: ReadonlyMap<
      string,
      {
        initiativeId: string
        slug: string
        approvalId: string
        deliverableId?: string | null
        behindBase?: boolean
        revisionId?: string | null
        supersededByTicketId?: string | null
        supersedesTicketId?: string | null
      }
    >
    ticketVerifications?: ReadonlyMap<string, TicketVerificationSummary | null>
    activeInitiatives?: WorkbenchInitiativeSummary[]
    designActive?: number
    evaluatorActive?: number
    researcherActive?: number
    verifierActive?: number
    designTokens?: number
    designModelFallback?: string | null
    roleModels?: Partial<Record<Role, string | null>>
    latencyByRole?: Record<Role, RoleLatencyMetrics>
    sdlcSource?: SdlcSourceSummary
  }): WorkbenchView {
    const { db, store } = this.domain
    const active = new Set(
      db
        .prepare("SELECT DISTINCT owner FROM host_turns WHERE state='active'")
        .all()
        .map((r) => String(r.owner)),
    )
    const recovery = new Set(
      db
        .prepare('SELECT owner FROM host_recovery')
        .all()
        .map((r) => String(r.owner)),
    )
    const setting = (id: string) =>
      db.prepare('SELECT value FROM host_settings WHERE id=?').get(id)?.value
    const resolveModel = (role: Role, fallback?: string | null) => {
      if (extras.roleModels && role in extras.roleModels) return extras.roleModels[role] ?? null
      const saved = setting('model:' + role)
      return saved === undefined ? (fallback ?? null) : (String(saved) || null)
    }
    const mainModel = resolveModel('main', this.config.mainModel ?? null)
    const designModel = resolveModel('design', extras.designModelFallback ?? this.config.designModel ?? mainModel)
    const workerModel = resolveModel('worker', this.config.workerModel ?? null)
    const evaluatorModel = resolveModel('evaluator', this.config.evaluatorModel ?? designModel)
    const researcherModel = resolveModel('researcher', this.config.researcherModel ?? designModel)
    const verifierTestModel = resolveModel('verifier-test', this.config.verifierTestModel ?? workerModel)
    const verifierCheckModel = resolveModel('verifier-check', this.config.verifierCheckModel ?? evaluatorModel)
    const models: Record<Role, string | null> = {
      main: mainModel,
      worker: workerModel,
      design: designModel,
      evaluator: evaluatorModel,
      researcher: researcherModel,
      'verifier-test': verifierTestModel,
      'verifier-check': verifierCheckModel,
    }
    const hasDelivery = Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tracked_pr'").get(),
    )
    const hasRemoteOps = Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_ops'").get(),
    )

    const allDenied: { ticketId: string; target: string }[] = []
    const tickets: WorkbenchTicket[] = store.tickets.list().map((t) => {
      const pause = this.supervision.pauseCause(t.id)
      const q = t.ended ? undefined : t.attention
      const reportState = t.assignments.at(-1)?.report?.state
      const status =
        t.ended?.outcome ??
        (pause
          ? 'paused'
          : active.has(t.id)
            ? 'running'
            : t.undelivered.length
              ? 'queued'
              : (reportState ?? 'queued'))
      const denied = (extras.deniedTargetsByTicket.get(t.id) ?? []).map((target) =>
        sanitizeSummary(target, extras.secrets),
      )
      for (const target of denied) allDenied.push({ ticketId: t.id, target })
      const tests = this.supervision.tests(t.id).map((run) => ({
        ...run,
        command: sanitizeSummary(run.command, extras.secrets),
        ...(run.excerpt !== null ? { excerpt: run.excerpt } : {}),
      }))
      const pulls = hasDelivery
        ? db
            .prepare('SELECT number, settled FROM tracked_pr WHERE ticket=?')
            .all(t.id)
            .map((r) => ({ number: Number(r.number), settled: Boolean(r.settled) }))
        : []
      const deliveries = hasRemoteOps
        ? db
            .prepare('SELECT commit_sha, push_state, pr, done FROM remote_ops WHERE ticket=? ORDER BY rowid')
            .all(t.id)
            .map((r) => ({
              commit_sha: String(r.commit_sha),
              push_state: String(r.push_state),
              pr: r.pr === null || r.pr === undefined ? null : Number(r.pr),
              done: Boolean(r.done),
            }))
        : []
      const ticketInit = extras.ticketInitiatives?.get(t.id)
      return {
        id: t.id,
        title: t.title,
        status,
        stage: ticketStage(t),
        canRetry:
          !t.ended &&
          (reportState === 'failed' || reportState === 'blocked') &&
          canRetry(t) &&
          !recovery.has(t.id),
        ...(pause ? { pauseCause: pause.startsWith('question:') ? 'attention' : pause } : {}),
        ...(q?.question ? { attention: q.question } : {}),
        ...(q?.id
          ? {
              question: {
                id: q.id,
                text: q.question,
                mode: pause === 'question:' + q.id ? ('continue' as const) : ('save' as const),
              },
            }
          : {}),
        mandate: t.mandate,
        initiativeId: ticketInit?.initiativeId ?? null,
        initiativeSlug: ticketInit?.slug ?? null,
        approvalId: ticketInit?.approvalId ?? null,
        ...(ticketInit?.deliverableId !== undefined ? { deliverableId: ticketInit.deliverableId } : {}),
        ...(ticketInit?.behindBase !== undefined ? { behindBase: ticketInit.behindBase } : {}),
        ...(ticketInit?.revisionId !== undefined ? { revisionId: ticketInit.revisionId } : {}),
        ...(ticketInit?.supersededByTicketId !== undefined
          ? { supersededByTicketId: ticketInit.supersededByTicketId }
          : {}),
        ...(ticketInit?.supersedesTicketId !== undefined
          ? { supersedesTicketId: ticketInit.supersedesTicketId }
          : {}),
        ...(extras.ticketVerifications
          ? { verification: extras.ticketVerifications.get(t.id) ?? null }
          : {}),
        deniedTargets: denied,
        tests,
        pulls,
        deliveries,
        tokens: this.supervision.usage(t.id),
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      }
    })

    const usageByRole = this.supervision.usageByRoles()
    if (extras.designTokens !== undefined && usageByRole.design === 0) {
      usageByRole.design = extras.designTokens
    }
    const tokens = Object.fromEntries(ROLES.map((r) => [r, usageByRole[r]])) as Record<Role, number>
    const faults = db
      .prepare('SELECT owner, message FROM host_faults')
      .all()
      .map((r) => ({
        owner: String(r.owner),
        message: sanitizeSummary(String(r.message), extras.secrets),
      }))
    const activeInitiatives = extras.activeInitiatives ?? []
    const pendingGateCount = activeInitiatives.reduce((acc, i) => acc + (i.pendingGateCount ?? 0), 0)
    const behindBaseCount = activeInitiatives.reduce((acc, i) => acc + (i.behindBaseCount ?? 0), 0)

    return {
      version: 1,
      stream: String(setting('chat-stream')),
      repo: this.config.repository,
      instanceId: extras.instanceId,
      ...(extras.codeStamp ? { codeStamp: extras.codeStamp } : {}),
      remoteWrites: setting('allow-write') === 'yes',
      githubAccount: this.config.github?.account ?? null,
      ...(extras.sdlcSource ? { sdlcSource: extras.sdlcSource } : {}),
      pendingGateCount,
      behindBaseCount,
      slots: {
        worker: { occupied: this.supervision.occupied(), limit: 4, standardLimit: 3 },
        design: { active: extras.designActive ?? 0, limit: 2 },
        evaluator: { active: extras.evaluatorActive ?? 0, limit: 2 },
        researcher: { active: extras.researcherActive ?? 0, limit: 2 },
        verifier: { active: extras.verifierActive ?? 0, limit: 1 },
      },
      tokens,
      usageByRole,
      ...(extras.latencyByRole ? { latencyByRole: extras.latencyByRole } : {}),
      models,
      tickets,
      activeInitiatives,
      latestActivitySeq: extras.latestActivitySeq,
      latestChatSeq: Number(db.prepare('SELECT coalesce(max(seq),0) n FROM chat_feed').get()!.n),
      faults,
      deniedTargets: allDenied,
    }
  }
  events(b: Body): ChatEvent[] {
    const after = Number(b.after ?? 0)
    if (!Number.isSafeInteger(after) || after < 0) throw Error('无效的消息位置')
    const { db, store } = this.domain
    const items: ChatEvent[] = db
      .prepare(
        `SELECT f.seq,f.ref,f.source,m.text,m.ticket,m.kind,mi.initiativeId,
        json_extract(t.value,'$.text') userText,json_extract(t.value,'$.meta.ticketId') answerTicket
      FROM chat_feed f LEFT JOIN host_messages m ON f.source='message' AND f.ref=m.id
      LEFT JOIN host_message_initiatives mi ON f.source='message' AND f.ref=mi.messageId
      LEFT JOIN domain_trigger t ON f.source='user' AND f.ref=t.id
      WHERE f.seq>? ORDER BY f.seq LIMIT 100`,
      )
      .all(after)
      .map((r) => {
        const ticket = r.ticket ? store.tickets.get(String(r.ticket)) : undefined
        const accepted =
          ticket && r.kind === 'acknowledgement' && r.ref === key('ack', ticket.origin.triggerId)
        const initiative = r.initiativeId ? String(r.initiativeId) : undefined
        return {
          seq: Number(r.seq),
          id: String(r.ref),
          text: String(r.userText ?? r.text ?? ''),
          ticket: ticket?.id ?? (r.answerTicket ? String(r.answerTicket) : undefined),
          ...(initiative ? { initiative } : {}),
          kind: r.source === 'user' ? 'user' : accepted ? 'accepted' : String(r.kind),
        }
      })
    if (!this.resolveMessageTraces || items.length === 0) return items
    const resolved = this.resolveMessageTraces(items)
    if (resolved.size === 0) return items
    return items.map((item) => {
      const link = resolved.get(item.id)
      if (!link) return item
      return {
        ...item,
        traceId: link.traceId,
        metrics: link.metrics,
      }
    })
  }
  receipt(b: Body) {
    const id = String(b.id ?? '')
    const row = this.domain.db.prepare('SELECT receipt FROM chat_answer WHERE id=?').get(id)
    if (row) return JSON.parse(String(row.receipt))
    return this.domain.store.triggers.get(id) ? { trigger: id, thread: 'terminal:default' } : null
  }
  answer(b: Body) {
    const { id, ticket, question, text, mode, repo } = b
    if (
      repo !== this.config.repository ||
      typeof id !== 'string' ||
      !id ||
      typeof ticket !== 'string' ||
      !ticket ||
      typeof question !== 'string' ||
      !question ||
      typeof text !== 'string' ||
      !text.trim() ||
      (mode !== 'continue' && mode !== 'save')
    )
      throw Error('答复缺少有效的仓库、工单、问题、正文或提交动作')
    const { db, store, engine } = this.domain
    return store.atomic(() => {
      const previous = db.prepare('SELECT * FROM chat_answer WHERE id=?').get(id)
      if (previous) {
        if (
          previous.ticket !== ticket ||
          previous.question !== question ||
          previous.text !== text ||
          previous.mode !== mode
        )
          throw Error('同一发送标识不能更换答复内容或目标')
        return JSON.parse(String(previous.receipt))
      }
      const t = store.tickets.get(ticket)
      if (!t || t.ended || t.attention?.id !== question)
        throw Error('这条问题已处理或已被替换，答复草稿已保留')
      const cause = this.supervision.pauseCause(ticket)
      if (cause === 'question:' + question && mode === 'continue') {
        this.supervision.resume(ticket)
        if (canRetry(t) && !db.prepare('SELECT 1 FROM host_recovery WHERE owner=?').get(ticket))
          engine.retryTicket(ticket)
      }
      const trigger = terminalTrigger(id, text, this.config.actor)
      trigger.meta = {
        ticketId: ticket,
        attentionId: question,
        question: t.attention.question,
        replyCursor: db.prepare('SELECT coalesce(max(rowid),0) n FROM host_messages').get()!.n,
      }
      engine.answerAttention(ticket, question, trigger)
      const receipt = {
        id,
        ticket,
        question,
        status: this.supervision.isPaused(ticket) ? 'paused' : 'queued',
      }
      db.prepare('INSERT INTO chat_answer VALUES(?,?,?,?,?,?)').run(
        id,
        ticket,
        question,
        String(mode),
        text,
        JSON.stringify(receipt),
      )
      return receipt
    })
  }
}
