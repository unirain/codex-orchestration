export type RepoState = 'stopped' | 'starting' | 'connected' | 'legacy' | 'error'

export interface RepoCapabilities {
  workbenchView: boolean
  activity: boolean
  changes: boolean
  review: boolean
  retry: boolean
  grantCheck: boolean
  initiatives?: boolean
}

export interface RepoSummary {
  repoKey: string
  repository: string
  state: RepoState
  defaultSelected: boolean
  legacy: boolean
  legacyReason?: string
  error?: string
  lastError?: string
  capabilities: RepoCapabilities
  instanceId: string | null
  remoteWrites: boolean
  githubAccount: string | null
  runningTickets: number
  activeInitiatives: number
  attentionCount: number
  faultCount: number
  staleCode?: boolean
}

export interface ConfigWarning {
  path: string
  reason: string
}

export interface ReposDiscoveryResponse {
  repos: RepoSummary[]
  configWarnings: ConfigWarning[]
  canManageBindings?: boolean
  manageDisabledReason?: string
}

export interface EnvHint {
  name: string
  provider: 'deepseek' | 'openai'
  configured: boolean
}

export interface ProjectDefaults {
  canManageBindings: boolean
  manageDisabledReason?: string
  writableDir?: string
  actor: string
  image: string
  codex: string
  provider: 'deepseek' | 'openai'
  modelKeyEnv: string
  gh: string
  envHints: EnvHint[]
  pickerSupported: boolean
}

export interface ProjectProbeResult {
  valid: boolean
  error?: string
  repoDir?: string
  isGitRepo?: boolean
  currentBranch?: string | null
  suggestedRepository?: string
  suggestedPrepareKind?: 'git' | 'empty'
  alreadyBound?: boolean
}

export interface ProjectProbeResponse {
  defaults: ProjectDefaults
  probe?: ProjectProbeResult
}

export interface PickDirectoryResult {
  supported: boolean
  cancelled: boolean
  path: string | null
  error?: string
}

export interface AddRepoPayload {
  repository: string
  repoDir: string
  actor: string
  image: string
  codex: string
  provider: 'deepseek' | 'openai'
  modelKeyEnv: string
  prepare?: { kind: 'git'; baseBranch?: string } | { kind: 'empty' } | { kind: 'command'; command: string }
  allow?: string[]
  mainModel?: string
  workerModel?: string
  designModel?: string
  github?: {
    repo: string
    account: string
    gh: string
    configDir: string
  }
}

export interface AddRepoResponse {
  repo: RepoSummary
  repos: RepoSummary[]
  configWarnings: ConfigWarning[]
  canManageBindings?: boolean
}

export interface RemoveRepoResponse {
  removed: string
  repos: RepoSummary[]
  configWarnings: ConfigWarning[]
  canManageBindings?: boolean
}

export interface AuthExchangeResponse {
  ok: boolean
  csrfToken: string
  expiresAt: string
}

export type TicketStage =
  | { stage: 'person'; action: 'delivery' | 'answer' | 'review' | 'blocked' | 'failed' }
  | { stage: 'working'; action?: 'queued' }
  | { stage: 'idle' }
  | { stage: 'ended' }

export interface TicketQuestion {
  id: string
  text: string
  mode: 'continue' | 'save'
}

export interface TicketTestRun {
  id: string
  ticketId: string
  assignmentId: string
  command: string
  commit: string
  dirty: boolean
  image: string
  startedAt: number
  endedAt: number | null
  status: 'running' | 'passed' | 'failed' | 'error' | string
  exitCode: number | null
  excerpt: string | null
  truncated: boolean
  cleared: boolean
  feedback?: string
}

export interface TicketMandate {
  strength?: string
  policyVersion?: string
  basis?: Record<string, unknown>
  actor?: Record<string, unknown>
  scope?: string
  [key: string]: unknown
}

