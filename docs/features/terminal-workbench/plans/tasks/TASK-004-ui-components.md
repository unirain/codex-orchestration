# TASK-004 · 全屏响应式组件、Markdown、折叠、补全与按键表

ID: TASK-004
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001、FR-003、FR-004、FR-006、NFR-001、NFR-002、SEC-003、AC-001、AC-006
Depends on: TASK-003
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383，从 TASK-003 交接修订续接
Branch: work/terminal-workbench
Worktree: 相邻目录 codex-orchestration-terminal-workbench，单写入者
Expected write set: 新建 src/terminal/workbench/ 下的 layout.ts、sidebar.ts、header.ts、activity.ts、messages.ts、ticket.ts、confirm.ts、commands.ts、keys.ts、theme.ts，新建 tests/workbench-ui.test.ts
Protected files/surfaces: src/terminal/chat.ts、src/terminal/message.ts、src/terminal/presentation.ts（只读复用）、src/terminal/repos.ts 接口、全部宿主代码、package.json 与锁文件
Shared contracts: GATE-001 冻结的宿主命令契约；TASK-003 交出的 RepoPool 状态快照结构
Delegation level: D3
Monitoring level: M1
Supervision units: 1
Overnight-safe: No
Integration target/owner: work/terminal-workbench，项目发起人
Human checkpoint: None

## Objective

交付与数据源解耦、可在内存中渲染测试的工作台组件集合。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-001`、`FR-006`、`NFR-002` 与[主计划](../../plan.md)「UI and Experience Work」、`IMP-002`。
- 基线观察：`@earendil-works/pi-tui@1.6.0` 导出 `HStack`、`VStack`、`ScrollView`、`Markdown`、`Loader`、`Editor`、`SelectList`、`CombinedAutocompleteProvider`、`matchesKey`、`visibleWidth`、`truncateToWidth`；`Terminal` 是可内存实现的接口；`presentation.ts` 提供 `clean`、`title`、`stateName`。

## Implementation Boundary

- Must change：响应式布局在 100 列及以上显示左右两栏、以下折叠左栏；侧栏显示仓库状态与运行、待答、异常徽标及当前仓库工单列表；顶栏显示仓库全名、授权状态、槽位与连接；活动块默认单行摘要、可展开明细；消息用 `Markdown` 渲染；工单聚焦视图组件按主计划字段排布并对不可用操作显示原因；确认弹层展示仓库全名与专用账号；`/` 命令补全集合按主计划；按键表实现 `IMP-002`；所有外部文本渲染前经 `clean`。
- May change：内部组件拆分与命名；主题色。
- Must not change：既有终端模块；依赖清单；任何网络或宿主调用（组件只接收数据与回调）。

## Planned Steps

1. 先写 `tests/workbench-ui.test.ts`，以组件 `render(width)` 与内存 `Terminal` 断言输出。
2. 实现布局、侧栏、顶栏、活动块与消息组件。
3. 实现工单聚焦、确认弹层、命令补全与按键表。
4. 校验 80 与 120 列下无行超宽、徽标与提示可见。

## Tests and Evals

- Commands：`node --test tests/workbench-ui.test.ts`，随后 `npm test`。
- Required cases：120 列双栏、80 列折叠且 `Ctrl+O` 回调触发；每一渲染行 `visibleWidth` 不超过宽度；活动块折叠与展开状态切换；含 ANSI 清屏与 OSC 序列的消息渲染后不含这些序列；Markdown 代码块保留缩进；中文宽字符截断不破坏字符；补全输入 `/re` 列出 `/reply`、`/resume`、`/retry`、`/revoke`、`/repo`；确认弹层取消与确认分别回调；工单视图对已结束工单禁用暂停、继续与重试并显示原因；按键表不绑定 `Ctrl+B`。
- Pass thresholds：全部用例通过，`npm test` 全绿。

## Completion Evidence

测试输出；80 列与 120 列渲染快照文本（去色）；组件接口说明。

## Stop Conditions

需要新增依赖或升级 `pi-tui`；组件必须直接访问宿主或连接池才能实现；`TuiAltScreen` 所需能力无法在内存 `Terminal` 中验证且没有替代方案。出现以上任一情况，交发起人决定。

## Risks and Escalation

若部分渲染行为依赖真实终端，记录无法内存验证的断言并移交 `TASK-006` 的 PTY 用例覆盖。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接，附组件接口与渲染快照，供 `TASK-005` 总装。
