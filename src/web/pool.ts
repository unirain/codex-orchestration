import { sanitizeSummary } from '../host/activity.ts'
import {
  ConfigWriteError,
  discoverBindings,
  inspectWritableBindingTarget,
  instanceDir,
  removeBinding,
  saveBinding,
  type Config,
  type ConfigWarning,
  type DiscoveredBinding,
} from '../host/config.ts'
import { connectHost, connectOrStartHost, stopEndpoint, type LaunchOptions } from '../host/launch.ts'
import { connect, HostRejection, invoke, type Endpoint } from '../host/server.ts'
import { computeCodeStamp } from '../host/version.ts'

export type RepoState = 'stopped' | 'starting' | 'connected' | 'legacy' | 'error'

export interface RepoCapabilities {
  workbenchView: boolean
  activity: boolean
  changes: boolean
  review: boolean
  retry: boolean
  grantCheck: boolean
  initiatives: boolean
}

export interface RepoSummary {
  repoKey: string
  repository: string
  state: RepoState
  defaultSelected: boolean
  legacy: boolean
  capabilities: RepoCapabilities
  instanceId: string | null
  remoteWrites: boolean
  githubAccount: string | null
  runningTickets: number
  activeInitiatives: number
  attentionCount: number
  faultCount: number
  staleCode?: boolean
  lastError?: string
  legacyReason?: string
}

export class GatewayError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: Record<string, unknown>

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export interface SseClientState {
  id: string
  focusRepoKey?: string
  afterSeq: Map<string, number>
  afterChat: Map<string, number>
  lastViewDigest: Map<string, string>
  lastInitiativesDigest: Map<string, string>
  send: (event: string, data: unknown, id?: string) => void
}

export interface RepoPoolOptions {
  configPath?: string
  autoStartDefault?: boolean
  keepDaemons?: boolean
  autoRestartStale?: boolean
  codeStamp?: () => string
  activePollMs?: number
  idlePollMs?: number
  launchOptions?: LaunchOptions
}

const FULL_CAPABILITIES: RepoCapabilities = {
  workbenchView: true,
  activity: true,
  changes: true,
  review: true,
  retry: true,
  grantCheck: true,
  initiatives: true,
}

const PHASE_A_CAPABILITIES: RepoCapabilities = {
  workbenchView: true,
  activity: true,
  changes: true,
  review: true,
  retry: true,
  grantCheck: true,
  initiatives: false,
}

const LEGACY_CAPABILITIES: RepoCapabilities = {
  workbenchView: false,
  activity: false,
  changes: false,
  review: false,
  retry: false,
  grantCheck: false,
  initiatives: false,
}

const WORKBENCH_ONLY_ACTIONS = new Set([
  'workbench-view',
  'workbench-activity',
  'ticket-changes',
  'review-submit',
  'retry',
  'grant-check',
])

const INITIATIVE_ACTIONS = new Set([
  'initiatives-list',
  'initiative-show',
  'initiative-message',
  'initiative-approve',
  'initiative-spawn',
  'initiative-archive',
])

interface RepoEntry {
  repoKey: string
  repository: string
  configFile: string
  config: Config
  defaultSelected: boolean
  state: RepoState
  legacy: boolean
  capabilities: RepoCapabilities
  endpoint?: Endpoint
  instanceId: string | null
  remoteWrites: boolean
  githubAccount: string | null
  runningTickets: number
  activeInitiatives: number
  attentionCount: number
  faultCount: number
  staleCode: boolean
  lastError?: string
  legacyReason?: string
  lastPolledAt: number
  polling?: Promise<void>
  activating?: Promise<RepoSummary>
}

function isUnknownHostCommand(message: string): boolean {
  return /unknown command|unknown operation/i.test(message)
}

