# Feature Execution Plan: Local Web 个人开发工作台（实时执行、Diff 审阅与全生命周期协作）

ID: FEAT-001
Type: Feature
Status: READY FOR HUMAN REVIEW
Version: 0.1
Parent epic/enabler: 不适用，独立特性；父规格为项目规格 v0.46 与终端对话改进规格 v0.3
Requirements: FR-001～FR-011、BR-001～BR-008、DR-001～DR-006、IR-001～IR-006、AI-001～AI-005、SEC-001～SEC-006、NFR-001～NFR-004、OBS-001～OBS-002、AC-001～AC-010、DEC-001～DEC-003
Depends on: None
Owner: 项目发起人
Integration owner: 项目发起人
Specification: [已批准规格](spec.md#human-approval)
Specification version: 0.1
Repository: unirain/codex-orchestration（本地工作区 /Users/lim/workspace/code/unirain/codex-orchestration）
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383

> 本计划中的 `TASK-001`～`TASK-010` 与 `GATE-001`～`GATE-004` 编号仅在本特性规划根 `docs/features/web-workbench/` 内有效，与 `docs/project/plans/` 中的同名编号无关。

## Outcome and Scope

- **结果**：按先 Phase A、后 Phase B 的两段式交付把个人持续开发 Agent 的主入口升级为面向本机的 **Local Web 工作台（单持续对话主栏 + 可切换工作面板）**：
  - **Phase A（`TASK-001`～`TASK-005`，`GATE-001`～`GATE-002`）**：多仓库受信任聚合、摘要优先按需展开的实时执行过程可见与异常浮现、本地 Worktree Diff 与批量行级批注打回 Worker 闭环、工作台内全套控制与二次确认 `grant`/`revoke`，零 SQLite 表变更，过 `GATE-002` 后先合入 `master` 立即可用，并清理未提交的 `docs/features/terminal-workbench/`。
  - **Phase B（`TASK-006`～`TASK-010`，`GATE-003`～`GATE-004`）**：单入口轻问答直接回复、独立主题（Initiative）的零 Shell 轻量探索会话（只读目标本地仓库 + 硬限定写 `docs/initiatives/{slug}/*.md`）、SQLite `formatVersion` 3→4 增量宿主表与升级前备份、工作台文档审阅与严格审批门禁预览派生多张关联编码工单。
- **非目标**（继承已批准意图与规格 v0.1）：桌面端打包（Electron/Tauri）、局域网/Tailscale/移动端远程访问、多厂商 Coding Agent 适配、通用可编程 Workflow DAG 引擎、嵌入式浏览器实时预览、工作台内全功能代码编辑器、探索会话自动 `git commit`/`push`、跨仓库静默自然语言路由、过程明细持久化归档与逐条 shell 命令人工审批。
- **保留行为**：单仓库物理隔离与不可变 Mandate、编码 Worker 容器/Worktree/出网白名单/宿主专有 GitHub 凭据隔离、既有轻量终端 `chat` 与独立 CLI 的 TTY 可读与管道 JSON/退出码契约、关闭浏览器后后台持续推进、被动浏览零额外模型调用、人工暂停优先权及全链路密钥脱敏。

## Current-System Findings

全部为基线 `0404588ba524e25244ec1dd62dcabc3f8ce55383` 上的只读观察（Observed）：

- **运行时与测试**：Node `v26.13.0`（`package.json` 要求 `>=24.2.0`），npm `11.20.0`，根依赖仅 `@earendil-works/pi-tui@1.6.0`；测试命令 `npm test` 即 `node --test tests/*.test.ts`；仓库根目录无 `tsconfig` 与构建步骤，后端与 CLI 直接由 Node 执行 `.ts` 文件。
- **单库回环服务（`src/host/server.ts`）**：监听 `127.0.0.1:0`，校验 `Host`、空 `Origin` 与 64 位十六进制 Bearer 凭据，命令路径仅接受小写字母开头加小写字母/连字符，单请求上限 256 KiB，超时 30 秒；每库实例信息存于私有 `instance.json`（`0600`）。
- **Codex 会话与宿主零 Shell 传输（`src/codex/session.ts`、`src/codex/main-transport.ts`）**：`openMainTransport` 在私有 `main-service/` 与 `main-cwd/` 下通过 `main-guard.mjs` 拉起独立 `codex app-server`（不注入 GitHub 凭据），`CodexSession.connect` 对 `main` 校验版本 `0.171.0`；`openThread` 对 `main` 强制 `sandbox: 'read-only'`、关闭全部内置工具（`shell_tool`、`unified_exec`、`view_image`、`goals`、`multi_agent`、`multi_agent_v2`、`image_generation`、`code_mode`、`web_search`）并仅暴露宿主 `dynamicTools`。`notification()` 目前只放行 `turn/completed`、`thread/tokenUsage/updated`、`error`，turn 确认前超过 1024 条进入 `earlyEvents` 抛错；`onEvent` 是同步持久化回调。
- **宿主运行时与工具（`src/host/runtime.ts`、`src/host/tools.ts`、`src/codex/tools.ts`、`src/host/chat.ts`）**：`Host.command()` 已有 `chat-view`、`chat-events`、`answer`、`submission`、`say`、`grant`、`revoke`、`reassess`、`role-model`、`events`、`status`、`trace`、`show`、`track-pr`、`clear-excerpts`、`pause`、`resume`；`RoleHandlers` 以 `tool_receipts` 按 `threadId + turnId + callId` 实现幂等回执；Main 工具仅有 `orchestrator_read` 与 `orchestrator_route`（不含直接回复与主题路由）。
- **可复用底座（`src/host/supervision.ts`、`src/host/delivery.ts`、`src/host/storage.ts`、`src/host/config.ts`）**：`supervision.ts` 的模块私有 `redact()` 已覆盖 `SEC-004` 全部凭据模式；`delivery.ts` 的 `localGit()` 与 `runtime.ts` 的 `Host.tree()` 已示范隔离环境变量与临时索引计算含未跟踪文件的工作树哈希；`storage.ts` 当前 `formatVersion = 3` 且在升级前自动执行 `VACUUM INTO` 生成 `0600` 备份；`config.ts` 的 `loadConfig()` 实现单文件信任权限校验，`cli.ts` 内联了后台拉起逻辑。
- **未提交残留**：工作区当前存在未跟踪目录 `docs/features/terminal-workbench/`（已被本特性替代，按 `DEC-003` 在 Phase A 收尾任务清理）。

## Implementation Strategy

遵循「先契约、后网关与界面、两段合入、单工作树串行」策略（`IMP-001`～`IMP-003`）：

1. **Phase A 宿主底座（`TASK-001` → `TASK-002` → `GATE-001`）**：先在 `CodexSession` 增加独立于 `onEvent` 的非持久化 `onActivity` 通道（防 `earlyEvents` 溢出断连），落地内存环形 `ActivityFeed` 并导出 `redact()`；再在单库宿主增加 `workbench-view`、`workbench-activity`、`ticket-changes`（返回 `baseTree` 与按文件 64 KiB / 聚合 256 KiB 有界 Diff）、`review-submit`（幂等、检查 `baseTree` 与人工暂停优先权，经定向 Input 投递原 Mandate）、`retry` 与 `grant-check`，保持 SQLite `formatVersion = 3` 零表变更。在 `GATE-001` 冻结 Phase A 宿主契约。
2. **Phase A 聚合网关、前端与里程碑验收（`TASK-003` → `TASK-004` → `TASK-005` → `GATE-002`）**：抽取多仓库配置发现与后台拉起逻辑，构建绑定 `127.0.0.1` 的薄 Local Web Gateway（一次性启动令牌换 `HttpOnly; SameSite=Strict` 会话 Cookie + `Host`/`Origin`/`Sec-Fetch-Site`/CSRF + CSP、私钥留服务端、多库状态机含 `legacy` 降级、`/api/v1` REST 与 SSE 实时流）与 `cli.ts` `web` 前台命令；随后在独立子目录 `web/` 实现 React + TypeScript + Vite 前端 SPA（三栏响应式、多库导航、持续对话 + SSE 摘要活动流、工单聚焦 + 自研轻量行号/Split Diff 与本地暂存批量批注、全套控制与 `grant` 二次确认、`marked` + `dompurify` 安全渲染、中文 IME 保护）；在 `TASK-005` 完成 Phase A 全量集成验收、清理 `docs/features/terminal-workbench/` 与 CLI 管道回归。通过 `GATE-002` 后先将 `work/web-workbench-a` 合入 `master` 投入日常使用。
3. **Phase B 探索内核与审批派生（`TASK-006` → `TASK-007` → `TASK-008` → `GATE-003`）**：基于合入 Phase A 后的 `master` 切出 `work/web-workbench-b`。先完成 SQLite `formatVersion` 3→4 增量宿主表（自动备份、零改动 `domain_*`）与宿主硬校验只读/受控文档文件系统引擎；再扩展 Main `reply`/`initiative` 路由与独立零 Shell `designTransport` 进程（物理分离于 `mainTransport`，`IMP-003`）接入 `design` 角色 5 个动态工具与单库 2 并发探索队列；再实现 `initiatives-*` 审批派生接口（SHA-256 审批哈希防篡改、Plan 工单清单预览与确认后经 Engine `explicit` 事务幂等建单、`/trace` 双向追溯）。在 `GATE-003` 冻结 Phase B 宿主安全与审批契约。
4. **Phase B 网关与前端文档审批面板及终验（`TASK-009` → `TASK-010` → `GATE-004`）**：在 Web Gateway 透传 Phase B 接口与 SSE 主题事件，在 `web/` 补齐右侧 Initiative 文档与审批面板（Markdown 安全渲染、阶段进度、审批哈希失效提示、`plan` 派生工单勾选微调确认弹层、轻问答回复样式与双向追溯）；在 `TASK-010` 完成 `AC-005`～`AC-009` 对抗注入评估、v3→v4 升级恢复与真实 `0.171.0` 双进程走读，过 `GATE-004` 后合入 `master`。

### 实施决策记录

| ID | 决策 | 状态 | 依据 |
|---|---|---|---|
| `IMP-001` | 两段分支交付（`work/web-workbench-a` 过 `GATE-002` 先合 `master`，再切 `work/web-workbench-b` 落地 Phase B），单工作树单写入代理顺序推进，不启用夜间无人值守 | 已确认 | 2026-12-18 发起人回复「1A 2A 3A」 |
| `IMP-002` | 前端独立置于 `web/` 子目录（独立 `web/package.json`，Vite 构建产物 `web/dist/` 由 Gateway 静态托管，根后端与 CLI 保持零构建）；Markdown 采用 `marked` + `dompurify` 严格消毒；Diff 采用自研轻量行号/Split 组件；前端自动化用 Vitest + jsdom，后端与网关用 Node 原生集成测试，真机 Safari/Chrome 中文 IME 留待门禁走读 | 已确认 | 2026-12-18 发起人回复「1A 2A 3A」 |
| `IMP-003` | `node src/cli.ts web` 默认前台启动本机 Gateway 并打开默认浏览器（支持 `--port` 与 `--no-open`，`Ctrl+C` 仅停 Gateway 不停单库后台）；Phase B `design` 角色独立拉起专用零 Shell App Server 进程（复用 `openMainTransport` 隔离模式但物理分进程），避免阻塞或污染 Main 路由 | 已确认 | 2026-12-18 发起人回复「1A 2A 3A」 |

## Change-Impact Map

| Surface | Verified current state | Planned change | Requirements | Risk |
|---|---|---|---|---|
| `src/codex/session.ts` | 仅放行 3 类通知；`earlyEvents` 超 1024 抛错；仅支持 `main`/`worker` 角色 | Phase A 增非持久化 `onActivity` 与有界早到队列；Phase B 支持 `design` 零 Shell 角色与动态工具绑定 | `IR-004`、`IR-005`、`AI-001`、`AI-002` | 高：所有会话核心路径 |
| `src/host/activity.ts`（新） | 不存在 | 内存环形 `ActivityFeed`（50 条/实体、4 KiB 尾部明细合并、脱敏清洗、单调 `seq` 与进程 ID） | `FR-003`、`DR-001`、`SEC-004`、`NFR-003` | 中 |
| `src/host/supervision.ts` | `redact()` 模块私有；`usage` 仅记 `main`/`worker` | Phase A 导出 `redact()` 行为不变；Phase B 扩展 `design` 角色累计 token 归集 | `SEC-004`、`FR-003`、`AI-002` | 低 |
| `src/host/changes.ts`（新） | 不存在 | 只读临时索引计算 `baseTree`、文件变更清单与按文件 64 KiB / 聚合 256 KiB 脱敏 Diff | `FR-004`、`DR-003`、`SEC-004` | 中 |
| `src/host/review.ts`（新）与 `src/host/chat.ts` | `chat.ts` 仅有 `view`/`events`/`answer`/`receipt` | Phase A 新增 `workbench-view` 组装与批量 Diff 批注 `review-submit` 校验/幂等回执/定向 Input 投递 | `FR-005`、`BR-004`、`BR-008`、`DR-004`、`IR-001` | 中高：工单输入与暂停边界 |
| `src/host/config.ts` 与 `src/host/launch.ts`（新） | 单文件 `loadConfig`；拉起逻辑内联在 `cli.ts` | 新增 `discoverBindings()`（属主/符号链接/权限/去重冲突告警）；抽出 `ensureHost()` 按需拉起 | `FR-002`、`BR-003`、`DR-002`、`SEC-005` | 中高：配置信任边界 |
| `src/web/gateway.ts` 等（新）与 `src/cli.ts` | 无 Web 网关；`cli.ts` 仅含终端子命令 | 新增本机 `127.0.0.1` Web Gateway（一次性令牌→Cookie+CSRF、Host/Origin/CSP、多库状态机、`/api/v1` REST+SSE、托管 `web/dist/`）；`cli.ts` 增 `web` 子命令且既有命令不变 | `FR-001`、`FR-002`、`FR-011`、`IR-003`、`IR-006`、`SEC-001` | 高：浏览器安全面 |
| `web/`（新子包） | 不存在 | Vite + React + TS 工作台 SPA（Phase A 三栏/对话/SSE/Diff 批量批注/控制/`grant` 确认；Phase B 主题文档渲染与 Plan 派生确认弹层） | `FR-001`～`FR-010`、`SEC-002`、`SEC-004`、`NFR-001`、`NFR-002` | 中 |
| `src/host/storage.ts` 与 `src/host/initiatives.ts`（新） | `formatVersion = 3`；无 Initiative 表与文档工具 | Phase B 升 `formatVersion = 4`（自动备份、零改 `domain_*`），增 `host_initiative*` 表、路径硬校验只读/受控写 Markdown 引擎、审批哈希校验与 Plan 派生编排 | `FR-009`、`FR-010`、`DR-005`、`DR-006`、`SEC-003`、`SEC-006` | 高：文件写入安全与数据升级 |
| `src/codex/tools.ts`、`src/host/tools.ts`、`src/domain.ts`、`src/host/runtime.ts` | Main 仅 `read`/`route`；`runtime.ts` 仅管 `main` 与 `worker` | Phase A 接入 `onActivity` 与 6 个新增命令；Phase B 扩展 Main `reply`/`initiative` 动作、独立 `designTransport`、`design` 5 个工具、2 并发探索队列、`initiatives-*` 命令与 `trace` 追溯 | `FR-003`～`FR-010`、`IR-001`、`IR-002`、`IR-005`、`AI-002`～`AI-005`、`OBS-001`、`OBS-002` | 高：宿主核心调度与安全边界 |
| `docs/features/terminal-workbench/` | 未提交旧全屏 TUI 草案 | Phase A 验收任务（`TASK-005`）按 `DEC-003` 移除，避免双方案并存冲突 | `DEC-001`、`DEC-003` | 低 |

**受保护面**：`src/core/*` 领域不变量与状态机、`src/store.ts` 与全部既有 `domain_*` SQLite 表结构、`src/effects.ts`、`src/executor/*`（容器/Worktree/代理隔离）、`src/host/delivery.ts` 与 `src/host/github.ts` 的既有远端写入校验、`src/terminal/*` 既有主屏 `chat` 入口、既有 CLI 管道 JSON 输出与退出码、`docs/project/*` 以及已批准的 `intent.md` 与 `spec.md`。

## Task Map and Dependencies

| Task | Outcome | Depends on | Parallel group | Write boundary | D/M | Owner |
|---|---|---|---|---|---|---|
| [TASK-001](plans/tasks/TASK-001-activity-feed.md) | 宿主内存 `ActivityFeed`、`CodexSession` `onActivity` 与统一脱敏导出 | None | None | `src/codex/session.ts`、`src/host/activity.ts`、`src/host/supervision.ts`（仅导出）、`src/host/runtime.ts`（接线）、对应测试 | D3/M1 | 项目发起人 |
| [TASK-002](plans/tasks/TASK-002-phase-a-host-contract.md) | 宿主 Phase A 契约：聚合视图、只读 `baseTree` Diff、批量批注 `review-submit`、`retry`、`grant-check` | TASK-001 | None | `src/host/changes.ts`、`src/host/review.ts`、`src/host/chat.ts`、`src/host/runtime.ts`（命令）、对应测试 | D3/M2 | 项目发起人 |
| [TASK-003](plans/tasks/TASK-003-web-gateway.md) | 多仓库配置发现、后台按需拉起抽取、本机 `127.0.0.1` Web Gateway（安全认证/SSE/多库状态机）与 `cli.ts` `web` 入口 | TASK-002、GATE-001 | None | `src/host/config.ts`、`src/host/launch.ts`、`src/web/*`、`src/cli.ts`、对应测试 | D2/M2 | 项目发起人 |
| [TASK-004](plans/tasks/TASK-004-phase-a-web-ui.md) | 独立 `web/` Phase A SPA：三栏工作台、多库切换、SSE 活动流、Split Diff 批量批注、闭环控制与 `grant` 确认 | TASK-003 | None | `web/*`（含 `web/package.json`、源码与 Vitest 单测） | D3/M1 | 项目发起人 |
| [TASK-005](plans/tasks/TASK-005-phase-a-acceptance.md) | Phase A 集成验收（`AC-001`～`AC-004`/`AC-008`/`AC-010`）、清理 `terminal-workbench`、CLI 回归与文档 | TASK-004 | None | `tests/web-workbench-phase-a.test.ts`、清理 `docs/features/terminal-workbench/`、`README.md`、`docs/features/web-workbench/acceptance-phase-a.md` | D2/M2 | 项目发起人 |
| [TASK-006](plans/tasks/TASK-006-initiative-storage-and-fs.md) | SQLite v3→v4 增量宿主表与升级前自动备份、受控只读仓库/写 `docs/initiatives/{slug}/*.md` 文件引擎与越界审计 | TASK-005、GATE-002 | None | `src/host/storage.ts`、`src/host/initiative-fs.ts`、`src/host/initiatives.ts`、`tests/initiative-storage.test.ts`、`tests/initiative-fs.test.ts` | D2/M2 | 项目发起人 |
| [TASK-007](plans/tasks/TASK-007-main-reply-and-design-session.md) | Main `reply`/`initiative` 路由、独立零 Shell `designTransport`、`design` 5 个工具、2 并发探索队列与恢复对账 | TASK-006 | None | `src/codex/tools.ts`、`src/codex/session.ts`、`src/domain.ts`、`src/host/tools.ts`、`src/host/supervision.ts`、`src/host/runtime.ts`、对应测试 | D2/M2 | 项目发起人 |
| [TASK-008](plans/tasks/TASK-008-initiative-approval-and-spawn.md) | 宿主 Phase B 命令（`initiatives-*`）、SHA-256 审批哈希防篡改、Plan 清单预览与经 Engine 事务幂等派生、`/trace` 追溯 | TASK-007 | None | `src/host/initiatives.ts`、`src/host/chat.ts`、`src/host/runtime.ts`、`tests/initiative-approval.test.ts` | D2/M2 | 项目发起人 |
| [TASK-009](plans/tasks/TASK-009-phase-b-gateway-and-web-ui.md) | Web Gateway Phase B 代理与 SSE 主题流 + `web/` 文档与审批工作面板（Markdown 安全渲染、Plan 派生勾选弹层、轻问答样式） | TASK-008、GATE-003 | None | `src/web/*`、`web/*`、对应单测与集成测试 | D3/M1 | 项目发起人 |
| [TASK-010](plans/tasks/TASK-010-phase-b-acceptance.md) | Phase B 全量验收（`AC-005`～`AC-009` + 全量回归）、提示词注入对抗评估、真实 `0.171.0` 走读与最终文档 | TASK-009 | None | `tests/web-workbench-phase-b.test.ts`、`README.md`、`docs/features/web-workbench/acceptance.md` | D2/M2 | 项目发起人 |

**依赖图与关键路径**：

```mermaid
flowchart LR
  T1("TASK-001 活动流") --> T2("TASK-002 Phase A 宿主契约")
  T2 --> G1("GATE-001 Phase A 契约冻结")
  G1 --> T3("TASK-003 Local Web Gateway")
  T3 --> T4("TASK-004 Phase A Web SPA")
  T4 --> T5("TASK-005 Phase A 验收与清理")
  T5 --> G2("GATE-002 Phase A 合入 master")
  G2 --> T6("TASK-006 v4 存储与受控文件引擎")
  T6 --> T7("TASK-007 Main 扩展与 Design 会话")
  T7 --> T8("TASK-008 审批哈希与 Plan 派生")
  T8 --> G3("GATE-003 Phase B 安全与契约冻结")
  G3 --> T9("TASK-009 Phase B 网关与文档面板")
  T9 --> T10("TASK-010 Phase B 全量验收")
  T10 --> G4("GATE-004 最终合入与发版")
```

关键路径即全链 `TASK-001 → TASK-010`（中间由 `GATE-001`～`GATE-004` 分段守护）。因 `IMP-001` 选定单工作树串行执行且两段分批合入，所有写入任务按依赖严格顺序推进，杜绝共享文件与契约冲突；其中 `GATE-002` 是关键价值里程碑，通过后 Phase A 即可独立合入 `master` 投入使用。

## Data, API, Event, and Integration Work

- **活动条目契约（`TASK-001` 产出、`TASK-002` 冻结）**：每条记录含单调递增 `seq`、宿主 `instanceId`（重启变化触发客户端重置游标）、`owner`（`main`、Ticket ID 或 `initiative:{id}`）、`kind`、`status`、`summary`（单行）、`startedAt`/`endedAt`、可选 `durationMs`、可选 `detail`（上限 4 KiB UTF-8 安全尾部截断 + `truncated`）。纯内存保存，不落 SQLite（`DR-001`）。
- **Phase A 单库宿主命令（`TASK-002`，零 Schema 变动）**：
  - `workbench-view`：仓库名、`instanceId`、`remoteWrites`、专用 GitHub 账号、编码与探索槽位占用、Main/Worker/Design 累计 token、工单摘要（含当前阶段、待答、暂停原因、关联 Initiative ID）、活跃 Initiative 摘要、最新活动 `seq`、`host_faults`、活跃工单 `deniedTargets`；
  - `workbench-activity`：`afterSeq` 增量拉取摘要（单次最多 200 条），或按 `seq` 按需读取单条脱敏明细；
  - `ticket-changes`：只读临时索引计算 `state`（`ok` / `no-git` / `missing`）、`baseTree` 指纹、文件列表（路径、状态、增删行）、按文件读取 64 KiB 有界 Diff 与全工单 256 KiB 聚合预览及 `truncated` 标记；
  - `review-submit`：入参 `id`（幂等键）、`repo`、`ticket`、`baseTree`、`strategy`（`strict` / `force-with-context`）、`comments` 数组（文件路径、行号范围、摘录、批注）；校验工单开放、非结束、`baseTree` 冲突（`strict` 下返回结构化冲突不丢草稿）及人工暂停优先权（暂停态仅存批注且返回 `status: 'paused'` 不恢复），通过后经既有幂等回执与定向 Trigger/Input 写入 `domain_trigger` 与工单输入队列；
  - `retry`：校验未结束、`failed`/`blocked`、`canRetry` 且非 `host_recovery` 后调用 `engine.retryTicket`；
  - `grant-check`：只读核对绑定仓库全名、专用 `gh` 账号与实时推送权限，不改授权位。
- **Local Web Gateway 契约（`TASK-003`、`TASK-009`）**：
  - 绑定 `127.0.0.1`，静态托管 `web/dist/`，提供 `/auth/exchange`（一次性启动令牌换 `HttpOnly; SameSite=Strict; Path=/` Cookie 并返回内存态 CSRF 令牌）、`/api/v1/repos`、`/api/v1/repos/:repoKey/...`（所有写操作强制校验目标 `repository` 与 CSRF 令牌）以及 `/api/v1/stream`（SSE 推送多库状态变更、聊天事件与内存活动摘要，活跃库 1 秒内可达、非活跃库 3 秒内更新）；
  - 旧版宿主返回 `Unknown command` / `Unknown operation` 时自动标记 `legacy` 并回退至 `chat-view`、`chat-events` 与 `status`。
- **Phase B SQLite v3→v4 升级与命令（`TASK-006`～`TASK-008`）**：
  - `storage.ts` 将 `formatVersion` 从 `3` 升至 `4`，打开旧库前由既有 `prepareStore` 自动执行 `VACUUM INTO` 生成 `0600` `.v3-*.backup`；
  - 仅在宿主侧新增 `host_initiatives`、`host_initiative_approvals`、`host_initiative_tickets`、`host_initiative_turns` 四张增量表及 `host_review_submissions`（若 Phase A 批注幂等回执复用宿主表或增量记录，须确保 Phase A 阶段零更改既有 `formatVersion` 约束或采用 `CREATE TABLE IF NOT EXISTS` 兼容并在 Phase B 统一标 v4—具体以 Phase A 复用 `chat_answer` 同类宿主幂等表策略或独立只增兼容表并在 `GATE-001` 明确验证回退兼容，确保零修改任何 `domain_*` 表）；
  - 新增命令 `initiatives-list`、`initiative-show`、`initiative-message`、`initiative-approve`、`initiative-spawn`、`initiative-archive`，其中 `initiative-spawn` 强制复核 `plan.md` 当前 SHA-256 哈希与已批哈希一致后按稳定幂等键经 `domain.engine` 逐张以 `explicit` 强度创建 `Ticket` 并写入 `host_initiative_tickets`。

## Security, Permissions, and Tenant Isolation

- **浏览器访问安全（`TASK-003`，`SEC-001`）**：Gateway 仅绑定 `127.0.0.1`；拒绝非监听地址 `Host` 防 DNS Rebinding；校验 `Origin`/`Sec-Fetch-Site` 为同源；一次性启动令牌 64 字节高熵且单次使用 + 5 分钟过期；会话 Cookie 设 `HttpOnly; SameSite=Strict; Path=/`；所有 POST/写接口强制校验 `X-CSRF-Token`；各单库 `instance.json` Bearer 凭据仅留 Gateway 服务端内存，绝不下发浏览器。
- **跨仓库与授权护栏（`TASK-003`、`TASK-004`，`SEC-002`、`SEC-005`）**：`discoverBindings()` 对配置目录与逐文件执行当前用户属主、非越权符号链接、无组/全局写权限校验，冲突 `repository` 全部拒绝告警；写请求必须携带目标 `repository` 且宿主复核绑定一致；`grant` 必须先调 `grant-check` 再弹窗明示仓库全名与专用账号，二次确认后提交。
- **探索会话文件系统硬隔离（`TASK-006`、`TASK-007`，`SEC-003`）**：`design` 进程禁用全部 Codex 内置工具且不注入 GitHub 凭据或个人 `~/.codex`；只读工具解析 `realpath` 核验严格位于 `repoDir` 内，硬排除 `.git/`、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`；`initiative_write_doc` 逐级 `lstat`/`realpath` 校验无逃逸符号链接，仅允许写入 `repoDir/docs/initiatives/{slug}/` 下合法 `.md` 文件（`slug` 仅允许小写字母数字连字符，单文件上限 256 KiB，同目录临时文件原子替换），禁止覆盖其他主题目录、禁止修改源码、禁止执行任何 Git 命令；全部拦截记录脱敏审计日志并推送异常区。
- **全链路脱敏与 XSS 防护（`TASK-001`、`TASK-002`、`TASK-004`、`TASK-006`，`SEC-004`）**：宿主输出活动、Diff、探索读文件与异常前统一经 `redact()` 替换为 `REDACTED` 并清洗控制字符；Gateway 下发严格 CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`）；前端 Markdown 使用 `marked` 渲染后强制经 `dompurify` 清洗并禁用危险 URI，Diff 文本全部以纯文本节点渲染。
- **审批不可篡改（`TASK-008`，`SEC-006`）**：每次文档批准计算并存储 SHA-256 哈希；任何后续改动即令既有审批自动失效，阻止基于过期审批执行 `initiative-spawn`。

## Agent, Harness, LLM, Tool, Memory, and HIL Work

- **被动观测零额外模型调用（`TASK-001`、`TASK-004`、`TASK-009`，`AI-001`）**：活动通知走独立 `onActivity` 回调，不进入 `onEvent` 与模型上下文；所有浏览、切换、展开、查 Diff、读文档、暂存批注草稿与 SSE 推送均以 `host_turns` 与 `host_initiative_turns` 新增行数为零作为自动化断言。
- **三角色拓扑与独立零 Shell 传输（`TASK-007`，`AI-002`、`IMP-003`）**：
  - `main`：保持零源码访问与既有 `mainTransport`，`orchestrator_read` 补充活跃 Initiative 标题/阶段摘要，`orchestrator_route` 新增 `reply` 与 `initiative` 动作；
  - `design`：独立拉起专用零 Shell App Server（`designTransport`，私有 `design-service/` 与 `design-cwd/`，关闭全部内置工具，校验 `0.171.0`），每个 Initiative 绑定独立 Codex thread，仅注册 5 个宿主动态工具（`initiative_list_files`、`initiative_read_file`、`initiative_search`、`initiative_write_doc`、`initiative_reply`）并经 `tool_receipts` 幂等落账；单仓库限制最多 2 个并发活跃探索 turn，不占编码 Worker 3+1 容器槽位；支持 `role-model design` 覆盖（默认回落至 `mainModel` 或默认模型）；
  - `worker`：既有容器/Worktree/Mandate 隔离不变，接收批量 Diff 批注作为结构化定向 Input 在原 Mandate 内单次修复。
- **HIL 与对抗评估（`TASK-005`、`TASK-008`、`TASK-010`，`AI-003`～`AI-005`）**：严格落实五级 HIL 矩阵，并在 `TASK-006`/`TASK-007`/`TASK-010` 编写自动化对抗评估，验证源码提示词注入诱导写源码/读 `.env`/执行命令拦截率 100%、轻问答零建单、开放话题与插单快速路径零串线、多主题歧义触发澄清。

## UI and Experience Work

- **前端工程结构（`IMP-002`）**：独立子包 `web/`（`web/package.json`、React 19 + TypeScript + Vite，产物输出至 `web/dist/`）；根仓库不增加前端运行时依赖；通过版本化 `/api/v1` 纯 HTTP/SSE 通信，零浏览器专属假设以便后续桌面壳复用。
- **Phase A 界面布局（`TASK-004`）**：
  - 顶栏：常驻当前仓库名、连接/降级徽标、远端写入授权高亮状态与快捷 `grant`/`revoke` 入口、槽位与累计 token、窄视口抽屉开关；
  - 左侧导航（宽屏常驻，小于 1024px 折叠抽屉）：多仓库列表（运行中/待答/异常徽标，单库时自动收拢）、当前仓库活跃工单列表（与 Phase B 主题列表）；
  - 中部主工作区：唯一持续对话流（区分用户消息、系统/Main 回执、工单结果、紧凑可展开实时活动摘要卡片）+ 底部多行输入区（严格处理 `compositionstart`/`compositionend` 中文 IME 回车防误发、支持按仓库独立保留草稿至 `localStorage`、定向答复横幅）；
  - 右侧工作面板（按需切换/收起）：实时活动明细面板、工单聚焦面板（Mandate、测试与片段状态、PR 链接、暂停/继续/重试/清理片段/切模型控制条）与自研轻量 Unified/Split Diff 审阅面板（文件树、按需加载单文件 Diff、逐行添加/编辑/删除暂存批注并持久化至 `localStorage`、底部「批量提交修改意见」与 `baseTree` 冲突/暂停提示弹层）。
- **Phase B 界面增量（`TASK-009`）**：左侧导航增设 Initiative 列表与阶段徽章；中部对话流区分轻问答直接回复与主题探索回复；右侧工作面板新增「文档与审批」标签页，安全渲染受控目录 Markdown、显示审批与 SHA-256 过期状态、提供「批准文档」按钮及「批准 Plan → 待派生编码工单预览清单（勾选/微调 Mandate）→ 确认建单」二次确认弹层，并支持在工单与主题间双向跳转。

## Tests, Evals, and Evidence

| Requirement | Unit | Integration | E2E | AI eval | Manual/inspection |
|---|---|---|---|---|---|
| `FR-001`、`IR-003`、`NFR-002` | `TASK-004` 布局、IME 与窄屏 Vitest | `TASK-003`、`TASK-009` Gateway 同源 REST/SSE 托管与启动 | `TASK-005` `AC-001`、`AC-008` | 不适用 | `GATE-002` Safari/Chrome 中文走读 |
| `FR-002`、`BR-001`、`BR-003`、`DR-002` | `TASK-003` 发现、冲突拒绝、按需拉起 | `TASK-003` 多库状态机隔离 | `TASK-005` `AC-001` | 不适用 | 配置权限检查 |
| `FR-003`、`DR-001`、`IR-004`、`NFR-001`、`NFR-003` | `TASK-001` 解析、合并、50 条/4 KiB 上限 | `TASK-002`、`TASK-003` SSE 推送延迟 | `TASK-005` `AC-002`、`AC-008` 200 条压测 | 可控 App Server 夹具 | `GATE-002` 记录 `0.171.0` 事件 |
| `FR-004`、`DR-003` | `TASK-002` 临时索引 `baseTree` 与 64/256 KiB Diff | `TASK-004` 按文件渲染与截断 | `TASK-005` `AC-003`、`AC-008` | 不适用 | Diff 截断抽检 |
| `FR-005`、`BR-004`、`BR-008`、`DR-004`、`IR-001` | `TASK-002` 批注校验、幂等、暂停与冲突 | `TASK-004` 本地草稿与批量提交 | `TASK-005` `AC-003` | `TASK-005` 单次续接零新 Eval | `GATE-002` 批注走读 |
| `FR-006`、`BR-002`、`BR-005`、`SEC-002` | `TASK-002` `retry` 与 `grant-check` | `TASK-004` 闭环控制与二次确认 | `TASK-005` `AC-004` 离线重连 | 不适用 | `GATE-002` `grant` 弹层走读 |
| `FR-007`、`FR-008`、`IR-005`、`AI-002` | `TASK-007` Main `reply`/`initiative` 解析 | `TASK-007` 2 并发探索队列与快速路径 | `TASK-010` `AC-005` | `TASK-010` 路由与消歧评估 | 路由回执抽检 |
| `FR-009`、`DR-006`、`SEC-003`、`AI-004` | `TASK-006` 路径/符号链接/敏感文件硬拦截 | `TASK-007` 零 Shell 工具回调幂等 | `TASK-010` `AC-006` | `TASK-010` 源码注入 100% 拦截 | 进程环境变量核查 |
| `FR-010`、`BR-006`、`BR-007`、`IR-002`、`SEC-006`、`OBS-002` | `TASK-008` 哈希失效与幂等派生 | `TASK-009` 预览弹层与双向追溯 | `TASK-010` `AC-007` | 不适用 | `GATE-004` 端到端走读 |
| `FR-011`、`NFR-004` | `TASK-003` `cli.ts` 子命令兼容 | `TASK-005` Gateway 重启重连 | `TASK-005`、`TASK-010` `AC-010` | 不适用 | README 核对 |
| `DR-005`、`IR-006`、`OBS-001` | `TASK-006` v3→v4 自动备份与恢复 | `TASK-003` `legacy` 降级与故障聚合 | `TASK-010` `AC-009` | 不适用 | 备份权限 `0600` 检查 |
| `SEC-001`、`SEC-004`、`SEC-005` | `TASK-003` 跨站/令牌/CSP；`TASK-001`/`TASK-004` 脱敏与 XSS | `TASK-005` 浏览器存储零密钥核查 | `TASK-005`、`TASK-010` `AC-001`、`AC-008` | 不适用 | CSP 与 Cookie 头抓包核查 |
| `AI-001`、`AI-003`、`AI-005` | `TASK-001`/`TASK-008` 零 turn 与 HIL 断言 | `TASK-004`/`TASK-009` 被动浏览零调用 | `TASK-005`、`TASK-010` 全套评估 | `TASK-010` 行为与注入对抗集 | `GATE-004` 真实 `0.171.0` 走读 |

**验证命令**：
- 后端与集成测试：`npm test`（以及各任务对应 `node --test tests/{file}.test.ts`）
- 前端构建与单测：`npm --prefix web run test` 与 `npm --prefix web run build`
- 每次交接须附实际执行的命令、完整退出状态与关键断言证据。

## Requirement Traceability

| 规格验收 | 实施任务 | 证据汇入 |
|---|---|---|
| `AC-001` | TASK-003、TASK-004、TASK-005 | GATE-002 |
| `AC-002` | TASK-001、TASK-002、TASK-003、TASK-004、TASK-005 | GATE-001、GATE-002 |
| `AC-003` | TASK-002、TASK-004、TASK-005 | GATE-001、GATE-002 |
| `AC-004` | TASK-002、TASK-003、TASK-004、TASK-005 | GATE-002 |
| `AC-005` | TASK-007、TASK-009、TASK-010 | GATE-003、GATE-004 |
| `AC-006` | TASK-006、TASK-007、TASK-010 | GATE-003、GATE-004 |
| `AC-007` | TASK-008、TASK-009、TASK-010 | GATE-003、GATE-004 |
| `AC-008` | TASK-001、TASK-002、TASK-003、TASK-004、TASK-005、TASK-009、TASK-010 | GATE-001、GATE-002、GATE-004 |
| `AC-009` | TASK-003、TASK-006、TASK-007、TASK-010 | GATE-003、GATE-004 |
| `AC-010` | TASK-003、TASK-005、TASK-010 | GATE-002、GATE-004 |

## Engineer and Agent Capacity

- **人员**：项目发起人是唯一工程负责人、审阅人与集成人；不虚构额外工程师或审阅窗口。
- **代理与并发**：遵循 `IMP-001`，同一时刻仅 1 个本地写入代理在当前阶段对应的单一工作树内顺序执行单个任务；可附加只读审阅代理检查代码与测试。有效写入并发车道 = `1`（受限于唯一人类审阅带宽与单工作树零冲突策略）。
- **监督负载**：普通任务 1～2 单位，涉及浏览器安全、文件写入边界、SQLite 升级与 AI 工具路由的高风险任务（`TASK-002`、`TASK-003`、`TASK-006`、`TASK-007`、`TASK-008`）设 3～4 单位与 `M2` 主动里程碑审阅；无夜间无人值守执行。

## Integration, Rollout, and Rollback

- **两段分支与工作树（计划不创建）**：
  - **Phase A**：基于 `0404588ba524e25244ec1dd62dcabc3f8ce55383` 新建分支 `work/web-workbench-a` 与相邻工作树 `codex-orchestration-web-workbench-a`，顺序完成 `TASK-001`～`TASK-005`，经 `GATE-002` 发起人批准后由发起人合入 `master` 并清理工作树；
  - **Phase B**：基于 Phase A 合入后的最新 `master` 新建分支 `work/web-workbench-b` 与相邻工作树 `codex-orchestration-web-workbench-b`，顺序完成 `TASK-006`～`TASK-010`，经 `GATE-004` 发起人批准后由发起人合入 `master` 并清理工作树。代理严禁自行执行合并。
- **基线漂移重验**：若 `master` 在实施期间改动了 `src/codex/*`、`src/host/*`、`src/domain.ts`、`src/cli.ts` 或 `package.json`，先变基并重跑受影响单测与集成测试；无关文档提交不触发重做。
- **发布与回滚**：
  - 本地工具无云端部署；Phase A 零数据格式变更，回退只需停止 Gateway 并继续使用既有 `chat`/CLI 或撤销合入提交；
  - Phase B 首次打开 v3 SQLite 时自动留存 `0600` `.v3-*.backup`，若需彻底回退至 v3 版本，先对各单库执行 `stop` 确认后台退出，再恢复 `.v3-*.backup` 并核对目标仓库 `docs/initiatives/` 下已生成的 Markdown 文档与远端写入记录。

## Risks, Assumptions, and Human Checkpoints

- **Risk — 浏览器侧跨站/凭据暴露**（高）：`127.0.0.1` Web 服务若缺 `Host`/`Origin`/CSRF 校验易被恶意页面调用。缓解：`TASK-003` 设 `D2/M2`，强制自动化跨站与重放攻击测试，并作为 `GATE-002` 必检项。
- **Risk — 探索会话路径逃逸或源码提示词注入**（高）：无容器运行下直接读仓库写文档存在误写源码或读 `.env` 风险。缓解：`IMP-003` 独立零 Shell 进程 + `TASK-006` 逐级 `lstat`/`realpath` 与扩展名硬校验 + `GATE-003` 100% 对抗注入阻断门禁。
- **Risk — 会话核心层回归**（高）：扩展 `CodexSession` 的 `onActivity` 与 `design` 角色可能影响既有 `main`/`worker` 稳定性。缓解：`TASK-001` 与 `TASK-007` 严守 `onEvent` 语义不变，以全量 `tests/codex-session.test.ts` 与 `tests/host-*.test.ts` 通过为底线。
- **Risk — 前端新子包依赖与构建漂移**（中）：首次引入 `web/` 子包可能影响离线复现。缓解：`IMP-002` 独立锁定 `web/package-lock.json`，并在 `TASK-004` 与 `TASK-005` 验证冷构建与静态产物托管。
- **Assumption — `0.171.0` 中间通知子集**：`0.172.0` 观察字段在 `0.171.0` 中可能部分缺失；在 `GATE-002` 真机走读中抓包核实并记录，缺失字段平滑降级至宿主生命周期信号。负责人：项目发起人。
- **Assumption — 独立 `designTransport` 在本地 `0.171.0` 下并发内存与启动开销可接受**：将在 `GATE-004` 真机实测并发运行 `main` + `design` 双零 Shell 进程验证；如开销过高可在后续小版本评估共享进程选项。负责人：项目发起人。

## Ready Queue

- `READY FOR AGENT`：`TASK-001`（基线 `0404588ba524e25244ec1dd62dcabc3f8ce55383`、写入范围、测试、停止条件与交接完备）。
- `BLOCKED`：`TASK-002`～`TASK-010`（按依赖链与 `GATE-001`～`GATE-003` 依次解锁）。
- 不启用异步或夜间无人值守队列（`IMP-001`）。

## Human Checkpoints

### GATE-001

Phase A 宿主契约冻结。前置：`TASK-001`、`TASK-002` 交接。证据：活动条目与 6 个 Phase A 新增命令请求/响应示例；50 条/4 KiB/64 KiB/256 KiB 截断与脱敏单测通过；`review-submit` 幂等、`baseTree` 冲突、人工暂停优先权与零新增 Eval 断言通过；`retry` 与 `grant-check` 边界用例通过；全量 `npm test` 绿灯且既有命令零回归、SQLite 维持 `formatVersion = 3`。发起人确认后冻结 Phase A 宿主契约并放行 `TASK-003`。

### GATE-002

Phase A 里程碑与真机浏览器走读门禁。前置：`TASK-005` 交接。证据：`AC-001`～`AC-004`、`AC-008`、`AC-010` 自动化集成测试与 `web/` Vitest/构建全绿；`docs/features/terminal-workbench/` 已按 `DEC-003` 清理；浏览器存储/网络零单库密钥与跨站拒绝验证通过；发起人在真实 macOS Safari/Chrome 上完成多仓库切换、中文 IME 输入、实时活动展开、Diff 批量行级批注提交、`grant` 二次确认与真实 `0.171.0` 实时事件走读，记录于 `acceptance-phase-a.md`。发起人批准后由发起人将 `work/web-workbench-a` 合入 `master` 并放行 Phase B（`TASK-006`）。

### GATE-003

Phase B 宿主安全、SQLite 升级与审批契约冻结。前置：`TASK-006`、`TASK-007`、`TASK-008` 交接。证据：v3→v4 自动 `VACUUM INTO` `0600` 备份与 `domain_*` 零改动回归通过；`design` 独立零 Shell 进程环境变量无 GitHub 凭据；针对 `.env`、符号链接逃逸、改源码、跨主题写与提示词注入的对抗用例 100% 硬拦截；轻问答 `reply` 零建单、开放话题与快速路径插单零串线；`initiative-approve` SHA-256 哈希过期阻断与 `initiative-spawn` 幂等建单及 `/trace` 双向追溯通过；全量 `npm test` 绿灯。发起人确认后冻结 Phase B 宿主契约并放行 `TASK-009`。

### GATE-004

Phase B 最终发版与合入验收门禁。前置：`TASK-010` 交接。证据：`AC-001`～`AC-010` 全量自动化测试与前端构建/单测全绿；`acceptance.md` 与 `README.md` 更新完备；发起人在真实 macOS 浏览器与 `0.171.0` 环境下完成「讨论下达人知识图谱 → 沉淀文档 → 文档面板审阅批准 → 预览勾选派生多张编码工单 → 审 Diff 批注修复 → PR 交付」端到端走读并确认双零 Shell 进程稳定。发起人批准后由发起人将 `work/web-workbench-b` 合入 `master`。

## Completion Gate

`GATE-002`（Phase A 里程碑）与 `GATE-004`（Phase B 终验）全部通过：规格 v0.1 全部 48 条强制需求与 `AC-001`～`AC-010` 均有可验证的测试或真机走读证据；后端 `npm test` 与前端 `web/` 测试构建全绿；旧 `terminal-workbench` 目录清理完成且 `README.md` 与验收记录更新完毕；发起人明确批准合入 `master`。

## Human Approval

- Decision: Pending
- Approver: Pending
- Approved plan version: Pending
- Specification version: 0.1
- Repository base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383
- Approval evidence: Pending
- Conditions and accepted risks: 两段分支单工作树顺序执行，不启用夜间无人值守；过程明细仅内存态；Phase A 与 Phase B 均须经真机浏览器与真实 Codex 0.171.0 走读后方可合入 master。
