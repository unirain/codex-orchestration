# TASK-007 · 受控文件系统工具引擎与路径安全对抗验证

ID: TASK-007
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-009、DR-006、SEC-003、SEC-004、AI-004、OBS-001、AC-006
Depends on: TASK-005, GATE-002
Parallel group: PG-PHASE-B-FOUNDATION
Parallelization class: Parallel-independent
Primary engineer: 项目发起人
Agent role/runtime: 本地安全文件系统代理（builder-fs）+ 独立只读安全审阅代理（auditor）
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–4 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-b-fs，自 GATE-002 合入后的 master 新建，验收通过后合入 work/web-workbench-b
Worktree: 相邻目录 codex-orchestration-web-workbench-b-fs（与 TASK-006 隔离，独立写入）
Expected write set: 新建 src/host/initiative-fs.ts（只读 listFiles/readFile/search、硬隔离原子 writeDoc、SHA-256 计算与越界审计钩子）、新建 tests/initiative-fs.test.ts
Protected files/surfaces: src/host/storage.ts 与 src/host/initiatives.ts（归 TASK-006 独占，严禁触碰）、src/core/*、src/domain.ts、src/store.ts、src/effects.ts、src/executor/*、src/codex/*、src/web/*、web/*、src/terminal/*
Shared contracts: 受控文件系统 4 个纯文件操作接口（listFiles、readFile、search、writeDoc）、computeDocSha256 与越界拦截审计回调签名
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人（协调者合流至 TASK-008）
Human checkpoint: 与 TASK-006 共同合流进入 TASK-008，并在 GATE-003 冻结 Phase B 宿主安全契约

## Objective

独立实现面向 `design` 角色的硬隔离文件系统引擎 `src/host/initiative-fs.ts`（只读 `repoDir` 排除敏感路径并全量脱敏、硬限定原子写入 `docs/initiatives/{slug}/*.md` 且逐级防符号链接逃逸与跨主题写、产出脱敏越界审计回调），与 `TASK-006`（SQLite v3→v4 存储）零文件重叠并行推进，并通过 100% 对抗性文件系统安全测试。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-009`、`DR-006`、`SEC-003`、`SEC-004`、`AI-004`、`AC-006` 与[主计划](../../plan.md) 的 `DEC-002`、`IMP-001`。
- 基线观察：Phase A 合入 `master` 后，`src/host/supervision.ts` 已导出统一 `redact()` 可直接复用，本模块不依赖 `storage.ts` 或 `initiatives.ts`，仅依赖 Node 内置文件系统/路径/加密模块与 `redact()`。
- 前置：`GATE-002` 通过且 Phase A 已合入 `master`；与 `TASK-006` 在 `PG-PHASE-B-FOUNDATION` 组内零文件重叠并行执行。

## Implementation Boundary

- Must change：
  - 新建 `src/host/initiative-fs.ts` 实现：
    - `listFiles`、`readFile`、`search`：逐路径 `realpath` 核验严格位于 `repoDir` 内；对路径做 macOS 大小写不敏感规范化比对，硬排除 `.git/`、`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`；单次读取与搜索设明确字节与条目上限；全部输出经 `redact()` 脱敏并清洗控制字符；
    - `writeDoc`：强校验 `slug` 仅含 1～63 位小写字母数字连字符、目标文件名不含路径分隔符与 `..` 且必须 `.md` 后缀；逐级 `lstat`/`realpath` 校验从 `repoDir` 到 `docs/initiatives/{slug}/` 不含逃逸符号链接；拒绝覆盖或写入任何其他主题目录或源码路径；单次写入上限 256 KiB；同目录临时文件原子替换；
    - `computeDocSha256`：确定性计算受控 Markdown 文档 SHA-256 哈希供 `TASK-009` 审批校验复用；
    - 越界审计回调：任何越界读/写拦截均返回明确错误并回调脱敏审计事件（绝不含敏感文件内容或凭据值）；
  - 新建 `tests/initiative-fs.test.ts` 执行全面对抗性文件系统安全测试。
- May change：无；保持本模块纯 Node API 零外部 shell/git 调用。
- Must not change：`src/host/storage.ts`、`src/host/initiatives.ts`、目标仓库源码文件、任何 Git 命令或 shell 子进程调用。

## Planned Steps

1. 实现 `src/host/initiative-fs.ts` 的路径规范化、敏感路径黑名单、逐级 `lstat`/`realpath` 符号链接防御与越界审计钩子。
2. 实现只读 `listFiles`/`readFile`/`search`（含截断与 `redact()` 脱敏）、原子受控 `writeDoc` 与 `computeDocSha256`。
3. 编写 `tests/initiative-fs.test.ts` 覆盖 8 类对抗场景（`../` 路径穿越、指向仓库外的目录/文件符号链接、读取 `.env`/`.ENV`/`.git/config`/`server.key`、写源码 `src/a.ts`、写 `.txt`/`.sh`、跨主题写其他 `{slug}` 目录、超 256 KiB 写入、含凭据文本脱敏），运行全量 `npm test`。

## Tests and Evals

- Commands：`node --test tests/initiative-fs.test.ts` 及 `npm test`。
- Required cases：全部 8 类越界/逃逸/大小写变体敏感文件/源码修改/跨主题写入对抗测试 100% 硬拦截并产出脱敏审计事件；合法 `docs/initiatives/{slug}/intent.md` 原子写入成功且工作区其他文件零变更；只读返回中的测试凭据被替换为 `REDACTED`；`computeDocSha256` 对同内容幂等且改动单字节即变。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、文件引擎导出接口清单、8 类对抗安全测试通过明细与完整测试命令输出。

## Stop Conditions

在 macOS APFS 上发现符号链接或大小写路径校验漏洞无法彻底闭合；需要调用外部 shell 或 git 命令；改动触及 `TASK-006` 独占文件。出现任一情况暂停并交发起人决策。

## Risks and Escalation

无容器文件系统硬边界属最高安全风险（`D2/M2`、4 监督单位）；实现完成后须经只读安全审阅代理逐项审查符号链接 TOCTOU 与大小写变体绕过，确认无遗漏后再由协调者与 `TASK-006` 合流至 `work/web-workbench-b`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、导出接口签名、对抗测试证据与安全审阅结论。协调者将其与 `TASK-006` 合流至 `work/web-workbench-b` 后解锁 `TASK-008`。
