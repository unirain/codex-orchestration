# Task Plan: MVP-2 执行器与 GitHub 扩展（sourceBranch/createBranch/去敏研究容器/克隆验证容器）

ID: TASK-010
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-013, FR-014, FR-015, BR-008, DR-003, IR-004, SEC-003, SEC-004, SEC-005, NFR-001, NFR-002, DEC-003, AC-009, AC-010, AC-011
Depends on: TASK-009, GATE-003
Parallel group: PG-MVP2-RUNTIME
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 1 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 3-4
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp2-executor
Worktree: codex-orchestration-d2i-mvp2-executor
Expected write set: `src/executor/workspace.ts`, `src/executor/research-runtime.ts`, `src/executor/verification-runtime.ts`, `src/executor/index.ts`, `src/host/github.ts`, `tests/executor-workspace.test.ts`, `tests/research-container.test.ts`, `tests/verification-container.test.ts`, `tests/audit-github.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/host/delivery.ts`, `src/host/storage.ts`, `src/host/runtime.ts`, `src/host/tools.ts`, `src/codex/*`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `Preparation.sourceBranch`, `Remote.createBranch()`, `openResearchContainer()`, `openVerificationRuntime()`
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp2 / 项目发起人
Human checkpoint: GATE-004

## Objective

实现 MVP-2 全部底层执行器与 GitHub 远端安全增量：为 `prepareTicket()` 增加与 `baseBranch` 解耦的可选 `sourceBranch`、在 `Remote`/`GitHub` 增加受保护的 `createBranch()`、构建 `--read-only --network=none` 去敏零凭据研究命令容器 `openResearchContainer()`，以及构建基于提交克隆、同时校验 `HEAD === verifiedCommit` 与 `git status --porcelain` 落于 `allowedTestPaths` 并在导出产物后立即清理工作区的 `openVerificationRuntime()`（缺 Docker 严格 fail-closed）。

## Execution Context

在 `GATE-003` 合入 MVP-1 后基于新 `master` 启动，与 `TASK-011` 处于 `PG-MVP2-RUNTIME` 并行组（写边界 100% 零重叠）。严格落地 `spec.md` v0.3 `DEC-003`、`IR-004`、`SEC-003`、`SEC-004` 与审批携带约束 #1（同步核验 `HEAD` 与工作树）及 #5（导出产物后立即清理验证克隆工作区）。

## Implementation Boundary