function mapHostRejection(message: string): GatewayError {
  if (/INVALID_PLAN_APPROVAL_TARGET/i.test(message)) {
    return new GatewayError(400, 'INVALID_PLAN_APPROVAL_TARGET', message)
  }
  if (/DOC_HASH_MISMATCH/i.test(message)) {
    const match = /current\s+([a-f0-9]{64})/i.exec(message)
    return new GatewayError(
      409,
      'DOC_HASH_MISMATCH',
      message,
      match ? { currentSha256: match[1] } : undefined,
    )
  }
  if (/APPROVAL_REQUIRED/i.test(message)) return new GatewayError(409, 'APPROVAL_REQUIRED', message)
  if (/APPROVAL_STALE/i.test(message)) return new GatewayError(409, 'APPROVAL_STALE', message)
  if (/INITIATIVE_ARCHIVED|archived initiative/i.test(message)) {
    return new GatewayError(409, 'INITIATIVE_ARCHIVED', message)
  }
  if (/IDEMPOTENCY_CONFLICT|idempotency key conflict|同一发送标识|发送标识对应的消息不同/i.test(message)) {
    return new GatewayError(409, 'IDEMPOTENCY_CONFLICT', message)
  }
  if (/unknown initiative/i.test(message)) return new GatewayError(404, 'INITIATIVE_NOT_FOUND', message)
  if (/unknown trace/i.test(message)) return new GatewayError(404, 'TRACE_NOT_FOUND', message)
  if (/document not found|ENOENT/i.test(message)) return new GatewayError(404, 'DOC_NOT_FOUND', message)
  if (/illegal initiative stage transition|unknown initiative stage|non-execution initiative stages|INVALID_STAGE/i.test(message)) {
    return new GatewayError(400, 'INVALID_STAGE', message)
  }
  if (/ticket ended/i.test(message)) return new GatewayError(400, 'TICKET_ENDED', message)
  if (/unknown ticket/i.test(message)) return new GatewayError(404, 'TICKET_NOT_FOUND', message)
  if (/reconciling recovery|host_recovery/i.test(message)) {
    return new GatewayError(409, 'RECOVERY_IN_PROGRESS', message)
  }
  if (/not eligible for retry/i.test(message)) return new GatewayError(400, 'NOT_RETRYABLE', message)
  if (/repository mismatch|does not match bound host/i.test(message)) {
    return new GatewayError(400, 'REPO_MISMATCH', message)
  }
  return new GatewayError(400, 'BAD_REQUEST', message)
}

function sanitizeMessage(msg: unknown, config?: Config): string {
  const raw = msg instanceof Error ? msg.message : String(msg)
  const secrets = config ? [process.env[config.modelKeyEnv] ?? ''].filter(Boolean) : []
  return sanitizeSummary(raw, secrets)
}

export class RepoPool {
  private readonly options: RepoPoolOptions
  private readonly keepDaemons: boolean
  private readonly autoRestartStale: boolean
  private readonly entries = new Map<string, RepoEntry>()
  private readonly orderedKeys: string[] = []
  private readonly clients = new Map<string, SseClientState>()
  private configWarnings: ConfigWarning[] = []
  private cachedCodeStamp: { value: string; checkedAt: number } | null = null
  private pollTimer?: NodeJS.Timeout
  private closed = false

  constructor(options: RepoPoolOptions = {}) {
    this.options = options
    this.keepDaemons = Boolean(options.keepDaemons)
    this.autoRestartStale = options.autoRestartStale ?? !this.keepDaemons
  }

  private getCurrentCodeStamp(force = false): string {
    if (this.options.codeStamp) return this.options.codeStamp()
    const now = Date.now()
    if (!force && this.cachedCodeStamp && now - this.cachedCodeStamp.checkedAt < 5_000) {
      return this.cachedCodeStamp.value
    }
    const value = computeCodeStamp()
    this.cachedCodeStamp = { value, checkedAt: now }
    return value
  }

  private effectiveLaunchOptions(): LaunchOptions {
    const base = this.options.launchOptions ?? {}
    if (this.keepDaemons || base.parentPid !== undefined) return base
    return { ...base, parentPid: process.pid }
  }

  private toSummary(entry: RepoEntry): RepoSummary {
    return {
      repoKey: entry.repoKey,
      repository: entry.repository,
      state: entry.state,
      defaultSelected: entry.defaultSelected,
      legacy: entry.legacy,
      capabilities: { ...entry.capabilities },
      instanceId: entry.instanceId,
      remoteWrites: entry.remoteWrites,
      githubAccount: entry.githubAccount,
      runningTickets: entry.runningTickets,
      activeInitiatives: entry.activeInitiatives,
      attentionCount: entry.attentionCount,
      faultCount: entry.faultCount,
      ...(entry.staleCode ? { staleCode: true } : {}),
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
      ...(entry.legacyReason ? { legacyReason: entry.legacyReason } : {}),
    }
  }

  listRepos(): {
    repos: RepoSummary[]
    configWarnings: ConfigWarning[]
    canManageBindings: boolean
    manageDisabledReason?: string
  } {
    const writable = inspectWritableBindingTarget(this.options.configPath)
    return {
      repos: this.orderedKeys.map((k) => this.toSummary(this.entries.get(k)!)),
      configWarnings: this.configWarnings.map((w) => ({ ...w })),
      canManageBindings: writable.writable,
      ...(writable.reason ? { manageDisabledReason: writable.reason } : {}),
    }
  }

  getExistingConfigs(): Config[] {
    return this.orderedKeys.map((k) => this.entries.get(k)!.config)
  }

  getConfigPath(): string | undefined {
    return this.options.configPath
  }

  private emitReposSnapshot() {
    const snapshot = this.listRepos()
    for (const client of this.clients.values()) {
      client.send('repos.snapshot', snapshot)
    }
  }

