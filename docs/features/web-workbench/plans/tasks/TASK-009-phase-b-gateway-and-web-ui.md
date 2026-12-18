# TASK-009 · Phase B Web Gateway 代理扩展与文档审批工作面板

ID: TASK-009
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007、FR-008、FR-009、FR-010、BR-001、BR-006、BR-007、BR-008、IR-002、IR-003、AI-001、AI-003、SEC-004、SEC-006、NFR-002、OBS-002、AC-005、AC-007、AC-008
Depends on: TASK-008, GATE-003
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Large
Expected agent cycles: 3–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383
Branch: work/web-workbench-b，自 GATE-003 冻结修订续接
Worktree: 相邻目录 codex-orchestration-web-workbench-b，单写入者
Expected write set: src/web/gateway.ts、src/web/pool.ts、web/src/*（主题导航、轻问答与探索回复渲染、右侧文档与审批面板、Plan 派生工单勾选微调确认弹层、双向追溯跳转）、新建 tests/web-gateway-phase-b.test.ts、扩展 web/src/**/*.test.tsx
Protected files/surfaces: 根 package.json、src/core/*、src/host/*（冻结后的 Phase B 契约）、src/codex/*、src/terminal/*、src/cli.ts
Shared contracts: 消费 GATE-003 冻结的 6 个 Phase B 宿主命令并透传至 /api/v1 REST 与 SSE
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人
Human checkpoint: 与 TASK-010 合并在 GATE-004 完成最终走读

## Objective

在 Local Web Gateway 透传全部 Phase B 主题与审批接口及 SSE 实时事件，并在 `web/` 前端补齐左侧 Initiative 导航、对话流轻问答/探索回复区分，以及右侧「文档与审批」工作面板（安全渲染 `intent.md`/`spec.md`/`plan.md`、展示审批与 SHA-256 过期状态、提供 Plan 派生工单勾选微调二次确认弹层及主题与工单双向跳转）。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-007`～`FR-010`、`IR-002`、`IR-003`、`AI-001`、`AI-003`、`SEC-004`、`SEC-006`、`OBS-002` 与[主计划](../../plan.md)。
- 依赖 `GATE-003` 冻结的 6 个 Phase B 宿主命令与 Phase A 已落地的 `src/web/*` 及 `web/` 工作台骨架。

## Implementation Boundary

- Must change：
  - `src/web/gateway.ts` 与 `src/web/pool.ts`：新增 `/api/v1/repos/:repoKey/initiatives` 及详情、发消息、审批、派生、归档同源代理路由（全部写操作复用既有 Cookie + CSRF + 目标 `repository` 校验），SSE 流新增主题状态/文档变更及探索活动摘要推送；旧宿主 `legacy` 模式下明确标记 Phase B 面板不可用；
  - `web/src/*`：
    - 左侧导航新增当前仓库的 Initiative 列表与阶段徽章（含待审批提醒），支持一键在主题面板与工单面板间双向跳转；
    - 中部对话流清晰区分普通轻问答回复、探索会话回复与编码工单回执，并继续保持唯一持续对话入口；
    - 右侧工作面板新增「文档与审批」标签页：列出受控目录文档、复用 `marked` + `dompurify` 安全渲染 Markdown（零脚本执行）、展示当前审批状态（未批 / 已批有效 / 文档已变更须重批）、提供主题内续接输入与归档操作；
    - 批准 `plan.md` 时弹出二次确认弹层：展示宿主返回的 1～N 张待派生编码工单标题与 Mandate 范围清单，支持勾选/取消勾选与微调范围，仅点击最终确认后携带稳定幂等键调用 `initiative-spawn`；
    - 在工单聚焦面板展示所属 Initiative 链接与审批哈希追溯信息；全部被动浏览切换产生零写/模型请求。
- May change：调整右侧工作面板标签切换布局以平滑容纳「实时活动」「工单与 Diff」「文档与审批」三类视图。
- Must not change：Phase A 已验收的鉴权安全边界、Diff 批量批注与 `grant` 二次确认交互、根 `package.json` 与后端宿主契约。

## Planned Steps

1. 在 `src/web/gateway.ts` 与 `src/web/pool.ts` 接入 6 个 Phase B 同源代理路由与 SSE 主题事件转发，编写 `tests/web-gateway-phase-b.test.ts` 验证 CSRF/目标库校验、幂等透传与旧宿主降级。
2. 在 `web/` 实现左侧主题导航、对话流回复样式扩展与右侧「文档与审批」安全渲染面板。
3. 实现 `plan.md` 批准后的「待派生工单清单预览、勾选微调与二次确认」弹层及主题/工单双向追溯跳转。
4. 补充 Vitest + jsdom 单测覆盖文档 XSS 消毒、审批哈希过期提示、未确认弹层零派生请求、勾选微调提交幂等键与被动切换零写调用；运行 `npm --prefix web run test`、`npm --prefix web run build` 与根 `npm test`。

## Tests and Evals

- Commands：`node --test tests/web-gateway-phase-b.test.ts`、`npm --prefix web run test`、`npm --prefix web run build` 及 `npm test`。
- Required cases：Phase B 写接口无 CSRF 或跨站 `Origin` 403 拒绝；含恶意 script/`javascript:` 的 `spec.md` 渲染零脚本执行；文档状态为 `stale` 时禁用基于旧审批直接派生并提示重新批准；`plan` 派生弹层取消时零 `initiative-spawn` 调用，微调勾选后提交携带精确清单与幂等键；被动切换主题与文档产生零新增写请求；旧宿主库自动隐藏/提示 Phase B 不可用。
- Pass thresholds：前端单测、构建与后端全部测试 100% 通过。

## Completion Evidence

提交修订号、改动文件清单、全部测试与构建输出，以及无内联脚本符合 CSP 的 `web/dist/` 核查结果。

## Stop Conditions

前端 Markdown 渲染引入违反 `SEC-004` CSP 的依赖；需要修改冻结后的 Phase B 宿主契约；Phase A 既有 Diff 或 `grant` 单测出现回归。出现任一情况停止并交发起人决策。

## Risks and Escalation

面板标签增加后需防止窄视口布局拥挤或草稿切换丢失，须保持按「仓库 + 目标」独立持久化的草稿键并经单测断言。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、改动清单、测试与构建输出。`TASK-010` 从该修订续接。
