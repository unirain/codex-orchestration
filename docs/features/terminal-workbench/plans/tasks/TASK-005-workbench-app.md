# TASK-005 · 工作台总装、工单聚焦闭环操作、授权确认与回退开关

ID: TASK-005
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001、FR-003、FR-004、FR-005、FR-006、FR-007、BR-001、BR-002、BR-004、AI-001、AI-002、SEC-001、SEC-002、NFR-001、NFR-003、OBS-001、AC-001、AC-002、AC-003、AC-004、AC-006、AC-007
Depends on: TASK-004
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Large
Expected agent cycles: 3–5 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383，从 TASK-004 交接修订续接
Branch: work/terminal-workbench
Worktree: 相邻目录 codex-orchestration-terminal-workbench，单写入者
Expected write set: 新建 src/terminal/workbench/app.ts 及其总装辅助文件、src/cli.ts（chat 入口与回退开关、目录型 --config 仅用于 chat）、新建 tests/workbench-app.test.ts
Protected files/surfaces: src/terminal/chat.ts（回退入口保持原样）、宿主代码与冻结契约、src/host/config.ts 与 src/terminal/repos.ts 接口、非 chat 子命令的输出与退出码、SQLite 表结构
Shared contracts: GATE-001 冻结的宿主命令契约；RepoPool 接口；TASK-004 组件接口
Delegation level: D3
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/terminal-workbench，项目发起人
Human checkpoint: GATE-002 本地集成走读

## Objective

把连接池、组件与宿主操作组装成可用的全屏工作台，并让 `chat` 默认进入工作台、可一键回退原界面。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-001`～`FR-007`、`BR-001`、`BR-002`、`AI-002`、`SEC-002` 与[主计划](../../plan.md) 的 `IMP-002`、`IMP-004`。
- 基线观察：`src/terminal/chat.ts` 已实现单仓库的定向答复、发送未确认对账（`submission`）、过期问题保护与 `/history`；这些行为须在工作台中逐项等价保留，可读取其实现作为参照但不得修改它。`cli.ts` 在 TTY 下调用 `terminalChat`。

## Implementation Boundary

- Must change：`TuiAltScreen` 应用：焦点在侧栏、主区与输入区之间切换；每个仓库独立的普通草稿与定向答复草稿及光标，切库、切视图、实时更新与窗口变化时保持；普通输入只发往当前仓库的 `say`；定向答复沿用 `answer` 与 `submission` 对账；工单聚焦视图接 `ticket-changes`、`show` 与活动明细；操作接 `pause`、`resume`、`retry`、`clear-excerpts`、`role-model`、`revoke`；`grant` 先 `grant-check` 再确认弹层再 `grant`；所有操作完成后刷新该仓库快照并显示宿主返回的真实状态；退出时恢复终端并保持后台运行。`cli.ts`：TTY 下 `chat` 默认进入工作台，`ORCH_UI=classic` 或 `chat --classic` 进入原 `terminalChat`；`chat` 允许目录型 `--config`，其余子命令保持原单文件语义；非 TTY 的 `chat` 行为不变。
- May change：总装层内部结构与渲染节流策略。
- Must not change：`src/terminal/chat.ts`；宿主代码；非 `chat` 子命令的 TTY 可读输出、管道 JSON 与退出码。

## Planned Steps

1. 先写 `tests/workbench-app.test.ts`：内存 `Terminal` 驱动应用，两个 `serve()` 夹具宿主加一个模拟旧宿主。
2. 组装布局、连接池与输入，完成跨库草稿保持。
3. 接入工单聚焦与各项操作，`grant` 走预检与确认。
4. 接入 `cli.ts` 入口与回退开关，跑既有 CLI 与 PTY 测试确认非 `chat` 行为不变。
5. 记录浏览、切换、展开期间 `host_turns` 行数不变。

## Tests and Evals

- Commands：`node --test tests/workbench-app.test.ts`，随后 `npm test`。
- Required cases：在仓库 A 编辑含中文与换行的草稿，切到 B 发送后切回，A 草稿与光标一致；仅有一条待答问题时普通输入仍走 `say`；定向答复「回复并继续」与人工暂停下「仅保存答复」两种回执；发送时断开连接显示未确认并以原标识对账成功；对 `failed` 工单重试成功、对 `host_recovery` 中工单显示拒绝原因；`grant` 取消后授权位不变、确认后 A 已授权而 B 未授权；`revoke` 立即生效；旧宿主仓库显示兼容模式且新操作禁用；B 宿主停止时 A 操作不受影响；浏览、切换、展开期间 `host_turns` 新增为零；`ORCH_UI=classic` 进入原界面；退出后夹具宿主仍在运行。
- Pass thresholds：全部用例通过，`npm test` 全绿，`tests/terminal-pty.test.ts` 在回退入口下无改动通过。

## Completion Evidence

测试输出；`GATE-002` 演示脚本与观察记录；回退开关验证；`host_turns` 行数前后对比。

## Stop Conditions

需要修改宿主代码或冻结契约；需要改变非 `chat` 子命令的输出或退出码；无法在不修改 `src/terminal/chat.ts` 的前提下提供回退；发现跨仓库请求泄漏。出现以上任一情况，交发起人决定。

## Risks and Escalation

总装是集成风险最高的环节，监督级别为 M2：草稿保持、授权确认与跨库隔离三处须在 `GATE-002` 演示中逐项走读。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接，附 `GATE-002` 演示步骤与已知限制，供 `TASK-006` 续接。
