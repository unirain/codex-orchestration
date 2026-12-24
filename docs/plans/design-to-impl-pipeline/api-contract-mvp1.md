# MVP-1 Frozen Host & Web Gateway REST/SSE API Contract

- **Feature**: `design-to-impl-pipeline` (`FEAT-001` · `D-002` / `TASK-006`)
- **Contract Status**: **FROZEN FOR `GATE-002` SIGN-OFF** (authoritative shared contract for parallel `PG-MVP1-APP`: `TASK-007` Web Gateway & `TASK-008` Web SPA)
- **Locked Upstream Skills Submodule**: `vendor/sdlc-tickets` @ `32e5f1c3fc2c39baefa91518bd6742360e9a541c` (`https://github.com/unirain/sdlc-tickets`)
- **SQLite Format Version**: `5` (automatic `0600` `.v4-*.backup`, zero changes to `domain_*` tables)
- **Host Compatibility**: Strictly additive over Phase A, Phase B, and MVP-0 commands (`legacy` and Phase B-only hosts continue to degrade gracefully without failing other repositories in `RepoPool`).

---

## 1. Security, Transport, and Idempotency Invariants

1. **Loopback & Same-Origin**: All `/api/v1/*` routes remain bound to `127.0.0.1`, require valid loopback `Host`, authenticated `HttpOnly` session cookie (`UNAUTHORIZED` 401), and for every `POST` route require same-origin `Origin`/`Referer` (`FORBIDDEN_ORIGIN` 403), valid `X-CSRF-Token` (`INVALID_CSRF` 403), and exact `body.repository === entry.repository` (`REPO_MISMATCH` 400).
2. **Zero Secret / Bearer Leakage**: Single-repository Host Bearer tokens (`instance.json`) and configured model/GitHub secrets must NEVER appear in Gateway HTTP responses, SSE frames, or error payloads.
3. **Passive Read Zero-Turn Guarantee**: Every `GET` endpoint (including `GET .../workbench`, `GET .../initiatives`, `GET .../initiatives/{id}`, `GET .../initiatives/{id}/plan-preview`, `GET .../trace`, `GET .../traces`) is strictly read-only and triggers **zero** LLM turns or disk mutations.
4. **Client Idempotency**: All MVP-1 mutating commands require a client-supplied stable idempotency key `id` (except `role-model` and `initiative-approve` which are naturally idempotent / digest-bound):
   - Same `id` + identical canonical payload → returns HTTP `200` with the original persisted receipt.
   - Same `id` + altered payload → returns HTTP `409` with `{ code: "IDEMPOTENCY_CONFLICT", error: "..." }`.

---

