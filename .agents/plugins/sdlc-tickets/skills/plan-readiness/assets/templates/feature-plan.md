# Feature Execution Plan: [Name]

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Parent epic/enabler: [ID]
Requirements: [Specification IDs]
Depends on: [IDs or None]
Owner: [Human]
Integration owner: [Human]
Specification: [Approved reference]
Specification version: [Exact version]
Repository: [Identity]
Base revision: [Verified revision]

## Outcome and Scope

[Approved feature outcome, boundaries, non-goals, and preserved behavior.]

## Current-System Findings

[Verified code, symbols, schemas, contracts, tests, conventions, and gaps.]

## Implementation Strategy

[Approach within approved architecture, alternatives considered, tradeoffs, and reversibility.]

## Change-Impact Map

| Surface | Verified current state | Planned change | Requirements | Risk |
|---|---|---|---|---|
| [File/symbol/schema/contract] | [Evidence] | [Change] | [IDs] | [Level] |

## Task Map and Dependencies

| Task | Outcome | Depends on | Parallel group | Write boundary | D/M | Owner |
|---|---|---|---|---|---|---|
| `TASK-001` | [Outcome] | [IDs] | [PG] | [Paths/contracts] | [Levels] | [Human] |

## Data, API, Event, and Integration Work

[Migrations, contracts, versioning, idempotency, failure/retry, scopes, and compatibility.]

## Security, Permissions, and Tenant Isolation

[Control implementation surfaces and required evidence.]

## Agent, Harness, LLM, Tool, Memory, and HIL Work

[Changed prompts/skills/agents/tools/models/router/context/memory/approvals/traces and regression evals, or Not applicable — reason.]

## UI and Experience Work

[Routes/components/states/accessibility/design system/analytics/visual verification, or Not applicable — reason.]

## Tests, Evals, and Evidence

### Test Strategy and Boundary Matrix

| Layer | Scope & target cases | Real vs. mock boundary | Owner (Builder TASK / Independent Test) | Command & pass signal |
|---|---|---|---|---|
| Unit | [Pure logic, edge/error branches or Not applicable — reason] | [Isolated IO/DB] | [Builder `TASK-*`] | [Command → healthy output] |
| Functional | [Black-box `FR`/`BR`/`SEC` behavior or Not applicable — reason] | [Real domain logic; no core mocking] | [Builder + `independent-test`] | [Command → healthy output] |
| Integration | [Cross-module/API/DB contracts or Not applicable — reason] | [Real modules / test store] | [Integration `TASK` / `independent-test`] | [Command → healthy output] |
| Smoke | [Boot, config/routing, critical path sanity check] | [Minimal near-real runtime] | [`independent-test` / `Verifying`] | [Command → healthy output] |
| E2E | [End-to-end `AC-*` flow or Not applicable — reason] | [Real flow; note sandboxed externals] | [`independent-test` / `Verifying`] | [Command → healthy output] |
| Regression / NFR / AI Eval | [`Must Remain Unchanged` guards, perf/AI evals] | [Baseline conditions] | [Targeted `TASK` + `Verifying`] | [Command → healthy output] |

### Requirement Verification Matrix

| Requirement | Unit | Functional | Integration | Smoke | E2E | Regression / AI eval | Manual/inspection |
|---|---|---|---|---|---|---|---|
| [ID] | [Plan] | [Plan] | [Plan] | [Plan] | [Plan] | [Plan] | [Plan] |

## Integration, Rollout, and Rollback

[Contract baseline, merge order, combined checks, flags, environments, rollout, monitoring, rollback, recovery, and documentation.]

## Risks, Assumptions, and Human Checkpoints

[Risks, validation tasks, accepted constraints, and required approvals.]

## Human Checkpoints

[Contract, security/data, integration, and rollout gates.]

## Completion Gate

[Evidence that the feature is integrated and satisfies the specification.]

## Human Approval

- Decision: Pending
- Approver: Pending
- Approved plan version: Pending
- Specification version: [Exact version]
- Repository base revision: [Exact revision]
- Approval evidence: Pending
- Conditions and accepted risks: None
