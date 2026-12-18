# Phase A Acceptance Evidence (`GATE-002`)

- **Feature**: FEAT-001 Local Web 个人开发工作台（Phase A）
- **Branch**: `work/web-workbench-a`
- **Specification**: [spec.md](spec.md) (`AC-001`～`AC-004`、`AC-008`、`AC-010`、`DEC-003`)
- **API Contract**: [api-contract-a.md](api-contract-a.md)
- **SQLite Schema Version**: `formatVersion = 3` (`PRAGMA user_version = 3`，零新增或修改业务表)

---

## 1. Automated Verification Summary

### Environment
- OS: macOS (Apple Silicon)
- Runtime: Node.js `v26.13.0` (`>=24.2.0`), npm `11.20.0`
- Frontend toolchain: React 18, TypeScript, Vite 6.4.6, Vitest 3.2.7 + jsdom
- Legacy draft cleanup (`DEC-003`): `docs/features/terminal-workbench/` removed via `git rm -r`

### Executed Verification Commands
1. `npm --prefix web run test` — **PASS** (`2 test files, 15 passed, 0 failed`)
2. `npm --prefix web run build` — **PASS** (`tsc --noEmit && vite build` -> `web/dist/index.html`, zero inline scripts)
3. `node --test tests/web-workbench-phase-a.test.ts` — **PASS** (`4 passed, 0 failed`)
4. `npm test` — **PASS** (backend + integration + gateway + discovery + activity + session + contract + review-submit + phase-a E2E; `0 failed`, opt-in Docker/live-API tests skipped as expected)

---

## 2. Acceptance Traceability Matrix (`AC-001`～`AC-004`, `AC-008`, `AC-010`)

| AC | Coverage Summary | Automated Evidence |
|---|---|---|
| `AC-001` | 3 valid repos + 1 `0o666` bad-permission warning; single-use launch token -> `HttpOnly; SameSite=Strict` cookie + CSRF; invalid `Host`/cross-origin/missing CSRF/replay rejected; zero single-repo Bearer leakage; only `defaultSelected` auto-started while idle repo stays `stopped`; fault isolation; symlink escape blocked (`403`) | `tests/config-discovery.test.ts`, `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts`, `web/src/App.test.tsx` |
| `AC-002` | Real `workbench-view` / `workbench-activity` + SSE `< 1s` live push; 50-entry/owner cap & 4 KiB UTF-8 boundary truncation; 200 rapid activity events coalesced without losing Chinese draft or Diff comment focus; `instance.reset` cursor reset on host restart; `host_turns` zero growth on passive reads | `tests/activity.test.ts`, `tests/codex-session.test.ts`, `tests/web-workbench-phase-a.test.ts`, `web/src/App.test.tsx` |
| `AC-003` | Read-only temporary-index `ticket-changes` (tracked + untracked, `baseTree`, 64 KiB / 256 KiB caps, zero `.git/index` mutation); batch `review-submit` creates 1 human directed input, 0 new Eval, 0 new `host_turns`; idempotent replay; `409 BASE_TREE_CONFLICT` in `strict` + `force-with-context`; manual pause preserved and resumed on `resume`; ended ticket rejected | `tests/workbench-host-contract.test.ts`, `tests/review-submit.test.ts`, `tests/web-workbench-phase-a.test.ts`, `web/src/App.test.tsx` |
| `AC-004` | Directed `answer` (manual pause priority) vs `say` (`terminal:default`); `pause`/`resume`/`retry` (`host_recovery` & non-retryable guarded)/`clear-excerpts`/`role-model`; read-only `grant-check` -> explicit `confirmRepository` `grant` -> `revoke`; Gateway restart reconnects without losing background state; `legacy` host graceful fallback | `tests/workbench-host-contract.test.ts`, `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts`, `web/src/App.test.tsx` |
| `AC-008` | `modelKeyEnv` secret, `ghp_`, `Authorization` header, credential URL & ANSI/control chars redacted across `ActivityFeed`, `ticket-changes`, `workbench-view` faults & gateway errors; strict `Content-Security-Policy` & zero inline `<script>` in `web/dist/index.html`; `marked` + `dompurify` XSS sanitization; 200-event SSE burst test | `tests/activity.test.ts`, `tests/workbench-host-contract.test.ts`, `tests/web-workbench-phase-a.test.ts`, `web/src/App.test.tsx` |
| `AC-010` | Real CLI `say`, `status`, `show`, `trace`, `pause`, `resume`, `grant`, `revoke`, `stop` preserve piped JSON output & exit code `0`; `cli.ts web` exits cleanly on `SIGINT` without stopping single-repo daemon; `PRAGMA user_version = 3` verified | `tests/web-gateway.test.ts`, `tests/web-workbench-phase-a.test.ts`, existing `tests/*.test.ts` |

---

## 3. `GATE-002` Manual Walkthrough Checklist (Project Owner on macOS)

Before merging `work/web-workbench-a` into `master`, the project owner verifies on real macOS Safari/Chrome and real `codex-cli 0.171.0`:

- [ ] **Multi-Repo Launch & Auth**: Run `node src/cli.ts web` against `~/.config/codex-orchestration/` (or `--config`); verify browser opens `127.0.0.1`, URL `?token=` is stripped immediately, DevTools Storage (`localStorage`/`sessionStorage`/Cookie) contains zero single-repo `instance.json` Bearer keys, and switching between repos works cleanly (`stopped` repo activates only on demand).
- [ ] **Chinese IME & Conversation Stream**: Type Chinese text using macOS input method (`Pinyin`) in the composer; confirm pressing `Enter` to commit IME candidates does NOT prematurely send, while pressing `Enter` after `compositionend` sends with optimistic indicator -> confirmed receipt.
- [ ] **Live SSE Activity (`0.171.0`)**: Trigger a real `0.171.0` run and verify the conversation timeline updates live (< 1s) with phase steps and stopwatch, expanding an item in the right Process panel loads redacted detail (`workbench-activity`), and record observed `0.171.0` notification coverage (which of `item/started`, `item/completed`, `item/commandExecution/outputDelta`, `item/fileChange/patchUpdated`, `turn/diff/updated`, `turn/plan/updated`, `item/reasoning/summaryTextDelta` arrived).
- [ ] **Diff Review & Batch Comments**: Open a worker ticket's Diff panel, toggle Unified/Split, stage multi-file line comments, refresh page to verify `localStorage` draft persistence, submit batch review comments, and verify a single follow-up worker turn fixes the code and updates `baseTree`.
- [ ] **Control Loop & Two-Step `grant`**: Test `pause` -> `resume`, `role-model`, `clear-excerpts`, and click `grant` -> verify async `grant-check` runs first before unlocking the repository+account confirmation button -> `revoke`.
- [ ] **Background Continuity**: Close browser tab and stop Gateway (`Ctrl+C`), verify single-repo host continues running (`node src/cli.ts status`), then run `node src/cli.ts web` again to reattach cleanly.
