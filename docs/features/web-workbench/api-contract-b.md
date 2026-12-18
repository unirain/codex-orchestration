# Phase B Shared API & Host Contract (`api-contract-b`)

Status: FROZEN FOR GATE-003 (Phase B)
Applies to: `TASK-009` (Single-Repo Host), `TASK-010` (Local Web Gateway), `TASK-011` (Local Web SPA)
Extends: `docs/features/web-workbench/api-contract-a.md`
Related Specs: `docs/features/web-workbench/spec.md` (`FR-007`～`FR-010`, `BR-006`～`BR-008`, `DR-005`, `DR-006`, `IR-002`, `IR-005`, `IR-006`, `SEC-003`, `SEC-004`, `SEC-006`, `AI-002`～`AI-005`, `OBS-001`, `OBS-002`)

> **Provider-Agnostic Boundary (`IMP-005`)**: All Phase B Single-Repo Host commands (`initiatives-*`, `trace`) and `/api/v1` Gateway REST/SSE payloads strictly omit provider-specific protocol identifiers (`turnId`, `itemId`, `threadId`, or vendor error wrappers).

---

## 1. Inherited Security & Transport Invariants

All security rules in `api-contract-a.md` Section 1 remain in full force:
1. Gateway binds strictly to `127.0.0.1:<port>`, checks `Host`, `Origin`, `Sec-Fetch-Site`, `orch_session` Cookie (`HttpOnly; SameSite=Strict; Path=/`), and `X-CSRF-Token` on all `POST /api/v1/*`.
2. Every `POST /api/v1/repos/:repoKey/*` body MUST include `"repository": "<owner/name>"` matching `:repoKey` (`400 REPO_MISMATCH` otherwise).
3. All `initiative_read_file` outputs, `initiative-show` Markdown `content`, `proposedTickets`, activity entries, and fault messages are pre-redacted (`[REDACTED]`) and control-character sanitized at the Host before returning.
4. Web SPA must render Initiative Markdown with strict sanitization (no raw `<script>`, no `javascript:` / unsafe data URIs), under the existing `Content-Security-Policy` header (`script-src 'self'`).
5. **Approval Anti-Tamper (`SEC-006`)**: `initiative-approve` binds the approval to the exact raw UTF-8 SHA-256 of the document on disk. Any subsequent single-byte edit marks the approval `stale`, and `initiative-spawn` refuses with `409 APPROVAL_STALE` until the user reviews and re-approves the updated document.

---

## 2. Phase B Error Codes (Added to `api-contract-a.md` Section 2)

| HTTP Status | `code` | Meaning |
|---|---|---|
| `400` | `INVALID_STAGE` | Requested transition or operation is invalid for the current initiative stage |
| `404` | `INITIATIVE_NOT_FOUND` | Unknown `:initiativeId` (neither valid ID nor slug) |
| `404` | `DOC_NOT_FOUND` | Target Markdown file does not exist inside `docs/initiatives/{slug}/` |
| `409` | `INITIATIVE_ARCHIVED` | Mutation (`message`, `approve`, `spawn`) attempted on an `archived` initiative |
| `409` | `DOC_HASH_MISMATCH` | `initiative-approve` `sha256` does not match the current file digest on disk (includes `currentSha256` when available) |
| `409` | `APPROVAL_REQUIRED` | `initiative-spawn` called without a valid `plan.md` `approvalId` for the initiative |
| `409` | `APPROVAL_STALE` | `plan.md` changed after approval or approval was superseded; re-approval required before spawn |
| `422` | `LEGACY_HOST` | Connected host does not support Phase B initiative commands (`capabilities.initiatives === false`) |

All existing `api-contract-a.md` error codes (`BAD_REQUEST`, `REPO_MISMATCH`, `IDEMPOTENCY_CONFLICT`, `UNAUTHORIZED`, `FORBIDDEN_ORIGIN`, `INVALID_CSRF`, `HOST_UNAVAILABLE`, etc.) apply identically.

---

## 3. Capabilities & Legacy Host Degradation (`IR-006`)

`GET /api/v1/repos`, `GET /api/v1/repos/:repoKey/workbench`, and SSE `repo.state` extend `capabilities` with `"initiatives": boolean`:

