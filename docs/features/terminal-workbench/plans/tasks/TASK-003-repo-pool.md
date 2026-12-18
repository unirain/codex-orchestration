# TASK-003 · 多仓库受信任发现、后台拉起抽取与连接池

ID: TASK-003
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-002、BR-001、BR-003、DR-002、IR-001、IR-003、SEC-001、SEC-004、AC-002、AC-007
Depends on: TASK-002
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383，从 TASK-002 交接修订续接且须已通过 GATE-001
Branch: work/terminal-workbench
Worktree: 相邻目录 codex-orchestration-terminal-workbench，单写入者
Expected write set: src/host/config.ts（新增 discoverBindings）、新建 src/host/launch.ts、新建 src/terminal/repos.ts、src/cli.ts（仅把内联拉起逻辑替换为调用 launch.ts，行为不变）、新建 tests/workbench-repos.test.ts
Protected files/surfaces: loadConfig 既有校验与报错文本、instanceDir 计算、src/host/server.ts、src/terminal/chat.ts、src/terminal/cursor.ts 的存储格式、非 chat 子命令的配置语义、宿主新增命令契约（GATE-001 已冻结）
Shared contracts: GATE-001 冻结的宿主命令契约；RepoPool 对 TASK-004 和 TASK-005 暴露的状态快照与请求接口
Delegation level: D3
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/terminal-workbench，项目发起人
Human checkpoint: 若需放宽任何文件权限检查，立即交发起人决定

## Objective

客户端能安全发现多个仓库绑定，并为每个仓库维护独立连接、状态与轮询，按需拉起后台，单库故障与旧宿主不影响他库。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `DR-002`、`BR-003`、`IR-003`、`SEC-004` 与[主计划](../../plan.md) 的 `IMP-002`、`IMP-004`。
- 基线观察：`loadConfig()` 用 `lstatSync` 检查属主与组写、全局写；`cli.ts` 在分派前对所有动作执行 `loadConfig`，并内联了「连接已有实例，否则 spawn `daemon` 并轮询最多 150 次」的逻辑；`connect()` 校验 `instance.json` 权限与仓库名；`viewCursor()` 按视图与 stream 隔离已读位置。

## Implementation Boundary

- Must change：`discoverBindings(path)` 支持默认 `binding.json` 加同目录 `repos/*.json`（文件名排序）以及 `--config`/`ORCH_CONFIG` 指定的文件或目录；目录本身须属当前用户且无组写与全局写；每个文件复用 `loadConfig` 检查；同一 `repository` 出现多次时全部拒绝并返回告警；返回 `{file, config}` 列表与告警列表。`launch.ts` 提供连接或拉起后台的函数，`cli.ts` 改为调用它且行为逐字一致。`RepoPool` 为每仓库维护 `stopped`、`starting`、`connected`、`legacy`、`error` 状态，启动时并行探测，只自动拉起默认选中仓库，显式激活时再拉起其余仓库；活跃库 400 ms、其余已连接库 2000 ms 轮询；遇到 `Unknown command` 或 `Unknown operation` 判为 `legacy`；请求附带并只发往该仓库端点。
- May change：为连接池增加可注入的时钟与请求函数以便测试。
- Must not change：非 `chat` 子命令仍只接受单个绑定文件；`loadConfig` 的检查与报错；已读游标文件格式；任何宿主代码。

## Planned Steps

1. 先写 `tests/workbench-repos.test.ts`：临时配置根下构造合法、权限过宽、符号链接、重复仓库与空目录等组合。
2. 实现 `discoverBindings` 与默认选中规则（`IMP-004`）。
3. 抽出 `launch.ts` 并让 `cli.ts` 调用，跑既有 `tests/host-server.test.ts`、`tests/terminal-pty.test.ts` 确认行为不变。
4. 实现 `RepoPool` 状态机与轮询节奏，用两个真实 `serve()` 夹具宿主加一个模拟旧宿主验证隔离与降级。

## Tests and Evals

- Commands：`node --test tests/workbench-repos.test.ts`，随后 `npm test`。
- Required cases：默认路径与 `--config` 文件、目录三种入口；权限过宽文件与符号链接被拒并出现在告警；重复 `repository` 两份都被拒；目录权限过宽整体拒绝；默认选中规则三种分支；只有默认仓库被拉起，其余保持 `stopped`；显式激活后拉起；一个宿主停止后该库进入 `error` 而另一库轮询节奏不变；旧宿主进入 `legacy`；向 A 发送的请求从未到达 B 的端点；可控时钟下活跃与非活跃轮询间隔分别为 400 ms 与 2000 ms。
- Pass thresholds：全部用例通过，`npm test` 全绿，既有 CLI 与 PTY 测试无改动通过。

## Completion Evidence

测试输出；`discoverBindings` 告警示例；`cli.ts` 抽取前后行为一致的回归证据；连接池状态迁移记录示例。

## Stop Conditions

需要放宽任何权限检查、改变 `instanceDir` 或已读游标格式、修改宿主代码或冻结契约、让非 `chat` 子命令接受目录。出现以上任一情况，交发起人决定。

## Risks and Escalation

配置发现扩大了信任输入面，`SEC-004` 用例必须覆盖符号链接与目录权限；`cli.ts` 抽取可能改变启动失败报错文本，须与基线逐字比对。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接，附 `RepoPool` 对外接口说明，供 `TASK-004`、`TASK-005` 续接。
