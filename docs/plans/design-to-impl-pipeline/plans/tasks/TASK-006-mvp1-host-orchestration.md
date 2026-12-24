# Task Plan: MVP-1 宿主冷评测、Deliverable/GATE 确定性编排与冻结 API 契约

ID: TASK-006
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007, FR-008, FR-010, FR-011, BR-002, BR-003, BR-004, BR-006, BR-009, DR-001, DR-005, IR-001, IR-002, IR-003, AI-001, AI-002, AI-003, AI-004, OBS-001, NFR-001, NFR-002, AC-004, AC-006, AC-007
Depends on: TASK-004, TASK-005
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: Builder (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 3-4
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp1
Worktree: codex-orchestration-d2i-mvp1
Expected write set: `src/host/deliverable-orchestrator.ts`, `src/host/handoff.ts`, `src/host/initiatives.ts`, `src/host/tools.ts`, `src/host/runtime.ts`, `src/host/chat.ts`, `src/host/trace.ts`, `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`, `tests/mvp1-host-orchestration.test.ts`, `tests/main-reply-and-initiative.test.ts`, `tests/host-recovery.test.ts`, `tests/initiative-approval.test.ts`, `tests/web-workbench-phase-b.test.ts`, `tests/web-gateway-phase-b.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/delivery.ts`, `src/host/github.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`（冻结 REST/SSE 契约解锁 `PG-MVP1-APP`）
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp1 / 项目发起人
Human checkpoint: GATE-002

## Objective

合流 `TASK-004` 与 `TASK-005` 底座后，在单库宿主中完整接入上游 `sdlc-tickets` 适配器（`initiative_read_skill`、`initiative_eval_structure` 与写后自动结构检查）、冷上下文 `readiness-eval`（5 分钟超时 + 最多 1 次修复重试记 `infra_error`、`needsHumanDecision` 控制 <=2 轮自动返修）、默认严格逐段门禁与前置豁免防伪、Deliverable/`GATE` 确定性编排（按 `merged` + 人工 `GATE` 解锁、脏树豁免 `docs/initiatives/**`、3 态基线漂移、弹层收窄与扩权阻断、兄弟 PR `behindBase`、上游未合并 `blocked_upstream` 与执行报告透传），并产出冻结版 `api-contract-mvp1.md` 呈报 `GATE-002`。

## Execution Context

依赖 `TASK-004`（`sdlc-adapter.ts`、`plan-graph.ts`、`config.ts`）与 `TASK-005`（SQLite v5 表、`CodexSession`/`Supervision` 7 角色）。需保持 `src/host/runtime.ts` 仅做薄接线，将编排状态机收口于 `src/host/deliverable-orchestrator.ts`。

## Implementation Boundary

- Must change:
  - `src/host/deliverable-orchestrator.ts`（新）：实现 Deliverable/`GATE` 状态机（`pending`/`waiting_gate`/`waiting_dependency`/`blocked_base_drift`/`blocked_upstream`/`spawned`/`merged`/`superseded`）、依赖闭包验证、弹层收敛与扩权拦截、本地脏树（豁免 `docs/initiatives/**`）与 3 态远端 `baseCommit` 漂移检查、监听 `threadClosed('merged')` 自动解锁下游并写入 `/handoff/upstream-reports/`、并行兄弟 PR 合并后置 `behindBase = true`、上游未合并 `closed`/`stopped` 置 `blocked_upstream`、全部完成且最终 `GATE` 获批推进 Initiative 至 `completed`。
  - `src/host/handoff.ts`：扩展冻结快照写入器以持久化 `/handoff/upstream-reports/`（前序 `merged` 交付报告），并在 `manifest.json` 填充推导后的 `allowedTestPaths`、`waivers`、`evalReceipts`、`humanNarrowing`、`expectedWriteSet`、`protectedFiles`、`verifyCommands`（落实 `DR-001`）。
  - `src/host/initiatives.ts`：移除/废弃旧启发式 `extractPlanTasks` 导出（按 `FR-009` 全面替换为单源 `plan-graph.ts`），并补齐 `deliverable-orchestrator.ts` 所需的只读查询辅助方法。
  - `src/host/tools.ts` 与 `src/host/runtime.ts`：接线 `initiative_read_skill`、`initiative_eval_structure`、`initiative_submit_eval`、`orchestrator_execution_report`；在 `launchDesignTurn()` 注入薄适配映射（含单 Deliverable 多 TASK 共用 `Worktree:` 时仅首 TASK 标 `READY FOR AGENT`）；在 `designTransport` 上以零历史临时线程运行冷上下文 `evaluator`（最多 2 并发、5 分钟超时 + 最多 1 次格式修复重试、失败记 `infra_error`）；新增幂等宿主命令 `initiative-waive`、`initiative-eval`、`initiative-gate-approve`、`initiative-plan-preview` 及全 7 角色 `role-model`；更新 `initiative-approve` / `initiative-spawn` 强制默认冷评测与真实豁免表核验，调用 `plan-graph.ts` 替代 `extractPlanTasks`，并经 `handoff.ts` 填充 `manifest.json`。
  - `src/host/chat.ts` 与 `src/host/trace.ts`：扩展 `workbench-view` 与 `/trace` 展示全角色模型、累计 token、`behindBase` 提示、待过 `GATE` 计数、豁免与评估报告关联。
  - `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`（新）：冻结 MVP-1 宿主与 `/api/v1` REST/SSE 共享契约。
  - `tests/initiative-approval.test.ts`、`tests/web-workbench-phase-b.test.ts` 与 `tests/web-gateway-phase-b.test.ts`：将既有 Phase B 审批/派单测试夹具迁移至严格 `Deliverable Map` + 冷评测/显式豁免契约（保留全部路径安全、哈希过期、幂等与回归断言不弱化）。
- May change: 上述文件与对应测试。
- Must not change: `Protected files/surfaces` 所列核心领域、执行器与远端交付代码。

## Planned Steps

1. 在合流 `TASK-004` + `TASK-005` 后的 `work/design-to-impl-mvp1` 工作树中执行 `git submodule update --init --recursive` 确认 `vendor/sdlc-tickets` 就绪；实现 `src/host/deliverable-orchestrator.ts` 并扩展 `src/host/handoff.ts` 与 `src/host/initiatives.ts`。
2. 接线 `src/host/tools.ts`、`src/host/runtime.ts`、`src/host/chat.ts`、`src/host/trace.ts`（技能读取、结构校验、冷上下文 `evaluator` 调度、4 个新命令与 7 角色 `role-model`/观测）。
3. 编写 `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md` 冻结共享契约。
4. 编写并运行 `tests/mvp1-host-orchestration.test.ts`、`tests/main-reply-and-initiative.test.ts`、`tests/host-recovery.test.ts`，同步对齐 `tests/initiative-approval.test.ts`、`tests/web-workbench-phase-b.test.ts`、`tests/web-gateway-phase-b.test.ts` 夹具，并跑通全量 `npm test`。

## Tests and Evals

- Test files to add/update: `tests/mvp1-host-orchestration.test.ts`, `tests/main-reply-and-initiative.test.ts`, `tests/host-recovery.test.ts`, `tests/initiative-approval.test.ts`, `tests/web-workbench-phase-b.test.ts`, `tests/web-gateway-phase-b.test.ts`
- Test layers & real/mock boundary: Unit + Functional + Integration + Recovery；真实 SQLite v5 + 真实临时 Git 远端/本地仓库 + 受控 Codex RPC 夹具；严禁 mock 核心编排器、冷包构造器或豁免防伪校验。
- Commands: `node --test tests/mvp1-host-orchestration.test.ts tests/main-reply-and-initiative.test.ts tests/host-recovery.test.ts tests/initiative-approval.test.ts tests/web-workbench-phase-b.test.ts tests/web-gateway-phase-b.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: 零对话历史冷包验证（0% 泄露）、`needsHumanDecision=false` 最多 2 轮自动返修与 `true` 即停、5m 超时与 1 次修复重试记 `infra_error`；伪造豁免头被拒；4 Deliverable + 2 `GATE` 严格按 `merged` + `GATE` 解锁（`ready` 不解锁）；兄弟 PR 合并置 `behindBase`；上游未合并 `closed` 置 `blocked_upstream` 与人工恢复；多 Initiative `docs/initiatives/other/` 脏文件不阻断、`src/` 脏文件与冲突漂移阻断；弹层收窄留痕而孤立下游/扩写/跳 `GATE` 被拒；重启后零重派完整恢复。
- Deferred to Verifying (independent-test): Gateway 与 Web SPA 联调及真实浏览器端到端验收在 `TASK-007`～`TASK-009` 与 `Verifying` 完成。
- Pass thresholds: 全量测试 100% 绿灯，冻结契约文档与宿主实测响应 100% 一致。

## Completion Evidence

变更 diff、`api-contract-mvp1.md`、`node --test` 与全量 `npm test` 完整输出及交接报告。

## Stop Conditions

若发现冷上下文 `evaluator` 在 `designTransport` 上并发开启临时线程导致主 `Design` 线程通知串线，或 `role-model` 扩展破坏既有旧宿主/CLI 兼容，立即暂停并升级项目发起人。

## Risks and Escalation

风险：`runtime.ts` 变更面较大易引入既有对话或重启恢复回归；缓解：核心编排抽离至 `deliverable-orchestrator.ts` 并全量跑 `tests/host-recovery.test.ts` 与 `tests/main-reply-and-initiative.test.ts`。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；呈报 `GATE-002` 冻结 `api-contract-mvp1.md` 与 submodule SHA，获批后并行解锁 `TASK-007` 与 `TASK-008`。
