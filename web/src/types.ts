export type RepoState = 'stopped' | 'starting' | 'connected' | 'legacy' | 'error'

export interface RepoCapabilities {
  workbenchView: boolean
  activity: boolean
  changes: boolean
  review: boolean
  retry: boolean
  grantCheck: boolean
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
}

export interface ConfigWarning {
  path: string
  reason: string
}

export interface ReposDiscoveryResponse {
  repos: RepoSummary[]
  configWarnings: ConfigWarning[]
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

export interface WorkbenchView {
  version: 1
  legacy: boolean
  legacyReason?: string
  capabilities: RepoCapabilities
  stream: string
  repo: string
  instanceId: string | null
  remoteWrites: boolean
  githubAccount: string | null
  slots?: {
    worker: { occupied: number; limit: number; standardLimit: number }
    design: { active: number; limit: number }
  }
  tokens?: { main: number; worker: number; design: number }
  models?: { main: string | null; worker: string | null; design: string | null }
  tickets: WorkbenchTicket[]
  activeInitiatives: unknown[]
  latestActivitySeq: number
  latestChatSeq?: number
  latest?: number
  faults: WorkbenchFault[]
  deniedTargets?: { ticketId: string; target: string }[]
}

export interface ChatEvent {
  seq: number
  id: string
  kind: string
  text: string
  ticket?: string
}

export interface ActivitySummary {
  seq: number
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