```json
"capabilities": {
  "workbenchView": true,
  "activity": true,
  "changes": true,
  "review": true,
  "retry": true,
  "grantCheck": true,
  "initiatives": true
}
```

- **Phase B Host**: `capabilities.initiatives` is `true` when `initiatives-list` succeeds (or `workbench-view` advertises Phase B fields without `Unknown command`).
- **Legacy / Phase A-only Host**: If `initiatives-list` returns `Unknown command` / `Unknown operation`, Gateway sets `capabilities.initiatives = false` without marking a Phase A host down for Phase A features. Any `/api/v1/repos/:repoKey/initiatives*` call against a host with `capabilities.initiatives === false` returns `422 LEGACY_HOST`.

---

## 4. Phase B Extensions to `workbench-view` & `trace`

### 4.1 `workbench-view` (`GET /api/v1/repos/:repoKey/workbench`)

Extends Phase A `WorkbenchView`:
- `tickets[i]` adds:
  - `"initiativeId": string | null`
  - `"initiativeSlug": string | null`
  - `"approvalId": string | null`
- `activeInitiatives` entries:
  ```json
  {
    "id": "init-uuid-1",
    "title": "达人知识图谱",
    "slug": "creator-kg",
    "stage": "awaiting_approval",
    "pendingApproval": true,
    "ticketIds": [],
    "updatedAt": 1797582000000
  }
  ```
- `slots.design`: `{ "active": 1, "limit": 2 }`
- `tokens.design`: cumulative `design` role token total
- `models.design`: effective `design` role model override/fallback (`string | null`)

### 4.2 `trace` (`GET /api/v1/repos/:repoKey/trace`)

Gateway accepts exactly one primary query parameter:
- `?trigger=<triggerId>` -> Host `trace({ trigger })` (fully backward-compatible with Phase A; each `tickets[i]` adds `initiative: { initiativeId, slug, title, stage, approvalId, docPath, docSha256 } | null`)
- `?ticket=<ticketId>` -> Host `trace({ ticket })`
- `?initiative=<idOrSlug>` -> Host `trace({ initiative })`

Response for `?initiative=<idOrSlug>` (`200 OK`):
```json
{
  "initiative": {
    "id": "init-uuid-1",
    "title": "达人知识图谱",
    "slug": "creator-kg",
    "stage": "executing",
    "createdAt": 1797581000000,
    "updatedAt": 1797583000000,
    "archivedAt": null
  },
  "approvals": [
    {
      "id": "appr-uuid-1",
      "initiativeId": "init-uuid-1",
      "docPath": "plan.md",
      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "approver": "me",
      "approvedAt": 1797582500000
    }
  ],
  "tickets": [
    {
      "id": "ticket-abc",
      "mandate": { "strength": "explicit", "scope": "Build schema", "policyVersion": "terminal-1" },
      "assignments": [ { "id": "assign-1", "state": "pending" } ],
      "initiative": {
        "initiativeId": "init-uuid-1",
        "slug": "creator-kg",
        "title": "达人知识图谱",
        "stage": "executing",
        "approvalId": "appr-uuid-1",
        "docPath": "plan.md",
        "docSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
      },
      "history": [],
      "deliveries": [],
      "tests": []
    }
  ],
  "channel": []
}
```

---

## 5. Phase B Host Commands & `/api/v1` REST Endpoints

### 5.1 `initiatives-list` <-> `GET /api/v1/repos/:repoKey/initiatives`

Host command: `POST /initiatives-list` `{ repo? }`. Zero model turns.
Response (`200 OK`):
```json
{
  "repo": "org/demo",
  "initiatives": [
    {
      "id": "init-uuid-1",
      "title": "达人知识图谱",
      "slug": "creator-kg",
      "stage": "awaiting_approval",
      "model": "gpt-5.4",
      "requestedModel": "gpt-5.4",
      "createdAt": 1797581000000,
      "updatedAt": 1797582000000,
      "archivedAt": null,
      "docCount": 3,
      "pendingApproval": true,
      "ticketCount": 0,
      "ticketIds": []
    }
  ]
}
```

### 5.2 `initiative-show` <-> `GET /api/v1/repos/:repoKey/initiatives/:initiativeId`

