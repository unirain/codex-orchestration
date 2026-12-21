# Implementation Check Report Template

Save locally to `<main-worktree>/.codex/tickets/reviews/<ticket-id>-check-<head-sha8>.md` (never commit to Git). Record the structured verdict in Git via `tickets.py verify`.

```markdown
## Implementation Check Report

- Ticket: `<ticket-id>`
- Mode / Scope: full | task (`TASK-NNN`) | fix
- Base → Head: `<base-sha>` → `<head-sha>` (working tree dirty: yes/no)
- Evaluator mode: isolated-subagent | standalone-session | self-check-fallback (NOT independently verified)
- Independent test report: `<local path or none>`
- Repository `REVIEW.md`: `<applied path or none>`
- Verdict: PASS — READY FOR HUMAN ACCEPTANCE | PASS WITH FOLLOW-UPS | FAIL — REWORK REQUIRED | FAIL — DESIGN/SPEC DRIFT (ESCALATE TO HUMAN)

### Deterministic Pre-Check Summary (`check_implementation.py`)
- Mandate doc integrity (SHA-256): MATCHED | DRIFT (`<details>`)
- Protected surface hits: NONE | `<list>`
- Unplanned files (outside `Expected write set`): NONE | `<list>`
- Test integrity alerts (deleted tests / net line loss): NONE | `<list>`

### Pass 1 — Code & Test Verification
| Layer | Status | Command | Exit | Observed Evidence |
|---|---|---|---:|---|
| Build / Lint | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |
| Unit | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |
| Functional | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |
| Integration | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |
| Smoke | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |
| E2E | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |
| Regression / NFR / AI Eval | PASS / FAIL / N/A | `<cmd>` | `0` | `<output>` |

### Pass 2 — Bugs & Security Findings
- `[BLOCKER|IMPORTANT|NIT]` `<file:line>` — `<evidence and impact>` *(cap total NITs across report at 5)*

### Pass 3 — Intent / Spec / Plan Alignment & Design Integrity

#### Intent Alignment
- Desired Outcome & Success Measures: Aligned / Gap (`<evidence>`)
- Non-Goals (Scope Creep): Clean / Violation (`<evidence>`)
- Must Remain Unchanged (Regression Boundary): Preserved / Broken (`<evidence>`)

#### Spec Traceability Matrix
| ID | Status | Code Evidence (`file:line`) | Test Evidence | Notes / Drift |
|---|---|---|---|---|
| `FR-001` | Verified / Partial / Missing / Drifted | `<path:line>` | `<test>` | `<note>` |
| `DEC-001` | Implemented / Bypassed / Drifted | `<path:line>` | `<test>` | `<note>` |

#### Design & Architecture Integrity
- Approved `DEC-*` adherence: `<assessment with citations>`
- Module/layer boundaries & dependencies: `<assessment with citations>`
- Data flow, state transitions, and failure/recovery semantics: `<assessment with citations>`

#### Plan Alignment & Deviations
- Authorized `TASK`/`GATE` status: `<summary>`
- Minor tactical adaptations (within authority): `<none or list>`
- Material deviations (require rework or human spec/plan revision): `<none or list>`

### Findings Summary (by severity)
- `[BLOCKER]` `<file:line or ID>` — `<what is wrong and required action>`
- `[IMPORTANT]` `<file:line or ID>` — `<material risk>`
- `[NIT]` `<file:line>` — `<minor polish>` *(max 5 nits; `+N additional nits omitted` if more)*

### What Was NOT Checked
- `<Explicit list of blind spots, untested environments, or external dependencies>`

### Human Acceptance Questions
1. Is this implementation faithful to the approved Intent, Spec, Plan, and design intent?
2. Are the residual risks and `What Was NOT Checked` boundaries acceptable?
```
