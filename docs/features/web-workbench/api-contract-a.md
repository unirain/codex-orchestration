# Phase A Shared API & Host Contract (`api-contract-a`)

Status: FROZEN FOR GATE-001 (Phase A)
Applies to: `TASK-002` (Single-Repo Host), `TASK-003` (Local Web Gateway), `TASK-004` (Local Web SPA)
Related Specs: `docs/features/web-workbench/spec.md` (`IR-001`, `IR-003`, `IR-006`, `SEC-001`～`SEC-004`, `IMP-004`, `IMP-005`)

> **Provider-Agnostic Boundary (`IMP-005`)**: Neither the Single-Repo Host workbench commands nor the `/api/v1` Gateway REST/SSE payloads expose provider-specific protocol identifiers (`turnId`, `itemId`, `threadId`, or vendor error wrappers).

---

## 1. Security & Transport Invariants (`SEC-001`, `SEC-002`, `SEC-004`)

1. **Loopback Only**: Local Web Gateway binds strictly to `127.0.0.1:<port>`.
2. **Host Header Check**: Every request must carry `Host: 127.0.0.1:<port>` (or `localhost:<port>` matching the bound loopback port); mismatches fail with HTTP `403` (`INVALID_HOST`).
3. **Origin & Fetch-Metadata Check**: All `POST` write requests and `GET /api/v1/stream` reject cross-site `Origin` or `Sec-Fetch-Site: cross-site` with HTTP `403` (`FORBIDDEN_ORIGIN`).
4. **One-Time Launch Token -> Cookie + CSRF**:
   - `POST /auth/exchange` accepts a 64-byte high-entropy one-time launch token (5-minute TTL, invalidated on first exchange).
   - Sets `Set-Cookie: orch_session=<opaque>; HttpOnly; SameSite=Strict; Path=/`.
   - Returns `{ ok: true, csrfToken: "<hex>", expiresAt: "<iso>" }`.
   - All `/api/v1/*` endpoints require a valid `orch_session` cookie (`401 UNAUTHORIZED` otherwise).
   - All `POST /api/v1/*` endpoints additionally require header `X-CSRF-Token: <csrfToken>` (`403 INVALID_CSRF` otherwise).
