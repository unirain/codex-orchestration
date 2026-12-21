# Testing Strategy, Boundaries, and Dual-Loop Verification

Make automated verification a first-class deliverable of every plan instead of an afterthought. Separate **inner-loop builder feedback** from **outer-loop independent verification** so coding agents keep fast feedback without becoming the sole judge of their own assumptions.

## 1. Dual-loop ownership model

| Loop | Phase & Owner | Write Boundary | Purpose |
|---|---|---|---|
| **Inner loop** | `Executing` · Builder (`TASK-*`) | Production code + unit / local functional / targeted regression tests | Fast feedback loop while implementing. Single deterministic commands; if a test fails, fix the code — never weaken the test. |
| **Outer loop** | `Verifying` · `independent-test` | **Test files & fixtures ONLY** (never production code) | Clean-context black-box tests derived directly from `intent.md`, `spec.md` (`AC-*`), and `plan.md` to catch shared-assumption blind spots. |
| **Final audit** | `Verifying` · `implementation-check` | **Pure read-only** (no production or test edits) | Independently runs verification commands, inspects test integrity, and audits code + design alignment against `intent.md`, `spec.md`, and `plan.md`. |

## 2. Six-layer test boundary standard

Every master/feature/improvement/bug plan must address all six layers in its **Test Strategy & Boundary Matrix**. When a layer genuinely does not apply, mark it **`Not applicable — [concrete reason]`** rather than silently omitting it or fabricating fake tests.

| Layer | What it proves | Real vs. Mock boundary | Default owner |
|---|---|---|---|
| **Unit** | Pure logic, state transitions, edge/boundary values, invalid inputs, error branches | Isolate external IO, network, and DB with lightweight stubs/fakes | Builder (`TASK-*`, required with code) |
| **Functional** | Business rules (`FR`/`BR`/`SEC`), permissions, idempotency, error recovery | Real domain wiring + lightweight local doubles; **never mock away the core business behavior under test** | Builder (local) + `independent-test` (black-box `AC-*`) |
| **Integration** | Cross-module collaboration, schemas/migrations, API/event contracts, multi-worktree convergence | Real module interactions, temp repos/DBs, or contract verifiers | Integration `TASK` or `independent-test` at `Verifying` |
| **Smoke** | App/CLI/plugin boots cleanly, config/routes/hooks load, critical happy path completes without crashing | Minimal near-real runtime with no core mocking | Integration gate / `independent-test` / `Verifying` |
| **E2E** | User-visible cross-layer workflows directly proving `spec.md` `AC-*` scenarios | Real end-to-end flow; explicitly state real env vs. sandboxed external side effects | `independent-test` / `Verifying` |
| **Regression** *(+ NFR / AI Eval)* | Protects `intent.md` `Must Remain Unchanged` boundaries, performance/security baselines, and LLM/agent evals | Equivalent baseline conditions; bug fixes must reproduce with a failing test before fixing production code | Targeted in `TASK-*`; full suite in `Verifying` |

## 3. Mandatory task-level test contract

Every `TASK-*.md` must specify inside `## Tests and Evals`:
- **`Test files to add/update`**: concrete paths (or `Not applicable — [reason]`), and every new/updated test file must appear inside `Expected write set`.
- **`Test layers & mock boundary`**: which layers this task owns and what must stay real vs. what may be stubbed.
- **`Commands`**: deterministic verification commands (ideally single-command runners exiting non-zero on failure) plus healthy output signals.
- **`Required cases`**: primary, edge, failure, permission/security, and regression scenarios.
- **`Deferred to Verifying (independent-test)`**: explicit handoff of cross-module integration, smoke, E2E, or black-box `AC-*` coverage so nothing falls between parallel tasks.
- **`Pass thresholds`**: observable pass criteria.

## 4. Machine-readable write boundaries

Format `Expected write set` and `Protected files/surfaces` using concrete paths or globs (backticked or comma-separated, e.g. `` `src/auth/*.py`, `tests/test_auth.py` ``) so `check_implementation.py` can deterministically compare `git diff` against the approved plan without guessing from prose.
