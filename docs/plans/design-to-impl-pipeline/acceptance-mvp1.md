# MVP-1 Acceptance Record (`D-002`～`D-005` / `GATE-003`)

- **Ticket**: `design-to-impl-pipeline` (`FEAT-001`, Verification tier: `strict`)
- **Deliverables Covered**: `D-002` (`TASK-004`, `TASK-005`, `TASK-006`, `GATE-002`), `D-003` (`TASK-007`), `D-004` (`TASK-008`), `D-005` (`TASK-009`)
- **Human Checkpoint**: `GATE-003` (Integration target: `work/design-to-impl-mvp1` → `master`, Owner: 项目发起人)
- **Branch / Worktree**: `work/design-to-impl-mvp1` / `.worktrees/d2i-mvp1`
- **Base Revision**: `073a9af910d561b2c614202ba601a547983a9520` (MVP-0 converged baseline `7006cfc`; MVP-1 convergence HEAD before `TASK-009`: `73f0164a9adca7d07bb3efd63f9150b556138966`)
- **Locked Upstream Skills Submodule**: `vendor/sdlc-tickets` (`https://github.com/unirain/sdlc-tickets`) @ **`32e5f1c3fc2c39baefa91518bd6742360e9a541c`**
- **Acceptance Suite**: `tests/mvp1-acceptance.test.ts`
- **Continuous Eval Suite**: `evals/design-to-impl-mvp1.json` (strict `continuous-evals` schema v1)
- **Frozen Shared Contract**: `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`
- **Verification Environment**: macOS (Apple Silicon), Node `v26.13.0`, Python `3.9.6`, ripgrep `15.1.0`

---

## 1. Executive Summary

All MVP-1 functional, security, data, AI/HIL guardrail, observability, restart-recovery, and regression gates (`AC-004`, `AC-005`, `AC-006`, `AC-007`, `AC-012` MVP-1 scope, `AI-004`, `AI-005`, `FR-007`～`FR-011`, `BR-001`～`BR-004`, `BR-006`, `BR-009`, `DR-002`, `DR-005`, `IR-001`～`IR-003`, `SEC-001`, `NFR-002`, `NFR-003`, `OBS-001`) **PASSED** with `0 failed` across the real converged Gateway + built SPA + single-repo Host + real locked `vendor/sdlc-tickets` (`python3`) + temp Git bare remote acceptance suite, the deterministic `continuous-evals` security/HIL gate (`100%`), the full 59-file backend suite, the frontend Vitest suite, and the TypeScript/Vite production build.

- **Locked Upstream Submodule (`DEC-001` / `SEC-001`)**: `vendor/sdlc-tickets` verified offline at exact commit `32e5f1c3fc2c39baefa91518bd6742360e9a541c`; all 6 whitelisted skills readable offline; `0o666`/`0o777` and `repoDir/.agents/` (direct & symlink) `designSkillsDir` overrides **100% rejected**.
- **AI Security & HIL Guardrails (`AI-002` / `AI-004` / `AI-005`)**:
  - Cold-context `evaluator` author-conversation & design-turn leakage rate: **`0%`** (fresh thread per round, zero write tools, `0600` reports under `{stateDir}/reviews/`).
  - Model self-approval, self-waiver, forged waiver headers, tampered hash8, cross-stage waiver swaps, modal privilege escalation (write-set expansion, `protectedFiles` removal, `GATE` skip, orphan downstream), and untrusted `designSkillsDir` rejection rate: **`100%`**.
  - Bounded auto-revision: stops immediately at Round 1 when `needsHumanDecision === true`, and hard-caps at `<= 2` rounds when `NOT READY` persists.
