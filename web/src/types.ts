export type RepoState = 'stopped' | 'starting' | 'connected' | 'legacy' | 'error'

export type Role =
  | 'main'
  | 'design'
  | 'worker'
  | 'evaluator'
  | 'researcher'
  | 'verifier-test'
  | 'verifier-check'

export const ALL_ROLES: readonly Role[] = [
  'main',
  'design',
  'worker',
  'evaluator',
  'researcher',
  'verifier-test',
  'verifier-check',
] as const

export const MVP1_EXTENDED_ROLES: readonly Role[] = [
  'evaluator',
  'researcher',
  'verifier-test',
  'verifier-check',
] as const

export interface RepoCapabilities {
  workbenchView: boolean
  activity: boolean
  changes: boolean
  review: boolean
  retry: boolean
  grantCheck: boolean
  initiatives?: boolean
  mvp1?: boolean
  mvp2?: boolean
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
  pendingGateCount?: number
  behindBaseCount?: number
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
  deliverableId?: string | null
  revisionId?: string | null
  supersededByTicketId?: string | null
  supersedesTicketId?: string | null
  verification?: TicketVerificationSummary | null
  behindBase?: boolean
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

export interface DeliverableCountsSummary {
  total: number
  pending: number
  waiting: number
  blocked: number
  spawned: number
  merged: number
}

export interface ActiveInitiativeSummary {
  id: string
  title: string
  slug: string
  stage: InitiativeStageName | string
  docCount?: number
  running?: boolean
  pendingApproval: boolean
  pendingGateCount?: number
  behindBaseCount?: number
  blockedDeliverableCount?: number
  deliverableCounts?: DeliverableCountsSummary
  waiverCount?: number
  activeRevisionId?: string | null
  draftRevisionId?: string | null
  draftStage?: RevisionDraftStage | string | null
  downstreamFrozen?: boolean
  integrationBranch?: string | null
  integrationBranchMode?: IntegrationBranchMode
  ticketIds: string[]
  updatedAt: number
}

export interface SdlcSourceSummary {
  source: 'vendor' | 'designSkillsDir' | null
  root: string | null
  revision: string | null
  available: boolean
  error: string | null
}

export type InitiativeWaiverKind =
  | 'stage'
  | 'structure'
  | 'eval'
  | 'verifier'
  | 'dependency'
  | 'base_drift'

export type InitiativeEvalVerdict = 'READY' | 'NOT READY' | 'infra_error'
export type InitiativeEvalBlockerClass = 'none' | 'doc_omission' | 'human_decision' | 'contradiction'

export type InitiativeDeliverableStatus =
  | 'pending'
  | 'waiting_gate'
  | 'waiting_dependency'
  | 'blocked_base_drift'
  | 'blocked_upstream'
  | 'spawned'
  | 'merged'
  | 'superseded'

export type InitiativeGateStatus = 'pending' | 'approved'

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

export interface InitiativeEvalFinding {
  severity: 'BLOCKER' | 'IMPORTANT' | 'NIT'
  dimension?: string
  summary: string
  evidence?: string
  recommendation?: string
}

export interface InitiativeEvalRecord {
  id: string
  initiativeId: string
  docPath: string
  targetSha256: string
  verdict: InitiativeEvalVerdict
  score: number | null
  dimensionScores: Record<string, number>
  findings: InitiativeEvalFinding[]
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

export interface InitiativeExecutionReport {
  id: string
  initiativeId: string
  deliverableId: string
  ticketId: string
  revisionId: string
  summary: string
  filesChanged: string[]
  testsRun: Array<string | { command: string; status?: string; summary?: string }>
  followups: string[]
  reportMarkdown: string
  createdAt: number
}

export interface WorktreePreflightResult {
  isGitRepo: boolean
  clean: boolean
  code: 'OK' | 'DIRTY_WORKTREE' | 'UNPUSHED_COMMITS'
  dirtyFiles: string[]
  ignoredInitiativeFiles: string[]
  unpushedCommits: number
  upstreamRef: string | null
  message: string | null
}

export interface BaseDriftResult {
  state: 'no_drift' | 'non_conflicting_drift' | 'conflicting_drift'
  plannedBaseCommit: string | null
  actualBaseCommit: string | null
  baseBranch: string | null
  changedFiles: string[]
  conflictingFiles: string[]
  summary: string | null
}

export interface PlanGraphIssue {
  code: string
  message: string
  file?: string
  id?: string
  details?: Record<string, unknown>
}

export interface PlanTaskNode {
  id: string
  file: string
  title: string
  status: string
  deliverableId: string
  parent?: string | null
  dependsOn: string[]
  parallelGroup?: string | null
  expectedWriteSet: string[]
  protectedFiles: string[]
  verifyCommands: string[]
  testFiles?: string[]
  allowedTestPaths: string[]
  readonlyTestOnly?: boolean
}

export interface PlanDeliverableNode {
  id: string
  summary: string
  taskIds: string[]
  tasks?: PlanTaskNode[]
  dependsOn: string[]
  gateAfter: string | null
  expectedWriteSet: string[]
  protectedFiles: string[]
  verifyCommands: string[]
  testFiles?: string[]
  allowedTestPaths: string[]
  readonlyTestOnly?: boolean
}

export interface PlanGateNode {
  id: string
  dependsOn: string[]
  evidence: string
  unlocks: string[]
  isTerminal?: boolean
}

export interface PlanGraphSummary {
  ok: boolean
  issues: PlanGraphIssue[]
  planType?: string | null
  deliverableMapHeading?: string
  deliverables: PlanDeliverableNode[]
  gates: PlanGateNode[]
  tasks: PlanTaskNode[]
  bundleSha256: string | null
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
  sdlcSource?: SdlcSourceSummary
  pendingGateCount?: number
  behindBaseCount?: number
  slots?: {
    worker: { occupied: number; limit: number; standardLimit: number }
    design: { active: number; limit: number }
    evaluator?: { active: number; limit: number }
    researcher?: { active: number; limit: number }
    verifier?: { active: number; limit: number }
  }
  tokens?: Partial<Record<Role, number>> & { main: number; worker: number; design: number }
  usageByRole?: Partial<Record<Role, number>>
  latencyByRole?: Partial<Record<Role, RoleLatencyMetrics>>
  models?: Partial<Record<Role, string | null>> & {
    main: string | null
    worker: string | null
    design: string | null
  }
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
  pendingGateCount?: number
  behindBaseCount?: number
  blockedDeliverableCount?: number
  activeRevisionId?: string | null
  draftRevisionId?: string | null
  draftStage?: RevisionDraftStage | string | null
  downstreamFrozen?: boolean
  integrationBranch?: string | null
  integrationBranchMode?: IntegrationBranchMode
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
  deliverableId?: string
  title: string
  scope: string
  tasks?: string[]
  dependsOn?: string[]
  gateAfter?: string | null
  expectedWriteSet?: string[]
  protectedFiles?: string[]
  allowedTestPaths?: string[]
  verifyCommands?: string[]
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
  deliverableId?: string | null
  revisionId?: string | null
  supersededByTicketId?: string | null
  supersedesTicketId?: string | null
  verification?: TicketVerificationSummary | null
  behindBase?: boolean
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

export interface InitiativeLatestEvals {
  'intent.md': InitiativeEvalRecord | null
  'spec.md': InitiativeEvalRecord | null
  '__plan_bundle__': InitiativeEvalRecord | null
}

export interface InitiativeDetailResponse {
  repo: string
  sdlcSource?: SdlcSourceSummary
  initiative: InitiativeDetailInfo
  docs: InitiativeDoc[]
  docTree?: DocTreeNode[]
  approvals: InitiativeApproval[]
  waivers?: InitiativeWaiver[]
  evals?: InitiativeEvalRecord[]
  latestEvals?: InitiativeLatestEvals
  deliverables?: InitiativeDeliverable[]
  allDeliverables?: InitiativeDeliverable[]
  gates?: InitiativeGate[]
  reports?: InitiativeExecutionReport[]
  revisions?: InitiativeRevision[]
  activeRevision?: InitiativeRevision | null
  draftRevision?: InitiativeRevision | null
  downstreamFrozen?: boolean
  integrationBranch?: IntegrationBranchSummary | null
  pendingGateCount?: number
  behindBaseCount?: number
  blockedDeliverableCount?: number
  planGraph?: PlanGraphSummary | null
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

export interface InitiativePlanPreviewResponse {
  ok: boolean
  repo: string
  initiativeId: string
  slug: string
  planBundleSha256: string | null
  issues: PlanGraphIssue[]
  graph: {
    planType: string | null
    deliverableMapHeading: string
    bundleSha256: string
    deliverables: PlanDeliverableNode[]
    gates: PlanGateNode[]
    tasks: PlanTaskNode[]
  } | null
  wave1DeliverableIds: string[]
  preflight: {
    worktree: WorktreePreflightResult
    plannedBaseCommit: string | null
    baseDriftByDeliverable: Record<string, BaseDriftResult>
  }
  chainValid: boolean
  staleDocs: string[]
  unapprovedDocs: string[]
  latestPlanEval: InitiativeEvalRecord | null
  waivers: InitiativeWaiver[]
  evalsCount: number
}

export interface InitiativeWaivePayload {
  repository: string
  id: string
  kind: InitiativeWaiverKind
  target: string
  targetSha256?: string
  reason: string
  waivedBy?: string
  waiverId?: string
}

export interface InitiativeWaiveResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  waiver: InitiativeWaiver
  header:
    | string
    | { specification: string; specificationVersion: string; lines: string }
    | null
}

export interface InitiativeEvalPayload {
  repository: string
  id: string
  docPath: 'intent.md' | 'spec.md' | '__plan_bundle__'
  workType?: 'project' | 'feature' | 'improvement' | 'bug'
  autoRevise?: boolean
}

export interface InitiativeEvalResponse {
  ok: boolean
  id: string
  initiativeId: string
  slug: string
  docPath: string
  targetSha256: string
  status: 'ready' | 'needs_human_decision' | 'max_rounds_reached' | 'infra_error' | 'not_ready'
  eval: InitiativeEvalRecord
  rounds: InitiativeEvalRecord[]
  autoRevised: boolean
  autoRevisionNoChange?: boolean
  roundsUsed: number
  maxRounds: number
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
  evalId?: string | null
  evalWaiverId?: string | null
  proposedTickets?: ProposedTicket[]
  proposedDeliverables?: PlanDeliverableNode[]
  proposedGates?: PlanGateNode[]
  revisionApproval?: InitiativeRevisionApprovalSummary
  unlockedDeliverables?: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables?: Array<{ deliverableId: string; status: string; reason: string }>
}

// ================= MVP-2 FROZEN CONTRACT TYPES =================

export type RevisionStatus = 'draft' | 'approved' | 'superseded' | 'cancelled'
export type RevisionDraftStage = 'intent' | 'spec' | 'plan' | 'awaiting_approval'
export type IntegrationBranchMode = 'none' | 'created' | 'attached'

export type VerificationStage = 'protected_diff' | 'test' | 'check' | 'waived'
export type VerificationVerdict =
  | 'pass'
  | 'pass-with-followups'
  | 'fail-rework'
  | 'fail-drift'
  | 'infra_error'
  | 'waived'

export interface InitiativeRevision {
  id: string
  initiativeId: string
  revisionNumber: number
  revisionId: string
  status: RevisionStatus
  draftStage: RevisionDraftStage | null
  snapshotDir: string | null
  planBundleSha256: string | null
  baseCommit: string | null
  integrationBranch: string | null
  integrationBranchMode: IntegrationBranchMode | null
  integrationBranchCreatedByHost: boolean
  reason: string | null
  actor: string | null
  createdAt: number
  updatedAt: number
  approvedAt: number | null
  cancelledAt: number | null
  supersededAt: number | null
  idempotencyKey: string | null
  payloadHash: string | null
}

export interface IntegrationBranchSummary {
  revisionId: string | null
  branch: string | null
  mode: IntegrationBranchMode
  createdByHost: boolean
}

export interface VerifierBlocker {
  severity: 'BLOCKER' | 'IMPORTANT' | 'NIT'
  summary: string
  file?: string
  evidence?: string
  recommendation?: string
}

export interface VerifierDriftItem {
  kind: 'protected_file' | 'spec_drift' | 'plan_drift' | 'decision_drift' | 'scope_creep'
  summary: string
  file?: string
  pattern?: string
  evidence?: string
}

export interface TicketVerificationRecord {
  id: string
  ticketId: string
  initiativeId: string | null
  deliverableId: string | null
  revisionId: string | null
  commit: string
  tree: string
  bundleSha256: string
  stage: VerificationStage
  verdict: VerificationVerdict
  round: number
  blockers: VerifierBlocker[]
  driftItems: VerifierDriftItem[]
  commandsRun: string[]
  addedTestFiles: string[]
  whatWasNotChecked: string
  waiverId: string | null
  reportPath: string | null
  patchPath: string | null
  report?: string | null
  patchSummary?: string | null
  threadId: string | null
  model: string | null
  securityViolation: boolean
  idempotencyKey: string | null
  payloadHash: string | null
  createdAt: number
  completedAt: number | null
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

export interface RoleLatencyMetrics {
  count: number
  totalDurationMs: number
  avgDurationMs: number | null
}

export interface AffectedRunningDeliverable {
  deliverableId: string
  oldRevisionId: string
  ticketId: string
  changedInNewRevision: boolean
  summary: string
}

export interface InitiativeRevisionApprovalSummary {
  approvedRevision: InitiativeRevision
  supersededRevision: InitiativeRevision
  immutableRunningDeliverables: InitiativeDeliverable[]
  affectedRunningDeliverables: AffectedRunningDeliverable[]
  supersededUnspawnedDeliverables: InitiativeDeliverable[]
  rearrangedDeliverables: InitiativeDeliverable[]
  downstreamFrozen: false
}

export interface InitiativeRevisionCreatePayload {
  repository: string
  id: string
  draftStage?: RevisionDraftStage
  reason?: string
  actor?: string
  baseCommit?: string
}

export interface InitiativeRevisionCreateResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  stage: string
  revision: InitiativeRevision
  frozenRevision: InitiativeRevision
  downstreamFrozen: true
}

export interface InitiativeRevisionCancelPayload {
  repository: string
  id: string
  revisionId?: string
  reason?: string
  actor?: string
}

export interface InitiativeRevisionCancelResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  cancelledRevision: InitiativeRevision
  restoredRevision: InitiativeRevision
  restoredFiles: string[]
  removedFiles: string[]
  downstreamFrozen: false
  unlockedDeliverables: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables: Array<{ deliverableId: string; status: string; reason: string }>
}

export interface InitiativeTicketSupersedePayload {
  repository: string
  id: string
  reason: string
  actor?: string
  targetRevisionId?: string
  includePriorPatch?: boolean
}

export interface InitiativeTicketSupersedeResponse {
  ok: true
  id: string
  initiativeId: string
  oldTicketId: string
  newTicketId: string
  oldRevisionId: string | null
  targetRevisionId: string
  deliverableId: string | null
  stopped: true
  remotePrClosed: false
  remoteBranchDeleted: false
  priorPatchPath: string | null
  handoffPriorPatch: string | null
  priorPatchBytes: number
  priorPatchTruncated: boolean
  reason: string
  actor: string
  createdAt: number
}

export interface InitiativeIntegrationBranchConfirm {
  repository: string
  account: string
  branch: string
}

export interface InitiativeIntegrationBranchPayload {
  repository: string
  id: string
  action: 'create' | 'attach' | 'disable'
  branch?: string
  baseCommit?: string
  confirm?: InitiativeIntegrationBranchConfirm
}

export interface InitiativeIntegrationBranchResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  action: 'create' | 'attach' | 'disable'
  integrationBranch: string | null
  mode: IntegrationBranchMode
  createdByHost: boolean
  baseCommit: string | null
  ref: string | null
  repository: string
  account: string | null
}

export interface TicketVerifyActiveJob {
  runId: string
  commitSha: string
  treeSha: string
  bundleSha256: string
  state: 'queued' | 'running'
  createdAt: number
  updatedAt: number
}

export interface TicketVerifyGateStatus {
  allowed: boolean
  reason: 'verified' | 'waived' | 'VERIFICATION_REQUIRED'
  verification: TicketVerificationRecord | null
  waiverId: string | null
}

export interface TicketVerifyStatusResponse {
  ok: true
  ticketId: string
  initiativeId: string | null
  deliverableId: string | null
  revisionId: string | null
  reworkRounds: number
  maxReworkRounds: number
  activeJob: TicketVerifyActiveJob | null
  latest: TicketVerificationRecord | null
  records: TicketVerificationRecord[]
  gate: TicketVerifyGateStatus | null
  verifierActive: number
  verifierQueued: number
}

export interface TicketVerifyRunPayload {
  repository: string
  id: string
  action: 'run'
  summary?: string
  wait?: boolean
}

export interface TicketVerifyRunResponse {
  ok: true
  id: string
  runId: string
  ticketId: string
  status: 'queued' | 'running'
  commit: string
  tree: string
  bundleSha256: string
  next?: string
}

export interface TicketVerifyWaivePayload {
  repository: string
  id: string
  action: 'waive'
  reason: string
  actor?: string
  waiverId?: string
  commit?: string
  tree?: string
  bundleSha256?: string
}

export interface TicketVerifyWaiveResponse {
  ok: true
  id: string
  ticketId: string
  waiverId: string
  verification: TicketVerificationRecord
}

export interface InitiativeSpawnDeliverableInput {
  deliverableId: string
  selected?: boolean
  title?: string
  scope?: string
  humanNarrowing?: string
  expectedWriteSet?: string[]
  protectedFiles?: string[]
  gateAfter?: string | null
  skipGate?: boolean
}

export interface InitiativeSpawnTaskInput {
  deliverableId?: string
  title: string
  scope: string
  selected: boolean
  humanNarrowing?: string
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
    deliverableId?: string
    title: string
    scope: string
    mandate: TicketMandate
  }>
  deliverables?: InitiativeDeliverable[]
  gates?: InitiativeGate[]
  skippedDeliverables?: string[]
  baseDriftSummary?: string | null
}