export interface WorkbenchTicket {
  id: string
  title: string
  status: string
  stage?: TicketStage
  canRetry?: boolean
  pauseCause?: string
  attention?: string
  question?: TicketQuestion
  mandate?: TicketMandate | string
  initiativeId?: string | null
  initiativeSlug?: string | null
  approvalId?: string | null
  deniedTargets?: string[]
  tests?: TicketTestRun[]
  pulls?: { number: number; settled: boolean }[]
  deliveries?: { commit_sha: string; push_state: string; pr: number | null; done: boolean }[]
  tokens?: number
  createdAt?: string
  updatedAt?: string
}

export interface WorkbenchFault {
  owner: string
  message: string
}

export type InitiativeStageName =
  | 'discovery'
  | 'intent'
  | 'spec'
  | 'plan'
  | 'awaiting_approval'
  | 'executing'
  | 'completed'
  | 'archived'

export interface ActiveInitiativeSummary {
  id: string
  title: string
  slug: string
  stage: InitiativeStageName | string
  docCount?: number
  running?: boolean
  pendingApproval: boolean
  ticketIds: string[]
  updatedAt: number
}

export interface WorkbenchView {
  version: 1
  legacy: boolean
  legacyReason?: string
  capabilities: RepoCapabilities
  stream: string
  repo: string
  instanceId: string | null
  codeStamp?: string
  remoteWrites: boolean
  githubAccount: string | null
  slots?: {
    worker: { occupied: number; limit: number; standardLimit: number }
    design: { active: number; limit: number }
  }
  tokens?: { main: number; worker: number; design: number }
  models?: { main: string | null; worker: string | null; design: string | null }
  tickets: WorkbenchTicket[]
  activeInitiatives: ActiveInitiativeSummary[]
  latestActivitySeq: number
  latestChatSeq?: number
  latest?: number
  faults: WorkbenchFault[]
  deniedTargets?: { ticketId: string; target: string }[]
}

export interface InitiativeListItem {
  id: string
  title: string
  slug: string
  stage: InitiativeStageName | string
  model?: string | null
  requestedModel?: string | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  docCount: number
  running?: boolean
  pendingApproval: boolean
  ticketCount: number
  ticketIds: string[]
}

export interface InitiativesListResponse {
  repo: string
  initiatives: InitiativeListItem[]
}

export interface InitiativeApproval {
  id: string
  initiativeId: string
  docPath: string
  sha256: string
  approver: string
  approvedAt: number
}

export type DocApprovalStatus = 'valid' | 'stale' | 'unapproved'

export const PLAN_BUNDLE_DOC_PATH = '__plan_bundle__'

export interface PlanBundleEntry {
  path: string
  sha256: string
  bytes: number
}

export interface PlanBundleSummary {
  sha256: string | null
  entries: PlanBundleEntry[]
  approvalStatus: DocApprovalStatus
  latestApproval?: InitiativeApproval | null
  legacyApproval?: InitiativeApproval | null
  requiresReapproval?: boolean
  error?: string | null
}

export interface ApprovalChainEntry {
  present: boolean
  sha256: string | null
  status: DocApprovalStatus
  approvalId: string | null
  error?: string | null
}

export interface DocTreeNode {
  name: string
  path: string
  kind: 'dir' | 'file'
  approvalStatus?: DocApprovalStatus
  inPlanBundle?: boolean
  children?: DocTreeNode[]
}

export interface InitiativeDoc {
  filename: string
  path: string
  bytes: number
  sha256: string
  content: string
  approvalStatus: DocApprovalStatus
  latestApproval?: InitiativeApproval | null
  approvalTarget?: '__plan_bundle__' | 'doc' | string
  inPlanBundle?: boolean
}

export interface ProposedTicket {
  tempId?: string
  title: string
  scope: string
  selected: boolean
}

export interface InitiativeLinkedTicket {
  ticketId: string
  taskTitle: string
  approvalId: string
  createdAt: number
  title: string
  status: string
  stage?: TicketStage
  mandate?: TicketMandate | string
}

export interface InitiativeTurn {
  id: string
  triggerId: string
  text: string
  state: string
  attempt: number
}

