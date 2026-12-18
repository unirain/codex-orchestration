# Feature Execution Plan: Local Web 个人开发工作台（实时执行、Diff 审阅与全生命周期协作）

ID: FEAT-001
Type: Feature
Status: APPROVED — READY TO IMPLEMENT
Version: 0.3
Parent epic/enabler: 不适用，独立特性；父规格为项目规格 v0.46 与终端对话改进规格 v0.3
Requirements: FR-001～FR-011、BR-001～BR-008、DR-001～DR-006、IR-001～IR-006、AI-001～AI-005、SEC-001～SEC-006、NFR-001～NFR-004、OBS-001～OBS-002、AC-001～AC-010、DEC-001～DEC-003
Depends on: None
Owner: 项目发起人
Integration owner: 项目发起人
Specification: [已批准规格](spec.md#human-approval)
Specification version: 0.1
Repository: unirain/codex-orchestration（本地工作区 /Users/lim/workspace/code/unirain/codex-orchestration）
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e

> 本计划中的 `TASK-001`～`TASK-012` 与 `GATE-001`～`GATE-004` 编号仅在本特性规划根 `docs/features/web-workbench/` 内有效，与 `docs/project/plans/` 中的同名编号无关。

## Outcome and Scope

- **结果**：按先 Phase A、后 Phase B 的两段式交付把个人持续开发 Agent 的主入口升级为面向本机的 **Local Web 工作台（单持续对话主栏 + 可切换工作面板）**：
  - **Phase A（`TASK-001`～`TASK-005`，`GATE-001`～`GATE-002`）**：多仓库受信任聚合、摘要优先按需展开的实时执行过程可见与异常浮现、本地 Worktree Diff 与批量行级批注打回 Worker 闭环、工作台内全套控制与二次确认 `grant`/`revoke`，零 SQLite 表变更，过 `GATE-002` 后先合入 `master` 立即可用，并移除旧草案 `docs/features/terminal-workbench/`。
  - **Phase B（`TASK-006`～`TASK-012`，`GATE-003`～`GATE-004`）**：单入口轻问答直接回复、独立主题（Initiative）的零 Shell 轻量探索会话（只读目标本地仓库 + 硬限定写 `docs/initiatives/{slug}/*.md`）、SQLite `formatVersion` 3→4 增量宿主表与升级前备份、工作台文档审阅与严格审批门禁预览派生多张关联编码工单。
- **非目标**（继承已批准意图与规格 v0.1）：桌面端打包（Electron/Tauri）、局域网/Tailscale/移动端远程访问、多厂商 Coding Agent 适配、通用可编程 Workflow DAG 引擎、嵌入式浏览器实时预览、工作台内全功能代码编辑器、探索会话自动 `git commit`/`push`、跨仓库静默自然语言路由、过程明细持久化归档与逐条 shell 命令人工审批。
- **保留行为**：单仓库物理隔离与不可变 Mandate、编码 Worker 容器/Worktree/出网白名单/宿主专有 GitHub 凭据隔离、既有轻量终端 `chat` 与独立 CLI 的 TTY 可读与管道 JSON/退出码契约、关闭浏览器后后台持续推进、被动浏览零额外模型调用、人工暂停优先权及全链路密钥脱敏。

## Current-System Findings

全部为基线 `f5c922f7fc44badf4a4290620bcad0bfcabd002e`（较 `0404588` 仅新增规划文档，代码零变更）上的只读观察（Observed）：

- **运行时与测试**：Node `v26.13.0`（`package.json` 要求 `>=24.2.0`），npm `11.20.0`，根依赖仅 `@earendil-works/pi-tui@1.6.0`；测试命令 `npm test` 即 `node --test tests/*.test.ts`；仓库根目录无 `tsconfig` 与构建步骤，后端与 CLI 直接由 Node 执行 `.ts` 文件。
- **单库回环服务（`src/host/server.ts`）**：监听 `127.0.0.1:0`，校验 `Host`、空 `Origin` 与 64 位十六进制 Bearer 凭据，命令路径仅接受小写字母开头加小写字母/连字符，单请求上限 256 KiB，超时 30 秒；每库实例信息存于私有 `instance.json`（`0600`）。
- **Codex 会话与宿主零 Shell 传输（`src/codex/session.ts`、`src/codex/main-transport.ts`）**：`openMainTransport` 在私有 `main-service/` 与 `main-cwd/` 下通过 `main-guard.mjs` 拉起独立 `codex app-server`（不注入 GitHub 凭据），`CodexSession.connect` 对 `main` 校验版本 `0.171.0`；`openThread` 对 `main` 强制 `sandbox: 'read-only'`、关闭全部内置工具（`shell_tool`、`unified_exec`、`view_image`、`goals`、`multi_agent`、`multi_agent_v2`、`image_generation`、`code_mode`、`web_search`）并仅暴露宿主 `dynamicTools`。`notification()` 目前只放行 `turn/completed`、`thread/tokenUsage/updated`、`error`，turn 确认前超过 1024 条进入 `earlyEvents` 抛错；`onEvent` 是同步持久化回调。
- **宿主运行时与工具（`src/host/runtime.ts`、`src/host/tools.ts`、`src/codex/tools.ts`、`src/host/chat.ts`）**：`Host.command()` 已有 `chat-view`、`chat-events`、`answer`、`submission`、`say`、`grant`、`revoke`、`reassess`、`role-model`、`events`、`status`、`trace`、`show`、`track-pr`、`clear-excerpts`、`pause`、`resume`；`RoleHandlers` 以 `tool_receipts` 按 `threadId + turnId + callId` 实现幂等回执；Main 工具仅有 `orchestrator_read` 与 `orchestrator_route`（不含直接回复与主题路由）。
- **可复用底座（`src/host/supervision.ts`、`src/host/delivery.ts`、`src/host/storage.ts`、`src/host/config.ts`）**：`supervision.ts` 的模块私有 `redact()` 已覆盖 `SEC-004` 全部凭据模式；`delivery.ts` 的 `localGit()` 与 `runtime.ts` 的 `Host.tree()` 已示范隔离环境变量与临时索引计算含未跟踪文件的工作树哈希；`storage.ts` 当前 `formatVersion = 3` 且在升级前自动执行 `VACUUM INTO` 生成 `0600` 备份；`config.ts` 的 `loadConfig()` 实现单文件信任权限校验，`cli.ts` 内联了后台拉起逻辑。
- **旧草案残留**：`master` 当前包含已入库旧草案目录 `docs/features/terminal-workbench/`（已被本特性替代，按 `DEC-003` 在 Phase A 收尾任务 `TASK-005` 移除）。

## Implementation Strategy

遵循「先冻契约、隔离双轨并行、合流集成验收、人类四道门禁」的多智能体协同策略（`IMP-001`～`IMP-005`）：

1. **Phase A 宿主底座与契约冻结（`TASK-001` → `TASK-002` → `GATE-001`）**：核心宿主文件共享 `src/host/runtime.ts`，由主写入代理顺序实现 `CodexSession` 非持久化 `onActivity`、Provider 无关内存环形 `ActivityFeed`、`redact()` 导出，以及 6 个 Phase A 宿主扩展命令（`workbench-view`、`workbench-activity`、`ticket-changes`、`review-submit`、`retry`、`grant-check`，保持 SQLite `formatVersion = 3` 零表变更）；`TASK-002` 同时沉淀并冻结 `docs/features/web-workbench/api-contract-a.md`（同源 `/api/v1` REST 与 SSE 契约），经独立只读审阅代理核验与发起人 `GATE-001` 签核后解锁并行车道。
2. **Phase A 网关与前端零重叠并行及集成验收（`PG-PHASE-A-APP`: `TASK-003` // `TASK-004` → `TASK-005` → `GATE-002`）**：
   - **并行写入车道 1（`TASK-003`，独立工作树 `codex-orchestration-web-workbench-a-gateway`）**：多仓库配置发现、后台按需拉起抽取、绑定 `127.0.0.1` 的薄 Local Web Gateway（一次性令牌→Cookie+CSRF、`Host`/`Origin`/`Sec-Fetch-Site`/CSP、多库状态机含 `legacy` 降级、`/api/v1` REST+SSE）与 `cli.ts` `web` 前台命令；
   - **并行写入车道 2（`TASK-004`，独立工作树 `codex-orchestration-web-workbench-a-ui`）**：独立子目录 `web/` 下的 React + TypeScript + Vite 工作台 SPA（纯平低密度视觉与真实 SSE 异步等待体验、`marked`+`dompurify` 消毒、自研轻量 Unified/Split Diff 批量批注、中文 IME 保护，严格消费 `api-contract-a.md` 契约夹具通过 Vitest 与构建）；
   - 两路均通过独立单测与只读安全审阅后，由协调者无冲突合流至 `work/web-workbench-a` 并清理临时子工作树，在 `TASK-005` 完成真实端到端验收（`AC-001`～`AC-004`/`AC-008`/`AC-010`）、清理 `docs/features/terminal-workbench/` 与 CLI 管道回归。通过 `GATE-002` 后先将 `work/web-workbench-a` 合入 `master` 投入日常使用。
3. **Phase B 底座双轨并行与宿主编排冻结（`PG-PHASE-B-FOUNDATION`: `TASK-006` // `TASK-007` → `TASK-008` → `TASK-009` → `GATE-003`）**：基于合入 Phase A 后的 `master` 启动 Phase B：
   - **并行写入车道 1（`TASK-006`，独立工作树 `codex-orchestration-web-workbench-b-storage`）**：SQLite `formatVersion` 3→4 增量宿主表与自动 `0600` 备份、零改动 `domain_*` 表、`src/host/initiatives.ts` 存储状态机；
   - **并行写入车道 2（`TASK-007`，独立工作树 `codex-orchestration-web-workbench-b-fs`）**：纯节点 API 实现硬隔离文件系统引擎 `src/host/initiative-fs.ts`（只读 `repoDir` 排除敏感路径并脱敏、防符号链接逃逸原子写 `docs/initiatives/{slug}/*.md`、8 类对抗安全测试）；
   - 协调者将 `TASK-006` 与 `TASK-007` 合流至 `work/web-workbench-b` 后，在 `TASK-008` 顺序完成 Main `reply`/`initiative` 路由与独立零 Shell `designTransport` 进程及 2 并发探索队列，在 `TASK-009` 实现 `initiatives-*` 审批派生命令（SHA-256 防篡改、Engine 显式建单、`/trace` 双向追溯）并沉淀冻结 `docs/features/web-workbench/api-contract-b.md`。在 `GATE-003` 冻结 Phase B 宿主安全与 API 契约。
4. **Phase B 网关与前端文档面板并行及终验（`PG-PHASE-B-APP`: `TASK-010` // `TASK-011` → `TASK-012` → `GATE-004`）**：
   - **并行写入车道 1（`TASK-010`，独立工作树 `codex-orchestration-web-workbench-b-gateway`）**：Gateway 透传 Phase B 路由、SSE 主题流与 `legacy` 降级；
   - **并行写入车道 2（`TASK-011`，独立工作树 `codex-orchestration-web-workbench-b-ui`）**：`web/` 右侧文档与审批面板、SHA-256 过期提示、`plan` 派生工单勾选微调弹层与双向追溯跳转；
   - 协调者合流至 `work/web-workbench-b` 后在 `TASK-012` 执行 `AC-005`～`AC-009` 全量端到端验收、提示词注入对抗评估与真实 `0.171.0` 双进程走读，过 `GATE-004` 后由发起人合入 `master`。

### 实施决策记录

| ID | 决策 | 状态 | 依据 |
|---|---|---|---|
| `IMP-001` | 两段阶段分支交付（`work/web-workbench-a` 过 `GATE-002` 先合 `master`，再切 `work/web-workbench-b` 落地 Phase B），采用**协调者 + 最高 2 路零文件重叠隔离写入车道 + 1 路常驻只读安全与规范审阅代理**的多智能体协同模式：在 `GATE-001` / `GATE-003` 提前冻结 `/api/v1` 共享契约以解锁三组并行车道（`PG-PHASE-A-APP`、`PG-PHASE-B-FOUNDATION`、`PG-PHASE-B-APP`），各并行写入代理独享独立分支与工作树、仅由协调者按序合流至阶段分支；严守 4 道人类门禁且不启用夜间无人值守 | 已确认（v0.3 升级） | 2026-12-18 发起人确认选 A 升级为多智能体并行方案 |
| `IMP-002` | 前端独立置于 `web/` 子目录（独立 `web/package.json`，Vite 构建产物 `web/dist/` 由 Gateway 静态托管，根后端与 CLI 保持零构建）；Markdown 采用 `marked` + `dompurify` 严格消毒；Diff 采用自研轻量行号/Split 组件；前端自动化用 Vitest + jsdom，后端与网关用 Node 原生集成测试，真机 Safari/Chrome 中文 IME 留待门禁走读 | 已确认 | 2026-12-18 发起人回复「1A 2A 3A」 |
| `IMP-003` | `node src/cli.ts web` 默认前台启动本机 Gateway 并打开默认浏览器（支持 `--port` 与 `--no-open`，`Ctrl+C` 仅停 Gateway 不停单库后台）；Phase B `design` 角色独立拉起专用零 Shell App Server 进程（复用 `openMainTransport` 隔离模式但物理分进程），避免阻塞或污染 Main 路由 | 已确认 | 2026-12-18 发起人回复「1A 2A 3A」 |
| `IMP-004` | 视觉与异步交互基线采用已验证的 v2 原型原则：纯平低密度视觉（无渐变/发光/重投影/多层嵌套卡片，极简顶栏与单行侧栏、无边框主对话流、明暗纯平双主题）+ 真实 SSE 等待体验（乐观投递、多阶段 SSE 实时时间线与秒表、流式回复、运行中可随时暂停中断、按需骨架屏、`grant-check` 异步核验后再解锁确认、SSE 瞬断重连与 `afterSeq` 补齐） | 已确认 | 2026-12-18 发起人审阅 v2 原型后明确同意更新 `plan.md` |
| `IMP-005` | 不将本控制平面重建于 `deepseek-harness`/Cordis 之上，而在 `src/codex/` 外保持 Provider 无关的活动条目与会话边界（不向 `activity.ts`、`src/web/*` 与 `web/*` 泄漏 Codex 专属协议字段），为后续 Phase C 接入 `dsh`/Claude Code/Pi 留出低成本插件口 | 已确认 | 2026-12-18 发起人明确同意更新 `plan.md` |

## Change-Impact Map

| Surface | Verified current state | Planned change | Requirements | Risk |
|---|---|---|---|---|
| `src/codex/session.ts` | 仅放行 3 类通知；`earlyEvents` 超 1024 抛错；仅支持 `main`/`worker` 角色 | Phase A 增非持久化 `onActivity` 与有界早到队列；Phase B 支持 `design` 零 Shell 角色与动态工具绑定 | `IR-004`、`IR-005`、`AI-001`、`AI-002` | 高：所有会话核心路径 |
| `src/host/activity.ts`（新） | 不存在 | 内存环形 `ActivityFeed`（50 条/实体、4 KiB 尾部明细合并、脱敏清洗、单调 `seq` 与进程 ID，Provider 无关） | `FR-003`、`DR-001`、`SEC-004`、`NFR-003` | 中 |
| `src/host/supervision.ts` | `redact()` 模块私有；`usage` 仅记 `main`/`worker` | Phase A 导出 `redact()` 行为不变；Phase B 扩展 `design` 角色累计 token 归集 | `SEC-004`、`FR-003`、`AI-002` | 低 |
| `src/host/changes.ts`（新） | 不存在 | 只读临时索引计算 `baseTree`、文件变更清单与按文件 64 KiB / 聚合 256 KiB 脱敏 Diff | `FR-004`、`DR-003`、`SEC-004` | 中 |
| `src/host/review.ts`（新）与 `src/host/chat.ts` | `chat.ts` 仅有 `view`/`events`/`answer`/`receipt` | Phase A 新增 `workbench-view` 组装与批量 Diff 批注 `review-submit` 校验/幂等回执/定向 Input 投递 | `FR-005`、`BR-004`、`BR-008`、`DR-004`、`IR-001` | 中高：工单输入与暂停边界 |
| `src/host/config.ts` 与 `src/host/launch.ts`（新） | 单文件 `loadConfig`；拉起逻辑内联在 `cli.ts` | 新增 `discoverBindings()`（属主/符号链接/权限/去重冲突告警）；抽出 `ensureHost()` 按需拉起 | `FR-002`、`BR-003`、`DR-002`、`SEC-005` | 中高：配置信任边界 |
| `src/web/gateway.ts` 等（新）与 `src/cli.ts` | 无 Web 网关；`cli.ts` 仅含终端子命令 | 新增本机 `127.0.0.1` Web Gateway（一次性令牌→Cookie+CSRF、Host/Origin/CSP、多库状态机、`/api/v1` REST+SSE、托管 `web/dist/`）；`cli.ts` 增 `web` 子命令且既有命令不变 | `FR-001`、`FR-002`、`FR-011`、`IR-003`、`IR-006`、`SEC-001` | 高：浏览器安全面 |
| `web/`（新子包） | 不存在 | Vite + React + TS 工作台 SPA（Phase A 三栏/对话/SSE/Diff 批量批注/控制/`grant` 确认；Phase B 主题文档渲染与 Plan 派生确认弹层） | `FR-001`～`FR-010`、`SEC-002`、`SEC-004`、`NFR-001`、`NFR-002` | 中 |
| `src/host/storage.ts` 与 `src/host/initiatives.ts`（新） | `formatVersion = 3`；无 Initiative 表 | Phase B 升 `formatVersion = 4`（自动备份、零改 `domain_*`），增 `host_initiative*` 表、状态机、审批哈希与 Plan 派生编排 | `FR-010`、`DR-005`、`SEC-006` | 高：数据升级与审批边界 |
| `src/host/initiative-fs.ts`（新） | 不存在 | 硬校验只读仓库/受控原子写 `docs/initiatives/{slug}/*.md` 文件引擎、SHA-256 与越界审计 | `FR-009`、`DR-006`、`SEC-003`、`SEC-004` | 高：无容器文件安全面 |
| `src/codex/tools.ts`、`src/host/tools.ts`、`src/domain.ts`、`src/host/runtime.ts` | Main 仅 `read`/`route`；`runtime.ts` 仅管 `main` 与 `worker` | Phase A 接入 `onActivity` 与 6 个新增命令；Phase B 扩展 Main `reply`/`initiative` 动作、独立 `designTransport`、`design` 5 个工具、2 并发探索队列、`initiatives-*` 命令与 `trace` 追溯 | `FR-003`～`FR-010`、`IR-001`、`IR-002`、`IR-005`、`AI-002`～`AI-005`、`OBS-001`、`OBS-002` | 高：宿主核心调度与安全边界 |
| `docs/features/terminal-workbench/` | 已入库旧全屏 TUI 草案 | Phase A 验收任务（`TASK-005`）按 `DEC-003` 移除，避免双方案并存冲突 | `DEC-001`、`DEC-003` | 低 |

**受保护面**：`src/core/*` 领域不变量与状态机、`src/store.ts` 与全部既有 `domain_*` SQLite 表结构、`src/effects.ts`、`src/executor/*`（容器/Worktree/代理隔离）、`src/host/delivery.ts` 与 `src/host/github.ts` 的既有远端写入校验、`src/terminal/*` 既有主屏 `chat` 入口、既有 CLI 管道 JSON 输出与退出码、`docs/project/*` 以及已批准的 `intent.md` 与 `spec.md`。

## Task Map and Dependencies

| Task | Outcome | Depends on | Parallel group | Write boundary | D/M | Owner |
|---|---|---|---|---|---|---|
| [TASK-001](plans/tasks/TASK-001-activity-feed.md) | 宿主内存 `ActivityFeed`、`CodexSession` `onActivity` 与统一脱敏导出 | None | None | `src/codex/session.ts`、`src/host/activity.ts`、`src/host/supervision.ts`（仅导出）、`src/host/runtime.ts`（接线）、对应测试 | D3/M1 | 项目发起人 |
| [TASK-002](plans/tasks/TASK-002-phase-a-host-contract.md) | 宿主 Phase A 契约（视图/Diff/批量批注/`retry`/`grant-check`）与冻结 `api-contract-a.md` | TASK-001 | None | `src/host/changes.ts`、`src/host/review.ts`、`src/host/chat.ts`、`src/host/runtime.ts`、`api-contract-a.md`、对应测试 | D3/M2 | 项目发起人 |
| [TASK-003](plans/tasks/TASK-003-web-gateway.md) | 多仓库发现、按需拉起、本机 `127.0.0.1` Web Gateway（安全认证/SSE/状态机）与 `cli.ts` `web` | TASK-002、GATE-001 | PG-PHASE-A-APP | `src/host/config.ts`、`src/host/launch.ts`、`src/web/*`、`src/cli.ts`、对应测试 | D2/M2 | 项目发起人 |
| [TASK-004](plans/tasks/TASK-004-phase-a-web-ui.md) | 独立 `web/` Phase A SPA：纯平低密度工作台、真实 SSE 等待体验、Diff 批量批注与 `grant` 确认 | TASK-002、GATE-001 | PG-PHASE-A-APP | `web/*`（含 `web/package.json`、源码与 Vitest 单测） | D3/M1 | 项目发起人 |
| [TASK-005](plans/tasks/TASK-005-phase-a-acceptance.md) | 合流 `003`+`004`、Phase A 端到端验收（`AC-001`～`AC-004`/`AC-008`/`AC-010`）、清理 `terminal-workbench` | TASK-003、TASK-004 | None | `tests/web-workbench-phase-a.test.ts`、清理 `docs/features/terminal-workbench/`、`README.md`、`acceptance-phase-a.md` | D2/M2 | 项目发起人 |
| [TASK-006](plans/tasks/TASK-006-initiative-storage.md) | SQLite v3→v4 增量宿主表、自动 `0600` 备份与 `initiatives.ts` 存储状态机 | TASK-005、GATE-002 | PG-PHASE-B-FOUNDATION | `src/host/storage.ts`、`src/host/initiatives.ts`、`tests/initiative-storage.test.ts` | D2/M2 | 项目发起人 |
| [TASK-007](plans/tasks/TASK-007-initiative-fs.md) | 受控文件系统引擎 `initiative-fs.ts`（只读脱敏/防逃逸原子写 Markdown）与 8 类对抗测试 | TASK-005、GATE-002 | PG-PHASE-B-FOUNDATION | `src/host/initiative-fs.ts`、`tests/initiative-fs.test.ts` | D2/M2 | 项目发起人 |
| [TASK-008](plans/tasks/TASK-008-main-reply-and-design-session.md) | 合流 `006`+`007`、Main `reply`/`initiative`、独立零 Shell `designTransport`、`design` 5 工具与 2 并发队列 | TASK-006、TASK-007 | None | `src/codex/tools.ts`、`src/codex/session.ts`、`src/domain.ts`、`src/host/tools.ts`、`src/host/supervision.ts`、`src/host/runtime.ts`、对应测试 | D2/M2 | 项目发起人 |
| [TASK-009](plans/tasks/TASK-009-initiative-approval-and-spawn.md) | 宿主 Phase B 命令（`initiatives-*`）、SHA-256 审批哈希、Plan 派生、`/trace` 与冻结 `api-contract-b.md` | TASK-008 | None | `src/host/initiatives.ts`、`src/host/chat.ts`、`src/host/runtime.ts`、`api-contract-b.md`、`tests/initiative-approval.test.ts` | D2/M2 | 项目发起人 |
| [TASK-010](plans/tasks/TASK-010-phase-b-web-gateway.md) | Web Gateway Phase B 代理路由、SSE 主题流与 `legacy` 能力降级 | TASK-009、GATE-003 | PG-PHASE-B-APP | `src/web/gateway.ts`、`src/web/pool.ts`、`tests/web-gateway-phase-b.test.ts` | D2/M2 | 项目发起人 |
| [TASK-011](plans/tasks/TASK-011-phase-b-web-ui.md) | `web/` Phase B 主题导航、轻问答/探索时间线、扁平文档与审批面板、Plan 派生勾选弹层 | TASK-009、GATE-003 | PG-PHASE-B-APP | `web/src/*`、`web/src/**/*.test.tsx` | D3/M1 | 项目发起人 |
| [TASK-012](plans/tasks/TASK-012-phase-b-acceptance.md) | 合流 `010`+`011`、Phase B 全量验收（`AC-005`～`AC-009` + 回归）、提示词注入对抗评估与最终文档 | TASK-010、TASK-011 | None | `tests/web-workbench-phase-b.test.ts`、`README.md`、`docs/features/web-workbench/acceptance.md` | D2/M2 | 项目发起人 |

**依赖图与并行关键路径**：

```mermaid
flowchart LR
  T1("TASK-001 活动流") --> T2("TASK-002 Phase A 宿主与API契约")
  T2 --> G1("GATE-001 冻契约放行并行")
  G1 --> T3("TASK-003 Gateway")
  G1 --> T4("TASK-004 Phase A SPA")
  T3 --> T5("TASK-005 Phase A 验收")
  T4 --> T5
  T5 --> G2("GATE-002 Phase A 合入master")
  G2 --> T6("TASK-006 v4存储")
  G2 --> T7("TASK-007 受控FS引擎")
  T6 --> T8("TASK-008 Main与Design会话")
  T7 --> T8
  T8 --> T9("TASK-009 审批派生与API契约")
  T9 --> G3("GATE-003 冻安全与API契约")
  G3 --> T10("TASK-010 Gateway Phase B")
  G3 --> T11("TASK-011 文档与审批SPA")
  T10 --> T12("TASK-012 Phase B 终验")
  T11 --> T12
  T12 --> G4("GATE-004 最终合入与发版")
```

关键路径为 `TASK-001 → TASK-002 → GATE-001 → max(TASK-003, TASK-004) → TASK-005 → GATE-002 → max(TASK-006, TASK-007) → TASK-008 → TASK-009 → GATE-003 → max(TASK-010, TASK-011) → TASK-012 → GATE-004`。三组并发段（`PG-PHASE-A-APP`、`PG-PHASE-B-FOUNDATION`、`PG-PHASE-B-APP`）文件写入集合 100% 零重叠并各用独立工作树，大幅压缩端到端耗时同时杜绝共享文件冲突。

## Data, API, Event, and Integration Work

- **活动条目契约（`TASK-001` 产出、`TASK-002` 冻结）**：每条记录含单调递增 `seq`、宿主 `instanceId`（重启变化触发客户端重置游标）、`owner`（`main`、Ticket ID 或 `initiative:{id}`）、`kind`、`status`、`summary`（单行）、`startedAt`/`endedAt`、可选 `durationMs`、可选 `detail`（上限 4 KiB UTF-8 安全尾部截断 + `truncated`）。纯内存保存，不落 SQLite（`DR-001`），且保持 Provider 无关语义（`IMP-005`）。
- **Phase A 单库宿主命令与共享 API 契约（`TASK-002` 冻结 `api-contract-a.md`）**：
  - `workbench-view`：仓库名、`instanceId`、`remoteWrites`、专用 GitHub 账号、编码与探索槽位占用、Main/Worker/Design 累计 token、工单摘要（含当前阶段、待答、暂停原因、关联 Initiative ID）、活跃 Initiative 摘要、最新活动 `seq`、`host_faults`、活跃工单 `deniedTargets`；
  - `workbench-activity`：`afterSeq` 增量拉取摘要（单次最多 200 条），或按 `seq` 按需读取单条脱敏明细；
  - `ticket-changes`：只读临时索引计算 `state`（`ok` / `no-git` / `missing`）、`baseTree` 指纹、文件列表（路径、状态、增删行）、按文件读取 64 KiB 有界 Diff 与全工单 256 KiB 聚合预览及 `truncated` 标记；
  - `review-submit`：入参 `id`（幂等键）、`repo`、`ticket`、`baseTree`、`strategy`（`strict` / `force-with-context`）、`comments` 数组（文件路径、行号范围、摘录、批注）；校验工单开放、非结束、`baseTree` 冲突（`strict` 下返回结构化冲突不丢草稿）及人工暂停优先权（暂停态仅存批注且返回 `status: 'paused'` 不恢复），通过后经既有幂等回执与定向 Trigger/Input 写入 `domain_trigger` 与工单输入队列；
  - `retry`：校验未结束、`failed`/`blocked`、`canRetry` 且非 `host_recovery` 后调用 `engine.retryTicket`；
  - `grant-check`：只读核对绑定仓库全名、专用 `gh` 账号与实时推送权限，不改授权位。
- **Local Web Gateway 契约（`TASK-003`、`TASK-010`，消费 `api-contract-a.md` / `api-contract-b.md`）**：
  - 绑定 `127.0.0.1`，静态托管 `web/dist/`，提供 `/auth/exchange`（一次性启动令牌换 `HttpOnly; SameSite=Strict; Path=/` Cookie 并返回内存态 CSRF 令牌）、`/api/v1/repos`、`/api/v1/repos/:repoKey/...`（所有写操作强制校验目标 `repository` 与 CSRF 令牌）以及 `/api/v1/stream`（SSE 推送多库状态变更、聊天事件与内存活动摘要，活跃库 1 秒内可达、非活跃库 3 秒内更新，支持 `afterSeq`/`Last-Event-ID` 补齐）；
  - 旧版宿主返回 `Unknown command` / `Unknown operation` 时自动标记 `legacy` 并回退至 `chat-view`、`chat-events` 与 `status`。
- **Phase B SQLite v3→v4 升级与命令（`TASK-006`～`TASK-009`，冻结 `api-contract-b.md`）**：
  - `storage.ts` 将 `formatVersion` 从 `3` 升至 `4`，打开旧库前由既有 `prepareStore` 自动执行 `VACUUM INTO` 生成 `0600` `.v3-*.backup`；
  - 仅在宿主侧新增 `host_initiatives`、`host_initiative_approvals`、`host_initiative_tickets`、`host_initiative_turns` 四张增量表，确保零修改任何 `domain_*` 表；
  - 新增命令 `initiatives-list`、`initiative-show`、`initiative-message`、`initiative-approve`、`initiative-spawn`、`initiative-archive`，其中 `initiative-spawn` 强制复核 `plan.md` 当前 SHA-256 哈希与已批哈希一致后按稳定幂等键经 `domain.engine` 逐张以 `explicit` 强度创建 `Ticket` 并写入 `host_initiative_tickets`。

## Security, Permissions, and Tenant Isolation

- **浏览器访问安全（`TASK-003`、`TASK-010`，`SEC-001`）**：Gateway 仅绑定 `127.0.0.1`；拒绝非监听地址 `Host` 防 DNS Rebinding；校验 `Origin`/`Sec-Fetch-Site` 为同源；一次性启动令牌 64 字节高熵且单次使用 + 5 分钟过期；会话 Cookie 设 `HttpOnly; SameSite=Strict; Path=/`；所有 POST/写接口强制校验 `X-CSRF-Token`；各单库 `instance.json` Bearer 凭据仅留 Gateway 服务端内存，绝不下发浏览器。
- **跨仓库与授权护栏（`TASK-003`、`TASK-004`，`SEC-002`、`SEC-005`）**：`discoverBindings()` 对配置目录与逐文件执行当前用户属主、非越权符号链接、无组/全局写权限校验，冲突 `repository` 全部拒绝告警；写请求必须携带目标 `repository` 且宿主复核绑定一致；`grant` 必须先异步调 `grant-check` 再弹窗明示仓库全名与专用账号，核验通过后才解锁二次确认。
- **探索会话文件系统硬隔离（`TASK-007`、`TASK-008`，`SEC-003`）**：`design` 进程禁用全部 Codex 内置工具且不注入 GitHub 凭据或个人 `~/.codex`；只读工具解析 `realpath` 核验严格位于 `repoDir` 内，硬排除 `.git/`、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`（含大小写变体）；`initiative_write_doc` 逐级 `lstat`/`realpath` 校验无逃逸符号链接，仅允许写入 `repoDir/docs/initiatives/{slug}/` 下合法 `.md` 文件（`slug` 仅允许小写字母数字连字符，单文件上限 256 KiB，同目录临时文件原子替换），禁止覆盖其他主题目录、禁止修改源码、禁止执行任何 Git 命令；全部拦截记录脱敏审计日志并推送异常区。
- **全链路脱敏与 XSS 防护（`TASK-001`、`TASK-002`、`TASK-004`、`TASK-007`、`TASK-011`，`SEC-004`）**：宿主输出活动、Diff、探索读文件与异常前统一经 `redact()` 替换为 `REDACTED` 并清洗控制字符；Gateway 下发严格 CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`）；前端 Markdown 使用 `marked` 渲染后强制经 `dompurify` 清洗并禁用危险 URI，Diff 文本全部以纯文本节点渲染。
- **审批不可篡改（`TASK-009`，`SEC-006`）**：每次文档批准计算并存储 SHA-256 哈希；任何后续改动即令既有审批自动失效，阻止基于过期审批执行 `initiative-spawn`。

## Agent, Harness, LLM, Tool, Memory, and HIL Work

- **被动观测零额外模型调用（`TASK-001`、`TASK-004`、`TASK-011`，`AI-001`）**：活动通知走独立 `onActivity` 回调，不进入 `onEvent` 与模型上下文；所有浏览、切换、展开、查 Diff、读文档、暂存批注草稿与 SSE 推送均以 `host_turns` 与 `host_initiative_turns` 新增行数为零作为自动化断言。
- **三角色拓扑与独立零 Shell 传输（`TASK-008`，`AI-002`、`IMP-003`、`IMP-005`）**：
  - `main`：保持零源码访问与既有 `mainTransport`，`orchestrator_read` 补充活跃 Initiative 标题/阶段摘要，`orchestrator_route` 新增 `reply` 与 `initiative` 动作；
  - `design`：独立拉起专用零 Shell App Server（`designTransport`，私有 `design-service/` 与 `design-cwd/`，关闭全部内置工具，校验 `0.171.0`），每个 Initiative 绑定独立 Codex thread，仅注册 5 个宿主动态工具（`initiative_list_files`、`initiative_read_file`、`initiative_search`、`initiative_write_doc`、`initiative_reply`）并经 `tool_receipts` 幂等落账；单仓库限制最多 2 个并发活跃探索 turn，不占编码 Worker 3+1 容器槽位；支持 `role-model design` 覆盖（默认回落至 `mainModel` 或默认模型）；
  - `worker`：既有容器/Worktree/Mandate 隔离不变，接收批量 Diff 批注作为结构化定向 Input 在原 Mandate 内单次修复。
- **HIL 与对抗评估（`TASK-005`、`TASK-007`、`TASK-008`、`TASK-009`、`TASK-012`，`AI-003`～`AI-005`）**：严格落实五级 HIL 矩阵，并在 `TASK-007`/`TASK-008`/`TASK-012` 编写自动化对抗评估，验证源码提示词注入诱导写源码/读 `.env`/执行命令拦截率 100%、轻问答零建单、开放话题与插单快速路径零串线、多主题歧义触发澄清。

## UI and Experience Work

- **前端工程结构与扁平低密度视觉基线（`IMP-002`、`IMP-004`）**：独立子包 `web/`（`web/package.json`、React + TypeScript + Vite，产物输出至 `web/dist/`）；根仓库不增加前端运行时依赖；通过版本化 `/api/v1` 纯 HTTP/SSE 通信（零浏览器专属假设，便于后续桌面壳复用）。视觉坚持**纯平低密度**原则：零渐变、零发光点、零重投影与多层嵌套卡片，以中性纯平灰阶与 1px 细分割线区分层级，支持纯平浅色与纯平深色一键切换。
- **Phase A 界面布局与真实异步等待体验（`TASK-004`、`IMP-004`）**：
  - 极简顶栏：仅保留当前仓库名（带极细状态点）、远端写入授权状态轻标签与 `⌘K`/外观/面板开关；槽位占用与累计 token 收纳至右侧「过程」面板，配置权限告警收纳至侧栏底部轻提示，避免主视野噪音；
  - 左侧单行导航（宽屏常驻，小于 1060px 折叠抽屉）：受信任仓库列表（单行仓库名 + 最多 1 个极简状态点或计数，单库时自动收拢）、当前仓库活跃工单列表（与 Phase B 主题列表），运行中工单附极简微旋进度指示；
  - 中部无边框持续对话流：助手回复与轻问答直接平铺画布，仅在产出文档或 Diff 时附单行扁平跳转条（Artifact Strip）；底部多行输入区严格处理 `compositionstart`/`compositionend` 中文 IME 回车防误发、按仓库持久化草稿至 `localStorage`、支持定向答复横幅（`Ctrl+R`/`Esc`）；
  - 真实 SSE 异步与等待反馈：发送消息/批注采用乐观投递（显示 `投递中…` 收到宿主回执转已确认）；任务推进期间在对话流渲染扁平左竖线 **SSE 多阶段进度时间线**（实时计时 `00:01...`、步骤逐条推进、附「可切库或关页继续后台推进」提示与**随时可点的暂停中断按钮**，完成后自动收拢可按需展开）；拉起休眠仓库展示多步拉起进度；点击 `grant` 先异步执行 `grant-check` 核验（期间确认按钮置灰等待）通过后才解锁确认；批量提交 Diff 批注后 Diff 面板顶部显示进行中横条与耗时，改完自动刷新 `baseTree`；切换文件/文档提供轻量骨架屏过渡；SSE 瞬断时顶栏浮现轻量重连条并按 `afterSeq` 自动补齐，不丢草稿；
  - 右侧工作面板（按需切换/收起）：自研轻量 Unified/Split Diff 审阅面板（Sticky Review Bar、文件切换、悬停 `+` 行级暂存批注按「仓库 + 工单」持久化、批量提交与 `baseTree` 冲突/暂停保护弹层）与「过程」面板（槽位/token/模型切换、Mandate、测试与片段清理、暂停/继续/重试、可展开脱敏活动明细）。
- **Phase B 界面增量（`TASK-011`、`IMP-004`）**：左侧导航增设单行 Initiative 列表；中部对话流以极轻标签区分轻问答流式直接回复与 Design 探索进度时间线；右侧工作面板新增「文档」标签页（顶部极简文字阶段线、受控 Markdown 经 `marked` + `dompurify` 安全渲染、审批 SHA-256 与过期状态、点击批准 `plan.md` 弹出待派生工单勾选微调确认弹层、提交建单带按钮进行态）及主题与工单双向跳转。

## Tests, Evals, and Evidence

| Requirement | Unit | Integration | E2E | AI eval | Manual/inspection |
|---|---|---|---|---|---|
| `FR-001`、`IR-003`、`NFR-002` | `TASK-004`、`TASK-011` 布局、IME 与窄屏 Vitest | `TASK-003`、`TASK-010` Gateway 同源 REST/SSE 托管与启动 | `TASK-005` `AC-001`、`AC-008` | 不适用 | `GATE-002` Safari/Chrome 中文走读 |
| `FR-002`、`BR-001`、`BR-003`、`DR-002` | `TASK-003` 发现、冲突拒绝、按需拉起 | `TASK-003` 多库状态机隔离 | `TASK-005` `AC-001` | 不适用 | 配置权限检查 |
| `FR-003`、`DR-001`、`IR-004`、`NFR-001`、`NFR-003` | `TASK-001` 解析、合并、50 条/4 KiB 上限 | `TASK-002`、`TASK-003` SSE 推送延迟 | `TASK-005` `AC-002`、`AC-008` 200 条压测 | 可控 App Server 夹具 | `GATE-002` 记录 `0.171.0` 事件 |
| `FR-004`、`DR-003` | `TASK-002` 临时索引 `baseTree` 与 64/256 KiB Diff | `TASK-004` 按文件渲染与截断 | `TASK-005` `AC-003`、`AC-008` | 不适用 | Diff 截断抽检 |
| `FR-005`、`BR-004`、`BR-008`、`DR-004`、`IR-001` | `TASK-002` 批注校验、幂等、暂停与冲突 | `TASK-004` 本地草稿与批量提交 | `TASK-005` `AC-003` | `TASK-005` 单次续接零新 Eval | `GATE-002` 批注走读 |
| `FR-006`、`BR-002`、`BR-005`、`SEC-002` | `TASK-002` `retry` 与 `grant-check` | `TASK-004` 闭环控制与二次确认 | `TASK-005` `AC-004` 离线重连 | 不适用 | `GATE-002` `grant` 弹层走读 |
| `FR-007`、`FR-008`、`IR-005`、`AI-002` | `TASK-008` Main `reply`/`initiative` 解析 | `TASK-008` 2 并发探索队列与快速路径 | `TASK-012` `AC-005` | `TASK-012` 路由与消歧评估 | 路由回执抽检 |
| `FR-009`、`DR-006`、`SEC-003`、`AI-004` | `TASK-007` 路径/符号链接/敏感文件硬拦截 | `TASK-008` 零 Shell 工具回调幂等 | `TASK-012` `AC-006` | `TASK-012` 源码注入 100% 拦截 | 进程环境变量核查 |
| `FR-010`、`BR-006`、`BR-007`、`IR-002`、`SEC-006`、`OBS-002` | `TASK-009` 哈希失效与幂等派生 | `TASK-010`、`TASK-011` 代理、预览弹层与双向追溯 | `TASK-012` `AC-007` | 不适用 | `GATE-004` 端到端走读 |
| `FR-011`、`NFR-004` | `TASK-003` `cli.ts` 子命令兼容 | `TASK-005` Gateway 重启重连 | `TASK-005`、`TASK-012` `AC-010` | 不适用 | README 核对 |
| `DR-005`、`IR-006`、`OBS-001` | `TASK-006` v3→v4 自动备份与恢复 | `TASK-003`、`TASK-010` `legacy` 降级与故障聚合 | `TASK-012` `AC-009` | 不适用 | 备份权限 `0600` 检查 |
| `SEC-001`、`SEC-004`、`SEC-005` | `TASK-003`、`TASK-010` 跨站/令牌/CSP；`TASK-001`/`TASK-004`/`TASK-007`/`TASK-011` 脱敏与 XSS | `TASK-005` 浏览器存储零密钥核查 | `TASK-005`、`TASK-012` `AC-001`、`AC-008` | 不适用 | CSP 与 Cookie 头抓包核查 |
| `AI-001`、`AI-003`、`AI-005` | `TASK-001`/`TASK-009` 零 turn 与 HIL 断言 | `TASK-004`/`TASK-011` 被动浏览零调用 | `TASK-005`、`TASK-012` 全套评估 | `TASK-012` 行为与注入对抗集 | `GATE-004` 真实 `0.171.0` 走读 |

**验证命令**：
- 后端与集成测试：`npm test`（以及各任务对应 `node --test tests/{file}.test.ts`）
- 前端构建与单测：`npm --prefix web run test` 与 `npm --prefix web run build`
- 每次交接须附实际执行的命令、完整退出状态、只读安全审阅代理结论与关键断言证据。

## Requirement Traceability

| 规格验收 | 实施任务 | 证据汇入 |
|---|---|---|
| `AC-001` | TASK-003、TASK-004、TASK-005 | GATE-002 |
| `AC-002` | TASK-001、TASK-002、TASK-003、TASK-004、TASK-005 | GATE-001、GATE-002 |
| `AC-003` | TASK-002、TASK-004、TASK-005 | GATE-001、GATE-002 |
| `AC-004` | TASK-002、TASK-003、TASK-004、TASK-005 | GATE-002 |
| `AC-005` | TASK-008、TASK-010、TASK-011、TASK-012 | GATE-003、GATE-004 |
| `AC-006` | TASK-007、TASK-008、TASK-012 | GATE-003、GATE-004 |
| `AC-007` | TASK-009、TASK-010、TASK-011、TASK-012 | GATE-003、GATE-004 |
| `AC-008` | TASK-001、TASK-002、TASK-003、TASK-004、TASK-005、TASK-011、TASK-012 | GATE-001、GATE-002、GATE-004 |
| `AC-009` | TASK-003、TASK-006、TASK-008、TASK-010、TASK-012 | GATE-003、GATE-004 |
| `AC-010` | TASK-003、TASK-005、TASK-012 | GATE-002、GATE-004 |

## Engineer and Agent Capacity

- **人员**：项目发起人是唯一工程负责人、审阅人与集成人；不虚构额外工程师或审阅窗口。
- **多智能体拓扑与有效并发（`IMP-001`）**：
  - **协调者（Coordinator）**：1 名，负责派发任务卡、核对冻结契约、合流独立子分支到阶段主分支、清理子工作树、组织门禁证据并呈报发起人；
  - **并发写入代理（Builder Lanes）**：有效写入并发上限 = `2`，仅在文件写入集合 100% 零重叠的三组并行段（`PG-PHASE-A-APP`、`PG-PHASE-B-FOUNDATION`、`PG-PHASE-B-APP`）启用 2 路独立工作树并行写入；涉及共享核心文件（`src/host/runtime.ts`、`src/codex/session.ts`）或合流集成任务时自动收拢为 `1` 写入车道；
  - **常驻只读审阅代理（Security & Spec Auditor）**：1 名，以只读权限并行审查每个任务的规格一致性、受保护面零破坏、`SEC-001`～`SEC-006` 安全边界与测试覆盖，将问题拦截在人类门禁之前。
- **监督负载**：普通任务 2 单位，高风险安全/存储/路由任务（`TASK-002`、`TASK-003`、`TASK-006`、`TASK-007`、`TASK-008`、`TASK-009`、`TASK-010`）设 3～4 单位与 `M2` 主动里程碑审阅；无夜间无人值守执行。

## Integration, Rollout, and Rollback

- **两段主分支与并行子工作树策略（计划阶段不创建）**：
  - **Phase A**：基于 `f5c922f7fc44badf4a4290620bcad0bfcabd002e`（及本版 `v0.3` 规划更新）新建阶段主分支 `work/web-workbench-a` 与主工作树 `codex-orchestration-web-workbench-a`，顺序完成 `TASK-001`→`TASK-002`→`GATE-001`；随后从冻结修订切出 2 个隔离并行子分支与子工作树（`work/web-workbench-a-gateway` 与 `work/web-workbench-a-ui`）同步推进 `TASK-003` // `TASK-004`；两路通过各自测试与审阅后由协调者合流回 `work/web-workbench-a` 并清理子工作树，在主工作树完成 `TASK-005`；经 `GATE-002` 发起人批准后由发起人合入 `master` 并清理 Phase A 工作树；
  - **Phase B**：基于 Phase A 合入后的最新 `master` 新建阶段主分支 `work/web-workbench-b` 与主工作树 `codex-orchestration-web-workbench-b`，先切出 2 个隔离并行子分支与子工作树（`work/web-workbench-b-storage` 与 `work/web-workbench-b-fs`）同步推进 `TASK-006` // `TASK-007`；协调者合流回 `work/web-workbench-b` 并清理子工作树后顺序完成 `TASK-008`→`TASK-009`→`GATE-003`；随后切出 2 个隔离并行子分支与子工作树（`work/web-workbench-b-gateway` 与 `work/web-workbench-b-ui`）同步推进 `TASK-010` // `TASK-011`；协调者合流回 `work/web-workbench-b` 并清理子工作树，完成 `TASK-012`；经 `GATE-004` 发起人批准后由发起人合入 `master` 并清理工作树。任何代理严禁自行合入 `master`。
- **基线漂移重验**：若 `master` 在实施期间改动了 `src/codex/*`、`src/host/*`、`src/domain.ts`、`src/cli.ts` 或 `package.json`，先变基并重跑受影响单测与集成测试；无关文档提交不触发重做。
- **发布与回滚**：
  - 本地工具无云端部署；Phase A 零数据格式变更，回退只需停止 Gateway 并继续使用既有 `chat`/CLI 或撤销合入提交；
  - Phase B 首次打开 v3 SQLite 时自动留存 `0600` `.v3-*.backup`，若需彻底回退至 v3 版本，先对各单库执行 `stop` 确认后台退出，再恢复 `.v3-*.backup` 并核对目标仓库 `docs/initiatives/` 下已生成的 Markdown 文档与远端写入记录。

## Risks, Assumptions, and Human Checkpoints

- **Risk — 并行前后端契约漂移**（中高）：`TASK-003` // `TASK-004` 与 `TASK-010` // `TASK-011` 分别在隔离工作树并行实现，若字段命名或 SSE 事件结构不一致会在合流时返工。缓解：在 `GATE-001` 与 `GATE-003` 强制提交并冻结 `api-contract-a.md` / `api-contract-b.md` 作为单一事实源，并在 `TASK-005` / `TASK-012` 执行真实联调全量验收。
- **Risk — 浏览器侧跨站/凭据暴露**（高）：`127.0.0.1` Web 服务若缺 `Host`/`Origin`/CSRF 校验易被恶意页面调用。缓解：`TASK-003` 与 `TASK-010` 设 `D2/M2`，强制自动化跨站与重放攻击测试 + 只读安全审阅代理核查，并作为 `GATE-002`/`GATE-004` 必检项。
- **Risk — 探索会话路径逃逸或源码提示词注入**（高）：无容器运行下直接读仓库写文档存在误写源码或读 `.env` 风险。缓解：`IMP-003` 独立零 Shell 进程 + `TASK-007` 独立安全文件引擎 8 类对抗测试 + `GATE-003` 100% 对抗注入阻断门禁。
- **Risk — 会话核心层回归**（高）：扩展 `CodexSession` 的 `onActivity` 与 `design` 角色可能影响既有 `main`/`worker` 稳定性。缓解：`TASK-001` 与 `TASK-008` 严守 `onEvent` 语义不变，以全量 `tests/codex-session.test.ts` 与 `tests/host-*.test.ts` 通过为底线。
- **Risk — 前端新子包依赖与构建漂移**（中）：首次引入 `web/` 子包可能影响离线复现。缓解：`IMP-002` 独立锁定 `web/package-lock.json`，并在 `TASK-004`/`TASK-005`/`TASK-011`/`TASK-012` 验证冷构建与静态产物托管。
- **Assumption — `0.171.0` 中间通知子集**：`0.172.0` 观察字段在 `0.171.0` 中可能部分缺失；在 `GATE-002` 真机走读中抓包核实并记录，缺失字段平滑降级至宿主生命周期信号。负责人：项目发起人。
- **Assumption — 独立 `designTransport` 在本地 `0.171.0` 下并发内存与启动开销可接受**：将在 `GATE-004` 真机实测并发运行 `main` + `design` 双零 Shell 进程验证；如开销过高可在后续小版本评估共享进程选项。负责人：项目发起人。

## Ready Queue

- `READY FOR AGENT`：`TASK-001`（基线 `f5c922f7fc44badf4a4290620bcad0bfcabd002e`、写入范围、测试、停止条件与交接完备）。
- `BLOCKED`：`TASK-002`～`TASK-012`（按依赖图、并发分组与 `GATE-001`～`GATE-003` 依次解锁）。
- 不启用异步或夜间无人值守队列（`IMP-001`）。

## Human Checkpoints

### GATE-001

Phase A 宿主契约与 `/api/v1` 共享接口契约冻结。前置：`TASK-001`、`TASK-002` 交接及只读审阅代理核查通过。证据：活动条目与 6 个 Phase A 新增命令请求/响应示例；冻结版 `docs/features/web-workbench/api-contract-a.md`（REST、SSE 事件、`afterSeq` 与错误码）；50 条/4 KiB/64 KiB/256 KiB 截断与脱敏单测通过；`review-submit` 幂等、`baseTree` 冲突、人工暂停优先权与零新增 Eval 断言通过；`retry` 与 `grant-check` 边界用例通过；全量 `npm test` 绿灯且既有命令零回归、SQLite 维持 `formatVersion = 3`。发起人确认后冻结契约并并行放行 `TASK-003` 与 `TASK-004`（`PG-PHASE-A-APP`）。

### GATE-002

Phase A 里程碑与真机浏览器走读门禁。前置：`TASK-003` // `TASK-004` 合流且 `TASK-005` 交接、只读安全审阅代理通过。证据：`AC-001`～`AC-004`、`AC-008`、`AC-010` 自动化集成测试与 `web/` Vitest/构建全绿；`docs/features/terminal-workbench/` 已按 `DEC-003` 清理；浏览器存储/网络零单库密钥与跨站拒绝验证通过；发起人在真实 macOS Safari/Chrome 上完成多仓库切换、中文 IME 输入、实时活动展开、Diff 批量行级批注提交、`grant` 异步核验与二次确认及真实 `0.171.0` 实时事件走读，记录于 `acceptance-phase-a.md`。发起人批准后由发起人将 `work/web-workbench-a` 合入 `master` 并并行放行 Phase B 底座（`TASK-006` 与 `TASK-007`）。

### GATE-003

Phase B 宿主安全、SQLite 升级与 `/api/v1` Phase B 共享契约冻结。前置：`TASK-006` // `TASK-007` 合流、`TASK-008`、`TASK-009` 交接及只读安全审阅代理通过。证据：v3→v4 自动 `VACUUM INTO` `0600` 备份与 `domain_*` 零改动回归通过；`design` 独立零 Shell 进程环境变量无 GitHub 凭据；针对 `.env`、符号链接逃逸、改源码、跨主题写与提示词注入的对抗用例 100% 硬拦截；轻问答 `reply` 零建单、开放话题与快速路径插单零串线；`initiative-approve` SHA-256 哈希过期阻断与 `initiative-spawn` 幂等建单及 `/trace` 双向追溯通过；冻结版 `docs/features/web-workbench/api-contract-b.md`；全量 `npm test` 绿灯。发起人确认后冻结 Phase B 契约并并行放行 `TASK-010` 与 `TASK-011`（`PG-PHASE-B-APP`）。

### GATE-004

Phase B 最终发版与合入验收门禁。前置：`TASK-010` // `TASK-011` 合流且 `TASK-012` 交接、只读安全审阅代理通过。证据：`AC-001`～`AC-010` 全量自动化测试与前端构建/单测全绿；`acceptance.md` 与 `README.md` 更新完备；发起人在真实 macOS 浏览器与 `0.171.0` 环境下完成「讨论下达人知识图谱 → 沉淀文档 → 文档面板审阅批准 → 预览勾选派生多张编码工单 → 审 Diff 批注修复 → PR 交付」端到端走读并确认双零 Shell 进程稳定。发起人批准后由发起人将 `work/web-workbench-b` 合入 `master`。

## Completion Gate

`GATE-002`（Phase A 里程碑）与 `GATE-004`（Phase B 终验）全部通过：规格 v0.1 全部 48 条强制需求与 `AC-001`～`AC-010` 均有可验证的测试或真机走读证据；后端 `npm test` 与前端 `web/` 测试构建全绿；旧 `terminal-workbench` 目录清理完成且 `README.md` 与验收记录更新完毕；发起人明确批准合入 `master`。

## Human Approval

- Decision: Approved
- Approver: 项目发起人
- Approved plan version: 0.3
- Specification version: 0.1
- Repository base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
- Approval evidence: 2026-12-18 15:29 发起人明确指令「/teamwork 批准，并实施」
- Conditions and accepted risks: 两段分支交付并采用「协调者 + 最高 2 路隔离写入车道 + 1 路常驻只读审阅代理」协同推进（`PG-PHASE-A-APP`、`PG-PHASE-B-FOUNDATION`、`PG-PHASE-B-APP` 三组零重叠并行），不启用夜间无人值守；过程明细仅内存态；Phase A 与 Phase B 均须经真机浏览器与真实 Codex 0.171.0 走读后方可由发起人合入 master。
