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
import {
  connect,
  HostRejection,
  HostTimeoutError,
  invoke,
  LONG_INVOKE_TIMEOUT_MS,
  type Endpoint,
} from '../host/server.ts'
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
  /** True when the connected single-repo host supports MVP-1 SDLC & Deliverable/GATE commands. */
  mvp1: boolean
  /** True when the connected single-repo host supports MVP-2 Revisions, Two-Stage Verifier, Researcher, and Integration Branch commands. */
  mvp2: boolean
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
  pendingGateCount: number
  behindBaseCount: number
  attentionCount: number
  faultCount: number
  researcherActive: number
  verifierActive: number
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
  commandTimeouts?: Record<string, number>
}

export interface CommandOptions {
  notifyAfter?: boolean
  autoStart?: boolean
  timeoutMs?: number
  mutating?: boolean
}

export const DEFAULT_LONG_ACTION_TIMEOUT_MS = LONG_INVOKE_TIMEOUT_MS
export const DEFAULT_INTEGRATION_BRANCH_TIMEOUT_MS = 60_000
export const DEFAULT_VERIFY_WAIT_TIMEOUT_MS = 1_500_000

const DEFAULT_ACTION_TIMEOUTS: Record<string, number> = {
  'initiative-eval': DEFAULT_LONG_ACTION_TIMEOUT_MS,
  'initiative-integration-branch': DEFAULT_INTEGRATION_BRANCH_TIMEOUT_MS,
}

const FULL_CAPABILITIES: RepoCapabilities = {
  workbenchView: true,
  activity: true,
  changes: true,
  review: true,
  retry: true,
  grantCheck: true,
  initiatives: true,
  mvp1: true,
  mvp2: true,
}

const MVP1_CAPABILITIES: RepoCapabilities = {
  workbenchView: true,
  activity: true,
  changes: true,
  review: true,
  retry: true,
  grantCheck: true,
  initiatives: true,
  mvp1: true,
  mvp2: false,
}

const PHASE_B_CAPABILITIES: RepoCapabilities = {
  workbenchView: true,
  activity: true,
  changes: true,
  review: true,
  retry: true,
  grantCheck: true,
  initiatives: true,
  mvp1: false,
  mvp2: false,
}

const PHASE_A_CAPABILITIES: RepoCapabilities = {
  workbenchView: true,
  activity: true,
  changes: true,
  review: true,
  retry: true,
  grantCheck: true,
  initiatives: false,
  mvp1: false,
  mvp2: false,
}

const LEGACY_CAPABILITIES: RepoCapabilities = {
  workbenchView: false,
  activity: false,
  changes: false,
  review: false,
  retry: false,
  grantCheck: false,
  initiatives: false,
  mvp1: false,
  mvp2: false,
}

const MVP1_LEGACY_ERROR = 'Connected host does not support MVP-1 SDLC orchestration commands'
const MVP2_LEGACY_ERROR =
  'Connected host does not support MVP-2 revision/verification/integration-branch commands'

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

const MVP1_ACTIONS = new Set([
  'initiative-plan-preview',
  'initiative-waive',
  'initiative-eval',
  'initiative-gate-approve',
  'initiative-deliverable-recover',
])

const MVP2_ACTIONS = new Set([
  'initiative-revision-create',
  'initiative-revision-cancel',
  'initiative-ticket-supersede',
  'initiative-integration-branch',
  'ticket-verify',
])