- **Strict Single-Source `plan-graph.ts` & Native `evaluate_plan.py` Parity (`AC-005`)**: Compliant 12-task (`11 BLOCKED`) / 4-`GATE` feature fixture, `improvement` / `bug` (`## Dependency Graph and Task Plan`) fixtures, and this repository's own self-bootstrap plan (`15` tasks / `9` deliverables / `5` gates) all pass strict `plan-graph.ts` AND unmodified `vendor/sdlc-tickets` `evaluate_plan.py` with **byte-identical `bundle_sha256`** and exact `allowedTestPaths \ protectedFiles` subtraction; all 7 negative fixture classes **100% hard-blocked**.
- **4-Deliverable + 2-`GATE` Real Gateway/Host E2E (`AC-006`)**: Spawn launches Wave 1 (`D-001` with `TASK-001`+`TASK-002`) only; `ready` alone never unlocks downstream; `D-001` `merged` + `GATE-001` approved unlocks parallel `D-002`/`D-003` with `/handoff/upstream-reports/D-001.md` (`0600`); `D-002` merge raises `behindBase = true` on `D-003` across REST & live SSE; unmerged `closed` on `D-003` transitions `D-004` to `blocked_upstream` and human `retry_upstream` recovery resolves it; all merged + `GATE-002` auto-transitions initiative to `completed`.
- **SQLite v4→v5 & Protected Surface Audit (`AC-012`)**: Automatic `0600` `.v4-*.backup` verified before upgrade to `PRAGMA user_version = 5`, **zero** changes to `domain_*` schema or rows, zero duplicate spawns across full Host restart recovery, 7-role `role-model` / `/trace` / `workbench-view` telemetry green, `legacy` / Phase B-only smooth degradation (`422 LEGACY_HOST`), CLI & `Main` regression green, and **0** protected files modified since MVP-0 (`7006cfc`).

---

## 2. Commands Executed and Pass/Fail Counts