  private mapConfigWriteError(err: unknown): GatewayError {
    if (err instanceof GatewayError) return err
    if (err instanceof ConfigWriteError) {
      if (err.code === 'REPO_ALREADY_EXISTS' || err.code === 'CONFIG_READONLY') {
        return new GatewayError(409, err.code, err.message)
      }
      if (err.code === 'CONFIG_UNTRUSTED') {
        return new GatewayError(403, err.code, err.message)
      }
      if (err.code === 'NOT_FOUND') {
        return new GatewayError(404, 'REPO_NOT_FOUND', err.message)
      }
      return new GatewayError(400, err.code, err.message)
    }
    return new GatewayError(500, 'INTERNAL_ERROR', sanitizeMessage(err))
  }

  async addRepo(input: Config): Promise<{
    repo: RepoSummary
    repos: RepoSummary[]
    configWarnings: ConfigWarning[]
    canManageBindings: boolean
  }> {
    let saved: { binding: DiscoveredBinding; warnings: ConfigWarning[] }
    try {
      saved = saveBinding(input, this.options.configPath)
    } catch (err) {
      throw this.mapConfigWriteError(err)
    }

    this.configWarnings = saved.warnings.map((w) => ({
      path: w.path,
      reason: sanitizeMessage(w.reason),
    }))

    const binding: DiscoveredBinding = {
      ...saved.binding,
      defaultSelected: this.orderedKeys.length === 0,
    }
    const entry = this.createEntry(binding)
    this.entries.set(binding.repoKey, entry)
    this.orderedKeys.push(binding.repoKey)

    try {
      const endpoint = await connectHost(entry.config)
      if (endpoint) {
        await this.attachEndpoint(entry, endpoint)
      }
    } catch (err) {
      entry.state = 'error'
      entry.lastError = sanitizeMessage(err, entry.config)
    }

    this.emitReposSnapshot()
    const snapshot = this.listRepos()
    return {
      repo: this.toSummary(entry),
      repos: snapshot.repos,
      configWarnings: snapshot.configWarnings,
      canManageBindings: snapshot.canManageBindings,
    }
  }

  async removeRepo(
    repoKey: string,
    confirmRepository: string,
  ): Promise<{
    removed: string
    repos: RepoSummary[]
    configWarnings: ConfigWarning[]
    canManageBindings: boolean
  }> {
    const entry = this.requireEntry(repoKey)
    if (confirmRepository !== entry.repository) {
      throw new GatewayError(
        400,
        'BAD_REQUEST',
        '移除确认必须与目标仓库名称完全一致',
      )
    }

    try {
      removeBinding(entry.configFile, this.options.configPath)
    } catch (err) {
      throw this.mapConfigWriteError(err)
    }

    this.entries.delete(repoKey)
    const idx = this.orderedKeys.indexOf(repoKey)
    if (idx >= 0) this.orderedKeys.splice(idx, 1)
    if (entry.defaultSelected && this.orderedKeys.length > 0) {
      const first = this.entries.get(this.orderedKeys[0])
      if (first) first.defaultSelected = true
    }

    for (const client of this.clients.values()) {
      client.afterSeq.delete(repoKey)
      client.afterChat.delete(repoKey)
      client.lastViewDigest.delete(repoKey)
      client.lastInitiativesDigest.delete(repoKey)
    }

    const refreshed = discoverBindings(this.options.configPath)
    this.configWarnings = refreshed.warnings.map((w) => ({
      path: w.path,
      reason: sanitizeMessage(w.reason),
    }))

    this.emitReposSnapshot()
    const snapshot = this.listRepos()
    return {
      removed: entry.repository,
      repos: snapshot.repos,
      configWarnings: snapshot.configWarnings,
      canManageBindings: snapshot.canManageBindings,
    }
  }

  getSummary(repoKey: string): RepoSummary {
    const entry = this.requireEntry(repoKey)
    return this.toSummary(entry)
  }

  requireEntry(repoKey: string): RepoEntry {
    const entry = this.entries.get(repoKey)
    if (!entry) throw new GatewayError(404, 'REPO_NOT_FOUND', `Unknown repository key: ${repoKey}`)
    return entry
  }

  assertRepositoryMatch(repoKey: string, bodyRepository: unknown): RepoEntry {
    const entry = this.requireEntry(repoKey)
    if (typeof bodyRepository !== 'string' || bodyRepository !== entry.repository) {
      throw new GatewayError(
        400,
        'REPO_MISMATCH',
        `Payload repository does not match target "${entry.repository}"`,
      )
    }
    return entry
  }

  async initialize(): Promise<void> {
    const discovered = discoverBindings(this.options.configPath)
    this.configWarnings = discovered.warnings.map((w) => ({
      path: w.path,
      reason: sanitizeMessage(w.reason),
    }))
    this.entries.clear()
    this.orderedKeys.length = 0

    for (const b of discovered.bindings) {
      const entry = this.createEntry(b)
      this.entries.set(b.repoKey, entry)
      this.orderedKeys.push(b.repoKey)
    }

    // Probe all already-running hosts concurrently; leave non-running ones stopped.
    await Promise.all(
      this.orderedKeys.map(async (repoKey) => {
        const entry = this.entries.get(repoKey)!
        try {
          const endpoint = await connectHost(entry.config)
          if (endpoint) {
            await this.attachEndpoint(entry, endpoint)
          }
        } catch (err) {
          entry.state = 'error'
          entry.lastError = sanitizeMessage(err, entry.config)
        }
      }),
    )

    // Only auto-start the defaultSelected repository if it is not running yet.
    if (this.options.autoStartDefault !== false) {
      const def = this.orderedKeys.map((k) => this.entries.get(k)!).find((e) => e.defaultSelected)
      if (def && def.state === 'stopped') {
        await this.activate(def.repoKey).catch(() => {
          /* failure already recorded as state='error' */
        })
      }
    }
  }

