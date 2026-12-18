# Local Web Workbench — Phase A & Phase B Acceptance Report

- Feature: `web-workbench`
- Branch: `work/web-workbench-b`
- Gate: `GATE-004` (Final Acceptance & Completion Gate)
- SQLite Schema Version: `formatVersion = 4` (`PRAGMA user_version = 4`, lossless `v3 -> v4` upgrade with automatic `0600` `VACUUM INTO` `.v3-*.backup`)

## 1. Environment & Build Verification

- OS: macOS (Apple Silicon)
- Runtime: Node.js `v26.13.0` (`>=24.2.0`), npm `11.20.0`
- Frontend toolchain: React 19, TypeScript, Vite 6.4.6, Vitest 3.2.7 + jsdom
- Legacy draft cleanup (`DEC-003`): `docs/features/terminal-workbench/` removed in Phase A
- `web/dist/index.html` zero-inline-script & CSP check:
  - Served with `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
  - Built HTML references only external bundled assets (`/assets/index-*.js` and `/assets/index-*.css`) with zero inline `<script>` blocks and zero injected single-repo Bearer credentials.

## 2. Automated Verification Summary

| Command | Result | Key Metrics |
|---|---|---|
| `npm --prefix web run test` | PASS (exit `0`) | `Test Files 3 passed (3)`, `Tests 23 passed (23)` (`utils.test.ts` 2, `App.test.tsx` 13, `PhaseB.test.tsx` 8) |
| `npm --prefix web run build` | PASS (exit `0`) | `tsc --noEmit && vite build`, `46 modules transformed`, `dist/index.html 0.43 kB`, CSS `17.49 kB`, JS `406.41 kB` |
| `node --test tests/web-workbench-phase-a.test.ts tests/web-workbench-phase-b.test.ts` | PASS (exit `0`) | `tests 6, pass 6, fail 0, skipped 0` |
| `npm test` | PASS (exit `0`) | `tests 153, pass 136, fail 0, skipped 17` (the 17 skipped cases are pre-existing opt-in live DeepSeek / Docker / live App Server tests) |

## 3. Acceptance Criteria Evidence Matrix (`AC-001` ~ `AC-010`)

| AC ID | Acceptance Requirement Summary | Automated Verification Evidence |
|---|---|---|
| `AC-001` | Local loopback Gateway (`127.0.0.1`), single-use token exchange -> `HttpOnly; SameSite=Strict` cookie + CSRF, Host/Origin/CSRF rejection, zero Bearer key leakage, trusted multi-repo discovery + permission/conflict alerts, on-demand start of `defaultSelected`, repo switch & fault isolation | `tests/config-discovery.test.ts`, `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts` (`AC-001 & AC-008`), `web/src/App.test.tsx` |
| `AC-002` | Real-time SSE (`workbench.update`, `chat.events`, `activity.batch`, `instance.reset`), `< 1s` active repo / `<= 3s` connected idle repo, 50-entry per-owner cap + 4 KiB UTF-8 truncation, background error surfacing, `0` new `host_turns` on read-only endpoints | `tests/activity.test.ts`, `tests/codex-session.test.ts`, `tests/workbench-host-contract.test.ts`, `tests/web-workbench-phase-a.test.ts` (`AC-002 & AC-008`) |
| `AC-003` | Read-only worktree diff (`GIT_INDEX_FILE` temp index, untracked included, 64/256 KiB caps, `baseTree`), batch review submission (`review-submit`) -> 1 targeted human input, zero Main Eval, idempotency replay/conflict, `409 BASE_TREE_CONFLICT`, `force-with-context`, manual pause priority, ended rejection | `tests/workbench-host-contract.test.ts`, `tests/review-submit.test.ts`, `tests/web-workbench-phase-a.test.ts` (`AC-003 & AC-008`), `web/src/App.test.tsx` |
| `AC-004` | Targeted `answer` (manual pause honored), `say`, `pause`/`resume`, `retry` (rejecting `host_recovery` & non-retryable), `clear-excerpts`, `role-model`, read-only `grant-check` -> `confirmRepository` `grant` -> `revoke`, Gateway restart reconnect without stopping single-repo hosts, `legacy` host degradation | `tests/workbench-host-contract.test.ts`, `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts` (`AC-004 & AC-010`) |
| `AC-005` | Single conversation entry: light Q&A uses `reply` directly (0 tickets, 0 initiatives, 0 containers); open discussion creates/continues `Initiative` on independent `design` session (max 2 concurrent turns, zero impact on 3+1 Worker slots); mid-discussion explicit bugfix routes via `accept` cleanly; cross-topic ambiguity triggers `clarify` | `tests/main-reply-and-initiative.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts` (`AC-005, AC-006, AC-007 & AC-008`) |
| `AC-006` | `design` runs in isolated zero-Shell `designTransport` (`sandbox: 'read-only'`, all built-in tools disabled, `web_search: 'disabled'`, isolated `0700` `design-service`/`design-cwd`, zero `GH_TOKEN`/`GITHUB_TOKEN`/`GH_CONFIG_DIR`/personal `~/.codex`); 100% hard blocking on adversarial prompt injection (`.env`, `.ENV`, `server.key`, `.git/config`, symlink escape, `../`, `.ts` writes, cross-initiative slug) with redacted `host_faults` & `ActivityFeed` alerts and zero Git/source mutation | `tests/initiative-fs.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts` (`AC-005, AC-006, AC-007 & AC-008`) |
| `AC-007` | Read-only `GET /initiatives` & `GET /initiatives/:id` (`0` model turns); `plan.md` SHA-256 approval & deterministic task preview; single-byte edit -> automatic `stale` + `409 APPROVAL_STALE` blocking `spawn`; approved `spawn` creates independent `explicit` `Ticket` + immutable `Mandate` via Engine Policy Gate (`id` idempotency / `409 IDEMPOTENCY_CONFLICT`); `archive` preserves running tickets & docs; 3-way `trace` (`trigger` / `ticket` / `initiative`) + SSE `initiative.update` | `tests/initiative-approval.test.ts`, `tests/web-gateway-phase-b.test.ts`, `tests/web-workbench-phase-b.test.ts` (`AC-005, AC-006, AC-007 & AC-008`), `web/src/PhaseB.test.tsx` |
| `AC-008` | End-to-end redaction of `modelKeyEnv`, `ghp_` / `github_pat_`, `Authorization` headers, and credential URLs across `ActivityFeed`, diffs, exceptions, initiative reads/docs; Markdown XSS neutralization (`DOMPurify`); strict CSP headers & zero inline `<script>` in `web/dist/index.html` | `tests/activity.test.ts`, `tests/workbench-host-contract.test.ts`, `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts`, `tests/web-workbench-phase-b.test.ts`, `web/src/PhaseB.test.tsx` |
| `AC-009` | Real `v3` SQLite (`domain_*` + `host_*`) automatically backed up via `VACUUM INTO` at `0600` (`.v3-*.backup`) and migrated losslessly to `formatVersion = 4` (`PRAGMA user_version = 4`); `v5+` rejected; `design` `tool_receipts` prevents replay overwrite across restart; Phase A-only / legacy hosts degrade cleanly (`capabilities.initiatives = false`, `422 LEGACY_HOST`) without breaking Phase A | `tests/initiative-storage.test.ts`, `tests/storage.test.ts`, `tests/design-session.test.ts`, `tests/web-gateway-phase-b.test.ts`, `tests/web-workbench-phase-b.test.ts` (`AC-009 & AC-010`) |
| `AC-010` | Existing CLI subcommands (`say`, `status`, `show`, `trace`, `pause`, `resume`, `grant`, `revoke`, `stop`) preserve piped JSON schemas and exit codes; `README.md` documents Phase A/B usage, `web/` build/test, and `v3 -> v4` backup/rollback | `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts`, `tests/web-workbench-phase-b.test.ts` (`AC-009 & AC-010`), `README.md` |

## 4. Full Specification Requirement & Decision Traceability Closure (48 Requirements + 3 Decisions)

- **Functional Requirements (`FR-001` ~ `FR-011`)**:
  - `FR-001` (trusted multi-repo discovery & isolation): `src/host/config.ts`, `src/web/pool.ts` (`AC-001`)
  - `FR-002` (loopback Gateway & static SPA + multi-repo switching): `src/web/gateway.ts`, `src/cli.ts`, `web/src/` (`AC-001`)
  - `FR-003` (summary-first real-time activity & bounded detail): `src/codex/session.ts`, `src/host/activity.ts`, `src/host/runtime.ts` (`AC-002`)
  - `FR-004` (ticket list, state/mandate/pauseCause/faults, live conversation & control actions): `src/host/chat.ts`, `web/src/components/ControlPanel.tsx` (`AC-003`, `AC-004`)
  - `FR-005` (worktree diff view & batch line review submission): `src/host/changes.ts`, `src/host/review.ts`, `web/src/components/DiffPanel.tsx` (`AC-003`)
  - `FR-006` (model selection & read-only `grant-check` -> `grant` / `revoke` confirmation): `src/host/runtime.ts`, `src/web/gateway.ts`, `web/src/components/ControlPanel.tsx` (`AC-004`)
  - `FR-007` (single-entry `reply` Q&A vs `initiative` vs fast `accept` / `clarify`): `src/codex/tools.ts`, `src/domain.ts`, `src/host/tools.ts` (`AC-005`)
  - `FR-008` (per-initiative `design` thread + 2-concurrency queue independent from 3+1 Worker slots): `src/host/runtime.ts`, `src/host/initiatives.ts` (`AC-005`)
  - `FR-009` (read-only repo tools + `docs/initiatives/{slug}/*.md` restricted writes + zero Git/source change): `src/host/initiative-fs.ts`, `src/host/tools.ts` (`AC-006`)
  - `FR-010` (initiative doc panel, SHA-256 approval, preview & spawn tickets, 3-way `trace`, archive): `src/host/initiatives.ts`, `src/host/runtime.ts`, `web/src/components/InitiativePanel.tsx` (`AC-007`)
  - `FR-011` (CLI compatibility + `cli web` subcommand): `src/cli.ts`, `src/host/launch.ts` (`AC-010`)
- **Business Rules (`BR-001` ~ `BR-008`)**:
  - `BR-001` (explicit active-repo binding & `repository` mismatch rejection): `src/web/gateway.ts`, `src/host/runtime.ts` (`AC-001`)
  - `BR-002` (manual pause priority on `answer` & `review-submit`, Main zero source access): `src/host/review.ts`, `src/host/tools.ts` (`AC-004`, `AC-005`)
  - `BR-003` (default repo lazy start; unactivated repos stay `stopped`): `src/web/pool.ts` (`AC-001`)
  - `BR-004` (`baseTree` strict conflict rejection & `force-with-context`): `src/host/changes.ts`, `src/host/review.ts` (`AC-003`)
  - `BR-005` (`retry` limited to `failed`/`blocked` + `canRetry` + outside `host_recovery`, Mandate immutable): `src/host/runtime.ts` (`AC-004`, `AC-005`)
  - `BR-006` (`design` cannot create Tickets directly; `spawn` requires latest matching `plan.md` SHA-256): `src/codex/tools.ts`, `src/host/initiatives.ts`, `src/host/runtime.ts` (`AC-005`, `AC-007`)
  - `BR-007` (archive blocks further design/spawn without altering running tickets or disk docs): `src/host/initiatives.ts`, `src/host/runtime.ts` (`AC-007`)
  - `BR-008` (idempotency keys & payload-conflict rejection on `review-submit`, `initiative-message`, `initiative-spawn`): `src/host/review.ts`, `src/host/runtime.ts` (`AC-003`, `AC-007`)
- **Data & Storage (`DR-001` ~ `DR-006`)**:
  - `DR-001` (`ActivityFeed` schema, per-owner 50 ring buffer, 4 KiB detail): `src/host/activity.ts` (`AC-002`)
  - `DR-002` (`binding.json` + `repos/*.json` trusted discovery): `src/host/config.ts` (`AC-001`)
  - `DR-003` (`ticket-changes` `state` / `baseTree` / `files` / `diffs`): `src/host/changes.ts` (`AC-003`)
  - `DR-004` (`review_submissions` & `terminalTrigger` persistence): `src/host/review.ts` (`AC-003`)
  - `DR-005` (`host_initiatives*` tables, `v3 -> v4` upgrade + `0600` `.v3-*.backup`, `domain_*` untouched): `src/host/storage.ts`, `src/host/initiatives.ts` (`AC-007`, `AC-009`, `AC-010`)
  - `DR-006` (`docs/initiatives/{slug}/*.md` storage layout & 64 KiB cap): `src/host/initiative-fs.ts` (`AC-006`)
- **Interfaces (`IR-001` ~ `IR-006`)**:
  - `IR-001` (`workbench-view`, `workbench-activity`, `ticket-changes`, `review-submit`, `retry`, `grant-check`): `src/host/chat.ts`, `src/host/runtime.ts`, `docs/features/web-workbench/api-contract-a.md` (`AC-002`~`AC-004`)
  - `IR-002` (`initiatives-list`, `initiative-show`, `initiative-message`, `initiative-approve`, `initiative-spawn`, `initiative-archive`, 3-way `trace`): `src/host/runtime.ts`, `docs/features/web-workbench/api-contract-b.md` (`AC-007`)
  - `IR-003` (`/auth/exchange`, `/api/v1/*`, `/api/v1/stream` SSE + `legacy` degradation): `src/web/auth.ts`, `src/web/gateway.ts`, `src/web/pool.ts` (`AC-001`, `AC-009`)
  - `IR-004` (Codex activity normalization & bounded early-activity buffer): `src/codex/session.ts` (`AC-002`)
  - `IR-005` (`orchestrator_route` `reply`/`initiative` & `design` 5 dynamic tools): `src/codex/tools.ts`, `src/host/tools.ts` (`AC-005`, `AC-006`)
  - `IR-006` (`orch web [--config PATH] [--port N] [--no-open]` lifecycle decoupling): `src/cli.ts`, `src/host/launch.ts` (`AC-001`)
- **AI & Safety (`AI-001` ~ `AI-005`)**:
  - `AI-001` (zero model calls for monitoring/diff/review/approve/preview): `src/host/activity.ts`, `src/host/changes.ts`, `src/host/review.ts` (`AC-002`, `AC-003`)
  - `AI-002` (prompt injection resistance & `design` sandbox + read-only repo isolation): `src/codex/session.ts`, `src/host/initiative-fs.ts` (`AC-005`, `AC-006`)
  - `AI-003` (deterministic `plan.md` task extraction & Engine Policy Gate spawn): `src/host/initiatives.ts`, `src/host/runtime.ts` (`AC-003`, `AC-004`, `AC-007`)
  - `AI-004` (adversarial evaluation suite blocking sensitive files, symlinks, `.ts` writes, cross-slug writes): `tests/initiative-fs.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts` (`AC-006`)
  - `AI-005` (Main/Design/Worker per-role token & model observability + isolation): `src/host/supervision.ts`, `src/host/runtime.ts` (`AC-003`, `AC-005`, `AC-006`)
- **Security (`SEC-001` ~ `SEC-006`)**:
  - `SEC-001` (Host/Origin/Sec-Fetch-Site/Cookie/CSRF, CSP, single-use token, zero Bearer in browser): `src/web/auth.ts`, `src/web/gateway.ts` (`AC-001`, `AC-008`)
  - `SEC-002` (permanent active repo bar, write-auth highlight, `grant` repository confirmation): `web/src/components/TopBar.tsx`, `web/src/components/ControlPanel.tsx` (`AC-004`)
  - `SEC-003` (isolated `designTransport` zero `GH_TOKEN`/`GITHUB_TOKEN`/`GH_CONFIG_DIR`/personal `~/.codex`): `src/host/runtime.ts`, `src/codex/session.ts` (`AC-006`)
  - `SEC-004` (secret redaction + ANSI sanitization + `DOMPurify` Markdown sanitization): `src/host/supervision.ts`, `src/host/activity.ts`, `web/src/components/InitiativePanel.tsx` (`AC-002`, `AC-008`)
  - `SEC-005` (`binding.json` & `repos/*.json` `lstatSync`/UID/`0o022` enforcement): `src/host/config.ts` (`AC-001`)
  - `SEC-006` (human approval SHA-256 gate + `409 APPROVAL_STALE` blocking unauthorized spawn): `src/host/initiatives.ts`, `src/host/runtime.ts` (`AC-007`)
- **Non-Functional & Observability (`NFR-001` ~ `NFR-004`, `OBS-001` ~ `OBS-002`)**:
  - `NFR-001` (`< 1s` SSE active push, `<= 3s` connected idle refresh, idle pause): `src/web/pool.ts` (`AC-002`)
  - `NFR-002` (single-repo timeout/failure isolated to `error` status): `src/web/pool.ts` (`AC-001`)
  - `NFR-003` (per-owner 50-entry / 4 KiB activity cap, 64/256 KiB diff cap, 2-turn design limit): `src/host/activity.ts`, `src/host/changes.ts`, `src/host/runtime.ts` (`AC-002`)
  - `NFR-004` (lossless `v3 -> v4` upgrade, `0600` backup, Gateway restart reconnect, `legacy` fallback): `src/host/storage.ts`, `src/web/pool.ts` (`AC-004`, `AC-009`, `AC-010`)
  - `OBS-001` (per-role token totals & sanitized `host_faults` + `ActivityFeed` security violations): `src/host/supervision.ts`, `src/host/tools.ts`, `src/host/activity.ts` (`AC-002`, `AC-006`)
  - `OBS-002` (3-way `trace` linking `trigger` <-> `ticket` <-> `initiative` + `approvalId`/`docSha256`): `src/host/runtime.ts`, `src/host/chat.ts` (`AC-007`)
- **Architectural Decisions (`DEC-001` ~ `DEC-003`)**:
  - `DEC-001` (Local loopback Gateway + Vite/React/TS SPA + Provider-agnostic contracts): `src/web/*`, `web/`, `docs/features/web-workbench/api-contract-a.md`, `docs/features/web-workbench/api-contract-b.md`
  - `DEC-002` (Main `reply`/`initiative` + isolated zero-Shell `design` session with 5 dynamic tools & 2-turn cap): `src/codex/tools.ts`, `src/codex/session.ts`, `src/host/tools.ts`, `src/host/initiative-fs.ts`, `src/host/runtime.ts`
  - `DEC-003` (`plan.md` SHA-256 spawn gate, `baseTree` strict diff conflict, `v3 -> v4` `0600` backup, removal of `docs/features/terminal-workbench/`): `src/host/initiatives.ts`, `src/host/review.ts`, `src/host/storage.ts`

## 5. `GATE-004` Human Walkthrough Checklist (macOS Safari / Chrome + Real `codex-cli 0.171.0`)

Please verify the following steps interactively during `GATE-004` sign-off on macOS with two real repositories configured in `~/.config/codex-orchestration/binding.json` + `repos/*.json` and real `codex-cli 0.171.0`:

1. **Startup, Multi-Repo Isolation & Chinese IME (`AC-001`, `AC-002`)**:
   - Run `node src/cli.ts web` and verify default browser opens `http://127.0.0.1:<port>/#token=...` with URL fragment scrubbed immediately after `/auth/exchange`.
   - Confirm only `defaultSelected` repo starts automatically (`connected`), second repo remains `stopped` until explicitly switched/activated, and Safari/Chrome DevTools shows `HttpOnly; SameSite=Strict` cookie and zero single-repo Bearer tokens in DOM/Network.
   - Type a Chinese sentence with Pinyin/Wubi IME in the composer and press `Enter` during composition (`isComposing`): verify it confirms IME candidates without premature submission.
2. **Real `codex-cli 0.171.0` Dual Zero-Shell Processes — Full Phase B Flow (`AC-005` ~ `AC-007`)**:
   - Ask a technical Q&A (e.g. `这两个模块的关系是什么？`): verify `Main` answers inline via `reply` with zero Ticket/Initiative/Docker container created.
   - Send `我们讨论下达人知识图谱`: verify `Main` creates Initiative `creator-kg`, `design` zero-Shell process opens its own thread, streams live `ActivityFeed` steps (`initiative_list_files` / `initiative_read_file` / `initiative_write_doc`) in `< 1s`, and writes `docs/initiatives/creator-kg/intent.md`, `spec.md`, `plan.md`.
   - Mid-discussion send an urgent concrete fix (e.g. `顺便修一下登录参数校验 bug`): verify `Main` opens an independent coding Ticket via `accept` without polluting `creator-kg` context or `design` concurrency.
   - Open the Initiatives tab, inspect `intent.md` / `spec.md` / `plan.md`, click **Approve `plan.md`** (`SHA-256` recorded), edit `plan.md` externally by 1 byte to confirm status flips to `stale` and **Spawn Tickets** is blocked, re-approve `plan.md`, select/adjust 2 proposed tasks, and click **Spawn Selected Tickets** -> verify 2 independent coding Tickets + immutable Mandates are created and linked via `trace`.
3. **Diff Review, Control Loop & `grant-check` -> `grant` (`AC-003`, `AC-004`, `AC-010`)**:
   - Open a working Ticket's **Diff** panel, stage line comments across changed files, verify conflict protection if worktree moves, and submit batch review -> verify 1 targeted human input is queued without opening a new Main Eval.
   - Run `grant-check` (read-only verification), confirm `grant` repository-name prompt before enabling remote write, deliver/track PR, then press `Ctrl+C` on `node src/cli.ts web` and verify single-repo background hosts remain alive and reconnect cleanly on next `node src/cli.ts web`.
   - Run `node src/cli.ts status` and `node src/cli.ts trace <trigger|ticket>` in terminal to confirm existing CLI JSON/TTY behavior remains intact.