- Must change:
  - `src/executor/workspace.ts`：`Preparation`（`kind: 'git'`）新增可选 `sourceBranch?: string`（省略时默认等于 `baseBranch`），拉取 `refs/heads/{sourceBranch}` 切 `ticket/{hash}`，而 `workspace.baseBranch` 保持记录 PR 目标 `baseBranch`（零改动 `refFor()`/`Delivery.assertPull()`/`Host.ready()`）。
  - `src/host/github.ts`：`Remote` 与 `GitHub` 新增 `createBranch(branch, baseCommit)`，调用 `POST repos/{repo}/git/refs` 创建 `refs/heads/{branch}`，拒绝 `-` 开头或非法 ref，前置校验 `baseCommit` 且冲突返回结构化 `BRANCH_ALREADY_EXISTS` 不覆盖。
  - `src/executor/research-runtime.ts`（新）：在宿主私有临时目录构建遵循 `.gitignore`（排除 `node_modules/` 与构建缓存）且物理剔除 `.git/` 内部、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*` 与越界符号链接的只读副本（256 MiB / 20,000 文件上限，超限抛出可降级错误码）；以 `--read-only --network=none`、非 root 服务 UID、1 GiB 内存上限、零 API Key/Sidecar/GitHub 凭据启动轻量命令容器（单命令 30s、总时长 5m、输出 64 KiB 脱敏），销毁后立即 `rmSync` 清理临时目录。
  - `src/executor/verification-runtime.ts`（新）：基于 Ticket 指定 `verifiedCommit` 克隆独立验证工作区（零触碰 Builder 工作区），缺 Docker 时严格 fail-closed 返回 `DOCKER_UNAVAILABLE`；启动带仓库白名单代理与模型中继 Sidecar、无 GitHub 凭据的隔离容器（单轮 20m 超时）；结束后宿主**同时核验 `HEAD === verifiedCommit` 与 `git status --porcelain` 全部新增/修改路径均落于 `allowedTestPaths`**（任一越界或新提交立即作废结果并标安全异常）；导出 `verifier-stage1.patch`/日志后在 `finally` 中**立即删除克隆验证工作区**防磁盘膨胀。
  - `src/executor/index.ts`：导出上述新运行时入口。
- May change: 上述文件与对应单测。
- Must not change: `src/host/delivery.ts`、`src/core/*`、`TASK-011` 独占文件以及全局受保护面。

## Planned Steps

1. 在新建工作树中执行 `git submodule update --init --recursive` 确保 `vendor/sdlc-tickets` 就绪；扩展 `src/executor/workspace.ts`（`sourceBranch`）与 `src/host/github.ts`（`Remote.createBranch()`）并补齐单测。
2. 实现 `src/executor/research-runtime.ts` 与 `tests/research-container.test.ts`（含去敏/256 MiB 上限/`--read-only --network=none`/零凭据/即删验证）。
3. 实现 `src/executor/verification-runtime.ts`、`src/executor/index.ts` 与 `tests/verification-container.test.ts`（含 `HEAD === verifiedCommit` 防私自 commit 绕过、`allowedTestPaths` 越界作废、空集只读跑测、即删验证工作区、缺 Docker fail-closed 与 20m 超时处理）。
4. 运行相关测试与全量 `npm test` 验证零回归。

## Tests and Evals

- Test files to add/update: `tests/executor-workspace.test.ts`, `tests/research-container.test.ts`, `tests/verification-container.test.ts`, `tests/audit-github.test.ts`
- Test layers & real/mock boundary: Unit + Functional + Container Security Integration；真实临时 Git 仓库与受控 fake `gh`/Docker 参数校验 + 可选真实 Docker 对抗执行。
- Commands: `node --test tests/executor-workspace.test.ts tests/research-container.test.ts tests/verification-container.test.ts tests/audit-github.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: `prepareTicket({ sourceBranch: 'initiative/demo', baseBranch: 'master' })` 拉取集成提交同时 `workspace.baseBranch === 'master'`；`Remote.createBranch` 正常建分支与 `BRANCH_ALREADY_EXISTS`；研究容器拷贝剔除 `.env*`/`.git/`/私钥、超 256 MiB 降级、强制 `--read-only --network=none` 且零凭据；验证容器内模拟改生产文件并 `git commit` 试图清空 `git status` 被 `HEAD !== verifiedCommit` 100% 捕获作废；验证工作区导出 patch 后立即删除；缺 Docker 返回 `DOCKER_UNAVAILABLE` 绝不跑宿主机 shell。
- Deferred to Verifying (independent-test): 宿主接线及全链路 `AC-009`～`AC-011` 在 `TASK-012`、`TASK-015` 与 `Verifying` 核验。
- Pass thresholds: 全部安全对抗与单测 100% 绿灯，安全绕过拦截率 100%。

## Completion Evidence

变更 diff、Docker 命令行与隔离校验测试输出、全量 `npm test` 输出及交接报告。

## Stop Conditions

若发现 `sourceBranch` 变更影响既有 `tests/executor-workspace.test.ts` 或 `tests/delivery.test.ts` 对 `baseBranch` 的校验假设，或本机 Docker 权限配置与 `--read-only --network=none` 冲突，立即暂停并升级项目发起人。

## Risks and Escalation

风险：容器清理异常残留临时去敏副本或验证克隆占用磁盘；缓解：在 `try/finally` 及宿主启动清理钩子中统一按标签与临时目录前缀回收。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-011` 合流至 `work/design-to-impl-mvp2` 后解锁 `TASK-012`。