const MVP1_ONLY_ROLES = new Set([
  'evaluator',
  'researcher',
  'verifier-test',
  'verifier-check',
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
  pendingGateCount: number
  behindBaseCount: number
  attentionCount: number
  faultCount: number
  researcherActive: number
  verifierActive: number
  staleCode: boolean
  lastError?: string
  legacyReason?: string
  lastPolledAt: number
  polling?: Promise<void>
  repollRequested?: boolean
  activating?: Promise<RepoSummary>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasMvp1WorkbenchFields(view: Record<string, unknown>): boolean {
  return isPlainObject(view.usageByRole) && isPlainObject(view.sdlcSource)
}

function hasMvp2WorkbenchFields(view: Record<string, unknown>): boolean {
  if (!isPlainObject(view.latencyByRole)) return false
  if (!isPlainObject(view.slots)) return false
  return isPlainObject(view.slots.researcher) && isPlainObject(view.slots.verifier)
}

function toNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.floor(value))
}

function isUnknownHostCommand(message: string): boolean {
  return /unknown command|unknown operation/i.test(message)
}

function isInvokeTimeoutError(err: unknown): boolean {
  if (err instanceof HostTimeoutError) return true
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: unknown; code?: unknown; cause?: unknown }
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return true
  if (
    e.code === 'HOST_TIMEOUT' ||
    e.code === 'ETIMEDOUT' ||
    e.code === 'ABORT_ERR' ||
    e.code === 'UND_ERR_HEADERS_TIMEOUT' ||
    e.code === 'UND_ERR_BODY_TIMEOUT'
  ) {
    return true
  }
  if (e.cause && e.cause !== err) return isInvokeTimeoutError(e.cause)
  return false
}

async function probeEndpointHealth(endpoint: Endpoint, expectedRepo: string): Promise<boolean> {
  try {
    const res = await fetch(endpoint.url + '/health', {
      headers: { authorization: 'Bearer ' + endpoint.key },
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    })
    if (!res.ok) return false
    const body = (await res.json()) as { repo?: unknown }
    return body.repo === expectedRepo
  } catch {
    return false
  }
}

const HOST_ERROR_STATUS: Record<string, number> = {
  // 400
  INVALID_PLAN_APPROVAL_TARGET: 400,
  INVALID_STAGE: 400,
  PLAN_GRAPH_INVALID: 400,
  WAIVER_HEADER_MALFORMED: 400,
  WRITE_SET_ESCALATION_FORBIDDEN: 400,
  PROTECTED_FILES_REMOVAL_FORBIDDEN: 400,
  GATE_SKIP_FORBIDDEN: 400,
  DEPENDENCY_CLOSURE_VIOLATION: 400,
  UNKNOWN_DELIVERABLE: 400,
  EMPTY_SELECTION: 400,
  INVALID_SPAWN_SELECTION: 400,
  INVALID_RECOVERY_ACTION: 400,
  REPO_MISMATCH: 400,
  TICKET_ENDED: 400,
  NOT_RETRYABLE: 400,
  INVALID_ARGUMENT: 400,
  INVALID_BRANCH_NAME: 400,
  INVALID_BASE_COMMIT: 400,
  INVALID_BASE_REF: 400,
  ILLEGAL_DRAFT_STAGE_TRANSITION: 400,
  UNSAFE_PATH: 400,
  // 403
  WAIVER_FORGED_OR_UNKNOWN: 403,
  WAIVER_HASH_MISMATCH: 403,
  GRANT_REQUIRED: 403,
  CONFIRMATION_REQUIRED: 403,
  SYMLINK_ESCAPE: 403,
  VERIFIER_SECURITY_VIOLATION: 403,
  COLD_CONTEXT_REUSE_VIOLATION: 403,
  // 404
  INITIATIVE_NOT_FOUND: 404,
  DOC_NOT_FOUND: 404,
  GATE_NOT_FOUND: 404,
  DELIVERABLE_NOT_FOUND: 404,
  TICKET_NOT_FOUND: 404,
  TRACE_NOT_FOUND: 404,
  REVISION_NOT_FOUND: 404,
  BRANCH_NOT_FOUND: 404,
  // 409
  DOC_HASH_MISMATCH: 409,
  APPROVAL_REQUIRED: 409,
  APPROVAL_STALE: 409,
  UPSTREAM_STAGE_REQUIRED: 409,
  EVAL_REQUIRED: 409,
  STRUCTURE_CHECK_FAILED: 409,
  STALE_GATE_PLAN_BUNDLE: 409,
  GATE_DEPENDENCIES_UNMET: 409,
  DIRTY_WORKTREE: 409,
  UNPUSHED_COMMITS: 409,
  BASE_DRIFT_CONFLICT: 409,
  RECOVERY_PRECONDITION_FAILED: 409,
  RECOVERY_IN_PROGRESS: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INITIATIVE_ARCHIVED: 409,
  DRAFT_REVISION_ALREADY_EXISTS: 409,
  NO_ACTIVE_DRAFT_REVISION: 409,
  REVISION_PRECONDITION_FAILED: 409,
  TICKET_ALREADY_MERGED: 409,
  BRANCH_ALREADY_EXISTS: 409,
  VERIFICATION_REQUIRED: 409,
  COMMIT_MISMATCH: 409,
  SNAPSHOT_UNAVAILABLE: 409,
  SNAPSHOT_CORRUPTED: 409,
  // 422
  LEGACY_HOST: 422,
  GITHUB_NOT_CONFIGURED: 422,
  // 503
  PYTHON_UNAVAILABLE: 503,
  SKILLS_SOURCE_UNAVAILABLE: 503,
  HOST_UNAVAILABLE: 503,
  DOCKER_UNAVAILABLE: 503,
  // 504
  HOST_TIMEOUT: 504,
}