export interface InitiativeDetailInfo {
  id: string
  title: string
  slug: string
  stage: InitiativeStageName | string
  model?: string | null
  requestedModel?: string | null
  hasSession?: boolean
  running?: boolean
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

export interface InitiativeDetailResponse {
  repo: string
  initiative: InitiativeDetailInfo
  docs: InitiativeDoc[]
  docTree?: DocTreeNode[]
  approvals: InitiativeApproval[]
  intentSha256?: string | null
  specSha256?: string | null
  planBundleSha256?: string | null
  planBundle?: PlanBundleSummary | null
  approvalChain?: Record<string, ApprovalChainEntry>
  chainValid?: boolean
  staleDocs?: string[]
  unapprovedDocs?: string[]
  proposedTickets?: ProposedTicket[]
  tickets: InitiativeLinkedTicket[]
  turns: InitiativeTurn[]
}

export interface InitiativeMessageResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  stage: string
  turnQueueId?: string
  messageId?: string
  status: string
}

export interface InitiativeApproveResponse {
  ok: true
  initiativeId: string
  slug: string
  stage: string
  approval: InitiativeApproval
  planBundleSha256?: string | null
  proposedTickets?: ProposedTicket[]
}

export interface InitiativeSpawnTaskInput {
  title: string
  scope: string
  selected: boolean
}

export interface InitiativeSpawnResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  approvalId: string
  docPath?: string
  docSha256: string
  planBundleSha256?: string
  handoffRevision?: string
  handoffManifestSha256?: string
  stage: string
  tickets: Array<{
    ticketId: string
    triggerId: string
    title: string
    scope: string
    mandate: TicketMandate
  }>
}

export interface InitiativeArchiveResponse {
  ok: true
  id: string
  slug: string
  stage: 'archived'
  archivedAt: number
}

export interface TraceTicketInitiativeInfo {
  initiativeId: string
  slug: string
  title: string
  stage: string
  approvalId: string
  docPath: string
  docSha256: string
}

