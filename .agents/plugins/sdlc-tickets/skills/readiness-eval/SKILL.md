---
name: readiness-eval
context: fork
description: Independently evaluate an intent.md, spec.md, or plan.md (and child plans) in a clean read-only context before human approval, preventing author self-grading bias. Use before presenting the human approval gate in intent-readiness, spec-readiness, or plan-readiness, or when the user asks to independently audit or re-evaluate a readiness artifact. Never edit the artifact under review and never mark human approval.
---

# Independent Readiness Evaluation

Evaluate a readiness artifact (`intent.md`, `spec.md`, or `plan.md` + `plans/**/*.md`) from a **clean, read-only context** completely separated from the authoring conversation. Eliminate self-grading bias by judging only what is written on disk and verified in the repository.

## Non-negotiable isolation rules

- **Authors never grade their own drafts.** This evaluation must run in a clean context (`context: fork` in Claude Code, a fresh read-only subagent in Antigravity/Codex, or a separate standalone review session).
- **Cold-packet inputs only.** Read ONLY the inputs defined in [references/cold-packet-contract.md](references/cold-packet-contract.md). Ignore or refuse any author self-score, conversational summary, or oral waiver that is not recorded in the artifact on disk.
- **Strictly read-only on project artifacts.** Never edit `intent.md`, `spec.md`, `plan.md`, child plans, production code, or tests. You may only save the review report locally under `<main-worktree>/.codex/tickets/reviews/` (never commit it to Git).
- **Never mark human approval.** Even a `READY FOR HUMAN REVIEW` verdict only authorizes presenting the draft to the human gate.
- **Honest fallback.** If the current runtime cannot run this evaluation in an isolated context, never pretend it was independently verified — explicitly set `Evaluator mode: self-check-fallback (NOT independently verified)` in the report header and recommend re-running in a fresh session.

## Run the evaluation

1. **Validate the cold packet.** Read [references/cold-packet-contract.md](references/cold-packet-contract.md). Identify `stage` (`intent`, `spec`, or `plan`), `work_type` (`project`, `feature`, `improvement`, or `bug`), the target artifact path(s), and any required upstream approved artifact(s):
   - `intent`: target `intent.md`
   - `spec`: approved `intent.md` + target `spec.md` (+ parent spec if referenced)
   - `plan`: approved `intent.md` + approved `spec.md` + target `plan.md` & `plans/**/*.md`
2. **Load the authoritative rubric and standard.** Read the matching skill's rubric, standard, and type guide:
   - `intent`: [intent-readiness rubric](../intent-readiness/references/readiness-rubric.md) + type guide (`project.md` / `feature.md` / `improvement.md` / `bug.md`)
   - `spec`: [spec-readiness rubric](../spec-readiness/references/readiness-rubric.md) + [spec-standard.md](../spec-readiness/references/spec-standard.md) + type guide (+ `architecture-decisions.md` / `ai-systems.md` when applicable)
   - `plan`: [plan-readiness rubric](../plan-readiness/references/readiness-rubric.md) + [planning-standard.md](../plan-readiness/references/planning-standard.md) + [testing-boundaries.md](../plan-readiness/references/testing-boundaries.md) + type guide
3. **Run the deterministic structural script first.** Always execute (or re-run) the matching script yourself — never rely solely on a pasted summary:
   - `intent`: `python3 <plugin-root>/skills/intent-readiness/scripts/evaluate_intent.py <intent.md> --type <type>`
   - `spec`: `python3 <plugin-root>/skills/spec-readiness/scripts/evaluate_spec.py <spec.md> --type <type>`
   - `plan`: `python3 <plugin-root>/skills/plan-readiness/scripts/evaluate_plan.py <planning-root> --type <type>`
   Record the script's exact `artifact_sha256` (or `bundle_sha256` for plans) and any structural failures.
4. **Verify claims against upstream docs and the real repository (read-only).**
   - Check upstream alignment: no silent scope creep, no broken non-goals/invariants, no unapproved architecture or contract overrides, and no missing traceability.
   - For `spec` and `plan`: inspect the actual repository read-only (`rg`, `git rev-parse`, reading referenced files/symbols/commands) to verify every claim marked `Observed` or grounded in the codebase. Flag invented paths, symbols, commands, revisions, or unverified assumptions.
   - For `plan`: verify the dual-loop test contract (inner-loop Builder tests in `TASK` write sets vs outer-loop `Verifying` tests across Unit / Functional / Integration / Smoke / E2E / Regression, or explicit `Not applicable — [reason]`), dependency acyclicity, non-conflicting write sets, and human checkpoints.
5. **Score honestly with evidence.** Apply the stage rubric (0–4 per applicable dimension, weighted total). Every score and finding must cite exact sections, line numbers, IDs, or repo paths (`Evidence before opinions`).
   - Classify findings strictly as `[BLOCKER]`, `[IMPORTANT]`, or `[NIT]`.
   - **Cap `[NIT]` at 5 items**; summarize any additional nits as a count.
   - Explicitly list **`What was NOT checked`** (unverified external docs, inaccessible environments, uninspected repos).
6. **Determine the verdict.**
   - `NOT READY`: structural script failed, score below threshold (`85` for intent/spec, `90` for plan), any critical dimension `< 3`, missing upstream approval, unresolved blocker/contradiction, or unverified critical repository claim.
   - `READY FOR HUMAN APPROVAL` (intent) / `READY FOR HUMAN REVIEW` (spec/plan): all deterministic checks pass, score meets threshold, all critical dimensions `>= 3`, and no blocking gaps remain.
7. **Save the local review report and return verbatim.**
   - When inside a Git repository, determine `<state-dir>` via `tickets.py path` (default `<main-worktree>/.codex/tickets`) and write the full report to `<state-dir>/reviews/<ticket-id>-<stage>-<sha8>.md` (use the folder slug if no Ticket exists yet). Never write reports into Git-tracked paths.
   - Return the complete report in the standardized format from [references/cold-packet-contract.md](references/cold-packet-contract.md).

## Handoff contract for the calling author agent

- Present the returned report **verbatim** at the human gate; never soften scores, omit blockers, or rewrite findings.
- If `NOT READY`:
  - Fix pure document omissions/traceability gaps and invoke a **new** clean-context evaluation (maximum **2 automatic rework rounds**).
  - Never invent product, architecture, or risk decisions to raise the score — ask the human directly.
  - If round 2 still fails, stop and present the verbatim report and unresolved disagreement to the human.
- Any material edit to the artifact changes its `sha256` and immediately invalidates the prior evaluation.