## 2. Capability Detection & `legacy` Degradation (`TASK-007` `src/web/pool.ts`)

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
  /** True when the connected single-repo host supports MVP-1 SDLC & Deliverable/GATE commands. */
  mvp1: boolean
}
```

### Detection Rule in `RepoPool.attachEndpoint()`
- A connected host has `capabilities.mvp1 = true` iff `capabilities.initiatives === true` AND `workbench-view` returns `usageByRole` (an object) AND `sdlcSource` (an object) — **zero extra RPC round-trips needed**!
- Older Phase B / MVP-0 hosts (no `usageByRole` / `sdlcSource`) set `capabilities.mvp1 = false` while keeping `state = 'connected'` and `capabilities.initiatives = true`.
- Older Phase A / legacy hosts keep `capabilities.mvp1 = false`.
- When a client calls any MVP-1-only route on a repo with `capabilities.mvp1 === false` (or if the host rejects with `Unknown command` / `Unknown operation`), the Gateway MUST return HTTP `422` `{ code: "LEGACY_HOST", error: "Connected host does not support MVP-1 SDLC orchestration commands" }` and MUST NOT mark the repo `state = 'error'` or disturb other repos in the pool.

---

## 3. Canonical Error Code → HTTP Status Mapping (`TASK-007` `mapHostRejection`)

Every Host error message begins with `<CODE>:` so `mapHostRejection(message)` in `src/web/pool.ts` maps deterministically:

| Error Code | HTTP Status | Source / Meaning |
|---|---:|---|
| `INVALID_PLAN_APPROVAL_TARGET` | `400` | Attempted direct approval of `plan.md` or `plans/**/*.md` instead of `__plan_bundle__` |
| `INVALID_STAGE` | `400` | Illegal initiative stage or transition |
| `PLAN_GRAPH_INVALID` | `400` | `plan.md` / `plans/tasks/*.md` failed strict `Deliverable Map`, `GATE`, `Protected files/surfaces`, orphan, cycle, or write-set collision validation |
| `WAIVER_HEADER_MALFORMED` | `400` | Waiver header syntax in `spec.md` / `plan.md` does not match canonical FR-008 format |
| `WRITE_SET_ESCALATION_FORBIDDEN` | `400` | Spawn modal attempted to expand `expectedWriteSet` beyond plan boundaries |
| `PROTECTED_FILES_REMOVAL_FORBIDDEN` | `400` | Spawn modal attempted to remove or weaken `protectedFiles` |
| `GATE_SKIP_FORBIDDEN` | `400` | Spawn modal attempted to skip or clear a human `GATE` |
| `DEPENDENCY_CLOSURE_VIOLATION` | `400` | Spawn modal selected downstream Deliverable while upstream dependency is unselected |
| `UNKNOWN_DELIVERABLE` | `400` | Spawn selection references a Deliverable ID not present in `Deliverable Map` |
| `EMPTY_SELECTION` | `400` | Zero Deliverables selected in spawn request |
| `INVALID_SPAWN_SELECTION` | `400` | Malformed `deliverables` / `tasks` selection payload |
| `INVALID_RECOVERY_ACTION` | `400` | Unknown recovery action or missing required reason |
| `REPO_MISMATCH` | `400` | `body.repository` does not match target repo |
| `WAIVER_FORGED_OR_UNKNOWN` | `403` | Waiver ID in `spec.md` / `plan.md` does not exist in persisted `host_initiative_waivers` |
| `WAIVER_HASH_MISMATCH` | `403` | Waiver hash prefix in `spec.md` / `plan.md` does not match persisted `waiverHash` |
| `INITIATIVE_NOT_FOUND` | `404` | Unknown initiative ID or slug |
| `DOC_NOT_FOUND` | `404` | Target document missing from controlled directory |
| `GATE_NOT_FOUND` | `404` | Unknown `gateId` in revision |
| `DELIVERABLE_NOT_FOUND` | `404` | Unknown `deliverableId` in revision |
| `TICKET_NOT_FOUND` | `404` | Unknown ticket ID |
| `TRACE_NOT_FOUND` | `404` | Unknown trace ID |
| `DOC_HASH_MISMATCH` | `409` | Document or bundle changed since review (includes `currentSha256` detail when available) |
| `APPROVAL_REQUIRED` | `409` | Missing required approval |
| `APPROVAL_STALE` | `409` | Approval superseded, doc modified after approval, or legacy single-file `plan.md` approval |
| `UPSTREAM_STAGE_REQUIRED` | `409` | Sequential stage gate requires upstream `intent.md` or `spec.md` approval (or verified human stage waiver) |
| `EVAL_REQUIRED` | `409` | Fresh passing cold-context `readiness-eval` (`READY` matching current SHA-256) required before human approval (or explicit human `eval` waiver) |
| `STRUCTURE_CHECK_FAILED` | `409` | Upstream `evaluate_*.py` reported structural gaps (or needs explicit human `structure` waiver) |
| `STALE_GATE_PLAN_BUNDLE` | `409` | Gate approval `planBundleSha256` does not match persisted gate bundle hash |
| `GATE_DEPENDENCIES_UNMET` | `409` | Prerequisite Deliverables for this `GATE` have not yet reached `merged` |
| `DIRTY_WORKTREE` | `409` | Local repository has uncommitted changes outside `docs/initiatives/**` |
| `UNPUSHED_COMMITS` | `409` | Local repository has unpushed commits ahead of origin/upstream |
| `BASE_DRIFT_CONFLICT` | `409` | Remote `baseCommit` advanced and touched Deliverable `expectedWriteSet` or `protectedFiles` (requires human `waive_base_drift` or design re-evaluation) |
| `RECOVERY_PRECONDITION_FAILED` | `409` | Deliverable is not eligible for the requested recovery action |
| `IDEMPOTENCY_CONFLICT` | `409` | Same client `id` reused with a different payload |
| `INITIATIVE_ARCHIVED` | `409` | Initiative is archived |
| `LEGACY_HOST` | `422` | Connected host lacks required capability |
| `PYTHON_UNAVAILABLE` | `503` | `python3` unavailable for host-run `evaluate_*.py` (fail-closed; operator may install python3 or record explicit `structure` waiver) |
| `SKILLS_SOURCE_UNAVAILABLE` | `503` | Locked `vendor/sdlc-tickets` submodule uninitialized or trusted `designSkillsDir` unavailable |
| `HOST_UNAVAILABLE` | `503` | Repository host is stopped or unreachable |
| `HOST_TIMEOUT` | `504` | Long-running RPC exceeded configured timeout while Host `/health` remains healthy (Host stays `connected`, never poisoned into `error`) |

---

## 4. Shared Types

```ts
export type Role =
  | 'main'
  | 'design'
  | 'worker'
  | 'evaluator'
  | 'researcher'
  | 'verifier-test'
  | 'verifier-check'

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

export interface SdlcSourceSummary {
  source: 'vendor' | 'designSkillsDir' | null
  root: string | null
  revision: string | null
  available: boolean
  error: string | null
}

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
```

---

## 5. Endpoint & Host Command Reference

### 5.1 `GET /api/v1/repos/{repo}/workbench` → Host `workbench-view`
- **Host request**: `{ repo?: string }`
- **Response (`200`)** — additive extensions over MVP-0:
  - `sdlcSource: SdlcSourceSummary`
  - `pendingGateCount: number` (aggregate across all active initiatives)
  - `behindBaseCount: number` (aggregate open `behindBase` deliverables)
  - `slots`:
    - `worker: { occupied, limit: 4, standardLimit: 3 }`
    - `design: { active, limit: 2 }`
    - `evaluator: { active, limit: 2 }`
    - `researcher: { active, limit: 2 }`
    - `verifier: { active, limit: 1 }`
  - `tokens: Record<Role, number>` (all 7 roles; retains `.main`, `.worker`, `.design`)
  - `usageByRole: Record<Role, number>` (all 7 roles)
  - `models: Record<Role, string | null>` (all 7 roles, effective resolved fallback chain per `AI-001`)
  - `tickets[]`: adds `deliverableId: string | null`, `behindBase: boolean`
  - `activeInitiatives[]`: adds `pendingGateCount`, `behindBaseCount`, `blockedDeliverableCount`, `deliverableCounts: { total, pending, waiting, blocked, spawned, merged }`, `waiverCount`.

### 5.2 `GET /api/v1/repos/{repo}/initiatives` → Host `initiatives-list`
- **Host request**: `{ repo?: string }`
- **Response (`200`)**: Each item in `initiatives[]` adds `pendingGateCount: number`, `behindBaseCount: number`, `blockedDeliverableCount: number`.

### 5.3 `GET /api/v1/repos/{repo}/initiatives/{id}` → Host `initiative-show`
- **Host request**: `{ repo?: string, initiative: string }`
- **Response (`200`)** — additive extensions over MVP-0:
  - `sdlcSource: SdlcSourceSummary`
  - `waivers: InitiativeWaiver[]`
  - `evals: InitiativeEvalRecord[]`
  - `latestEvals: { 'intent.md': InitiativeEvalRecord | null, 'spec.md': InitiativeEvalRecord | null, '__plan_bundle__': InitiativeEvalRecord | null }`
  - `deliverables: InitiativeDeliverable[]`
  - `gates: InitiativeGate[]`
  - `reports: InitiativeExecutionReport[]`
  - `pendingGateCount: number`
  - `behindBaseCount: number`
  - `blockedDeliverableCount: number`
  - `planGraph: { ok: boolean, issues: PlanGraphIssue[], deliverables: PlanDeliverableNode[], gates: PlanGateNode[], tasks: PlanTaskNode[], bundleSha256: string | null } | null`
  - `proposedTickets[]`: strictly derived from `plan-graph.ts` deliverables (never fuzzy heuristics!), each entry includes `{ tempId, deliverableId, title, scope, tasks, dependsOn, gateAfter, expectedWriteSet, protectedFiles, allowedTestPaths, verifyCommands, selected }`.
  - `tickets[]`: adds `deliverableId: string | null`, `behindBase: boolean`.

### 5.4 `GET /api/v1/repos/{repo}/initiatives/{id}/plan-preview` → Host `initiative-plan-preview`
- **Read-only (`GET`)**, zero LLM turns, zero disk writes.
- **Host request**: `{ repo: string, initiative: string }`
- **Response (`200`)**:
```ts
{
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
```

### 5.5 `POST /api/v1/repos/{repo}/initiatives/{id}/waive` → Host `initiative-waive`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  kind: 'stage' | 'structure' | 'eval' | 'verifier' | 'dependency' | 'base_drift'
  target: string // stage: 'intent'|'spec'; structure/eval: 'intent.md'|'spec.md'|'__plan_bundle__'; dependency: 'D-004:D-002'; base_drift: 'D-001' or 'D-001:<sha>'
  targetSha256?: string // optional for structure/eval; host resolves current disk SHA-256 when omitted
  reason: string // non-empty human justification
  waivedBy?: string // defaults to config.actor
  waiverId?: string // optional custom waiver ID matching /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
}
```
- **Host Request**: `{ repo, id, initiative, kind, target, targetSha256?, reason, waivedBy?, waiverId? }`
- **Response (`200`)**:
```ts
{
  ok: true
  id: string
  initiativeId: string
  slug: string
  waiver: InitiativeWaiver
  /** Deterministic header(s) for stage waivers (null for non-stage waivers). */
  header:
    | string // stage='intent' -> "Intent: Waived by human ({id}, sha256: {hash8})"
    | { specification: string; specificationVersion: string; lines: string } // stage='spec'
    | null
}
```

### 5.6 `POST /api/v1/repos/{repo}/initiatives/{id}/eval` → Host `initiative-eval`
- **Mutating (`POST`)** for triggering cold-context `readiness-eval` (CSRF + same-origin + `body.repository` + client idempotency key `id`).
  *(Note: passive read of evaluation history is available via `GET /initiatives/{id}` — Gateway may also expose `GET /api/v1/repos/{repo}/initiatives/{id}/eval?docPath=...` forwarding `mode: 'read'`.)*
- **Timeout & Health Preservation**: Uses a dedicated long-running RPC and Gateway socket timeout budget (`1_200_000 ms` / 20 minutes by default, covering up to 2 rounds × 5-minute cold-context evaluator + format repair + Design auto-revision; configurable via Gateway/Pool options). If the RPC times out while the Host `/health` probe remains healthy, Gateway returns HTTP `504` `{ code: "HOST_TIMEOUT", error: "..." }` and keeps the repo `connected` (never poisoning a healthy Host into `state = 'error'`).
- **Gateway Request Body (`POST`)**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  docPath: 'intent.md' | 'spec.md' | '__plan_bundle__'
  workType?: 'project' | 'feature' | 'improvement' | 'bug'
  autoRevise?: boolean // default true (<= 2 total eval rounds when needsHumanDecision === false)
}
```
- **Host Request**: `{ repo, id, initiative, docPath, workType?, autoRevise?, mode: 'run' }`
- **Response (`200`)**:
```ts
{
  ok: boolean // false only when verdict === 'infra_error'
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
  roundsUsed: number // excludes infra_error rounds
  maxRounds: 2
}
```