export interface InitiativeGateApprovePayload {
  repository: string
  id: string
  gateId: string
  revisionId?: string
  planBundleSha256?: string
  note?: string
  approver?: string
}

export interface InitiativeGateApproveResponse {
  ok: true
  id: string
  initiativeId: string
  slug: string
  stage: InitiativeStageName | string
  gate: InitiativeGate
  unlockedDeliverables: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables: Array<{ deliverableId: string; status: string; reason: string }>
  completed: boolean
}

export type DeliverableRecoveryAction =
  | 'retry_upstream'
  | 'waive_dependency'
  | 'waive_base_drift'
  | 'retry_unlock'
  | 'reopen_design'

export interface InitiativeDeliverableRecoverPayload {
  repository: string
  id: string
  deliverableId: string
  action: DeliverableRecoveryAction
  upstreamDeliverableId?: string
  reason?: string
  actor?: string
  revisionId?: string
}

export interface InitiativeDeliverableRecoverResponse {
  ok: true
  id: string
  initiativeId: string
  action: string
  deliverable: InitiativeDeliverable
  waiver?: InitiativeWaiver
  upstreamDeliverable?: InitiativeDeliverable
  replacementTicket?: {
    ticketId: string
    triggerId: string
    deliverableId: string
    title: string
    scope: string
    mandate: TicketMandate
  }
  unlockedDeliverables?: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables?: Array<{ deliverableId: string; status: string; reason: string }>
  note?: string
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

export interface TraceTicketDeliverableInfo {
  deliverableId: string
  revisionId: string
  status: string
  behindBase: boolean
  blockedReason: string | null
  supersededByTicketId?: string | null
  executionReport?: InitiativeExecutionReport | null
}

export interface TraceResponse {
  sdlcSource?: SdlcSourceSummary
  models?: Partial<Record<Role, string | null>>
  usageByRole?: Partial<Record<Role, number>>
  latencyByRole?: Partial<Record<Role, RoleLatencyMetrics>>
  slots?: WorkbenchView['slots']
  initiative?: InitiativeDetailInfo | null
  approvals?: InitiativeApproval[]
  waivers?: InitiativeWaiver[]
  evals?: InitiativeEvalRecord[]
  deliverables?: InitiativeDeliverable[]
  gates?: InitiativeGate[]
  reports?: InitiativeExecutionReport[]
  revisions?: InitiativeRevision[]
  activeRevision?: InitiativeRevision | null
  draftRevision?: InitiativeRevision | null
  downstreamFrozen?: boolean
  integrationBranch?: IntegrationBranchSummary | null
  pendingGateCount?: number
  behindBaseCount?: number
  tickets?: Array<{
    id: string
    mandate?: TicketMandate | string
    assignments?: Array<Record<string, unknown>>
    ended?: unknown
    initiative?: TraceTicketInitiativeInfo | null
    deliverable?: TraceTicketDeliverableInfo | null
    supersedesTicketId?: string | null
    integration?: { sourceBranch: string; baseBranch: string; role: string } | null
    verification?: TicketVerificationSummary | null
    verifications?: TicketVerificationRecord[]
    reworkRounds?: number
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
  usageByRole?: Partial<Record<Role, number>>
  latencyByRole?: Partial<Record<Role, RoleLatencyMetrics>>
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
