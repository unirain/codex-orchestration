# MVP-0 Acceptance Record (`D-001` / `GATE-001`)

- **Ticket**: `design-to-impl-pipeline` (`FEAT-001`, Verification tier: `strict`)
- **Deliverable**: `D-001` (MVP-0 — `TASK-001`, `TASK-002`, `TASK-003`)
- **Human Checkpoint**: `GATE-001` (Integration target: `work/design-to-impl-mvp0` → `master`, Owner: 项目发起人)
- **Branch / Worktree**: `work/design-to-impl-mvp0` / `.worktrees/d2i-mvp0`
- **Base Revision**: `073a9af910d561b2c614202ba601a547983a9520` (approved Ticket docs commit: `096457a`)
- **Audit Rework Commit**: `14064f0` (`fix(host): resolve MVP-0 audit findings in search, bundle, and git`)
- **Acceptance Suite**: `tests/mvp0-acceptance.test.ts`
- **Verification Environment**: macOS (Apple Silicon), Node `v26.13.0`, Python `3.9.6`, ripgrep `15.1.0`, Docker `28.5.1` (`build e180ab8ab8`), Worker image `orch-local/codex-node:0.171.0`

---

## 1. Executive Summary

All MVP-0 functional, security, data, performance, and regression gates (`AC-001`, `AC-002`, `AC-003`, `AC-012` MVP-0 scope, `FR-001`～`FR-006`, `DR-001`, `DR-002`, `DR-004`, `IR-001`, `IR-003`, `IR-004`, `SEC-002`, `SEC-004`, `NFR-001`～`NFR-003`) **PASSED** with `0 failed` across the dedicated MVP-0 E2E acceptance suite, full 54-file backend suite, frontend Vitest suite, and TypeScript/Vite production build.

- **20,000+ file search & list**: `< 1000 ms` with `rg` (`57.9–63.1 ms` on 20,300+ total files with 20k `node_modules/`; `494.7–627.4 ms` on 20,001 non-ignored candidates with accurate `truncated: true`).
- **10,000-line (>400 KiB) tail pagination**: `1.0 ms` via `initiative_read_file` (`0.6–0.7 ms` direct `readFileLines`), well below the `< 200 ms` budget.
- **Upstream `evaluate_plan.py` parity**: `computePlanBundleSha256` verified byte-identical to real `python3 evaluate_plan.py . --type feature` for both single-file (`plan.md` only) and multi-file nested/Unicode bundles.
- **Real Docker `/handoff/:ro` verification**: **PASSED** against real Docker `28.5.1` (`orch-local/codex-node:0.171.0`); Worker reads `manifest.json` (`allowedTestPaths: []`), redacted `spec.md`, `intent.md`, `plan.md`, `plans/tasks/TASK-001.md`, and `upstream-reports/`, while all write attempts are rejected by the kernel readonly bind mount (`Read-only file system`).
- **SQLite v4 & Protected Surface Audit**: `formatVersion` remains `4` (`PRAGMA user_version = 4`, zero v5/v6 tables, zero migration backup triggered) and `Protected files/surfaces` have **0** changed files since `096457a`.

---

## 2. Commands Executed and Pass/Fail Counts

All commands were executed inside `.worktrees/d2i-mvp0` on `work/design-to-impl-mvp0`:

| Command | Result | Counts | Exit Code |
|---|---|---|---|
| `node --test tests/mvp0-acceptance.test.ts` | PASS | 5 tests, **5 passed, 0 failed, 0 skipped** | `0` |
| `npm test` (`node --test tests/*.test.ts`, 54 files) | PASS | 195 tests, **178 passed, 0 failed**, 17 skipped\* | `0` |
| `npm --prefix web run test` (`vitest run`, 4 files) | PASS | 37 tests, **37 passed, 0 failed** | `0` |
| `npm --prefix web run build` (`tsc --noEmit && vite build`) | PASS | `dist/index.html` + CSS/JS bundle built (`428 ms`) | `0` |

\* The 17 skipped tests in `npm test` are pre-existing opt-in live-API / external-service tests unchanged from the pre-feature baseline (`164` tests: `147` passed, `0` failed, `17` skipped). MVP-0 added `+31` passing backend tests (`TASK-001`: `+14`, `TASK-002`: `+7`, `TASK-003`: `+5`, `GATE-001` audit rework `14064f0`: `+5`) and `+1` frontend test (`36 → 37` pass).

