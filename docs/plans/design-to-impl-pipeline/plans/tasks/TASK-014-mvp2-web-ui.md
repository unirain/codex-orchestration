# Task Plan: MVP-2 Web SPA 修订历史、显式替换、Verifier 抽屉与集成分支 UI

ID: TASK-014
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-015, BR-005, BR-007, BR-008, IR-003, AI-004, OBS-001, AC-008, AC-009, AC-011
Depends on: TASK-012, GATE-004
Parallel group: PG-MVP2-APP
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 2 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 2-4
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp2-ui
Worktree: codex-orchestration-d2i-mvp2-ui
Expected write set: `web/src/App.tsx`, `web/src/styles.css`, `web/src/types.ts`, `web/src/api/client.ts`, `web/src/state/useWorkbenchStore.ts`, `web/src/components/DocumentsPanel.tsx`, `web/src/components/DiffPanel.tsx`, `web/src/components/Modals.tsx`, `web/src/components/ControlPanel.tsx`, `web/src/components/TracePanel.tsx`, `web/src/test/contractFixture.ts`, `web/src/Mvp2.test.tsx`
Protected files/surfaces: `src/*`, `tests/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp2 / 项目发起人
Human checkpoint: GATE-005

## Objective

严格消费 `GATE-004` 冻结的 `api-contract-mvp2.md`，在 Web 工作台前端实现 MVP-2 交互闭环：不可变修订历史切换器（发起 `rev-2`、取消草稿还原确认、高亮受新版影响的在途 Ticket）、显式「替换建新单」二次确认弹层（明示终止旧单且保留远端 PR 由人关闭、可选附带旧单改动参考）、两段式 `Verifier` 状态/返工轮次/报告原文抽屉与显式豁免入口，以及远端集成分支二次确认弹层（核对仓库全名 + 专用账号 + 分支名），并完成 2–3 轮浏览器截图视觉闭环。

## Execution Context

在 `GATE-004` 冻结 `api-contract-mvp2.md` 后与 `TASK-013`（`src/web/*`）并行执行，写边界完全隔离于 `web/` 内。保持既有纯平低密度视觉、明暗双主题、DOMPurify 消毒与被动浏览零模型调用。

## Implementation Boundary

- Must change:
  - `web/src/App.tsx` 与 `web/src/styles.css`：向 `DocumentsPanel`/`DiffPanel`/`ControlPanel`/`TracePanel` 透传 MVP-2 修订、替换、`Verifier` 与集成分支回调 props、挂载「显式替换旧单」与「集成分支二次确认」弹层（保持新增可选字段向后兼容既有 `PhaseB.test.tsx`/`Mvp1.test.tsx`），并在 `styles.css` 补齐纯平低密度修订切换栏、`Verifier` 抽屉与二次确认弹层样式。
  - `web/src/types.ts`、`web/src/api/client.ts`、`web/src/state/useWorkbenchStore.ts`：按 `api-contract-mvp2.md` 扩展修订、替换、两段式验证与集成分支类型和幂等写操作。
  - `web/src/components/DocumentsPanel.tsx`：新增修订版历史切换器（`rev-1`/`rev-2`）、冻结解锁横幅、发起修订与取消修订草稿入口、受新版影响 Ticket 高亮与一键打开替换确认弹层、远端集成分支状态标识与开启入口。
  - `web/src/components/DiffPanel.tsx` 与 `web/src/components/TracePanel.tsx`：展示工单两段式 `Verifier` 进度（阶段 1 外环测试 / 阶段 2 只读实现漂移核查）、返工轮次（`1/2`、`2/2`、熔断）、`protectedFiles`/`fail-drift` 醒目裁决区（选项 A 坚持原设计 vs 选项 B 发起修订）、报告原文抽屉、显式豁免验证入口及 `supersededBy` 替代链追溯。
  - `web/src/components/Modals.tsx` 与 `web/src/components/ControlPanel.tsx`：新增「显式替换旧单」二次确认弹层（明示不自动关闭既有 GitHub PR、支持勾选附带旧单只读 patch 参考）与「创建/绑定远端集成分支」二次确认弹层（校验有效 `grant`、明示完整仓库名 + 专用账号 + 分支名）；在 `ControlPanel` 补齐 `Researcher` / `Verifier` 并发占用指示。
  - `web/src/test/contractFixture.ts` 与 `web/src/Mvp2.test.tsx`（新）：基于冻结契约编写完整 Vitest 交互、二次确认与 XSS 消毒测试。
- May change: 上述 `web/src/*` 文件。
- Must not change: 任何后端 `src/*` 与 `tests/*` 文件。

## Planned Steps

1. 更新 `web/src/types.ts`、`web/src/api/client.ts`、`web/src/state/useWorkbenchStore.ts` 与 `web/src/test/contractFixture.ts`。
2. 更新 `web/src/App.tsx`、`web/src/styles.css`、`DocumentsPanel.tsx`、`DiffPanel.tsx`、`Modals.tsx`、`ControlPanel.tsx`、`TracePanel.tsx` 的 MVP-2 视图、props 接线与二次确认护栏。
3. 编写 `web/src/Mvp2.test.tsx`，运行 `npm --prefix web run test` 与 `npm --prefix web run build`。
4. 使用浏览器截图工具在桌面 `1440x900` 与窄屏 `390x844`、明暗双主题及修订/熔断/二次确认弹层态下完成 2–3 轮视觉反馈闭环（截图存 `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-mvp2-*.png`，不入库）。

## Tests and Evals

- Test files to add/update: `web/src/test/contractFixture.ts`, `web/src/Mvp2.test.tsx`
- Test layers & real/mock boundary: Unit + Functional + UI Component + Visual；Vitest + jsdom 消费冻结契约夹具，严禁跳过二次确认取消分支或 DOMPurify 消毒校验。
- Commands: `npm --prefix web run test` && `npm --prefix web run build`（健康信号：`0 failed` 且构建退出码 `0`）。
- Required cases: 被动切换修订历史与验证报告抽屉零 POST；取消替换弹层或集成分支二次确认弹层零写请求；无 `grant` 时禁用远端创建集成分支并提示原因；`fail-drift` 与 `protectedFiles` 命中区清晰呈现 A/B 人工裁决入口；XSS 载荷在 `Verifier` 报告与 patch 摘要中完全消毒；桌面与窄屏视觉无溢出零控制台错误。
- Deferred to Verifying (independent-test): 与真实 Gateway/宿主的端到端验收及真机浏览器走读在 `TASK-015` 与 `Verifying` 完成。
- Pass thresholds: 全部前端单测与构建 100% 绿灯，视觉截图验收通过。

## Completion Evidence

变更 diff、Vitest 与 Vite 构建输出、2–3 轮本地视觉截图路径清单（不入库）及交接报告。

## Stop Conditions

若冻结版 `api-contract-mvp2.md` 缺少必要状态字段或与前端交互模型冲突，立即暂停反馈协调者。

## Risks and Escalation

风险：两段式 `Verifier` 报告与修订切换叠加导致右侧面板拥挤；缓解：采用按需抽屉与单行紧凑徽章并用桌面/窄屏截图实测迭代。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-013` 合流至 `work/design-to-impl-mvp2` 后解锁 `TASK-015`。
