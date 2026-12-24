# Task Plan: MVP-2 Web Gateway 修订/替换/验证/集成分支路由透传与 SSE

ID: TASK-013
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-015, IR-003, NFR-003, OBS-001, AC-008, AC-009, AC-011
Depends on: TASK-012, GATE-004
Parallel group: PG-MVP2-APP
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 1 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Small
Expected agent cycles: 1-2
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp2-gateway
Worktree: codex-orchestration-d2i-mvp2-gateway
Expected write set: `src/web/gateway.ts`, `src/web/pool.ts`, `tests/web-gateway-mvp2.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/*`, `src/codex/*`, `web/*`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md`
Delegation level: D2
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp2 / 项目发起人
Human checkpoint: GATE-005

## Objective

严格依据 `GATE-004` 冻结的 `api-contract-mvp2.md`，扩展 Local Web Gateway 与多库连接池透传 MVP-2 新增路由（修订创建/取消、显式替换 Ticket、远端集成分支创建/绑定、两段式 `ticket-verify` 触发/查询/豁免）及 SSE 增量事件，保持同源 Cookie+CSRF、幂等键透传与旧宿主平滑降级。

## Execution Context

在 `GATE-004` 冻结 `api-contract-mvp2.md` 后与 `TASK-014`（`web/*`）并行执行，写边界 100% 零重叠。严禁修改 `src/host/*` 与 `web/*`。

## Implementation Boundary

- Must change:
  - `src/web/gateway.ts`：新增同源 `/api/v1/repos/{repo}/initiatives/{id}/revisions`（创建/取消）、`supersede`、`integration-branch` 及 `/api/v1/repos/{repo}/tickets/{ticketId}/verify`（查询/触发/豁免）路由，所有写接口强校验 `Host`/`Origin`/Cookie/CSRF 与幂等键，零密钥外泄。
  - `src/web/pool.ts`：扩展多库 SSE 汇总流推送修订态、验证态与集成分支状态，兼容旧版单库宿主平滑降级。
- May change: 新增测试 `tests/web-gateway-mvp2.test.ts`。
- Must not change: `Protected files/surfaces` 所列全部宿主、前端与核心路径。

## Planned Steps

1. 在新建工作树中执行 `git submodule update --init --recursive`；对照 `api-contract-mvp2.md` 在 `src/web/gateway.ts` 与 `src/web/pool.ts` 实现全部 MVP-2 路由与 SSE 推送。
2. 编写 `tests/web-gateway-mvp2.test.ts` 并全量回归所有网关与后端测试。

## Tests and Evals

- Test files to add/update: `tests/web-gateway-mvp2.test.ts`
- Test layers & real/mock boundary: Functional + Integration；真实 `127.0.0.1` Gateway HTTP/SSE 服务对接模拟新/旧单库宿主。
- Commands: `node --test tests/web-gateway-mvp2.test.ts tests/web-gateway-mvp1.test.ts tests/web-gateway-phase-b.test.ts tests/web-gateway.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: 所有 MVP-2 写路由缺 CSRF/非法 Origin 拒绝 403；幂等键重放与载荷冲突透传；修订/验证/集成分支状态实时经 SSE 推送；旧宿主平滑降级不影响同池新版仓库。
- Deferred to Verifying (independent-test): 与真实 SPA 联调及端到端验证在 `TASK-015` 与 `Verifying` 完成。
- Pass thresholds: 全部网关与后端测试 100% 绿灯。

## Completion Evidence

变更 diff、契约逐项核对清单与 `node --test` 全量输出。

## Stop Conditions

若冻结版 `api-contract-mvp2.md` 存在路径/错误码歧义，立即暂停反馈协调者修订契约。

## Risks and Escalation

风险：集成分支二次确认字段透传丢失导致前端误显示；缓解：逐字段断言确认载荷透传与宿主返回透传一致。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-014` 合流至 `work/design-to-impl-mvp2` 后解锁 `TASK-015`。
