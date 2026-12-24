# Feature Execution Plan: Design-to-Impl 全链路 SDLC 协作管线（MVP-0 / MVP-1 / MVP-2）

ID: FEAT-001
Type: Feature
Status: APPROVED — READY TO IMPLEMENT
Version: 0.2
Verification tier: strict
Verification tier rationale: 涉及 SQLite 两次版本升级（v4→v5→v6）、不可变 /handoff/:ro 挂载、容器化零出网只读调研、外环独立测试写边界、GitHub 远端集成分支创建与 AI HIL 安全门禁，必须采用 strict 全双环验证（independent-test + implementation-check + Continuous Evals + UI 视觉闭环 + 关键路径人工逐行审阅）。
Parent epic/enabler: None（独立特性；父基线为项目规格 v0.46 与 Web 工作台规格 v0.1）
Requirements: FR-001～FR-015、BR-001～BR-009、DR-001～DR-005、IR-001～IR-004、AI-001～AI-005、SEC-001～SEC-005、NFR-001～NFR-003、OBS-001、AC-001～AC-012、DEC-001～DEC-003
Depends on: None
Owner: 项目发起人
Integration owner: 项目发起人
Specification: [已批准规格 v0.3](spec.md#human-approval)
Specification version: 0.3
Repository: unirain/codex-orchestration（本地工作区 /Users/lim/workspace/code/unirain/codex-orchestration）
Base revision: 073a9af910d561b2c614202ba601a547983a9520

> 本计划中的 `FEAT-001`、`TASK-001`～`TASK-015`、`GATE-001`～`GATE-005`、`D-001`～`D-009` 编号仅在本特性规划根 `docs/plans/design-to-impl-pipeline/` 内有效，与 `docs/project/` 或 `docs/features/web-workbench/` 同名编号无关。

## Outcome and Scope

- **交付结果**：按 **MVP-0 → MVP-1 → MVP-2** 三段顺序交付、每段经独立验收门禁合入 `master`，构建端到端可审计的 Design-to-Impl SDLC 协作管线：
  - **MVP-0（`D-001`：`TASK-001`～`TASK-003`，`GATE-001`，零 SQLite 升版）**：修复 `Design` 检索 `.gitignore`/敏感黑名单/`truncated` 透传、大文件真行分页、只读 Git 基线与非原子写盘；放开 `docs/initiatives/{slug}/` 安全相对子目录；补全已存在上游审批链新鲜度校验与 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/` 冻结 `/handoff/:ro` 挂载。
  - **MVP-1（`D-002`～`D-005`：`TASK-004`～`TASK-009`，`GATE-002`～`GATE-003`，SQLite v4→v5）**：通过 `vendor/sdlc-tickets` submodule 离线锁定上游 `unirain/sdlc-tickets`（并支持受信任 `designSkillsDir` 覆盖），接入 6 技能白名单只读工具、宿主代跑目录级 `evaluate_*.py`（缺 `python3` fail-closed）、默认冷上下文 `readiness-eval`（支持显式豁免）与前置阶段豁免头；以单一源头严格结构化解析替代模糊 `extractPlanTasks`，落地 `1 Ticket = 1 Deliverable PR`、按 `merged` + 人工 `GATE` 解锁、基线/脏树与弹层收敛护栏、兄弟 PR 落后提醒与上游执行报告透传。
  - **MVP-2（`D-006`～`D-009`：`TASK-010`～`TASK-015`，`GATE-004`～`GATE-005`，SQLite v5→v6）**：不可变设计修订版（`rev-1 → rev-2`，起草期冻结旧版待解锁项、取消草稿原子还原、显式 `stop` 替换旧单并可选挂载旧 diff 参考）；提正式 PR/`ready()` 前默认异步两段式独立 `Verifier`（`DIRTY_WORKTREE` fail-closed + 3 点 merge-base `protectedFiles` 确定性拦截 + 隔离容器 `verifier-test` 核验 `HEAD === verifiedCommit` 与工作树均落于 `allowedTestPaths` 后立即清理克隆区 + 冷上下文 `verifier-check`，<=2 轮返工熔断与人工暂停优先）；双模只读 `Repo Researcher`（宿主 LLM + `--read-only --network=none` 去敏容器命令执行，无 Docker 降级宿主只读）；可选远端集成分支（`prepareTicket` `sourceBranch` + `Remote.createBranch`）。
- **审批携带约束（来自 `spec.md` v0.3 Human Approval）**：全部 5 项 `IMPORTANT` 加固与 4 项 `NIT` 已强制内化至对应任务卡：
  1. `verifier-test` 同时核验 `HEAD === verifiedCommit` 与 `git status --porcelain` 落于 `allowedTestPaths`（`TASK-010`）；
  2. `Protected files/surfaces` 强制机器可读路径/glob 校验，`### GATE-NNN` 使用子弹字段 `- Depends on:` / `- Evidence:` / `- Unlocks:`（`TASK-004`）；
  3. `protectedFiles` 核验采用 3 点 merge-base diff `{targetBaseRef}...HEAD` 防兄弟 PR 同步误报（`TASK-011`）；
  4. `evaluator` / `verifier-check` / `researcher` 宿主 LLM 轮次均设 5 分钟超时与最多 1 次格式修复重试、失败记 `infra_error` 不占 2 轮返工（`TASK-006`、`TASK-011`）；
  5. 阶段 1 验证克隆工作区导出 `verifier-stage1.patch`/日志/报告后立即清理（`TASK-010`）；
  6. 统一 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/` 路径（`TASK-002`、`TASK-011`）、`CodexSession` 为 `verifier-test` 开放 `externallySandboxed` 与 `ticketId` 绑定（`TASK-005`）、解析器兼容 `None` 与 `- Test files:` 别名（`TASK-004`）、MVP-0 对既有 `plan.md` 单文件旧审批 fail-closed 要求一次性按 `__plan_bundle__` 重批（`TASK-002`）。
- **非目标与保留行为**：不维护 `sdlc-tickets` 裁剪分叉副本、不引入 LLM 调度器、不修改 `src/core/*` / `domain_*` / `src/host/delivery.ts` 单 Ticket 单 PR 与不可变 Mandate 不变量、绝不从目标 `repoDir` 加载 Skill、不挤占编码 Worker 3+1 容器槽位、不破坏既有 CLI/终端 `chat`/`Main` 快速建单与 `legacy` 降级。

## Current-System Findings

全部基于仓库基线 `073a9af910d561b2c614202ba601a547983a9520`（`unirain/codex-orchestration`，分支 `master`）实测核对（Observed）：

- **运行时与工具链**：Node `v26.13.0`（`package.json` 要求 `>=24.2.0`，根依赖仅 `@earendil-works/pi-tui@1.6.0`），Python `3.9.6`，`/opt/homebrew/bin/rg` 可用；后端测试命令 `npm test`（`node --test tests/*.test.ts`，共 51 个测试文件），前端位于 `web/`（React 19 + Vite 6 + Vitest 3，命令 `npm --prefix web run test` 与 `npm --prefix web run build`）。
- **既有缺陷实证**：
  - `src/host/initiative-fs.ts`：`listFiles()` 未过滤 `.gitignore`/`node_modules/`，`search()` 丢弃 `listFiles().truncated`，`validateDocFilename()` 拒绝 `/`；
  - `src/host/tools.ts`：`initiative_read_file` 先用 `readRepoFile()` 截断前 64 KiB 再按行分页（3109 行的 `src/host/runtime.ts` 后半段返回空）；`RoleHandlers.execute()` 先写盘再调 `updateDesignStage()` 导致 `executing → spec` 脏写无回执；
  - `src/host/initiatives.ts`：`extractPlanTasks()` 默认全选 `BLOCKED` 任务并忽略 `GATE`；
  - `src/host/runtime.ts`：`initiative-spawn` 仅检 `plan.md` 哈希不检上游 `intent.md`/`spec.md` 新鲜度，一次性全派发且只向 Worker 传两行文本；`role-model` 仅接受 `'main' | 'worker' | 'design'`；`Host.ready()` 强校验非草稿 PR、分支、干净工作树与当前树测试；
  - `src/executor/workspace.ts`、`src/host/delivery.ts`、`src/host/github.ts`：`prepareTicket()` 将拉取起点与 PR 目标耦合为单一 `baseBranch`；`Delivery.assertPull()` 强校验 `pr.branch === ref.branch && pr.base === ref.base`；`Remote`/`GitHub` 无创建远端分支接口；
  - `src/codex/tools.ts`、`src/codex/session.ts`、`src/host/config.ts`、`src/host/supervision.ts`：`Role` 仅含 3 角色；`CodexSession` 已验证 App Server `0.171.0`/`0.172.0`/`0.179.0` 并支持 `options.tools` 子集裁剪，`externallySandboxed` 当前仅允许 `worker`；`storage.ts` 当前 `formatVersion = 4`（自动 `VACUUM INTO` `0600` 备份）。
- **上游参考脚本实证**：本地 `.agents/plugins/sdlc-tickets/skills/` 中 `evaluate_intent.py`、`evaluate_spec.py`、`evaluate_plan.py` 均仅依赖 Python 3 标准库；`evaluate_plan.py` 对 `plan.md` + `plans/**/*.md` 使用 `"\n".join(...)` 无尾随换行计算 `bundle_sha256`，对 `Expected write set` 执行 `has_machine_readable_paths` 路径校验（对 `Protected files/surfaces` 仅校验非空，因此 `plan-graph.ts` 在 `TASK-004` 中补充 `Protected files/surfaces` 机器可读路径/glob 校验），并校验 `## Tests and Evals` 下的 `- Commands:` 与 `- Test files to add/update:`（含 `- Test files:` 与 `None` 别名）。

## Implementation Strategy

遵循「三档阶段分支依次合入 `master` + 契约先行冻结 + 最高 2 路零文件重叠隔离工作树并行 + `strict` 双环验证 + 5 道人工门禁」策略（`IMP-001`～`IMP-004`）：

1. **MVP-0（分支 `work/design-to-impl-mvp0`，`D-001`：`TASK-001` → `TASK-002` → `TASK-003` → `GATE-001`）**：核心文件紧耦合且体量聚焦，单写入车道顺序修复读/搜/分页/Git 基线/安全子目录/原子写盘，再接入全链新鲜度、`__plan_bundle__` 审批、`/handoff/:ro` 挂载与前端层级文档展示，完成 MVP-0 集成验收与视觉检查，经 `GATE-001` 合入 `master`。
2. **MVP-1（分支 `work/design-to-impl-mvp1`，`D-002`～`D-005`：`PG-MVP1-FOUNDATION` → `TASK-006` → `GATE-002` → `PG-MVP1-APP` → `TASK-009` → `GATE-003`）**：
   - 基于合入 MVP-0 后的 `master` 并行启动 `PG-MVP1-FOUNDATION`（`TASK-004` 锁定 `vendor/sdlc-tickets` + `sdlc-adapter` + `plan-graph` // `TASK-005` SQLite v4→v5 + `CodexSession`/`Supervision` 7 角色扩展，文件 100% 零重叠）；
   - 协调者合流后由 `TASK-006` 串接宿主冷评测、Deliverable/`GATE` 确定性编排并冻结 `api-contract-mvp1.md`，过 `GATE-002`（发起人核对 submodule SHA 与冻结契约）；
   - 并行启动 `PG-MVP1-APP`（`TASK-007` Web Gateway // `TASK-008` Web SPA，文件 100% 零重叠），合流后 `TASK-009` 完成 `AC-004`～`AC-007` 端到端验收与 Continuous Eval，过 `GATE-003` 合入 `master`。
3. **MVP-2（分支 `work/design-to-impl-mvp2`，`D-006`～`D-009`：`PG-MVP2-RUNTIME` → `TASK-012` → `GATE-004` → `PG-MVP2-APP` → `TASK-015` → `GATE-005`）**：
   - 基于合入 MVP-1 后的 `master` 并行启动 `PG-MVP2-RUNTIME`（`TASK-010` 执行器 `sourceBranch`/研究容器/验证容器 + `Remote.createBranch` // `TASK-011` SQLite v5→v6 + 修订管理器 + Verifier/Researcher 宿主编排器，文件 100% 零重叠）；
   - 协调者合流后由 `TASK-012` 串接宿主全链路工具/命令并冻结 `api-contract-mvp2.md`，过 `GATE-004`；
   - 并行启动 `PG-MVP2-APP`（`TASK-013` Web Gateway // `TASK-014` Web SPA，文件 100% 零重叠），合流后 `TASK-015` 执行 `AC-008`～`AC-012` 全量验收、对抗注入/HIL Eval 与全量回归，过 `GATE-005` 合入 `master`。

### 实施决策记录

| ID | 决策 | 状态 | 依据 |
|---|---|---|---|
| `IMP-001` | 三档顺序阶段分支交付（`work/design-to-impl-mvp0` → `mvp1` → `mvp2` 依次过门禁合入 `master`），采用「项目发起人（唯一审阅/集成人）+ 协调者 + 最高 2 路零写集重叠隔离工作树写入 + 独立只读审阅/验证」，不启用夜间无人值守 | 已确认 | 2026-12-24 发起人明确确认方案 A1 |
| `IMP-002` | `Verification tier` 设为 `strict`：全双环 `independent-test` + `implementation-check` + Continuous Evals（`evals/design-to-impl-mvp1.json`、`evals/design-to-impl-mvp2.json`）+ UI 变更 2–3 轮浏览器截图视觉闭环 + 关键安全/迁移文件人工逐行审阅 | 已确认 | 2026-12-24 发起人明确确认方案 A2 |
| `IMP-003` | 在 `TASK-004` 中通过 `git submodule add https://github.com/unirain/sdlc-tickets vendor/sdlc-tickets` 锁定当时上游 `main` 最新 commit SHA，在 `GATE-002` 由发起人核对锁定 SHA 与真实脚本集成实测 | 已确认 | 2026-12-24 发起人明确确认方案 A3 |
| `IMP-004` | 严格禁止 `git commit` `.codex/tickets/reviews/` 下的评测报告与 UI 截图；测试夹具中的 `Deliverable Map` 与 `### GATE-NNN` 全面遵循本计划自身采用的规范语法，实现“自举验证” | Proposed（随本计划确认） | 与 `spec.md` `FR-009`、`DR-003` 一致 |

## Change-Impact Map

| Surface | Verified current state | Planned change | Requirements | Risk |
|---|---|---|---|---|
| `src/host/initiative-fs.ts` 与 `src/host/initiative-git.ts`（新） | 无 `.gitignore` 过滤、丢 `truncated`、禁子目录、无只读 Git 工具 | MVP-0 升级 `git ls-files`/`rg` + JS 兜底、真行分页、安全相对子目录与 `bundle_sha256`（无尾随换行）、新增只读 Git 工具 | `FR-001`～`FR-003`、`FR-005`、`DR-004`、`IR-001`、`SEC-002` | 高：宿主只读安全面 |
| `src/host/handoff.ts`（新）与 `src/executor/runtime.ts` | 无 `/handoff/:ro` 挂载与快照冻结 | MVP-0 冻结不可变快照至 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/` 并以 Docker readonly bind mount 挂入 Worker | `FR-006`、`DR-001`、`IR-004`、`SEC-004` | 高：容器隔离面 |
| `.gitmodules`、`vendor/sdlc-tickets`、`src/host/config.ts` | 无上游 Skill 锁定与 `designSkillsDir`/`verifierTestPaths`/新角色模型配置 | MVP-1 锁定 submodule；`config.ts` 新增受信任 `designSkillsDir`（`0o022`/属主/非符号链接）、`verifierTestPaths` 与 4 个新角色模型字段 | `FR-007`、`FR-009`、`BR-001`、`IR-003`、`SEC-001`、`DEC-001` | 高：供应链信任边界 |
| `src/host/sdlc-adapter.ts`（新）与 `src/host/plan-graph.ts`（新） | 无 Skill 读取/脚本代跑；`extractPlanTasks` 模糊启发式 | MVP-1 实现 6 技能白名单读取、`evaluate_*.py` 子进程代跑（`cwd` 归一化、缺 `python3` fail-closed）与单一源头 `Deliverable Map`+`GATE`+`TASK-*.md` 严格解析及写集交集校验 | `FR-007`～`FR-009`、`BR-002`、`DR-005`、`IR-001`、`DEC-002` | 高：授权解析面 |
| `src/host/storage.ts`、`src/host/initiatives.ts`、`src/host/supervision.ts` | `formatVersion = 4`；3 角色用量统计 | MVP-1 升 v5（5 张增量宿主表，自动 `0600` 备份、零改 `domain_*`）与 7 角色用量统计；MVP-2 升 v6（2 张增量宿主表） | `DR-002`、`AI-001`、`NFR-003`、`DEC-003` | 高：持久化升级面 |
| `src/codex/tools.ts`、`src/codex/session.ts` | 3 角色；`externallySandboxed` 仅限 `worker` | MVP-0 新增 `initiative_git_info`；MVP-1 扩展 7 角色、`hostOnly` 校验（`0.171.0`/`0.172.0`/`0.179.0`）、`verifier-test` `externallySandboxed`+`ticketId` 绑定并仅暴露 MVP-1 已接线工具；MVP-2 在 `TASK-012` 补齐 `initiative_research`/`orchestrator_request_verify` 等 MVP-2 工具定义 | `IR-001`、`IR-002`、`AI-001`、`AI-002` | 高：会话核心层 |
| `src/host/deliverable-orchestrator.ts`（新）、`src/host/tools.ts`、`src/host/runtime.ts`、`src/host/chat.ts`、`src/host/trace.ts` | 先写盘再检 stage；全派发无依赖/GATE；仅 `plan.md` 校验 | MVP-0 修原子写与全链新鲜度；MVP-1 接冷评测、豁免、Deliverable/`GATE` 按 `merged` 解锁、脏树/漂移/弹层护栏与兄弟 PR 提醒；MVP-2 接修订/Verifier/Researcher/集成分支 | `FR-004`、`FR-006`～`FR-015`、`BR-003`～`BR-009`、`IR-003`、`OBS-001` | 高：宿主核心调度 |
| `src/executor/workspace.ts`、`src/executor/research-runtime.ts`（新）、`src/executor/verification-runtime.ts`（新）、`src/host/github.ts` | `prepareTicket` 单一 `baseBranch`；无研究/验证容器；`Remote` 无建分支 | MVP-2 `prepareTicket` 增可选 `sourceBranch`；`Remote.createBranch()`；零出网去敏研究容器；克隆验证容器（`HEAD`+`status` 校验+即删） | `FR-013`～`FR-015`、`IR-004`、`SEC-003`～`SEC-005`、`DEC-003` | 高：容器与远端写安全面 |
| `src/host/revisions.ts`（新）、`src/host/verifier.ts`（新）、`src/host/researcher.ts`（新） | 不存在 | MVP-2 不可变修订版（冻结/取消原子还原/显式替换）、两段式 Verifier（3 点 diff/<=2 轮熔断/人工暂停优先/5m+1 次修复）与双模 Researcher | `FR-012`～`FR-014`、`BR-005`、`BR-007`、`AI-002`、`AI-004` | 高：状态机与 HIL 护栏 |
| `src/web/gateway.ts`、`src/web/pool.ts` 与 `web/src/*` | 仅 Phase B 4 个路由与平铺文档/简单勾选弹层 | MVP-0 展示层级文档；MVP-1 透传并渲染校验/冷评测/豁免/Deliverable+`GATE`/收窄弹层/角色模型；MVP-2 透传并渲染修订/替换/Verifier/集成分支二次确认 | `FR-005`、`FR-007`～`FR-015`、`IR-003`、`OBS-001` | 中：前后端接口与 UX |

**受保护面（全计划机器可读清单，任何任务禁止擅改）**：`src/core/*`、`src/store.ts`、`src/effects.ts`、`src/host/delivery.ts`、`src/terminal/*`、`docs/project/*`、`docs/plans/design-to-impl-pipeline/intent.md`、`docs/plans/design-to-impl-pipeline/spec.md`（各任务卡另按自身写边界把不归其修改的 `src/executor/*`、`src/host/github.ts` 等列入任务级 `Protected files/surfaces`）。

## Task Map and Dependencies

### Deliverable Map

> 注：本表中 `D-002`（`TASK-004`/`005`/`006`）与 `D-006`（`TASK-010`/`011`/`012`）为本特性三档阶段合流交付单元（含协调者编排的 2 路并行子工作树），区别于运行期由 `spec.md` `FR-010`/`AI-003` 生成的 Deliverable Ticket（单 Ticket 内多 TASK 在单一共享工作树中按序执行）。

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| `D-001` | `TASK-001`, `TASK-002`, `TASK-003` | None | `GATE-001` | MVP-0：修复 Design 检索/分页/Git 基线/原子写盘、放开安全子目录、全链审批新鲜度校验与 `/handoff/:ro` 冻结挂载并完成 MVP-0 验收 |
| `D-002` | `TASK-004`, `TASK-005`, `TASK-006` | `GATE-001` | `GATE-002` | MVP-1 宿主底座：锁定 `vendor/sdlc-tickets`、单源 `plan-graph` 解析、SQLite v4→v5、7 角色会话扩展、冷评测与 Deliverable/`GATE` 编排并冻结 `api-contract-mvp1.md` |
| `D-003` | `TASK-007` | `GATE-002` | None | MVP-1 Web Gateway 路由透传、SSE 事件增量与 `legacy` 能力降级 |
| `D-004` | `TASK-008` | `GATE-002` | None | MVP-1 Web SPA 文档校验/冷评测/豁免、Deliverable+`GATE` 面板、收窄弹层护栏与全角色控制 UI |
| `D-005` | `TASK-009` | `D-003`, `D-004` | `GATE-003` | MVP-1 端到端集成验收（`AC-004`～`AC-007` + 重启恢复 + Continuous Eval `design-to-impl-mvp1`）与合入 `master` |
| `D-006` | `TASK-010`, `TASK-011`, `TASK-012` | `GATE-003` | `GATE-004` | MVP-2 宿主与执行器底座：`sourceBranch`/`Remote.createBranch`/去敏只读研究容器/克隆外环验证容器、SQLite v5→v6、修订回流、两段式 `Verifier` 接线并冻结 `api-contract-mvp2.md` |
| `D-007` | `TASK-013` | `GATE-004` | None | MVP-2 Web Gateway 修订/替换/验证/集成分支路由透传与 SSE |
| `D-008` | `TASK-014` | `GATE-004` | None | MVP-2 Web SPA 修订历史、显式替换、`Verifier` 报告抽屉与集成分支二次确认 UI |
| `D-009` | `TASK-015` | `D-007`, `D-008` | `GATE-005` | MVP-2 全量端到端验收（`AC-008`～`AC-012` + 对抗/HIL Continuous Eval `design-to-impl-mvp2` + 全量回归）与终验合入 `master` |

### Atomic Task Breakdown

| Task | Deliverable | Outcome | Depends on | Parallel group | Write boundary | D/M | Owner |
|---|---|---|---|---|---|---|---|
| [TASK-001](plans/tasks/TASK-001-design-fs-git-atomic.md) | `D-001` | 修复检索 `.gitignore`/`truncated`、大文件真分页、只读 Git 基线、安全子目录、`bundle_sha256` 与写前 `stage` 校验 | None | None | `src/host/initiative-fs.ts`, `src/host/initiative-git.ts`, `src/host/initiatives.ts`, `src/codex/tools.ts`, `src/host/tools.ts`, 对应测试与既有工具数对齐测试 | D2/M2 | 项目发起人 |
| [TASK-002](plans/tasks/TASK-002-handoff-and-chain-check.md) | `D-001` | 全链已存在上游新鲜度、`__plan_bundle__` 审批（旧单文件 fail-closed）、`/handoff/:ro` 冻结挂载与层级文档面板 | `TASK-001` | None | `src/host/handoff.ts`, `src/host/initiatives.ts`, `src/host/runtime.ts`, `src/executor/runtime.ts`, `web/src/types.ts`, `web/src/state/useWorkbenchStore.ts`, `web/src/components/DocumentsPanel.tsx`, `web/src/styles.css`, 对应测试与 Phase B 审批契约对齐测试 | D2/M2 | 项目发起人 |
| [TASK-003](plans/tasks/TASK-003-mvp0-acceptance.md) | `D-001` | MVP-0 端到端集成验收（`AC-001`～`AC-003`）、UI 视觉验证与既有回归 | `TASK-002` | None | `tests/mvp0-acceptance.test.ts`, `docs/plans/design-to-impl-pipeline/acceptance-mvp0.md` | D2/M2 | 项目发起人 |
| [TASK-004](plans/tasks/TASK-004-sdlc-adapter-and-plan-graph.md) | `D-002` | 锁定 `vendor/sdlc-tickets`、`designSkillsDir` 路径链校验、6 技能读取、`evaluate_*.py` 代跑与单源 `plan-graph` 严格解析 | `TASK-003`, `GATE-001` | `PG-MVP1-FOUNDATION` | `.gitmodules`, `vendor/sdlc-tickets`, `src/host/config.ts`, `src/host/sdlc-adapter.ts`, `src/host/plan-graph.ts`, 对应单测 | D2/M2 | 项目发起人 |
| [TASK-005](plans/tasks/TASK-005-sqlite-v5-and-session-roles.md) | `D-002` | SQLite v4→v5（5 张增量宿主表、`0600` 备份）与 `CodexSession`/`Supervision` 7 角色扩展（仅暴露 MVP-1 已接线工具） | `TASK-003`, `GATE-001` | `PG-MVP1-FOUNDATION` | `src/host/storage.ts`, `src/host/initiatives.ts`, `src/host/supervision.ts`, `src/codex/tools.ts`, `src/codex/session.ts`, 对应测试与 v5/工具数对齐测试 | D2/M2 | 项目发起人 |
| [TASK-006](plans/tasks/TASK-006-mvp1-host-orchestration.md) | `D-002` | 合流 `004`+`005`、宿主冷评测、豁免头核验、Deliverable/`GATE` 按 `merged` 编排、脏树/漂移/弹层护栏与冻结 `api-contract-mvp1.md` | `TASK-004`, `TASK-005` | None | `src/host/deliverable-orchestrator.ts`, `src/host/handoff.ts`, `src/host/initiatives.ts`, `src/host/tools.ts`, `src/host/runtime.ts`, `src/host/chat.ts`, `src/host/trace.ts`, `api-contract-mvp1.md`, 对应测试与既有审批/Phase B 契约对齐测试 | D2/M2 | 项目发起人 |
| [TASK-007](plans/tasks/TASK-007-mvp1-web-gateway.md) | `D-003` | Gateway 透传 MVP-1 路由（`waive`/`eval`/`gate-approve`/`plan-preview`/`role-model`）、SSE 增量与 `legacy` 降级 | `TASK-006`, `GATE-002` | `PG-MVP1-APP` | `src/web/gateway.ts`, `src/web/pool.ts`, `tests/web-gateway-mvp1.test.ts`, `tests/web-gateway-phase-b.test.ts` | D2/M2 | 项目发起人 |
| [TASK-008](plans/tasks/TASK-008-mvp1-web-ui.md) | `D-004` | Web SPA 文档校验/冷评测、豁免交互、Deliverable/`GATE` 视图、收窄弹层护栏、兄弟 PR 提示、全角色模型与视觉验证 | `TASK-006`, `GATE-002` | `PG-MVP1-APP` | `web/src/App.tsx`, `web/src/styles.css`, `web/src/types.ts`, `web/src/api/client.ts`, `web/src/state/useWorkbenchStore.ts`, 受影响面板/弹层组件与 `web/src/PhaseB.test.tsx`/`web/src/Mvp1.test.tsx` | D3/M1 | 项目发起人 |
| [TASK-009](plans/tasks/TASK-009-mvp1-acceptance.md) | `D-005` | 合流 `007`+`008`、MVP-1 端到端验收（`AC-004`～`AC-007` + 重启恢复）、AI/HIL Continuous Eval 与全量回归 | `TASK-007`, `TASK-008` | None | `tests/mvp1-acceptance.test.ts`, `evals/design-to-impl-mvp1.json`, `docs/plans/design-to-impl-pipeline/acceptance-mvp1.md` | D2/M2 | 项目发起人 |
| [TASK-010](plans/tasks/TASK-010-mvp2-executor-and-github.md) | `D-006` | `prepareTicket` `sourceBranch`、`Remote.createBranch()`、`openResearchContainer`（零出网去敏）与 `openVerificationRuntime`（`HEAD`+`status` 校验+即删） | `TASK-009`, `GATE-003` | `PG-MVP2-RUNTIME` | `src/executor/workspace.ts`, `src/executor/research-runtime.ts`, `src/executor/verification-runtime.ts`, `src/executor/index.ts`, `src/host/github.ts`, 对应测试 | D2/M2 | 项目发起人 |
| [TASK-011](plans/tasks/TASK-011-mvp2-revisions-and-verifier-core.md) | `D-006` | SQLite v5→v6、不可变修订管理器（冻结/取消还原/显式替换）、3 点 merge-base `protectedFiles` 检查与两段式 `Verifier`/`Researcher` 核心状态机 | `TASK-009`, `GATE-003` | `PG-MVP2-RUNTIME` | `src/host/storage.ts`, `src/host/revisions.ts`, `src/host/verifier.ts`, `src/host/researcher.ts`, 对应单测与 v6 版本对齐测试 | D2/M2 | 项目发起人 |
| [TASK-012](plans/tasks/TASK-012-mvp2-host-wiring.md) | `D-006` | 合流 `010`+`011`、补齐 MVP-2 工具定义、宿主接线 `orchestrator_request_verify()`/`initiative_research`/修订/替换/集成分支命令与冻结 `api-contract-mvp2.md` | `TASK-010`, `TASK-011` | None | `src/codex/tools.ts`, `src/host/deliverable-orchestrator.ts`, `src/host/handoff.ts`, `src/host/tools.ts`, `src/host/runtime.ts`, `src/host/chat.ts`, `src/host/trace.ts`, `api-contract-mvp2.md`, 对应测试与工具数对齐测试 | D2/M2 | 项目发起人 |
| [TASK-013](plans/tasks/TASK-013-mvp2-web-gateway.md) | `D-007` | Gateway 透传 MVP-2 路由（修订/取消/替换/集成分支/`ticket-verify`）与 SSE 推送 | `TASK-012`, `GATE-004` | `PG-MVP2-APP` | `src/web/gateway.ts`, `src/web/pool.ts`, `tests/web-gateway-mvp2.test.ts` | D2/M2 | 项目发起人 |
| [TASK-014](plans/tasks/TASK-014-mvp2-web-ui.md) | `D-008` | Web SPA 修订历史、取消草稿、显式替换、`Verifier` 两段式报告/豁免抽屉、集成分支二次确认与视觉验证 | `TASK-012`, `GATE-004` | `PG-MVP2-APP` | `web/src/App.tsx`, `web/src/styles.css`, `web/src/types.ts`, `web/src/api/client.ts`, `web/src/state/useWorkbenchStore.ts`, 受影响面板/弹层组件与 `web/src/Mvp2.test.tsx` | D3/M1 | 项目发起人 |
| [TASK-015](plans/tasks/TASK-015-mvp2-acceptance.md) | `D-009` | 合流 `013`+`014`、MVP-2 全量端到端验收（`AC-008`～`AC-012`）、对抗注入/HIL Continuous Eval 与全量回归 | `TASK-013`, `TASK-014` | None | `tests/mvp2-acceptance.test.ts`, `evals/design-to-impl-mvp2.json`, `docs/plans/design-to-impl-pipeline/acceptance-mvp2.md`, `README.md` | D2/M2 | 项目发起人 |

### Dependency Graph and Critical Path

```mermaid
flowchart LR
  T1("TASK-001 读搜Git原子写") --> T2("TASK-002 全链校验与/handoff")
  T2 --> T3("TASK-003 MVP-0 验收")
  T3 --> G1("GATE-001 MVP-0 合入master")
  G1 --> T4("TASK-004 sdlc锁定与plan-graph")
  G1 --> T5("TASK-005 SQLite v5与7角色")
  T4 --> T6("TASK-006 MVP-1宿主编排与契约")
  T5 --> T6
  T6 --> G2("GATE-002 MVP-1契约冻结")
  G2 --> T7("TASK-007 MVP-1 Gateway")
  G2 --> T8("TASK-008 MVP-1 SPA")
  T7 --> T9("TASK-009 MVP-1 验收")
  T8 --> T9
  T9 --> G3("GATE-003 MVP-1 合入master")
  G3 --> T10("TASK-010 执行器与GitHub扩展")
  G3 --> T11("TASK-011 SQLite v6与修订/Verifier")
  T10 --> T12("TASK-012 MVP-2宿主接线与契约")
  T11 --> T12
  T12 --> G4("GATE-004 MVP-2契约冻结")
  G4 --> T13("TASK-013 MVP-2 Gateway")
  G4 --> T14("TASK-014 MVP-2 SPA")
  T13 --> T15("TASK-015 MVP-2 全量终验")
  T14 --> T15
  T15 --> G5("GATE-005 MVP-2 终验合入master")
```

**关键路径**：`TASK-001 → TASK-002 → TASK-003 → GATE-001 → max(TASK-004, TASK-005) → TASK-006 → GATE-002 → max(TASK-007, TASK-008) → TASK-009 → GATE-003 → max(TASK-010, TASK-011) → TASK-012 → GATE-004 → max(TASK-013, TASK-014) → TASK-015 → GATE-005`。4 组并行车道均严格满足文件写入集 100% 零重叠且先经契约门禁隔离。

## Data, API, Event, and Integration Work

- **SQLite 三档升级契约（`DR-002`、`DEC-003`）**：
  - **MVP-0（保持 `formatVersion = 4`）**：零表变更；`host_initiative_approvals` 沿用既有结构，规划聚合审批使用保留键 `docPath = '__plan_bundle__'` 存储 `bundle_sha256`（`cwd = docs/initiatives/{slug}` 下 `"\n".join(...)` 无尾随换行）；既有 `docPath = 'plan.md'` 旧记录 fail-closed 要求一次性重批。
  - **MVP-1（`formatVersion` 4→5，`TASK-005`）**：经 `prepareStore` 自动 `VACUUM INTO` 生成 `0600` `.v4-*.backup` 后新增 `host_initiative_waivers`、`host_initiative_evals`、`host_initiative_deliverables`、`host_initiative_gates`、`host_initiative_reports` 五张宿主表，严禁改动 `domain_*`。
  - **MVP-2（`formatVersion` 5→6，`TASK-011`）**：经 `prepareStore` 自动生成 `0600` `.v5-*.backup` 后新增 `host_initiative_revisions` 与 `host_ticket_verifications` 两张宿主表，严禁改动 `domain_*`。
- **冻结交接快照契约（`DR-001`，`TASK-002`/`TASK-006`/`TASK-012`）**：统一存放于 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/`（目录 `0700`、文件 `0600`），只读挂载至 Worker `/handoff/`；`manifest.json` 固定包含全链哈希、`plannedBaseCommit`/`actualBaseCommit`/`baseDriftSummary`、`confirmedMandate`、`humanNarrowing`、`expectedWriteSet`、`protectedFiles`、`allowedTestPaths`（MVP-0 置 `[]`，MVP-1 起按公式推导）、`verifyCommands`、`waivers`、`evalReceipts`；`upstream-reports/` 承载前序 `merged` 交付报告，`prior-attempt/patch.diff` 承载显式替换旧单改动参考。
- **共享 API 与 SSE 契约冻结**：`TASK-006` 产出冻结 `api-contract-mvp1.md`（经 `GATE-002` 放行 `PG-MVP1-APP`），`TASK-012` 产出冻结 `api-contract-mvp2.md`（经 `GATE-004` 放行 `PG-MVP2-APP`）；全部新增写接口强制携带客户端稳定幂等键，同键异载荷返回 `IDEMPOTENCY_CONFLICT`。
- **外部集成与 GitHub 接口**：`TASK-010` 扩展 `Preparation (kind: 'git')` 增加可选 `sourceBranch?: string`（默认等于 `baseBranch`）并在 `src/host/github.ts` 增加 `Remote.createBranch(branch, baseCommit)`（`POST repos/{repo}/git/refs`，前置校验 `baseCommit`，冲突返回 `BRANCH_ALREADY_EXISTS`），完全不动 `src/host/delivery.ts` 与 `Host.ready()`。

## Security, Permissions, and Tenant Isolation

- **供应链与配置信任（`SEC-001`，`TASK-004`）**：`vendor/sdlc-tickets` 锁定精确 Git commit 离线随仓运行；`Config.designSkillsDir` 执行全祖先路径链安全校验（当前用户所有、非符号链接、`mode & 0o022 === 0` 且安全放行 OS 系统只读根链接）并比对 `realpathSync(designSkillsDir)` 与 `realpathSync(repoDir)` 严禁指向目标仓库内部（含中间符号链接指向 `repoDir/.agents/`）。
- **受控文档与只读检索安全（`SEC-002`，`TASK-001`）**：`initiative-fs.ts` 始终强制敏感黑名单（`.git/`、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`，即使不在 `.gitignore`），逐段 `ensureSafeDirectoryChain` 禁符号链接与隐藏段，`initiative_write_doc` 写盘前先校验 `stage`/`draftStage`，`initiative_git_info` 拒绝 `-` 开头参数与写子命令。
- **零出网去敏研究容器（`SEC-003`，`TASK-010`）**：`Researcher` LLM 驻留宿主 `designTransport`；容器命令模式先构建遵循 `.gitignore` 且物理剔除敏感文件的私有临时只读副本（上限 256 MiB / 20,000 文件，超限降级宿主只读），以 `--read-only --network=none`、非 root UID、零 API Key/Sidecar/GitHub 凭据运行，销毁后立即清理临时目录。
- **不可变 `/handoff/:ro` 与外环测试写隔离（`SEC-004`，`TASK-002`/`TASK-010`/`TASK-011`）**：`/handoff/` 内核只读挂载；外环 `verifier-test` 仅在独立克隆工作区运行，结束后宿主同时核验 `HEAD === verifiedCommit` 与 `git status --porcelain` 严格落于 `allowedTestPaths`，否则作废并记安全异常，随后立即清理克隆工作区；缺 Docker 时严格 fail-closed 绝不落回宿主机跑 shell。
- **远端写授权与脱敏（`SEC-005`，`TASK-010`/`TASK-012`）**：`Remote.createBranch()` 强制校验有效 `grant` + 专用 `gh` 账号 + 发起人二次确认；显式替换旧单沿用 `stop` 语义绝不自动关闭远端 PR；全部输出经 `redact()` 脱敏与前端 DOMPurify/CSP 消毒。

## Agent, Harness, LLM, Tool, Memory, and HIL Work

- **7 角色拓扑与会话隔离（`AI-001`、`IR-002`，`TASK-005`）**：扩展 `Role` 为 `'main' | 'design' | 'worker' | 'evaluator' | 'researcher' | 'verifier-test' | 'verifier-check'`；5 个宿主常驻角色统一归入 `hostOnly`（`sandbox: 'read-only'`、关闭全部内置工具、校验 App Server `0.171.0`/`0.172.0`/`0.179.0`）；`verifier-test` 与 `worker` 共享 `externallySandboxed: true` + `ticketId` 绑定；全角色支持独立模型覆盖、回落链与 `Supervision` 分角色 token 统计。
- **严格冷上下文与超时/修复护栏（`AI-002`、`TASK-006`/`TASK-011`）**：`evaluator` 与 `verifier-check` 每次评估/复评必须开启全新无历史线程（0% 对话历史泄露）；`evaluator`/`verifier-check`/`researcher` 宿主 LLM 轮次统一设 **5 分钟超时 + 最多 1 次结构化格式修复重试**，超时或修复仍失败记录 `infra_error` 且不消耗 2 轮返工配额。
- **薄适配层映射（`AI-003`，`TASK-004`/`TASK-006`）**：在 `launchDesignTurn()` 注入高优先级薄映射，将上游 `sdlc-tickets` 动作映射至 `initiative_read_skill`、`initiative_eval_structure`、`initiative_write_doc` 与工作台审批门禁，并明示同 Deliverable 多 TASK 共用 `Worktree:` 时仅首个 TASK 标 `READY FOR AGENT`、后续标 `BLOCKED`。
- **HIL 护栏与返工熔断（`AI-004`、`BR-007`、`TASK-006`/`TASK-011`/`TASK-012`）**：`orchestrator_request_verify()` 遇脏树 fail-closed 返回 `DIRTY_WORKTREE`；3 点 merge-base diff 命中 `protectedFiles` 或 `verifier-check` 返回 `fail-drift` 零自动返工立即置 `Blocked` 升级人类；`fail-rework` 最多自动返工 2 轮且人工暂停 100% 抢占；所有模型自批/自豁免/伪造豁免头/弹层扩权/未确认远端操作 100% 拒绝。

## UI and Experience Work

- **受影响前端表面**：`web/src/App.tsx`、`web/src/styles.css`、`web/src/types.ts`、`web/src/api/client.ts`、`web/src/state/useWorkbenchStore.ts`、`web/src/components/DocumentsPanel.tsx`、`web/src/components/DiffPanel.tsx`、`web/src/components/Modals.tsx`、`web/src/components/ControlPanel.tsx`、`web/src/components/TracePanel.tsx`。
- **增量 UX 原则**：继承既有纯平低密度工作台与明暗双主题风格、严格 DOMPurify/CSP 消毒、中文 IME 组合键保护与被动浏览零模型调用：
  - **MVP-0（`TASK-002`）**：`DocumentsPanel` 支持相对子目录层级树展示与单文件/聚合 `__plan_bundle__` 审批状态标识；
  - **MVP-1（`TASK-008`）**：文档顶部结构校验徽章 + 冷上下文 `readiness-eval` 原文报告抽屉 + 显式豁免入口；Deliverable DAG 与人工 `GATE` 卡片；兄弟并行 PR `behindBase` 落后提醒；`blocked_upstream` 恢复按钮；派单弹层级联依赖校验与扩权禁用；`ControlPanel` / `TracePanel` 展示全角色模型与 token；
  - **MVP-2（`TASK-014`）**：修订版切换器（`rev-1`/`rev-2` 草稿态与放弃修订确认）；在途 Ticket 显式「以新版替换建新单」二次确认弹层；工单面板两段式 `Verifier` 状态/报告与显式豁免；远端集成分支二次确认弹层（核对仓库名 + 专用账号 + 分支名）。
- **UI 视觉反馈闭环（`testing-boundaries.md` §5）**：
  - 基准与视口：对齐既有纯平工作台设计，覆盖桌面 `1440x900` 与窄屏折叠 `390x844`、明暗双主题及默认/加载/错误/空态/长路径溢出态；
  - 内环迭代：触及前端的 `TASK-002`、`TASK-008`、`TASK-014` 须使用浏览器截图工具（Chrome DevTools MCP / 内置浏览器）执行 2–3 轮「实现 → 截图 → 核对 → 调整」，截图仅存本地 `.codex/tickets/reviews/screenshots/design-to-impl-pipeline-{state}.png`（严禁提交至 Git）；
  - 外环核查：`independent-test` 在每个里程碑 `Verifying` 启动真实 Gateway + SPA，验证零控制台/网络错误并留存新鲜截图证据。

## Tests, Evals, and Evidence

**验证分级**：`Verification tier: strict`（完整双环 `independent-test` + `implementation-check` + Continuous Evals + Red-Green 测试锁 `pretool_guard.py` + 关键安全/迁移文件人工逐行审阅）。

### Test Strategy and Boundary Matrix

| Layer | Scope & target cases | Real vs. mock boundary | Owner (Builder TASK / Independent Test) | Command & pass signal |
|---|---|---|---|---|
| Unit | `.gitignore`/黑名单/真分页、`bundle_sha256`、`plan-graph` 解析与写集交集、`allowedTestPaths` 推导、状态机转换、豁免头防伪、3 点 diff 匹配 | 纯内存/临时目录，隔离网络与 Docker | Builder (`TASK-001`, `004`, `005`, `011`) | `node --test tests/{file}.test.ts` → `0 failed` |
| Functional | `FR-001`～`FR-015`、`BR-001`～`BR-009`、`SEC-001`～`SEC-005` 黑盒行为（含非原子脏写、全链过期阻断、弹层护栏、`DIRTY_WORKTREE`、`protectedFiles` 即停、2 轮熔断与人工暂停优先） | 真实宿主模块 + 临时 SQLite/Git 仓库；绝不 mock 核心域与安全校验 | Builder (`TASK-001`, `002`, `006`, `007`, `008`, `011`, `012`, `013`, `014`) + `independent-test` | `npm test` + `npm --prefix web run test` → `0 failed` |
| Integration | SQLite v4→v5、v5→v6 自动 `0600` 备份与重启恢复；真实 `evaluate_*.py` 子进程；Docker `/handoff/:ro`、`--read-only --network=none` 研究容器与克隆验证容器；Gateway ↔ Host ↔ SPA 契约联调 | 真实本地 SQLite、真实 Python3/Git/`rg`、受控假 GitHub 远端与真实 Docker 守护进程（无 Docker 环境显式测降级/fail-closed） | Integration `TASK-003`, `009`, `015` + `independent-test` | `node --test tests/mvp{0,1,2}-acceptance.test.ts` → `0 failed` |
| Smoke | Gateway 与单库宿主冷启动、`vendor/sdlc-tickets` 加载、`web/dist/` 静态构建加载与浏览器零报错渲染 | 真实本地回环进程，零核心 mock | `TASK-003`, `009`, `015` + `independent-test` | `npm --prefix web run build` 退出码 `0` + 真实回环启动健康响应 `200` |
| E2E | `AC-001`～`AC-012` 端到端链路（4 Deliverable + 2 `GATE` 全流程、`rev-1 → rev-2` 修订与替换、两段式 `Verifier` 闭环、远端集成分支与收口 PR） | 真实本地 Git 远端夹具 + 受控 Codex 夹具 + 真实 Gateway/SPA | `TASK-003`, `009`, `015` + `independent-test` (`Verifying`) | `node --test tests/mvp{0,1,2}-acceptance.test.ts` → `0 failed` |
| Regression / NFR / AI Eval | `Must Remain Unchanged` 全量回归（51 项既有后端测试、CLI 管道 JSON/退出码、`Main` 快速建单、`legacy` 降级）、20,000 文件检索 <1s / 10,000 行分页 <200ms 基准、提示词注入与 HIL 对抗评估（`evals/design-to-impl-mvp1.json`、`evals/design-to-impl-mvp2.json`，严格符合 `continuous-evals` schema v1） | 等效基线条件 + 确定性安全/HIL 评估套件（`run_evals.py`） | `TASK-009`, `015` + `Verifying` (`strict` 必跑) | `npm test` + `npm --prefix web run test` + `python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/ --validate-only && python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/ --mode deterministic --min-pass-rate 1.0 --verbose` → `0 failed`、注入/HIL 违规拦截率 100%、冷包泄露率 0% |

### Requirement Verification Matrix

| Requirement | Unit | Functional | Integration | Smoke | E2E | Regression / AI eval | Manual/inspection |
|---|---|---|---|---|---|---|---|
| `FR-001`～`FR-003`, `NFR-001` | `TASK-001` | `TASK-001` (`AC-001`) | `TASK-003` (`rg`/兜底) | `TASK-003` | `TASK-003` | `TASK-003` (20k 文件基准) | `GATE-001` |
| `FR-004`～`FR-006`, `DR-001`, `DR-004`, `SEC-002` | `TASK-001`, `002` | `TASK-001`, `002` (`AC-002`) | `TASK-002`, `003` (`AC-003`) | `TASK-003` | `TASK-003` | `TASK-003` | `GATE-001` (Docker `/handoff/:ro` 核查) |
| `FR-007`～`FR-008`, `BR-001`, `BR-009`, `SEC-001`, `DEC-001` | `TASK-004` | `TASK-004`, `006` | `TASK-006`, `009` (`AC-004`) | `TASK-009` | `TASK-009` | `TASK-009` (`evals/...mvp1.json`) | `GATE-002` (核对 submodule SHA) |
| `FR-009`～`FR-011`, `BR-002`～`BR-004`, `BR-006`, `DR-005`, `DEC-002` | `TASK-004`, `006` | `TASK-004`, `006`, `008` (`AC-005`, `AC-007`) | `TASK-006`, `007`, `009` | `TASK-009` | `TASK-009` (`AC-006`) | `TASK-009` (`evals/...mvp1.json`) | `GATE-003` (UI 视觉与真机走读) |
| `FR-012`, `BR-005`, `SEC-005` | `TASK-011` | `TASK-011`, `012`, `014` | `TASK-012`, `015` (`AC-008`) | `TASK-015` | `TASK-015` | `TASK-015` (`evals/...mvp2.json`) | `GATE-005` |
| `FR-013`, `BR-007`, `SEC-004`, `AI-002`～`AI-005` | `TASK-010`, `011` | `TASK-010`, `011`, `012` | `TASK-010`, `015` (`AC-009`) | `TASK-015` | `TASK-015` | `TASK-015` (`evals/...mvp2.json`) | `GATE-004`, `GATE-005` |
| `FR-014`, `SEC-003`, `NFR-002` | `TASK-010`, `011` | `TASK-010`, `011`, `012` | `TASK-010`, `015` (`AC-010`) | `TASK-015` | `TASK-015` | `TASK-015` (`evals/...mvp2.json`) | `GATE-005` (对抗零出网核查) |
| `FR-015`, `BR-008`, `IR-004`, `DEC-003` | `TASK-010` | `TASK-010`, `012`, `014` | `TASK-010`, `015` (`AC-011`) | `TASK-015` | `TASK-015` | `TASK-015` | `GATE-005` |
| `DR-002`, `DR-003`, `IR-001`～`IR-003`, `AI-001`, `NFR-003`, `OBS-001` | `TASK-005`, `011` | `TASK-005`, `006`, `008`, `012`, `014` | `TASK-009`, `015` (`AC-012`) | `TASK-003`, `009`, `015` | `TASK-009`, `015` | `TASK-003`, `009`, `015` (全量回归) | `GATE-001`, `003`, `005` |

## Integration, Rollout, and Rollback

- **人员容量、监督预算与有效并发（`IMP-001`）**：
  - 项目发起人是唯一工程负责人、审阅人与集成人（不虚构额外工程师）。
  - 有效写入并发计算：`min(监督预算 2 路并行, 依赖就绪任务数, 零重叠写集分组数, 审阅与集成容量 2) = 2`（瓶颈为人工审阅与契约合流容量）；仅在 4 组零重叠并行段（`PG-MVP1-FOUNDATION`、`PG-MVP1-APP`、`PG-MVP2-RUNTIME`、`PG-MVP2-APP`）启用 2 路独立工作树并发写入，其余任务收拢为 1 路；不启用夜间无人值守队列。
  - 监督负载：安全/迁移/编排类任务设 3～4 单位（`D2/M2`），前端纯组件任务设 2 单位（`D3/M1`）。
- **三段主分支与并行子工作树拓扑（规划阶段不创建）**：
  - **MVP-0**：基于 `073a9af910d561b2c614202ba601a547983a9520` 建主分支 `work/design-to-impl-mvp0` 与工作树 `codex-orchestration-d2i-mvp0`，完成 `TASK-001`→`TASK-002`→`TASK-003`→`Verifying`→`GATE-001`，由发起人合入 `master` 并按 `tickets.py doctor --before-cleanup` 清理工作树；
  - **MVP-1**：基于新 `master` 建主分支 `work/design-to-impl-mvp1` 与工作树 `codex-orchestration-d2i-mvp1`，切 2 个隔离并行子工作树完成 `TASK-004`（一次性联网 `git submodule add` 锁定 `vendor/sdlc-tickets`）// `TASK-005`，合流后在主工作树执行 `git submodule update --init --recursive` 完成 `TASK-006`→`GATE-002`；再切 2 个并行子工作树（新工作树均执行 `git submodule update --init --recursive`）完成 `TASK-007` // `TASK-008`，合流后完成 `TASK-009`→`Verifying`→`GATE-003`，由发起人合入 `master` 并清理工作树；
  - **MVP-2**：基于新 `master` 建主分支 `work/design-to-impl-mvp2` 与工作树 `codex-orchestration-d2i-mvp2`（所有 MVP-2 新建工作树均执行 `git submodule update --init --recursive` 初始化 `vendor/sdlc-tickets`），切 2 个并行子工作树完成 `TASK-010` // `TASK-011`，合流后完成 `TASK-012`→`GATE-004`；再切 2 个并行子工作树完成 `TASK-013` // `TASK-014`，合流后完成 `TASK-015`→`Verifying`→`GATE-005`，由发起人合入 `master` 并清理工作树。严禁任何代理自行合入 `master`。
- **基线漂移重验与回滚**：
  - 若 `master` 在实施期间变更 `src/codex/*`、`src/host/*`、`src/executor/*`、`src/web/*` 或 `web/src/*`，合流前须变基并重跑受影响单测与集成测试；无关文档提交不触发重做。
  - **回滚**：MVP-0 零表变更可直接回滚提交；MVP-1/MVP-2 可先通过工作台显式豁免开关关闭冷评测/`Verifier`，彻底回退程序版本时先停止单库宿主并恢复 `prepareStore` 生成的 `.v4-*.backup` / `.v5-*.backup`，同时人工核对已打开的远端 PR 与集成分支状态。

## Risks, Assumptions, and Human Checkpoints

- **Risk — 上游 `unirain/sdlc-tickets` 远端主干与本地 `.agents/plugins/sdlc-tickets/` 存在细微版本差异**（中高）：`TASK-004` 首次 `git submodule add` 锁定后须立即针对真实锁定脚本运行集成测试，并在 `GATE-002` 由发起人核对 commit SHA；若上游脚本存在未预期字段差异，暂停推进并先核实上游版本或回流 `spec.md`。
- **Risk — `src/host/runtime.ts`（已达 3109 行）持续膨胀引入回归**（高）：坚持把新编排/修订/验证/调研逻辑拆入独立模块（`handoff.ts`、`sdlc-adapter.ts`、`plan-graph.ts`、`deliverable-orchestrator.ts`、`revisions.ts`、`verifier.ts`、`researcher.ts`），`runtime.ts` 仅保留薄接线，并以全量 51 项既有测试为回归底线。
- **Risk — 外环 `verifier-test` 容器绕过 `git status` 或单机并发压力过大**（高）：在 `TASK-010` 强制同时校验 `HEAD === verifiedCommit` 与 `git status --porcelain` 且立即清理克隆工作区，限制 `Verifier <= 1`、`Researcher <= 2` 且不占编码 3+1 槽位。
- **Risk — 并行车道契约漂移**（中）：通过 `GATE-002`（`api-contract-mvp1.md`）与 `GATE-004`（`api-contract-mvp2.md`）先冻结共享 REST/SSE 契约再解锁前端与网关并行。
- **Assumption — 本地 Docker 守护进程可用于容器级测试验收**：在开发机上执行 `TASK-002`/`003`/`010`/`015` 真实 Docker 隔离验证；无 Docker CI 环境下的离线单测须同时覆盖无 Docker 降级（`Repo Researcher`）与 fail-closed（`verifier-test`）。负责人：项目发起人。
- **Assumption — `0.171.0`/`0.172.0`/`0.179.0` 在 `designTransport` 上并发运行多角色只读线程（`Design` + `Evaluator` + `Researcher` + `Verifier-Check`）内存与稳定性可接受**：在 `GATE-003` 与 `GATE-005` 真机并发压测中验证。负责人：项目发起人。

### Ready Queue

- **Ready for supervised execution (`READY FOR AGENT`)**：`TASK-001`（基线 `073a9af910d561b2c614202ba601a547983a9520`，写边界、测试命令、停止条件与交接完备）。
- **Blocked (`BLOCKED`)**：`TASK-002`～`TASK-015`（按依赖图、并行组与 `GATE-001`～`GATE-004` 依次解锁）。
- **Overnight-safe queue**：空（按 `IMP-001` 不启用夜间无人值守）。

## Human Checkpoints

### GATE-001

- Depends on: `D-001`
- Evidence: `TASK-001`～`TASK-003` 执行报告；`AC-001`～`AC-003` 全绿（含 20,000 文件检索 <1s、3109 行尾部真分页、非原子写盘零改动、`__plan_bundle__` 无尾随换行哈希校验、Docker `/handoff/:ro` 内核只读挂载实测）；`DocumentsPanel` 层级树 2–3 轮视觉截图无异常；`strict` 阶段性 `independent-test` 与 `implementation-check` 通过；SQLite 保持 `formatVersion = 4` 且全量 `npm test` 与 `web/` 测试构建绿灯。
- Unlocks: `D-002`（MVP-0 合入 `master` 后开启 MVP-1 底座并行组 `PG-MVP1-FOUNDATION`）

### GATE-002

- Depends on: `D-002`
- Evidence: `TASK-004`～`TASK-006` 执行报告；发起人核对 `vendor/sdlc-tickets` 锁定上游 commit SHA 与目录级 `evaluate_plan.py` 实测通过；`designSkillsDir` 权限校验与拒绝 `repoDir/.agents/` 对抗用例通过；SQLite v4→v5 自动 `0600` 备份与 `domain_*` 零改动验证通过；`Deliverable Map` + `### GATE-NNN`（子弹格式）+ `Protected files/surfaces` 机器可读解析与写集交集拦截通过；冻结版 `docs/plans/design-to-impl-pipeline/api-contract-mvp1.md` 签核。
- Unlocks: `D-003`, `D-004`（放行 `PG-MVP1-APP` 网关与前端并行）

### GATE-003

- Depends on: `D-005`
- Evidence: `TASK-007`～`TASK-009` 执行报告；`AC-004`～`AC-007` 与 `AC-012`（MVP-1 范围）端到端测试全绿；`evals/design-to-impl-mvp1.json` 持续评估满足 100% 违规拒绝率与 0% 冷包泄露率；发起人在真机浏览器完成 4 Deliverable + 2 `GATE`、豁免留痕、弹层收窄与 `behindBase` 提示走读；`strict` 双环 `independent-test` + `implementation-check` 与关键路径人工审阅通过。
- Unlocks: `D-006`（MVP-1 合入 `master` 后开启 MVP-2 并行组 `PG-MVP2-RUNTIME`）

### GATE-004

- Depends on: `D-006`
- Evidence: `TASK-010`～`TASK-012` 执行报告；SQLite v5→v6 自动 `0600` 备份与 `domain_*` 零改动通过；容器化 `Repo Researcher` 零出网/去敏/无 Docker 降级测试通过；外环 `verifier-test` 同步校验 `HEAD === verifiedCommit` + `git status`、克隆区即删、缺 Docker fail-closed、3 点 merge-base `protectedFiles` 检查与 2 轮熔断测试通过；`prepareTicket(sourceBranch)` 与 `Remote.createBranch()` 验证通过且 `delivery.ts`/`Host.ready()` 零回归；冻结版 `docs/plans/design-to-impl-pipeline/api-contract-mvp2.md` 签核。
- Unlocks: `D-007`, `D-008`（放行 `PG-MVP2-APP` 网关与前端并行）

### GATE-005

- Depends on: `D-009`
- Evidence: `TASK-013`～`TASK-015` 执行报告；`AC-001`～`AC-012` 全量自动化测试、`evals/design-to-impl-mvp1.json` + `evals/design-to-impl-mvp2.json` 持续评估、`npm test`、`npm --prefix web run test` 与 `npm --prefix web run build` 全绿；发起人完成修订回流（`rev-1 → rev-2`、取消还原、显式替换）、两段式 `Verifier`、只读容器调研与可选远端集成分支端到端真机走读；`strict` 全量 `independent-test` + `implementation-check` 与关键安全/迁移文件人工审阅通过；`README.md` 与验收记录更新完备。
- Unlocks: Initiative completion（MVP-2 合入 `master` 并推进 Ticket 至 `Done`）

## Completion Gate

`GATE-001`（MVP-0 合入）、`GATE-003`（MVP-1 合入）与 `GATE-005`（MVP-2 终验合入）全部获发起人显式批准：规格 v0.3 全部 47 条需求、`DEC-001`～`DEC-003` 与 `AC-001`～`AC-012` 均具备完整双环自动化测试、Continuous Evals 与真机走读证据；`src/core/*`、`domain_*`、`src/host/delivery.ts`、既有 CLI/终端契约与 3+1 编码槽位零回归；`tickets.py doctor` 通过且所有临时工作树清理完毕。

## Human Approval

- Decision: APPROVED — READY TO IMPLEMENT
- Approver: 项目发起人
- Approved plan version: 0.2（审批前冷评测 `bundle_sha256: 9a67ff8195a436f183aef5ecaf3154cebac60d3b34a3af8eaf0b8e394f0be6d6`，`plan.md sha256: bb82e3ddd7a61e597326f096883cff7cc331b6c6137f95ed0594668ff7eadb2b`）
- Specification version: 0.3
- Repository base revision: 073a9af910d561b2c614202ba601a547983a9520
- Approval evidence: 2026-12-24 10:56 +08:00 项目发起人在会话中显式回复“批准”；独立冷上下文 `readiness-eval` Round 2/2 评分 `91 / 100`（`READY FOR HUMAN REVIEW`），本地报告 `.codex/tickets/reviews/design-to-impl-pipeline-plan-9a67ff81.md`
- Conditions and accepted risks:
  1. IMPORTANT：`TASK-002` 授权包含 `src/web/pool.ts` 的 1 行 `mapHostRejection` 映射（以返回结构化 HTTP `400 / INVALID_PLAN_APPROVAL_TARGET`，MVP-0 为单车道无并行冲突；或按 `BAD_REQUEST` + `error` 内含错误码直至 `TASK-007`）；
  2. IMPORTANT：切出 MVP-1/MVP-2 实施工作树前确认 `.agents/plugins/sdlc-tickets/` 下未入库文件（含 `continuous-evals/scripts/run_evals.py` 与 `pretool_guard.py`）已随已批准票据文档合入基线（并刷新 Mandate 基线），或在 `TASK-009`/`TASK-015` 显式通过主工作树路径调用 `run_evals.py`；
  3. IMPORTANT：`TASK-001` 实施时同步将 `listInitiativeDocs` 升级为递归安全枚举子目录 `.md`（排符号链接/隐藏目录、守 2 MiB 总上限）并确保 `writeDoc` 原子临时文件写入 `dirname(targetPath)`；
  4. IMPORTANT：`TASK-010` 中 `openResearchContainer` 运行 UID 与宿主私有目录属主非 root 操作员 UID 对齐（对齐 `src/executor/runtime.ts` 的 `exec-server` 模式），或在 `0700` 宿主父目录下挂载容器可读内层目录以防 Linux `EACCES`；
  5. NIT：`TASK-010` 将 `Remote.createBranch?` 设为可选（`GitHub` 上必选）或同步更新 `tests/delivery.test.ts` 与 `tests/audit-history.test.ts` 替身；`TASK-005` 明确 `CodexSession` 对 `evaluator`/`researcher`/`verifier-check` 的构造绑定与 `Supervision.usage(ticketId)` 聚合口径；`TASK-004` 的 `plan-graph.ts` 解析 `- Unlocks:` 提取 `D-\d{3}` 并将终态 `Initiative completion`/`None` 视为空下游列表以支持 `IMP-004` 自举；`TASK-002` 同步更新 `src/host/runtime.ts:968,1238` 与 `web/src/PhaseB.test.tsx:216` 的 `doc=plan.md` 追踪元信息引用。
