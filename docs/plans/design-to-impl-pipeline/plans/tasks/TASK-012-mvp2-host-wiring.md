# Task Plan: MVP-2 宿主全链路接线与冻结 API 契约

ID: TASK-012
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-014, FR-015, BR-005, BR-007, BR-008, IR-001, IR-002, IR-003, IR-004, AI-001, AI-002, AI-004, OBS-001, AC-008, AC-009, AC-010, AC-011
Depends on: TASK-010, TASK-011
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
Branch: work/design-to-impl-mvp2
Worktree: codex-orchestration-d2i-mvp2
Expected write set: `src/codex/tools.ts`, `src/host/deliverable-orchestrator.ts`, `src/host/handoff.ts`, `src/host/tools.ts`, `src/host/runtime.ts`, `src/host/chat.ts`, `src/host/trace.ts`, `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`, `tests/mvp2-wiring.test.ts`, `tests/host-recovery.test.ts`, `tests/design-session.test.ts`, `tests/codex-session.test.ts`, `tests/web-workbench-phase-b.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/host/delivery.ts`, `src/terminal/*`, `web/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`（冻结 REST/SSE 契约解锁 `PG-MVP2-APP`）
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp2 / 项目发起人
Human checkpoint: GATE-004

## Objective

合流 `TASK-010` 与 `TASK-011` 后，在单库宿主中完整接线 MVP-2 工具、异步调度与回环命令（`orchestrator_request_verify()` 门控 `draft: false`/`ready()`、`verifier_submit_test`/`verifier_submit_check`、`initiative_research`/`researcher_exec_readonly`、`initiative-revision-create`/`cancel`、`initiative-ticket-supersede`、`initiative-integration-branch`、`ticket-verify` 以及收口 Ticket `sourceBranch` 接线），更新 `workbench-view` 与 `/trace`，并产出冻结版 `api-contract-mvp2.md` 呈报 `GATE-004`。

## Execution Context

依赖 `TASK-010`（执行器与 `Remote.createBranch()`）与 `TASK-011`（SQLite v6、`revisions.ts`、`verifier.ts`、`researcher.ts`）。严格保持 `src/core/*` 与 `src/host/delivery.ts` 零修改，并确保宿主重启后修订/验证/集成分支状态 100% 幂等恢复。

## Implementation Boundary

- Must change:
  - `src/codex/tools.ts`：正式开放并注册 MVP-2 工具定义——向 `roleTools.design` 添加 `initiative_research`（8 → 9 个工具），向 `roleTools.worker` 添加 `orchestrator_request_verify`，并向 `roleTools` 的 `researcher`（`researcher_exec_readonly`）、`verifier-test`（`verifier_submit_test`）与 `verifier-check`（`verifier_submit_check`）条目填充工具定义。
  - `src/host/deliverable-orchestrator.ts` 与 `src/host/handoff.ts`：接入修订版 `rev-1 → rev-2` 的待解锁 Deliverable 冻结、取消解冻与未派发项重排（保持运行中/暂停旧单不可变），透传可选远端集成分支的 `sourceBranch`/`baseBranch`（子 Deliverable 与最终收口 Ticket），并扩展 `handoff.ts` 写出 `rev-2` 不可变快照与显式替换时的 `/handoff/prior-attempt/patch.diff`。
  - `src/host/tools.ts`：接线 `orchestrator_request_verify()`（检查脏树后入队异步验证）、`initiative_research`、`researcher_exec_readonly`、`verifier_submit_test`、`verifier_submit_check`；在 `orchestrator_deliver(draft: false)` 与 `orchestrator_report(state: 'ready')` 前强校验派生 Ticket 存在匹配当前 `(commit, tree, bundleSha256)` 的通过记录或显式人工豁免（否则返回 `VERIFICATION_REQUIRED`）；当活跃 `draft` 修订存在时允许 `initiative_write_doc` 按 `draftStage` 写入并在无活跃草稿时维持 `executing` 硬拒绝。
  - `src/host/runtime.ts`：接线 5 个新幂等宿主命令（`initiative-revision-create`、`initiative-revision-cancel`、`initiative-ticket-supersede`、`initiative-integration-branch`、`ticket-verify`）；实现 `initiative-integration-branch` 强校验 `grant` + 专用账号 + 确认载荷后调用 `Remote.createBranch()`（或绑定既有远端分支），并经 `deliverable-orchestrator.ts` 为子 Ticket 与收口 Ticket 透传 `sourceBranch`/`baseBranch`；实现验证通过/返工回执唤醒 Builder Ticket 及重启对账恢复；确保辅助容器并发完全独立于 3+1 编码槽位。
  - `src/host/chat.ts` 与 `src/host/trace.ts`：扩展 `workbench-view`、`initiative-show` 与 `/trace` 展示修订链、`supersededBy`、两段式 `Verifier` 状态与返工计数、集成分支元数据及全部 7 角色 token/耗时。
  - `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`（新）：冻结 MVP-2 宿主与 `/api/v1` REST/SSE 共享契约。
  - `tests/design-session.test.ts`、`tests/codex-session.test.ts` 与 `tests/web-workbench-phase-b.test.ts`：同步更新受 MVP-2 工具注册影响的 `design` 工具数断言（8 → 9，含 `initiative_research`）及 `worker`/`researcher`/`verifier-*` 工具白名单断言（严禁弱化安全断言）。
