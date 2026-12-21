# Feature planning

Create one implementation-ready feature plan and its atomic task files. Inherit project decisions and parent execution constraints.

## Derive

- verified current behavior, reusable code, and exact affected surfaces;
- vertical implementation strategy across backend, frontend, data, integrations, agent/AI, security, observability, tests, and rollout;
- contract-first work and safe parallel groups;
- tasks with write boundaries, protected surfaces, branches/worktrees, delegation, monitoring, ownership, evidence, and handoffs;
- combined integration order and end-to-end acceptance.

## Sequence

1. stabilize or reuse shared contracts;
2. plan explicit test files inside each task's `Expected write set` (unit + local functional + targeted regression for fast Builder feedback);
3. implement parallel-safe surfaces with inner-loop test verification;
4. integrate and enter `Verifying`: run outer-loop black-box `Functional` (`AC-*`), `Integration`, `Smoke`, `E2E`, and full `Regression` tests (`independent-test`);
5. run pure read-only `implementation-check` to verify test evidence, security/permissions/tenant isolation, observability, and alignment with `intent.md`, `spec.md`, `plan.md`, and design decisions (`DEC-*`);
6. obtain human acceptance, integrate, and roll out using the approved strategy.

Return to specification if the feature requires an unapproved architecture, behavior, data, permission, or external-contract change.
