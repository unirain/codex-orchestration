# TASK-006 · SQLite v3→v4 增量宿主表与 Initiative 存储状态机

ID: TASK-006
Status: BLOCKED
Parent: FEAT-001
Requirements: DR-005、BR-006、SEC-006、OBS-001、AC-009
Depends on: TASK-005, GATE-002
Parallel group: PG-PHASE-B-FOUNDATION
Parallelization class: Parallel-independent
Primary engineer: 项目发起人
Agent role/runtime: 本地存储内核代理（builder-storage）+ 独立只读数据兼容审阅代理（auditor）
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–3 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-b-storage，自 GATE-002 合入后的 master 新建，验收通过后合入 work/web-workbench-b
Worktree: 相邻目录 codex-orchestration-web-workbench-b-storage（与 TASK-007 隔离，独立写入）
Expected write set: src/host/storage.ts、新建 src/host/initiatives.ts（四张增量宿主表 DDL、状态机流转校验、slug 合法性与唯一占用校验、审批记录与关联表 CRUD）、新建 tests/initiative-storage.test.ts
Protected files/surfaces: src/host/initiative-fs.ts（归 TASK-007 独占，严禁触碰）、src/core/*、src/domain.ts、src/store.ts、src/effects.ts、src/executor/*、全部既有 domain_* 表结构与字段语义、src/codex/*、src/web/*、web/*、src/terminal/*
Shared contracts: SQLite formatVersion = 4 四张增量宿主表结构（host_initiatives、host_initiative_approvals、host_initiative_tickets、host_initiative_turns）与存储接口
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人（协调者合流至 TASK-008）
Human checkpoint: 与 TASK-007 共同合流进入 TASK-008，并在 GATE-003 冻结 Phase B 宿主存储与安全契约

## Objective

完成 Phase B 所需的 SQLite `formatVersion` 3→4 增量宿主表升级（复用 `prepareStore` 升级前 `VACUUM INTO` 自动 `0600` 备份、零改动既有 `domain_*` 表）与 Initiative 纯数据存储及状态机模块（`src/host/initiatives.ts`），与 `TASK-007`（受控文件系统引擎）零文件重叠并行推进，为 `TASK-008` 与 `TASK-009` 提供数据底座。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `DR-005`、`BR-006`、`SEC-006`、`OBS-001`、`AC-009` 与[主计划](../../plan.md) 的 `DEC-003`、`IMP-001`。
- 基线观察：`src/host/storage.ts` 当前 `formatVersion = 3`，`prepareStore()` 检测到数据库版本低于 `formatVersion` 时自动执行 `VACUUM INTO` 生成权限 `0600` 的 `.v3-*.backup` 备份，检测到高于 `formatVersion` 时拒绝打开。
- 前置：`GATE-002` 通过且 Phase A 已合入 `master`；与 `TASK-007`（`src/host/initiative-fs.ts`）在 `PG-PHASE-B-FOUNDATION` 组内零文件重叠并行执行，本模块不执行任何仓库磁盘读写。

## Implementation Boundary

- Must change：
  - `src/host/storage.ts` 将 `formatVersion` 升至 `4`；
  - 新建 `src/host/initiatives.ts` 初始化四张宿主侧增量表：`host_initiatives`（`id`、`title`、`slug` 唯一、`stage`、`threadId`、`model`、`requestedModel`、`createdAt`、`updatedAt`、`archivedAt`）、`host_initiative_approvals`（`id`、`initiativeId`、`docPath`、`sha256`、`approver`、`approvedAt`）、`host_initiative_tickets`（`initiativeId`、`ticketId`、`approvalId`、`taskTitle`、`createdAt`）、`host_initiative_turns`（`id`、`initiativeId`、`triggerId`、`text`、`turn`、`state`、`attempt`、`due`），并提供状态机流转校验（`discovery`～`archived`）、`slug` 规则校验（1～63 位小写字母数字连字符）与唯一占用约束及审批/关联 CRUD 方法；
  - 新建 `tests/initiative-storage.test.ts` 验证真实 v3 数据库升级至 v4 的自动备份、无损迁移与高版本拒绝行为。
- May change：向 `tests/storage.test.ts` 补充兼容性断言，保持既有存储测试全通。
- Must not change：任何既有 `domain_*` 表结构与字段、既有 `host_*` 表字段、目标仓库磁盘文件，严禁触碰 `src/host/initiative-fs.ts`（归 `TASK-007`）。

## Planned Steps

1. 将 `src/host/storage.ts` 的 `formatVersion` 升至 `4`，核对 `prepareStore()` 在打开真实 v3 库前自动产出 `0600` `.v3-*.backup` 且拒绝更高版本号数据库。
2. 在 `src/host/initiatives.ts` 实现四张增量表建表、状态机流转校验、`slug` 唯一性约束、审批记录写入/查询与关联工单索引方法（纯 SQLite 操作，无磁盘 I/O）。
3. 编写 `tests/initiative-storage.test.ts` 验证真实 v3→v4 升级后既有 `domain_*` 数据逐条一致、备份文件权限 `0600`、重复 `slug` 拒绝、非法阶段迁移拒绝与高版本库拒开，运行全量 `npm test`。

## Tests and Evals

- Commands：`node --test tests/initiative-storage.test.ts tests/storage.test.ts` 及 `npm test`。
- Required cases：真实 v3 测试库升级至 v4 自动生成 `0600` `.v3-*.backup` 且全部 `domain_*` 记录无损；打开 `formatVersion = 5` 数据库被明确拒绝；重复 `slug` 与非法 `slug` 格式被拒；状态机流转与审批记录 CRUD 准确无副作用。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、核对后的 Phase B 实际基线修订号、增量 DDL 清单、备份文件权限 `0600` 验证记录与全部测试命令输出。

## Stop Conditions

升级逻辑影响任何既有 `domain_*` 表或导致已有 `tests/storage.test.ts` 回归；发现升级前自动备份机制在真实 v3 样本上失败或权限宽于 `0600`。出现任一情况暂停并交发起人决策。

## Risks and Escalation

数据库结构升级属高风险领域（`D2/M2`、3 监督单位）；实现完成后须经只读审阅代理核对 `domain_*` 零改动，再由协调者与 `TASK-007` 合流至 `work/web-workbench-b`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、表结构、存储接口与升级测试证据。协调者将其与 `TASK-007` 合流至 `work/web-workbench-b` 后解锁 `TASK-008`。
