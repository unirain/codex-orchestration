---
name: implementation-check
context: fork
description: Independently verify a completed implementation in a pure read-only clean context against both empirical code/test evidence and faithfulness to approved intent.md, spec.md, plan.md, and architectural/design decisions (DEC-*). Use in the Verifying phase before integration/Done, or on demand for a single high-risk TASK or fix/followup. Never modifies production or test code; writes detailed audit reports locally under .codex/tickets/reviews/ and records structured verdicts via tickets.py verify.
---

# Implementation Check (Pure Read-Only Audit)

Audit a completed implementation from a **clean, pure read-only context** separate from the coding agent. Verify **both**:
1. **Empirical code & test integrity** (real command execution, layered test boundary coverage, no weakened tests, no protected-surface violations), and
2. **Alignment with `intent.md`, `spec.md`, `plan.md`, and design intent** (no silent scope creep, no bypassed `DEC-*` architecture decisions, no drifted data flow or failure semantics).

## Non-negotiable isolation & read-only contract

- **Clean context separate from the Builder.** Run via `context: fork`, an independent read-only `implementation-checker` subagent, or a fresh standalone session. Never let the coding agent self-certify its own implementation.
- **Pure read-only on codebase.** NEVER edit production code, test files, migrations, configs, or approved `intent.md` / `spec.md` / `plan.md`. The only permitted writes are:
  1. Saving the detailed audit report locally to `<main-worktree>/.codex/tickets/reviews/<ticket-id>-check-<head-sha8>.md` (never commit to Git), and
  2. Recording the structured verdict event via `tickets.py verify ...` (committed with the ticket ledger).
- **Evidence before opinions.** Treat Agent Execution Reports and chat summaries as unverified claims. Inspect the real git diff, read the changed files, run `check_implementation.py`, and execute verification commands yourself.
- **Honest fallback.** If isolated context is unavailable, explicitly mark `Evaluator mode: self-check-fallback (NOT independently verified)` in both the report and `tickets.py verify --evaluator-mode self-check-fallback`.

## Supported modes

| Mode | When to use | Anchor baseline |
|---|---|---|
| `full` *(default for `feature`)* | `Verifying` gate before `integrate` / `Done` | Ticket Mandate + `intent.md` + `spec.md` + `plan.md` + all `TASK-*` + `independent-test` report |
| `task` (`--task TASK-NNN`) | Early drift check after a single high-risk `TASK` | Specific `TASK-NNN` plan + linked Spec IDs + parent architecture/decisions |
| `fix` | Lightweight verification for `fix` tickets or `followup`s | Ticket Goal / Follow-up + regression test + unchanged-behavior boundary + smoke check |

## Run the 3-pass audit

### Step 0: Deterministic pre-check (mandatory first step)

Run the bundled script to gather objective repository and ledger facts:

```bash
python3 <plugin-root>/skills/implementation-check/scripts/check_implementation.py <ticket-id> [--task TASK-NNN] [--mode full|task|fix]
```

Inspect every deterministic flag in the JSON output:
- `mandate_doc_drift`: **any modified or missing Mandate doc is an immediate `FAIL — DESIGN/SPEC DRIFT` signal** unless human re-approval was formally recorded.
- `protected_surface_hits`: any touch on `Protected files/surfaces` must be strictly authorized or treated as a `[BLOCKER]`.
- `unplanned_files`: files changed outside `Expected write set` must be explicitly audited as minor tactical adaptations vs. unplanned drift.
- `deleted_test_files` & `test_files_with_net_line_loss`: inspect diffs to confirm no test assertions were silently weakened or deleted.
- `spec_id_inventory` & `plan_id_inventory`: mandatory checklist — every ID must be accounted for in Pass 3.
- `existing_local_reviews`: check whether `independent-test` already ran for the current commit. If `plan.md` requires outer-loop tests (`Functional` black-box / `Integration` / `Smoke` / `E2E`) that have not been written or run, either require running [independent-test](../independent-test/SKILL.md) first or flag the missing layer as a `[BLOCKER]`.
- `review_md_path`: if the repository has a root `REVIEW.md`, read it and enforce its rules alongside the passes below.

### Step 1: Pass 1 — Code & Test Verification (Empirical)

1. Verify test coverage across every applicable layer in `plan.md`'s **Test Strategy & Boundary Matrix** (`Unit`, `Functional`, `Integration`, `Smoke`, `E2E`, `Regression / NFR / AI Eval`).
2. Confirm test integrity: no core business logic mocked away, bug fixes have true regression tests, and no pre-existing assertions were weakened.
3. **Independently execute** the build, lint/typecheck, unit, functional, integration, smoke, E2E, and regression commands yourself and record exact exit codes and concise output evidence.