  private createEntry(b: DiscoveredBinding): RepoEntry {
    return {
      repoKey: b.repoKey,
      repository: b.config.repository,
      configFile: b.configFile,
      config: b.config,
      defaultSelected: b.defaultSelected,
      state: 'stopped',
      legacy: false,
      capabilities: { ...LEGACY_CAPABILITIES },
      instanceId: null,
      remoteWrites: false,
      githubAccount: b.config.github?.account ?? null,
      runningTickets: 0,
      activeInitiatives: 0,
      attentionCount: 0,
      faultCount: 0,
      staleCode: false,
      lastPolledAt: 0,
    }
  }

  private emitRepoState(entry: RepoEntry) {
    const summary = this.toSummary(entry)
    for (const client of this.clients.values()) {
      client.send('repo.state', summary)
    }
  }

  private isViewBusy(view: Record<string, unknown>): boolean {
    const tickets = Array.isArray(view.tickets) ? (view.tickets as Array<Record<string, unknown>>) : []
    if (tickets.some((t) => t.status === 'running' || t.status === 'queued')) return true
    const inits = Array.isArray(view.activeInitiatives)
      ? (view.activeInitiatives as Array<Record<string, unknown>>)
      : []
    if (inits.some((i) => i.running === true)) return true
    return false
  }

  private async attachEndpoint(
    entry: RepoEntry,
    endpoint: Endpoint,
    allowAutoRestart = true,
  ): Promise<void> {
    entry.endpoint = endpoint
    try {
      const view = await invoke(endpoint, 'workbench-view', {})
      const expectedStamp = this.getCurrentCodeStamp(true)
      const remoteStamp = typeof view.codeStamp === 'string' && view.codeStamp ? view.codeStamp : null
      const isStale = remoteStamp !== expectedStamp
      if (isStale && allowAutoRestart && this.autoRestartStale && !this.isViewBusy(view)) {
        const stopped = await stopEndpoint(instanceDir(entry.config), entry.repository, endpoint, 3_000)
        if (stopped) {
          const freshEndpoint = await connectOrStartHost(
            entry.config,
            entry.configFile,
            this.effectiveLaunchOptions(),
          )
          await this.attachEndpoint(entry, freshEndpoint, false)
          return
        }
      }
      this.applyWorkbenchView(entry, view, expectedStamp)
      entry.state = 'connected'
      entry.legacy = false
      let supportsInitiatives = true
      try {
        await invoke(endpoint, 'initiatives-list', {})
      } catch (probeErr) {
        if (probeErr instanceof HostRejection && isUnknownHostCommand(probeErr.message)) {
          supportsInitiatives = false
        }
      }
      entry.capabilities = supportsInitiatives ? { ...FULL_CAPABILITIES } : { ...PHASE_A_CAPABILITIES }
      entry.lastError = undefined
      entry.legacyReason = undefined
    } catch (err) {
      if (err instanceof HostRejection && isUnknownHostCommand(err.message)) {
        const legacyView = await this.fetchLegacyView(entry, endpoint)
        this.applyLegacyView(entry, legacyView)
        entry.state = 'legacy'
        entry.legacy = true
        entry.staleCode = false
        entry.capabilities = { ...LEGACY_CAPABILITIES }
        entry.lastError = undefined
        entry.legacyReason = 'Host does not support Phase A workbench commands'
        return
      }
      throw err
    }
  }

  private applyWorkbenchView(
    entry: RepoEntry,
    view: Record<string, unknown>,
    expectedStamp?: string,
  ) {
    const prevInstance = entry.instanceId
    const nextInstance = typeof view.instanceId === 'string' ? view.instanceId : null
    if (prevInstance && nextInstance && prevInstance !== nextInstance) {
      for (const client of this.clients.values()) {
        client.afterSeq.set(entry.repoKey, 0)
        client.send('instance.reset', {
          repoKey: entry.repoKey,
          repository: entry.repository,
          previousInstanceId: prevInstance,
          instanceId: nextInstance,
          reason: 'host_restarted',
        })
      }
    }
    entry.instanceId = nextInstance
    entry.remoteWrites = Boolean(view.remoteWrites)
    entry.githubAccount =
      typeof view.githubAccount === 'string' ? view.githubAccount : (entry.config.github?.account ?? null)
    const tickets = Array.isArray(view.tickets) ? (view.tickets as Array<Record<string, unknown>>) : []
    entry.runningTickets = tickets.filter((t) => t.status === 'running' || t.status === 'queued').length
    entry.activeInitiatives = Array.isArray(view.activeInitiatives) ? view.activeInitiatives.length : 0
    entry.attentionCount = tickets.filter((t) => Boolean(t.question)).length
    entry.faultCount = Array.isArray(view.faults) ? view.faults.length : 0
    const currentStamp = expectedStamp ?? this.getCurrentCodeStamp(false)
    const remoteStamp = typeof view.codeStamp === 'string' && view.codeStamp ? view.codeStamp : null
    const nextStale = !entry.legacy && remoteStamp !== currentStamp
    if (nextStale !== entry.staleCode) {
      entry.staleCode = nextStale
      if (entry.state === 'connected') this.emitRepoState(entry)
    }
  }

