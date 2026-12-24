# Task Plan: SQLite v5→v6、不可变修订管理器与 Verifier/Researcher 核心编排

ID: TASK-011
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-014, BR-005, BR-007, DR-001, DR-002, DR-003, AI-001, AI-002, AI-004, NFR-001, NFR-002, NFR-003, DEC-002, DEC-003, AC-008, AC-009, AC-010
Depends on: TASK-009, GATE-003
Parallel group: PG-MVP2-RUNTIME
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 2 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 3-4
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp2-core
Worktree: codex-orchestration-d2i-mvp2-core
Expected write set: `src/host/storage.ts`, `src/host/revisions.ts`, `src/host/verifier.ts`, `src/host/researcher.ts`, `tests/storage.test.ts`, `tests/initiative-storage.test.ts`, `tests/web-workbench-phase-b.test.ts`, `tests/revisions.test.ts`, `tests/verifier.test.ts`, `tests/researcher.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/delivery.ts`, `src/host/github.ts`, `src/host/runtime.ts`, `src/host/tools.ts`, `src/codex/*`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: SQLite `formatVersion = 6` schema、`src/host/revisions.ts`、`src/host/verifier.ts`、`src/host/researcher.ts`
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp2 / 项目发起人
Human checkpoint: GATE-004

## Objective

将 SQLite 由 v5 平滑升至 v6（自动 `0600` 备份、零改 `domain_*`）新增 `host_initiative_revisions` 与 `host_ticket_verifications`，并实现三大纯宿主核心编排模块：不可变修订管理器（冻结旧版待解锁、取消草稿原子还原工作区、显式 `stop` 替换旧单并导出 `prior-attempt/patch.diff`）、两段式 `Verifier` 状态机（`DIRTY_WORKTREE` fail-closed、3 点 merge-base diff `{targetBaseRef}...HEAD` 检查 `protectedFiles` 命中即 `fail-drift`、<=2 轮返工熔断、人工暂停抢占、5 分钟超时+1 次格式修复记 `infra_error`）及双模 `Researcher` 调度器（有 Docker 用研究容器、无 Docker 降级宿主只读、5 分钟超时+1 次修复）。

## Execution Context

与 `TASK-010` 在 `PG-MVP2-RUNTIME` 并行推进，写边界 100% 零重叠。通过注入执行器/容器端口接口编写完备单测，待合流后由 `TASK-012` 接入 `runtime.ts` 与 `TASK-010` 的真实容器实现。严格落实 `spec.md` v0.3 审批约束 #3（3 点 merge-base diff）、#4（宿主 LLM 5 分钟超时与 1 次修复记 `infra_error`）与路径统一 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/`。

## Implementation Boundary

- Must change:
  - `src/host/storage.ts`：`formatVersion` 从 `5` 升至 `6`，验证打开 v5 库自动生成 `0600` `.v5-*.backup`。
  - `tests/storage.test.ts`、`tests/initiative-storage.test.ts` 与 `tests/web-workbench-phase-b.test.ts`：同步更新受 v5→v6 升版影响的 `formatVersion === 6`、拒绝 `user_version = 7` 与自动 `0600` 备份断言（严禁弱化任何迁移/安全断言）。
  - `src/host/revisions.ts`（新）：管理 `host_initiative_revisions`（`draft`/`approved`/`superseded`/`cancelled`、`draftStage`、`snapshotDir`、`planBundleSha256`、`baseCommit`、集成分支元数据）；创建 `rev-2` 时立即冻结 `rev-1` 待解锁项；`cancelRevision` 将 `rev-2` 置 `cancelled`、原子从 `{stateDir}/initiatives/{initiativeId}/revisions/rev-1/` 还原 `docs/initiatives/{slug}/`（清理草稿多余文件并还原精确字节）并解冻 `rev-1`；`approveRevision` 仅重排未派发 Deliverable，保持运行中/暂停旧单不可变；`supersedeTicket` 按 `stop` 语义记替代关联并经只读 `localGit` 导出可选 `prior-attempt/patch.diff`（不碰远端 PR）。
  - `src/host/verifier.ts`（新）：管理 `host_ticket_verifications` 与最多 1 并发排程；入口先校验工作区干净（脏树返回 `DIRTY_WORKTREE`）；计算 3 点 merge-base diff `{targetBaseRef}...HEAD`（不误把已同步兄弟 PR 改动算入本票）比对 `protectedFiles`，命中即记 `fail-drift` + `Blocked`（零自动返工）；调度阶段 1 容器接口（超时/崩溃记 `infra_error` 不扣返工次数）与阶段 2 零历史冷线程 `verifier-check`（5 分钟超时 + 最多 1 次格式修复重试，仍错记 `infra_error` 不扣返工次数）；强制 `fail-rework` <= 2 轮熔断且人工暂停 100% 抢占；`fail-drift` 零返工即停；保存详报至 `{stateDir}/reviews/`（`0600`）。
  - `src/host/researcher.ts`（新）：管理最多 2 并发的短生命周期 `Repo Researcher` 调度（LLM 走宿主 `designTransport`，容器可用且未超 256 MiB 限额时调用容器命令，无 Docker 或超限时优雅降级为宿主只读工具；5 分钟超时 + 最多 1 次格式修复，返回 <= 32 KiB 脱敏证据包）。