Host command: `POST /initiative-show` `{ repo?, initiative }` (`id` or `slug`). Zero model turns.
Response (`200 OK`):
```json
{
  "repo": "org/demo",
  "initiative": {
    "id": "init-uuid-1",
    "title": "达人知识图谱",
    "slug": "creator-kg",
    "stage": "awaiting_approval",
    "model": "gpt-5.4",
    "requestedModel": "gpt-5.4",
    "hasSession": true,
    "createdAt": 1797581000000,
    "updatedAt": 1797582000000,
    "archivedAt": null
  },
  "docs": [
    {
      "filename": "plan.md",
      "path": "docs/initiatives/creator-kg/plan.md",
      "bytes": 412,
      "sha256": "a1b2c3d4...",
      "content": "# Plan\n- [ ] Build schema: Create nodes and edges\n- [ ] Sync worker: Periodic ingestion",
      "approvalStatus": "valid",
      "latestApproval": {
        "id": "appr-uuid-1",
        "initiativeId": "init-uuid-1",
        "docPath": "plan.md",
        "sha256": "a1b2c3d4...",
        "approver": "me",
        "approvedAt": 1797582500000
      }
    }
  ],
  "approvals": [ /* InitiativeApproval[] */ ],
  "proposedTickets": [
    { "tempId": "task-1", "title": "Build schema", "scope": "Create nodes and edges", "selected": true },
    { "tempId": "task-2", "title": "Sync worker", "scope": "Periodic ingestion", "selected": true }
  ],
  "tickets": [
    {
      "ticketId": "ticket-abc",
      "taskTitle": "Build schema",
      "approvalId": "appr-uuid-1",
      "createdAt": 1797582600000,
      "title": "Build schema",
      "status": "queued",
      "stage": { "stage": "working", "action": "queued" },
      "mandate": { "strength": "explicit", "scope": "Create nodes and edges" }
    }
  ],
  "turns": [
    { "id": "turn-q-1", "triggerId": "msg-1", "text": "讨论达人知识图谱", "state": "completed", "attempt": 0 }
  ]
}
```
- `approvalStatus` is `"valid"` (matches latest approval `sha256`), `"stale"` (latest approval `sha256` differs from current disk `sha256`), or `"unapproved"`.

### 5.3 `initiative-message` <-> `POST /api/v1/repos/:repoKey/initiatives/:initiativeId/message`

Requires `X-CSRF-Token`, `repository` matches target repo.
Gateway request:
```json
{
  "repository": "org/demo",
  "id": "imsg-client-uuid-1",
  "text": "请补充关系权重与同步周期细节"
}
```
Host command: `POST /initiative-message` `{ repo, id, initiative, text }`.

Response (`200 OK`):
```json
{
  "ok": true,
  "id": "imsg-client-uuid-1",
  "initiativeId": "init-uuid-1",
  "slug": "creator-kg",
  "stage": "spec",
  "turnQueueId": "e9c2a1...",
  "messageId": "7f3b9c...",
  "status": "queued"
}
```
- Idempotent by `id`: exact same `(initiativeId, text)` returns original receipt; mismatched payload returns `409 IDEMPOTENCY_CONFLICT`; archived initiative returns `409 INITIATIVE_ARCHIVED`.

### 5.4 `initiative-approve` <-> `POST /api/v1/repos/:repoKey/initiatives/:initiativeId/approve`

Requires `X-CSRF-Token`, `repository` matches target repo. Zero model turns.
Gateway request:
```json
{
  "repository": "org/demo",
  "docPath": "plan.md",
  "sha256": "a1b2c3d4...",
  "approver": "me"
}
```
Host command: `POST /initiative-approve` `{ repo, initiative, docPath, sha256, approver? }`.
- `docPath` must be a valid controlled `.md` filename inside `docs/initiatives/{slug}/` (e.g., `"intent.md"`, `"spec.md"`, `"plan.md"`; no `/` or `..`).