  private applyLegacyView(entry: RepoEntry, view: Record<string, unknown>) {
    entry.instanceId = null
    entry.remoteWrites = Boolean(view.remoteWrites)
    const tickets = Array.isArray(view.tickets) ? (view.tickets as Array<Record<string, unknown>>) : []
    entry.runningTickets = tickets.filter((t) => t.status === 'running' || t.status === 'queued').length
    entry.activeInitiatives = 0
    entry.attentionCount = tickets.filter((t) => Boolean(t.question)).length
    entry.faultCount = Array.isArray(view.faults) ? view.faults.length : 0
  }

  private async fetchLegacyView(entry: RepoEntry, endpoint: Endpoint): Promise<Record<string, unknown>> {
    const [chatView, statusView] = await Promise.all([
      invoke(endpoint, 'chat-view', {}),
      invoke(endpoint, 'status', {}),
    ])
    const chatTickets = Array.isArray(chatView.tickets) ? chatView.tickets : []
    const statusTickets = Array.isArray(statusView.tickets) ? statusView.tickets : []
    const statusMap = new Map<string, Record<string, unknown>>(
      statusTickets.map((t: Record<string, unknown>) => [String(t.id), t]),
    )
    const secrets = [process.env[entry.config.modelKeyEnv] ?? ''].filter(Boolean)
    const faults = Array.isArray(chatView.faults)
      ? chatView.faults.map((f: Record<string, unknown>) => ({
          owner: String(f.owner ?? ''),
          message: sanitizeSummary(String(f.message ?? ''), secrets),
        }))
      : []

    const tickets = chatTickets.map((t: Record<string, unknown>) => {
      const id = String(t.id)
      const st = statusMap.get(id)
      return {
        id,
        title: String(t.title ?? st?.title ?? id),
        status: String(t.status ?? st?.status ?? 'queued'),
        stage: { stage: 'working' },
        canRetry: false,
        ...(t.pauseCause ? { pauseCause: t.pauseCause } : {}),
        ...(t.attention ? { attention: t.attention } : {}),
        ...(t.question ? { question: t.question } : {}),
        initiativeId: null,
        deniedTargets: [],
        tests: [],
        pulls: [],
        deliveries: [],
        tokens: 0,
      }
    })

    return {
      version: 1,
      legacy: true,
      capabilities: { ...LEGACY_CAPABILITIES },
      stream: String(chatView.stream ?? ''),
      repo: entry.repository,
      instanceId: null,
      remoteWrites: Boolean(statusView.remoteWrites),
      githubAccount: entry.config.github?.account ?? null,
      slots: {
        worker: { occupied: Number(statusView.occupied ?? 0), limit: 4, standardLimit: 3 },
        design: { active: 0, limit: 2 },
      },
      tokens: {
        main: Number(statusView.mainTokens ?? 0),
        worker: 0,
        design: 0,
      },
      models: { main: null, worker: null, design: null },
      tickets,
      activeInitiatives: [],
      latestActivitySeq: 0,
      latestChatSeq: Number(chatView.latest ?? 0),
      faults,
      deniedTargets: [],
    }
  }

  async activate(repoKey: string): Promise<RepoSummary> {
    const entry = this.requireEntry(repoKey)
    if (entry.activating) return entry.activating

    entry.activating = (async () => {
      entry.state = 'starting'
      entry.lastError = undefined
      this.emitRepoState(entry)
      try {
        const endpoint = await connectOrStartHost(
          entry.config,
          entry.configFile,
          this.effectiveLaunchOptions(),
        )
        await this.attachEndpoint(entry, endpoint)
        this.emitRepoState(entry)
        return this.toSummary(entry)
      } catch (err) {
        entry.endpoint = undefined
        entry.state = 'error'
        entry.lastError = sanitizeMessage(err, entry.config)
        this.emitRepoState(entry)
        throw new GatewayError(503, 'HOST_UNAVAILABLE', entry.lastError)
      } finally {
        entry.activating = undefined
      }
    })()

    return entry.activating
  }

