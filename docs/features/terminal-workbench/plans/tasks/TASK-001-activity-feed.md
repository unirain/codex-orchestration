# TASK-001 · 宿主内存活动流与 Codex 中间事件摄取

ID: TASK-001
Status: READY FOR AGENT
Parent: FEAT-001
Requirements: FR-003、DR-001、IR-002、AI-001、SEC-003、NFR-003、AC-001、AC-005
Depends on: None
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383
Branch: work/terminal-workbench，自基线新建
Worktree: 相邻目录 codex-orchestration-terminal-workbench，单写入者
Expected write set: src/codex/session.ts、新建 src/host/activity.ts、src/host/supervision.ts（仅导出既有脱敏函数）、src/host/runtime.ts（会话创建处接入回调与生命周期信号）、新建 tests/activity.test.ts、扩展 tests/codex-session.test.ts
Protected files/surfaces: src/core/*、src/domain.ts、src/store.ts、src/executor/*、src/host/delivery.ts、src/host/github.ts、全部 SQLite 表结构、onEvent 既有语义、动态工具回调与重放逻辑、src/terminal/*
Shared contracts: 活动条目字段（见主计划「Data, API, Event, and Integration Work」）、SessionOptions 新增 onActivity
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/terminal-workbench，项目发起人
Human checkpoint: GATE-001（与 TASK-002 合并评审）

## Objective

让每个仓库宿主在内存中维护 Main 与各 Ticket 的实时活动流，来源包括 Codex App Server 中间通知与宿主自身生命周期信号，且不影响会话核心路径与领域事务。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-003`、`DR-001`、`IR-002`、`SEC-003` 与[主计划](../../plan.md) 的 `IMP-003`。
- 基线观察：`src/codex/session.ts` 的 `notification()` 只放行 3 类通知；turn 确认前的通知进入 `earlyEvents`，超过 1024 条抛错；`onEvent` 被约定为同步持久化回调，`Host.event()` 每次查询 SQLite。Main 与 Worker 会话在 `src/host/runtime.ts` 的 `open()` 中经同一处 `CodexSession.connect` 创建。
- 本机 `codex-cli 0.172.0` 协议包含 `item/started`、`item/completed`（`commandExecution`、`fileChange`、`dynamicToolCall`、`mcpToolCall`、`reasoning`、`plan`、`agentMessage` 等 item）、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`turn/diff/updated`、`turn/plan/updated`、`item/reasoning/summaryTextDelta`。项目 Main 钉 `0.171.0`，字段可能缺失。
- `src/host/supervision.ts` 中模块私有的 `redact()` 覆盖规格 `SEC-003` 列出的全部模式。

## Implementation Boundary

- Must change：`SessionOptions` 新增可选 `onActivity`；活动通知解析为结构化条目后只经 `onActivity` 交出，不经 `onEvent`；新建 `ActivityFeed`（每归属 50 条环形缓冲、同 item 增量合并进 4 KiB 尾部明细并标 `truncated`、单调 `seq`、进程标识）；写入前统一脱敏与控制字符清洗；宿主在环境准备、恢复对账、测试启动与结束、重试退避、故障登记处写入生命周期条目。
- May change：将 `redact()` 导出或移到可共享的模块位置，脱敏结果须逐字不变；在 `Host` 上增加只读访问 `ActivityFeed` 的方法供 `TASK-002` 使用。
- Must not change：`onEvent` 事件集合与时序、`earlyEvents` 对既有三类通知的处理、turn 启动、中断、恢复与工具重放行为；不新增 SQLite 表或写入；不改变任何既有命令响应。

## Planned Steps

1. 先写失败用例：在 `tests/codex-session.test.ts` 的可控传输夹具中，于 turn 确认前后发送超过 1024 条活动通知与未知通知，断言会话不断开、不抛错、既有完成与用量事件不变。
2. 在会话层解析活动通知；turn 确认前的活动通知使用独立的有界队列（溢出丢弃最旧项），确认后按 `turnId` 归属交出；字段缺失或类型未知时忽略。
3. 新建 `ActivityFeed`：按归属维护环形缓冲，`item/started` 建条目，增量与 `item/completed` 更新同一条目，`turn/diff/updated` 与 `item/fileChange/patchUpdated` 只记录文件路径与计数摘要。
4. 在 `open()` 的 `CodexSession.connect` 处接入 `onActivity`，在既有生命周期调用点追加条目；全部写入经脱敏与清洗。
5. 在 `tests/activity.test.ts` 覆盖上限、合并、截断、脱敏、ANSI 清洗、重启清空，以及全过程 `host_turns` 新增行数为零。

## Tests and Evals

- Commands：`node --test tests/activity.test.ts tests/codex-session.test.ts`，随后 `npm test`。
- Required cases：80 条步骤只保留最近 50 条；单条增量累计超过 4 KiB 时保留尾部且 `truncated` 为真并落在 UTF-8 字符边界；200 条 `outputDelta` 合并为单条目而不挤掉其他条目；测试用 `modelKeyEnv` 值、`ghp_` 令牌、`Authorization` 头与 ANSI 清屏和 OSC 标题序列全部被替换或移除；未知通知与缺字段通知被忽略；turn 确认前超过 1024 条活动通知不断开会话；新建 `Host` 实例后活动流为空而 SQLite 业务记录不变；无新增 `host_turns` 行。
- Pass thresholds：上述用例全部通过；`npm test` 全绿；既有测试无修改即可通过。

## Completion Evidence

改动文件清单与提交修订；两条测试命令的完整输出；一段脱敏后的活动条目 JSON 示例（含截断条目）；说明 `redact()` 导出方式且脱敏结果未变。

## Stop Conditions

需要修改 `onEvent` 语义、turn 生命周期、工具重放或 SQLite 结构；活动通知无法在不改变既有三类通知处理的前提下接入；需要持久化活动数据；发现真实凭据或需要访问外部网络与真实模型。出现以上任一情况，保留失败证据并交发起人决定。

## Risks and Escalation

会话层是所有 turn 的必经路径，回归影响面大。以既有 `tests/codex-session.test.ts`、`tests/host-*.test.ts` 全量通过为底线；若脱敏函数抽取导致任何既有测试输出变化，停止并上报发起人。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、改动文件、测试命令与结果、活动条目字段最终定义、偏差与遗留风险。`TASK-002` 从该修订续接。
