# Feature Execution Plan: 多仓库实时可见的 Harness 终端工作台

ID: FEAT-001
Type: Feature
Status: READY FOR HUMAN REVIEW
Version: 0.1
Parent epic/enabler: 不适用，独立特性；父规格为项目规格 v0.46 与终端对话改进规格 v0.3
Requirements: FR-001～FR-007、BR-001～BR-004、DR-001～DR-003、IR-001～IR-003、AI-001～AI-002、SEC-001～SEC-004、NFR-001～NFR-003、OBS-001、AC-001～AC-007
Depends on: None
Owner: 项目发起人
Integration owner: 项目发起人
Specification: [已批准规格](spec.md#human-approval)
Specification version: 0.1
Repository: unirain/codex-orchestration（本地工作区 /Users/lim/workspace/code/unirain/codex-orchestration）
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383

> 本计划中的 `TASK-001`～`TASK-006` 与 `GATE-001`～`GATE-003` 编号仅在本特性规划根 `docs/features/terminal-workbench/` 内有效，与 `docs/project/plans/` 中的同名编号无关。

## Outcome and Scope

- **结果**：交互式 `chat` 在 TTY 下默认进入全屏多仓库工作台：实时摘要优先的过程可见性、多仓库按需启动与显式切换、工单聚焦与闭环操作、现代 TUI 阅读与输入体验（规格 `FR-001`～`FR-007`）。
- **非目标**（继承已批准意图与规格）：Web UI、跨仓库自动自然语言路由、过程明细持久化归档、逐条 shell 审批、终端内代码编辑。
- **保留行为**：单仓库路由与定向答复语义、草稿与光标保护、退出后后台继续、管道 CLI JSON 与退出码、零额外模型调用、跨库隔离与脱敏；原主屏 `chat` 保留为 `ORCH_UI=classic` 或 `chat --classic` 回退入口。

## Current-System Findings

全部为基线 `0404588` 上的只读观察（Observed）。

- **工程与测试**：Node `v26.13.0`（`package.json` 要求 `>=24.2.0`），唯一运行依赖 `@earendil-works/pi-tui@1.6.0`；测试命令 `npm test` 即 `node --test tests/*.test.ts`；本机 `tmux` 可用，`tests/terminal-pty.test.ts` 已有基于 tmux 驱动真实 CLI 的 PTY 测试范式；仓库没有 `tsconfig`，不存在独立构建步骤。
- **Codex 会话层**：`src/codex/session.ts` 的 `notification()` 只放行 `turn/completed`、`thread/tokenUsage/updated`、`error`；turn 确认前的通知进入 `earlyEvents`，超过 1024 条直接抛出 `Excessive messages before turn acknowledgment`。`onEvent` 被约定为同步持久化回调，`Host.event()` 每次都会查询 SQLite。Main 与 Worker 的会话都在 `src/host/runtime.ts` 的 `open()`（约第 466～482 行）经同一处 `CodexSession.connect` 创建。本机 `codex-cli 0.172.0` 生成的协议包含 `item/started`、`item/completed`、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`turn/diff/updated`、`turn/plan/updated`、`item/reasoning/summaryTextDelta`。
- **宿主命令面**：`Host.command()` 已有 `chat-view`、`chat-events`、`answer`、`submission`、`say`、`grant`（先 `remote.verify()`）、`revoke`、`reassess`、`role-model`、`events`、`status`、`trace`、`show`、`track-pr`、`clear-excerpts`、`pause`、`resume`（对 `blocked`/`failed` 且 `canRetry` 的工单调用 `retryTicket`，否则写入继续说明）。`src/host/server.ts` 路由只接受以小写字母开头、由小写字母与连字符组成的命令名，请求体上限 256 KiB，`requestTimeout` 30 秒。
- **可复用组件**：`src/host/supervision.ts` 内的模块私有 `redact()` 已覆盖配置密钥、`Authorization`、`token/password/secret/api_key` 键值、URL 凭据与 `gh*_`/`github_pat_`/`sk-` 令牌；`Host.fault()` 另有一套较窄的脱敏。`src/host/delivery.ts` 的 `localGit()` 提供隔离环境变量的只读 Git 调用并支持临时 `GIT_INDEX_FILE`，`Host.tree()` 已示范临时索引计算包含未跟踪文件的工作树。Ticket 工作区元数据位于状态目录 `tickets/{ticketKey}/workspace.json`，`host_environment` 记录目录、分支与基线提交。
- **终端层**：`src/cli.ts` 在分派子命令前对所有动作执行一次 `loadConfig(configFile)`，并内联了后台拉起逻辑；`src/terminal/chat.ts` 使用 `TuiMainScreen`、750 ms 轮询、单仓库 `request`；`src/terminal/cursor.ts` 按视图与 stream 隔离已读游标；`src/terminal/presentation.ts` 提供 `clean`、`title`、`stateName`、`readable`。
- **pi-tui 能力**：已导出 `TuiAltScreen`（鼠标滚轮、选区复制含 OSC 52 回退、视口搜索）、`HStack`、`VStack`、`ScrollView`、`Markdown`、`Loader`、`Editor`、`SelectList`、`CombinedAutocompleteProvider`；`Terminal` 是可在内存中实现的接口，可用于无 TTY 的渲染与交互测试。

## Implementation Strategy

按「宿主契约先行 → 客户端数据层 → 客户端组件 → 总装 → 全量验收」单线推进，每步只依赖已验证的上游产物：

1. **宿主可观测层（`TASK-001`）**：为 `CodexSession` 增加独立于 `onEvent` 的 `onActivity` 回调，只承载非持久化的过程通知；活动通知不进入 `earlyEvents` 抛错路径，turn 确认前的活动通知按有界队列丢弃最旧项。宿主新增内存 `ActivityFeed`：每个归属（`main` 与各 Ticket）50 条环形缓冲；同一 item 的输出增量合并进该条目的 4 KiB 尾部明细，避免 200 条增量挤掉其他步骤。写入前经统一脱敏与控制字符清洗；宿主生命周期信号（环境准备、恢复对账、测试启停、重试退避、故障）在既有调用点同步写入活动流。
2. **宿主工作台契约（`TASK-002`）**：在既有回环 Bearer 服务上新增只读 `workbench-view`、`workbench-activity`（`afterSeq` 增量摘要，按需取单条明细）、`ticket-changes`（临时索引 `numstat` + 16 KiB diff 预览），以及受控的 `retry` 与只读 `grant-check`（返回仓库全名、专用账号与当前验证结果）。既有命令保持原样。
3. **客户端多仓库数据层（`TASK-003`）**：`discoverBindings()` 实现受信任配置发现与去重；从 `cli.ts` 抽出后台拉起函数供连接池复用；`RepoPool` 为每仓库维护独立端点、游标、状态机与 400 ms / 2000 ms 轮询节奏，单库故障不阻塞他库。
4. **客户端组件层（`TASK-004`）**：在 `src/terminal/workbench/` 下实现与数据源解耦的纯渲染组件（响应式布局、侧栏、活动块、Markdown 消息、顶栏、确认弹层、命令补全、按键表），通过内存 `Terminal` 与 `render(width)` 单测。
5. **总装（`TASK-005`）**：`TuiAltScreen` 应用把组件、连接池与宿主操作接起来，实现跨库草稿、工单聚焦、闭环操作与 `grant` 二次确认；`cli.ts` 的 `chat` 入口切换为工作台并提供回退开关。
6. **验收（`TASK-006`）**：tmux PTY 端到端用例覆盖 `AC-001`～`AC-007`，补齐文档与真机走读清单。

**取舍**：单线串行牺牲中段并行速度，换取零合并冲突和最低监督负载（发起人已选择 `IMP-001`）。客户端组件与数据层解耦，使 `TASK-004` 的渲染测试不依赖宿主；宿主扩展全部为新增命令与新增回调，旧客户端与独立 CLI 不受影响，回退只需切换入口。

### 实施决策

| ID | 决策 | 状态 | 依据 |
|---|---|---|---|
| `IMP-001` | 单分支 `work/terminal-workbench`、单工作树、单写入代理顺序推进，不启用夜间无人值守 | 已确认 | 2026-12-10 发起人回复「1.a」 |
| `IMP-002` | 宽窄屏阈值 100 列；活跃库轮询 400 ms、其余已连接库 2000 ms；回退开关 `ORCH_UI=classic` 或 `chat --classic`；保留 `Ctrl+R`、`Esc`、`Shift+Enter`/`Ctrl+J`，新增 `Tab` 切换焦点、`Ctrl+O` 侧栏与快捷面板、`Ctrl+G` 当前库授权入口，避开 tmux 前缀 `Ctrl+B` | 已确认 | 2026-12-10 发起人回复「2同意」 |
| `IMP-003` | 活动通知走独立 `onActivity` 回调，不经 `onEvent` 的同步持久化路径，也不触发 `earlyEvents` 1024 条抛错 | 计划提议，落实规格 `IR-002`「不得导致 RPC 断连」 | 基线观察见上节 |
| `IMP-004` | 默认选中仓库：`--config` 指定文件或 `binding.json` 对应的仓库；没有时取按文件名排序的第一个已运行仓库；仍没有时取第一个合法仓库 | 计划提议，落实规格「默认选中的活跃仓库」 | 规格 Workflows Primary 第 2 步 |

## Change-Impact Map

| Surface | Verified current state | Planned change | Requirements | Risk |
|---|---|---|---|---|
| `src/codex/session.ts` | 仅放行 3 类通知；`earlyEvents` 超 1024 抛错 | 新增 `onActivity` 与活动通知解析；未知类型与缺失字段安全忽略 | `IR-002`、`AI-001` | 高：会话核心路径 |
| `src/host/activity.ts`（新） | 不存在 | `ActivityFeed` 环形缓冲、增量合并、统一脱敏与清洗 | `FR-003`、`DR-001`、`SEC-003` | 中 |
| `src/host/supervision.ts` | `redact()` 模块私有 | 导出既有脱敏函数供复用，行为不变 | `SEC-003` | 低 |
| `src/host/runtime.ts` | 命令分派与会话创建 | 接入 `onActivity` 与生命周期信号；新增 `workbench-view`、`workbench-activity`、`ticket-changes`、`retry`、`grant-check` 路由 | `FR-003`～`FR-005`、`BR-004`、`IR-001`、`SEC-002` | 中高：多处既有逻辑 |
| `src/host/chat.ts` | `view()`、`events()`、`answer()` | 新增工作台聚合视图组装，既有方法不变 | `IR-001`、`OBS-001` | 中 |
| `src/host/changes.ts`（新） | 不存在 | 只读工作区变更摘要与有界 diff | `DR-003`、`FR-004` | 中 |
| `src/host/config.ts` | 单文件 `loadConfig` 与 `instanceDir` | 新增 `discoverBindings()`，复用同等权限检查 | `FR-002`、`DR-002`、`SEC-004` | 中高：信任边界 |
| `src/host/launch.ts`（新） | 拉起逻辑内联在 `cli.ts` | 抽出连接或按需拉起后台的函数，行为不变 | `BR-003` | 中 |
| `src/terminal/repos.ts`（新） | 不存在 | 多仓库连接池与状态机 | `FR-002`、`BR-001`、`BR-003`、`IR-003`、`SEC-001` | 中 |
| `src/terminal/workbench/*`（新） | 不存在 | 组件、按键、命令补全与 `TuiAltScreen` 应用 | `FR-001`、`FR-003`～`FR-006`、`NFR-001`、`NFR-002` | 中 |
| `src/cli.ts` | TTY `chat` 进入 `terminalChat` | `chat` 默认进入工作台、支持目录型 `--config` 与回退开关；其他子命令语义不变 | `FR-001`、`FR-007` | 中 |
| `tests/*`（新增） | 既有 50 个测试文件 | 新增活动、宿主契约、仓库池、组件、应用与 PTY 用例 | 全部 AC | 低 |
| `README.md`、`docs/features/terminal-workbench/acceptance.md` | README 描述主屏 `chat` | 更新工作台用法、多仓库配置与回退；新增验收记录 | `FR-007`、`OBS-001` | 低 |

**受保护面**：`src/core/*`、`src/domain.ts`、`src/store.ts`、`src/effects.ts`、`src/executor/*`、`src/host/storage.ts`、`src/host/delivery.ts` 与 `src/host/github.ts` 的行为、全部 SQLite 表结构、既有命令的请求与响应字段、`src/terminal/chat.ts`（作为回退入口保持原样）、`docs/project/*` 与已批准的意图和规格。

## Task Map and Dependencies

| Task | Outcome | Depends on | Parallel group | Write boundary | D/M | Owner |
|---|---|---|---|---|---|---|
| [TASK-001](plans/tasks/TASK-001-activity-feed.md) | 宿主内存活动流与 Codex 中间事件摄取 | None | None | `src/codex/session.ts`、`src/host/activity.ts`、`src/host/supervision.ts`（仅导出）、`src/host/runtime.ts`（接线）、对应测试 | D3/M1 | 项目发起人 |
| [TASK-002](plans/tasks/TASK-002-host-contract.md) | 宿主工作台只读契约、变更摘要、重试与授权预检 | TASK-001 | None | `src/host/chat.ts`、`src/host/changes.ts`、`src/host/runtime.ts`（命令分派）、对应测试 | D3/M2 | 项目发起人 |
| [TASK-003](plans/tasks/TASK-003-repo-pool.md) | 多仓库受信任发现、后台拉起抽取与连接池 | TASK-002 | None | `src/host/config.ts`、`src/host/launch.ts`、`src/terminal/repos.ts`、`src/cli.ts`（仅替换为调用抽出的函数）、对应测试 | D3/M2 | 项目发起人 |
| [TASK-004](plans/tasks/TASK-004-ui-components.md) | 全屏响应式组件、Markdown、折叠、补全与按键表 | TASK-003 | None | `src/terminal/workbench/` 下组件文件、对应测试 | D3/M1 | 项目发起人 |
| [TASK-005](plans/tasks/TASK-005-workbench-app.md) | 工作台总装、工单聚焦闭环操作、`grant` 确认与回退开关 | TASK-004 | None | `src/terminal/workbench/app.ts` 等总装文件、`src/cli.ts`（`chat` 入口）、对应测试 | D3/M2 | 项目发起人 |
| [TASK-006](plans/tasks/TASK-006-acceptance.md) | tmux PTY 端到端验收、回归、文档与真机走读清单 | TASK-005 | None | `tests/workbench-pty.test.ts`、`README.md`、`docs/features/terminal-workbench/acceptance.md` | D2/M2 | 项目发起人 |

**依赖图与关键路径**：

```mermaid
flowchart LR
  T1("TASK-001 活动流") --> T2("TASK-002 宿主契约")
  T2 --> G1("GATE-001 契约冻结")
  G1 --> T3("TASK-003 仓库连接池")
  T3 --> T4("TASK-004 UI 组件")
  T4 --> T5("TASK-005 总装")
  T5 --> G2("GATE-002 本地集成")
  G2 --> T6("TASK-006 验收与文档")
  T6 --> G3("GATE-003 真机走读")
```

关键路径即全链 `TASK-001 → TASK-006`。`TASK-002` 必须读取 `TASK-001` 的活动序号与缓冲；`TASK-003` 的状态机需要 `TASK-002` 的新命令来区分新版与 `legacy` 宿主；`TASK-004` 逻辑上只依赖 `TASK-002` 契约，因发起人选择单工作树串行（`IMP-001`）而排在 `TASK-003` 之后，以免同一工作树出现两个写入者；`TASK-005` 同时消费连接池与组件；`TASK-006` 需要完整可运行的工作台。

## Data, API, Event, and Integration Work

- **活动条目契约（`TASK-001` 产出，`TASK-002` 冻结）**：`seq`（宿主进程内单调递增）、`owner`（`main` 或 Ticket ID）、`kind`（阶段、命令、文件改动、工具调用、测试、计划、推理摘要、重试、故障）、`status`、`summary`（单行）、`startedAt`/`endedAt`、可选 `durationMs`、可选 `detail`（不超过 4 KiB，带 `truncated`）。宿主重启后 `seq` 从新进程重新计数，客户端以 `workbench-view` 返回的进程标识判断是否重置游标。
- **新增命令（`TASK-002`）**：
  - `workbench-view`：仓库全名、`remoteWrites`、专用账号名（未配置为空）、槽位占用、Main 与各 Ticket 累计 token、各 Ticket 标题/状态/暂停原因/待答问题/当前阶段、最新活动序号、`host_faults`、活跃 Ticket 的被拒出网目标、宿主进程标识。
  - `workbench-activity`：参数 `afterSeq`、可选 `owner`、可选 `detail`（单条 `seq`）；默认只返回摘要，单次最多 200 条。
  - `ticket-changes`：参数 `ticket`；返回 `state`（`ok`、`no-git`、`missing`）、文件列表（路径、状态、增删行数）、`diff`（不超过 16 KiB）与 `truncated`，以及关联 PR 编号与状态和最近测试摘要。
  - `retry`：参数 `ticket`；仅当未结束、最新报告为 `failed` 或 `blocked`、`canRetry` 为真且不在 `host_recovery` 时执行，否则拒绝并返回原因。
  - `grant-check`：只读返回仓库全名、专用账号与本次 `remote.verify()` 的结果，不写授权位；实际授权仍走既有 `grant`。
- **兼容性**：既有命令请求与响应字段不变；客户端遇到 `Unknown command` 或 `Unknown operation` 时把该仓库标为 `legacy`，回退到 `chat-view`/`status` 与 `chat-events`/`events`。
- **数据持久化**：无 SQLite 表结构变更、无迁移；活动流纯内存（`DR-001`）。

## Security, Permissions, and Tenant Isolation

- **仓库隔离**：每仓库独立 `instance.json` 端点与 Bearer 凭据；客户端连接池按 `repository` 键隔离请求、游标、草稿与状态（`SEC-001`）；写操作请求附带当前选中仓库，宿主拒绝与自身绑定不符的 `repo` 字段（复用 `answer` 的同类校验思路）。
- **配置信任**：`discoverBindings()` 对目录与每个文件执行属主、非符号链接、无组写与全局写检查；冲突的 `repository` 全部拒绝并告警，而不是取其一（`SEC-004`、`DR-002`）。
- **授权护栏**：`Ctrl+G` 或 `/grant` 先调 `grant-check`，确认弹层展示仓库全名与专用账号，确认后才调 `grant`；顶栏常驻授权状态；`revoke` 直接执行并回显（`SEC-002`、`AI-002`）。
- **脱敏与注入防护**：活动摘要、明细、diff 预览与故障文本在宿主侧统一脱敏并清洗控制字符；客户端渲染前再经 `clean` 二次清洗（`SEC-003`）。
- **证据**：`TASK-001`、`TASK-002` 的单测注入测试密钥、`ghp_` 令牌与 ANSI 逃逸序列；`TASK-003` 注入权限过宽与重复配置；`TASK-006` 在 PTY 中复核 `AC-004`、`AC-005`。

## Agent, Harness, LLM, Tool, Memory, and HIL Work

- **Codex 会话适配**：只新增被动观察通道（`IMP-003`），不改变动态工具注册、turn 启动、中断、恢复或重放逻辑；未知通知安全忽略（`IR-002`）。
- **零额外模型调用**：工作台任何浏览、切换、展开、轮询都不触发 `turn/start`；活动流不进入模型提示或 Codex 上下文（`AI-001`）。`TASK-001`、`TASK-005` 与 `TASK-006` 均以 `host_turns` 新增行数为零作为断言。
- **HIL 分级**：只读免确认、显式触发执行、`grant` 二次确认，Worker 自主执行模式不变（`AI-002`）。
- **版本风险**：项目 Main 钉 `0.171.0`，协议观察来自 `0.172.0`；`TASK-001` 的测试使用可控 App Server 夹具，真实 `0.171.0` 事件子集在 `GATE-003` 走读中记录。

## UI and Experience Work

- **布局**：宽屏不少于 100 列时左栏（仓库列表与徽标、当前仓库工单列表）加右栏（顶栏：仓库、授权、槽位、连接；中部：对话与摘要活动流；底部：输入区与状态行）；窄屏折叠左栏，`Ctrl+O` 呼出。
- **工单聚焦视图**：标题与完整 ID、生命周期与暂停原因、Mandate 范围、实时阶段与可展开活动、测试摘要与片段状态、变更文件摘要与可展开 diff、PR 编号与状态；底部操作条列出答复、暂停、继续、重试、清理片段，不可用操作显示原因。
- **输入与补全**：保留现有 `Editor` 行为；`/` 触发 `CombinedAutocompleteProvider` 命令补全，命令集合：`/status`、`/reply`、`/show`、`/pause`、`/resume`、`/retry`、`/clear-excerpts`、`/model`、`/grant`、`/revoke`、`/repo`、`/history`、`/trace`、`/help`、`/exit`。
- **阅读**：AI 消息与报告经 `Markdown` 渲染；活动块默认摘要单行，Enter 或点击展开；鼠标滚轮滚动与拖选复制由 `TuiAltScreen` 提供。
- **退出**：`/exit`、`Ctrl+C`、`Ctrl+D` 与 SIGTERM 均恢复主屏与输入模式。

## Tests, Evals, and Evidence

| Requirement | Unit | Integration | E2E | AI eval | Manual/inspection |
|---|---|---|---|---|---|
| `FR-001` | `TASK-004` 布局 80/120 列渲染 | `TASK-005` 内存 Terminal 启动工作台 | `TASK-006` PTY 启动、窄屏折叠 | 不适用 | `GATE-003` macOS 与 tmux 走读 |
| `FR-002`、`BR-003`、`DR-002` | `TASK-003` 发现、去重、默认选中 | `TASK-003` 连接池按需拉起 | `TASK-006` `AC-002` | 不适用 | 配置目录检查 |
| `FR-003`、`DR-001`、`IR-002` | `TASK-001` 解析、合并、上限 | `TASK-002` 增量拉取 | `TASK-006` `AC-001`、`AC-005` | 可控 App Server 夹具 | `GATE-003` 记录 `0.171.0` 事件 |
| `FR-004`、`DR-003` | `TASK-002` 变更摘要三种状态 | `TASK-005` 聚焦视图 | `TASK-006` `AC-003` | 不适用 | diff 截断检查 |
| `FR-005`、`BR-004`、`AI-002` | `TASK-002` 重试与 `grant-check` | `TASK-005` 操作接线 | `TASK-006` `AC-003`、`AC-004` | 不适用 | 授权确认走读 |
| `FR-006`、`NFR-001`、`NFR-002` | `TASK-004` 补全、折叠 | `TASK-005` 草稿跨库保持 | `TASK-006` `AC-006` 200 条压测 | 不适用 | 中文输入法、滚轮、复制 |
| `FR-007`、`IR-003`、`OBS-001` | `TASK-003` `legacy` 判定 | `TASK-005` 重连与游标 | `TASK-006` `AC-007` 管道 JSON | 不适用 | README 核对 |
| `BR-001`、`BR-002`、`SEC-001` | `TASK-003` 请求按库隔离 | `TASK-005` 发送目标绑定 | `TASK-006` `AC-002`、`AC-003` | 不适用 | 无 |
| `SEC-002` | `TASK-002` `grant-check` 只读 | `TASK-005` 确认弹层 | `TASK-006` `AC-004` | 不适用 | 走读 |
| `SEC-003` | `TASK-001`、`TASK-002` 密钥与 ANSI 注入 | `TASK-005` 渲染清洗 | `TASK-006` `AC-005` | 不适用 | 无 |
| `SEC-004` | `TASK-003` 权限与冲突拒绝 | 无 | `TASK-006` `AC-002` | 不适用 | 无 |
| `AI-001` | `TASK-001` 无 turn 启动 | `TASK-005` 浏览零 turn | `TASK-006` `AC-001` | 不适用 | 无 |
| `NFR-003` | `TASK-001` 缓冲上限 | `TASK-005` 退出恢复 | `TASK-006` `AC-005`、`AC-006` | 不适用 | 走读终端恢复 |

**命令**：每个任务在交接中提供 `npm test` 全量结果与新增测试文件的单独运行结果；tmux 用例沿用 `tests/terminal-pty.test.ts` 的 `skip: !tmux` 约定。基线没有 `tsconfig`，计划不新增类型检查门槛；若执行者沿用 terminal-chat 验收时的严格检查方式，须在交接中写明确切命令与结果。

## Requirement Traceability

| 规格验收 | 实施任务 | 证据汇入 |
|---|---|---|
| `AC-001` | TASK-001、TASK-002、TASK-005、TASK-006 | GATE-002、GATE-003 |
| `AC-002` | TASK-003、TASK-005、TASK-006 | GATE-002 |
| `AC-003` | TASK-002、TASK-005、TASK-006 | GATE-002 |
| `AC-004` | TASK-002、TASK-005、TASK-006 | GATE-002、GATE-003 |
| `AC-005` | TASK-001、TASK-002、TASK-006 | GATE-001、GATE-002 |
| `AC-006` | TASK-004、TASK-005、TASK-006 | GATE-002、GATE-003 |
| `AC-007` | TASK-003、TASK-005、TASK-006 | GATE-002 |

全部 27 项强制需求（`FR` 7、`BR` 4、`DR` 3、`IR` 3、`AI` 2、`SEC` 4、`NFR` 3、`OBS` 1）与 7 项验收（`AC-001`～`AC-007`）均在上表与「Tests, Evals, and Evidence」中至少映射到一个任务与一种验证；无无来源的工作项。

## Engineer and Agent Capacity

- **人员**：项目发起人是唯一工程负责人、审阅人与集成人；未提供其他人手或审阅窗口，计划不假设额外容量。
- **代理**：同一时刻一个本地写入代理，在单工作树内执行当前任务；只读研究或审阅代理可在同一树内只读检查。
- **监督负载**：单任务 1～3 个相对单位（见各任务包），同一时刻只有一个活跃任务。
- **有效并发**：1 条写入线。瓶颈是发起人的审阅与门禁走读带宽，以及单工作树写入约束（`IMP-001`）。
- **时间**：不给出日历工期；各任务以「实现 → 验证 → 修正」回合数估计（见任务包），门禁后再按实际回合数调整。

## Integration, Rollout, and Rollback

- **分支与工作树**（计划不创建）：分支 `work/terminal-workbench` 基于 `0404588`，相邻工作树 `codex-orchestration-terminal-workbench`，单写入者顺序累积；每个任务结束提交一次经验证的修订并交接。
- **基线漂移**：`master` 上若有涉及 `src/codex/session.ts`、`src/host/runtime.ts`、`src/host/chat.ts`、`src/host/config.ts`、`src/cli.ts`、`src/terminal/*` 或 `package.json` 的提交，先变基再重跑受影响任务的测试；无关提交不触发重做。
- **集成**：`GATE-003` 通过并经发起人批准后，由发起人将分支合入 `master`；代理不执行合并。
- **发布**：本地工具，无部署；合入后默认入口即工作台。
- **回滚**：一级回退 `ORCH_UI=classic` 或 `chat --classic` 使用原主屏界面；二级回退还原分支合入提交。无数据迁移，SQLite 无需回退；宿主新增命令对旧客户端不可见，不影响旧版本。
- **清理**：合入后由发起人删除工作树与分支。

## Risks, Assumptions, and Human Checkpoints

- **Risk — 会话核心回归**（高）：放宽通知过滤可能触发 `earlyEvents` 抛错或在 RPC 处理器中抛异常。缓解：`IMP-003` 独立通道、`TASK-001` 停止条件与既有 `tests/codex-session.test.ts` 全量回归。
- **Risk — 输出量导致卡顿**（中）：高频 `outputDelta` 产生大量活动。缓解：同 item 增量合并、摘要与明细分离拉取、客户端合并渲染；`AC-006` 200 条压测。
- **Risk — 配置信任边界放宽**（中高）：目录发现可能引入非预期文件。缓解：逐文件权限检查、冲突全部拒绝、`TASK-003` 设 M2 监督与专门用例。
- **Risk — 全屏模式终端兼容**（中）：tmux 鼠标与 OSC 52 行为差异。缓解：键盘可达全部功能、回退开关、`GATE-003` 真机走读。
- **Assumption — `0.171.0` 事件子集**：与 `0.172.0` 观察兼容；验证方式为 `GATE-003` 走读记录真实事件负载，缺失字段按 `IR-002` 降级。负责人：项目发起人。
- **Assumption — 内存 `Terminal` 足以驱动组件与应用测试**：基于 `Terminal` 接口观察；若 `TuiAltScreen` 依赖真实 TTY 特性，`TASK-004`、`TASK-005` 的相关断言改由 tmux PTY 覆盖并在交接中说明。
- **Accepted constraints**：过程明细仅内存态；全屏替代主屏约束；无夜间无人值守执行。

## Ready Queue

- `READY FOR AGENT`：`TASK-001`（基线、写入范围、测试、停止条件与交接均已明确）。
- `BLOCKED`：`TASK-002`～`TASK-006`，各自等待直接上游任务交接经验证的修订；`TASK-003` 另需 `GATE-001` 通过。
- 不设置异步或夜间队列（`IMP-001`）。

## Human Checkpoints

### GATE-001

宿主契约冻结。前置：`TASK-001`、`TASK-002` 交接。证据：活动条目与五个新增命令的请求和响应示例；50 条上限、4 KiB 与 16 KiB 截断、密钥与 ANSI 注入用例通过；重试拒绝原因与 `grant-check` 只读行为；`npm test` 全绿且既有命令响应无变化。发起人确认后契约冻结，后续变更须回到本门禁。

### GATE-002

本地集成。前置：`TASK-005` 交接。证据：内存 Terminal 驱动的工作台在两个夹具仓库上完成发送、切库、聚焦、答复、暂停、继续、重试、清理片段、切模型、`grant` 取消与确认、`revoke`；`legacy` 宿主降级；浏览期间 `host_turns` 新增为零；回退开关可用。发起人走读演示后放行验收任务。

### GATE-003

发版验收。前置：`TASK-006` 交接。证据：`AC-001`～`AC-007` 的 PTY 用例与全量 `npm test` 通过；`acceptance.md` 记录环境与结果；发起人在真实 macOS 终端与 tmux 中完成中文输入法候选窗、鼠标滚轮、拖选复制与真实 Codex 实时事件走读，并记录 `0.171.0` 观察到的事件类型。发起人批准后方可合入。

## Completion Gate

`GATE-003` 通过：全部强制需求有对应测试或走读证据；`npm test` 全绿；`acceptance.md` 与 README 更新完成；回退开关验证可用；发起人明确批准合入 `master`。

## Human Approval

- Decision: Pending
- Approver: Pending
- Approved plan version: Pending
- Specification version: 0.1
- Repository base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383
- Approval evidence: Pending
- Conditions and accepted risks: 单工作树串行执行，不启用夜间无人值守；过程明细仅内存态；真机走读为合入前置条件。