  async stopRepo(repoKey: string): Promise<RepoSummary> {
    const entry = this.requireEntry(repoKey)
    if (entry.activating) {
      await entry.activating.catch(() => {})
    }
    const dir = instanceDir(entry.config)
    const ep = entry.endpoint ?? (await connect(dir, entry.repository).catch(() => undefined))
    if (ep) {
      await stopEndpoint(dir, entry.repository, ep, 3_000).catch(() => false)
    }
    entry.endpoint = undefined
    entry.state = 'stopped'
    entry.legacy = false
    entry.instanceId = null
    entry.staleCode = false
    entry.runningTickets = 0
    entry.activeInitiatives = 0
    entry.attentionCount = 0
    entry.faultCount = 0
    entry.lastError = undefined
    entry.legacyReason = undefined
    for (const client of this.clients.values()) {
      client.lastViewDigest.delete(repoKey)
      client.lastInitiativesDigest.delete(repoKey)
    }
    this.emitRepoState(entry)
    return this.toSummary(entry)
  }

  async restartRepo(repoKey: string): Promise<RepoSummary> {
    await this.stopRepo(repoKey)
    return this.activate(repoKey)
  }

  private async ensureEndpoint(entry: RepoEntry, autoStart = false): Promise<Endpoint> {
    if (entry.state === 'stopped') {
      if (autoStart) {
        await this.activate(entry.repoKey)
        if (entry.endpoint) return entry.endpoint
      }
      throw new GatewayError(503, 'HOST_UNAVAILABLE', `Host for "${entry.repository}" is stopped`)
    }
    if (entry.state === 'starting') {
      if (entry.activating) {
        await entry.activating
        if (entry.endpoint) return entry.endpoint
      }
      throw new GatewayError(503, 'HOST_UNAVAILABLE', `Host for "${entry.repository}" is starting`)
    }
    if (entry.endpoint) return entry.endpoint
    // If previously in error, probe whether host recovered before rejecting
    const dir = instanceDir(entry.config)
    const found = await connect(dir, entry.repository)
    if (found) {
      await this.attachEndpoint(entry, found)
      this.emitRepoState(entry)
      return found
    }
    throw new GatewayError(
      503,
      'HOST_UNAVAILABLE',
      entry.lastError ?? `Host for "${entry.repository}" is unavailable`,
    )
  }

