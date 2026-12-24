# Task Plan: 全链审批新鲜度、不可变 /handoff/:ro 冻结挂载与层级文档面板

ID: TASK-002
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-005, FR-006, DR-001, DR-002, DR-003, IR-003, IR-004, SEC-004, NFR-003, AC-003
Depends on: TASK-001
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: Builder (Codex / Antigravity)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp0
Worktree: codex-orchestration-d2i-mvp0
Expected write set: `src/host/handoff.ts`, `src/host/initiatives.ts`, `src/host/runtime.ts`, `src/executor/runtime.ts`, `web/src/types.ts`, `web/src/state/useWorkbenchStore.ts`, `web/src/components/DocumentsPanel.tsx`, `web/src/styles.css`, `web/src/test/contractFixture.ts`, `web/src/PhaseB.test.tsx`, `tests/initiative-approval.test.ts`, `tests/handoff-mount.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts`, `tests/web-gateway-phase-b.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/workspace.ts`, `src/host/delivery.ts`, `src/host/github.ts`, `src/host/storage.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `manifest.json` (`/handoff/manifest.json`), `initiative-show` / `initiative-approve` (`__plan_bundle__`) / `initiative-spawn`
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp0 / 项目发起人
Human checkpoint: GATE-001

## Objective

在零 SQLite 升版（保持 `formatVersion = 4`）的前提下，补全 `initiative-approve`（`__plan_bundle__`）与 `initiative-spawn` 的全链已存在上游文档新鲜度校验，冻结不可变交接快照至 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/` 并以 `/handoff/:ro` 挂载进 Worker 容器，同时更新前端 `DocumentsPanel` 支持相对子目录层级展示与审批状态提示。

## Execution Context

依赖 `TASK-001` 的安全相对子目录与 `computePlanBundleSha256`。依据 `spec.md` v0.3 `FR-006`、`DR-001`、`DR-002`（MVP-0 保持 v4）、`IR-003`、`IR-004`、`SEC-004` 及审批携带约束（MVP-0 对既有 `plan.md` 单文件旧审批 fail-closed 要求一次性按 `__plan_bundle__` 重批；`manifest.json` 置 `allowedTestPaths: []`）。

## Implementation Boundary

