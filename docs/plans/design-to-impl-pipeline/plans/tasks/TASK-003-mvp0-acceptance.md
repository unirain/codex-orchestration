# Task Plan: MVP-0 端到端集成验收、性能基准与回归门禁

ID: TASK-003
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, DR-001, DR-004, NFR-001, NFR-002, NFR-003, AC-001, AC-002, AC-003, AC-012
Depends on: TASK-002
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: 项目发起人
Agent role/runtime: Builder / Integration Tester (Codex / Antigravity)
Agent collaboration pattern: Builder-verifier
Agent execution size: Small
Expected agent cycles: 1-2
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp0
Worktree: codex-orchestration-d2i-mvp0
Expected write set: `tests/mvp0-acceptance.test.ts`, `docs/plans/design-to-impl-pipeline/acceptance-mvp0.md`
Protected files/surfaces: `src/*`, `web/src/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `AC-001`～`AC-003` 与 `GATE-001` 验收证据
Delegation level: D2
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp0 → master / 项目发起人
Human checkpoint: GATE-001

## Objective

编写并执行 MVP-0 端到端集成验收套件（覆盖 `AC-001`～`AC-003`、20,000 文件检索性能与 10,000 行大文件尾部真分页基准、SQLite 维持 v4 及全量既有回归），沉淀 `acceptance-mvp0.md` 交接至 `GATE-001`。

## Execution Context

在 `TASK-001` 与 `TASK-002` 完成后于同一阶段分支 `work/design-to-impl-mvp0` 收口，为 `GATE-001` 合入 `master` 提供可复跑的端到端验收证据；若发现缺陷须退回 `TASK-001`/`TASK-002` 修复而非修改本任务受保护的生产代码。

## Implementation Boundary

- Must change:
  - `tests/mvp0-acceptance.test.ts`（新）：覆盖 `AC-001`（20k 文件含 `node_modules/` 与未忽略 `.env` 检索 <1s、缺 `rg` 兜底、`truncated=true`、3109+ 行尾部真分页 <200ms、只读 Git 基线）、`AC-002`（`executing → spec` 零磁盘变更零回执、`plans/tasks/*.md` 写入与 5 类路径对抗拦截）、`AC-003`（上游 `spec.md` `stale` 阻断派单、旧 `plan.md` 审批 fail-closed、冻结 `{stateDir}` 快照与 `/handoff/:ro` 校验）。
  - `docs/plans/design-to-impl-pipeline/acceptance-mvp0.md`（新）：记录完整命令、测试结果、基准指标、Docker 实测状态与未检查项。
- May change: 仅上述两文件。
- Must not change: 严禁修改任何 `src/*` 与 `web/src/*` 生产代码。

## Planned Steps

1. 编写 `tests/mvp0-acceptance.test.ts` 覆盖 `AC-001`～`AC-003` 及性能/降级断言。
2. 执行 `node --test tests/mvp0-acceptance.test.ts`、全量 `npm test`、`npm --prefix web run test` 与 `npm --prefix web run build`。
3. 核验 `git diff` 确认 `formatVersion` 保持 `4` 且 `Protected files/surfaces` 零变动，撰写 `acceptance-mvp0.md` 呈报 `GATE-001`。

## Tests and Evals

- Test files to add/update: `tests/mvp0-acceptance.test.ts`
- Test layers & real/mock boundary: Integration + Smoke + E2E + Regression + NFR benchmark；真实本地临时 20,000 文件仓库与 SQLite v4 库。
- Commands: `node --test tests/mvp0-acceptance.test.ts` && `npm test` && `npm --prefix web run test` && `npm --prefix web run build`（健康信号：全部 `0 failed` 且构建退出码 `0`）。
- Required cases: `AC-001`、`AC-002`、`AC-003` 全场景、20k 文件检索 <1s、10k 行大文件尾部读取 <200ms、全量 51 项既有测试与 CLI 回归。
- Deferred to Verifying (independent-test): `strict` 阶段性只读 `implementation-check` 与真实浏览器外环视觉核查，以及 Docker 容器实测走读。
- Pass thresholds: 全量自动化测试与构建 100% 绿灯，性能指标达标。

## Completion Evidence

`tests/mvp0-acceptance.test.ts`、`acceptance-mvp0.md` 与完整命令退出输出。

## Stop Conditions

任一 `AC-001`～`AC-003` 或既有测试失败时立即停止，记录复现用例并反馈至前置任务修复，严禁弱化断言。

## Risks and Escalation

风险：宿主机缺 Docker 时真容器只读写入测试会跳过；缓解：在 `acceptance-mvp0.md` 显式列出 Docker 实测状态并于 `GATE-001` 真机补验。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；审阅人及集成人：项目发起人；通过 `GATE-001` 后由发起人合入 `master` 并解锁 `TASK-004` 与 `TASK-005`。
