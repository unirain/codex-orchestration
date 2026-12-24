# Task Plan: 锁定 vendor/sdlc-tickets、受信任配置、脚本代跑与单源 plan-graph 解析器

ID: TASK-004
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007, FR-008, FR-009, BR-001, BR-002, DR-005, IR-001, IR-003, SEC-001, NFR-001, NFR-002, DEC-001, DEC-002, AC-004, AC-005
Depends on: TASK-003, GATE-001
Parallel group: PG-MVP1-FOUNDATION
Parallelization class: Parallel-partitioned
Primary engineer: 项目发起人
Agent role/runtime: Builder Lane 1 (Codex / Antigravity)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 2-4
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp1-sdlc
Worktree: codex-orchestration-d2i-mvp1-sdlc
Expected write set: `.gitmodules`, `vendor/sdlc-tickets`, `src/host/config.ts`, `src/host/sdlc-adapter.ts`, `src/host/plan-graph.ts`, `tests/config-discovery.test.ts`, `tests/sdlc-adapter.test.ts`, `tests/plan-graph.test.ts`
Protected files/surfaces: `src/core/*`, `src/store.ts`, `src/effects.ts`, `src/executor/*`, `src/host/storage.ts`, `src/host/initiatives.ts`, `src/host/supervision.ts`, `src/host/delivery.ts`, `src/host/github.ts`, `src/codex/*`, `src/terminal/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `src/host/sdlc-adapter.ts`, `src/host/plan-graph.ts`, `Config` 扩展字段
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp1 / 项目发起人
Human checkpoint: GATE-002

## Objective

通过 Git submodule 离线锁定上游 `https://github.com/unirain/sdlc-tickets` 至 `vendor/sdlc-tickets`，扩展 `Config` 支持受信任 `designSkillsDir`/`verifierTestPaths` 与 4 个新角色模型字段，实现 6 技能白名单读取与宿主代跑上游 `evaluate_*.py` 适配器，以及严格替代模糊 `extractPlanTasks` 的单一源头 `plan-graph.ts` 解析与冲突检测引擎。

## Execution Context

在 `GATE-001` 合入 MVP-0 后基于新 `master` 启动，与 `TASK-005` 处于并行组 `PG-MVP1-FOUNDATION`（写入文件 100% 零重叠）。须完整落实 `spec.md` v0.3 `FR-007`～`FR-009`、`DEC-001`、`DEC-002` 及审批携带约束（`Protected files/surfaces` 机器可读校验、`### GATE-NNN` 子弹字段 `- Depends on:`/`- Evidence:`/`- Unlocks:`、兼容 `None` 与 `- Test files:` 别名）。

## Implementation Boundary

- Must change:
  - `.gitmodules` 与 `vendor/sdlc-tickets`：按 `IMP-003` 通过 `git submodule add https://github.com/unirain/sdlc-tickets vendor/sdlc-tickets` 锁定上游主干最新 commit SHA（前提条件：`TASK-004` 执行环境具备一次性出网访问 GitHub 权限；锁定合入后运行时及所有后续任务均 100% 离线，仅需在新建工作树执行 `git submodule update --init --recursive`；锁定 SHA 记录于执行报告供 `GATE-002` 核验）。
  - `src/host/config.ts`：新增可选受信任字段 `designSkillsDir`、`verifierTestPaths`、`evaluatorModel`、`researcherModel`、`verifierTestModel`、`verifierCheckModel`；为 `designSkillsDir` 实现完整的路径链安全校验函数（不仅校验叶目录属主/非符号链接/`mode & 0o022 === 0`，还须逐级向上遍历祖先目录校验非用户态中间符号链接与非非粘滞群组/全局可写权限、安全放行 OS 系统 root 根符号链接如 `/var` → `/private/var`，并比对 `realpathSync(designSkillsDir)` 与 `realpathSync(repoDir)` 严禁其指向目标仓库内部含中间符号链接指向 `repoDir/.agents/`）。
  - `src/host/sdlc-adapter.ts`（新）：实现 6 技能严格白名单（`intent-readiness`/`spec-readiness`/`plan-readiness`/`readiness-eval`/`independent-test`/`implementation-check`）与 `SKILL.md`/`references/*.md`/`assets/templates/*.md` `realpath` 只读读取；实现宿主代跑 `evaluate_intent.py`/`evaluate_spec.py`/`evaluate_plan.py`（`cwd = docs/initiatives/{slug}`、最小干净环境、5s 超时、缺 `python3` 返回 `PYTHON_UNAVAILABLE` fail-closed）；实现确定性豁免头生成与防伪校验（`Intent: Waived by human ({waiverId}, sha256: {waiverHash8})` 与 `Specification: Waived by human ({waiverId})` / `Specification version: waived-{waiverHash8}`）。
  - `src/host/plan-graph.ts`（新）：单一源头严格解析 `plan.md`（接受 `## Task Map and Dependencies` / `## Execution Orchestration` / `## Dependency Graph and Task Plan` 下的 `### Deliverable Map` 固定 5 列，与 `## Human Checkpoints` 下 `### GATE-\d{3}` 子弹字段 `- Depends on:`/`- Evidence:`/`- Unlocks:`）及 `plans/tasks/TASK-*.md`（顶部 `ID`/`Status`/`Depends on`/`Parallel group`/`Expected write set`/`Protected files/surfaces` 机器可读路径校验 + `## Tests and Evals` 下 `- Commands:` 与 `- Test files to add/update:`/`- Test files:`，支持 `None`/`Not applicable`）；推导 `allowedTestPaths = (verifierTestPaths ∪ taskTestFiles) \ protectedFiles`；检测孤立 `TASK-*.md`、未知依赖、依赖环及无先后关系 Deliverable / 同 `Parallel group` 写集路径/glob 交集碰撞。
