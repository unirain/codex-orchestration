# MVP-2 Frozen Host & Web Gateway REST/SSE API Contract

- **Feature**: `design-to-impl-pipeline` (`FEAT-001` · `D-006` / `TASK-012`)
- **Contract Status**: **FROZEN FOR `GATE-004` SIGN-OFF** (authoritative shared contract for parallel `PG-MVP2-APP`: `TASK-013` Web Gateway & `TASK-014` Web SPA)
- **Additive Over**: [api-contract-mvp1.md](api-contract-mvp1.md) (100% backward compatible with Phase A, Phase B, MVP-0, and MVP-1 commands & payloads)
- **SQLite Format Version**: `6` (automatic `0600` `.v5-*.backup` via `VACUUM INTO`, zero changes to `domain_*` tables; adds `host_initiative_revisions`, `host_ticket_verifications`, and `host_verifier_jobs`)
- **Host Compatibility**: Strictly additive over MVP-1; MVP-1-only, Phase B-only, and Phase A (`legacy`) hosts continue to connect and degrade gracefully without disturbing other repositories in `RepoPool`.

---

## 1. Security, Transport, and Idempotency Invariants

1. **Loopback & Same-Origin**: All `/api/v1/*` routes remain bound to `127.0.0.1`, require valid loopback `Host`, authenticated `HttpOnly` session cookie (`UNAUTHORIZED` 401), and for every `POST` route require same-origin `Origin`/`Referer` (`FORBIDDEN_ORIGIN` 403), valid `X-CSRF-Token` (`INVALID_CSRF` 403), and exact `body.repository === entry.repository` (`REPO_MISMATCH` 400).
2. **Zero Secret / Bearer Leakage**: Single-repository Host Bearer tokens (`instance.json`), configured model API keys, and dedicated GitHub tokens must NEVER appear in Gateway HTTP responses, SSE frames, revision patches, verification reports, or error payloads.
3. **Passive Read Zero-Turn Guarantee**: Every `GET` endpoint (including `GET .../tickets/{ticketId}/verify`, `GET .../workbench`, `GET .../initiatives/{id}`, `GET .../trace`, `GET .../traces`) is strictly read-only and triggers **zero** LLM turns, **zero** containers, and **zero** disk/remote mutations.
4. **Client Idempotency**: All 5 new MVP-2 mutating commands require a client-supplied stable idempotency key `id`:
   - Same `id` + identical canonical payload → returns HTTP `200` with the original persisted receipt (zero duplicate spawns, branch creations, or waivers).
   - Same `id` + altered payload → returns HTTP `409` with `{ code: "IDEMPOTENCY_CONFLICT", error: "..." }`.
5. **Human-In-The-Loop Safety Invariants (`BR-005`, `BR-007`, `BR-008`, `SEC-005`)**:
   - `initiative-integration-branch` (`action: 'create'`) MUST require an active `grant`, dedicated `gh` account identity, and exact confirmation payload `{ repository, account, branch }` — **zero remote writes** if any precondition fails.
   - `initiative-ticket-supersede` uses strict `stop` semantics on the old ticket — **never closes the remote GitHub PR or deletes the remote branch** (`remotePrClosed: false`, `remoteBranchDeleted: false`).
   - `Verifier` rework loop is bounded at `<= 2` auto-rework rounds; human manual `pause` 100% preempts automatic rework; `protectedFiles` hits and `fail-drift` stop immediately with zero auto-rework.

---

## 2. Capability Detection & `legacy` / MVP-1 Host Degradation (`TASK-013` `src/web/pool.ts`)

Extend `RepoCapabilities` in `src/web/pool.ts` additively:

```ts
export interface RepoCapabilities {
  workbenchView: boolean
  activity: boolean
  changes: boolean
  review: boolean
  retry: boolean
  grantCheck: boolean
  initiatives: boolean
  mvp1: boolean
  /** True when the connected single-repo host supports MVP-2 Revisions, Two-Stage Verifier, Researcher, and Integration Branch commands. */
  mvp2: boolean
}
```

