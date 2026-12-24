# Task Plan: 修复 Design 检索/分页、只读 Git 基线、安全子目录与写前阶段校验

ID: TASK-001
Status: READY FOR AGENT
Parent: FEAT-001
Requirements: FR-001, FR-002, FR-003, FR-004, FR-005, DR-004, IR-001, SEC-002, NFR-001, NFR-002, AC-001, AC-002
Depends on: None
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
Expected write set: `src/host/initiative-fs.ts`, `src/host/initiative-git.ts`, `src/host/initiatives.ts`, `src/codex/tools.ts`, `src/host/tools.ts`, `tests/initiative-fs.test.ts`, `tests/initiative-git.test.ts`, `tests/host-tools.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/delivery.ts`, `src/host/github.ts`, `src/host/storage.ts`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `src/codex/tools.ts` (`initiative_list_files`, `initiative_search`, `initiative_read_file`, `initiative_git_info`, `initiative_write_doc`)
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp0 / 项目发起人
Human checkpoint: GATE-001

## Objective

彻底修复 `Design` 探索读能力的 4 项实测缺陷（忽略 `.gitignore`/`node_modules/` 与静默丢失 `truncated`、64 KiB 先截断再分页、缺只读 Git 基线、写盘后才校验 `stage` 导致脏写），放宽受控目录 `docs/initiatives/{slug}/` 支持安全相对子目录，并实现与上游 `evaluate_plan.py` 逐字节一致的 `bundle_sha256` 计算函数。

## Execution Context

依据已批准 `spec.md` v0.3（`FR-001`～`FR-005`、`DR-004`、`IR-001` #1～#4、`SEC-002`、`NFR-001`、`NFR-002`）。基线 `073a9af` 实测：`src/host/initiative-fs.ts` 中 `listFiles` 未排除 `node_modules/`，`search` 丢弃 `listFiles().truncated`，`validateDocFilename` 拒绝 `/`；`src/host/tools.ts` 中 `initiative_read_file` 先截断前 64 KiB 再按行切片，`RoleHandlers.execute` 先写盘再调 `updateDesignStage`。

## Implementation Boundary

- Must change:
  - `src/host/initiative-fs.ts`：`listFiles`/`search` 优先走隔离 `git ls-files` 与 `rg --json --no-follow`（缺 `rg` 时安全 `.gitignore` 感知 JS 兜底），始终强制排除敏感黑名单（`.git/`、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`），所有截断源准确透传 `truncated: true`；新增流式真行分页 `readFileLines`（先定位 `offset` 再按 `limit` 与 64 KiB 输出上限截断，返回 `startLine`/`endLine`/`totalLines`/`truncated`/`eof`）；`validateDocFilename` 放宽为受控相对子路径 `.md`（逐段 `ensureSafeDirectoryChain` 禁 `..`/绝对路径/隐藏段/符号链接/非 `.md`，单文件 <=256 KiB，单主题总上限 <=2 MiB）；导出 `computePlanBundleSha256`（`cwd = docs/initiatives/{slug}` 下归一化相对 POSIX 路径 `plan.md` 与 `plans/**/*.md` 按字典序 `"\n".join(...)` **无尾随换行**）。
  - `src/host/initiative-git.ts`（新）：只读 Git 基线工具实现 `op: 'head' | 'status' | 'log' | 'show'`，强制 `GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`core.hooksPath=/dev/null`、10s 超时、`maxCount <= 50`、`show` 64 KiB 截断、拒绝 `-` 开头参数与写操作，输出全量脱敏。
  - `src/host/initiatives.ts`：导出单源阶段迁移校验辅助函数（如 `canTransitionInitiativeStage` / `assertInitiativeStageTransition`，复用 `ALLOWED_TRANSITIONS`），供 `src/host/tools.ts` 在写盘前执行原子校验而不重复维护状态表。
  - `src/codex/tools.ts` 与 `src/host/tools.ts`：注册 `initiative_git_info`（`roleTools.design` 从 5 个增至 6 个工具），升级 `initiative_list_files`/`initiative_search`/`initiative_read_file` 参数，将 `initiative_write_doc` 的 `stage` 合法性校验前置到写盘之前确保非法跳转零文件写入与零孤儿回执。
  - `tests/design-session.test.ts` 与 `tests/web-workbench-phase-b.test.ts`：仅同步更新受 `initiative_git_info` 变更影响的既有 `design` 工具数断言（5 → 6，严格保持沙箱/禁用内置工具/安全断言不变）。
