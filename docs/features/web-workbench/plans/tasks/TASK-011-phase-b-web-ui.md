# TASK-011 · Phase B Web 前端文档审阅与 Plan 派生确认面板

ID: TASK-011
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007、FR-008、FR-009、FR-010、BR-006、BR-007、BR-008、IR-002、IR-003、AI-001、AI-003、SEC-004、SEC-006、NFR-002、OBS-002、AC-005、AC-007、AC-008
Depends on: TASK-009, GATE-003
Parallel group: PG-PHASE-B-APP
Parallelization class: Parallel-independent
Primary engineer: 项目发起人
Agent role/runtime: 本地前端工作台代理（builder-ui）+ 独立只读安全与交互审阅代理（auditor）
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 3–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-b-ui，自 GATE-003 冻结修订新建，验收通过后合入 work/web-workbench-b
Worktree: 相邻目录 codex-orchestration-web-workbench-b-ui（与 TASK-010 隔离，独立写入）
Expected write set: web/src/*（左侧单行主题导航、轻问答流式回复与 Design 探索 SSE 进度时间线、右侧扁平文档与审批面板、Plan 派生工单勾选微调确认弹层、主题与工单双向追溯跳转）、扩展 web/src/**/*.test.tsx
Protected files/surfaces: 根 package.json、src/*（归后端与 TASK-010 独占，严禁触碰）、Phase A 已验收 Diff 与 grant 核心交互
Shared contracts: 严格消费 GATE-003 冻结的 docs/features/web-workbench/api-contract-b.md（Phase B 同源 /api/v1 REST 与 SSE 扩展契约）
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人（协调者合流至 TASK-012）
Human checkpoint: 与 TASK-010 共同合流进入 TASK-012，并在 GATE-004 完成最终浏览器走读

## Objective

严格消费 `GATE-003` 冻结的 `docs/features/web-workbench/api-contract-b.md` 并遵循已确认的扁平低密度视觉与真实 SSE 等待交互基线（`IMP-004`），在 `web/` 前端补齐左侧单行 Initiative 导航、对话流轻问答流式直接回复与 Design 探索进度时间线，以及右侧「文档与审批」工作面板（安全渲染 `intent.md`/`spec.md`/`plan.md`、审批与 SHA-256 过期状态、Plan 派生工单勾选微调二次确认弹层与双向追溯跳转），与 `TASK-010`（Gateway Phase B）零文件重叠并行推进。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-007`～`FR-010`、`IR-002`、`IR-003`、`AI-001`、`AI-003`、`SEC-004`、`SEC-006`、`OBS-002` 与[主计划](../../plan.md) 的 `IMP-001`、`IMP-002`、`IMP-004`。
- 依赖 `GATE-003` 冻结的 `docs/features/web-workbench/api-contract-b.md` 与 Phase A 已合入的 `web/` 工作台骨架；与 `TASK-010` 在 `PG-PHASE-B-APP` 组内零文件重叠并行推进，Vitest 单测使用与 `api-contract-b.md` 一致的契约夹具。

## Implementation Boundary

- Must change：
  - `web/src/*`：
    - 左侧导航以单行扁平样式新增当前仓库的 Initiative 列表与精简待批计数，支持一键在主题面板与工单面板间双向跳转；
    - 中部无边框对话流以极轻标签区分轻问答流式直接回复、Design 探索多阶段 SSE 进度时间线（带计时与随时可中断）与编码工单回执，并继续保持唯一持续对话入口；
    - 右侧工作面板新增「文档」标签页：顶部极简文字阶段线、切换文档带轻量骨架过渡、复用 `marked` + `dompurify` 安全渲染 Markdown（零脚本执行）、展示当前审批状态（未批 / 已批有效 / 文档已变更须重批）、提供主题内续接输入与归档操作；
    - 批准 `plan.md` 时弹出二次确认弹层：展示宿主返回的 1～N 张待派生编码工单标题与 Mandate 范围清单，支持勾选/取消勾选与微调范围，仅点击最终确认后按钮进入「提交 Engine 事务中…」进行态并携带稳定幂等键调用 `initiative-spawn`；
    - 在工单聚焦面板展示所属 Initiative 链接与审批哈希追溯信息；旧宿主 `legacy` 仓库自动隐藏/提示 Phase B 不可用；全部被动浏览切换产生零写/模型请求；
  - 扩展 `web/src/**/*.test.tsx` 覆盖全部 Phase B 前端交互、安全与零额外调用断言。
- May change：调整右侧工作面板标签切换布局以平滑容纳「文档」「Diff」「过程」视图，并确保窄视口折叠抽屉下草稿不丢。
- Must not change：`src/*` 后端代码、根 `package.json`、Phase A 已验收的 Diff 批量批注与 `grant` 二次确认交互。

## Planned Steps

1. 核对 `docs/features/web-workbench/api-contract-b.md`，扩展前端 API/SSE 客户端与按「仓库 + 目标」独立持久化的草稿状态层。
2. 实现左侧单行主题导航、对话流轻问答流式回复/Design 进度时间线样式扩展，以及右侧扁平「文档与审批」安全渲染面板。
3. 实现 `plan.md` 批准后的「待派生工单清单预览、勾选微调与二次确认」弹层及主题/工单双向追溯跳转。
4. 补充 Vitest + jsdom 单测（基于 `api-contract-b.md` 契约夹具）覆盖文档 XSS 消毒、审批哈希过期阻断、未确认弹层零派生请求、勾选微调提交幂等键、`legacy` 降级提示与被动切换零写调用；运行 `npm --prefix web run test` 与 `npm --prefix web run build`。

## Tests and Evals

- Commands：`npm --prefix web run test`、`npm --prefix web run build` 及根 `npm test`（确认未触碰根代码）。
- Required cases：含恶意 script/`javascript:` 的 `spec.md` 渲染零脚本执行；文档状态为 `stale` 时禁用基于旧审批直接派生并提示重新批准；`plan` 派生弹层取消时零 `initiative-spawn` 调用，微调勾选后提交携带精确清单与幂等键；被动切换主题与文档产生零新增写请求；`legacy` 仓库自动隐藏/提示 Phase B 不可用；构建产物 `web/dist/index.html` 无内联脚本符合 CSP。
- Pass thresholds：前端单测、冷构建与根 `npm test` 100% 通过。

## Completion Evidence

提交修订号、改动文件清单、与 `api-contract-b.md` 一致性核对记录、Vitest 与 Vite 构建输出，以及无内联脚本符合 CSP 的 `web/dist/` 核查结果。

## Stop Conditions

前端 Markdown 渲染引入违反 `SEC-004` CSP 的依赖；需要修改冻结后的 `api-contract-b.md` 或后端代码；Phase A 既有 Diff 或 `grant` 单测出现回归。出现任一情况停止并交发起人决策。

## Risks and Escalation

面板标签增加后需防止窄视口布局拥挤或草稿切换丢失，须保持按「仓库 + 目标」独立持久化的草稿键并经单测断言；完成后经只读审阅代理复核视觉扁平原则与 XSS 消毒，再由协调者与 `TASK-010` 合流至 `work/web-workbench-b`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、改动清单、测试与构建输出。协调者将其与 `TASK-010` 合流至 `work/web-workbench-b` 后解锁 `TASK-012`。