### 5.7 `POST /api/v1/repos/{repo}/initiatives/{id}/approve` → Host `initiative-approve`
- **Mutating (`POST`)** — existing route, enhanced server-side enforcement:
  - Enforces sequential stage gate (`intent` → `spec` → `__plan_bundle__`) + anti-forgery verification against `host_initiative_waivers`.
  - Enforces upstream `evaluate_*.py` structural check (unless `structure` waiver exists) + strict `plan-graph.ts` parse for `__plan_bundle__` (never waivable).
  - Enforces fresh `READY` cold-context `readiness-eval` matching current `sha256` / `planBundleSha256` (unless `eval` waiver matching current digest exists).
- **Gateway Request Body**: `{ repository, docPath, sha256, approver? }` (unchanged!)
- **Response (`200`)**:
  - Retains `{ ok, initiativeId, slug, stage, approval, proposedTickets }` (plus `planBundleSha256` for `__plan_bundle__`).
  - Adds `evalId: string | null`, `evalWaiverId: string | null`, and for `__plan_bundle__`: `proposedDeliverables: PlanDeliverableNode[]`, `proposedGates: PlanGateNode[]`.

### 5.8 `POST /api/v1/repos/{repo}/initiatives/{id}/spawn` → Host `initiative-spawn`
- **Mutating (`POST`)** — existing route, upgraded in `TASK-007` to forward `deliverables` and `skipGates` alongside `tasks`:
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  approvalId: string // must be latest valid __plan_bundle__ approval
  deliverables?: Array<{
    deliverableId: string // e.g. 'D-001'
    selected?: boolean // default true; deselecting upstream while selecting downstream -> 400 DEPENDENCY_CLOSURE_VIOLATION
    title?: string
    scope?: string // narrowed scope text
    humanNarrowing?: string // explicit narrowing note recorded in manifest.json
    // Any attempt to pass wider expectedWriteSet, omit protectedFiles, or alter gateAfter / set skipGate=true is HARD-BLOCKED (400).
    expectedWriteSet?: string[]
    protectedFiles?: string[]
    gateAfter?: string | null
    skipGate?: boolean
  }>
  /** Compatibility alias for legacy callers; each item must still map strictly to a Deliverable in Deliverable Map. */
  tasks?: Array<{ deliverableId?: string; title: string; scope: string; selected?: boolean; humanNarrowing?: string }>
  skipGates?: string[] // non-empty -> 400 GATE_SKIP_FORBIDDEN
}
```
- **Response (`200`)**:
```ts
{
  ok: true
  id: string
  initiativeId: string
  slug: string
  approvalId: string
  docPath: '__plan_bundle__'
  docSha256: string
  planBundleSha256: string
  handoffRevision: string // e.g. 'rev-1'
  handoffManifestSha256: string
  stage: 'executing' | 'completed'
  /** ONLY Wave-1 unblocked Deliverable Tickets spawned immediately! */
  tickets: Array<{
    ticketId: string
    triggerId: string
    deliverableId: string
    title: string
    scope: string
    mandate: unknown
  }>
  deliverables: InitiativeDeliverable[]
  gates: InitiativeGate[]
  skippedDeliverables: string[]
  baseDriftSummary: string | null
}
```

### 5.9 `POST /api/v1/repos/{repo}/initiatives/{id}/gate-approve` → Host `initiative-gate-approve`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  gateId: string // e.g. 'GATE-001'
  revisionId?: string // defaults to latest active revision
  planBundleSha256?: string // optional stale-bundle check -> 409 STALE_GATE_PLAN_BUNDLE
  note?: string
  approver?: string
}
```
- **Host Request**: `{ repo, id, initiative, gateId, revisionId?, planBundleSha256?, note?, approver? }`
- **Response (`200`)**:
```ts
{
  ok: true
  id: string
  initiativeId: string
  slug: string
  stage: InitiativeStage // auto-transitions to 'completed' when all deliverables merged & all gates approved
  gate: InitiativeGate
  unlockedDeliverables: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables: Array<{ deliverableId: string; status: string; reason: string }>
  completed: boolean
}
```