### Audit Rework Summary (`14064f0`)
Resolved all findings from the `GATE-001` read-only audit (`.codex/tickets/reviews/design-to-impl-pipeline-mvp0-check-6b7d206.md`):
- `src/host/initiative-fs.ts`: replaced `sanitizeSummary()` in `search()` with `sanitizeLine()` preserving `""` for blank context lines / empty matches while stripping ANSI/control chars, redacting secrets, and capping at 280 chars (`tests/initiative-fs.test.ts` #16, both `rg` and JS fallback).
- `src/host/initiative-fs.ts` & `src/host/handoff.ts`: enforced fail-closed sensitive segment checks (`isSensitiveSegment` / `hasSensitiveSegment`) across all directories and relative paths under `plans/` in `computePlanBundle()` (`SENSITIVE_PATH`) and `freezeHandoffSnapshot()` (`HANDOFF_UNSAFE_PATH`) (`tests/initiative-fs.test.ts` #17, `tests/handoff-mount.test.ts`).
- `src/host/initiative-fs.ts`: tightened `isSensitiveSegment()` `.env` matching to `lower.startsWith('.env')` covering `.envrc`, `.env_local`, and `.env-prod` (`tests/initiative-fs.test.ts` #18).
- `src/host/initiative-git.ts`: switched `single()` to `sanitizeLine()` so empty commit subjects (`--allow-empty-message`) preserve `""` instead of `"Activity"` (`tests/initiative-git.test.ts`).

---

## 3. Acceptance Scenarios & Requirement Coverage

| Scenario / Req | What Was Verified (`tests/mvp0-acceptance.test.ts` + unit/component suites) | Status |
|---|---|---|
| `AC-001` (`FR-001`, `FR-002`, `FR-003`, `IR-001`, `NFR-001`, `NFR-002`) | 20,300+ file temp Git repo (20k `node_modules/`, 100 ignored `dist/`, `.gitignore` with `!keep.log`, 6 unignored sensitive files `.env`/`.env.local`/`server.key`/`cert.pem`/`id_rsa`/`service-credentials.json`, 200+ `src/` files): `initiative_list_files` & `initiative_search` exclude ignored & sensitive paths, hit only source/kept files in `<1s`, report accurate `truncated: true` on limit/match/byte/20,001-candidate caps, match no-`rg` JS fallback (`matches`, `regex`, `glob`, `contextLines`, `truncated`) identically; `initiative_read_file` pages 3,109-line (>100 KiB, `offset=2600`) & 10,000-line (>400 KiB, `offset=9991`, secret redacted) in `<200ms` and rejects binary/`.env`; `initiative_git_info` covers `head`/`status` (hiding sensitive paths in `hiddenSensitive`)/`log` (`maxCount <= 50`)/`show` (redacted, sensitive path blocked) and rejects `-`-prefixed refs and write commands (`commit`/`push`/`checkout`/`reset`/`clean`/`add`). | PASS |
| `AC-002` (`FR-004`, `FR-005`, `DR-004`, `SEC-002`) | In `executing` stage (entered via real approve + spawn, no draft revision), `initiative_write_doc(filename: 'spec.md', stage: 'spec')` and stage-less overwrite are rejected before any disk write with 0 byte/SHA-256 change, 0 temp files, and 0 orphan `tool_receipts`; nested `plans/tasks/TASK-001.md` writes cleanly and is surfaced in hierarchical `initiative-show` `docTree` & `planBundleSha256`; all 5 path-attack classes (`..` traversal, absolute paths, hidden segments, non-`.md` extensions, intermediate/target symlinks both external and in-repo) plus cross-initiative `slug` injection are 100% blocked with zero side effects; `computePlanBundleSha256` verified byte-identical to real `python3 evaluate_plan.py . --type feature` (both plan-only and multi-file nested/Unicode bundle). | PASS |
| `AC-003` (`FR-006`, `DR-001`, `DR-002`, `IR-003`, `IR-004`, `SEC-004`) | End-to-end through real Web Gateway + single-repo HTTP Host: direct `plan.md` & `plans/tasks/TASK-001.md` approvals rejected `400 / INVALID_PLAN_APPROVAL_TARGET`; full chain (`intent.md`, `spec.md`, `__plan_bundle__`) approved → mutating `spec.md` leaves `plan` valid while marking `spec.md` `stale` and blocking `POST /spawn` with `409 / APPROVAL_STALE` (0 tickets, 0 snapshots); mutating nested `plans/tasks/TASK-001.md` marks `__plan_bundle__` `stale` and blocks spawn; legacy `docPath='plan.md'` DB row fails closed at spawn (`409 / APPROVAL_STALE`, `requiresReapproval: true`), while re-approving a plan-only legacy initiative via `__plan_bundle__` succeeds; valid spawn freezes immutable `{stateDir}/initiatives/{id}/revisions/rev-1/` (`0700` dirs / `0600` files) with DR-001 `manifest.json` (`allowedTestPaths: []`, secret redaction, `plannedBaseCommit`, `humanNarrowing`) immune to post-spawn workspace edits; verified via offline `handoffMountArgs` and real Docker `/handoff/:ro` container test. | PASS |
| `NFR-003` / `DR-002` / `AC-012` (MVP-0) | SQLite `formatVersion === 4`, `PRAGMA user_version === 4`, zero MVP-1/MVP-2 tables created, `prepareStore` returns `undefined` (no unintended migration/backup) on existing v4 DB; plan-wide `Protected files/surfaces` untouched since `096457a`; all 51 pre-existing test files & CLI/Gateway/Phase A/Phase B regressions pass with `0 failed`. | PASS |

---

## 4. Measured Performance Benchmarks (`NFR-001` / `NFR-002`)

Captured directly from `node --test tests/mvp0-acceptance.test.ts` (warm and cold runs on macOS APFS):

| Benchmark Case | Workload | Threshold (`NFR-001`) | Measured Latency | Status |
|---|---|---|---|---|
| `AC-001A` `initiative_list_files` (git) | 20,300+ files (20,000 `node_modules/` + 100 `dist/` + 200+ `src/` + 6 unignored sensitive) | `< 1,000 ms` | **`46.8 – 57.9 ms`** | PASS |
| `AC-001A` `initiative_search` (`rg`) | Same 20,300+ file repo, needle injected into all 20k `node_modules/` + sensitive files + 6 source/kept hits | `< 1,000 ms` | **`57.9 – 66.9 ms`** | PASS |
| `AC-001A` `search` JS fallback (no `rg`) | Same 20,300+ file repo (`rgPath` missing) | Functional parity (`NFR-002`) | **`47.3 – 54.2 ms`** (exact parity) | PASS |
| `AC-001B` candidate-enumeration truncation (`rg`) | 20,001 non-ignored files (`MAX_SEARCH_CANDIDATE_FILES + 1`) + 300 `node_modules/` | `< 1,000 ms`, `truncated: true` | **`494.7 – 727.9 ms`** (`truncated: true`) | PASS |
| `AC-001B` candidate-enumeration truncation (JS fallback) | Same 20,001 non-ignored files (`rgPath` missing) | Functional parity, `truncated: true` | **`858.2 – 1,541.0 ms`** (exact parity) | PASS |
| `AC-001A` `initiative_read_file` tail pagination | 10,000-line (>400 KiB) file, `offset=9991, limit=20` (with secret redaction) | `< 200 ms` | **`1.0 – 1.2 ms`** (`0.6 – 0.8 ms` direct) | PASS |

---

## 5. Docker `/handoff/:ro` Real-Container Verification Status

- **Status**: **VERIFIED ON REAL DOCKER** (not skipped).
- **Host / Image**: Docker `28.5.1` (`build e180ab8ab8`), Worker container image `orch-local/codex-node:0.171.0`.
- **Tests Executed**:
  - `tests/mvp0-acceptance.test.ts` (`AC-003`): real `openTicketRuntime({ workspace, stateDir, image, apiKey, handoffDir: snapshotDir })` using snapshot frozen by `POST /api/v1/repos/org__mvp0-ac003/initiatives/{id}/spawn`.
  - `tests/handoff-mount.test.ts` (test 5): real container verification + offline `handoffMountArgs` symlink/containment tests + offline Docker CLI bind-mount args inspection.
- **Verified Behaviors Inside Container**:
  - Readable: `/handoff/manifest.json` (valid JSON, exact `planBundleSha256` & `specSha256`, `allowedTestPaths: []`), `/handoff/intent.md`, `/handoff/spec.md` (secret replaced with `[REDACTED]`), `/handoff/plan.md`, `/handoff/plans/tasks/TASK-001.md` (`Nested task body v2`), `/handoff/upstream-reports/` directory.
  - Kernel-enforced Read-Only Rejections (all returned non-zero with `Read-only file system` / `Permission denied`):
    - `echo tampered >> /handoff/plan.md`
    - `touch /handoff/injected.md`
    - `rm /handoff/manifest.json`
    - `mkdir /handoff/upstream-reports/evil`
  - Host snapshot integrity confirmed unchanged after container teardown.

---

## 6. UI Visual Verification Summary (`DocumentsPanel`)

Per `plan.md` and `TASK-002`, `DocumentsPanel` (nested `plans/tasks/*.md` collapsible tree, aggregate `__plan_bundle__` approval controls, legacy single-file `plan.md` fail-closed re-approval banner, and upstream stale/unapproved blocker banner with one-click doc jump) completed a **3-round browser visual verification loop** against the real Gateway + built SPA (`0` console errors, `0` failed network requests):

- **Round 1 → Round 2 → Round 3**: Resolved desktop stage-bar clipping, duplicate `plan包` badge on nested `tasks/`, `.doc-tree` row-8 bottom clipping (`391.46px <= 396.46px`), mobile `390x844` topbar overflow (`面板` right edge `382px <= 390px`), mobile inspector `100vw` width, and fenced `<pre>` wrapping/flat styling; confirmed interactive `spec.md` stale jump → re-approve → spawn enabled.
- **Local Screenshot Evidence** (stored locally only under `.codex/tickets/reviews/screenshots/`, NOT committed per `IMP-004`):
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-task002-desktop-light.png` (`1440x900`)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-task002-desktop-dark.png` (`1440x900`)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-task002-mobile-light.png` (`390x844`)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-task002-mobile-dark.png` (`390x844`)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-task002-legacy-reapproval.png`
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-task002-chain-recovered.png`

---

## 7. SQLite v4 & Protected Surface Audit

- **SQLite Format (`DR-002` / `NFR-003`)**:
  - `src/host/storage.ts`: `export const formatVersion = 4` (zero diff on `work/design-to-impl-mvp0`).
  - Verified live SQLite `PRAGMA user_version = 4`, zero v5/v6 tables (`host_initiative_waivers`, `host_initiative_evals`, `host_initiative_deliverables`, `host_initiative_gates`, `host_initiative_reports`, `host_initiative_revisions`, `host_ticket_verifications`), and `prepareStore()` returns `undefined` on v4 DBs.
- **Protected Files / Surfaces Audit**:
  - Verified `git diff --name-only 096457a..HEAD` returns **empty** for all protected paths: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/host/delivery.ts`, `src/host/storage.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `spec.md`, `plan.md`, and `plans/tasks/*`.
  - `TASK-003` modified zero production files (`src/*` and `web/src/*` untouched).

---

## 8. Unchecked / Deferred Items for `Verifying` and `GATE-001`

1. **`strict`-tier Independent Verification (`Verifying` phase before `GATE-001` merge)**:
   - Outer-loop `independent-test` in a clean context (including real-browser outer-loop visual verification and Docker walk-through).
   - Pure read-only `implementation-check` against approved `intent.md`, `spec.md`, `plan.md`, and `DEC-001`～`DEC-003`.
   - Human critical-path security review of `src/host/initiative-fs.ts`, `src/host/initiative-git.ts`, `src/host/handoff.ts`, and `src/executor/runtime.ts`.
2. **Platform Blind Spots / Known Non-Blocking Observations**:
   - **Linux Docker bind-mount UID mapping**: Real Docker `/handoff/:ro` was verified on macOS Docker `28.5.1`; native Linux host UID alignment relies on existing host-UID `exec-server` / `runTest` conventions (flagged in `TASK-002` report).
   - **Narrow `390px` topbar badge ellipsis**: The existing `远端写入未授权` badge truncates its last character via `text-overflow: ellipsis` on `390px` viewports so topbar controls fit without overflow (non-blocking; candidate for compact label polish in `TASK-008`).
   - **Pre-existing parallel I/O test timing note**: During one heavily loaded parallel `npm test` run, pre-existing `tests/main-reply-and-initiative.test.ts` ("Main crash during in-flight turn...") briefly observed `finalTurn.state === 'active'` immediately after `chat-events` arrived; it passed standalone (`7/7`) and passed `2/2` subsequent full `npm test` runs (`173/173`, `0 failed`). Not modified because `tests/main-reply-and-initiative.test.ts` is outside `TASK-003` write set.
3. **Human Decisions / Confirmations Carried from `TASK-001` for `GATE-001`**:
   - Confirm stage-less `initiative_write_doc` writes remain frozen while `stage === 'executing'` (until MVP-2 draft revisions).
   - Confirm oversized files (`> 1 MiB`) during search are reported via `skippedLargeFiles` without forcing `truncated: true`.