- May change: 上述文件内私有辅助函数与对应单元测试文件。
- Must not change: `Protected files/surfaces` 所列全部核心领域、存储、执行器、远端交付与终端路径，不改动 SQLite `formatVersion`。

## Planned Steps

1. 升级 `src/host/initiative-fs.ts`：实现 `.gitignore` 感知检索（`git ls-files`/`rg` + JS 兜底）、强制敏感黑名单与 `truncated` 透传、真行分页 `readFileLines`、受控相对子目录读写与 `computePlanBundleSha256`。
2. 新增 `src/host/initiative-git.ts`：实现白名单只读 Git 封装与参数注入/脱敏护栏。
3. 更新 `src/host/initiatives.ts`（导出单源阶段迁移校验函数）、`src/codex/tools.ts` 与 `src/host/tools.ts`：接线新旧 `design` 工具并将 `stage` 转换校验严格前置至 `writeInitiativeDoc` 之前。
4. 补充并运行 `tests/initiative-fs.test.ts`、`tests/initiative-git.test.ts`、`tests/host-tools.test.ts`，同步更新 `tests/design-session.test.ts` 与 `tests/web-workbench-phase-b.test.ts` 中的 `design` 工具列表断言（5 → 6），并运行全量 `npm test` 验证零回归。

## Tests and Evals

- Test files to add/update: `tests/initiative-fs.test.ts`, `tests/initiative-git.test.ts`, `tests/host-tools.test.ts`, `tests/design-session.test.ts`, `tests/web-workbench-phase-b.test.ts`
- Test layers & real/mock boundary: Unit + Functional + Targeted Regression；使用真实临时 Git 仓库、真实 `rg` 与模拟无 `rg` 兜底路径、真实大文件（>3000 行 / >100 KiB），严禁 mock 路径安全校验。
- Commands: `node --test tests/initiative-fs.test.ts tests/initiative-git.test.ts tests/host-tools.test.ts tests/design-session.test.ts tests/web-workbench-phase-b.test.ts` && `npm test`（健康信号：全部测试通过、`0 failed`）。
- Required cases: 含 `node_modules/` 与未忽略 `.env`/私钥的仓库搜索命中源码且 `truncated` 准确；无 `rg` 兜底等价一致；>3000 行文件 `offset=2600` 返回尾部；`initiative_git_info` 覆盖 `head`/`status`/`log`/`show` 并拒绝 `-` 开头 ref；`plans/tasks/TASK-001.md` 写入成功而 `..`/隐藏目录/中间符号链接/超 2 MiB 聚合包 100% 拦截；`computePlanBundleSha256` 与 `evaluate_plan.py .` 逐字节一致；`executing → spec` 写盘前拒绝且原文件 SHA-256 零变化、无回执。
- Deferred to Verifying (independent-test): 跨模块端到端 `AC-001`/`AC-002` 与 20,000 文件性能基准在 `TASK-003` 及 `Verifying` 外环核查。
- Pass thresholds: 新增与既有测试 100% 通过，安全对抗用例拦截率 100%，大文件尾部读取 <200ms。

## Completion Evidence

变更 diff、`node --test` 与全量 `npm test` 完整输出、与 `evaluate_plan.py` 哈希逐字节比对记录及任务交接报告。

## Stop Conditions

若发现 `rg` 输出格式与本机版本不兼容、或 `RoleHandlers` 写前校验与现有 `tool_receipts` 重放语义冲突，立即暂停并升级项目发起人。

## Risks and Escalation

风险：`.gitignore` 逻辑误漏非 Git 仓库或忽略了敏感文件黑名单；缓解：独立测试非 Git 目录兜底与未写进 `.gitignore` 的 `.env`/`.key` 强制拦截。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；审阅人及集成人：项目发起人；合流前须通过只读安全审阅并解锁 `TASK-002`。
