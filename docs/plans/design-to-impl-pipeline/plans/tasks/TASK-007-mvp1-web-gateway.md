# Task Plan: MVP-1 Web Gateway 路由透传、SSE 增量与 legacy 兼容

ID: TASK-007
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007, FR-008, FR-010, FR-011, IR-003, NFR-003, OBS-001, AC-006, AC-012
Depends on: TASK-006, GATE-002
Parallel group: PG-MVP1-APP
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 1 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Small
Expected agent cycles: 1-2
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp1-gateway
Worktree: codex-orchestration-d2i-mvp1-gateway
Expected write set: `src/web/gateway.ts`, `src/web/pool.ts`, `tests/web-gateway-mvp1.test.ts`, `tests/web-gateway-phase-b.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/*`, `src/codex/*`, `web/*`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md`
Delegation level: D2
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp1 / 项目发起人
Human checkpoint: GATE-003

## Objective

严格依据 `GATE-002` 冻结的 `api-contract-mvp1.md`，扩展 Local Web Gateway 与多库连接池透传 MVP-1 新增路由（`waive`、`eval`、`gate-approve`、`plan-preview`、7 角色 `role-model`）与 SSE 增量状态，并保持旧宿主 `legacy` 平滑降级与同源 Cookie/CSRF 鉴权不退化。

## Execution Context

在 `GATE-002` 冻结 `api-contract-mvp1.md` 后与 `TASK-008`（`web/*`）并行执行，写边界 100% 零重叠。严禁修改 `src/host/*` 与 `web/*`。

## Implementation Boundary

- Must change:
  - `src/web/gateway.ts`：新增同源 `/api/v1/repos/{repo}/initiatives/{id}/waive`、`eval`、`gate-approve`、`plan-preview` 路由与 7 角色 `role-model` 透传，所有写路由强制校验 `Host`/`Origin`/Cookie/CSRF 与幂等键，严禁向浏览器泄漏单库 Bearer 密钥。
  - `src/web/pool.ts`：同步透传 `workbench-view` 新增的 7 角色模型/token、待过 `GATE` 计数、`behindBase` 提示至多库 SSE 汇总流，并对不支持 MVP-1 命令的旧单库宿主标记能力降级而非置仓库为 `error`。
- May change: 对应网关测试文件 `tests/web-gateway-mvp1.test.ts` 与 `tests/web-gateway-phase-b.test.ts`。
- Must not change: `Protected files/surfaces` 所列全部宿主、前端与核心路径。

## Planned Steps

1. 在新工作树中先执行 `git submodule update --init --recursive` 确保 `vendor/sdlc-tickets` 就绪；对照 `api-contract-mvp1.md` 在 `src/web/gateway.ts` 与 `src/web/pool.ts` 实现新路由、SSE 汇总与旧宿主能力降级。
2. 编写 `tests/web-gateway-mvp1.test.ts` 并回归 `tests/web-gateway-phase-b.test.ts` 与 `tests/web-gateway.test.ts`。

## Tests and Evals

- Test files to add/update: `tests/web-gateway-mvp1.test.ts`, `tests/web-gateway-phase-b.test.ts`
- Test layers & real/mock boundary: Functional + Integration；真实 `127.0.0.1` Gateway HTTP/SSE 服务对接模拟新/旧版单库宿主。
- Commands: `node --test tests/web-gateway-mvp1.test.ts tests/web-gateway-phase-b.test.ts tests/web-gateway.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: 全部新增写接口缺 CSRF/跨站 Origin 被 403 拒绝；幂等键透传与 `IDEMPOTENCY_CONFLICT` 透传；7 角色模型/token 与 `GATE`/`behindBase` 经 SSE 实时下发；旧宿主返回未知命令时平滑降级且不影响同池新版仓库。
- Deferred to Verifying (independent-test): 与真实 SPA 联调验证在 `TASK-009` 与 `Verifying` 完成。
- Pass thresholds: 网关与全量后端测试 100% 绿灯，零密钥泄漏。

## Completion Evidence

变更 diff、契约逐条核对清单与 `node --test` 全量输出。

## Stop Conditions

若发现 `api-contract-mvp1.md` 存在字段缺失或歧义，立即停止并上报协调者与发起人修订冻结契约，禁止私自偏离契约。

## Risks and Escalation

风险：SSE 汇总刷新频率过高影响多仓库性能；缓解：复用既有节流与增量 digest 对比逻辑。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-008` 合流至 `work/design-to-impl-mvp1` 后解锁 `TASK-009`。