- May change: 上述文件与对应测试。
- Must not change: `src/core/*`、`src/host/delivery.ts`、`web/*` 与其余受保护路径。

## Planned Steps

1. 在合流 `TASK-010` + `TASK-011` 后的 `work/design-to-impl-mvp2` 工作树中确认 `git submodule update --init --recursive`；补齐 `src/codex/tools.ts` 的 MVP-2 工具定义，扩展 `src/host/deliverable-orchestrator.ts` 与 `src/host/handoff.ts`，并接线 `src/host/tools.ts` 的异步验证门禁、草稿修订写校验与 `Researcher`/`Verifier` 动态工具回调。
2. 接线 `src/host/runtime.ts` 的 5 个新命令、异步调度循环、收口 Ticket `sourceBranch` 参数及重启恢复对账。
3. 扩展 `src/host/chat.ts` 与 `src/host/trace.ts` 并冻结 `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`。
4. 编写 `tests/mvp2-wiring.test.ts`，同步更新 `tests/host-recovery.test.ts`、`tests/design-session.test.ts`、`tests/codex-session.test.ts`、`tests/web-workbench-phase-b.test.ts`，跑通全量 `npm test`。

## Tests and Evals

- Test files to add/update: `tests/mvp2-wiring.test.ts`, `tests/host-recovery.test.ts`, `tests/design-session.test.ts`, `tests/codex-session.test.ts`, `tests/web-workbench-phase-b.test.ts`
- Test layers & real/mock boundary: Functional + Integration + Recovery；真实宿主 + SQLite v6 + 受控执行器/RPC/GitHub 替身，严禁 mock `RoleHandlers` 权限校验与幂等回执表。
- Commands: `node --test tests/mvp2-wiring.test.ts tests/host-recovery.test.ts tests/design-session.test.ts tests/codex-session.test.ts tests/web-workbench-phase-b.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: 未过 `Verifier` 前调 `orchestrator_deliver(draft: false)` 与 `orchestrator_report(state: 'ready')` 均返回 `VERIFICATION_REQUIRED`；验证通过唤醒 Builder 后顺利转正 PR 并报 `ready()`；无活跃草稿时 `executing → spec` 依然拒绝零写盘，开启 `rev-2` 草稿后可写且取消即原子还原；无 `grant` 时 `initiative-integration-branch` 拒绝零远端写；显式替换旧单不触发远端关 PR 且写出 `/handoff/prior-attempt/patch.diff`；宿主重启后修订/验证返工计数/集成分支完整恢复且零重派。
- Deferred to Verifying (independent-test): 网关、前端联调与全套真容器端到端验收在 `TASK-013`～`TASK-015` 与 `Verifying` 完成。
- Pass thresholds: 全部测试与既有 51 项回归 100% 绿灯。

## Completion Evidence

变更 diff、`api-contract-mvp2.md`、`node --test` 与全量 `npm test` 完整输出及交接报告。

## Stop Conditions

若发现异步 `Verifier` 唤醒 Builder 与现有 `supervision.reserve()` 槽位预留或人工暂停优先权产生竞态，立即暂停并升级项目发起人。

## Risks and Escalation

风险：`runtime.ts` 接线复杂度高易引入既有工单暂停/恢复或 `delivery` 回归；缓解：保持业务状态机在独立模块，全量跑 `tests/host-live-pause.test.ts`、`tests/host-recovery.test.ts` 与 `tests/delivery.test.ts`。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；呈报 `GATE-004` 冻结 `api-contract-mvp2.md`，获批后并行解锁 `TASK-013` 与 `TASK-014`。
