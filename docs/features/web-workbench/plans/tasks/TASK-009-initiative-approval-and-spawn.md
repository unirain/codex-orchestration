# TASK-009 · 宿主 Phase B 审批哈希、Plan 派生工单、追溯与 API 契约冻结

ID: TASK-009
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-010、BR-006、BR-007、BR-008、DR-005、IR-002、SEC-006、AI-003、OBS-002、AC-007
Depends on: TASK-008
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地开发者代理（builder）+ 独立只读安全与回归审阅代理（auditor）
Agent collaboration pattern: Contract-first
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-b，自 TASK-008 提交续接
Worktree: 相邻目录 codex-orchestration-web-workbench-b（单写入者，审阅代理只读共享）
Expected write set: src/host/initiatives.ts（审批与派生编排）、src/host/chat.ts（workbench-view 补充主题与追溯字段）、src/host/runtime.ts（新增 6 个 Phase B 命令与 trace 扩展）、新建 docs/features/web-workbench/api-contract-b.md（冻结 Phase B /api/v1 REST 与 SSE 扩展契约供并行前后端消费）、新建 tests/initiative-approval.test.ts
Protected files/surfaces: src/core/*（不绕过 Engine 授权规则）、src/store.ts、src/executor/*、src/host/delivery.ts、src/host/github.ts、既有命令请求响应兼容、src/web/*、web/*
Shared contracts: Phase B 单库宿主 6 个扩展命令（initiatives-list、initiative-show、initiative-message、initiative-approve、initiative-spawn、initiative-archive）、双向追溯结构以及 Phase B 同源 /api/v1 REST 与 SSE 扩展契约（docs/features/web-workbench/api-contract-b.md）
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人
Human checkpoint: GATE-003（Phase B 宿主安全、SQLite 升级与 /api/v1 Phase B 共享契约冻结，放行 PG-PHASE-B-APP 双轨并行）

## Objective

在单库宿主实现 Phase B 全部 6 个主题与审批派生命令，确保文档审批严格绑定 SHA-256 内容哈希、修改文档后自动失效、批准 `plan.md` 先输出待派生工单预览清单、仅经用户最终确认后以显式人类请求经 Engine 事务幂等创建 1～N 张独立编码 Ticket，并在 `workbench-view` 与 `/trace` 中打通全链路双向追溯；同时产出冻结的 `docs/features/web-workbench/api-contract-b.md` 供 `GATE-003` 后前后端并行开发。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-010`、`BR-006`～`BR-008`、`IR-002`、`SEC-006`、`AI-003`、`OBS-002`、`AC-007` 与[主计划](../../plan.md) 的 `DEC-003`、`IMP-001`。
- 依赖 `TASK-006`（`host_initiative*` 表）、`TASK-007`（受控文档读取与 `computeDocSha256`）和 `TASK-008`（`design` 会话与 `initiative` 调度）。
- 既有授权机制观察：所有编码 `Ticket` 必须经 `Engine` 按 `explicit` 强度创建并生成不可变 `Mandate`，不可绕过 `Engine` 直接向 `domain_ticket` 写表。

## Implementation Boundary

- Must change：
  - 在 `src/host/initiatives.ts` 与 `src/host/runtime.ts` 实现 6 个命令：
    - `initiatives-list`：返回全部主题的 `id`/`title`/`slug`/`stage`/`updatedAt`/`archivedAt`、受控文档数量、待审批标记与关联 Ticket 计数；
    - `initiative-show`：返回单个主题详情、受控目录下全部 Markdown 文档清单与脱敏只读内容、每份文档当前 SHA-256 与最新审批记录（标明 `valid` / `stale` / `unapproved`）以及关联工单实时状态；
    - `initiative-message`：带幂等键在主题面板直接向指定未归档 Initiative 续接消息并入探索队列；
    - `initiative-approve`：校验 `repo`、主题未归档、文档相对路径合法及入参 `sha256` 与当前磁盘文档一致后落库审批；当文档为 `plan.md` 时同步提取结构化待派生编码工单预览清单（支持解析标准 Markdown 任务/标题项并允许前端勾选微调，零模型调用）；
    - `initiative-spawn`：带稳定幂等键 `id`、主题标识、`approvalId` 与经用户确认后的工单条目列表（每条含 `title` 与 `scope`）；强校验 `approvalId` 对应 `plan.md` 当前磁盘哈希仍一致（若文档已被改写则拒绝并提示重新审批），校验通过后为每条已勾选任务构造带稳定 `triggerId` 的显式人类 `terminalTrigger` 并经 `Engine` 事务创建独立 `Ticket` 与 `Mandate`（不触发多余 LLM Eval，显式人批即授权），同步写入 `host_initiative_tickets` 双向关联并将主题阶段更新为 `executing`；同幂等键重复调用返原回执不重复建单；
    - `initiative-archive`：归档主题，严格不修改或终止已派生执行中的任何编码 Ticket；
  - 扩展 `workbench-view` 与 `trace` 返回 `initiative` 关联信息（`initiativeId`、`slug`、`approvalId`、`docSha256`）实现「Initiative ↔ 审批文档 ↔ Ticket ↔ 测试与 PR」双向追溯；
  - 新建 `docs/features/web-workbench/api-contract-b.md`：精确冻结 Phase B `/api/v1/repos/:repoKey/initiatives...` REST 端点、SSE 主题与文档事件格式、`legacy` 宿主能力标记及错误码，作为 `GATE-003` 后 `TASK-010`（Gateway）与 `TASK-011`（Web SPA）并行开发的唯一契约基线。
- May change：如 `Engine` 需一个受校验的显式人工直批建单入口（与既有 `decide(accept)` 共享全部 Policy Gate 与不可变 Mandate 事务逻辑），须保持既有 `decide()`、`receive()` 与全部核心测试零变化，并在交接中说明。
- Must not change：既有 `domain_*` 表结构、既有编码工单的 Mandate 不可变性、槽位与容器隔离规则、既有命令兼容字段。

## Planned Steps

1. 实现 `initiatives-list`、`initiative-show`（含实时 SHA-256 比对判断审批有效/过期）与 `initiative-archive`。
2. 实现 `initiative-message` 与 `initiative-approve`（含确定性 `plan.md` 待派生工单清单提取，保证零额外模型调用）。
3. 实现 `initiative-spawn`（哈希防篡改复核、幂等回执、经 `Engine` 显式建单落 `Mandate` 与 `Ticket`、写 `host_initiative_tickets` 双向关联）并接入 `workbench-view` 与 `trace`。
4. 沉淀 `docs/features/web-workbench/api-contract-b.md`，逐接口给出请求/响应与 SSE 主题事件载荷示例，确保前后端并行零歧义。
5. 编写 `tests/initiative-approval.test.ts` 覆盖未批准阻止派生、改文档后审批自动过期阻止派生、确认微调后一次派生 2 张独立编码 Ticket、相同幂等键重试不重复建单、异载荷拒绝、归档不影响运行中 Ticket 及 `/trace` 双向追溯，运行全量 `npm test`。

## Tests and Evals

- Commands：`node --test tests/initiative-approval.test.ts` 及 `npm test`。
- Required cases：未批准 `plan.md` 调用 `initiative-spawn` 拒绝；批准后改写 `plan.md` 任意字符导致哈希不匹配、原 `approvalId` 自动标 `stale` 且 `initiative-spawn` 被拒；重新批准后确认勾选 2 张工单成功经 Engine 创建 2 张独立 `Ticket` 与各自 `Mandate`；重复提交同幂等键返回原工单集合不重复建单；归档主题后已派生工单继续正常运行；`trace` 完整返回 `Initiative ID`、审批哈希、Mandate 与 Ticket 关联；`initiatives-list`/`show`/`approve` 全程产生零新增模型 turn。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、6 个 Phase B 命令脱敏请求/响应示例、冻结后的 `api-contract-b.md`、完整测试输出以及 `/trace` 双向追溯样例。

## Stop Conditions

经 Engine 事务派生工单需要绕过 Policy Gate 或破坏 `BR-004`/`BR-006` 领域不变量；`plan.md` 解析提取不得不引入隐藏模型调用；既有 `tests/accept.test.ts` 或 `tests/routing.test.ts` 回归失败。出现任一情况暂停并上报发起人。

## Risks and Escalation

本任务把关「规划 → 授权编码」最高风险门禁（`DEC-003`、`SEC-006`、`AI-003`），设 `D2/M2` 与 3 监督单位；完成后须经只读安全审阅代理核查并通过 `GATE-003` 全部宿主安全与契约冻结检查才并行解锁 `TASK-010` 与 `TASK-011`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接并进入 `GATE-003` 评审；冻结 Phase B 宿主契约与 `api-contract-b.md` 后并行解锁 `TASK-010` 与 `TASK-011`（`PG-PHASE-B-APP`）。