export interface TraceResponse {
  initiative?: InitiativeDetailInfo | null
  approvals?: InitiativeApproval[]
  tickets?: Array<{
    id: string
    mandate?: TicketMandate | string
    assignments?: Array<Record<string, unknown>>
    ended?: unknown
    initiative?: TraceTicketInitiativeInfo | null
    history?: unknown[]
    deliveries?: unknown[]
    tests?: unknown[]
  }>
  channel?: unknown[]
  trigger?: Record<string, unknown>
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
  status: DebugTraceStatus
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

export interface ActivitySummary {
  seq: number
  replacesSeq?: number
  instanceId: string
  owner: string
  kind: string
  status: string
  summary: string
  startedAt: number
  endedAt?: number
  durationMs?: number
  hasDetail?: boolean
  truncated?: boolean
}

export interface ActivityDetailEntry extends ActivitySummary {
  detail?: string
}

export interface ActivityListResponse {
  instanceId: string
  latestSeq: number
  items: ActivitySummary[]
}

export interface ActivityDetailResponse {
  instanceId: string
  entry: ActivityDetailEntry | null
}

export type WorkspaceChangesState = 'ok' | 'missing' | 'no-git'

export interface ChangedFileSummary {
  path: string
  status: string
  additions: number
  deletions: number
  binary: boolean
}

export interface FileDiffItem {
  path: string
  patch: string
  truncated: boolean
  binary: boolean
}

export interface TicketChangesResponse {
  ticket: string
  state: WorkspaceChangesState
  baseCommit: string | null
  baseBranch: string | null
  branch: string | null
  baseTree: string | null
  files: ChangedFileSummary[]
  diffs: FileDiffItem[]
  truncated: boolean
}

export interface ReviewCommentPayload {
  path: string
  startLine: number
  endLine: number
  excerpt?: string
  comment: string
}

export interface StagedReviewComment {
  id: string
  path: string
  startLine: number
  endLine: number
  excerpt: string
  comment: string
}

export type ReviewStrategy = 'strict' | 'force-with-context'

export interface ReviewReceipt {
  ok: true
  id: string
  ticket: string
  baseTree: string
  currentBaseTree?: string | null
  strategy: ReviewStrategy
  status: 'queued' | 'paused'
  count: number
  triggerId: string
}

export interface ReviewConflict {
  ok: false
  conflict: true
  code: 'BASE_TREE_CONFLICT'
  error: string
  ticket: string
  requestedBaseTree: string
  currentBaseTree: string | null
  workspaceState: WorkspaceChangesState
}

export interface GrantCheckResponse {
  repository: string
  githubAccount: string | null
  configured: boolean
  verified: boolean
  canPush: boolean
  remoteWrites: boolean
  reason?: string
}

export interface RetryResponse {
  retried: string
  assignmentId: string | null
  status: string
}

export interface OptimisticMessage {
  clientId: string
  text: string
  kind: 'user' | 'answer'
  ticketId?: string
  status: 'sending' | 'error'
  error?: string
  createdAt: number
}

export type StreamConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'unauthorized' | 'error'

export interface SSEInstanceResetPayload {
  repoKey: string
  repository: string
  previousInstanceId: string | null
  instanceId: string
  reason: string
}

export interface SSERepoStatePayload {
  repoKey: string
  repository: string
  state: RepoState
  legacy: boolean
  legacyReason?: string
  error?: string
  lastError?: string
  capabilities: RepoCapabilities
  instanceId: string | null
  staleCode?: boolean
}

export interface SSEWorkbenchUpdatePayload {
  repoKey: string
  repository: string
  view: WorkbenchView
}

export interface SSEChatEventsPayload {
  repoKey: string
  repository: string
  stream: string
  latest: number
  items: ChatEvent[]
}

export interface SSEActivityBatchPayload {
  repoKey: string
  repository: string
  instanceId: string
  latestSeq: number
  items: ActivitySummary[]
}

export interface SSEInitiativeUpdatePayload {
  repoKey: string
  repository: string
  initiatives: ActiveInitiativeSummary[]
}

export type DebugTraceStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted'

export interface DebugTraceModelSummary {
  component: string
  role: string
  provider: string
  model: string
}

export interface DebugTraceUsage {
  totalTokens: number
  inputTokens: number | null
  cachedInputTokens: number | null
  cacheWriteInputTokens: number | null
  outputTokens: number | null
  reasoningOutputTokens: number | null
  cacheHitRate: number | null
}

export interface DebugTraceSummary {
  id: string
  chatMessageId?: string | null
  outputMessageIds?: string[]
  source: 'chat' | 'initiative_followup' | 'answer'
  question: string
  createdAt: number
  status: DebugTraceStatus
  durationMs: number | null
  routeKind: string | null
  routeReason: string | null
  initiative: { id: string; title: string; slug: string; stage: string } | null
  ticketIds: string[]
  components: string[]
  models: DebugTraceModelSummary[]
  toolCounts: Record<string, number>
  totalToolCalls: number
  totalTokens: number
  usage?: DebugTraceUsage | null
  errorCount: number
  hasRecordedSpans: boolean
}

export interface DebugTracesListResponse {
  repo: string
  provider: string
  traces: DebugTraceSummary[]
}

export interface DebugTraceToolSpan {
  id: string
  seq: number
  component: string
  role: string
  tool: string
  provider: string | null
  model: string | null
  status: DebugTraceStatus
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

export interface DebugTraceTurnGroup {
  id: string
  seq: number
  component: string
  role: string
  owner: string
  name: string
  provider: string | null
  model: string | null
  requestedModel: string | null
  status: DebugTraceStatus
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  tokens: number | null
  usage?: DebugTraceUsage | null
  assignmentId: string | null
  initiativeId: string | null
  ticketId: string | null
  request: unknown
  requestTruncated: boolean
  error: string | null
  inferred: boolean
  tools: DebugTraceToolSpan[]
}

export interface DebugTraceDetail {
  repo: string
  summary: DebugTraceSummary
  decision: {
    id: string
    evalId: string | null
    kind: string
    reason: string | null
    ticketId: string | null
    at: string
  } | null
  turns: DebugTraceTurnGroup[]
  outputs: Array<{
    id: string
    seq: number
    kind: string
    text: string
    ticket?: string | null
    initiative?: string | null
  }>
  tests: TicketTestRun[]
  faults: WorkbenchFault[]
}