### Detection Rule in `RepoPool.attachEndpoint()`
- A connected host has `capabilities.mvp2 = true` iff `capabilities.mvp1 === true` AND `workbench-view` returns `latencyByRole` (an object) AND `slots.researcher` AND `slots.verifier` — **zero extra RPC round-trips needed**!
- Older MVP-1 hosts (`capabilities.mvp1 === true`, no `latencyByRole`) set `capabilities.mvp2 = false` while keeping `state = 'connected'`.
- Older Phase B / Phase A / legacy hosts keep `capabilities.mvp2 = false`.
- When a client calls any MVP-2-only route on a repo with `capabilities.mvp2 === false` (or if the host rejects with `Unknown command` / `Unknown operation`), the Gateway MUST return HTTP `422` `{ code: "LEGACY_HOST", error: "Connected host does not support MVP-2 revision/verification/integration-branch commands" }` and MUST NOT mark the repo `state = 'error'` or disturb other repos in the pool.

---

## 3. Canonical Error Code → HTTP Status Mapping (`TASK-013` `mapHostRejection`)

All MVP-1 error mappings from [api-contract-mvp1.md §3](api-contract-mvp1.md#3-canonical-error-code--http-status-mapping-task-007-maphostrejection) remain unchanged. Add the following MVP-2 canonical codes (every Host error message starts with `<CODE>:`):

| Error Code | HTTP Status | Source / Meaning |
|---|---:|---|
| `INVALID_ARGUMENT` | `400` | Missing or malformed required argument on MVP-2 command |
| `INVALID_BRANCH_NAME` | `400` | Integration branch name rejected by `assertValidBranchName` (e.g., `-`-prefixed, `..`, `refs/`, invalid segment) |
| `INVALID_BASE_COMMIT` | `400` | `baseCommit` is not a valid 40-char hexadecimal SHA |
| `INVALID_BASE_REF` | `400` | Target base ref cannot resolve a valid merge-base for 3-dot diff |
| `ILLEGAL_DRAFT_STAGE_TRANSITION` | `400` | Attempted illegal `draftStage` transition while editing a draft revision |
| `UNSAFE_PATH` | `400` | Unsafe or non-regular path encountered during snapshot/patch operation |
| `GRANT_REQUIRED` | `403` | `initiative-integration-branch` (`action: 'create'`) attempted without active remote write `grant` (zero remote writes) |
| `CONFIRMATION_REQUIRED` | `403` | `initiative-integration-branch` missing or mismatched `{ repository, account, branch }` human confirmation payload (zero remote writes) |
| `SYMLINK_ESCAPE` | `403` | Symbolic link detected in controlled initiative directory or snapshot chain during restore/export (fail-closed) |
| `VERIFIER_SECURITY_VIOLATION` | `403` | Stage 1 `verifier-test` tampered with `HEAD`, escaped symlinks, or wrote outside `allowedTestPaths` |
| `COLD_CONTEXT_REUSE_VIOLATION` | `403` | Stage 2 `verifier-check` attempted to reuse a previous thread ID |
| `REVISION_NOT_FOUND` | `404` | Specified `revisionId` does not exist for this initiative |
| `BRANCH_NOT_FOUND` | `404` | `initiative-integration-branch` (`action: 'attach'`) target branch does not exist on remote |
| `DRAFT_REVISION_ALREADY_EXISTS` | `409` | Attempted `initiative-revision-create` while an active `draft` revision is already open |
| `NO_ACTIVE_DRAFT_REVISION` | `409` | Attempted `initiative-revision-cancel` or draft approval without an open `draft` revision |
| `REVISION_PRECONDITION_FAILED` | `409` | Missing approved baseline revision or invalid state for revision/integration-branch operation |
| `TICKET_ALREADY_MERGED` | `409` | Attempted `initiative-ticket-supersede` on a ticket that is already `merged` |
| `BRANCH_ALREADY_EXISTS` | `409` | `initiative-integration-branch` (`action: 'create'`) target branch already exists on remote (zero overwrite) |
| `VERIFICATION_REQUIRED` | `409` | Derived ticket attempted `orchestrator_deliver(draft: false)` or `orchestrator_report(state: 'ready')` without a fresh passing two-stage verification or explicit human waiver matching `(commit, tree, bundleSha256)` |
| `COMMIT_MISMATCH` | `409` | Worktree HEAD commit/tree changed relative to expected verification target |
| `SNAPSHOT_UNAVAILABLE` | `409` | Frozen `rev-n` snapshot missing or unreadable before draft creation / cancel restore / approval |
| `SNAPSHOT_CORRUPTED` | `409` | Frozen `rev-n` file digest mismatch detected before restore/approval (fail-closed) |
| `GITHUB_NOT_CONFIGURED` | `422` | `initiative-integration-branch` (`action: 'create'`) requested on a repository without a dedicated GitHub config |
| `DOCKER_UNAVAILABLE` | `503` | Stage 1 `verifier-test` failed closed because local Docker daemon is unavailable (never falls back to host shell) |

---

## 4. Shared MVP-2 Types

```ts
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
  revisionId: string // e.g. 'rev-1', 'rev-2'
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
  stage: string // VerificationStage | 'queued'
  verdict: string // VerificationVerdict | 'pending'
  round: number
  maxRounds: number // 2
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
  activeJobStatus: string | null // 'queued' | 'running' | null
  updatedAt: number
}

export interface RoleLatencyMetrics {
  count: number
  totalDurationMs: number
  avgDurationMs: number | null
}
```

---

## 5. Endpoint & Host Command Reference

### 5.1 `POST /api/v1/repos/{repo}/initiatives/{id}/revisions` → Host `initiative-revision-create`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Timeout**: standard (`30_000 ms`).
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  draftStage?: 'intent' | 'spec' | 'plan' | 'awaiting_approval' // default 'spec'
  reason?: string
  actor?: string
  baseCommit?: string
}
```
- **Host Request**: `{ repo, id, initiative, draftStage?, reason?, actor?, baseCommit? }`
- **Behavior**: Creates `rev-(n+1)` (`status = 'draft'`) and IMMEDIATELY freezes pending downstream Deliverable unlocks of `rev-n` (`downstreamFrozen: true`), keeping `Initiative.stage === 'executing'` and all running/paused tickets immutable.
- **Response (`200`)**:
```ts
{
  ok: true
  id: string
  initiativeId: string
  slug: string
  stage: string // stays 'executing'
  revision: InitiativeRevision
  frozenRevision: InitiativeRevision
  downstreamFrozen: true
}
```

### 5.2 `POST /api/v1/repos/{repo}/initiatives/{id}/revisions/cancel` → Host `initiative-revision-cancel`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Timeout**: standard (`30_000 ms`).
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  revisionId?: string // optional verification of active draft revisionId
  reason?: string
  actor?: string
}
```
- **Host Request**: `{ repo, id, initiative, revisionId?, reason?, actor? }`
- **Behavior**: Marks active draft `cancelled`, atomically restores `docs/initiatives/{slug}/` byte-for-byte from frozen `{stateDir}/initiatives/{id}/revisions/rev-{n}/` (deleting draft-only files & failing closed on any symlink/corruption), unfreezes `rev-n`, and immediately reconciles eligible downstream Deliverables.
- **Response (`200`)**:
```ts
{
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
```