### 5.10 `POST /api/v1/repos/{repo}/initiatives/{id}/deliverable-recover` → Host `initiative-deliverable-recover`
- **Mutating (`POST`)**, CSRF + same-origin + `body.repository` + client idempotency key `id`.
- **Gateway Request Body**:
```ts
{
  repository: string
  id: string // stable client idempotency key
  deliverableId: string // e.g. 'D-004'
  action: 'retry_upstream' | 'waive_dependency' | 'waive_base_drift' | 'retry_unlock' | 'reopen_design'
  upstreamDeliverableId?: string // optional target for retry_upstream / waive_dependency
  reason?: string // required for waive_dependency and waive_base_drift
  actor?: string
  revisionId?: string
}
```
- **Host Request**: `{ repo, id, initiative, deliverableId, action, upstreamDeliverableId?, reason?, actor?, revisionId? }`
- **Response (`200`)**:
```ts
{
  ok: true
  id: string
  initiativeId: string
  action: string
  deliverable: InitiativeDeliverable
  waiver?: InitiativeWaiver
  upstreamDeliverable?: InitiativeDeliverable
  replacementTicket?: { ticketId: string; triggerId: string; deliverableId: string; title: string; scope: string; mandate: unknown }
  unlockedDeliverables?: Array<{ deliverableId: string; ticketId: string }>
  blockedDeliverables?: Array<{ deliverableId: string; status: string; reason: string }>
  note?: string
}
```

