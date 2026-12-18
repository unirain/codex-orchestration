# TASK-008 · Main 轻问答/主题路由与独立零 Shell Design 会话接入

ID: TASK-008
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-006、FR-007、FR-008、FR-009、BR-002、BR-005、BR-006、IR-004、IR-005、AI-002、AI-003、AI-004、AI-005、SEC-003、NFR-003、OBS-001、AC-005、AC-006、AC-009
Depends on: TASK-006, TASK-007
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: 项目发起人
Agent role/runtime: 本地宿主编排代理（builder）+ 独立只读安全与回归审阅代理（auditor）
Agent collaboration pattern: Sequential high-risk
Agent execution size: Large
Expected agent cycles: 3–5 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-b，由协调者合入 work/web-workbench-b-storage 与 work/web-workbench-b-fs 后续接
Worktree: 相邻目录 codex-orchestration-web-workbench-b（单写入者合流集成，清理临时子工作树）
Expected write set: src/codex/tools.ts、src/codex/session.ts、src/domain.ts、src/host/tools.ts、src/host/supervision.ts（扩展 design 角色用量）、src/host/runtime.ts（独立 designTransport、design 5 工具调度、2 并发探索队列、崩溃恢复与 role-model design）、新建 tests/main-reply-and-initiative.test.ts、新建 tests/design-session.test.ts
Protected files/surfaces: src/core/*（不改 Ticket Mandate 与 Eval 串行不变量）、src/executor/*（不改容器隔离）、src/host/delivery.ts、src/host/github.ts、src/web/*、web/*、src/terminal/*
Shared contracts: Main 扩展路由动作（reply、initiative）、Design 角色 5 个动态工具与独立零 Shell designTransport 生命周期
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人
Human checkpoint: GATE-003（与 TASK-006、TASK-007、TASK-009 合并评审）

## Objective

在合流 `TASK-006`（SQLite v4 存储）与 `TASK-007`（受控文件引擎）后的 `work/web-workbench-b` 上，扩展 Main 路由器支持 `reply`（轻问答直接回复，零建单零容器）与 `initiative`（创建或续接探索主题，保持 Main 零源码读取权），并基于独立的零 Shell Codex App Server 进程（`designTransport`，`IMP-003`）接入 `design` 角色会话、5 个宿主硬校验动态工具、单库最多 2 并发探索队列、`role-model design` 模型配置及崩溃恢复对账。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-007`～`FR-009`、`BR-002`、`BR-005`、`BR-006`、`IR-005`、`AI-002`～`AI-005`、`SEC-003`、`AC-005`、`AC-006`、`AC-009` 与[主计划](../../plan.md) 的 `DEC-002`、`IMP-003`、`IMP-005`。
- 基线观察：`src/codex/main-transport.ts` 的 `openMainTransport()` 已实现仅含模型凭据、无 GitHub 凭据的私有目录零 Shell 进程拉起；`src/codex/session.ts` 的 `openThread()` 对 `main` 角色关闭全部内置工具并仅注册 `dynamicTools`；`src/host/tools.ts` 的 `RoleHandlers` 已通过 `tool_receipts` 实现按 `threadId + turnId + callId` 的持久化幂等回执。
- 依赖 `TASK-006`（`host_initiative*` 表与状态机）与 `TASK-007`（`src/host/initiative-fs.ts`）均已通过单测与审阅并由协调者合流至 `work/web-workbench-b`。

## Implementation Boundary

- Must change：
  - `src/codex/tools.ts`：将 `Role` 扩展为 `main | design | worker`；Main 的 `orchestrator_route` 新增 `reply`（字段 `replyText`）与 `initiative`（字段 `mode: 'create' | 'continue'`、`initiativeId`、`title`、`slug`）；为 `design` 注册 5 个动态工具（`initiative_list_files`、`initiative_read_file`、`initiative_search`、`initiative_write_doc`、`initiative_reply`）；
  - `src/codex/session.ts`：允许 `design` 角色复用与 `main` 同等的 `0.171.0` 版本校验、`sandbox: 'read-only'` 与关闭全部内置工具配置（禁 shell/exec/network/code_mode），并走 `onActivity` 实时活动流；
  - `src/domain.ts` 与 `src/host/tools.ts`：在 `Domain` 增加直接回复投递辅助（与 `clarify` 同类，经单事务结束 Eval 并发送 `kind: 'reply'` 消息进入对话流）；更新 `MAIN_INSTRUCTIONS` 明确轻问答走 `reply`、开放探索走 `initiative`、明确编码任务走 `accept`、归属模糊走 `clarify`，且继续禁止 Main 读源码；在 `orchestrator_read` 中向 Main 提供当前库活跃 Initiative 的 `id`/`title`/`slug`/`stage` 摘要；新增 `DESIGN_INSTRUCTIONS` 与 `RoleHandlers` 对 `design` 5 个工具的处理（调用 `initiative-fs.ts` 并写 `tool_receipts` 幂等回执，越界拦截同步写 `host_faults` 与活动流告警）；
  - `src/host/runtime.ts` 与 `src/host/supervision.ts`：独立维护 `designTransport`（私有 `design-service/` 与 `design-cwd/`，`IMP-003`），严禁注入 GitHub 凭据；实现单库最多 2 个同时活跃探索 turn 的独立队列（不占编码 Worker 3+1 容器槽位，同一 Initiative 内严格串行）；支持 `role-model design`（未配置时回落 `mainModel` 或默认模型）与 `design` 累计 token 统计；宿主初始化与重启恢复时对账未完成的 `host_initiative_turns`（与既有 `reattach`/`recovery` 思路一致，不重放已完成 `tool_receipts` 的写文档回调）；宿主停机时干净中断并关闭 `designTransport`。
- May change：抽象 `openMainTransport` 的目录参数校验以便 `mainTransport` 与 `designTransport` 复用同一安全启动器；保持 `src/codex/` 会话与工具回调出口为 Provider 无关薄接口（`IMP-005`），便于后续 Phase C 扩展 `dsh`/Claude/Pi 而不影响上层调度与 Web 层。
- Must not change：Main 零源码读取边界、编码 Worker 容器与 3+1 槽位规则、`src/core/*` 既有 Mandate 与 Subscription 语义、既有 `main`/`worker` 动态工具参数契约。

## Planned Steps

1. 扩展 `src/codex/tools.ts` 与 `src/codex/session.ts` 支持 `design` 零 Shell 角色与 5 个动态工具，以及 Main 的 `reply`/`initiative` 动作。
2. 在 `src/domain.ts` 与 `src/host/tools.ts` 实现 Main `reply` 直接答复、Main `initiative` 路由与 `design` 5 个工具回调（含 `tool_receipts` 幂等与越界审计）。
3. 在 `src/host/runtime.ts` 与 `src/host/supervision.ts` 接入独立 `designTransport`、单库 2 并发探索调度队列、`role-model design`、token 统计与宿主重启恢复对账。
4. 编写 `tests/main-reply-and-initiative.test.ts` 与 `tests/design-session.test.ts`（使用可控 App Server 夹具），覆盖轻问答零建单、开放话题与快速路径插单并行不串线、多主题歧义澄清、2 并发探索排队且不占编码槽位、源码提示词注入诱导越界写/读 `.env` 100% 拦截、重启恢复不重复写文档、以及 `designTransport` 进程环境零 GitHub 凭据；运行全量 `npm test`。

## Tests and Evals

- Commands：`node --test tests/main-reply-and-initiative.test.ts tests/design-session.test.ts tests/codex-session.test.ts` 及 `npm test`。
- Required cases：轻问答触发 `reply` 后零新建 Ticket、零新建 Initiative、零容器启动；开放话题建 Initiative 走 `design`，同时插单明确 Bug 独立建编码 Ticket 不串线；第 3 个并发探索 turn 排队而不挤占编码 3+1 槽位；`design` 收到注入诱导试图写源码/读 `.env` 被硬拦截并记入异常与活动流；`tool_receipts` 幂等重放防止重启后重复写入；`designTransport` 环境变量核查无 GitHub 凭据；`role-model design` 仅作用于新建探索会话。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、新增与修改文件清单、可控夹具路由与安全测试完整输出、`designTransport` 进程环境变量审计断言结果。

## Stop Conditions

`CodexSession` 增加 `design` 角色导致既有 `main` 或 `worker` 会话测试回归；无法在不放开内置工具的前提下完成探索读取与写文档；需要修改 `src/core/*` 破坏既有 Eval 串行模型。出现任一情况停止并交发起人决策。

## Risks and Escalation

本任务直接触及核心调度器 `runtime.ts` 与 AI 安全隔离（`D2/M2`、4 监督单位）；若发现 `host_turns` 与 `host_initiative_turns` 在恢复或停机阶段存在竞态，立即暂停并汇报发起人。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、工具契约、双零 Shell 传输隔离验证结果与遗留风险。`TASK-009` 从该修订续接。
