import { ConnectionLost, object, RpcError, StdioRpc, stringField } from './transport.ts'
import type { ObjectValue, ProcessOptions } from './transport.ts'
import { isHostOnlyRole, isRole, isTicketBoundRole, roleTools } from './tools.ts'
import type { Role, ToolSpec } from './tools.ts'

export { ConnectionLost, RpcError }
export type { Role, ToolSpec }

const ROLE_LABELS: Record<Role, string> = {
  main: 'Main',
  design: 'Design',
  worker: 'Worker',
  evaluator: 'Evaluator',
  researcher: 'Researcher',
  'verifier-test': 'Verifier-Test',
  'verifier-check': 'Verifier-Check',
}

export interface ToolContext {
  role: Role
  ticketId?: string
  initiativeId?: string
  assignmentId: string
  threadId: string
  turnId: string
  callId: string
  tool: string
}

export type ReplayContext = Omit<ToolContext,'assignmentId'>
export interface SavedReply { value: unknown }

export type TurnStatus = 'completed' | 'failed' | 'interrupted'
export interface Completion {
  type: 'completed'
  threadId: string
  turnId: string
  assignmentId: string
  status: TurnStatus
  errorCode?: string
}
export interface TokenUsageBreakdown {
  totalTokens: number
  inputTokens?: number
  cachedInputTokens?: number
  cacheWriteInputTokens?: number
  outputTokens?: number
  reasoningOutputTokens?: number
}

export type SessionEvent = Completion
  | { type: 'started', threadId: string, turnId: string, assignmentId: string }
  | {
      type: 'usage'
      threadId: string
      turnId: string
      totalTokens: number
      totalUsage?: TokenUsageBreakdown
      lastUsage?: TokenUsageBreakdown
      modelContextWindow?: number | null
    }
  | { type: 'error', threadId: string, turnId: string, errorCode: string, willRetry: boolean }
  | { type: 'disconnected', threadId?: string }

export type SessionActivityKind =
  | 'lifecycle'
  | 'command'
  | 'file'
  | 'diff'
  | 'plan'
  | 'reasoning'
  | 'tool'
  | 'message'
  | 'error'

export type SessionActivityStatus = 'started' | 'running' | 'completed' | 'failed' | 'info'

export interface SessionActivity {
  kind: SessionActivityKind
  status: SessionActivityStatus
  summary: string
  summaryMode?: 'replace' | 'keep-existing'
  itemId?: string
  turnId?: string
  detail?: string
  detailMode?: 'replace' | 'append'
  timestamp: number
}

export interface SessionOptions extends ProcessOptions {
  role: Role
  ticketId?: string
  initiativeId?: string
  /** Set by the trusted isolated ticket launcher after its filesystem, process
   * and network boundaries are in force; never sourced from tool arguments. */
  externallySandboxed?: true
  tools?: ToolSpec[]
  /** The host validates the current Assignment and commits a durable, idempotent
   * result, keyed by threadId + turnId + callId, before returning. */
  onTool(context: ToolContext, args: ObjectValue): Promise<unknown>
  /** Read-only lookup for known, completed calls from an earlier connection. */
  onReplay?(context: ReplayContext, args: ObjectValue): Promise<SavedReply | undefined> | SavedReply | undefined
  /** Synchronous binding/receipt persistence before subsequent callbacks. */
  onEvent?(event: SessionEvent): void
  /** Non-persistent intermediate execution activity stream. */
  onActivity?(activity: SessionActivity): void
}
interface OpenThread {
  cwd: string
  model?: string
  instructions?: string
}
interface Binding {
  assignmentId: string
  turnId: string
  frozen: boolean
}
interface ToolReply {
  success: boolean
  contentItems: Array<{type: 'inputText', text: string}>
}
function reply(value: unknown, success: boolean): ToolReply {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return { success, contentItems: [{ type: 'inputText', text }] }
}

