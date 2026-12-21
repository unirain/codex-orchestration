# Bug-Fix Execution Plan: [Name]

ID: BUG-001
Type: Bug
Status: Draft
Version: 0.1
Owner: [Human]
Specification: [Approved reference]
Specification version: [Exact version]
Repository: [Identity]
Base revision: [Verified revision]

## Planning Objective

[Restored behavior, scope, affected conditions, unchanged behavior, and regression boundary.]

## Approved Inputs and Evidence

[Approval evidence and observed/reported/suspected facts kept separate.]

## Reproduction and Containment

[Reproduction/capture task, failing test, immediate safety actions from the spec, and escalation.]

## Root-Cause Verification

[Verified cause or bounded investigation tasks; do not present hypotheses as fact.]

## Current-System and Impact Findings

[Affected paths/symbols/data/contracts/tenants/integrations/agent behavior and evidence.]

## Correction Strategy

[Smallest safe correction within approved architecture, alternatives, tradeoffs, and protected behavior.]

## Dependency Graph and Task Plan

| Task | Outcome | Depends on | Parallel group | Write boundary | Owner | D/M |
|---|---|---|---|---|---|---|
| `TASK-001` | [Outcome] | None | `PG-001` | [Surface] | [Human] | [Levels] |

## Parallel Execution and Capacity

[Separate research/test/remediation lanes, unsafe speculative conflicts, supervision, review, and integration.]

## Data Repair and External Effects

[Affected-scope detection, repair, audit, notification, compensation, idempotency, and approval.]

## Tests, Evals, and Regression Evidence

### Test Strategy and Boundary Matrix

| Layer | Scope & target cases | Real vs. mock boundary | Owner (Builder TASK / Independent Test) | Command & pass signal |
|---|---|---|---|---|
| Unit | [Failing reproduction test first, then edge cases or Not applicable — reason] | [Minimal stubs; reproduce real defect] | [Builder `TASK-*`] | [Command → fails before fix, passes after] |
| Functional | [Restored behavior & security/tenant checks or Not applicable — reason] | [Real domain logic; no core mocking] | [Builder + `independent-test`] | [Command → healthy output] |
| Integration | [Affected module/data/contract boundary or Not applicable — reason] | [Real boundary] | [`independent-test` / `Verifying`] | [Command → healthy output] |
| Smoke | [Affected entry point & critical path sanity check] | [Minimal near-real runtime] | [`independent-test` / `Verifying`] | [Command → healthy output] |
| E2E | [User-facing reproduction & recovery or Not applicable — reason] | [Real flow] | [`independent-test` / `Verifying`] | [Command → healthy output] |
| Regression | [Original failure + neighboring `Must Remain Unchanged` behavior] | [No weakening of existing assertions] | [Builder + `Verifying`] | [Command → healthy output] |

[Original failure, neighboring behavior, security/tenant/data cases, commands, and thresholds.]

## Integration, Rollout, and Recovery

[Merge order, environment, progressive release, monitoring, rollback, and recovery verification.]

## Risks, Assumptions, and Blockers

[Cause uncertainty, customer/security risk, dependencies, owners, and accepted risk.]

## Requirement Traceability

[Specification requirement → task → verification → release evidence.]

## Human Checkpoints

[Containment, cause confirmation, remediation, rollout, and production authorization gates.]

## Human Approval

- Decision: Pending
- Approver: Pending
- Approved plan version: Pending
- Specification version: [Exact version]
- Repository base revision: [Exact revision]
- Approval evidence: Pending
- Conditions and accepted risks: None