- May change: 上述文件与对应单测文件。
- Must not change: `TASK-005` 独占的 `src/host/storage.ts`、`src/host/initiatives.ts`、`src/host/supervision.ts`、`src/codex/*` 以及全局受保护面。

## Planned Steps

1. 添加并锁定 `vendor/sdlc-tickets` submodule，验证离线目录结构与 `evaluate_*.py` 真实脚本存在。
2. 扩展 `src/host/config.ts` 的受信任字段路径链校验与 `tests/config-discovery.test.ts` 对抗用例（叶目录 `0o666`/符号链接、祖先目录 `0o777`、中间符号链接指向 `repoDir/.agents/` 均 100% 拒绝）。
3. 实现 `src/host/sdlc-adapter.ts` 与 `tests/sdlc-adapter.test.ts`（含真实 `python3` 执行锁定脚本验证与模拟缺 `python3` fail-closed）。
4. 实现 `src/host/plan-graph.ts` 与 `tests/plan-graph.test.ts`（覆盖合规 12 任务 / 4 `GATE` 夹具、`improvement`/`bug` 计划、以及所有负例阻断）。

## Tests and Evals

- Test files to add/update: `tests/config-discovery.test.ts`, `tests/sdlc-adapter.test.ts`, `tests/plan-graph.test.ts`
- Test layers & real/mock boundary: Unit + Functional + Integration（调用真实锁定 `vendor/sdlc-tickets` 脚本与真实本机 `python3`；仅在缺 `python3` 负例中注入不存在的可执行路径）。
- Commands: `node --test tests/config-discovery.test.ts tests/sdlc-adapter.test.ts tests/plan-graph.test.ts` && `npm test`（健康信号：`0 failed`）。
- Required cases: 6 技能白名单与逃逸拦截；叶目录与祖先目录 `0o666`/`0o777`、叶符号链接、中间符号链接指向 `repoDir/.agents/` 100% 拒绝；`evaluate_spec.py` 与 `evaluate_plan.py .` 对确定性豁免头与 `Deliverable Map` 实跑通过且 `bundle_sha256` 逐字节相等；缺 `python3` fail-closed；`AC-005` 正例（12 任务/11 `BLOCKED`/4 `GATE` + `improvement`/`bug` 计划 + `None`/`- Test files:` 别名）与负例（旧三列表、无 `Deliverable Map`、非机器可读 `Protected files/surfaces`、孤立 `TASK-*.md`、环依赖、`src/host/*` vs `src/host/runtime.ts` 并行交集）。
- Deferred to Verifying (independent-test): 宿主运行期接线与端到端编排在 `TASK-006`、`TASK-009` 与 `Verifying` 核验。
- Pass thresholds: 全部单测与真实脚本集成测试 100% 通过。

## Completion Evidence

锁定 commit SHA、变更 diff、真实 `evaluate_*.py` 跑测输出与全部测试绿灯报告。

## Stop Conditions

若锁定上游 `vendor/sdlc-tickets` 中 `evaluate_plan.py`/`evaluate_spec.py` 存在与 `spec.md` v0.3 假设不符的破坏性语法差异，立即停止并上报发起人于 `GATE-002` 前处理。

## Risks and Escalation

风险：路径/glob 交集算法漏判复杂通配符导致并行冲突；缓解：先规范化 POSIX 路径并覆盖精确路径、目录前缀、单星与双星 glob 交集单测矩阵。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告（附锁定 commit SHA）；由协调者与 `TASK-005` 合流至 `work/design-to-impl-mvp1` 后执行 `git submodule update --init --recursive` 并解锁 `TASK-006`。