function buildMappedHostError(code: string, status: number, message: string): GatewayError {
  if (code === 'DOC_HASH_MISMATCH') {
    const match = /current\s+([a-f0-9]{64})/i.exec(message)
    return new GatewayError(
      status,
      code,
      message,
      match ? { currentSha256: match[1] } : undefined,
    )
  }
  return new GatewayError(status, code, message)
}

export function mapHostRejection(message: string): GatewayError {
  const leading = /^\s*([A-Z][A-Z0-9_]+):/.exec(message)
  if (leading) {
    const code = leading[1]
    const status = HOST_ERROR_STATUS[code]
    if (status !== undefined) return buildMappedHostError(code, status, message)
  }

  for (const match of message.matchAll(/\b([A-Z][A-Z0-9_]+):/g)) {
    const code = match[1]
    const status = HOST_ERROR_STATUS[code]
    if (status !== undefined) return buildMappedHostError(code, status, message)
  }

  for (const match of message.matchAll(/\b([A-Z][A-Z0-9_]{3,})\b/g)) {
    const code = match[1]
    const status = HOST_ERROR_STATUS[code]
    if (status !== undefined) return buildMappedHostError(code, status, message)
  }

  if (/archived initiative/i.test(message)) {
    return new GatewayError(409, 'INITIATIVE_ARCHIVED', message)
  }
  if (/idempotency key conflict|同一发送标识|发送标识对应的消息不同/i.test(message)) {
    return new GatewayError(409, 'IDEMPOTENCY_CONFLICT', message)
  }
  if (/unknown (?:initiative )?gate/i.test(message)) {
    return new GatewayError(404, 'GATE_NOT_FOUND', message)
  }
  if (/unknown initiative/i.test(message)) {
    return new GatewayError(404, 'INITIATIVE_NOT_FOUND', message)
  }
  if (/unknown deliverable/i.test(message)) {
    return new GatewayError(404, 'DELIVERABLE_NOT_FOUND', message)
  }
  if (/unknown trace/i.test(message)) {
    return new GatewayError(404, 'TRACE_NOT_FOUND', message)
  }
  if (/document not found|ENOENT/i.test(message)) {
    return new GatewayError(404, 'DOC_NOT_FOUND', message)
  }
  if (/illegal initiative stage transition|unknown initiative stage|non-execution initiative stages/i.test(message)) {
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

function sanitizeMessage(msg: unknown, config?: Config, extraSecrets: readonly string[] = []): string {
  const raw = msg instanceof Error ? msg.message : String(msg)
  const secrets = [
    ...(config ? [process.env[config.modelKeyEnv] ?? ''] : []),
    ...extraSecrets,
  ].filter(Boolean)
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

  private sanitizeEntryError(entry: RepoEntry, err: unknown, extraSecrets: readonly string[] = []): string {
    const secrets = [
      ...(entry.endpoint?.key ? [entry.endpoint.key] : []),
      ...extraSecrets,
    ]
    return sanitizeMessage(err, entry.config, secrets)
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
      pendingGateCount: entry.pendingGateCount,
      behindBaseCount: entry.behindBaseCount,
      attentionCount: entry.attentionCount,
      faultCount: entry.faultCount,
      researcherActive: entry.researcherActive,
      verifierActive: entry.verifierActive,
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
      entry.lastError = this.sanitizeEntryError(entry, err)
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
          entry.lastError = this.sanitizeEntryError(entry, err)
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
      pendingGateCount: 0,
      behindBaseCount: 0,
      attentionCount: 0,
      faultCount: 0,
      researcherActive: 0,
      verifierActive: 0,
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
    if (
      tickets.some(
        (t) =>
          t.status === 'running' ||
          t.status === 'queued' ||
          (isPlainObject(t.verification) &&
            (t.verification.activeJobStatus === 'running' || t.verification.activeJobStatus === 'queued')),
      )
    ) {
      return true
    }
    const inits = Array.isArray(view.activeInitiatives)
      ? (view.activeInitiatives as Array<Record<string, unknown>>)
      : []
    if (inits.some((i) => i.running === true)) return true
    const slots = isPlainObject(view.slots) ? view.slots : undefined
    const researcherActive =
      slots && isPlainObject(slots.researcher) ? (toNonNegativeInt(slots.researcher.active) ?? 0) : 0
    const verifierActive =
      slots && isPlainObject(slots.verifier) ? (toNonNegativeInt(slots.verifier.active) ?? 0) : 0
    if (researcherActive > 0 || verifierActive > 0) return true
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
      this.applyWorkbenchView(entry, view, expectedStamp, false)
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
      const supportsMvp1 = supportsInitiatives && hasMvp1WorkbenchFields(view)
      const supportsMvp2 = supportsMvp1 && hasMvp2WorkbenchFields(view)
      entry.capabilities = supportsInitiatives
        ? supportsMvp1
          ? supportsMvp2
            ? { ...FULL_CAPABILITIES }
            : { ...MVP1_CAPABILITIES }
          : { ...PHASE_B_CAPABILITIES }
        : { ...PHASE_A_CAPABILITIES }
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
    emitOnChange = true,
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
    const prevRemoteWrites = entry.remoteWrites
    const prevRunningTickets = entry.runningTickets
    const prevActiveInitiatives = entry.activeInitiatives
    const prevPendingGateCount = entry.pendingGateCount
    const prevBehindBaseCount = entry.behindBaseCount
    const prevAttentionCount = entry.attentionCount
    const prevFaultCount = entry.faultCount
    const prevResearcherActive = entry.researcherActive
    const prevVerifierActive = entry.verifierActive
    const prevStaleCode = entry.staleCode

    entry.instanceId = nextInstance
    entry.remoteWrites = Boolean(view.remoteWrites)
    entry.githubAccount =
      typeof view.githubAccount === 'string' ? view.githubAccount : (entry.config.github?.account ?? null)
    const tickets = Array.isArray(view.tickets) ? (view.tickets as Array<Record<string, unknown>>) : []
    const activeInits = Array.isArray(view.activeInitiatives)
      ? (view.activeInitiatives as Array<Record<string, unknown>>)
      : []
    entry.runningTickets = tickets.filter((t) => t.status === 'running' || t.status === 'queued').length
    entry.activeInitiatives = activeInits.length
    const topPendingGates = toNonNegativeInt(view.pendingGateCount)
    entry.pendingGateCount =
      topPendingGates !== null
        ? topPendingGates
        : activeInits.reduce((acc, i) => acc + (toNonNegativeInt(i.pendingGateCount) ?? 0), 0)
    const topBehindBase = toNonNegativeInt(view.behindBaseCount)
    entry.behindBaseCount =
      topBehindBase !== null
        ? topBehindBase
        : activeInits.reduce((acc, i) => acc + (toNonNegativeInt(i.behindBaseCount) ?? 0), 0)
    entry.attentionCount = tickets.filter((t) => Boolean(t.question)).length
    entry.faultCount = Array.isArray(view.faults) ? view.faults.length : 0
    const slots = isPlainObject(view.slots) ? view.slots : undefined
    const researcherSlot = slots && isPlainObject(slots.researcher) ? slots.researcher : undefined
    const verifierSlot = slots && isPlainObject(slots.verifier) ? slots.verifier : undefined
    entry.researcherActive =
      toNonNegativeInt(researcherSlot?.active) ?? toNonNegativeInt(view.researcherActive) ?? 0
    entry.verifierActive =
      toNonNegativeInt(verifierSlot?.active) ?? toNonNegativeInt(view.verifierActive) ?? 0
    const currentStamp = expectedStamp ?? this.getCurrentCodeStamp(false)
    const remoteStamp = typeof view.codeStamp === 'string' && view.codeStamp ? view.codeStamp : null
    entry.staleCode = !entry.legacy && remoteStamp !== currentStamp

    const summaryChanged =
      entry.staleCode !== prevStaleCode ||
      entry.remoteWrites !== prevRemoteWrites ||
      entry.runningTickets !== prevRunningTickets ||
      entry.activeInitiatives !== prevActiveInitiatives ||
      entry.pendingGateCount !== prevPendingGateCount ||
      entry.behindBaseCount !== prevBehindBaseCount ||
      entry.attentionCount !== prevAttentionCount ||
      entry.faultCount !== prevFaultCount ||
      entry.researcherActive !== prevResearcherActive ||
      entry.verifierActive !== prevVerifierActive
    if (emitOnChange && summaryChanged && entry.state === 'connected') {
      this.emitRepoState(entry)
    }
  }

  private applyLegacyView(entry: RepoEntry, view: Record<string, unknown>) {
    entry.instanceId = null
    entry.remoteWrites = Boolean(view.remoteWrites)
    const tickets = Array.isArray(view.tickets) ? (view.tickets as Array<Record<string, unknown>>) : []
    entry.runningTickets = tickets.filter((t) => t.status === 'running' || t.status === 'queued').length
    entry.activeInitiatives = 0
    entry.pendingGateCount = 0
    entry.behindBaseCount = 0
    entry.attentionCount = tickets.filter((t) => Boolean(t.question)).length
    entry.faultCount = Array.isArray(view.faults) ? view.faults.length : 0
    entry.researcherActive = 0
    entry.verifierActive = 0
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
      pendingGateCount: 0,
      behindBaseCount: 0,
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
        const extra = entry.endpoint?.key ? [entry.endpoint.key] : []
        entry.endpoint = undefined
        entry.state = 'error'
        entry.lastError = this.sanitizeEntryError(entry, err, extra)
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
    entry.capabilities = { ...LEGACY_CAPABILITIES }
    entry.instanceId = null
    entry.staleCode = false
    entry.runningTickets = 0
    entry.activeInitiatives = 0
    entry.pendingGateCount = 0
    entry.behindBaseCount = 0
    entry.attentionCount = 0
    entry.faultCount = 0
    entry.researcherActive = 0
    entry.verifierActive = 0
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

  private assertActionSupported(
    entry: RepoEntry,
    action: string,
    body: Record<string, unknown>,
    options?: CommandOptions,
  ) {
    if (!entry.capabilities.mvp2 && MVP2_ACTIONS.has(action)) {
      throw new GatewayError(422, 'LEGACY_HOST', MVP2_LEGACY_ERROR)
    }
    if (!entry.capabilities.mvp1 && MVP1_ACTIONS.has(action)) {
      throw new GatewayError(422, 'LEGACY_HOST', MVP1_LEGACY_ERROR)
    }
    if (
      !entry.capabilities.mvp1 &&
      action === 'role-model' &&
      typeof body.role === 'string' &&
      MVP1_ONLY_ROLES.has(body.role)
    ) {
      throw new GatewayError(422, 'LEGACY_HOST', MVP1_LEGACY_ERROR)
    }
    if (!entry.capabilities.initiatives && INITIATIVE_ACTIONS.has(action)) {
      throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support Phase B initiative commands')
    }
    if (
      (action === 'initiative-waive' ||
        action === 'initiative-gate-approve' ||
        action === 'initiative-deliverable-recover' ||
        (action === 'initiative-eval' && body.mode !== 'read') ||
        action === 'initiative-revision-create' ||
        action === 'initiative-revision-cancel' ||
        action === 'initiative-ticket-supersede' ||
        action === 'initiative-integration-branch' ||
        (action === 'ticket-verify' && (options?.mutating || body.action !== 'status'))) &&
      (typeof body.id !== 'string' || !body.id.trim())
    ) {
      throw new GatewayError(400, 'BAD_REQUEST', 'Stable client idempotency key "id" is required')
    }
    if (
      action === 'ticket-verify' &&
      options?.mutating &&
      body.action !== 'run' &&
      body.action !== 'waive'
    ) {
      throw new GatewayError(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT: ticket-verify POST action must be run or waive')
    }
  }

  private enrichWorkbenchView(entry: RepoEntry, rawView: Record<string, unknown>): Record<string, unknown> {
    return {
      ...rawView,
      pendingGateCount: entry.pendingGateCount,
      behindBaseCount: entry.behindBaseCount,
      legacy: false,
      capabilities: { ...entry.capabilities },
    }
  }

  private resolveCommandTimeout(
    action: string,
    body: Record<string, unknown>,
    options?: CommandOptions,
  ): number | undefined {
    const defaultTimeout =
      action === 'ticket-verify' && body.action === 'run' && body.wait === true
        ? DEFAULT_VERIFY_WAIT_TIMEOUT_MS
        : DEFAULT_ACTION_TIMEOUTS[action]
    const candidate = options?.timeoutMs ?? this.options.commandTimeouts?.[action] ?? defaultTimeout
    return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0 ? candidate : undefined
  }

  async command(
    repoKey: string,
    action: string,
    body: Record<string, unknown> = {},
    options: CommandOptions = {},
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
    this.assertActionSupported(entry, action, body, options)
    const timeoutMs = this.resolveCommandTimeout(action, body, options)
    try {
      const result = (await invoke(
        endpoint,
        action,
        body,
        timeoutMs !== undefined ? { timeoutMs } : undefined,
      )) as Record<string, unknown>
      if (action === 'workbench-view') {
        this.applyWorkbenchView(entry, result)
        return this.enrichWorkbenchView(entry, result)
      }
      if (options.notifyAfter) {
        void this.pollRepo(entry, true).catch(() => {})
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
    retryArgs?: { body: Record<string, unknown>; options: CommandOptions },
  ): Promise<Record<string, unknown>> {
    const extraSecrets = entry.endpoint?.key ? [entry.endpoint.key] : []
    if (err instanceof HostRejection) {
      if (isUnknownHostCommand(err.message) && MVP2_ACTIONS.has(action)) {
        entry.capabilities = { ...entry.capabilities, mvp2: false }
        this.emitRepoState(entry)
        throw new GatewayError(422, 'LEGACY_HOST', MVP2_LEGACY_ERROR)
      }
      if (isUnknownHostCommand(err.message) && MVP1_ACTIONS.has(action)) {
        entry.capabilities = { ...entry.capabilities, mvp1: false, mvp2: false }
        this.emitRepoState(entry)
        throw new GatewayError(422, 'LEGACY_HOST', MVP1_LEGACY_ERROR)
      }
      if (
        isUnknownHostCommand(err.message) &&
        action === 'role-model' &&
        typeof retryArgs?.body.role === 'string' &&
        MVP1_ONLY_ROLES.has(retryArgs.body.role)
      ) {
        entry.capabilities = { ...entry.capabilities, mvp1: false, mvp2: false }
        this.emitRepoState(entry)
        throw new GatewayError(422, 'LEGACY_HOST', MVP1_LEGACY_ERROR)
      }
      if (isUnknownHostCommand(err.message) && INITIATIVE_ACTIONS.has(action)) {
        entry.capabilities = { ...entry.capabilities, initiatives: false, mvp1: false, mvp2: false }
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
      if (isUnknownHostCommand(err.message)) {
        throw new GatewayError(422, 'LEGACY_HOST', 'Connected host does not support this command')
      }
      throw mapHostRejection(sanitizeMessage(err, entry.config, extraSecrets))
    }

    // RPC timeout against a live, healthy Host MUST NOT poison entry.state into 'error'
    // or discard entry.endpoint (long LLM turns like cold-context eval do not mean Host crashed).
    if (isInvokeTimeoutError(err)) {
      const alive = entry.endpoint
        ? await probeEndpointHealth(entry.endpoint, entry.repository)
        : Boolean(await connect(instanceDir(entry.config), entry.repository).catch(() => undefined))
      if (alive) {
        throw new GatewayError(
          504,
          'HOST_TIMEOUT',
          sanitizeMessage(err, entry.config, extraSecrets),
        )
      }
    }

    const oldUrl = entry.endpoint?.url
    const oldKey = entry.endpoint?.key
    const recovered = await connect(instanceDir(entry.config), entry.repository).catch(() => undefined)
    if (recovered && (recovered.url !== oldUrl || recovered.key !== oldKey)) {
      await this.attachEndpoint(entry, recovered)
      this.emitRepoState(entry)
      if (retryArgs) {
        this.assertActionSupported(entry, action, retryArgs.body, retryArgs.options)
        const timeoutMs = this.resolveCommandTimeout(action, retryArgs.body, retryArgs.options)
        const result = (await invoke(
          recovered,
          action,
          retryArgs.body,
          timeoutMs !== undefined ? { timeoutMs } : undefined,
        )) as Record<string, unknown>
        if (action === 'workbench-view') {
          this.applyWorkbenchView(entry, result)
          return this.enrichWorkbenchView(entry, result)
        }
        if (retryArgs.options.notifyAfter) {
          void this.pollRepo(entry, true).catch(() => {})
        }
        return result
      }
    }

    entry.endpoint = undefined
    entry.state = 'error'
    entry.lastError = sanitizeMessage(err, entry.config, extraSecrets)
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

  async pollRepo(entry: RepoEntry, requestFollowUp = false): Promise<void> {
    if (this.closed || this.clients.size === 0) return
    if (entry.polling) {
      if (requestFollowUp) entry.repollRequested = true
      return entry.polling
    }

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
        const view = this.enrichWorkbenchView(entry, rawView)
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
        const extraSecrets = entry.endpoint?.key ? [entry.endpoint.key] : []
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
        entry.lastError = sanitizeMessage(err, entry.config, extraSecrets)
        this.emitRepoState(entry)
      } finally {
        entry.polling = undefined
        if (entry.repollRequested && !this.closed && this.clients.size > 0) {
          entry.repollRequested = false
          void this.pollRepo(entry, false).catch(() => {})
        }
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