### 5.3 `POST /api/v1/repos/{repo}/initiatives/{id}/approve` → Host `initiative-approve` (Draft Revision Promotion)
- **Existing MVP-1 route**, additive MVP-2 behavior when an active `draft` revision (`rev-2+`) exists and `docPath === '__plan_bundle__'`:
  - Runs full sequential stage gate, strict `plan-graph.ts`, structure check, and fresh passing cold-context `readiness-eval` (or explicit waiver).
  - Freezes `{stateDir}/initiatives/{id}/revisions/{draft.revisionId}/` matching `draft.revisionId`.
  - Atomically records approval, supersedes `rev-n`, approves `draft.revisionId`, rearranges ONLY unspawned Deliverables/Gates, and leaves all running & paused tickets 100% immutable on `rev-n`.
- **Additive Response Fields (`200`)** when promoting an active draft revision:
```ts
{
  // ...all existing MVP-1 initiative-approve fields...
  revisionApproval?: {
    approvedRevision: InitiativeRevision
    supersededRevision: InitiativeRevision
    immutableRunningDeliverables: InitiativeDeliverable[]
    affectedRunningDeliverables: Array<{
      deliverableId: string
      oldRevisionId: string
      ticketId: string
      changedInNewRevision: boolean
      summary: string
    }>
    supersededUnspawnedDeliverables: InitiativeDeliverable[]
    rearrangedDeliverables: InitiativeDeliverable[]
    downstreamFrozen: false
  }
  unlockedDeliverables?: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables?: Array<{ deliverableId: string; status: string; reason: string }>
}
```