function asObject(value: unknown): ObjectValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : undefined
}
function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
function formatCommand(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || undefined
  }
  if (Array.isArray(value)) {
    const joined = value.filter((x): x is string => typeof x === 'string').join(' ').trim()
    return joined || undefined
  }
  return undefined
}
function summarizePaths(changes: unknown, singlePath?: unknown): string | undefined {
  if (Array.isArray(changes)) {
    const paths = changes
      .map((entry) => asText(asObject(entry)?.path))
      .filter((p): p is string => Boolean(p))
    if (paths.length > 0) {
      return paths.length <= 3 ? paths.join(', ') : `${paths.slice(0, 3).join(', ')} (+${paths.length - 3} more)`
    }
  }
  return asText(singlePath)
}
function formatFileChanges(changes: unknown): string | undefined {
  if (!Array.isArray(changes) || changes.length === 0) return undefined
  const lines: string[] = []
  for (const raw of changes) {
    const entry = asObject(raw)
    if (!entry) continue
    const path = asText(entry.path)
    if (!path) continue
    const kind = asText(entry.kind) ?? 'update'
    const diff = asText(entry.diff) ?? asText(entry.patch)
    lines.push(diff ? `${kind} ${path}\n${diff}` : `${kind} ${path}`)
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}
function formatPlanSteps(steps: unknown): string | undefined {
  if (!Array.isArray(steps) || steps.length === 0) return undefined
  const lines: string[] = []
  for (const raw of steps) {
    if (typeof raw === 'string' && raw.trim()) {
      lines.push(raw.trim())
      continue
    }
    const obj = asObject(raw)
    if (!obj) continue
    const step = asText(obj.step) ?? asText(obj.text) ?? asText(obj.title)
    if (!step) continue
    const status = asText(obj.status)
    lines.push(status ? `[${status}] ${step}` : step)
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}
function formatContentText(content: unknown): string | undefined {
  if (typeof content === 'string' && content.length > 0) return content
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const raw of content) {
    const obj = asObject(raw)
    const text = asText(obj?.text)
    if (text) parts.push(text)
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}
function formatTextList(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value
  if (!Array.isArray(value)) return undefined
  const parts = value.filter((x): x is string => typeof x === 'string' && x.length > 0)
  return parts.length > 0 ? parts.join('\n') : undefined
}
function normalizeItemCategory(itemType: string): SessionActivityKind {
  const lower = itemType.toLowerCase()
  if (lower === 'commandexecution' || lower === 'command_execution' || lower === 'localshellcall') return 'command'
  if (lower === 'filechange' || lower === 'file_change') return 'file'
  if (lower === 'dynamictoolcall' || lower === 'mcptoolcall' || lower === 'toolcall' || lower === 'functioncall' || lower === 'customtoolcall') return 'tool'
  if (lower === 'reasoning') return 'reasoning'
  if (lower === 'agentmessage' || lower === 'message') return 'message'
  if (lower === 'plan') return 'plan'
  return 'lifecycle'
}

/** Classify by protocol identifier. Never copy provider messages containing
 * credentials, request bodies, or project data into persistent event records. */
export function errorCode(value: unknown): string {
  if (!value || typeof value !== 'object') return 'unknown'
  const info = (value as ObjectValue).codexErrorInfo
  if (typeof info === 'string') return info
  if (info && typeof info === 'object') {
    const [name] = Object.keys(info)
    const details = (info as ObjectValue)[name] as ObjectValue | null
    const http = details?.httpStatusCode
    if (http === 401 || http === 403) return 'unauthorized'
    if (http === 429) return 'rateLimitExceeded'
    return name ?? 'unknown'
  }
  return 'unknown'
}

export class CodexSession {
  private rpc: StdioRpc
  private options: SessionOptions
  private tools: ToolSpec[]
  private binding?: Binding
  private opening = false
  private resumingThread?: string
  private starting?: Promise<{threadId: string, turnId: string}>
  private earlyEvents: Array<{method: string, params: ObjectValue}> = []
  private earlyActivities: SessionActivity[] = []
  private disconnected = false
  private completions = new Map<string, Completion>()
  private waiting = new Map<string, ReturnType<typeof Promise.withResolvers<Completion>>>()
  private calls = new Map<string, { signature: string, result: Promise<ToolReply> }>()
  threadId?: string
  model?: string
  initialized?: ObjectValue

  private constructor(options: SessionOptions) {
    if (!isRole(options.role)) throw new Error('Unknown session role: ' + String(options.role))
    if (options.externallySandboxed && !isTicketBoundRole(options.role)) {
      throw new Error('External sandbox requires an isolated Worker or verifier-test container')
    }
    if (isTicketBoundRole(options.role)) {
      if (!options.ticketId?.trim()) {
        throw new Error(ROLE_LABELS[options.role] + ' requires a Ticket binding')
      }
      if (options.initiativeId) {
        throw new Error(ROLE_LABELS[options.role] + ' cannot bind an Initiative')
      }
    } else if (options.role === 'design') {
      if (!options.initiativeId?.trim() || options.ticketId) {
        throw new Error('Design requires an Initiative binding')
      }
    } else {
      // Host-resident roles (`main`, `evaluator`, `researcher`, `verifier-check`) run on the
      // zero-shell host transport without a Ticket binding; `initiativeId` is optional.
      if (options.ticketId) {
        throw new Error(ROLE_LABELS[options.role] + ' must not bind a Ticket')
      }
    }
    this.options = options
    const allowed = roleTools[options.role]
    this.tools = options.tools ?? allowed
    if (this.tools.some(t => !allowed.some(a => a.name === t.name))) throw new Error('Tool unavailable to this role')
    this.rpc = new StdioRpc(options, {
      onRequest: (method, params) => this.serverRequest(method, params),
      onNotification: (method, params) => this.notification(method, params),
      onDisconnect: error => {
        this.disconnected = true
        for (const waiter of this.waiting.values()) waiter.reject(error)
        this.waiting.clear()
        this.options.onEvent?.({ type: 'disconnected', threadId: this.threadId })
      },
    })
  }

  static async connect(options: SessionOptions): Promise<CodexSession> {
    const session = new CodexSession(options)
    try {
      session.initialized = object(await session.rpc.request('initialize', {
        clientInfo: { name: 'codex-orchestration', title: 'Local ticket orchestrator', version: '0.1' },
        capabilities: { experimentalApi: true },
      }))
      // Host-resident sessions (`main`, `design`, `evaluator`, `researcher`, `verifier-check`)
      // verify the tested Codex App Server build before opening a thread with host-only dynamicTools.
      if (isHostOnlyRole(options.role)) {
        const agent = session.initialized.userAgent
        const version = typeof agent === 'string' ? /^codex-orchestration\/(\d+\.\d+\.\d+)(?:\s|$)/.exec(agent)?.[1] : undefined
        const tested = version === '0.171.0' || version === '0.172.0' || version === '0.179.0'
        if (!tested) throw new Error(ROLE_LABELS[options.role] + ' requires tested Codex App Server 0.171.0/0.172.0/0.179.0; found ' + (version ?? 'unidentified build'))
      }
      session.rpc.notify('initialized')
      return session
    } catch (error) {
      await session.close()
      throw error
    }
  }

  async startThread(params: OpenThread) { return this.openThread(params) }
  /** Pass the stored model (when known), rather than current role defaults. */
  async resumeThread(params: OpenThread & {threadId: string, active?: {turnId: string, assignmentId: string}}) {
    return this.openThread(params, params.threadId, params.active)
  }

  private async openThread(params: OpenThread, existing?: string, expectedActive?: {turnId: string, assignmentId: string}) {
    if (this.threadId || this.opening) throw new Error('One binding per connection')
    this.opening = true
    this.resumingThread = existing
    const hostOnly = isHostOnlyRole(this.options.role)
    try {
      const result = object(await this.rpc.request(existing ? 'thread/resume' : 'thread/start', {
        cwd: params.cwd, model: params.model, developerInstructions: params.instructions,
        approvalPolicy: 'never', sandbox: hostOnly ? 'read-only' : 'workspace-write',
        config: hostOnly ? {
          features: {shell_tool:false, unified_exec:false, view_image:false, goals:false,
            multi_agent:false, multi_agent_v2:false, image_generation:false, code_mode:false},
          web_search: 'disabled',
        } : {},
        ...(existing ? {threadId: existing} : { allowProviderModelFallback: false, ephemeral: false, historyMode: 'legacy',
          ...(hostOnly ? {environments: []} : {}),
          dynamicTools: this.tools.map(tool => ({ type: 'function', ...tool })) }),
      }))
      const thread = object(result.thread)
      const threadId = stringField(thread, 'id')
      if (existing && threadId !== existing) throw new Error('App Server resumed an unexpected thread')
      const turns: ObjectValue[] = Array.isArray(thread.turns) ? thread.turns.map(object) : []
      const active = turns.filter(turn => turn.status === 'inProgress')
      if (active.length || (thread.status && object(thread.status).type === 'active')) {
        if (!expectedActive || active.length !== 1 || active[0].id !== expectedActive.turnId)
          throw new Error('Existing turn is still active; reconcile before resume')
        this.binding = {...expectedActive, frozen: false}
      }
      this.threadId = threadId
      this.model = typeof result.model === 'string' ? result.model : undefined
      for (const event of this.earlyEvents.splice(0)) this.processEvent(event.method, event.params)
      for (const activity of this.earlyActivities.splice(0)) this.emitActivity(activity)
      return { threadId, model: this.model }
    } finally {
      this.opening = false
      this.resumingThread = undefined
      this.earlyEvents = []
      this.earlyActivities = []
    }
  }

  async readThread(threadId = this.threadId, includeTurns = true): Promise<ObjectValue> {
    if (!threadId || this.threadId && threadId !== this.threadId) throw new Error('Invalid thread binding')
    const result = object(await this.rpc.request('thread/read', {threadId, includeTurns}))
    if (stringField(result.thread, 'id') !== threadId) throw new Error('Unexpected thread history')
    return object(result.thread)
  }

  startTurn(input: {assignmentId: string, text: string, inputId?: string}): Promise<{threadId: string, turnId: string}> {
    if (!this.threadId || this.starting || this.binding || this.disconnected || !input.assignmentId)
      return Promise.reject(new Error('Session unavailable for a new turn'))
    const threadId = this.threadId
    const starting = this.rpc.request('turn/start', { threadId, clientUserMessageId: input.inputId,
      ...(this.options.externallySandboxed ? { sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' } } : {}),
      input: [{ type: 'text', text: input.text, text_elements: [] }] })
      .then(value => {
        const turnId = stringField(object(value).turn, 'id')
        this.binding = { assignmentId: input.assignmentId, turnId, frozen: false }
        this.options.onEvent?.({type: 'started', threadId, turnId, assignmentId: input.assignmentId})
        for (const event of this.earlyEvents.splice(0)) this.processEvent(event.method, event.params)
        for (const activity of this.earlyActivities.splice(0)) this.emitActivity(activity)
        return { threadId, turnId }
      }).finally(() => {
        this.earlyEvents = []
        this.earlyActivities = []
        this.starting = undefined
      })
    this.starting = starting
    return starting
  }

  async interrupt() {
    if (this.starting) await this.starting
    if (!this.binding) return
    this.binding.frozen = true
    const turnId = this.binding.turnId
    await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId })
    return {threadId: this.threadId!, turnId}
  }

  waitForCompletion(turnId: string): Promise<Completion> {
    const completed = this.completions.get(turnId)
    if (completed) return Promise.resolve(completed)
    if (this.disconnected) return Promise.reject(new ConnectionLost('Reconcile the interrupted connection'))
    if (this.binding?.turnId !== turnId) return Promise.reject(new Error('Turn not bound to this session'))
    let waiting = this.waiting.get(turnId)
    if (!waiting) {
      waiting = Promise.withResolvers<Completion>()
      this.waiting.set(turnId, waiting)
    }
    return waiting.promise
  }

  private notification(method: string, params: ObjectValue) {
    const expectedThread = this.threadId ?? this.resumingThread
    if (!expectedThread || params.threadId !== expectedThread) return
    if (['turn/completed', 'thread/tokenUsage/updated', 'error'].includes(method)) {
      if (this.opening || (this.starting && !this.binding)) {
        if (this.earlyEvents.length >= 1024) throw new Error('Excessive messages before turn acknowledgment')
        this.earlyEvents.push({method, params})
      } else this.processEvent(method, params)
      return
    }
    if (!this.options.onActivity) return
    let activity: SessionActivity | undefined
    try {
      activity = this.parseActivity(method, params)
    } catch {
      return
    }
    if (!activity) return
    if (this.opening || (this.starting && !this.binding)) {
      if (this.earlyActivities.length >= 1024) this.earlyActivities.shift()
      this.earlyActivities.push(activity)
    } else {
      this.emitActivity(activity)
    }
  }

  private emitActivity(activity: SessionActivity) {
    try {
      this.options.onActivity?.(activity)
    } catch {
      // Activity notifications are non-persistent and must never disrupt the RPC connection.
    }
  }

  private parseActivity(method: string, params: ObjectValue): SessionActivity | undefined {
    const timestamp = Date.now()
    const turnId = asText(params.turnId) ?? this.binding?.turnId

    if (method === 'item/started' || method === 'item/completed') {
      const item = asObject(params.item)
      const itemType = asText(item?.type)
      if (!item || !itemType) return undefined
      const itemId = asText(item.id) ?? asText(params.itemId)
      const kind = normalizeItemCategory(itemType)
      const completed = method === 'item/completed'
      const rawStatus = asText(item.status)?.toLowerCase()
      const exitCode = typeof item.exitCode === 'number' && Number.isSafeInteger(item.exitCode) ? item.exitCode : undefined
      const failed = completed && (rawStatus === 'failed' || rawStatus === 'declined' || rawStatus === 'error' || (exitCode !== undefined && exitCode !== 0))
      const status: SessionActivityStatus = !completed ? 'started' : failed ? 'failed' : 'completed'

      if (kind === 'command') {
        const cmd = formatCommand(item.command ?? item.cmd)
        const summary = !completed
          ? (cmd ? `Run command: ${cmd}` : 'Running command')
          : (failed ? 'Command failed' : 'Command completed') + (cmd ? `: ${cmd}` : '') + (exitCode !== undefined ? ` (exit ${exitCode})` : '')
        const detail = completed
          ? (asText(item.aggregatedOutput) ?? asText(item.output) ?? asText(item.stderr) ?? asText(item.stdout))
          : undefined
        return { kind, status, summary, itemId, turnId, ...(detail ? { detail, detailMode: 'replace' as const } : {}), timestamp }
      }
      if (kind === 'file') {
        const paths = summarizePaths(item.changes, item.path)
        const summary = !completed
          ? (paths ? `Edit files: ${paths}` : 'Editing files')
          : (failed ? 'File edit failed' : 'Updated files') + (paths ? `: ${paths}` : '')
        const detail = completed
          ? (formatFileChanges(item.changes) ?? asText(item.diff) ?? asText(item.patch))
          : undefined
        return { kind, status, summary, itemId, turnId, ...(detail ? { detail, detailMode: 'replace' as const } : {}), timestamp }
      }
      if (kind === 'tool') {
        const toolName = asText(item.tool) ?? asText(item.name)
        const summary = !completed
          ? (toolName ? `Call tool: ${toolName}` : 'Calling tool')
          : (failed ? 'Tool failed' : 'Tool completed') + (toolName ? `: ${toolName}` : '')
        return { kind, status, summary, itemId, turnId, timestamp }
      }
      if (kind === 'reasoning') {
        const summary = completed ? 'Reasoning completed' : 'Thinking'
        const detail = completed ? (formatTextList(item.summary) ?? asText(item.text)) : undefined
        return { kind, status, summary, itemId, turnId, ...(detail ? { detail, detailMode: 'replace' as const } : {}), timestamp }
      }
      if (kind === 'message') {
        const summary = completed ? 'Response completed' : 'Drafting response'
        const detail = completed ? (asText(item.text) ?? formatContentText(item.content)) : undefined
        return { kind, status, summary, itemId, turnId, ...(detail ? { detail, detailMode: 'replace' as const } : {}), timestamp }
      }
      if (kind === 'plan') {
        const summary = completed ? 'Plan updated' : 'Planning steps'
        const detail = completed ? (asText(item.text) ?? formatPlanSteps(item.steps)) : undefined
        return { kind, status, summary, itemId, turnId, ...(detail ? { detail, detailMode: 'replace' as const } : {}), timestamp }
      }
      const summary = `${!completed ? 'Started' : failed ? 'Failed' : 'Completed'} ${itemType}`
      return { kind, status, summary, itemId, turnId, timestamp }
    }

    if (method === 'item/commandExecution/outputDelta') {
      const delta = asText(params.delta) ?? asText(params.output) ?? asText(params.text)
      if (!delta) return undefined
      const itemId = asText(params.itemId) ?? asText(asObject(params.item)?.id)
      return {
        kind: 'command',
        status: 'running',
        summary: 'Command output',
        summaryMode: 'keep-existing',
        itemId,
        turnId,
        detail: delta,
        detailMode: 'append',
        timestamp,
      }
    }

    if (method === 'item/fileChange/patchUpdated') {
      const patch = asText(params.patch) ?? asText(params.delta) ?? asText(params.diff) ?? formatFileChanges(params.changes)
      if (!patch) return undefined
      const itemId = asText(params.itemId) ?? asText(asObject(params.item)?.id)
      const path = asText(params.path)
      return {
        kind: 'file',
        status: 'running',
        summary: path ? `Edit files: ${path}` : 'File patch updated',
        summaryMode: 'keep-existing',
        itemId,
        turnId,
        detail: patch,
        detailMode: 'append',
        timestamp,
      }
    }

    if (method === 'turn/diff/updated') {
      const diff = asText(params.diff) ?? asText(params.delta)
      if (!diff) return undefined
      const itemId = asText(params.itemId) ?? (turnId ? `diff:${turnId}` : undefined)
      return {
        kind: 'diff',
        status: 'info',
        summary: 'Workspace diff updated',
        itemId,
        turnId,
        detail: diff,
        detailMode: 'replace',
        timestamp,
      }
    }

    if (method === 'turn/plan/updated') {
      const explanation = asText(params.explanation)
      const steps = formatPlanSteps(params.plan ?? params.steps)
      if (!explanation && !steps) return undefined
      const itemId = asText(params.itemId) ?? (turnId ? `plan:${turnId}` : undefined)
      const detail = [explanation, steps].filter(Boolean).join('\n')
      return {
        kind: 'plan',
        status: 'info',
        summary: explanation ? `Plan: ${explanation}` : 'Plan updated',
        itemId,
        turnId,
        ...(detail ? { detail, detailMode: 'replace' as const } : {}),
        timestamp,
      }
    }

    if (method === 'item/reasoning/summaryTextDelta') {
      const delta = asText(params.delta) ?? asText(params.text)
      if (!delta) return undefined
      const itemId = asText(params.itemId) ?? asText(asObject(params.item)?.id)
      return {
        kind: 'reasoning',
        status: 'running',
        summary: 'Thinking',
        summaryMode: 'keep-existing',
        itemId,
        turnId,
        detail: delta,
        detailMode: 'append',
        timestamp,
      }
    }

    return undefined
  }

  private processEvent(method: string, params: ObjectValue) {
    const threadId = this.threadId!
    if (method === 'turn/completed') {
      const turn = object(params.turn)
      const turnId = stringField(turn, 'id')
      if (!this.binding || turnId !== this.binding.turnId) return
      const { assignmentId } = this.binding
      const status = turn.status
      if (status !== 'completed' && status !== 'failed' && status !== 'interrupted') throw new Error('Unknown turn terminal state')
      const event: Completion = { type: 'completed', threadId, turnId, assignmentId, status,
        ...(turn.error ? {errorCode: errorCode(turn.error)} : {}) }
      this.binding = undefined
      this.completions.set(turnId, event)
      if (this.completions.size > 64) this.completions.delete(this.completions.keys().next().value!)
      this.options.onEvent?.(event)
      this.waiting.get(turnId)?.resolve(event)
      this.waiting.delete(turnId)
      return
    }
    const turnId = stringField(params, 'turnId')
    if (method === 'thread/tokenUsage/updated') {
      const tokenUsage = object(params.tokenUsage)
      const parseBreakdown = (raw: unknown): TokenUsageBreakdown | undefined => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
        const o = raw as ObjectValue
        const totalTokens = o.totalTokens
        if (typeof totalTokens !== 'number' || !Number.isSafeInteger(totalTokens) || totalTokens < 0) return undefined
        const optInt = (v: unknown): number | undefined =>
          typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined
        const inputTokens = optInt(o.inputTokens)
        const cachedInputTokens = optInt(o.cachedInputTokens)
        const cacheWriteInputTokens = optInt(o.cacheWriteInputTokens)
        const outputTokens = optInt(o.outputTokens)
        const reasoningOutputTokens = optInt(o.reasoningOutputTokens)
        return {
          totalTokens,
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
          ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
        }
      }
      const totalUsage = parseBreakdown(tokenUsage.total)
      const lastUsage = parseBreakdown(tokenUsage.last)
      const modelContextWindow =
        typeof tokenUsage.modelContextWindow === 'number' && Number.isSafeInteger(tokenUsage.modelContextWindow)
          ? tokenUsage.modelContextWindow
          : null
      if (totalUsage) {
        this.options.onEvent?.({
          type: 'usage',
          threadId,
          turnId,
          totalTokens: totalUsage.totalTokens,
          totalUsage,
          ...(lastUsage ? { lastUsage } : {}),
          ...(modelContextWindow !== null ? { modelContextWindow } : {}),
        })
      }
    } else if (this.binding?.turnId === turnId) {
      this.options.onEvent?.({ type: 'error', threadId, turnId, errorCode: errorCode(params.error), willRetry: params.willRetry === true })
    }
  }

  private async serverRequest(method: string, params: ObjectValue): Promise<ToolReply> {
    if (method !== 'item/tool/call') throw new Error('Unsupported request')
    if (params.namespace != null || !this.threadId || params.threadId !== this.threadId)
      return reply('Invalid tool binding', false)
    const turnId = stringField(params, 'turnId')
    const callId = stringField(params, 'callId')
    const tool = stringField(params, 'tool')
    if (!this.tools.some(t => t.name === tool)) return reply('Unavailable role tool', false)
    if (this.starting) await this.starting
    const args = object(params.arguments)
    const key = JSON.stringify([turnId, callId])
    const signature = JSON.stringify([tool, args])
    const previous = this.calls.get(key)
    if (previous) return previous.signature === signature ? previous.result : reply('Conflicting repeated tool call', false)
    const identity: ReplayContext = { role: this.options.role, ticketId: this.options.ticketId,
      ...(this.options.initiativeId !== undefined ? { initiativeId: this.options.initiativeId } : {}),
      threadId: this.threadId, turnId, callId, tool }
    if (this.disconnected || !this.binding || this.binding.turnId !== turnId || this.binding.frozen) {
      const previous = await this.options.onReplay?.(identity,args)
      return previous ? reply(previous.value,true) : reply('Stale or paused assignment', false)
    }
    const ctx: ToolContext = { ...identity, assignmentId: this.binding.assignmentId }
    const result = Promise.resolve().then(() => this.options.onTool(ctx, args)).then(value => reply(value, true),
      () => reply('Host rejected the tool call; consult the ticket status.', false))
    this.calls.set(key, {signature, result})
    // Durable receipts live in the host store. Bound this short-term replay cache.
    if (this.calls.size > 1024) this.calls.delete(this.calls.keys().next().value!)
    return result
  }

  close() { return this.rpc.close() }
}
