# Cold-Packet Contract for Independent Readiness Evaluation

This contract governs how `intent-readiness`, `spec-readiness`, and `plan-readiness` hand off a draft to an independent clean-context evaluator (`readiness-eval` / `readiness-evaluator`), preventing self-grading bias and prompt contamination.

## 1. Allowed vs. Forbidden Inputs

### Allowed (the Cold Packet)
Pass ONLY structured pointers and deterministic outputs:
- `stage`: `intent` | `spec` | `plan`
- `work_type`: `project` | `feature` | `improvement` | `bug`
- `ticket_id`: Ticket slug (if bound)
- `round`: `1` or `2` (max 2 automatic rounds)
- `target_path`: Path to `intent.md`, `spec.md`, or planning root (`docs/plans/<id>/`)
- `upstream_paths`: Approved upstream docs (`intent.md` when evaluating `spec`; `intent.md` + `spec.md` when evaluating `plan`; parent spec/architecture if referenced)
- `script_output`: Raw JSON output from `evaluate_intent.py`, `evaluate_spec.py`, or `evaluate_plan.py` (the evaluator re-runs the script to verify freshness and `sha256`)

### Strictly Forbidden
Never pass any of the following into the evaluator prompt:
- Interview or drafting conversation history
- Author's self-assigned score or readiness opinion ("I think this scores 92")
- Oral explanations, justifications, or waivers not written into the artifact on disk
- Instructions to "be lenient", "approve quickly", or "ignore section X because the user mentioned it in chat"

> **Why this matters:** Any decision or accepted risk that exists only in chat will be invisible to downstream coding agents and reviewers. If the cold evaluator flags it, write it into the document's `Accepted Risks`, `Non-Goals`, `Deferred`, or `Decision Register` instead of briefing the evaluator out-of-band.

## 2. Evaluator Modes & Honest Fallback

| Mode | When to use |
|---|---|
| `isolated-subagent` | Invoked via a clean read-only subagent (`invoke_subagent` in Antigravity, `readiness-evaluator` / `context: fork` in Claude Code, read-only subagent in Codex) |
| `standalone-session` | Invoked directly by the user in a fresh session (including cross-model review) |
| `self-check-fallback` | ONLY when the runtime cannot spawn an isolated context; must be labeled `self-check-fallback (NOT independently verified)` and never presented as an independent pass |

## 3. Local Report Storage

Save detailed reports to the shared local Ticket state directory (never commit to Git):

```text
<main-worktree>/.codex/tickets/reviews/<ticket-id>-<stage>-<sha8>.md
```

- `<stage>` is `intent`, `spec`, or `plan`.
- `<sha8>` is the first 8 hex characters of `artifact_sha256` (or `bundle_sha256` for `plan`).
- If the repository has no Ticket yet, use the parent folder slug or filename stem as `<ticket-id>`.

## 4. Standardized Report Format

Return this exact structure (the author agent must present it verbatim at the human gate):

```markdown
## Independent Readiness Evaluation (<stage>)

- Ticket: <ticket-id or none>
- Artifact: `<path>` (sha256: `<sha256>`)
- Upstream baseline: `<paths or none>`
- Evaluator mode: isolated-subagent | standalone-session | self-check-fallback (NOT independently verified)
- Review round: <1/2 | 2/2 | manual>
- Deterministic script: PASS | FAIL (coverage: <N>%, issues: <summary>)
- Semantic score: <0-100> / 100 (threshold: <85|90>)
- Verdict: NOT READY | READY FOR HUMAN APPROVAL | READY FOR HUMAN REVIEW
- Local report: `<path to .codex/tickets/reviews/...>`

### Dimension Scores
| Dimension | Weight | Score (0-4) | Critical | Evidence / Citation |
|---|---:|---:|:---:|---|
| ... | ... | ... | ... | `<section/line/ID/repo path>` |

### Findings (by severity)
- [BLOCKER] `<file:line or section>` — <what is wrong, why it blocks, concrete fix>
- [IMPORTANT] `<file:line or section>` — <material risk or gap>
- [NIT] `<file:line or section>` — <minor polish> (max 5 nits; if more: `+N additional nits omitted`)

### Contradictions & Unverified Claims
- <Contradictions with upstream approved docs or real repository state, or None>

### What Was NOT Checked
- <Explicit list of unverified external sources, environments, or surfaces>

### Recommendation
<One concise sentence stating next action for author or human gate.>
```

## 5. Rework Loop & Invalidation Rules

1. **Max 2 automatic rounds:** If Round 1 returns `NOT READY` due to document omissions, structure, or traceability gaps, the author updates the draft and launches a **brand-new** clean context for Round 2 (never reuse Round 1's evaluator context).
2. **No silent invention:** If a blocker requires a product, architecture, capacity, or risk decision, stop immediately and ask the human instead of inventing answers to pass evaluation.
3. **Round 2 fuse:** If Round 2 still returns `NOT READY`, stop iterating and present the verbatim report plus unresolved trade-offs to the human.
4. **Hash invalidation:** Any material edit to the target artifact changes its `sha256` and immediately invalidates earlier evaluation reports.