### 5.4 `POST /api/v1/repos/{repo}/initiatives/{id}/tickets/{ticketId}/supersede` → Host `initiative-ticket-supersede`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Timeout**: standard (`30_000 ms`).
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  reason: string // required non-empty human reason
  actor?: string
  targetRevisionId?: string // defaults to latest active approved revision
  includePriorPatch?: boolean // default true: exports redacted <=256 KiB /handoff/prior-attempt/patch.diff (0600)
}
```
- **Host Request**: `{ repo, id, initiative, ticketId, reason, actor?, targetRevisionId?, includePriorPatch? }`
- **Behavior**: Stops `oldTicketId` via strict `stop` semantics (NEVER closing remote PR or deleting remote branch!), exports optional redacted `prior-attempt/patch.diff`, spawns replacement ticket under `targetRevisionId` with read-only `/handoff/prior-attempt/patch.diff`, and records `supersededByTicketId`.
- **Response (`200`)**:
```ts
{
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
  handoffPriorPatch: string | null // 'prior-attempt/patch.diff' when exported
  priorPatchBytes: number
  priorPatchTruncated: boolean
  reason: string
  actor: string
  createdAt: number
}
```

### 5.5 `POST /api/v1/repos/{repo}/initiatives/{id}/integration-branch` → Host `initiative-integration-branch`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Timeout**: `60_000 ms` (allows GitHub `verify` + `POST /git/refs`).
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  action: 'create' | 'attach' | 'disable'
  branch?: string // default `initiative/${slug}` for create; required for attach
  baseCommit?: string // optional 40-char SHA for create
  /** Required for 'create' and 'attach': MUST match repo, dedicated GitHub account, and branch. */
  confirm?: {
    repository: string
    account: string
    branch: string
  }
}
```
- **Host Request**: `{ repo, id, initiative, action, branch?, baseCommit?, confirm? }`
- **Response (`200`)**:
```ts
{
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
```
- **Deliverable Behavior when active (`mode !== 'none'`)**:
  - Child Deliverables spawn with `sourceBranch: integrationBranch`, `baseBranch: integrationBranch`.
  - When all child Deliverables are `merged` and all `GATE`s are `approved`, the Host deterministically unlocks closing/release Deliverable `D-RELEASE` with `sourceBranch: integrationBranch`, `baseBranch: defaultBranch` (opening the final PR against `defaultBranch` with zero changes to `Delivery.assertPull()` or `Host.ready()`). Initiative reaches `completed` once `D-RELEASE` merges.