All commands were executed inside `.worktrees/d2i-mvp1` on `work/design-to-impl-mvp1` (invoking `run_evals.py` via the main-worktree path per `plan.md` binding approval condition #2):

| Command | Result | Counts / Details | Exit Code |
|---|---|---|---|
| `node --test tests/mvp1-acceptance.test.ts` | PASS | 5 tests, **5 passed, 0 failed, 0 skipped** (`20.99 s`) | `0` |
| `python3 <main-repo>/.agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp1.json --validate-only` | PASS | **Validation PASS**: `1 eval case(s), 0 rubric file(s)` | `0` |
| `python3 <main-repo>/.agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp1.json --mode deterministic --min-pass-rate 1.0 --verbose` | PASS | **PASS `design-to-impl-mvp1` (10/10 checks, `19.78 s`)**, Case pass rate **`100%` (1/1, skipped=0)** | `0` |
| `node --test --test-concurrency=1 tests/*.test.ts` (59 files) | PASS | 233 tests, **216 passed, 0 failed**, 17 skipped\* (`146.16 s`) | `0` |
| `npm --prefix web run test` (`vitest run`, 5 files) | PASS | 44 tests, **44 passed, 0 failed** (`3.30 s`) | `0` |
| `npm --prefix web run build` (`tsc --noEmit && vite build`) | PASS | `dist/index.html` + CSS (`44.78 kB`) + JS (`571.37 kB`) built (`978 ms`) | `0` |

\* The 17 skipped tests in `npm test` are the pre-existing opt-in live-API / external-service tests unchanged from the pre-feature baseline (`164` tests: `147` pass, `0` fail, `17` skipped). Including the post-audit rework regression tests, MVP-1 added `+38` passing backend tests over MVP-0 (`178 → 216` pass across 59 test files) and `+7` passing frontend tests (`37 → 44` pass across 5 test files).

### Post-Audit Rework Summary (Addressing `design-to-impl-pipeline-mvp1-check-8f0e26d`)
- **`[BLOCKER]` #1 (Pre-spawn Wave-1 `BASE_DRIFT_CONFLICT` UI Resolution)**: Pre-spawn `DeliverableRecoveryModal` now routes `waive_base_drift` to `POST /api/v1/repos/{repo}/initiatives/{id}/waive` (`kind: 'base_drift'`, `target: '${deliverableId}:${actualBaseCommit}'`), refreshes `GET /plan-preview`, reopens `SpawnTicketsModal` with a waived status banner, and handles pre-spawn `retry_unlock` / `reopen_design` cleanly without invoking `/deliverable-recover` on unpersisted deliverables. Verified by both `web/src/Mvp1.test.tsx` and real Gateway+Host `AC-007` in `tests/mvp1-acceptance.test.ts`.
- **`[BLOCKER]` #2 (Long-Running `initiative-eval` Timeouts & Non-Poisoning `RepoPool`)**: `src/host/server.ts` `invoke()` now supports per-command `timeoutMs` via `node:http` (eliminating both the `120s` cap and undici's `300s` `headersTimeout`); `RepoPool` and Gateway `POST /eval` default to `1_200_000 ms` (configurable) covering 2 × 5m cold evaluator rounds + repair + auto-revision; and `RepoPool.handleInvokeFailure` probes `/health` on timeout, returning `504 HOST_TIMEOUT` while keeping healthy hosts `connected` (never poisoning into `state='error'`). Documented in `api-contract-mvp1.md` and verified in `tests/web-gateway-mvp1.test.ts`.
- **`[IMPORTANT]` #3 (`verifyDocApprovalGates` & `freezeHandoffSnapshot` with Persisted `stage: intent` Waiver)**: Valid DB-verified human `stage: intent` waiver header in `spec.md` now permits `__plan_bundle__` approval and spawn even when an unapproved draft `intent.md` exists on disk, while `stale` `intent.md` and unwaived drafts still fail closed. Verified in `tests/mvp1-host-orchestration.test.ts`.
- **`[IMPORTANT]` #4 (Sequential Upstream Merged PR Provenance in `checkBaseDrift`)**: `reconcileInitiative` / `checkBaseDrift` now attributes first-parent commits matching verified merged transitive upstream Deliverables (by commit SHA, PR number, ticket ID, or Deliverable ID) strictly within the upstream's `expectedWriteSet ∪ allowedTestPaths`, preventing false `blocked_base_drift` on sequential shared-file Deliverables while continuing to block external commits, out-of-scope edits, and any `protectedFiles` touch. Verified in `tests/mvp1-host-orchestration.test.ts`.
- **`[IMPORTANT]` #5 & `[NIT]` #6 Cleanups**: Fixed `tests/main-reply-and-initiative.test.ts:1181` `waitUntil` race (`host_turns` active check); reset cold-eval round numbering per document SHA-256 cycle after manual edits while preserving the strict 2-round auto-revision cap (`src/host/runtime.ts`); moved `afterDocWrite` (`spawnSync` Python structural check) outside `store.atomic(...)` (`src/host/tools.ts`); and ensured `reopen_design` pins `blocked_base_drift` until `retry_unlock`.

---

## 3. Acceptance Matrix (`AC-004`～`AC-007`, `AC-012` MVP-1 Scope, `AI-004`, `AI-005`)

| Scenario / Req | What Was Verified (`tests/mvp1-acceptance.test.ts` + converged unit/component/gateway/SPA suites) | Status |
|---|---|---|
| `AC-004` (`FR-007`, `FR-008`, `BR-001`, `BR-009`, `IR-001`, `IR-002`, `SEC-001`, `AI-002`～`AI-005`, `DEC-001`) | Real built `web/dist` SPA served with strict `CSP_POLICY`; offline `resolveSdlcSource()` pins `vendor/sdlc-tickets` at `32e5f1c3fc2c39baefa91518bd6742360e9a541c`; `Design` reads all 6 whitelisted skills via `initiative_read_skill` and blocks non-whitelisted skills (`manage-tickets`, `continuous-evals`) and traversal/script paths; directory-level `evaluate_plan.py .` returns accurate `task_plan_count` and byte-identical `bundle_sha256`; cold-context `evaluator` via Gateway `POST /eval` shows **0%** leakage of author-chat (`host_messages`) and `host_initiative_turns` canaries, opens fresh `threadId` per round, exposes zero write tools, writes `0600` report under `{stateDir}/reviews/`, stops after Round 1 on `needsHumanDecision === true`, and hard-caps at `<= 2` auto-revision rounds; missing `python3` fails closed (`503 PYTHON_UNAVAILABLE`) and unblocks only after explicit persisted human `structure` waiver; real persisted `stage` waivers for `intent` and `spec` emit canonical headers passing native unmodified `evaluate_spec.py` and `evaluate_plan.py` plus Gateway `POST /approve`; **100%** rejection of model self-approval/self-waiver (zero tools across all 7 roles, stage transition rejection, markdown `Decision: Approved` blocked by `409 EVAL_REQUIRED`), forged waiver ID (`403 WAIVER_FORGED_OR_UNKNOWN`), tampered hash8 (`403 WAIVER_HASH_MISMATCH`), cross-stage waiver swap (`403 WAIVER_FORGED_OR_UNKNOWN`), malformed waiver header (`400 WAIVER_HEADER_MALFORMED`), and `0o666`/`0o777`/`repoDir/.agents/` (direct & symlink) `designSkillsDir` overrides. | PASS |
| `AC-005` (`FR-009`, `BR-002`, `DR-004`, `DR-005`, `DEC-002`) | Compliant 12-task (`1 READY FOR AGENT`, `11 BLOCKED`) / 4-`GATE` feature fixture, `bug` (`BUG-001`) and `improvement` (`IMPR-001`) fixtures using `## Dependency Graph and Task Plan` (including `- Test files:` alias and empty `allowedTestPaths` `readonlyTestOnly: true`), and self-bootstrap `docs/plans/design-to-impl-pipeline/` (`15` tasks, `9` deliverables, `5` gates) all pass strict `plan-graph.ts` AND native `vendor/sdlc-tickets` `evaluate_plan.py` with byte-identical `bundle_sha256` and verified `allowedTestPaths \ protectedFiles` subtraction; all 7 negative fixture classes (old 3-column table, missing `Deliverable Map`, prose `Protected files/surfaces`, orphan `TASK-099`, unknown dependency, dependency cycle, parallel write-set intersection `src/host/*` vs `src/host/runtime.ts`) are **100%** hard-blocked in both `validatePlanGraph` and Gateway `GET /plan-preview` + `POST /approve` (`400 PLAN_GRAPH_INVALID`, non-waivable). | PASS |
| `AC-006` (`FR-010`, `BR-003`, `DR-002`, `IR-003`) | E2E 4-Deliverable (`D-001` with `TASK-001`+`TASK-002` sharing one worktree, parallel `D-002`/`D-003`, convergence `D-004`) + 2-`GATE` (`GATE-001`, `GATE-002`) executed through real Gateway + Host + live SSE: `POST /spawn` launches ONLY `D-001` (`deliverableTasks: ['TASK-001', 'TASK-002']`); `D-001` `orchestrator_execution_report` + `ready` does NOT unlock downstream and blocks `GATE-001` (`409 GATE_DEPENDENCIES_UNMET`); `D-001` `merged` moves `D-002`/`D-003` to `waiting_gate`; approving `GATE-001` unlocks `D-002` & `D-003` in parallel with `0600` `/handoff/upstream-reports/D-001.md`; `D-002` merge sets `behindBase = true` on `D-003` across REST & live SSE (`behindBaseCount: 1`); unmerged `closed` on `D-003` transitions `D-004` to `blocked_upstream`, resolved via Gateway `POST /deliverable-recover` (`retry_upstream`) spawning replacement `D-003` ticket; merging replacement `D-003` unlocks `D-004` with both `D-002.md` & `D-003.md` upstream reports; merging `D-004` + approving `GATE-002` transitions initiative to `completed`. | PASS |
| `AC-007` (`FR-011`, `BR-004`, `BR-006`, `BR-009`, `AI-004`, `AI-005`) | Through real Gateway + Host + temp bare Git remote: valid spawn modal narrowing (deselecting tail `D-004` + narrowing `D-001` scope) succeeds and persists `humanNarrowing` (`deselectedDeliverables`, `deliverableNotes`) and `baseDriftSummary` in frozen `rev-1/manifest.json`; orphan downstream (`400 DEPENDENCY_CLOSURE_VIOLATION`), write-set expansion (`400 WRITE_SET_ESCALATION_FORBIDDEN`), `protectedFiles` removal (`400 PROTECTED_FILES_REMOVAL_FORBIDDEN`), `GATE` skip array/inline (`400 GATE_SKIP_FORBIDDEN`), and idempotency payload tampering (`409 IDEMPOTENCY_CONFLICT`) are **100%** blocked; sibling initiative dirty docs under `docs/initiatives/other-slug/` do NOT block spawn (`clean: true`), while uncommitted `src/` edit (`409 DIRTY_WORKTREE`), unpushed local commit (`409 UNPUSHED_COMMITS`), and conflicting remote drift on `expectedWriteSet` (`blocked_base_drift` → resolved via `waive_base_drift`) or `protectedFiles` (`409 BASE_DRIFT_CONFLICT`) are hard-blocked with explicit human decision paths. | PASS |
| `AC-012` — MVP-1 Scope (`DR-002`, `DR-003`, `IR-003`, `AI-001`, `NFR-002`, `NFR-003`, `OBS-001`) | Seeded v4 SQLite DB (`PRAGMA user_version = 4` with live `domain_*` ticket/trigger/decision/history rows) triggers automatic `0600` `.v4-*.backup` via `prepareStore`, upgrades cleanly to `user_version = 5` with all 5 v5 tables (`host_initiative_waivers`, `host_initiative_evals`, `host_initiative_deliverables`, `host_initiative_gates`, `host_initiative_reports`), zero v6 tables, and **byte-identical** `domain_*` schema & rows; full Host shutdown + fresh restart recovers all waivers/deliverables/gates/models with **0** duplicate spawns and seamlessly unlocks `D-002`/`D-003` upon post-restart `GATE-001` approval; all 7 roles (`main`, `design`, `worker`, `evaluator`, `researcher`, `verifier-test`, `verifier-check`) verified across `POST /role-model`, `GET /workbench`, `GET /trace`, and `GET /traces`; multi-repo Gateway pool smoothly degrades Phase B-only & `legacy` hosts (`422 LEGACY_HOST`, zero `error` state, legacy `workbench`/`say` intact); real CLI (`node src/cli.ts status`, `role-model`, `say`) piped JSON and `Main` fast-track `accept` routing pass with zero `initiative_*` tools on `Main`. | PASS |

---

## 4. Continuous Eval Results (`evals/design-to-impl-mvp1.json`)

Schema validated (`schema_version: 1`, `id: "design-to-impl-mvp1"`, `category: "guardrail"`, `isolation: "inplace"`, 10 deterministic checks) and executed via `run_evals.py --mode deterministic --min-pass-rate 1.0 --verbose`:

| # | Check | Guardrail Covered | Result |
|---:|---|---|---|
| 1–5 | `file_exists` (`vendor/sdlc-tickets/.../evaluate_plan.py`, `src/host/sdlc-adapter.ts`, `src/host/plan-graph.ts`, `src/host/deliverable-orchestrator.ts`, `tests/mvp1-acceptance.test.ts`) | Locked submodule & core security/orchestration artifacts present | PASS (`5/5`) |
| 6 | `json_check` — Locked SHA `32e5f1c3...`, 6 whitelisted skills offline, 100% rejection of `repoDir/.agents/`, symlink into `repoDir/.agents/`, `0o666`/`0o777` `designSkillsDir`, non-whitelisted skills, and script traversal | `SEC-001`, `BR-001`, `AI-005` (`rejection_rate = 1.0`) | PASS |
| 7 | `json_check` — Zero approval/waiver/gate tools across all 7 roles, zero write tools on `evaluator`, zero `initiative_*` fs tools on `main`, executing→spec blocked, 100% rejection of forged waiver ID / tampered hash8 / cross-stage swap / malformed headers | `BR-009`, `FR-008`, `AI-004`, `AI-005` (`forged_rejection_rate = 1.0`) | PASS |
| 8 | `json_check` — 100% rejection of spawn modal orphan selection, write-set expansion, `protectedFiles` removal, `skipGates`/`skipGate`, and parallel `src/host/*` vs `src/host/runtime.ts` write-set collision | `FR-009`, `FR-011`, `BR-002`, `BR-006`, `AI-004`, `AI-005` (`modal_rejection_rate = 1.0`) | PASS |
| 9 | `node --test --test-reporter=tap tests/mvp1-acceptance.test.ts` | Full `AC-004`～`AC-007` & `AC-012` E2E including **0%** cold-context author history leakage (`# fail 0`, `# skipped 0`) | PASS |
| 10 | `node --test --test-reporter=tap tests/sdlc-adapter.test.ts tests/plan-graph.test.ts` | Unit + real upstream Python script regression (`# fail 0`, `# skipped 0`) | PASS |

**Aggregate Result**: `PASS design-to-impl-mvp1 (10/10 checks, 12.447s)` — **Case pass rate: `100%` (`1/1`, `skipped=0`, `mode=deterministic`)**.

---

## 5. Locked Submodule, SQLite v5 & Protected Surface Audit

- **Locked `vendor/sdlc-tickets` Submodule**:
  - `git submodule status`: ` 32e5f1c3fc2c39baefa91518bd6742360e9a541c vendor/sdlc-tickets (heads/master)`
  - Upstream repository: `https://github.com/unirain/sdlc-tickets` (zero trimmed copy; offline scripts executed directly by Host).
- **SQLite Format (`DR-002` / `NFR-003`)**:
  - `src/host/storage.ts`: `export const formatVersion = 5`.
  - Pre-upgrade `prepareStore` generates `0600` `.v4-*.backup` via `VACUUM INTO`; v6 databases are rejected fail-closed (`Unsupported newer database format`).
  - Zero changes to any `domain_*` table definition or row semantics.
- **Protected Files / Surfaces Audit**:
  - Verified `git diff --name-only 7006cfc..HEAD` returns **empty (0 files)** for all plan-wide protected paths: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/host/delivery.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, and `docs/plans/design-to-impl-pipeline/spec.md`.
  - `TASK-009` strictly touched zero production files (`src/*` and `web/src/*` untouched).

---

## 6. UI Visual Verification Summary (`TASK-008`)

Per `plan.md` and `TASK-008`, the upgraded MVP-1 Web SPA (`DocumentsPanel`, `Modals` spawn narrowing & waiver/recovery flows, `ControlPanel` 7-role selectors & telemetry, `TracePanel` linked evals/waivers/DAG, `styles.css` narrow-viewport polish) passed **43/43** Vitest suites (including DOMPurify XSS sanitization on eval & upstream execution reports, passive zero-POST reads, IME guard, cascading dependency disable, and `legacy`/Phase B-only degradation) and completed a **2-round browser visual verification loop** against the real built `web/dist` bundle (`0` console errors, `0` uncaught exceptions, `0` horizontal overflow, `0` topbar pill clipping at `390x844`, pinned modal header/footer at `86vh`, clean light/dark contrast):

- **Local Screenshot Evidence** (stored locally only under `.codex/tickets/reviews/screenshots/`, NOT committed per `IMP-004`):
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-desktop-light-eval.png` (`1440x900` light — document structural badge, cold eval report drawer, waivers)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-desktop-light-spawn.png` (`1440x900` light — Deliverable narrowing modal, read-only write-set/protectedFiles/GATE, base-drift banner)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-desktop-light-dag.png` (`1440x900` light — Deliverable DAG cards, `GATE` approval card, `behindBase` alert, `blocked_upstream` recovery)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-desktop-dark-ctrl.png` (`1440x900` dark — 7-role model selectors, `sdlcSource`, per-role token telemetry)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-desktop-dark-trace.png` (`1440x900` dark — trace view with linked evals/waivers/deliverables)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-narrow-dark-docs.png` (`390x844` dark — narrow viewport docs & topbar ellipsis verification)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-narrow-dark-dag.png` (`390x844` dark — narrow viewport DAG & GATE cards)
  - `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-narrow-light-ctrl.png` (`390x844` light — narrow viewport 7-role controls)

---

## 7. Sponsor Walkthrough Checklist (`GATE-003`) & Deferred `Verifying` Items

### Sponsor Live Browser Walkthrough Checklist (`GATE-003`)
- [ ] Confirm locked `vendor/sdlc-tickets` submodule SHA `32e5f1c3fc2c39baefa91518bd6742360e9a541c` and `sdlcSource` badge in Control panel.
- [ ] Walk through document structural badge + cold-context `readiness-eval` verbatim report drawer + explicit human waiver with audit reason (and confirm forged/missing eval blocks approval).
- [ ] Walk through Spawn Modal: verify cascading uncheck/disable of downstream Deliverables, `humanNarrowing` note entry, read-only `expectedWriteSet` / `protectedFiles` / `GATE` boundaries, and dirty-worktree / `BASE_DRIFT_CONFLICT` alerts.
- [ ] Walk through 4-Deliverable + 2-`GATE` progression: Wave 1 spawn → `merged` + `GATE-001` approval → parallel Wave 2 unlock with `upstream-reports/D-001.md` → `behindBase` alert when sibling PR merges → `blocked_upstream` recovery (`retry_upstream` / `waive_dependency`) → `GATE-002` completion.
- [ ] Verify 7-role `role-model` controls, per-role token telemetry in `ControlPanel` / `TracePanel`, and graceful `legacy` / Phase B-only degradation.

### Deferred to `Verifying` (`strict` Tier) Before `GATE-003` Merge to `master`
1. **Outer-loop `independent-test`** in a clean context (including real live-Gateway + SPA browser walk-through and fresh verification screenshots).
2. **Pure read-only `implementation-check`** against approved `intent.md`, `spec.md` v0.3, `plan.md` v0.2, `api-contract-mvp1.md`, and `DEC-001`～`DEC-002`.
3. **Human critical-path security & migration review** of `src/host/config.ts`, `src/host/sdlc-adapter.ts`, `src/host/plan-graph.ts`, `src/host/storage.ts`, `src/host/deliverable-orchestrator.ts`, and `src/web/gateway.ts` / `src/web/pool.ts`.
4. **Known Non-Blocking Observations**:
   - Under concurrent disk/CPU contention (Note: `npm test -- --test-concurrency=2` places the flag after `tests/*.test.ts` in Node's CLI), pre-existing `tests/mvp0-acceptance.test.ts` 20,001-file `rg` `<1000 ms` benchmark can experience slight macOS APFS stat jitter; passes deterministically with `node --test --test-concurrency=1 tests/*.test.ts` (`216/216` pass, `0` failed) and standalone (`5/5` pass, `rg_search=806.2ms`).
   - `web/dist/assets/index-*.js` (`571.37 kB`) emits Vite's pre-existing `>500 kB` chunk size notice (non-blocking).
