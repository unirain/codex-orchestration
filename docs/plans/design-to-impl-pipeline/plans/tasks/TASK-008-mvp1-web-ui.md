# Task Plan: MVP-1 Web SPA 校验/冷评测、豁免、Deliverable/GATE 与收窄弹层 UI

ID: TASK-008
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007, FR-008, FR-009, FR-010, FR-011, BR-006, BR-009, IR-003, AI-001, OBS-001, AC-004, AC-006, AC-007
Depends on: TASK-006, GATE-002
Parallel group: PG-MVP1-APP
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 2 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 2-4
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp1-ui
Worktree: codex-orchestration-d2i-mvp1-ui
Expected write set: `web/src/App.tsx`, `web/src/styles.css`, `web/src/types.ts`, `web/src/api/client.ts`, `web/src/state/useWorkbenchStore.ts`, `web/src/components/DocumentsPanel.tsx`, `web/src/components/Modals.tsx`, `web/src/components/ControlPanel.tsx`, `web/src/components/TracePanel.tsx`, `web/src/test/contractFixture.ts`, `web/src/PhaseB.test.tsx`, `web/src/Mvp1.test.tsx`
Protected files/surfaces: `src/*`, `tests/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp1 / 项目发起人
Human checkpoint: GATE-003

## Objective

严格消费 `GATE-002` 冻结的 `api-contract-mvp1.md`，在 Web 工作台前端实现 MVP-1 全套纯平低密度交互：结构校验徽章与冷上下文 `readiness-eval` 报告原文抽屉、前置阶段/校验/评估显式豁免弹窗、Deliverable DAG 与人工 `GATE` 审批卡片、兄弟 PR `behindBase` 落后提示、`blocked_upstream` 恢复入口、派单弹层级联依赖校验与扩权禁区，以及 7 角色模型/token 展示，并完成 2–3 轮浏览器截图视觉闭环。

## Execution Context

在 `GATE-002` 冻结 `api-contract-mvp1.md` 后与 `TASK-007`（`src/web/*`）并行执行，写边界完全隔离于 `web/` 内。保持既有纯平低密度视觉、明暗双主题、DOMPurify 消毒、中文 IME 保护与被动浏览零模型调用。

## Implementation Boundary

- Must change:
  - `web/src/App.tsx` 与 `web/src/styles.css`：向 `DocumentsPanel`/`ControlPanel`/`TracePanel` 透传 MVP-1 回调 props、挂载豁免/基线冲突/升级版 `SpawnTicketsModal` 弹窗，并在全局唯一样式表 `styles.css` 中补齐纯平低密度评测抽屉、DAG 卡片、`GATE` 徽章与窄屏响应式样式。
  - `web/src/types.ts`、`web/src/api/client.ts`、`web/src/state/useWorkbenchStore.ts`：按 `api-contract-mvp1.md` 扩展类型、幂等写方法（`waive`、`runEval`、`approveGate`、`previewPlan`、7 角色 `setRoleModel`）与状态管理（被动切换不触发任何 POST）。
  - `web/src/components/DocumentsPanel.tsx`：展示每文档结构校验状态、冷上下文 `readiness-eval` 评分/结论/原文报告抽屉、前置阶段与评估豁免按钮及审计记录、Deliverable DAG 与人工 `GATE` 审批卡片、`behindBase` 与 `blocked_upstream` 提示与人工恢复入口。
  - `web/src/components/Modals.tsx`：升级派单确认弹层渲染单一源头 Deliverable/`GATE`/写边界/`protectedFiles`，支持勾选合规子集与收窄说明；取消勾选上游 Deliverable 时自动级联禁用下游依赖；明确锁定写路径、`protectedFiles` 与 `GATE` 为不可扩权/不可删除只读字段；展示基线冲突裁决弹窗。
  - `web/src/components/ControlPanel.tsx` 与 `web/src/components/TracePanel.tsx`：扩展展示全 7 角色模型选择器与累计 token/耗时归因。
  - `web/src/test/contractFixture.ts`、`web/src/PhaseB.test.tsx` 与 `web/src/Mvp1.test.tsx`（新）：基于冻结契约更新 `PhaseB.test.tsx` 中旧平铺派单弹层交互用例以对齐 Deliverable/`GATE` 收窄弹层（保持 XSS、被动零 POST、stale 阻断与幂等取消断言不弱化），并补充完整 MVP-1 Vitest + React Testing Library 交互与安全测试。
- May change: 上述 `web/src/*` 文件。
- Must not change: 任何后端 `src/*` 与 `tests/*` 文件。

## Planned Steps

1. 更新 `web/src/types.ts`、`web/src/api/client.ts`、`web/src/state/useWorkbenchStore.ts` 与 `web/src/test/contractFixture.ts` 对齐 `api-contract-mvp1.md`。
2. 更新 `web/src/App.tsx`、`web/src/styles.css`、`DocumentsPanel.tsx`、`Modals.tsx`、`ControlPanel.tsx`、`TracePanel.tsx` 的 MVP-1 视图、props 接线与交互护栏。
3. 同步更新 `web/src/PhaseB.test.tsx` 并编写 `web/src/Mvp1.test.tsx`，运行 `npm --prefix web run test` 与 `npm --prefix web run build`。
4. 使用浏览器截图工具在桌面 `1440x900` 与窄屏 `390x844`、明暗双主题及默认/加载/错误/长路径态下执行 2–3 轮视觉反馈闭环（截图存 `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp1-*.png`，不入库）。

## Tests and Evals

- Test files to add/update: `web/src/test/contractFixture.ts`, `web/src/PhaseB.test.tsx`, `web/src/Mvp1.test.tsx`
- Test layers & real/mock boundary: Unit + Functional + UI Component + Visual；Vitest + jsdom 消费冻结契约夹具，严禁绕过 DOMPurify 消毒与级联依赖校验逻辑。
- Commands: `npm --prefix web run test` && `npm --prefix web run build`（健康信号：全部测试通过、`0 failed`、`tsc --noEmit && vite build` 退出码 `0`）。
- Required cases: 被动切换文档/评测报告零 POST；XSS 恶意 payload 在评测报告与文档渲染中完全消毒；取消勾选上游 Deliverable 级联阻止孤立勾选下游；尝试扩写边界/删保护面/跳 `GATE` 被阻断；`behindBase`、`blocked_upstream` 与基线冲突裁决提示准确呈现；7 角色模型切换与 `legacy` 置灰正确；中文 IME 组合回车不误提交。
- Deferred to Verifying (independent-test): 与真实 Gateway + 单库宿主的端到端联调及外环真机浏览器核查在 `TASK-009` 与 `Verifying` 完成。
- Pass thresholds: 全部前端 Vitest 单测与冷构建 100% 绿灯，视觉截图无布局遮挡/溢出与控制台报错。

## Completion Evidence

变更 diff、Vitest 与 Vite 构建输出、2–3 轮本地视觉截图路径清单（不提交至 Git）及交接报告。

## Stop Conditions

若冻结版 `api-contract-mvp1.md` 无法满足 UI 必需字段或存在状态歧义，立即暂停并反馈协调者，不自行猜字段。

## Risks and Escalation

风险：`DocumentsPanel.tsx` 与 `Modals.tsx` 信息过密破坏纯平低密度视觉基线；缓解：将完整评测报告与结构化明细收纳入按需展开抽屉并用 2–3 轮桌面/窄屏截图实测校验。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-007` 合流至 `work/design-to-impl-mvp1` 后解锁 `TASK-009`。