### 5.6 `GET /api/v1/repos/{repo}/tickets/{ticketId}/verify` → Host `ticket-verify` (`action: 'status'`)
- **Read-only (`GET`)**, zero LLM turns, zero containers, zero disk writes.
- **Host Request**: `{ repo, ticket: ticketId, action: 'status' }`
- **Response (`200`)**:
```ts
{
  ok: true
  ticketId: string
  initiativeId: string | null
  deliverableId: string | null
  revisionId: string | null
  reworkRounds: number
  maxReworkRounds: 2
  activeJob: {
    runId: string
    commitSha: string
    treeSha: string
    bundleSha256: string
    state: 'queued' | 'running'
    createdAt: number
    updatedAt: number
  } | null
  latest: TicketVerificationRecord | null
  records: TicketVerificationRecord[]
  gate: {
    allowed: boolean
    reason: 'verified' | 'waived' | 'VERIFICATION_REQUIRED'
    verification: TicketVerificationRecord | null
    waiverId: string | null
  } | null
  verifierActive: number
  verifierQueued: number
}
```

### 5.7 `POST /api/v1/repos/{repo}/tickets/{ticketId}/verify` → Host `ticket-verify` (`action: 'run' | 'waive'`)
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Timeout**:
  - Default (`action: 'run'` with `wait` omitted/false, or `action: 'waive'`): standard `30_000 ms` (async enqueue returns immediately with `{ runId, status: 'queued' }` without blocking!).
  - Optional `action: 'run'` with `wait: true`: long-running timeout budget (`1_500_000 ms` / 25 minutes covering Stage 1 20m + Stage 2 5m); if Gateway times out while Host `/health` is healthy, return HTTP `504` `{ code: "HOST_TIMEOUT", error: "..." }` without poisoning `state = 'connected'`.
