# Task Plan: SQLite v4→v5 增量宿主表与 CodexSession/Supervision 全角色扩展

ID: TASK-005
Status: BLOCKED
Parent: FEAT-001
Requirements: DR-002, IR-002, IR-003, AI-001, AI-002, NFR-003, OBS-001, DEC-003, AC-012
Depends on: TASK-003, GATE-001
Parallel group: PG-MVP1-FOUNDATION
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 2 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp1-storage
Worktree: codex-orchestration-d2i-mvp1-storage
Expected write set: `src/host/storage.ts`, `src/host/initiatives.ts`, `src/host/supervision.ts`, `src/codex/tools.ts`, `src/codex/session.ts`, `tests/storage.test.ts`, `tests/initiative-storage.test.ts`, `tests/codex-session.test.ts`, `tests/supervision.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/config.ts`, `src/host/delivery.ts`, `src/host/github.ts`, `src/host/runtime.ts`, `src/host/tools.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: SQLite `formatVersion = 5` schema、`Role` 7 角色枚举与工具声明、`Supervision` 全角色用法接口
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp1 / 项目发起人
Human checkpoint: GATE-002

## Objective

将 SQLite 宿主数据格式由 v4 平滑升级至 v5（自动 `VACUUM INTO` `0600` 备份、零改动 `domain_*`）以持久化 MVP-1 豁免、冷评测、Deliverable 编排、人工 `GATE` 与执行报告，并同步扩展 `CodexSession`/`tools.ts`/`Supervision` 支持全 7 类代理执行角色、严格工具子集、`hostOnly` 零 Shell 校验与 `verifier-test` 外部沙箱绑定。

## Execution Context

与 `TASK-004` 在 `PG-MVP1-FOUNDATION` 并行推进，写入集合 100% 零重叠。须满足 `spec.md` v0.3 `DR-002`（v5）、`IR-002`、`AI-001`、`NFR-003`、`DEC-003` 及审批携带约束（`CodexSession` 为 `verifier-test` 开放 `externallySandboxed: true` 与 `ticketId` 绑定）。

## Implementation Boundary

- Must change:
  - `src/host/storage.ts`：`formatVersion` 从 `4` 升至 `5`，验证 `prepareStore` 打开 v4 库时自动生成 `0600` `.v4-*.backup`。
  - `src/host/initiatives.ts`：新增 5 张增量宿主表及 CRUD/状态机方法：`host_initiative_waivers`、`host_initiative_evals`、`host_initiative_deliverables`（含状态枚举、`behindBase`、`ticketId`、`revisionId`）、`host_initiative_gates`、`host_initiative_reports`。
  - `src/host/supervision.ts`：`recordUsage` 与 `usageByRole` 扩展支持全部 7 角色（`'main' | 'design' | 'worker' | 'evaluator' | 'researcher' | 'verifier-test' | 'verifier-check'`），校验 `worker` 与 `verifier-test` 绑定有效 `ticketId`、其余宿主角色无 `ticketId`。
  - `src/codex/tools.ts` 与 `src/codex/session.ts`：扩展 `Role` 至 7 角色；按“仅向在线模型暴露本阶段已接线工具”原则定义 MVP-1 `roleTools`：`design` 仅新增 `initiative_read_skill`、`initiative_eval_structure`（6 → 8 个工具，严禁在 MVP-1 暴露未接线的 `initiative_research`），`worker` 仅新增 `orchestrator_execution_report`（严禁在 MVP-1 暴露未接线的 `orchestrator_request_verify`），`evaluator` 注册 `initiative_submit_eval`，其余 MVP-2 角色（`researcher`、`verifier-test`、`verifier-check`）在 MVP-1 保持空工具占位 `[]` 待 `TASK-012` 接线后启用；5 个宿主角色统一归入 `hostOnly`（`sandbox: 'read-only'`、关闭全部内置工具、校验 `0.171.0`/`0.172.0`/`0.179.0`）；允许 `verifier-test` 使用 `externallySandboxed: true` 与 `ticketId` 绑定，并保持 `options.tools` 严格子集校验与 `onEvent` 语义不变。
  - `tests/storage.test.ts`、`tests/initiative-storage.test.ts`、`tests/design-session.test.ts` 与 `tests/web-workbench-phase-b.test.ts`：同步更新受 v4→v5 与 MVP-1 `design` 工具数（6 → 8）演进影响的既有版本/数量断言（改为 `formatVersion === 5`、拒绝 `user_version = 6`、`tools.length === 8`），严禁弱化任何备份、权限或沙箱断言。
- May change: 上述文件与对应单测文件。
- Must not change: `domain_*` 表结构与 `src/store.ts`、`src/core/*`、`TASK-004` 的文件及 `src/host/runtime.ts`。

## Planned Steps

1. 升级 `src/host/storage.ts` 至 `formatVersion = 5` 并在 `src/host/initiatives.ts` 建表与实现 CRUD/索引。
2. 扩展 `src/codex/tools.ts`、`src/codex/session.ts` 与 `src/host/supervision.ts` 支持全 7 角色、工具定义、`hostOnly`/`externallySandboxed` 约束与 token 计量。
3. 编写并运行 `tests/storage.test.ts`、`tests/initiative-storage.test.ts`、`tests/codex-session.test.ts`、`tests/supervision.test.ts`、`tests/design-session.test.ts`、`tests/web-workbench-phase-b.test.ts` 与全量 `npm test`。

## Tests and Evals

- Test files to add/update: `tests/storage.test.ts`, `tests/initiative-storage.test.ts`, `tests/codex-session.test.ts`, `tests/supervision.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts`
- Test layers & real/mock boundary: Unit + Functional + Migration Integration；使用真实 v4 SQLite 样本数据库验证自动 `0600` 备份、`domain_*` 行级不变与新表幂等创建；使用 mock stdio RPC 验证 7 角色 `CodexSession` 绑定与越权工具拒绝。
- Commands: `node --test tests/storage.test.ts tests/initiative-storage.test.ts tests/codex-session.test.ts tests/supervision.test.ts tests/design-session.test.ts tests/web-workbench-phase-b.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: v4→v5 自动 `0600` 备份且 `domain_*` 完整无损；旧版打开 v5 拒绝降级、当前版打开 v6 拒绝；5 张新表 CRUD 与唯一约束；`evaluator`/`researcher`/`verifier-check` 强制 `hostOnly` 零内置工具且禁带越权工具；MVP-1 中 `design`/`worker` 会话不向模型暴露 `initiative_research`/`orchestrator_request_verify`；`verifier-test` 合法绑定 `externallySandboxed: true` + `ticketId` 而其他宿主角色传 `externallySandboxed` 抛错；7 角色 `recordUsage` 与 `usageByRole` 隔离准确且冲突检测生效。
- Deferred to Verifying (independent-test): 运行期多角色端到端重启恢复在 `TASK-006`、`TASK-009` 与 `Verifying` 核验。
- Pass thresholds: 全部单测与既有 51 项测试 100% 绿灯。

## Completion Evidence

表结构 SQL diff、v4→v5 自动备份测试记录、7 角色 `CodexSession` 边界测试与全量 `npm test` 输出。

## Stop Conditions

若扩展 `CodexSession` 导致既有 `tests/codex-session.test.ts`、`tests/codex-real.test.ts` 或 `tests/host-recovery.test.ts` 行为回归，或需改动任何 `domain_*` 表，立即暂停并升级项目发起人。

## Risks and Escalation

风险：`worker_usage` 表既有约束对新角色写入产生冲突；缓解：验证 `worker_usage` schema 与 `recordUsage` 冲突校验逻辑，保证向后兼容历史 `main`/`worker`/`design` 记录。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-004` 合流至 `work/design-to-impl-mvp1` 后解锁 `TASK-006`。
