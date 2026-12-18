# TASK-010 · Phase B Local Web Gateway 代理路由与 SSE 主题流扩展

ID: TASK-010
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007、FR-008、FR-009、FR-010、BR-001、BR-006、IR-002、IR-003、IR-006、SEC-001、SEC-004、SEC-006、OBS-002、AC-005、AC-007、AC-009
Depends on: TASK-009, GATE-003
Parallel group: PG-PHASE-B-APP
Parallelization class: Parallel-independent
Primary engineer: 项目发起人
Agent role/runtime: 本地后端/安全网关代理（builder-gateway）+ 独立只读安全审阅代理（auditor）
Agent collaboration pattern: Contract-first
Agent execution size: Medium
Expected agent cycles: 2–3 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-b-gateway，自 GATE-003 冻结修订新建，验收通过后合入 work/web-workbench-b
Worktree: 相邻目录 codex-orchestration-web-workbench-b-gateway（与 TASK-011 隔离，独立写入）
Expected write set: src/web/gateway.ts、src/web/pool.ts、新建 tests/web-gateway-phase-b.test.ts
Protected files/surfaces: web/*（归 TASK-011 独占，严禁触碰）、根 package.json、src/core/*、src/host/*（冻结后的 Phase B 契约）、src/codex/*、src/terminal/*、src/cli.ts
Shared contracts: 严格实现 GATE-003 冻结的 docs/features/web-workbench/api-contract-b.md（Phase B 同源 /api/v1 REST 与 SSE 扩展契约）
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人（协调者合流至 TASK-012）
Human checkpoint: 与 TASK-011 共同合流进入 TASK-012，并在 GATE-004 完成终验走读

## Objective

严格按照 `GATE-003` 冻结的 `docs/features/web-workbench/api-contract-b.md`，在 Local Web Gateway 透传全部 6 个 Phase B 主题与审批派生命令及 SSE 主题/文档实时增量事件，复用全部浏览器同源安全校验（Cookie + CSRF + `repository` 绑定核验）并处理旧宿主 `legacy` 能力降级，与 `TASK-011`（前端文档审批面板）零文件重叠并行推进。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-007`～`FR-010`、`IR-002`、`IR-003`、`IR-006`、`SEC-001`、`SEC-006` 与[主计划](../../plan.md) 的 `IMP-001`。
- 依赖 `GATE-003` 冻结的 6 个 Phase B 宿主命令与 `docs/features/web-workbench/api-contract-b.md`；与 `TASK-011`（`web/*`）在 `PG-PHASE-B-APP` 组内零文件重叠并行推进。

## Implementation Boundary

- Must change：
  - `src/web/gateway.ts` 与 `src/web/pool.ts`：
    - 新增 `/api/v1/repos/:repoKey/initiatives` 及详情、发消息、审批、派生、归档同源代理路由（全部写操作强制复用既有 `Host`/`Origin`/Cookie/`X-CSRF-Token` 及目标 `repository` 一致性校验，绝不下发单库 Bearer 密钥）；
    - `/api/v1/stream` SSE 扩展主题状态、文档审批哈希变化与 `design` 探索活动摘要推送，保持 `afterSeq` / `Last-Event-ID` 断线补齐语义；
    - 旧宿主 `legacy` 模式下在仓库能力元数据中明确标记 Phase B 不可用并在写端点返回清晰降级错误；
  - 新建 `tests/web-gateway-phase-b.test.ts` 覆盖全部 Phase B REST/SSE 代理、安全拦截、幂等透传、哈希冲突透传与 `legacy` 降级场景。
- May change：向 `pool.ts` 增加与 `api-contract-b.md` 一致的仓库能力探测字段。
- Must not change：`web/*`（归 `TASK-011`）、Phase A 已验收的鉴权与代理行为、冻结后的 `src/host/*` 契约、根 `package.json` 与 `src/cli.ts`。

## Planned Steps

1. 核对 `docs/features/web-workbench/api-contract-b.md`，在 `src/web/pool.ts` 增加 Phase B 能力探测与主题/探索 SSE 事件聚合。
2. 在 `src/web/gateway.ts` 接入 6 个 Phase B 同源代理路由，复用全部安全护栏与结构化错误透传。
3. 编写 `tests/web-gateway-phase-b.test.ts` 验证无 CSRF/跨站 `Origin` 拒绝、`repository` 错配拒绝、幂等键与 SHA-256 哈希冲突透传、SSE 主题推送与 `legacy` 降级，运行 `npm test`。

## Tests and Evals

- Commands：`node --test tests/web-gateway-phase-b.test.ts tests/web-gateway.test.ts` 及 `npm test`。
- Required cases：全部 Phase B 写端点无 Cookie/缺 `X-CSRF-Token`/跨站 `Origin` 返回 403；目标 `repository` 与路由 `:repoKey` 不一致被拒；`initiative-approve` 与 `initiative-spawn` 幂等与哈希过期错误准确透传；SSE 实时推送主题与探索活动增量且支持 `afterSeq` 补齐；`legacy` 旧宿主明确标记 Phase B 不可用且不影响 Phase A 功能。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、改动文件清单、与 `api-contract-b.md` 一致性核对记录及全部测试输出。

## Stop Conditions

需要放松 `SEC-001` 鉴权校验或修改已冻结的 `api-contract-b.md`/宿主命令；改动影响 Phase A 既有 `tests/web-gateway.test.ts`。出现任一情况暂停并上报发起人。

## Risks and Escalation

本任务扩展浏览器写操作面（审批与派生建单），设 `D2/M2` 与 3 监督单位；完成后须经只读安全审阅代理复核 CSRF 与仓库隔离校验，再由协调者与 `TASK-011` 合流至 `work/web-workbench-b`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、文件列表、与 `api-contract-b.md` 一致性核对与测试输出。协调者将其与 `TASK-011` 合流至 `work/web-workbench-b` 后解锁 `TASK-012`。
