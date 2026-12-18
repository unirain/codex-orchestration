# TASK-001 · 宿主内存活动流、Codex 中间事件摄取与统一脱敏导出

ID: TASK-001
Status: READY FOR AGENT
Parent: FEAT-001
Requirements: FR-003、DR-001、IR-004、AI-001、SEC-004、NFR-001、NFR-003、OBS-001、AC-002、AC-008
Depends on: None
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地开发者代理（builder）+ 独立只读安全与回归审阅代理（auditor）
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-a，自基线新建
Worktree: 相邻目录 codex-orchestration-web-workbench-a（单写入者，审阅代理只读共享）
Expected write set: src/codex/session.ts、新建 src/host/activity.ts、src/host/supervision.ts（仅导出既有脱敏函数）、src/host/runtime.ts（会话创建处接入 onActivity 与生命周期信号）、新建 tests/activity.test.ts、扩展 tests/codex-session.test.ts
Protected files/surfaces: src/core/*、src/domain.ts、src/store.ts、src/effects.ts、src/executor/*、src/host/delivery.ts、src/host/github.ts、src/host/storage.ts、全部 SQLite 表结构、onEvent 既有语义、动态工具回调与重放逻辑、src/terminal/*
Shared contracts: 活动条目结构（seq、instanceId、owner、kind、status、summary、startedAt、endedAt、durationMs、detail、truncated）与 SessionOptions 新增 onActivity
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/web-workbench-a，项目发起人
Human checkpoint: GATE-001（与 TASK-002 合并评审）

## Objective

在每个单库宿主进程内建立有界内存态 `ActivityFeed`，无侵入摄取 Codex App Server 中间过程通知与宿主自身运行生命周期事件，并完成统一密钥脱敏与控制字符清洗，确保被动观测零额外模型调用且不干扰领域持久化路径。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-003`、`DR-001`、`IR-004`、`AI-001`、`SEC-004`、`NFR-003` 与[主计划](../../plan.md)。
- 基线观察：`src/codex/session.ts` 的 `notification()` 仅放行 `turn/completed`、`thread/tokenUsage/updated`、`error`，turn 确认前通知进入 `earlyEvents`（超 1024 条抛错）；`onEvent` 为同步持久化回调。`src/host/supervision.ts` 的模块私有 `redact()` 已覆盖 `SEC-004` 全部凭据模式。
- 本机 `codex-cli 0.172.0` 协议含 `item/started`、`item/completed`、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`turn/diff/updated`、`turn/plan/updated`、`item/reasoning/summaryTextDelta`，项目钉定 `0.171.0`，缺失字段须平滑忽略。

## Implementation Boundary

- Must change：`SessionOptions` 新增可选非持久化 `onActivity` 回调；活动通知使用独立有界早到队列（溢出丢弃最旧项，不触发 `earlyEvents` 抛错）；新建 `src/host/activity.ts` 实现 Provider 无关的结构化活动模型（不泄漏 Codex 专属协议字段，便于后续扩展 `dsh`/Claude/Pi，`IMP-005`），包含单调 `seq`、宿主 `instanceId`、每归属实体 50 条环形缓冲、同 item 增量合并至 4 KiB UTF-8 字符边界尾部明细并标记 `truncated`；导出 `redact()` 并统一清洗控制字符；在 `src/host/runtime.ts` 的会话打开、环境准备、恢复对账、测试启停、重试退避、故障登记处写入生命周期条目并暴露只读查询入口供 `TASK-002` 使用。
- May change：将 `redact()` 与控制字符清洗提取到共享宿主辅助模块，确保原 `supervision.ts` 脱敏结果逐字不变。
- Must not change：`onEvent` 事件集与调用时序、`earlyEvents` 对既有三类通知的处理、turn 生命周期、工具重放逻辑、任何 SQLite 表结构与既有宿主命令响应。

## Planned Steps

1. 先在 `tests/codex-session.test.ts` 新增失败用例：在 turn 确认前后注入超 1024 条活动通知及未知/缺字段通知，验证不断连、不抛错且既有完成与用量事件不变。
2. 在 `src/codex/session.ts` 新增 `onActivity` 与活动通知解析逻辑，保持与 `onEvent` 完全隔离。
3. 导出 `redact()` 并实现 `src/host/activity.ts`（支持 `main`、Ticket ID 及后续 `initiative:{id}` 归属键，50 条/实体上限、同 item 合并、4 KiB 尾部截断与控制字符清洗）。
4. 在 `src/host/runtime.ts` 接入 `onActivity` 与宿主生命周期信号写入，不产生任何数据库写入或额外 turn。
5. 编写 `tests/activity.test.ts` 验证上限、合并、截断、脱敏、清洗、重启清空与 `host_turns` 新增行数为零，再运行全量回归。

## Tests and Evals

- Commands：`node --test tests/activity.test.ts tests/codex-session.test.ts` 及 `npm test`。
- Required cases：80 条步骤仅保留最近 50 条；200 条同 item `outputDelta` 合并为单条目不挤掉其他条目且尾部明细严格截断在 4 KiB UTF-8 字符边界带 `truncated` 标记；测试用 `modelKeyEnv` 实值、`ghp_` 令牌、`Authorization` 头、凭据 URL 与 ANSI 逃逸序列全部替换为 `REDACTED` 或清除；未知/缺字段通知安全忽略；turn 确认前超 1024 条活动不断连；重建 `Host` 实例后内存活动清空而 SQLite 业务表无变更；全程 `host_turns` 零新增。
- Pass thresholds：上述全部用例与既有 `npm test` 100% 通过。

## Completion Evidence

提交修订号、改动文件清单、两条测试命令完整输出、脱敏且含截断标记的活动条目 JSON 示例，以及 `redact()` 复用不改变原行为的说明。

## Stop Conditions

需要改动 `onEvent` 语义、工具重放、SQLite 表结构或 `src/core/*`；活动通知无法在不影响既有三类通知的前提下接入；需要访问真实模型或外部网络。出现任一情况须立即暂停并交发起人决策。

## Risks and Escalation

`CodexSession` 为所有 turn 必经路径，回归风险高；以 `tests/codex-session.test.ts` 与 `tests/host-*.test.ts` 零修改全通过为硬门槛，若出现任何时序变化立即上报项目发起人。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、文件列表、测试结果、最终活动条目字段契约、偏差与风险。`TASK-002` 从该修订续接。