### 5.11 `POST /api/v1/repos/{repo}/role-model` → Host `role-model`
- **Mutating (`POST`)** — existing route, extended to all 7 roles (`AI-001`):
- **Gateway Request Body**:
```ts
{
  repository: string
  role: 'main' | 'design' | 'worker' | 'evaluator' | 'researcher' | 'verifier-test' | 'verifier-check'
  model: string // empty string resets to fallback chain
}
```
- **Response (`200`)**: `{ role: Role, newSessionModel: string }` (exact legacy-compatible shape; effective resolved models across all 7 roles are returned in `workbench-view.models`).

### 5.12 `GET /api/v1/repos/{repo}/trace` & `GET /api/v1/repos/{repo}/traces`
- `GET .../traces?limit=50` (`debug-traces`): adds `usageByRole: Record<Role, number>`.
- `GET .../trace?initiative={id}` (`trace`): adds `sdlcSource`, `models`, `usageByRole`, `waivers`, `evals`, `deliverables`, `gates`, `reports`, `pendingGateCount`, `behindBaseCount`.
- `GET .../trace?ticket={id}` (`trace`): each ticket trace adds `deliverable: { deliverableId, revisionId, status, behindBase, blockedReason, executionReport } | null`.

---

## 6. SSE Event Stream Contract (`/api/v1/stream`)

