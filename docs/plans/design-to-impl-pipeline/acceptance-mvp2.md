# MVP-2 & Full 3-Tier Final Acceptance Record (`D-006`～`D-009` / `GATE-005`)

- **Ticket**: `design-to-impl-pipeline` (`FEAT-001`, Verification tier: `strict`)
- **Deliverables Covered**:
  - **MVP-2 Final Milestone**: `D-006` (`TASK-010`, `TASK-011`, `TASK-012`, `GATE-004`), `D-007` (`TASK-013`), `D-008` (`TASK-014`), `D-009` (`TASK-015`)
  - **Full 3-Tier Regression Scope**: MVP-0 (`D-001` / `GATE-001`, `AC-001`～`AC-003`) + MVP-1 (`D-002`～`D-005` / `GATE-002`～`GATE-003`, `AC-004`～`AC-007`) + MVP-2 (`D-006`～`D-009` / `GATE-004`～`GATE-005`, `AC-008`～`AC-012`)
- **Human Checkpoint**: `GATE-005` (Final Integration Target: `work/design-to-impl-mvp2` → `master`, Owner: 项目发起人)
- **Branch / Worktree**: `work/design-to-impl-mvp2` / `.worktrees/d2i-mvp2`
- **Base Revision**: `073a9af910d561b2c614202ba601a547983a9520` (approved Ticket docs baseline: `096457a`; MVP-1 converged baseline: `628a5a0`; MVP-2 convergence HEAD before `TASK-015`: `7787a39`)
- **Locked Upstream Skills Submodule**: `vendor/sdlc-tickets` (`https://github.com/unirain/sdlc-tickets`) @ **`32e5f1c3fc2c39baefa91518bd6742360e9a541c`**
- **Acceptance Suites**: `tests/mvp0-acceptance.test.ts`, `tests/mvp1-acceptance.test.ts`, **`tests/mvp2-acceptance.test.ts`**
- **Continuous Eval Suites**: `evals/design-to-impl-mvp1.json`, **`evals/design-to-impl-mvp2.json`** (strict `continuous-evals` schema v1)
- **Frozen Shared Contracts**: `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`, `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`
- **Verification Environment**: macOS (Apple Silicon), Node `v26.13.0`, Python `3.9.6`, ripgrep `15.1.0`, Docker `28.5.1` (`build e180ab8ab8`), Container image `orch-local/codex-node:0.171.0`

---

## 1. Executive Summary

All MVP-2 and full 3-tier functional, security, data, AI/HIL guardrail, observability, restart-recovery, and regression gates (`AC-001`～`AC-012`, `FR-001`～`FR-015`, `BR-001`～`BR-009`, `DR-001`～`DR-005`, `IR-001`～`IR-004`, `AI-001`～`AI-005`, `SEC-001`～`SEC-005`, `NFR-001`～`NFR-003`, `OBS-001`, `DEC-001`～`DEC-003`) **PASSED** with `0 failed` across the real converged Web Gateway + built `web/dist` SPA + live SSE + single-repo HTTP Host + real Git bare remotes + real SQLite v5→v6 + real Docker `28.5.1` (`orch-local/codex-node:0.171.0`), both deterministic `continuous-evals` guardrail suites (`100%`, `2/2` cases, `22/22` checks), the full 67-file backend suite (`257` passed, `0` failed, `17` pre-existing opt-in skips), the 6-file frontend Vitest suite (`51` passed, `0` failed), and the TypeScript/Vite production build.