### Step 2: Pass 2 — Bugs & Security

Inspect the full `git diff` and modified files for:
- Logic bugs, missing edge/empty/boundary cases, concurrency/race conditions, broken idempotency, unhandled error/recovery paths, resource leaks.
- Security & compliance: auth/authz checks, tenant isolation, injection/traversal risks, secrets/PII in logs, destructive operations, migration/rollback safety.
- Repository-specific red lines from `REVIEW.md` (if present).

### Step 3: Pass 3 — Intent / Spec / Plan Alignment & Design Integrity

1. **Intent Alignment (`intent.md`)**:
   - Does the actual implementation deliver the `Desired Outcome` and `Success Measures`?
   - **Scope Creep**: did the code add anything listed under `Non-Goals`?
   - **Regression Boundary**: did anything violate `Must Remain Unchanged`?
2. **Spec Requirement Traceability (`spec.md`)**:
   - Account for **every** ID in `spec_id_inventory` (`FR`, `BR`, `DR`, `IR`, `SEC`, `NFR`, `AI`, `OBS`, `AC`) as `Verified`, `Partial`, `Missing`, or `Drifted`, citing exact file/line and test evidence.
3. **Design & Architecture Integrity (anti-drift core)**:
   - **Approved Decisions (`DEC-*`)**: check every `DEC-*` in `spec.md` — was it faithfully implemented, or quietly bypassed/substituted?
   - **Module & Layer Boundaries**: did changes land in the intended architectural layers without cross-layer coupling, unauthorized dependencies, or hidden global state?
   - **Data Flow, State Transitions, and Failure Semantics**: do error handling, retries, compensation, rollback, and HIL controls follow the approved design rationale — not merely a shortcut happy path?
4. **Plan Alignment (`plan.md` & `TASK-*`)**:
   - Check completion of every authorized `TASK` and `GATE`, adherence to `Implementation Strategy`, and classify every deviation (`unplanned_files`, `protected_surface_hits`, implementation differences) into:
     - **Minor Tactical Adaptation** (within Builder authority; no change to architecture, external contract, security posture, or behavior — document transparently),
     - **Implementation Defect / Rework** (bug, missing requirement, missing/failing test, unauthorized protected-file edit), or
     - **Material Design / Spec Drift** (contradicts approved Intent, Spec, `DEC-*`, architecture boundary, or scope — requires human escalation!).

### Step 4: Write local report, record verdict, and escalate cleanly

1. Classify findings strictly as `[BLOCKER]`, `[IMPORTANT]`, or `[NIT]` with concrete `file:line` or section/ID evidence. **Cap `[NIT]` at 5 items** (summarize extras as a count).
2. Explicitly populate **`What Was NOT Checked`** (untested environments, unverified external integrations, skipped E2E due to missing creds, etc.).
3. Choose one of the four explicit verdicts:
   - `PASS — READY FOR HUMAN ACCEPTANCE` (`verify --verdict pass`)
   - `PASS WITH FOLLOW-UPS` (`verify --verdict pass-with-followups` — non-blocking minor items only; open `followup`s for each)
   - `FAIL — REWORK REQUIRED` (`verify --verdict fail-rework` — return to `Executing`; Builder fixes defects/tests, then re-run in a **new** clean context)
   - `FAIL — DESIGN/SPEC DRIFT (ESCALATE TO HUMAN)` (`verify --verdict fail-drift` — **stop**; never let the Builder silently reconcile material drift. Present the human two explicit choices: rework to match approved design, OR formally revise `spec.md`/`plan.md`, re-approve, and refresh `mandate`)
4. Save the full report locally using [references/check-report-template.md](references/check-report-template.md) to `<state-dir>/reviews/<ticket-id>-check-<head-sha8>.md` (never commit to Git).
5. Record the structured verification event in the Ticket ledger:

```bash
python3 <plugin-root>/skills/manage-tickets/scripts/tickets.py verify <ticket-id> \
  --verdict pass|pass-with-followups|fail-rework|fail-drift \
  --scope full|task|fix [--task TASK-NNN] \
  --evaluator-mode isolated-subagent|standalone-session|self-check-fallback \
  --commit <head-sha> \
  --report <local-report-path> \
  --note "<one-line summary>"
```

6. Present the report **verbatim** and frame the final human gate around two crisp questions:
   1. *Is this implementation faithful to the approved Intent, Spec, Plan, and design intent?*
   2. *Are the remaining risks and `What Was NOT Checked` boundaries acceptable?*