- **Gateway Request Body (`action: 'run'`)**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  action: 'run'
  summary?: string
  wait?: boolean // default false (async enqueue)
}
```
- **Response (`200`, async default)**:
```ts
{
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
```
- **Gateway Request Body (`action: 'waive'`)**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  action: 'waive'
  reason: string // required non-empty human reason
  actor?: string
  waiverId?: string
  commit?: string // optional; defaults to current clean worktree HEAD
  tree?: string // optional; defaults to current clean worktree tree
  bundleSha256?: string // optional; defaults to deliverable planBundleSha256
}
```
- **Response (`200`, waive)**:
```ts
{
  ok: true
  id: string
  ticketId: string
  waiverId: string
  verification: TicketVerificationRecord
}
```

### 5.8 Additive Extensions on Existing Endpoints
1. **`GET /api/v1/repos/{repo}/workbench` (`workbench-view`)**:
   - `slots.researcher: { active, limit: 2 }` (live count, independent of 3+1 Worker slots)
   - `slots.verifier: { active, limit: 1 }` (live count, independent of 3+1 Worker slots)
   - `latencyByRole: Record<Role, RoleLatencyMetrics>` (all 7 roles alongside `tokens`, `usageByRole`, `models`)
   - `activeInitiatives[]`: adds `activeRevisionId`, `draftRevisionId`, `draftStage`, `downstreamFrozen`, `integrationBranch`, `integrationBranchMode`
   - `tickets[]`: adds `revisionId`, `supersededByTicketId`, `supersedesTicketId`, `verification: TicketVerificationSummary | null`
2. **`GET /api/v1/repos/{repo}/initiatives/{id}` (`initiative-show`)**:
   - Adds `revisions: InitiativeRevision[]`, `activeRevision: InitiativeRevision | null`, `draftRevision: InitiativeRevision | null`, `downstreamFrozen: boolean`, `integrationBranch: IntegrationBranchSummary`, `allDeliverables: InitiativeDeliverable[]`
   - `tickets[]`: adds `revisionId`, `supersededByTicketId`, `supersedesTicketId`, `verification: TicketVerificationSummary | null`
3. **`GET /api/v1/repos/{repo}/trace` & `GET /api/v1/repos/{repo}/traces`**:
   - `debug-traces`: adds `latencyByRole: Record<Role, RoleLatencyMetrics>` alongside `usageByRole`
   - `trace?initiative={id}`: adds `revisions`, `activeRevision`, `draftRevision`, `downstreamFrozen`, `integrationBranch`, `latencyByRole`, `slots`
   - `trace?ticket={id}`: each ticket trace adds `deliverable.supersededByTicketId`, `supersedesTicketId`, `integration: { sourceBranch, baseBranch, role } | null`, `verification: TicketVerificationSummary | null`, `verifications: TicketVerificationRecord[]`, `reworkRounds: number`

---

## 6. SSE Event Stream Contract (`/api/v1/stream`)

All existing SSE event names remain unchanged; payload fields are strictly additive:

1. **`repos.snapshot` / `repo.state`**:
   - Each `RepoSummary` carries `capabilities.mvp2: boolean` (default `false` on MVP-1/legacy hosts).
2. **`workbench.update`**:
   - Carries the full `WorkbenchView` (§5.8), including live `slots.researcher` / `slots.verifier`, `latencyByRole`, per-initiative revision/draft/integration fields, and per-ticket `supersededByTicketId` / `verification` summary.
   - Digest calculation in `RepoPool` MUST include `slots.researcher.active`, `slots.verifier.active`, `latencyByRole`, `activeInitiatives` revision/draft/integration fields, and per-ticket `verification` (`id`/`stage`/`verdict`/`round`/`activeJobStatus`/`waiverId`) so verification verdicts, rework counts, revision freezes, and integration branch updates push immediately.
3. **`initiative.update`**:
   - Digest updates when revision/draft/integration branch status changes on any initiative.
4. **`activity.batch` & `chat.events`**: Unchanged format; naturally include revision create/cancel/approve, supersede, integration branch, Researcher mode/degradation, and Verifier progress/escalation activity items.

---

## 7. Parallel Implementation Checklist (`PG-MVP2-APP`)

- **`TASK-013` (Web Gateway — `src/web/gateway.ts`, `src/web/pool.ts`)**:
  - Add routes:
    - `POST /api/v1/repos/{repo}/initiatives/{id}/revisions`
    - `POST /api/v1/repos/{repo}/initiatives/{id}/revisions/cancel`
    - `POST /api/v1/repos/{repo}/initiatives/{id}/tickets/{ticketId}/supersede`
    - `POST /api/v1/repos/{repo}/initiatives/{id}/integration-branch`
    - `GET /api/v1/repos/{repo}/tickets/{ticketId}/verify`
    - `POST /api/v1/repos/{repo}/tickets/{ticketId}/verify`
  - Add `capabilities.mvp2` detection on `RepoCapabilities` and return `422 LEGACY_HOST` for MVP-2 routes when `capabilities.mvp2 === false`.
  - Add all error codes from §3 to `mapHostRejection`.
  - Update `workbench.update` SSE digest to reflect MVP-2 fields (verification verdicts/rounds, revision/draft/frozen flags, integration branch, auxiliary slot gauges).
- **`TASK-014` (Web SPA — `web/src/*`)**:
  - Render revision history switcher (`rev-1` / `rev-2` draft badge + `downstreamFrozen` indicator + cancel-draft atomic restore confirmation).
  - Render explicit "Replace with new revision" (`supersede`) confirmation modal on affected in-flight tickets (explicitly stating old remote PR will NOT be closed automatically) and display `supersededByTicketId` / `supersedesTicketId` links.
  - Render two-stage `Verifier` status badge, blockers/driftItems/rework round (`round/2`), report drawer, manual run trigger, and explicit human waiver modal on tickets.
  - Render optional remote integration branch setup modal with mandatory confirmation of `{ repository, account, branch }` and clear `grant` prerequisite messaging.
  - Display auxiliary `Researcher` (`active/2`) and `Verifier` (`active/1`) gauges alongside 3+1 coding Worker slots and 7-role tokens/latency in `ControlPanel` / `TracePanel`, degrading gracefully when `capabilities.mvp2 === false`.