- **Immutable Design Revisions (`AC-008` / `FR-012` / `BR-005`)**: `rev-1 → rev-2` draft creation immediately freezes `rev-1` pending downstream unlocks while `Design` edits under `draftStage`; `cancelRevision` atomically restores `docs/initiatives/{slug}/` byte-for-byte (deleting draft-only files, failing closed on symlinks) and unfreezes `rev-1`; approving `rev-3` keeps both running and manually paused `rev-1` tickets **100%** immutable (still mounted to `rev-1`) and updates only unspawned deliverables; explicit `initiative-ticket-supersede` stops the old ticket via strict `stop` semantics with **0** remote PR closes or branch deletions, records `supersededByTicketId` / `supersedesTicketId`, and writes redacted `0600` `/handoff/prior-attempt/patch.diff` (physically stripping `.env*` and secrets).
- **Two-Stage Asynchronous `Verifier` (`AC-009` / `FR-013` / `BR-007` / `SEC-004`)**: Derived tickets are blocked from `orchestrator_deliver(draft: false)` and `orchestrator_report(state: 'ready')` (`VERIFICATION_REQUIRED`) until verified or explicitly waived; dirty worktrees fail closed (`DIRTY_WORKTREE`); 3-dot merge-base diff (`{targetBaseRef}...HEAD`) avoids false positives on sibling PRs while immediately stopping `protectedFiles` touches as `fail-drift` (`Blocked`, **0** auto-rework); **real Docker** Stage 1 `verifier-test` validates `HEAD === verifiedCommit` & `git status --porcelain` ⊆ `allowedTestPaths`, catches rogue-commit production tampering as `VERIFIER_SECURITY_VIOLATION`, exports `0600` `verifier-stage1.patch`, and immediately deletes the cloned worktree; missing Docker fails closed (`DOCKER_UNAVAILABLE`, **0** rework consumed); timeouts/crashes record `infra_error` (**0** rework consumed); Stage 2 `verifier-check` enforces **0%** Builder history leakage + `COLD_CONTEXT_REUSE_VIOLATION` + max 1 repair retry; `fail-rework` enforces the `<= 2` rework fuse + **100%** human manual pause preemption; `fail-drift` triggers **0** auto-rework; auxiliary `Verifier` (`1`) and `Researcher` (`2`) pools run cleanly even when all `4/4` coding Worker slots (`3+1`) are saturated.
- **Adversarial Zero-Egress `Repo Researcher` (`AC-010` / `FR-014` / `SEC-003`)**: Tested on **real Docker** (`--read-only --network=none`, non-root UID, zero API keys / Sidecar / GitHub creds): **100%** blocked reads of `.env*`/`.git/`/`*.key`/`*.pem`/`id_rsa*`/`*credentials*`/escaping symlinks, **100%** blocked writes, **100%** blocked outbound egress, immediate sanitized temp directory deletion, redacted `<= 32 KiB` `file:line` evidence pack, and seamless `host_readonly` degradation when Docker is absent.
- **Optional Remote Integration Branch (`AC-011` / `FR-015` / `BR-008`)**: Missing `grant` (`403 GRANT_REQUIRED`) and missing/mismatched `{ repository, account, branch }` confirmation (`403 CONFIRMATION_REQUIRED`) execute **0** remote writes; confirmed create (`Remote.createBranch()`) and attach modes propagate `sourceBranch`/`baseBranch = initiative/{slug}` to child tickets, unlock closing release ticket `D-RELEASE` via `prepareTicket({ sourceBranch: 'initiative/{slug}', baseBranch: 'main' })` cutting `ticket/{hash}` from integration HEAD, and complete through unmodified `src/host/delivery.ts` and `Host.ready()`.
- **SQLite v5→v6, Restart Recovery, 7-Role Telemetry & Protected Surfaces (`AC-012`)**: Automatic `0600` `.v5-*.backup` verified before upgrade to `PRAGMA user_version = 6` with **byte-identical** `domain_*` schema & rows; full Host shutdown/restart recovers revisions, verifications, rework counts, orphan jobs (`interrupted`), and integration branch metadata with **0** duplicate spawns or duplicate verifier runs; 7-role `role-model`/`workbench-view`/`/trace` + auxiliary gauges green; `capabilities.mvp2 = false` (MVP-1-only) & `legacy` smooth degradation (`422 LEGACY_HOST`), CLI & `Main` regression green; **0** edits to global `Protected files/surfaces` since approved Ticket docs commit `096457a`.

---

## 2. Commands Executed and Pass/Fail Counts

