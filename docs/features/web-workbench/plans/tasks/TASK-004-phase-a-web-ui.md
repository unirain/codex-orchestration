# TASK-004 · Phase A Web 前端 SPA：三栏工作台、实时活动流与 Diff 批量审阅

ID: TASK-004
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001、FR-002、FR-003、FR-004、FR-005、FR-006、BR-001、BR-002、BR-004、BR-005、DR-004、IR-003、AI-001、AI-003、SEC-001、SEC-002、SEC-004、NFR-001、NFR-002、NFR-004、OBS-001、AC-001、AC-002、AC-003、AC-004、AC-008
Depends on: TASK-003
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Large
Expected agent cycles: 3–5 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383
Branch: work/web-workbench-a，自 TASK-003 提交续接
Worktree: 相邻目录 codex-orchestration-web-workbench-a，单写入者
Expected write set: 新建 web/package.json、web/package-lock.json、web/vite.config.ts、web/tsconfig.json、web/index.html、web/src/*（状态管理、API/SSE 客户端、三栏布局、对话流与活动卡片、工单聚焦与自研轻量 Diff/批注面板、控制与 grant 确认弹层、Markdown 安全渲染）、web/src/**/*.test.tsx
Protected files/surfaces: 根 package.json 与 package-lock.json（不新增根依赖）、src/core/*、src/host/*、src/codex/*、src/terminal/*、src/cli.ts
Shared contracts: 消费 TASK-003 的 /api/v1 REST、/api/v1/stream SSE 与 /auth/exchange 协议
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/web-workbench-a，项目发起人
Human checkpoint: 与 TASK-005 合并在 GATE-002 完成浏览器走读

## Objective

在独立子目录 `web/` 下实现基于 Vite + React + TypeScript 的 Phase A Local Web 工作台 SPA，提供多仓库导航、唯一持续对话流与 SSE 摘要活动、工单聚焦与自研轻量行号/Split Diff 批量批注审阅、全套闭环控制与二次确认 `grant`、严格 XSS 消毒与中文 IME 草稿保护，并输出至 `web/dist/` 供 Gateway 同源托管。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-001`～`FR-006`、`DR-004`、`AI-001`、`AI-003`、`SEC-002`、`SEC-004`、`NFR-001`、`NFR-002` 与[主计划](../../plan.md) 的 `IMP-002`。
- 依赖 `TASK-003` 提供的同源 `/api/v1` REST、SSE 与 Cookie+CSRF 鉴权机制；严禁在前端保存或接触任何单库 Bearer 密钥。
- 设计须严格使用纯 HTTP/SSE 通信（零 Node 专属内联假设），确保未来封装桌面端直接复用。

## Implementation Boundary

- Must change：
  - 初始化独立 `web/` 子包（React + TypeScript + Vite + `marked` + `dompurify` + Vitest/jsdom，锁定 `web/package-lock.json`），构建输出 `web/dist/`；
  - 实现启动令牌交换与内存态 CSRF 令牌管理（URL 令牌换 Cookie 后立即 `history.replaceState` 清理地址栏）；
  - 实现响应式三栏工作台（宽屏三栏，窄于 1024px 侧栏与右面板可折叠；单仓库配置收拢选库区），顶栏常驻目标仓库名、连接/降级态、`remoteWrites` 高亮、槽位与累计 token；
  - 实现中部唯一持续对话流（用户消息、系统/Main 回执、工单结果、紧凑可展开实时活动摘要卡片、主动浮现 `host_faults` 与 `deniedTargets`）、底部多行输入区（正确处理 `compositionstart`/`compositionend` 防止中文 IME 回车误发，按仓库持久化草稿至 `localStorage`，定向答复模式横幅与一键退出）；
  - 实现右侧工单聚焦与自研轻量 Unified/Split Diff 审阅面板（变更文件清单、按需加载单文件 Diff 与截断提示、逐行添加/编辑/删除审阅批注并按「仓库 + 工单」持久化至 `localStorage`、点击批量提交携带稳定幂等键与 `baseTree`、`baseTree` 冲突与人工暂停提示弹层、暂停/继续/重试/清理片段/切换模型控制条、先 `grant-check` 再弹窗核对仓库名与专用账号的 `grant` 二次确认与 `revoke`）；
  - Markdown 渲染强制经 `marked` + `dompurify` 消毒禁止内联脚本与 `javascript:` 协议，Diff 全部纯文本节点渲染，高频 SSE 更新合并节流渲染防止丢失输入框与批注草稿。
- May change：提供清晰简洁的中文界面样式与键盘快捷操作，保持与 Phase B 文档面板插槽扩展兼容。
- Must not change：根 `package.json`、`src/` 下后端与 CLI 代码；不得在浏览、切换面板、展开活动、查 Diff 或暂存批注时发起任何写/模型请求。

## Planned Steps

1. 搭建 `web/` 独立 Vite + React + TS + Vitest 子包，锁定依赖并验证 `npm --prefix web run build` 输出至 `web/dist/`。
2. 实现纯 HTTP/SSE API 客户端、地址栏一次性令牌清理、CSRF 透传与按仓库隔离的 `localStorage` 草稿/批注状态层。
3. 实现顶栏、左侧多仓库/工单导航、中部持续对话流（安全 Markdown 渲染、可展开活动摘要、IME 安全输入与定向答复）及窄屏响应式折叠。
4. 实现右侧工单聚焦控制面板、`grant` 二次确认弹层及自研轻量 Diff 与批量行级批注面板（含 `baseTree` 冲突与人工暂停交互）。
5. 编写 Vitest + jsdom 单测覆盖 XSS 消毒、中文 IME 组合回车、200 条高频 SSE 更新草稿不丢、批量批注暂存零写请求、暂停与冲突提示、`grant` 取消/确认与窄屏可达性；运行 `npm --prefix web run test`、`npm --prefix web run build` 与根 `npm test`。

## Tests and Evals

- Commands：`npm --prefix web run test`、`npm --prefix web run build` 及 `npm test`。
- Required cases：恶意 script 标签与 `javascript:` 链接经渲染后零脚本执行；中文 IME 组合态按 Enter 不发送消息；连续注入 200 条 SSE 活动事件时输入框中文草稿与暂存 Diff 批注无损且不跳焦；暂存/编辑/删除多条 Diff 批注期间发起零写请求；批量提交携带单次幂等键与 `baseTree`，冲突返回保留草稿并展示选择，暂停工单仅允许保存；`grant` 弹窗展示仓库名与专用账号且取消不调 `grant`；`legacy` 仓库禁用不支持操作并清晰提示；窄视口下所有核心操作可达。
- Pass thresholds：前端单测、冷构建与根 `npm test` 100% 通过。

## Completion Evidence

提交修订号、`web/` 文件清单、依赖锁定文件变更、Vitest 与 Vite 构建完整输出、以及无内联脚本符合 CSP 的构建产物 `web/dist/index.html` 核对结果。

## Stop Conditions

构建产物需要违反 `SEC-004` CSP（例如要求 `unsafe-inline` 脚本）才能运行；需要修改根 `package.json` 或放宽 Gateway 安全策略；离线环境无法安装已选定依赖。出现任一情况暂停并上报发起人。

## Risks and Escalation

高频 SSE 渲染易导致输入框失焦或性能抖动，须采用批量状态合并与独立输入受控边界；若选定渲染库与严格 CSP 冲突，立即停止并上报发起人调整。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、前端目录与构建命令、测试输出、已知浏览器走读检查点。`TASK-005` 从该修订续接。
