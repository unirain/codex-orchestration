# TASK-006 · SQLite v3→v4 增量宿主表与受控文件系统工具引擎

ID: TASK-006
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-009、BR-006、DR-005、DR-006、SEC-003、SEC-004、SEC-006、OBS-001、AC-006、AC-009
Depends on: TASK-005, GATE-002
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（builder），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Sequential high-risk
Agent execution size: Large
Expected agent cycles: 3–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383
Branch: work/web-workbench-b，自 GATE-002 合入后的 master 新建
Worktree: 相邻目录 codex-orchestration-web-workbench-b，单写入者
Expected write set: src/host/storage.ts、新建 src/host/initiative-fs.ts、新建 src/host/initiatives.ts（存储与领域模型部分）、新建 tests/initiative-storage.test.ts、新建 tests/initiative-fs.test.ts
Protected files/surfaces: src/core/*、src/domain.ts、src/store.ts、src/effects.ts、src/executor/*、全部既有 domain_* 表结构与字段语义、src/codex/*、src/web/*、web/*、src/terminal/*
Shared contracts: SQLite formatVersion = 4 增量宿主表结构（host_initiatives、host_initiative_approvals、host_initiative_tickets、host_initiative_turns）与受控文件系统校验接口
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人
Human checkpoint: GATE-003（与 TASK-007、TASK-008 合并冻结 Phase B 宿主安全与存储契约）

## Objective

完成 Phase B 所需的 SQLite `formatVersion` 3→4 增量宿主表升级（复用 `prepareStore` 升级前 `VACUUM INTO` 自动 `0600` 备份、零改动既有 `domain_*` 表）以及面向 `design` 角色的硬隔离文件系统引擎（只读 `repoDir` 排除敏感路径并脱敏、硬限定原子写入 `docs/initiatives/{slug}/*.md` 且防符号链接逃逸与越界审计），为 `TASK-007` 与 `TASK-008` 提供安全底座。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-009`、`BR-006`、`DR-005`、`DR-006`、`SEC-003`、`SEC-004`、`SEC-006`、`AC-006`、`AC-009` 与[主计划](../../plan.md) 的 `DEC-002`、`DEC-003`。
- 基线观察：`src/host/storage.ts` 当前 `formatVersion = 3`，`prepareStore()` 检测到数据库版本低于 `formatVersion` 时自动执行 `VACUUM INTO` 生成权限 `0600` 的 `.v3-*.backup` 备份，检测到高于 `formatVersion` 时拒绝打开；`src/host/supervision.ts` 导出的 `redact()`（`TASK-001`）可复用于只读文件内容脱敏。
- 前置：`GATE-002` 通过且 Phase A 已合入 `master`（本任务启动前核对最新 `master` 修订并记录于交接报告）。

## Implementation Boundary

- Must change：
  - `src/host/storage.ts` 将 `formatVersion` 升至 `4`；
  - 新建 `src/host/initiatives.ts` 初始化四张宿主侧增量表：`host_initiatives`（`id`、`title`、`slug` 唯一、`stage`、`threadId`、`model`、`requestedModel`、`createdAt`、`updatedAt`、`archivedAt`）、`host_initiative_approvals`（`id`、`initiativeId`、`docPath`、`sha256`、`approver`、`approvedAt`）、`host_initiative_tickets`（`initiativeId`、`ticketId`、`approvalId`、`taskTitle`、`createdAt`）、`host_initiative_turns`（`id`、`initiativeId`、`triggerId`、`text`、`turn`、`state`、`attempt`、`due`），并提供 `slug` 合法性与唯一占用校验及文档 SHA-256 哈希计算辅助函数；
  - 新建 `src/host/initiative-fs.ts` 实现只读与受控写核心：`listFiles`、`readFile`、`search`（逐路径 `realpath` 核验严格位于 `repoDir` 内；硬排除 `.git/`、`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`；单次读取与搜索设字节与条目上限；输出全量经 `redact()` 脱敏）以及 `writeDoc`（强校验 `slug` 仅含 1～63 位小写字母数字连字符、目标文件名不含路径分隔符与 `..` 且必须 `.md` 后缀、逐级 `lstat`/`realpath` 校验从 `repoDir` 到 `docs/initiatives/{slug}/` 不含逃逸符号链接、拒绝写入非本主题目录、单次写入上限 256 KiB、同目录临时文件原子替换）；每次拦截返回明确错误并回调越界审计事件（不含敏感值）。
- May change：向 `tests/storage.test.ts` 补充兼容性验证，保持既有测试全通。
- Must not change：任何既有 `domain_*` 表结构与字段、既有 `host_*` 表字段、目标仓库源码文件、任何 Git 命令调用（本模块严禁调用 `git` 或 shell）。

## Planned Steps

1. 将 `src/host/storage.ts` 的 `formatVersion` 升至 `4`，编写 `tests/initiative-storage.test.ts` 使用真实 v3 测试库验证升级前自动生成 `0600` `.v3-*.backup`、升级后全部既有 `domain_*` 记录无损、反向打开更高版本号数据库被拒。
2. 在 `src/host/initiatives.ts` 实现四张增量表建表、状态机流转校验（`discovery`～`archived`）、`slug` 冲突检查与 SHA-256 文档哈希计算。
3. 实现 `src/host/initiative-fs.ts` 的 4 个文件操作与越界审计钩子，逐级防符号链接逃逸与敏感文件过滤。
4. 编写 `tests/initiative-fs.test.ts` 执行全面对抗性文件系统安全测试（`../` 路径穿越、指向仓库外的目录/文件符号链接、试图读取 `.env`/`.git/config`/`server.key`、试图写入源码 `src/a.ts`、试图写 `.txt`/`.sh`、跨主题写其他 `{slug}` 目录、超 256 KiB 写入、含凭据文本脱敏），运行 `npm test` 回归。

## Tests and Evals

- Commands：`node --test tests/initiative-storage.test.ts tests/initiative-fs.test.ts tests/storage.test.ts` 及 `npm test`。
- Required cases：v3 真实库升级至 v4 自动产出 `0600` 备份且 `domain_*` 记录逐条一致；全部 8 类越界/逃逸/敏感文件/源码修改/跨主题写入对抗测试 100% 硬拦截并产出脱敏审计事件；合法 `docs/initiatives/{slug}/intent.md` 原子写入成功且主工作区其他文件零变更；只读返回中的测试凭据被替换为 `REDACTED`。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、核对后的 Phase B 实际基线修订号、增量 DDL 清单、全部测试命令输出与对抗用例通过明细。

## Stop Conditions

升级逻辑影响任何既有 `domain_*` 表或导致已有 `tests/storage.test.ts` 变更；在 macOS APFS 上发现符号链接/大小写路径校验漏洞无法彻底闭合；需要调用外部 shell 工具。出现任一情况暂停并交发起人决策。

## Risks and Escalation

文件系统硬边界与数据库升级属高风险领域（`D2/M2`、4 监督单位）；若发现 macOS 大小写不敏感路径绕过敏感文件过滤的边界情况，须强制做不区分大小写规范化并在交接报告中显式验证。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、表结构、文件引擎接口与对抗测试证据。`TASK-007` 从该修订续接。