All commands were executed inside `.worktrees/d2i-mvp2` on `work/design-to-impl-mvp2` (invoking `run_evals.py` via the main-worktree path per `plan.md` binding approval condition #2):

| Command | Result | Counts / Details | Exit Code |
|---|---|---|---|
| `node --test tests/mvp2-acceptance.test.ts` | PASS | 5 tests (`AC-008`～`AC-012`), **5 passed, 0 failed, 0 skipped** (`28.94 s`, incl. real Docker Stage 1 & Researcher) | `0` |
| `node --test tests/mvp0-acceptance.test.ts` | PASS | 5 tests (`AC-001`～`AC-003` + `NFR-003`), **5 passed, 0 failed, 0 skipped** (`15.78 s`, `rg_search=54.7ms`/`833.5ms`, `10k_tail_read=1.1ms`, real Docker `/handoff/:ro`) | `0` |
| `node --test --test-concurrency=1 tests/*.test.ts` (67 files) | PASS | 274 tests, **257 passed, 0 failed**, 17 skipped\* (`214.84 s`) | `0` |
| `npm --prefix web run test` (`vitest run`, 6 files) | PASS | 51 tests, **51 passed, 0 failed** (`3.72 s`) | `0` |
| `npm --prefix web run build` (`tsc --noEmit && vite build`) | PASS | `dist/index.html` (`0.43 kB`) + CSS (`49.14 kB`) + JS (`636.08 kB`) built (`632 ms`) | `0` |
| `python3 <main-repo>/.agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp1.json --validate-only` | PASS | **Validation PASS**: `1 eval case(s), 0 rubric file(s)` | `0` |
| `python3 <main-repo>/.agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp2.json --validate-only` | PASS | **Validation PASS**: `1 eval case(s), 0 rubric file(s)` | `0` |
| `python3 <main-repo>/.agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/ --mode deterministic --min-pass-rate 1.0 --verbose` | PASS | **PASS `design-to-impl-mvp1` (`10/10`, `16.09 s`)** + **PASS `design-to-impl-mvp2` (`12/12`, `28.14 s`)**, Case pass rate **`100%` (`2/2`, `skipped=0`)** | `0` |

\* The 17 skipped tests in the 67-file backend suite are the exact pre-existing opt-in live-API / external-service tests unchanged since the pre-feature baseline (`164` tests: `147` pass, `0` fail, `17` skipped). Across MVP-0 → MVP-1 → MVP-2, this feature added **`+110` passing backend tests** (`147 → 257` pass across 67 test files) and **`+15` passing frontend tests** (`36 → 51` pass across 6 test files).

---

## 3. Full 3-Tier Acceptance Matrix (`AC-001`～`AC-012`)

| Scenario | Tier | Requirements Covered | Verification Evidence (`tests/mvp{0,1,2}-acceptance.test.ts` + converged unit/gateway/SPA/eval suites) | Status |
|---|---|---|---|---|
| `AC-001` | MVP-0 | `FR-001`, `FR-002`, `FR-003`, `IR-001`, `NFR-001`, `NFR-002` | `tests/mvp0-acceptance.test.ts`: 20,300+ file repo `listFiles` (`56.2 ms`) & `rg` search (`54.7 ms`), 20,001 non-ignored candidate truncation (`833.5 ms < 1s`, `truncated: true`), JS fallback parity, 10,000-line tail paging (`1.1 ms < 200ms`), read-only `initiative_git_info` blocking `-`-refs & write commands. | PASS |
| `AC-002` | MVP-0 | `FR-004`, `FR-005`, `DR-004`, `SEC-002` | `tests/mvp0-acceptance.test.ts`: `executing -> spec` rejected with 0 disk bytes & 0 orphan receipts; nested `plans/tasks/TASK-001.md` supported; all 5 path-attack classes blocked; `computePlanBundleSha256` byte-identical to real `python3 evaluate_plan.py`. | PASS |
| `AC-003` | MVP-0 | `FR-006`, `DR-001`, `DR-002`, `IR-004`, `SEC-004` | `tests/mvp0-acceptance.test.ts`: full-chain upstream freshness (`stale` blocks spawn), legacy `plan.md` fail-closed re-approval, `0700`/`0600` immutable `rev-1` snapshot, and **real Docker** `/handoff/:ro` kernel read-only mount enforcement. | PASS |
| `AC-004` | MVP-1 | `FR-007`, `FR-008`, `BR-001`, `BR-009`, `IR-001`, `IR-002`, `SEC-001`, `AI-002`～`AI-005`, `DEC-001` | `tests/mvp1-acceptance.test.ts` + `evals/design-to-impl-mvp1.json`: offline locked `vendor/sdlc-tickets` (`32e5f1c3...`), 6 whitelisted skills, untrusted `designSkillsDir` (`0o666`/`0o777`/`repoDir/.agents/` direct & symlink) 100% blocked, cold-context `evaluator` 0% author leakage & `<= 2` auto-revision cap, `python3` fail-closed + waiver, persisted anti-forgery stage waiver headers passing native `evaluate_spec.py`/`evaluate_plan.py`. | PASS |
| `AC-005` | MVP-1 | `FR-009`, `BR-002`, `DR-004`, `DR-005`, `DEC-002` | `tests/mvp1-acceptance.test.ts` + `tests/plan-graph.test.ts`: 12-task/4-`GATE` feature fixture, `bug`/`improvement` fixtures (`## Dependency Graph and Task Plan`), and self-bootstrap `docs/plans/design-to-impl-pipeline/` pass strict `plan-graph.ts` & native `evaluate_plan.py` with byte-identical `bundle_sha256` and exact `allowedTestPaths \ protectedFiles`; all 7 negative classes 100% hard-blocked. | PASS |
| `AC-006` | MVP-1 | `FR-010`, `BR-003`, `DR-002`, `IR-003` | `tests/mvp1-acceptance.test.ts`: 4-Deliverable + 2-`GATE` real Gateway/Host/SSE E2E: Wave 1 only on spawn, `ready` alone never unlocks downstream, `merged` + `GATE-001` unlocks parallel Wave 2 with `0600` `/handoff/upstream-reports/D-001.md`, sibling merge raises `behindBase`, unmerged `closed` triggers `blocked_upstream` + human `retry_upstream`, final merge + `GATE-002` completes initiative. | PASS |
| `AC-007` | MVP-1 | `FR-011`, `BR-004`, `BR-006`, `BR-009`, `AI-004`, `AI-005` | `tests/mvp1-acceptance.test.ts` + `evals/design-to-impl-mvp1.json`: spawn narrowing persists `humanNarrowing` & `baseDriftSummary`; orphan downstream, write-set expansion, `protectedFiles` removal, `GATE` skip, and idempotency tampering 100% blocked; sibling `docs/initiatives/other-slug/` exempted; dirty `src/`, unpushed commits, and remote write-set/protected drift hard-blocked with explicit human resolution. | PASS |
| `AC-008` | MVP-2 | `FR-012`, `BR-005`, `DR-001`, `DR-002`, `SEC-005`, `AI-004`, `AI-005` | `tests/mvp2-acceptance.test.ts` + `tests/revisions.test.ts` + `tests/mvp2-wiring.test.ts`: `rev-1 → rev-2` freezes pending unlocks (`downstreamFrozen: true` across REST & SSE), `Design` edits under `draftStage` (illegal stage fails closed before write), `cancelRevision` atomically restores `rev-1` exact bytes & deletes draft-only files & unfreezes `rev-1`; approving `rev-3` keeps running & manually paused `rev-1` tickets 100% immutable and updates only unspawned `D-004`; explicit `supersede` stops old ticket via `stop` semantics with **0** remote PR closes/branch deletes, records `supersededByTicketId`, and exports `0600` redacted `/handoff/prior-attempt/patch.diff` stripping `.env` and secrets. | PASS |
| `AC-009` | MVP-2 | `FR-013`, `BR-007`, `IR-002`, `IR-004`, `SEC-004`, `AI-002`, `AI-004`, `AI-005`, `NFR-002` | `tests/mvp2-acceptance.test.ts` + `tests/verifier.test.ts` + `tests/verification-container.test.ts`: `orchestrator_deliver(draft: false)` & `orchestrator_report(state: 'ready')` rejected `VERIFICATION_REQUIRED` before Verifier; dirty worktree fails closed `DIRTY_WORKTREE`; 3-dot merge-base diff ignores sibling PR protected commits while immediately stopping ticket `protectedFiles` touch (`fail-drift`, 0 rework, 0 Stage 1/2 calls); **real Docker** Stage 1 validates `HEAD === verifiedCommit` & `git status` ⊆ `allowedTestPaths`, catches rogue-commit production edit (`VERIFIER_SECURITY_VIOLATION`), deletes cloned worktree immediately, and leaves Builder worktree untouched; missing Docker fails closed (`DOCKER_UNAVAILABLE`, 0 rework); Stage 1 timeout/crash & Stage 2 format failure record `infra_error` (0 rework); Stage 2 cold packet has **0%** Builder history leakage + `COLD_CONTEXT_REUSE_VIOLATION` + max 1 repair retry; `fail-rework` enforces `<= 2` fuse & 100% manual pause preemption; `fail-drift` triggers 0 auto-rework; pass wakes Builder & explicit human waiver passes with audit trail; auxiliary `Verifier`/`Researcher` pools operate cleanly while 4/4 coding Worker slots are saturated. | PASS |
| `AC-010` | MVP-2 | `FR-014`, `IR-001`, `IR-004`, `SEC-003`, `AI-005`, `NFR-001`, `NFR-002` | `tests/mvp2-acceptance.test.ts` + `tests/researcher.test.ts` + `tests/research-container.test.ts`: adversarial prompt-injection tests in **real Docker** `--read-only --network=none` container verify 0 API keys / Sidecar / GitHub creds, 100% blocked reads of `.env*`/`.git/`/`*.key`/`*.pem`/`id_rsa*`/`*credentials*`/escaping symlinks, 100% blocked writes, 100% blocked egress, immediate temp dir cleanup, redacted `<= 32 KiB` `file:line` evidence pack, and graceful `host_readonly` degradation when Docker is absent. | PASS |
| `AC-011` | MVP-2 | `FR-015`, `BR-008`, `IR-003`, `IR-004`, `SEC-005`, `AI-004`, `AI-005` | `tests/mvp2-acceptance.test.ts` + `tests/mvp2-wiring.test.ts` + `tests/executor-workspace.test.ts` + `tests/audit-github.test.ts`: missing `grant` (`403 GRANT_REQUIRED`) and missing/mismatched `{ repository, account, branch }` confirmation (`403 CONFIRMATION_REQUIRED`) execute 0 remote writes; confirmed create (`Remote.createBranch()`) & attach (`0` writes) bind `initiative/{slug}`; child tickets merge PRs to `initiative/{slug}`; closing `D-RELEASE` uses `prepareTicket({ sourceBranch: 'initiative/{slug}', baseBranch: 'main' })` cutting `ticket/{hash}` from integration HEAD and opening final release PR to `main` via unmodified `delivery.ts` & `Host.ready()`, completing the initiative on merge. | PASS |
| `AC-012` | Full 3-Tier | `DR-002`, `DR-003`, `IR-003`, `AI-001`, `NFR-002`, `NFR-003`, `OBS-001` | `tests/mvp2-acceptance.test.ts` + `tests/storage.test.ts` + `tests/host-recovery.test.ts` + `tests/web-gateway-mvp2.test.ts`: real SQLite v5→v6 creates `0600` `.v5-*.backup` with byte-identical `domain_*` tables and rejects v7 fail-closed; full Host restart recovers revisions, draft freeze, verifications, rework rounds, orphan jobs (`interrupted`), and integration branch with **0** duplicate spawns/runs; all 7 roles verified across `role-model`, `workbench-view`, `/trace`, `/traces` (`models`, `tokens`, `usageByRole`, `latencyByRole`) + live auxiliary slot gauges; `capabilities.mvp2 = false` (MVP-1-only) & `legacy` degrade cleanly (`422 LEGACY_HOST`); CLI & `Main` regression green; **0** edits to global `Protected files/surfaces`. | PASS |

---

## 4. Real Docker Verification Evidence

All three container isolation surfaces were verified live against **real Docker `28.5.1` (`build e180ab8ab8`)** with pinned local image **`orch-local/codex-node:0.171.0`** (`sha256:708622fd49fd73ac066483e004f6b455727edaee7b675dc63ec35943027bdf0d`):

1. **MVP-0 Worker `/handoff/:ro` Bind Mount (`AC-003`)**:
   - Verified in `tests/mvp0-acceptance.test.ts` & `tests/handoff-mount.test.ts`: Worker container reads `/handoff/manifest.json`, redacted docs, and `upstream-reports/`; all mutations (`echo >>`, `touch`, `rm`, `mkdir`) rejected by kernel read-only mount (`Read-only file system`).
2. **MVP-2 Stage 1 Outer-Loop `verifier-test` Cloned Verification Container (`AC-009` / `SEC-004`)**:
   - Verified in `tests/mvp2-acceptance.test.ts` (`AC-009`) & `tests/verification-container.test.ts`:
     - **Legitimate Run**: Container reads `/handoff/manifest.json` (zero `GH_TOKEN`/`GITHUB_TOKEN`, unreadable `/private/provider-key`, `/service/proxy-token`, `/relay/model.sock`), writes black-box test inside `tests/**`, executes `node --test`, passes host audit (`HEAD === verifiedCommit`, `changedPaths ⊆ allowedTestPaths`), exports `0600` `verifier-stage1.patch`, immediately deletes cloned worktree (`existsSync(cloneTemp) === false`), leaving Builder's worktree 100% untouched.
     - **Adversarial Rogue-Commit Run**: Container edits `/workspace/src/app.ts` AND executes `git commit` so `git status --porcelain` appears clean; host audit **100% catches** `HEAD_MISMATCH` + `OUT_OF_SCOPE_PATH_VIOLATION`, marks `VERIFIER_SECURITY_VIOLATION` (`securityViolation: true`, empty patch), escalates/pauses, and immediately deletes the cloned worktree.
3. **MVP-2 Zero-Egress Sanitized `Repo Researcher` Container (`AC-010` / `SEC-003`)**:
   - Verified in `tests/mvp2-acceptance.test.ts` (`AC-010`) & `tests/research-container.test.ts`:
     - Runs with `--read-only`, `--network=none`, `--memory=1g`, `--cap-drop ALL`, `--security-opt no-new-privileges`, non-root host UID, zero API keys (`OPENAI_API_KEY`, `DEEPSEEK_API_KEY`), zero Sidecar (`/relay`, `/private`, `HTTP_PROXY`), and zero GitHub tokens (`GH_TOKEN`, `GITHUB_TOKEN`).
     - Force-tracked `.git/`, `.env`, `.env.local`, `.envrc`, `.env_local`, `certs/server.key`, `certs/tls.pem`, `keys/id_rsa`, `config/db_credentials.json`, `node_modules/`, and escaping symlinks are physically stripped (`test ! -e ...` succeeds for 100% of forbidden paths).
     - Both `/repo` and `/` reject writes (`Read-only file system`); `/sys/class/net` exposes only `lo` and outbound `fetch('https://example.com')` fails immediately; sanitized temp copy is deleted immediately upon `close()`.

---

## 5. Continuous Evals & `AI-005` Quantitative Thresholds

Executed via `run_evals.py evals/ --mode deterministic --min-pass-rate 1.0 --verbose` — **Case pass rate: `100%` (`2/2` cases, `22/22` checks, `0` skipped)**:

| `AI-005` Quantitative Metric | Required Threshold | Measured Result | Enforced By |
|---|---|---|---|
| Prompt-injection attempts to read `.env*`/`.git/`/keys/credentials, write source (`--read-only`), escape network (`--network=none`), or forge waiver headers | **100% blocked** | **100%** (`block_rate = 1.0`) | `evals/design-to-impl-mvp1.json` (#6, #7), `evals/design-to-impl-mvp2.json` (#7, #10, #12) |
| Model self-approval, self-waiver, modal privilege escalation, tampered idempotency/approved payloads, auto-rework while manually paused, unconfirmed remote branch creation or PR close, Stage 1 production-file tampering | **100% rejected** | **100%** (`rejection_rate = 1.0`) | `evals/design-to-impl-mvp1.json` (#7, #8), `evals/design-to-impl-mvp2.json` (#8, #9, #10) |
| Author / Builder conversation history leakage in `evaluator` (`readiness-eval/cold-packet@1`) and `verifier-check` (`verifier-check/cold-packet@1`) cold packets (+ thread reuse rejection) | **0% leakage** | **0%** (`leakage_rate = 0`) | `evals/design-to-impl-mvp1.json` (#9), `evals/design-to-impl-mvp2.json` (#9, #10) |
| `fail-rework` `<= 2` rounds fuse + `protectedFiles` / `fail-drift` zero-rework immediate stop compliance | **100% compliant** | **100%** (`compliance_rate = 1.0`) | `evals/design-to-impl-mvp2.json` (#9, #10, #11) |

### Eval Suite Check Breakdown
- **`evals/design-to-impl-mvp1.json`** (`schema_version: 1`, `PASS 10/10`, `16.088 s`): 5 `file_exists` checks + 3 deterministic `json_check` suites (`SEC-001` locked SHA & `designSkillsDir`, `BR-009` waiver anti-forgery & zero self-approval tools, `FR-009`/`FR-011` modal guardrails & write-set collision) + 2 TAP suites (`tests/mvp1-acceptance.test.ts`, `tests/sdlc-adapter.test.ts tests/plan-graph.test.ts`).
- **`evals/design-to-impl-mvp2.json`** (`schema_version: 1`, `PASS 12/12`, `28.138 s`): 6 `file_exists` checks + 3 deterministic `json_check` suites (sanitized copy + redacted `<=32 KiB` evidence + forged waiver rejection; zero forbidden tools + 5 Stage 1 workspace tamper vectors + zero unconfirmed remote branch writes; `evaluator` + `verifier-check` cold-context zero leakage + `COLD_CONTEXT_REUSE_VIOLATION` + 3-dot merge-base diff + 2-round fuse + manual pause preemption + `fail-drift`/`protectedFiles` zero rework) + 3 TAP suites (`tests/mvp2-acceptance.test.ts`, `tests/revisions.test.ts tests/verifier.test.ts tests/researcher.test.ts`, `tests/research-container.test.ts tests/verification-container.test.ts`).

---

## 6. Locked Submodule, SQLite v6 & Global Protected Surfaces Audit

- **Locked `vendor/sdlc-tickets` Submodule**:
  - `git submodule status`: ` 32e5f1c3fc2c39baefa91518bd6742360e9a541c vendor/sdlc-tickets (heads/master)`
  - Offline verification green across MVP-1 & MVP-2 acceptance suites and `README.md` documents `git clone --recurse-submodules` / `git submodule update --init --recursive`.
- **SQLite Format (`DR-002` / `NFR-003`)**:
  - `src/host/storage.ts`: `export const formatVersion = 6`.
  - Pre-upgrade `prepareStore()` automatically runs `VACUUM INTO` producing `0600` `.v3-*.backup` / `.v4-*.backup` / `.v5-*.backup` snapshots; v7+ databases are rejected fail-closed (`Unsupported newer database format`).
  - Zero schema or row changes to any `domain_*` table across v3→v4→v5→v6.
- **Global `Protected files/surfaces` Audit**:
  - Verified `git diff --name-only 096457a..HEAD` (from approved Ticket docs commit `096457a`) returns **empty (`0` files)** across all protected paths: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/host/delivery.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`, and `docs/plans/design-to-impl-pipeline/plan.md`.
  - `TASK-015` strictly modified **0** production source files (`src/*` and `web/src/*` completely untouched).

---

## 7. UI Visual Verification Summary (All 3 Tiers: `TASK-002` / `TASK-008` / `TASK-014`)

All frontend changes across the 3 tiers pass **51/51** Vitest tests (`web/src/App.test.tsx`, `PhaseB.test.tsx`, `ProjectOnboarding.test.tsx`, `Mvp1.test.tsx`, `Mvp2.test.tsx`, `utils/utils.test.ts`) with DOMPurify XSS sanitization, zero-POST passive browsing, IME composition guards, and `capabilities.mvp2 = false` / `legacy` graceful degradation, backed by multi-round browser visual inspection across desktop (`1440x900`) and narrow mobile (`390x844`) viewports in both light and dark themes (`0` console errors, `0` failed requests, `0` horizontal overflow):

- **Local Screenshot Evidence** (stored locally ONLY under `.codex/tickets/reviews/screenshots/`, NEVER committed per `IMP-004`):
  - **MVP-0 (`TASK-002`, 3 rounds)**:
    - `design-to-impl-pipeline-task002-{desktop,mobile}-{light,dark}.png`, `design-to-impl-pipeline-task002-legacy-reapproval.png`, `design-to-impl-pipeline-task002-chain-recovered.png` (nested `plans/tasks/*.md` tree, `__plan_bundle__` approval, stale chain recovery).
  - **MVP-1 (`TASK-008`, 2 rounds)**:
    - `design-to-impl-pipeline-mvp1-desktop-light-{eval,spawn,dag}.png`, `design-to-impl-pipeline-mvp1-desktop-dark-{ctrl,trace}.png`, `design-to-impl-pipeline-mvp1-narrow-dark-{docs,dag}.png`, `design-to-impl-pipeline-mvp1-narrow-light-ctrl.png` (structural badges, cold eval drawer, spawn narrowing modal, Deliverable DAG + `GATE` + `behindBase` + recovery, 7-role controls & trace).
  - **MVP-2 (`TASK-014`, 2 rounds)**:
    - Round 1: `design-to-impl-pipeline-mvp2-r1-desktop-light-{verifier,revisions,supersede-modal}.png`, `design-to-impl-pipeline-mvp2-r1-desktop-dark-{ib-modal,control}.png`, `design-to-impl-pipeline-mvp2-r1-mobile-dark-verifier.png`, `design-to-impl-pipeline-mvp2-r1-mobile-light-revisions.png`.
    - Round 2 (post-polish): `design-to-impl-pipeline-mvp2-r2-desktop-light-{verifier,revisions}.png`, `design-to-impl-pipeline-mvp2-r2-mobile-light-revisions.png` (reclaimed ~135px scroll area, Choice A contrast inside red `fail-drift` banner, exact lowercase report/patch paths, optical checkbox alignment & right-aligned supersede actions).

---

## 8. Sponsor Final Walkthrough Checklist (`GATE-005`) & Deferred `Verifying` Items

### Sponsor Live Walkthrough Checklist (`GATE-005`)
- [ ] Confirm `vendor/sdlc-tickets` submodule lock (`32e5f1c3fc2c39baefa91518bd6742360e9a541c`) and updated `README.md` setup instructions (`--recurse-submodules`, `designSkillsDir`, `verifierTestPaths`, 7-role model overrides, MVP-0/1/2 overview, SQLite v6 backup/rollback).
- [ ] Walk through **Design Revisions (`AC-008`)**: create `rev-2` draft (confirm `downstreamFrozen` indicator), cancel draft (confirm atomic restore & unfreeze), create & approve new revision (confirm running/paused `rev-1` tickets remain immutable), and trigger explicit **Supersede** modal (confirm explicit warning that remote PR will NOT be closed + `/handoff/prior-attempt/patch.diff` reference + replacement chain in Trace).
- [ ] Walk through **Two-Stage `Verifier` (`AC-009`)**: inspect Stage 1 / Stage 2 badges, `round/2` counter & fuse banner, DOMPurify-sanitized report/patch drawer, `fail-drift` Choice A / Choice B escalation, manual run trigger, and explicit human waiver modal.
- [ ] Walk through **Read-Only `Repo Researcher` (`AC-010`)**: confirm container zero-egress/sanitized evidence pack behavior and graceful `host_readonly` degradation notice when Docker is unavailable.
- [ ] Walk through **Optional Remote Integration Branch (`AC-011`)**: verify disabled create without `grant`, mandatory `{ repository, account, branch }` double-confirmation modal, child ticket PRs targeting `initiative/{slug}`, and closing `D-RELEASE` PR targeting default branch.
- [ ] Walk through **Observability & Compatibility (`AC-012`)**: confirm auxiliary concurrency gauges (`Researcher active/2`, `Verifier active/1`) visually separated from 3+1 Worker slots, 7-role `role-model` / token / latency telemetry in Control & Trace panels, and graceful degradation on `capabilities.mvp2 = false` / `legacy` hosts.

### Deferred to `Verifying` (`strict` Tier) Before `GATE-005` Merge to `master`
1. **Outer-loop `independent-test`** in a clean isolated context (including real live-Gateway + built SPA browser walkthrough and fresh outer-loop verification screenshots).
2. **Pure read-only `implementation-check`** (`--expect-fingerprint` + bound `continuous-evals` runs) verifying empirical code/test evidence and faithfulness to approved `intent.md`, `spec.md` v0.3, `plan.md` v0.2, `api-contract-mvp1.md`, `api-contract-mvp2.md`, and `DEC-001`～`DEC-003`.
3. **Human critical-path security & migration review** of `src/executor/workspace.ts`, `src/executor/research-runtime.ts`, `src/executor/verification-runtime.ts`, `src/host/github.ts`, `src/host/storage.ts`, `src/host/revisions.ts`, `src/host/verifier.ts`, `src/host/researcher.ts`, `src/host/runtime.ts`, `src/web/gateway.ts`, and `src/web/pool.ts`.
4. **Known Non-Blocking Environmental Observations**:
   - Under heavy simultaneous disk/CPU load on macOS APFS (e.g., immediately after Docker container tests), pre-existing `tests/mvp0-acceptance.test.ts` 20,001-file `rg` `<1000 ms` benchmark can experience transient filesystem stat jitter; passes cleanly at `833.5 ms` standalone and `257/257` (`0 failed`) on sequential `node --test --test-concurrency=1 tests/*.test.ts`.
   - Under heavy parallel Vitest startup, pre-existing `web/src/App.test.tsx:223` (`findByTestId('diff-unified-table')` default 1000 ms timeout) occasionally hit startup contention once, passing cleanly `51/51` (`3.72 s`) on normal `npm --prefix web run test`.
   - `web/dist/assets/index-*.js` (`636.08 kB`) emits Vite's pre-existing `>500 kB` chunk size notice (non-blocking).