All existing SSE event names remain unchanged; payload fields are strictly additive:

1. **`repos.snapshot` / `repo.state`**:
   - Each `RepoSummary` carries `capabilities.mvp1: boolean`, `pendingGateCount: number`, `behindBaseCount: number` (defaults `0` on legacy hosts).
2. **`workbench.update`**:
   - Carries the full `WorkbenchView` (§5.1), including 7-role `models`, `tokens`, `usageByRole`, `sdlcSource`, `pendingGateCount`, `behindBaseCount`, `slots.evaluator`, per-ticket `deliverableId`/`behindBase`, and per-initiative `pendingGateCount`/`behindBaseCount`/`blockedDeliverableCount`/`deliverableCounts`/`waiverCount`.
   - Digest calculation in `RepoPool` MUST include `models`, `usageByRole`, `pendingGateCount`, `behindBaseCount`, and `activeInitiatives` counters so gate approvals, `behindBase` alerts, and `role-model` changes push immediately.
3. **`initiative.update`**:
   - Carries `{ repoKey, repository, initiatives }` where each item includes `pendingGateCount`, `behindBaseCount`, `blockedDeliverableCount` (digest updated whenever any counter changes).
4. **`activity.batch` & `chat.events`**: Unchanged format; naturally include MVP-1 lifecycle/eval/waiver/gate/deliverable activity entries and initiative completion notices.

---

## 7. Parallel Implementation Checklist (`PG-MVP1-APP`)

- **`TASK-007` (Web Gateway — `src/web/gateway.ts`, `src/web/pool.ts`)**:
  - Add routes: `GET .../initiatives/{id}/plan-preview`, `GET .../initiatives/{id}/eval`, `POST .../initiatives/{id}/waive`, `POST .../initiatives/{id}/eval`, `POST .../initiatives/{id}/gate-approve`, `POST .../initiatives/{id}/deliverable-recover`.
  - Forward `deliverables` and `skipGates` (alongside `tasks`) on `POST .../initiatives/{id}/spawn`.
  - Add `capabilities.mvp1`, `pendingGateCount`, `behindBaseCount` on `RepoSummary` and `LEGACY_HOST` (422) gating for MVP-1 actions.
  - Add all error codes from §3 to `mapHostRejection`.
- **`TASK-008` (Web SPA — `web/src/*`)**:
  - Consume `workbench-view`, `initiative-show`, `plan-preview`, `waive`, `eval`, `approve`, `spawn`, `gate-approve`, `deliverable-recover`, and 7-role `role-model` strictly per §§3–6.
  - Render verbatim `eval.report` sanitized with DOMPurify, never issue POSTs on passive view switches, disable/cascade downstream Deliverable checkboxes when upstream is unchecked, keep `expectedWriteSet`/`protectedFiles`/`gateAfter` read-only in spawn modal, and degrade gracefully when `capabilities.mvp1 === false`.