Response (`200 OK`):
```json
{
  "ok": true,
  "initiativeId": "init-uuid-1",
  "slug": "creator-kg",
  "stage": "awaiting_approval",
  "approval": {
    "id": "appr-uuid-1",
    "initiativeId": "init-uuid-1",
    "docPath": "plan.md",
    "sha256": "a1b2c3d4...",
    "approver": "me",
    "approvedAt": 1797582500000
  },
  "proposedTickets": [
    { "tempId": "task-1", "title": "Build schema", "scope": "Create nodes and edges", "selected": true },
    { "tempId": "task-2", "title": "Sync worker", "scope": "Periodic ingestion", "selected": true }
  ]
}
```
- Returns `409 DOC_HASH_MISMATCH` if disk SHA-256 differs from request `sha256`, `409 INITIATIVE_ARCHIVED` if archived.

### 5.5 `initiative-spawn` <-> `POST /api/v1/repos/:repoKey/initiatives/:initiativeId/spawn`

Requires `X-CSRF-Token`, `repository` matches target repo. Zero LLM Eval turns.
Gateway request:
```json
{
  "repository": "org/demo",
  "id": "spawn-client-uuid-1",
  "approvalId": "appr-uuid-1",
  "tasks": [
    { "title": "Build schema", "scope": "Create nodes and edges", "selected": true },
    { "title": "Sync worker", "scope": "Periodic ingestion", "selected": true },
    { "title": "Optional docs", "scope": "Skip for now", "selected": false }
  ]
}
```
Host command: `POST /initiative-spawn` `{ repo, id, initiative, approvalId, tasks }`.

Response (`200 OK`):
```json
{
  "ok": true,
  "id": "spawn-client-uuid-1",
  "initiativeId": "init-uuid-1",
  "slug": "creator-kg",
  "approvalId": "appr-uuid-1",
  "docSha256": "a1b2c3d4...",
  "stage": "executing",
  "tickets": [
    {
      "ticketId": "ticket-abc",
      "triggerId": "spawn-trig-0",
      "title": "Build schema",
      "scope": "Create nodes and edges",
      "mandate": { "strength": "explicit", "scope": "Create nodes and edges", "policyVersion": "terminal-1" }
    },
    {
      "ticketId": "ticket-def",
      "triggerId": "spawn-trig-1",
      "title": "Sync worker",
      "scope": "Periodic ingestion",
      "mandate": { "strength": "explicit", "scope": "Periodic ingestion", "policyVersion": "terminal-1" }
    }
  ]
}
```
- Returns `409 APPROVAL_REQUIRED` if `approvalId` is missing/invalid/`docPath !== 'plan.md'`.
- Returns `409 APPROVAL_STALE` if `plan.md` was modified after approval or superseded by a newer approval.
- Returns `409 IDEMPOTENCY_CONFLICT` if `id` is reused with a different payload; exact repeat returns original `200 OK` receipt without duplicate tickets.

### 5.6 `initiative-archive` <-> `POST /api/v1/repos/:repoKey/initiatives/:initiativeId/archive`

Requires `X-CSRF-Token`, `repository` matches target repo.
Gateway request:
```json
{
  "repository": "org/demo"
}
```
Host command: `POST /initiative-archive` `{ repo, initiative }`.

Response (`200 OK`):
```json
{
  "ok": true,
  "id": "init-uuid-1",
  "slug": "creator-kg",
  "stage": "archived",
  "archivedAt": 1797583500000
}
```
- Idempotent if already archived. Never modifies or stops spawned running coding Tickets, and never deletes Markdown documents from disk.

---

## 6. Phase B SSE Extensions (`GET /api/v1/stream`)

Gateway continues emitting `repos.snapshot`, `repo.state`, `workbench.update`, `chat.events`, `activity.batch`, `instance.reset`, and `heartbeat`, plus:

1. **`workbench.update`**: `view` includes populated `activeInitiatives`, `tickets[i].initiativeId`/`initiativeSlug`/`approvalId`, `slots.design`, `tokens.design`, and `models.design`.
2. **`initiative.update`** (emitted when an active repo's `activeInitiatives`, initiative stage, `pendingApproval`, or linked `ticketIds` changes, or upon initiative write/approve/spawn/archive):
```json
{
  "repoKey": "org__demo",
  "repository": "org/demo",
  "initiatives": [
    {
      "id": "init-uuid-1",
      "title": "达人知识图谱",
      "slug": "creator-kg",
      "stage": "executing",
      "pendingApproval": false,
      "ticketIds": ["ticket-abc", "ticket-def"],
      "updatedAt": 1797582600000
    }
  ]
}
```