5. **Single-Repo Credentials Isolation**: Per-repo `instance.json` Bearer keys remain strictly inside Gateway memory and CLI processes. Never emit them in HTML, JS bundles, JSON responses, URLs, or SSE events.
6. **CSP & Output Sanitization**:
   - Gateway serves static SPA assets and API responses with `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.
   - All host-returned summaries, activity details, diffs, faults, test excerpts, and denied targets are pre-redacted (`[REDACTED]`) and control-character sanitized before leaving the host.
7. **Target Repository Binding (`BR-001`)**: Every `POST /api/v1/repos/:repoKey/*` payload MUST include `"repository": "<owner/name>"` matching the `:repoKey` target; mismatch returns HTTP `400` (`REPO_MISMATCH`).

---

## 2. Error Envelope & Standard Error Codes

All non-2xx HTTP responses from Gateway use JSON:

```json
{
  "error": "Human-readable sanitized description",
  "code": "BASE_TREE_CONFLICT",
  "currentBaseTree": "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
}
```

| HTTP Status | `code` | Meaning |
|---|---|---|
| `400` | `BAD_REQUEST` | Malformed JSON, missing required field, invalid query parameter |
| `400` | `REPO_MISMATCH` | `body.repository` does not match `:repoKey` repository |
| `400` | `TICKET_ENDED` | Mutation attempted on an ended ticket |
| `400` | `NOT_RETRYABLE` | Ticket is not in `failed`/`blocked` + `canRetry` state |
| `401` | `UNAUTHORIZED` | Missing or expired `orch_session` cookie |
| `401` | `INVALID_TOKEN` | Launch token invalid, expired, or already used on `/auth/exchange` |
| `403` | `INVALID_HOST` | `Host` header failed loopback check |
| `403` | `FORBIDDEN_ORIGIN` | Cross-origin request or disallowed `Sec-Fetch-Site` |
| `403` | `INVALID_CSRF` | Missing or mismatched `X-CSRF-Token` |
| `404` | `REPO_NOT_FOUND` | Unknown `:repoKey` |
| `404` | `TICKET_NOT_FOUND` | Unknown `:ticketId` |
| `409` | `BASE_TREE_CONFLICT` | `review-submit` with `strategy: "strict"` detected drift; includes `currentBaseTree`, `requestedBaseTree`, `workspaceState` |
| `409` | `IDEMPOTENCY_CONFLICT` | Stable `id` reused with a different payload |
| `409` | `RECOVERY_IN_PROGRESS` | `retry` blocked while ticket is in `host_recovery` reconciliation |
| `422` | `LEGACY_HOST` | Connected host does not support Phase A workbench commands |
| `503` | `HOST_UNAVAILABLE` | Target repo host is `stopped`, `starting`, or unreachable (`error`) |

---

## 3. Authentication & Multi-Repo Discovery

### `POST /auth/exchange`

Request:
```json
{
  "token": "9f8e7d6c..."
}
```

Response (`200 OK`, sets `Set-Cookie: orch_session=...; HttpOnly; SameSite=Strict; Path=/`):
```json
{
  "ok": true,
  "csrfToken": "a1b2c3d4e5f6...",
  "expiresAt": "2026-12-18T18:00:00.000Z"
}
```

### `GET /api/v1/repos`

Response (`200 OK`):
```json
{
  "repos": [
    {
      "repoKey": "org__demo",
      "repository": "org/demo",
      "state": "connected",
      "defaultSelected": true,
      "legacy": false,
      "capabilities": {
        "workbenchView": true,
        "activity": true,
        "changes": true,
        "review": true,
        "retry": true,
        "grantCheck": true
      },
      "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
      "remoteWrites": false,
      "githubAccount": "bot-account",
      "runningTickets": 1,
      "activeInitiatives": 0,
      "attentionCount": 0,
      "faultCount": 0
    },
    {
      "repoKey": "org__idle",
      "repository": "org/idle",
      "state": "stopped",
      "defaultSelected": false,
      "legacy": false,
      "capabilities": {
        "workbenchView": false,
        "activity": false,
        "changes": false,
        "review": false,
        "retry": false,
        "grantCheck": false
      },
      "instanceId": null,
      "remoteWrites": false,
      "githubAccount": null,
      "runningTickets": 0,
      "activeInitiatives": 0,
      "attentionCount": 0,
      "faultCount": 0
    }
  ],
  "configWarnings": [
    {
      "path": "/Users/me/.config/codex-orchestration/repos/bad.json",
      "reason": "Config file must not be group/world writable"
    }
  ]
}
```

When a running host returns `Unknown command` / `Unknown operation` for `workbench-view`, Gateway sets `state: "legacy"`, `legacy: true`, `capabilities: { workbenchView: false, activity: false, changes: false, review: false, retry: false, grantCheck: false }`, and `legacyReason: "Host does not support workbench commands"`.

### `POST /api/v1/repos/:repoKey/activate`

Requires `X-CSRF-Token`. Starts an inactive (`stopped` / `error`) repo host via `ensureHost()` and connects Gateway.

Request:
```json
{
  "repository": "org/idle"
}
```

Response (`200 OK`):
```json
{
  "repo": {
    "repoKey": "org__idle",
    "repository": "org/idle",
    "state": "connected",
    "defaultSelected": false,
    "legacy": false,
    "capabilities": {
      "workbenchView": true,
      "activity": true,
      "changes": true,
      "review": true,
      "retry": true,
      "grantCheck": true
    },
    "instanceId": "0b5a4d11-1122-4433-8899-aabbccddeeff",
    "remoteWrites": false,
    "githubAccount": null,
    "runningTickets": 0,
    "activeInitiatives": 0,
    "attentionCount": 0,
    "faultCount": 0
  }
}
```

---

## 4. Phase A Single-Repo Host Commands & `/api/v1` REST Endpoints

### 4.1 `workbench-view` <-> `GET /api/v1/repos/:repoKey/workbench`

Host command: `POST /workbench-view` with `{}` (or `{ repo }`).
Gateway response (`200 OK`) — in `connected` mode, returns `WorkbenchView` plus `legacy: false` and `capabilities`:

```json
{
  "version": 1,
  "legacy": false,
  "capabilities": {
    "workbenchView": true,
    "activity": true,
    "changes": true,
    "review": true,
    "retry": true,
    "grantCheck": true
  },
  "stream": "d5d0f2f3-2d33-4a92-92cb-16aa0e98e1b0",
  "repo": "org/demo",
  "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
  "remoteWrites": false,
  "githubAccount": "bot-account",
  "slots": {
    "worker": { "occupied": 1, "limit": 4, "standardLimit": 3 },
    "design": { "active": 0, "limit": 2 }
  },
  "tokens": { "main": 1200, "worker": 4800, "design": 0 },
  "models": { "main": null, "worker": "gpt-5.4", "design": null },
  "tickets": [
    {
      "id": "ticket-1",
      "title": "Fix address validation",
      "status": "ready",
      "stage": { "stage": "person", "action": "review" },
      "canRetry": false,
      "mandate": {
        "strength": "explicit",
        "policyVersion": "terminal-1",
        "basis": {
          "via": "addressed",
          "addressed": "direct",
          "sender": "me",
          "source": "terminal",
          "scope": { "repository": "org/demo" }
        },
        "actor": { "source": "terminal", "id": "me" },
        "scope": "Validate email format"
      },
      "initiativeId": null,
      "deniedTargets": [],
      "tests": [
        {
          "id": "test-1",
          "ticketId": "ticket-1",
          "assignmentId": "assignment:ticket-1:0",
          "command": "npm test TOKEN=[REDACTED]",
          "commit": "abc1234",
          "dirty": false,
          "image": "sha256:abc",
          "startedAt": 1797581000000,
          "endedAt": 1797581005000,
          "status": "passed",
          "exitCode": 0,
          "excerpt": null,
          "truncated": false,
          "cleared": false,
          "feedback": "delivered"
        }
      ],
      "pulls": [],
      "deliveries": [],
      "tokens": 4800,
      "createdAt": "2026-12-18T08:00:00.000Z",
      "updatedAt": "2026-12-18T08:05:00.000Z"
    }
  ],
  "activeInitiatives": [],
  "latestActivitySeq": 18,
  "latestChatSeq": 4,
  "faults": [],
  "deniedTargets": []
}
```

In `legacy` mode, Gateway falls back to `chat-view` + `status` and returns `legacy: true` with `capabilities` all `false`, `instanceId: null`, `latestActivitySeq: 0`, and `tickets` mapped from `chat-view`.

### 4.2 `workbench-activity` <-> `GET /api/v1/repos/:repoKey/activity` & `GET /api/v1/repos/:repoKey/activity/:seq`

- **List summaries**: Host `POST /workbench-activity` `{ afterSeq?: number, owner?: string, limit?: number }` (`limit` max 200).
  Gateway `GET /api/v1/repos/:repoKey/activity?afterSeq=0&owner=ticket-1&limit=200`:
  ```json
  {
    "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
    "latestSeq": 18,
    "items": [
      {
        "seq": 18,
        "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
        "owner": "ticket-1",
        "kind": "command",
        "status": "completed",
        "summary": "Command completed: npm test (exit 0)",
        "startedAt": 1797581000000,
        "endedAt": 1797581005000,
        "durationMs": 5000,
        "hasDetail": true,
        "truncated": false
      }
    ]
  }
  ```

- **Read single detail**: Host `POST /workbench-activity` `{ seq: number }`.
  Gateway `GET /api/v1/repos/:repoKey/activity/18`:
  ```json
  {
    "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
    "entry": {
      "seq": 18,
      "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
      "owner": "ticket-1",
      "kind": "command",
      "status": "completed",
      "summary": "Command completed: npm test (exit 0)",
      "startedAt": 1797581000000,
      "endedAt": 1797581005000,
      "durationMs": 5000,
      "hasDetail": true,
      "truncated": true,
      "detail": "...key=[REDACTED]\nAll 12 tests passed\n"
    }
  }
  ```

### 4.3 `ticket-changes` <-> `GET /api/v1/repos/:repoKey/tickets/:ticketId/changes`

Host command: `POST /ticket-changes` `{ ticket, path? }`.
Gateway: `GET /api/v1/repos/:repoKey/tickets/:ticketId/changes?path=src/validate.ts`.

Response (`200 OK`):
```json
{
  "ticket": "ticket-1",
  "state": "ok",
  "baseCommit": "f5c922f7fc44badf4a4290620bcad0bfcabd002e",
  "baseBranch": "master",
  "branch": "ticket/0123456789abcdef01234567",
  "baseTree": "9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b",
  "files": [
    {
      "path": "src/validate.ts",
      "status": "modified",
      "additions": 12,
      "deletions": 2,
      "binary": false
    },
    {
      "path": "tests/validate.test.ts",
      "status": "added",
      "additions": 24,
      "deletions": 0,
      "binary": false
    }
  ],
  "diffs": [
    {
      "path": "src/validate.ts",
      "patch": "diff --git a/src/validate.ts b/src/validate.ts\n...",
      "truncated": false,
      "binary": false
    }
  ],
  "truncated": false
}
```

- When workspace directory is absent: `state: "missing"`, `baseTree: null`, `files: []`, `diffs: []`, `truncated: false`.
- When workspace exists without Git worktree metadata: `state: "no-git"`, `baseTree: null`, `files: []`, `diffs: []`, `truncated: false`.
- Single-file diff is capped at `64 KiB` (65,536 bytes); aggregate multi-file preview without `path` is capped at `256 KiB` (262,144 bytes). All patches are redacted (`[REDACTED]`) and control-character sanitized.

### 4.4 `review-submit` <-> `POST /api/v1/repos/:repoKey/tickets/:ticketId/review`

Host command: `POST /review-submit`.
Gateway request (requires `X-CSRF-Token`, `repository` matches target repo):

```json
{
  "repository": "org/demo",
  "id": "rev-client-uuid-1",
  "baseTree": "9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b",
  "strategy": "strict",
  "comments": [
    {
      "path": "src/validate.ts",
      "startLine": 14,
      "endLine": 16,
      "excerpt": "if (!email.includes('@')) return false",
      "comment": "Reject whitespace and missing domain TLD as well."
    }
  ]
}
```
*(Host `review-submit` expects `repo`, `id`, `ticket`, `baseTree`, `strategy?`, `comments`; Gateway maps `repository` -> `repo` and `:ticketId` -> `ticket`.)*

Success Response (`200 OK`):
```json
{
  "ok": true,
  "id": "rev-client-uuid-1",
  "ticket": "ticket-1",
  "baseTree": "9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b",
  "currentBaseTree": "9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b",
  "strategy": "strict",
  "status": "queued",
  "count": 1,
  "triggerId": "review:..."
}
```
- If ticket is manually paused (`supervision.isPaused(ticket)`): `status` is `"paused"` (pause is preserved; comments are stored for later resume).
- Idempotent: repeating the exact `(id, payload)` returns the original `200 OK` receipt; reusing `id` with a different payload returns `409 IDEMPOTENCY_CONFLICT`.

Conflict Response (`409 Conflict` from Gateway; `conflict: true` from Host):
```json
{
  "ok": false,
  "conflict": true,
  "code": "BASE_TREE_CONFLICT",
  "error": "Workspace baseTree changed since review started",
  "ticket": "ticket-1",
  "requestedBaseTree": "9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b",
  "currentBaseTree": "111122223333444455556666777788889999aaaa",
  "workspaceState": "ok"
}
```
- Client may refresh diff or explicitly resubmit with `"strategy": "force-with-context"` (using a fresh `id`).

### 4.5 `retry` <-> `POST /api/v1/repos/:repoKey/tickets/:ticketId/retry`

Host command: `POST /retry` `{ repo?, ticket }`.
Gateway request (`X-CSRF-Token`):
```json
{
  "repository": "org/demo"
}
```

Response (`200 OK`):
```json
{
  "retried": "ticket-1",
  "assignmentId": "assignment:ticket-1:1",
  "status": "queued"
}
```

Rejected when ticket is ended (`400 TICKET_ENDED`), in `host_recovery` (`409 RECOVERY_IN_PROGRESS`), or latest report is not `failed`/`blocked` + `canRetry` (`400 NOT_RETRYABLE`).

### 4.6 `grant-check` <-> `POST /api/v1/repos/:repoKey/grant-check`

Host command: `POST /grant-check` `{ repo? }`. Read-only; never mutates `allow-write`.
Gateway request (`X-CSRF-Token`):
```json
{
  "repository": "org/demo"
}
```

Response (`200 OK`):
```json
{
  "repository": "org/demo",
  "githubAccount": "bot-account",
  "configured": true,
  "verified": true,
  "canPush": true,
  "remoteWrites": false
}
```

Failure example (still `200 OK` structured diagnostic, `allow-write` unchanged):
```json
{
  "repository": "org/demo",
  "githubAccount": "bot-account",
  "configured": true,
  "verified": false,
  "canPush": false,
  "remoteWrites": false,
  "reason": "Repository identity or push permission mismatch"
}
```

### 4.7 Existing Host Commands Bridged via `/api/v1`

| Gateway Endpoint | Method | Request Body | Host Command |
|---|---|---|---|
| `/api/v1/repos/:repoKey/events?after=<n>` | `GET` | — | `chat-events` (`{ after }`) |
| `/api/v1/repos/:repoKey/tickets/:ticketId` | `GET` | — | `show` (`{ ticket }`) |
| `/api/v1/repos/:repoKey/trace?trigger=<id>` | `GET` | — | `trace` (`{ trigger }`) |
| `/api/v1/repos/:repoKey/say` | `POST` | `{ repository, id, text }` | `say` (`{ id, text }`) |
| `/api/v1/repos/:repoKey/answer` | `POST` | `{ repository, id, ticket, question, text, mode }` | `answer` (`{ id, repo, ticket, question, text, mode }`) |
| `/api/v1/repos/:repoKey/submission` | `POST` | `{ repository, id }` | `submission` (`{ id }`) |
| `/api/v1/repos/:repoKey/tickets/:ticketId/pause` | `POST` | `{ repository }` | `pause` (`{ ticket }`) |
| `/api/v1/repos/:repoKey/tickets/:ticketId/resume` | `POST` | `{ repository }` | `resume` (`{ ticket }`) |
| `/api/v1/repos/:repoKey/tickets/:ticketId/clear-excerpts` | `POST` | `{ repository }` | `clear-excerpts` (`{ ticket }`) |
| `/api/v1/repos/:repoKey/tickets/:ticketId/track-pr` | `POST` | `{ repository, pr }` | `track-pr` (`{ ticket, pr }`) |
| `/api/v1/repos/:repoKey/role-model` | `POST` | `{ repository, role, model }` | `role-model` (`{ role, model }`) |
| `/api/v1/repos/:repoKey/grant` | `POST` | `{ repository, confirmRepository }` | `grant` (`{}`) after `confirmRepository === repository` |
| `/api/v1/repos/:repoKey/revoke` | `POST` | `{ repository }` | `revoke` (`{}`) |

---

## 5. Server-Sent Events (`GET /api/v1/stream`)

- **Authentication**: Requires valid `orch_session` cookie and same-origin `Origin` / `Sec-Fetch-Site`.
- **Query / Replay**: `?repo=<repoKey>&afterSeq=<n>&afterChat=<n>`, plus `Last-Event-ID` header (`<repoKey>:<seq>` or `<seq>`).
- **Reconnect Cursor Reset**: When a single-repo host restarts, its `instanceId` changes; Gateway emits `instance.reset` so the SPA resets its `afterSeq` cursor to `0` and refreshes `workbench`.

### Event Types & Payloads

1. `repos.snapshot`
```json
{ "repos": [ /* RepoSummary[] */ ], "configWarnings": [] }
```

2. `repo.state`
```json
{
  "repoKey": "org__demo",
  "repository": "org/demo",
  "state": "connected",
  "legacy": false,
  "capabilities": {
    "workbenchView": true,
    "activity": true,
    "changes": true,
    "review": true,
    "retry": true,
    "grantCheck": true
  },
  "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9"
}
```

3. `workbench.update`
```json
{
  "repoKey": "org__demo",
  "repository": "org/demo",
  "view": { /* WorkbenchView */ }
}
```

4. `chat.events`
```json
{
  "repoKey": "org__demo",
  "repository": "org/demo",
  "stream": "d5d0f2f3-2d33-4a92-92cb-16aa0e98e1b0",
  "latest": 5,
  "items": [ { "seq": 5, "id": "ack-1", "kind": "accepted", "text": "...", "ticket": "ticket-1" } ]
}
```

5. `activity.batch` (SSE `id: <repoKey>:<latestSeq>`)
```json
{
  "repoKey": "org__demo",
  "repository": "org/demo",
  "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
  "latestSeq": 18,
  "items": [ /* ActivitySummary[] */ ]
}
```

6. `instance.reset`
```json
{
  "repoKey": "org__demo",
  "repository": "org/demo",
  "previousInstanceId": "old-uuid",
  "instanceId": "612c4175-fa83-455b-bf1a-54cba5b8c2b9",
  "reason": "host_restarted"
}
```

7. `heartbeat`
```json
{ "ts": "2026-12-18T08:15:00.000Z" }
```
