---
name: independent-test
context: fork
description: Independently audit Builder unit tests and write/execute outer-loop black-box functional, integration, smoke, E2E, and regression tests in a clean context separate from the coding agent. Use when entering Verifying (or on demand for a high-risk TASK or fix) before implementation-check. Strictly limited to writing test files and local reports — never modifies production code or weakens failing assertions.
---

# Independent Outer-Loop Testing

Verify the implementation from a **clean, independent context** separate from the coding agent that wrote the production code. Eliminate shared-assumption bias by deriving black-box tests directly from approved `intent.md`, `spec.md`, and `plan.md`, running the full layered test suite, and handing verified test evidence to `implementation-check`.

## Non-negotiable permission & isolation contract

- **Clean context separate from the Builder.** Run via `context: fork`, an independent `independent-tester` subagent, or a fresh standalone session. Do NOT rely on the coding conversation's explanation of how the implementation works.
- **Test-only write boundary.** You MAY add or edit ONLY test files, test fixtures, and test helper scripts within the repository's test paths (plus save your local test report under `<main-worktree>/.codex/tickets/reviews/`).
- **STRICTLY FORBIDDEN:**
  - Never modify production code, migrations, schemas, runtime configuration, or approved `intent.md` / `spec.md` / `plan.md`.
  - Never delete, skip, or weaken assertions in existing or newly written tests to make a failing test pass.
  - Never mock away the core business behavior under test.
- **Failing tests are objective defect evidence.** If a valid black-box test fails against the implementation, stop and return `TESTS FAILED — RETURN TO BUILDER` with exact commands and failure outputs so the Builder fixes production code.
- **Honest fallback.** If an isolated context is unavailable, explicitly mark `Evaluator mode: self-check-fallback (NOT independently verified)` in the report.

## When to run (and when to slim down)

- **`feature` in `Verifying` (primary trigger):** Run whenever `plan.md` specifies outer-loop tests (`Functional` black-box `AC-*`, `Integration`, `Smoke`, `E2E`, or full `Regression`), or when Builder test coverage needs independent hardening before `implementation-check`.
- **Single high-risk `TASK` (optional):** Run with `--task TASK-NNN` focus to validate a critical contract, permission boundary, or enabler early.
- **`fix` / `followup` (lightweight):** Confirm the reproduction regression test truly fails without the fix (or accurately targets the failure mode), verify neighboring regression and smoke paths, and add missing boundary tests if needed.
- **Skip writing new tests** only when every applicable test layer in `plan.md` already has strong, unmocked coverage on disk — in that case, still audit Builder test integrity, execute all commands yourself, and write the test evidence report.

## Workflow

1. **Load approved baselines (cold inputs).**
   - Inspect the Ticket via `tickets.py show <ticket-id>` and verify current Mandate docs.
   - Read `docs/plans/<ticket-id>/intent.md`, `spec.md` (especially `FR/BR/DR/IR/SEC/NFR/AI/OBS/AC` and `Must Remain Unchanged`), and `plan.md` + `plans/tasks/*.md` (especially the **Test Strategy & Boundary Matrix** and each task's `## Tests and Evals`).
   - Run `python3 <plugin-root>/skills/implementation-check/scripts/check_implementation.py <ticket-id>` to see actual changed files, touched tests, and any deleted/weakened test warnings.
2. **Audit Builder inner-loop tests first.**
   - Check whether every `TASK`'s `Test files to add/update` was actually created/updated.
   - Inspect changed test files for anti-patterns: happy-path-only coverage, core logic mocked out, assertions removed or loosened (`test_files_with_net_line_loss` / `deleted_test_files`), or brittle coupling to private implementation details.
3. **Design and author outer-loop tests from `intent/spec/plan` (test files only).**
   - Cover every applicable outer-loop layer from `plan.md` (using `Not applicable — [reason]` only where justified):
     - **Black-box Functional (`AC-*`, `FR`, `BR`, `SEC`)**: primary paths, boundary inputs, error/recovery paths, permissions/tenant isolation, idempotency.
     - **Integration / Contract**: cross-module boundaries, schemas/migrations, API/CLI/event contracts, multi-worktree convergence.
     - **Smoke**: clean startup/loading, configuration/routing/hooks, minimal end-to-end critical path with real runtime wiring.
     - **E2E**: user-visible cross-layer workflows directly exercising `AC-*` (note real vs. sandboxed external dependencies).
     - **Regression**: explicit guards for `intent.md` `Must Remain Unchanged` invariants.
   - Keep newly written tests clean, deterministic, and idiomatic to the repository's existing test framework.
4. **Execute the complete layered verification suite.**
   - Run build, lint/typecheck (if configured), unit, functional, integration, smoke, E2E, and regression commands yourself.
   - Record exact commands, exit codes, and concise observed outputs. Never extrapolate results from unexecuted suites.
5. **Write the local test report (never commit to Git).**
   - Resolve `<state-dir>` via `tickets.py path` (default `<main-worktree>/.codex/tickets`) and save the report using [references/test-report-template.md](references/test-report-template.md) to:
     `<state-dir>/reviews/<ticket-id>-test-<head-sha8>.md`
   - Explicitly document **`What Was NOT Tested`** (missing credentials, external sandbox unavailable, manual-only visual checks, etc.).
6. **Commit valid new tests (when green) and emit verdict.**
   - If you added/updated test files and the suite passes, keep them clean for atomic commit via `commit-code-changes` (do not commit `.codex/tickets/reviews/`).
   - Emit one of three verdicts:
     - `TESTS READY — HAND OFF TO IMPLEMENTATION-CHECK`: all applicable test layers implemented and passing; proceed directly to pure read-only [implementation-check](../implementation-check/SKILL.md).
     - `TESTS FAILED — RETURN TO BUILDER`: failing tests expose real implementation defects or regressions; return to `Executing` for Builder to fix production code (without weakening the failing tests), then re-run.
     - `BLOCKED — ENVIRONMENT OR SPEC GAP`: required test environment/credentials are unavailable or `spec.md` behavior is ambiguous/contradictory; escalate to the human.