  async command(
    repoKey: string,
    action: string,
    body: Record<string, unknown> = {},
    options: { notifyAfter?: boolean; autoStart?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const entry = this.requireEntry(repoKey)
    if (
      entry.legacy &&
      (action === 'clear-fault' || action === 'debug-traces' || action === 'debug-trace')
    ) {
      throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support this workbench command')
    }
    if (entry.legacy && WORKBENCH_ONLY_ACTIONS.has(action)) {
      if (action === 'workbench-view') {
        const endpoint = await this.ensureEndpoint(entry, options.autoStart)
        try {
          const view = await this.fetchLegacyView(entry, endpoint)
          this.applyLegacyView(entry, view)
          return view
        } catch (err) {
          return this.handleInvokeFailure(entry, action, err)
        }
      }
      throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support Phase A workbench commands')
    }

    const endpoint = await this.ensureEndpoint(entry, options.autoStart)
    if (!entry.capabilities.initiatives && INITIATIVE_ACTIONS.has(action)) {
      throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support Phase B initiative commands')
    }
    try {
      const result = (await invoke(endpoint, action, body)) as Record<string, unknown>
      if (action === 'workbench-view') {
        this.applyWorkbenchView(entry, result)
        return {
          ...result,
          legacy: false,
          capabilities: { ...entry.capabilities },
        }
      }
      if (options.notifyAfter) {
        void this.pollRepo(entry).catch(() => {})
      }
      return result
    } catch (err) {
      return this.handleInvokeFailure(entry, action, err, { body, options })
    }
  }

  private async handleInvokeFailure(
    entry: RepoEntry,
    action: string,
    err: unknown,
    retryArgs?: { body: Record<string, unknown>; options: { notifyAfter?: boolean; autoStart?: boolean } },
  ): Promise<Record<string, unknown>> {
    if (err instanceof HostRejection) {
      if (isUnknownHostCommand(err.message) && INITIATIVE_ACTIONS.has(action)) {
        entry.capabilities = { ...entry.capabilities, initiatives: false }
        this.emitRepoState(entry)
        throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support Phase B initiative commands')
      }
      if (isUnknownHostCommand(err.message) && WORKBENCH_ONLY_ACTIONS.has(action)) {
        entry.state = 'legacy'
        entry.legacy = true
        entry.capabilities = { ...LEGACY_CAPABILITIES }
        entry.legacyReason = 'Host does not support Phase A workbench commands'
        this.emitRepoState(entry)
        throw new GatewayError(422, 'LEGACY_HOST', entry.legacyReason)
      }
      throw mapHostRejection(sanitizeMessage(err, entry.config))
    }

    const oldUrl = entry.endpoint?.url
    const oldKey = entry.endpoint?.key
    const recovered = await connect(instanceDir(entry.config), entry.repository).catch(() => undefined)
    if (recovered && (recovered.url !== oldUrl || recovered.key !== oldKey)) {
      await this.attachEndpoint(entry, recovered)
      this.emitRepoState(entry)
      if (retryArgs) {
        if (!entry.capabilities.initiatives && INITIATIVE_ACTIONS.has(action)) {
          throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support Phase B initiative commands')
        }
        const result = (await invoke(recovered, action, retryArgs.body)) as Record<string, unknown>
        if (action === 'workbench-view') {
          this.applyWorkbenchView(entry, result)
          return {
            ...result,
            legacy: false,
            capabilities: { ...entry.capabilities },
          }
        }
        if (retryArgs.options.notifyAfter) {
          void this.pollRepo(entry).catch(() => {})
        }
        return result
      }
    }

    entry.endpoint = undefined
    entry.state = 'error'
    entry.lastError = sanitizeMessage(err, entry.config)
    this.emitRepoState(entry)
    throw new GatewayError(503, 'HOST_UNAVAILABLE', entry.lastError)
  }

  subscribe(client: SseClientState): () => void {
    this.clients.set(client.id, client)
    client.send('repos.snapshot', this.listRepos())
    this.ensurePolling()
    void this.pollAll(true).catch(() => {})

    return () => {
      this.clients.delete(client.id)
      if (this.clients.size === 0 && this.pollTimer) {
        clearInterval(this.pollTimer)
        this.pollTimer = undefined
      }
    }
  }

  private ensurePolling() {
    if (this.closed || this.pollTimer || this.clients.size === 0) return
    const activeMs = this.options.activePollMs ?? 300
    this.pollTimer = setInterval(() => {
      void this.pollAll(false).catch(() => {})
    }, activeMs)
  }

  private isFocused(repoKey: string): boolean {
    for (const client of this.clients.values()) {
      if (client.focusRepoKey === repoKey) return true
    }
    return false
  }

  private async pollAll(force: boolean): Promise<void> {
    if (this.closed || this.clients.size === 0) return
    const now = Date.now()
    const activeMs = this.options.activePollMs ?? 300
    const idleMs = this.options.idlePollMs ?? 1500

    await Promise.all(
      this.orderedKeys.map(async (repoKey) => {
        const entry = this.entries.get(repoKey)!
        if (entry.state === 'error') {
          if (!force && now - entry.lastPolledAt < idleMs - 20) return
          entry.lastPolledAt = now
          const recovered = await connect(instanceDir(entry.config), entry.repository).catch(() => undefined)
          if (recovered) {
            await this.attachEndpoint(entry, recovered).catch(() => {})
            this.emitRepoState(entry)
            await this.pollRepo(entry)
          }
          return
        }
        if (entry.state !== 'connected' && entry.state !== 'legacy') return
        const interval = this.isFocused(repoKey) ? activeMs : idleMs
        if (!force && now - entry.lastPolledAt < interval - 20) return
        await this.pollRepo(entry)
      }),
    )
  }

  async pollRepo(entry: RepoEntry): Promise<void> {
    if (this.closed || this.clients.size === 0) return
    if (entry.polling) return entry.polling

    entry.polling = (async () => {
      entry.lastPolledAt = Date.now()
      if (!entry.endpoint) return

      try {
        if (entry.legacy) {
          const view = await this.fetchLegacyView(entry, entry.endpoint)
          this.applyLegacyView(entry, view)
          const digest = JSON.stringify(view)
          const latestChat = Number(view.latestChatSeq ?? 0)
          let minChatAfter = Infinity
          for (const client of this.clients.values()) {
            const cAfter = client.afterChat.get(entry.repoKey) ?? 0
            if (latestChat > cAfter && cAfter < minChatAfter) minChatAfter = cAfter
          }
          let chatItems: Array<Record<string, unknown>> = []
          if (minChatAfter < Infinity) {
            chatItems = (await invoke(entry.endpoint, 'chat-events', {
              after: minChatAfter,
            })) as Array<Record<string, unknown>>
          }
          for (const client of this.clients.values()) {
            if (client.lastViewDigest.get(entry.repoKey) !== digest) {
              client.lastViewDigest.set(entry.repoKey, digest)
              client.send('workbench.update', {
                repoKey: entry.repoKey,
                repository: entry.repository,
                view,
              })
            }
            const cAfter = client.afterChat.get(entry.repoKey) ?? 0
            const delta = chatItems.filter((item) => Number(item.seq) > cAfter)
            if (delta.length > 0) {
              const latest = Number(delta.at(-1)!.seq)
              client.afterChat.set(entry.repoKey, latest)
              client.send('chat.events', {
                repoKey: entry.repoKey,
                repository: entry.repository,
                stream: String(view.stream ?? ''),
                latest,
                items: delta,
              })
            }
          }
          return
        }

        const rawView = (await invoke(entry.endpoint, 'workbench-view', {})) as Record<string, unknown>
        this.applyWorkbenchView(entry, rawView)
        const view = {
          ...rawView,
          legacy: false,
          capabilities: { ...entry.capabilities },
        }
        const digest = JSON.stringify(view)
        const initiativesList = Array.isArray(rawView.activeInitiatives) ? rawView.activeInitiatives : []
        const initiativesDigest = JSON.stringify(initiativesList)
        const latestAct = Number(view.latestActivitySeq ?? 0)
        const latestChat = Number(view.latestChatSeq ?? 0)

        let minActAfter = Infinity
        let minChatAfter = Infinity
        for (const client of this.clients.values()) {
          const aAfter = client.afterSeq.get(entry.repoKey) ?? 0
          if (latestAct > aAfter && aAfter < minActAfter) minActAfter = aAfter
          const cAfter = client.afterChat.get(entry.repoKey) ?? 0
          if (latestChat > cAfter && cAfter < minChatAfter) minChatAfter = cAfter
        }

        let activityItems: Array<Record<string, unknown>> = []
        if (minActAfter < Infinity) {
          const actRes = (await invoke(entry.endpoint, 'workbench-activity', {
            afterSeq: minActAfter,
            limit: 200,
          })) as { items?: Array<Record<string, unknown>> }
          activityItems = Array.isArray(actRes.items) ? actRes.items : []
        }

        let chatItems: Array<Record<string, unknown>> = []
        if (minChatAfter < Infinity) {
          const chatRes = await invoke(entry.endpoint, 'chat-events', { after: minChatAfter })
          chatItems = Array.isArray(chatRes) ? (chatRes as Array<Record<string, unknown>>) : []
        }

        for (const client of this.clients.values()) {
          if (client.lastViewDigest.get(entry.repoKey) !== digest) {
            client.lastViewDigest.set(entry.repoKey, digest)
            client.send('workbench.update', {
              repoKey: entry.repoKey,
              repository: entry.repository,
              view,
            })
          }
          if (
            entry.capabilities.initiatives &&
            client.lastInitiativesDigest.get(entry.repoKey) !== initiativesDigest
          ) {
            client.lastInitiativesDigest.set(entry.repoKey, initiativesDigest)
            client.send('initiative.update', {
              repoKey: entry.repoKey,
              repository: entry.repository,
              initiatives: initiativesList,
            })
          }
          const aAfter = client.afterSeq.get(entry.repoKey) ?? 0
          const actDelta = activityItems.filter((item) => Number(item.seq) > aAfter)
          if (actDelta.length > 0) {
            const batchLatest = Number(actDelta.at(-1)!.seq)
            client.afterSeq.set(entry.repoKey, batchLatest)
            client.send(
              'activity.batch',
              {
                repoKey: entry.repoKey,
                repository: entry.repository,
                instanceId: entry.instanceId,
                latestSeq: latestAct,
                items: actDelta,
              },
              `${entry.repoKey}:${batchLatest}`,
            )
          }
          const cAfter = client.afterChat.get(entry.repoKey) ?? 0
          const chatDelta = chatItems.filter((item) => Number(item.seq) > cAfter)
          if (chatDelta.length > 0) {
            const batchLatest = Number(chatDelta.at(-1)!.seq)
            client.afterChat.set(entry.repoKey, batchLatest)
            client.send('chat.events', {
              repoKey: entry.repoKey,
              repository: entry.repository,
              stream: String(view.stream ?? ''),
              latest: batchLatest,
              items: chatDelta,
            })
          }
        }
      } catch (err) {
        if (err instanceof HostRejection && isUnknownHostCommand(err.message)) {
          entry.state = 'legacy'
          entry.legacy = true
          entry.capabilities = { ...LEGACY_CAPABILITIES }
          entry.legacyReason = 'Host does not support Phase A workbench commands'
          this.emitRepoState(entry)
          return
        }
        const oldUrl = entry.endpoint?.url
        const oldKey = entry.endpoint?.key
        const recovered = await connect(instanceDir(entry.config), entry.repository).catch(() => undefined)
        if (recovered && (recovered.url !== oldUrl || recovered.key !== oldKey)) {
          await this.attachEndpoint(entry, recovered).catch(() => {})
          this.emitRepoState(entry)
          return
        }
        entry.endpoint = undefined
        entry.state = 'error'
        entry.lastError = sanitizeMessage(err, entry.config)
        this.emitRepoState(entry)
      } finally {
        entry.polling = undefined
      }
    })()

    return entry.polling
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    this.clients.clear()
    if (!this.keepDaemons) {
      const toStop: Array<{ entry: RepoEntry; endpoint: Endpoint }> = []
      for (const entry of this.entries.values()) {
        if (entry.endpoint) {
          toStop.push({ entry, endpoint: entry.endpoint })
          entry.endpoint = undefined
        }
      }
      if (toStop.length > 0) {
        await Promise.allSettled(
          toStop.map(({ entry, endpoint }) =>
            stopEndpoint(instanceDir(entry.config), entry.repository, endpoint, 2_500),
          ),
        )
      }
    }
  }
}