- Must change:
  - `src/host/handoff.ts`（新）：在 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/`（目录 `0700`、文件 `0600`）原子写入不可变冻结快照（`manifest.json`、已批准 `intent.md`/`spec.md`/`plan.md`/`plans/**/*.md`、空 `upstream-reports/`），并校验路径安全。
  - `src/host/initiatives.ts` 与 `src/host/runtime.ts`：`initiative-show` 返回层级相对路径文档树、`intentSha256`/`specSha256`/`planBundleSha256`、`chainValid`、`staleDocs`；明确定义 HTTP/宿主线级契约——批准规划聚合包时调用方经 `POST /api/v1/repos/{repo}/initiatives/{id}/approve`（及宿主命令 `initiative-approve`）直接提交 `docPath: '__plan_bundle__'` 与 `sha256: planBundleSha256`，宿主将记录写入 `host_initiative_approvals(docPath = '__plan_bundle__')` 并对直接传入 `docPath: 'plan.md'` 的审批请求返回 `400` / `INVALID_PLAN_APPROVAL_TARGET`（fail-closed）；对数据库中遗留的旧单文件 `docPath = 'plan.md'` 审批记录标记需一次性按 `__plan_bundle__` 重批；`initiative-spawn` 强制校验全部已存在上游门禁文档均 `valid`（否则阻断），冻结快照并在 Worker 首轮 prompt 引用 `/handoff/manifest.json` 与 `/handoff/plan.md`。
  - `src/executor/runtime.ts`：`openTicketRuntime` 支持可选 `handoffDir`，利用既有 `bind(handoffDir, '/handoff', true)` 挂载只读目录；确认快照源位于 `{stateDir}` 且非符号链接。
  - `web/src/types.ts`、`web/src/state/useWorkbenchStore.ts`、`web/src/components/DocumentsPanel.tsx` 与 `web/src/styles.css`：前端审批规划目录时统一发送 `docPath: '__plan_bundle__'` + `sha256: planBundleSha256`；更新 `approveInitiativeDoc` 与 `openSpawnModalFromPlan` 识别 `__plan_bundle__` 与 `chainValid`/`staleDocs`；在 `DocumentsPanel` 与 `styles.css` 支持展示嵌套相对路径文档树、聚合 `plan` 审批状态与上游 `stale` 阻断提示（保持纯平低密度风格与 DOMPurify 消毒）。
  - `tests/web-workbench-phase-b.test.ts`、`tests/web-gateway-phase-b.test.ts`、`web/src/test/contractFixture.ts` 与 `web/src/PhaseB.test.tsx`：将既有 Phase B 规划审批夹具从 `docPath: 'plan.md'` 对齐至 `docPath: '__plan_bundle__'` + `planBundleSha256`，同时补充旧 `plan.md` 审批 fail-closed 负例测试（严禁弱化任何安全/幂等/XSS 断言）。
- May change: 对应后端与前端单元测试。
- Must not change: 不修改 `src/host/storage.ts`（`formatVersion` 必须维持 `4`）、不修改 `src/core/*`、`src/host/delivery.ts`、`src/executor/workspace.ts`。

## Planned Steps

1. 实现 `src/host/handoff.ts` 不可变快照冻结与校验逻辑。
2. 更新 `src/host/initiatives.ts` 与 `src/host/runtime.ts`：实现 `__plan_bundle__` 审批、全链已存在上游新鲜度校验、旧审批 fail-closed 及 Worker 首轮 prompt `/handoff/` 引用。
3. 更新 `src/executor/runtime.ts` 支持 `handoffDir` 只读 bind mount 并添加容器/挂载参数测试。
4. 更新 `web/src/types.ts`、`web/src/state/useWorkbenchStore.ts`、`web/src/components/DocumentsPanel.tsx`、`web/src/styles.css`、`web/src/test/contractFixture.ts`、`web/src/PhaseB.test.tsx` 以及 `tests/web-workbench-phase-b.test.ts` / `tests/web-gateway-phase-b.test.ts`，并执行 2–3 轮 UI 浏览器截图视觉核查（截图存 `.codex/tickets/reviews/screenshots/`，不入库）。

## Tests and Evals

- Test files to add/update: `tests/handoff-mount.test.ts`, `tests/initiative-approval.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts`, `tests/web-gateway-phase-b.test.ts`, `web/src/test/contractFixture.ts`, `web/src/PhaseB.test.tsx`
- Test layers & real/mock boundary: Unit + Functional + Integration + UI Component；真实临时 SQLite 与 `{stateDir}`，在有 Docker 环境下验证真实 `--mount ...,readonly` 写入被内核拒绝，同时在离线测试中校验 Docker CLI 挂载参数与 `manifest.json` 完整性。
- Commands: `node --test tests/handoff-mount.test.ts tests/initiative-approval.test.ts tests/design-session.test.ts tests/web-workbench-phase-b.test.ts tests/web-gateway-phase-b.test.ts` && `npm test` && `npm --prefix web run test` && `npm --prefix web run build`（健康信号：`0 failed` 且 `build` 退出码 `0`）。
- Required cases: 修改已批 `spec.md` 使 `stale` 后 `initiative-spawn` 强制阻断；仅含 `plan.md` 旧主题经 `__plan_bundle__` 重批后放行；旧 `docPath='plan.md'` 审批被 fail-closed 拒派；快照目录权限 `0700`/`0600`、`manifest.json` 含 `allowedTestPaths: []`；Worker 容器内可读 `/handoff/` 且写操作被拒；前端展示 `plans/tasks/TASK-001.md` 层级列表并消毒 XSS。
- Deferred to Verifying (independent-test): MVP-0 全链路 `AC-001`～`AC-003` 与真实端到端回归在 `TASK-003` 与 `Verifying` 核验。
- Pass thresholds: 后端、前端单测与构建 100% 通过，UI 桌面/窄屏明暗双主题零控制台报错。

## Completion Evidence

变更 diff、测试与构建输出、`manifest.json` 样例、Docker `/handoff/:ro` 挂载校验证据及本地 UI 截图路径（不入库）。

## Stop Conditions

若发现 `openTicketRuntime` 只读挂载与既有容器工作区卷挂载路径冲突、或 `host_initiative_approvals` 既有查询在引入 `__plan_bundle__` 后破坏 `web-workbench-phase-b.test.ts`，立即暂停并升级项目发起人。

## Risks and Escalation

风险：修改 `DocumentsPanel.tsx` 或 `initiative-show` 响应字段可能破坏既有 Phase B 前端测试；缓解：保持向后兼容字段扩展并全量跑 `web/src/PhaseB.test.tsx` 与 `tests/web-workbench-phase-b.test.ts`。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；审阅人及集成人：项目发起人；完成后解锁 `TASK-003`。