- May change: 上述文件与对应单测。
- Must not change: `domain_*` 表、`src/core/*`、`TASK-010` 独占的 `src/executor/*`/`src/host/github.ts` 及 `src/host/runtime.ts`。

## Planned Steps

1. 在新建工作树中执行 `git submodule update --init --recursive`；升级 `src/host/storage.ts` 至 `formatVersion = 6`，同步对齐 `tests/storage.test.ts`、`tests/initiative-storage.test.ts`、`tests/web-workbench-phase-b.test.ts` 的 v5→v6 自动 `0600` 备份与 `domain_*` 零改动单测。
2. 实现 `src/host/revisions.ts` 与 `tests/revisions.test.ts`（冻结、取消原子还原、批准重排未派发、显式替换导出 patch）。
3. 实现 `src/host/verifier.ts` 与 `tests/verifier.test.ts`（脏树拦截、3 点 diff 防兄弟 PR 同步误报、`protectedFiles` 即停、<=2 轮熔断、人工暂停抢占、`infra_error` 不占轮次、冷上下文零历史）。
4. 实现 `src/host/researcher.ts` 与 `tests/researcher.test.ts`（并发 <=2、无 Docker 优雅降级、超时与 1 次修复、32 KiB 脱敏截断）。

## Tests and Evals

- Test files to add/update: `tests/storage.test.ts`, `tests/initiative-storage.test.ts`, `tests/web-workbench-phase-b.test.ts`, `tests/revisions.test.ts`, `tests/verifier.test.ts`, `tests/researcher.test.ts`
- Test layers & real/mock boundary: Unit + Functional + Migration；使用真实 v5 SQLite 样本库与真实临时 Git 仓库（构造并行兄弟分支合并场景验证 3 点 diff），仅通过显式端口 stub 容器与 RPC。
- Commands: `node --test tests/storage.test.ts tests/initiative-storage.test.ts tests/web-workbench-phase-b.test.ts tests/revisions.test.ts tests/verifier.test.ts tests/researcher.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: v5→v6 自动 `0600` 备份且 `domain_*` 零改动；`rev-2` 创建冻结 `rev-1`、取消草稿原子还原 `docs/initiatives/{slug}/` 并解冻；替换旧单保留旧快照且产出 `prior-attempt/patch.diff`；`DIRTY_WORKTREE` 拒绝；兄弟 PR 同步合并后 3 点 diff 不误报 `protectedFiles` 而本票触碰 `protectedFiles` 立即 `fail-drift`；`fail-rework` 第 3 轮熔断、人工暂停抢占、`infra_error` 不扣轮次；无 Docker 时 `Researcher` 降级成功而 `Verifier` 保持 fail-closed。
- Deferred to Verifying (independent-test): 与真实容器和宿主完整接线在 `TASK-012`、`TASK-015` 与 `Verifying` 核验。
- Pass thresholds: 全部单测与全量 `npm test` 100% 绿灯。

## Completion Evidence

变更 diff、v5→v6 备份记录、3 点 diff 与熔断状态机单测输出及交接报告。

## Stop Conditions

若发现修订版外键或 `host_ticket_verifications` 字段与既有 `host_initiatives` / `host_turns` 恢复对账逻辑冲突，立即暂停并升级项目发起人。

## Risks and Escalation

风险：`cancelRevision` 原子还原目录时若目标目录含非法符号链接可能引入路径风险；缓解：复用 `ensureSafeDirectoryChain` 逐级校验后再原子替换文件。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；由协调者与 `TASK-010` 合流至 `work/design-to-impl-mvp2` 后解锁 `TASK-012`。
