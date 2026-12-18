# TASK-002 · 宿主工作台只读契约、变更摘要、重试与授权预检

ID: TASK-002
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-003、FR-004、FR-005、BR-004、DR-003、IR-001、SEC-002、SEC-003、OBS-001、AC-003、AC-004、AC-005
Depends on: TASK-001
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383，从 TASK-001 交接修订续接
Branch: work/terminal-workbench
Worktree: 相邻目录 codex-orchestration-terminal-workbench，单写入者
Expected write set: src/host/chat.ts（新增聚合视图方法）、新建 src/host/changes.ts、src/host/runtime.ts（Host.command 新增五个命令分派）、新建 tests/workbench-host.test.ts
Protected files/surfaces: 既有全部命令的请求与响应字段、src/host/server.ts 鉴权与路由规则、src/host/delivery.ts 与 src/host/github.ts 行为、src/core/*、SQLite 表结构、工单工作区内容与 Git 索引
Shared contracts: 活动条目字段；新增命令 workbench-view、workbench-activity、ticket-changes、retry、grant-check 的请求与响应
Delegation level: D3
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/terminal-workbench，项目发起人
Human checkpoint: GATE-001 契约冻结评审

## Objective

在既有回环 Bearer 服务上为工作台提供聚合只读视图、增量活动、只读变更摘要、受控重试与只读授权预检，既有命令保持兼容。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `IR-001`、`DR-003`、`BR-004`、`SEC-002` 与[主计划](../../plan.md)「Data, API, Event, and Integration Work」。
- 基线观察：`Host.command()` 已有 `grant`（先 `remote.verify()`）与 `resume`（对 `blocked`/`failed` 且 `canRetry` 时调用 `retryTicket`）；`server.ts` 路由允许小写连字符命令名，请求体上限 256 KiB。`localGit()` 支持临时 `GIT_INDEX_FILE`，`Host.tree()` 示范了用临时索引包含未跟踪文件。工作区元数据位于状态目录 `tickets/{ticketKey}/workspace.json`，`host_environment` 记录目录、分支与基线提交。
- 依赖 `TASK-001` 交出的 `ActivityFeed` 只读访问与进程标识。

## Implementation Boundary

- Must change：新增 `workbench-view`、`workbench-activity`、`ticket-changes`、`retry`、`grant-check` 五个命令，字段按主计划定义；`ticket-changes` 以临时索引计算相对基线提交的 `numstat` 与 diff，预览不超过 16 KiB 并标 `truncated`，没有 Git 准备时返回 `no-git`，工作区缺失返回 `missing`；`retry` 只在未结束、最新报告为 `failed` 或 `blocked`、`canRetry` 为真且不在 `host_recovery` 时执行；`grant-check` 只读返回仓库全名、专用账号与验证结果。所有新命令输出经统一脱敏与清洗。
- May change：在 `ChatHost` 中复用 `view()` 的工单状态推导；为 `ticket-changes` 读取工作区元数据添加只读辅助函数。
- Must not change：既有命令的行为与字段、`resume` 的语义、授权位写入路径（仍只经 `grant`/`revoke`）、工作区文件、Git 索引、提交与分支；不新增 SQLite 表。

## Planned Steps

1. 在 `tests/workbench-host.test.ts` 先写用例，夹具沿用 `tests/terminal-answers.test.ts` 的 `Host` 构造方式与临时 Git 仓库。
2. 实现 `workbench-view` 与 `workbench-activity`（默认仅摘要，`detail` 取单条明细，单次至多 200 条）。
3. 实现 `src/host/changes.ts`：解析受信任工作区、临时索引、`numstat` 与有界 diff，确保运行后工作区与真实索引不变。
4. 实现 `retry` 的前置校验与拒绝原因，`grant-check` 的只读预检。
5. 运行既有命令回归，确认响应未变。

## Tests and Evals

- Commands：`node --test tests/workbench-host.test.ts`，随后 `npm test`。
- Required cases：两张工单的视图字段与 token、阶段、待答、故障正确；`afterSeq` 增量无重复无遗漏；工作区含已修改、新增未跟踪与删除文件时 `numstat` 正确，运行前后 `git status --porcelain` 与索引文件哈希一致；diff 超过 16 KiB 时截断；无 Git 与目录缺失两种状态；含测试密钥与 ANSI 的 diff 被脱敏清洗；`retry` 对 `failed` 工单成功、对运行中、已结束、`host_recovery` 中的工单分别拒绝且原因可读，Mandate 不变；`grant-check` 前后授权位不变，未配置 GitHub 时返回明确原因；`say`、`status`、`show`、`chat-view` 等既有命令响应与基线一致。
- Pass thresholds：全部用例通过，`npm test` 全绿。

## Completion Evidence

五个命令的请求与响应示例（脱敏）；测试输出；变更摘要前后工作区不变的断言证据；重试拒绝原因清单。

## Stop Conditions

需要修改既有命令字段、授权位写入路径或 SQLite 结构；变更摘要必须写入工作区或真实索引才能计算；重试需要改变 Mandate 或绕过恢复对账；需要真实 GitHub 凭据。出现以上任一情况，交发起人决定。

## Risks and Escalation

`ticket-changes` 触及 Git 信任边界，须复用 `localGit()` 的隔离环境与工作区校验；`retry` 与 `resume` 语义接近，须在交接中写明两者差异。契约在 `GATE-001` 冻结，之后的修改须经发起人重新确认。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接，附五个命令的最终契约文档段落，供 `GATE-001` 冻结及 `TASK-003` 续接。
