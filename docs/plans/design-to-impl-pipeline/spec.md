# Specification: Design-to-Impl 全链路 SDLC 协作管线（MVP-0 / MVP-1 / MVP-2）

Type: Feature
Status: APPROVED — READY FOR PLAN
Version: 0.3
Owner: 项目发起人
Intent: [已批准意图](intent.md)（2026-12-23 批准，批准态文件 sha256: `8fb9bb19490054e29cb5b48313b282aaa9aea467a517a38a3501f6184389624d`；冷评估前草案 sha256: `9bf94312d209f46cb0332e15a05015fd869414b7e61ba97d49e74eacefd6919f`）
Parent specification: [项目规格 v0.46](../../project/spec.md) · [Web 工作台规格 v0.1](../../features/web-workbench/spec.md)
Last updated: 2026-12-23

## Intent Traceability

- **已批准核心结果**：将 `codex-orchestration` 中 `Design` 探索与 `Worker` 实施之间的断点升级为可审计、可分档验收的 **Design-to-Impl 全链路 SDLC 协作管线**，按 **MVP-0 → MVP-1 → MVP-2** 三档顺序交付并各自独立验收合入主干：
  - **MVP-0**：修复 `Design` 读/搜/分页缺陷并补齐只读 Git 基线认知；修复 `Design` 写文档与阶段流转的非原子脏写；受控目录 `docs/initiatives/{slug}/` 支持安全相对子目录；派单校验整条上游审批链新鲜度并向隔离 `Worker` 只读挂载不可变 `/handoff/` 快照；
  - **MVP-1**：以受信任离线锁定方式直接引用上游 `https://github.com/unirain/sdlc-tickets`（零裁剪副本），为 `Design` 接入分阶段规范读取、宿主代跑目录级确定性校验（缺 `python3` 时 fail-closed）与默认必经的独立冷上下文 `readiness-eval`（支持显式豁免）；以单一源头严格结构化解析取代模糊启发式，落地「1 Ticket = 1 可独立交付 PR」模型与宿主确定性跨 Ticket 依赖（按 `merged` 解锁）、人工 `GATE`、基线/脏树保护、弹层收敛护栏、兄弟 PR 落后提醒与上游执行报告透传；
  - **MVP-2**：不可变设计修订版（`rev-1 → rev-2`，修订起草期冻结旧版下游解锁、支持取消草稿并恢复工作区文档、既有 Ticket 不可变且支持显式替换与旧改动参考）；派生 Ticket 提正式 PR/`ready()` 前默认触发异步两段式独立 `Verifier`（宿主 `protectedFiles` 确定性检查 → 独立验证容器只写测试外环测试 → 纯只读冷上下文 `implementation-check`，缺 Docker 时 fail-closed，缺陷最多 2 轮自动返工且人工暂停优先，受保护文件越界与设计漂移即停）；按需短生命周期只读 `Repo Researcher`（宿主 `designTransport` LLM + 按需 `--read-only --network=none` 去敏只读容器执行命令，无 Docker 时优雅降级为宿主只读）；可选远端集成分支交付模式。
- **范围与非目标一致**：明确排除维护裁剪分叉版 `sdlc-tickets` 副本、引入 LLM 充当项目经理调度依赖图、引入绕过 PR 的本地无 PR 静默合流结束 Ticket 模型、从目标业务仓库加载任何 Skill 或运行时联网拉取 Skill、允许外环测试直接修改 Builder 工作区/分支、未经确认自动关闭远端 PR，以及多租户/远程访问/自动无确认 `git push` 或合并主干。
- **与已批准意图及父规格无矛盾**：`Main` 零源码分流、单仓库物理隔离、`src/core/*` 领域不变量与 `domain_*` 表结构、`ready()`/`assertPull()` 单 Ticket 独立 PR 归属、不可变 Mandate 语义、3+1 编码 Worker 槽位（辅助容器独立配额不挤占）、Docker/代理/专用 GitHub 账号隔离与既有 CLI/终端契约均完整保留；相对父规格的受控接口增量（`prepareTicket()` 可选 `sourceBranch`、`Remote.createBranch()`、安全子目录、只读 Git 工具与独立辅助角色）均纳入 `DEC-001`～`DEC-003` 获发起人显式批准。

## Parent Architecture and Inherited Decisions

- **继承项目基线**（[项目规格 v0.46](../../project/spec.md)）：
  - 单仓库独立宿主进程与唯一实例锁（`FR-010`、`BR-007`、`IR-010`）；
  - Engine 单事务领域写与不可变 Mandate（`DR-002`、`DR-007`、`BR-006`），人工 `stop` 语义与人工暂停优先权（`FR-011`～`FR-013`）；
  - 编码 Worker 3+1 容器槽位、Docker + Worktree + 出网白名单代理 + 宿主专用 GitHub 账号写入授权（`NFR-002`、`BR-008`、`SEC-001`、`SEC-003`、`SEC-004`、`SEC-006`～`SEC-010`、`SEC-012`、`IR-006`、`IR-009`）；
  - 单 Ticket 独立分支/PR 归属与 `ready()` 交付验证（`FR-012`、`IR-007`）及失败片段保留与手动清理（`DR-003`、`DR-004`）。
- **继承 Web 工作台基线**（[Web 工作台规格 v0.1](../../features/web-workbench/spec.md)）：
  - `DEC-001`（本机 `127.0.0.1` Web Gateway + Cookie/CSRF + React/Vite SPA）、`DEC-002`（`Main` 零源码 + `Design` 宿主侧零 Shell 动态工具模式）、`DEC-003`（审批哈希防篡改、Diff 审阅基准校验与 SQLite 增量宿主表不改 `domain_*`）；
  - `BR-006`（`Design` 独立 2 并发不占编码 3+1 槽位）、`BR-007`（已派生 Ticket Mandate 不可因改文档或归档静默变更）、`SEC-003`（敏感路径排除与防逃逸）、`SEC-004`（全链路密钥脱敏与 XSS/CSP）、`IR-006`（旧宿主 `legacy` 降级）。
- **已核实现状证据（Observed，基线提交 `073a9af910d561b2c614202ba601a547983a9520`）**：
  - `src/host/storage.ts`：当前 SQLite `formatVersion = 4`，`prepareStore` 在升版前自动执行 `VACUUM INTO` 生成 `0600` 备份。
  - `src/codex/session.ts` 与 `src/codex/tools.ts`：`Role` 当前仅为 `'main' | 'design' | 'worker'`；`CodexSession.connect` 已校验宿主侧 Codex App Server 版本 `0.171.0`/`0.172.0`/`0.179.0`，支持通过 `options.tools` 对动态工具做严格子集裁剪，宿主角色强制 `sandbox: 'read-only'` 与全内置工具关闭。
  - `src/host/initiative-fs.ts` 与 `src/host/tools.ts`：`listFiles` 未排除 `.gitignore`/`node_modules/`，`search` 丢弃 `listFiles().truncated`，`initiative_read_file` 先截断 64 KiB 再按行分页，`validateDocFilename` 禁止 `/`，`RoleHandlers.execute` 先写盘再校验 `updateDesignStage` 导致 `executing → spec` 脏写无回执。
  - `src/host/initiatives.ts` 与 `src/host/runtime.ts`：`extractPlanTasks` 启发式全选 `BLOCKED` 任务并忽略 `GATE`、将 `docs/project/plan.md` 依赖列误读为 `scope`；`initiative-spawn` 仅核对 `plan.md` 审批未核对上游 `intent.md`/`spec.md` 新鲜度，且一次性全派发并只向 Worker 传入两行标题/范围文本；`Host.ready()` 强校验自有非草稿 PR、分支、干净工作树与当前树测试通过；`role-model`、`Config` 与 `Supervision` 当前仅支持 `main`/`design`/`worker`。
  - `src/executor/workspace.ts`、`src/host/delivery.ts` 与 `src/host/github.ts`：`prepareTicket()` 当前将拉取起点与 PR 目标合为同一个 `base` 变量，无法直接从 `initiative/{slug}` 切分支再向默认分支开 PR；`Delivery.assertPull()` 强校验 `pr.branch === ref.branch && pr.base === ref.base` 且禁止两张开放 Ticket 共享 PR；`Remote`/`GitHub` 当前尚无创建远端分支接口；`src/executor/runtime.ts` 已有 `bind(src, dst, readonly)` 只读挂载辅助函数与模型中继 Sidecar 基础设施。
  - `src/host/config.ts`：`loadConfig` 与 `validateDirectory` 已实施属主、非符号链接与禁止组写/全局写（`0o022`）受信任校验。

## Actors, Roles, and Permissions

| 角色 | 前置条件 | 允许的操作与数据访问 | 需要显式确认的操作 | 禁止边界 |
|---|---|---|---|---|
| 项目发起人（唯一本地操作者） | 已通过本机 Web 工作台同源 Cookie+CSRF 或 CLI 鉴权 | 浏览主题、文档、结构校验、冷评测/验证报告、交付图谱、GATE 与修订历史；发起/续接讨论；配置角色模型；查看与手动清理快照/报告 | 批准文档与 `GATE`；显式豁免前置阶段/校验/冷评测/`Verifier`/上游依赖；确认派单范围与基线冲突裁决；二次确认创建远端集成分支；发起/取消设计修订与显式替换旧单；合并或关闭 GitHub PR | 跨库静默路由；绕过浏览器安全鉴权；静默篡改运行中/暂停 Ticket 的既有 Mandate |
| Main 路由器（`main`） | 宿主零 Shell App Server | 读取路由上下文摘要并执行既定 7 类路由动作 | 无 | 直接读仓库源码、加载 Skill、修改文件或自发从主题建单 |
| Design 主脑（`design`） | 绑定唯一 Initiative 独立线程，运行于 `designTransport` 零 Shell App Server | 调用修复后的只读仓库与 Git 基线工具、调用 `initiative_read_skill` 读锁定上游 `sdlc-tickets` 文档、在 `docs/initiatives/{slug}/` 受控读写 `.md`（含安全子目录）、触发结构校验、按需调用 `Repo Researcher` 与 `initiative_reply` | 所有文档审批、阶段推进至执行、前置阶段豁免与修订版生效均须人工确认 | 执行任意 shell/git 写命令、读取敏感文件、从目标 `repoDir` 加载 Skill、修改受控目录外文件、直接建单或改写已冻结修订版快照 |
| 宿主确定性编排器（Host 代码） | 持有目标仓库唯一实例锁与 SQLite 连接 | 代跑锁定上游 `evaluate_*.py`；确定性解析单一源头交付图谱；冻结不可变 `/handoff/` 快照；按 `merged` 与 `GATE` 解锁下游 Deliverable Ticket；异步编排冷评测、`Repo Researcher` 与两段式 `Verifier`；检查 `protectedFiles`、基线漂移与写集冲突 | 创建远端集成分支前须人工二次确认并核验有效 `grant`；替换旧单与取消修订须人工触发 | 引入 LLM 决定依赖解锁/分支合并；跳过人类门禁自批；静默修改已创建 Ticket 快照；未经确认关闭远端 PR |
| 独立冷上下文评估器（`evaluator`） | `designTransport` 上临时干净只读线程（`hostOnly`），零对话历史 | 仅持有只读仓库/Git/Skill 读工具与 `initiative_submit_eval`，核实 `Observed` 声明并输出结构化评分与 `BLOCKER`/`IMPORTANT`/`NIT` 报告及 `needsHumanDecision` 标记 | 无（评估通过仅授权提交人类审批，绝非人类批准） | 修改任何仓库文件或主题文档、读取作者聊天历史、自标 `Approved`、访问 GitHub 凭据 |
| 只读调研代理（`researcher`） | 按需由 `Design` 触发，LLM 始终运行于宿主 `designTransport`（`hostOnly`），受独立并发配额（最多 2）限制，不占 3+1 编码槽 | 宿主只读模式（只读仓库/Git 工具）或容器命令模式（通过受控只读工具在 `--read-only --network=none` 去敏只读容器内执行只读检索/静态诊断命令），返回带文件/行号引用的精炼事实证据包 | 无（纯只读无副作用） | 写入任何文件、读取 `.env*`/`.git/` 内部/私钥/凭据、任何外网出站请求、容器内接触 API Key 或 GitHub 凭据 |
| 编码执行器（`worker`） | 专属 Docker 容器 + Worktree，只读挂载 `/handoff/:ro` | 在原不可变 Mandate 内按步骤执行本 Deliverable Ticket 包含的 1～N 个 TASK、跑内环测试、开草稿 PR、调用 `orchestrator_request_verify()` 触发异步验证、消费 Diff 批注与 `Verifier` 返工反馈、验证通过后转正 PR 并报 `ready()`、提交执行报告 | 远端推送/PR 受仓库 `grant` 与宿主逐次授权控制；转非草稿 PR 与 `ready()` 受默认 `Verifier` 门禁约束 | 修改 `/handoff/` 只读快照、触碰 `protectedFiles`、越出 Worktree、扩大 Mandate、绕过未通过的 `Verifier` 直接报 `ready()`、在人工暂停态继续执行 |
| 两段式独立验证器（`verifier`） | 独立并发配额（最多 1 并发），不占 3+1 编码槽；阶段 1 为隔离验证容器（缺 Docker fail-closed），阶段 2 为 `designTransport` 纯只读冷线程（`hostOnly`） | 阶段 1（`verifier-test` / `independent-test`）：在基于 Ticket 提交独立克隆的验证工作区容器内以只写测试边界执行黑盒/集成/回归测试并通过 `verifier_submit_test` 交卷；阶段 2（`verifier-check` / `implementation-check`）：纯只读冷上下文核对 diff/测试与 `/handoff/` 契合度并通过 `verifier_submit_check` 输出四态结论 | 豁免验证、超 2 轮返工熔断恢复、`protectedFiles` 越界与 `fail-drift` 裁决均须人工确认 | 阶段 1 修改 `allowedTestPaths` 之外的生产文件或直接触碰 Builder 工作区/分支、缺 Docker 时降级到宿主机跑 shell；阶段 2 修改任何文件；持有 GitHub 写凭据 |

## Workflows, States, Errors, and Recovery

- **Primary — 三档贯通主路径（探索 → 规范文档与冷评 → 结构化审批冻结 → 分波次与 GATE 执行 → 异步两段式验证交付）**：
  1. **探索与文档沉淀（MVP-0 + MVP-1）**：发起人开启 Initiative；`Design` 使用修复后的 `.gitignore` 感知检索、真行分页读取与 `initiative_git_info`（大仓按需调用 `Repo Researcher`）查明代码基线，经 `initiative_read_skill` 按当前阶段读取锁定上游 `unirain/sdlc-tickets` 规范与模板，依次起草 `intent.md` → `spec.md` → `plan.md` 与 `plans/tasks/TASK-*.md`。
  2. **确定性校验与默认冷评测**：每次写入门禁文档时宿主先校验阶段合法性再落盘，并自动代跑锁定上游 `evaluate_intent.py` / `evaluate_spec.py` / `evaluate_plan.py`（在 `cwd = docs/initiatives/{slug}` 下目录级运行）；文档结构通过后，默认触发干净冷上下文 `evaluator` 产出绑定精确 `sha256`（`intent.md`/`spec.md`）或 `bundle_sha256`（`plan.md + plans/**/*.md`）的独立评估报告；若返回 `NOT READY` 且 `needsHumanDecision === false`（纯文档缺项/追溯遗漏），最多自动返修 2 轮（每轮重开全新干净评估线程），若 `needsHumanDecision === true` 或第 2 轮仍 `NOT READY` 则立刻停机交人裁决。
  3. **人工审批与结构化派单**：发起人在右侧工作台审阅文档与评估报告原文并逐段批准；批准 `plan` 时宿主从单一源头（`plan.md` 标准 `Deliverable Map` 表 + `## Human Checkpoints` 下 `### GATE-NNN` 块 + `plans/tasks/TASK-*.md` 固定元数据头）确定性解析出 Deliverable Ticket 列表、TASK 步骤、跨 Ticket 依赖、人工 `GATE`、写边界、`protectedFiles`、`allowedTestPaths` 与验证命令并展示给发起人确认；确认派单后宿主校验全链新鲜度、本地源码干净度（豁免 `docs/initiatives/**`）与远端 `baseCommit`，在宿主私有状态目录冻结不可变 `rev-1` 快照，并仅对无前置且无待过 `GATE` 的 Deliverable Ticket 经 Engine `accept` 建单并只读挂载 `/handoff/:ro`。
  4. **分波次实施、异步两段式验证与 PR 合并（MVP-1 + MVP-2）**：
     - Builder `Worker` 读取 `/handoff/` 在同一工作区依次完成单票内的 TASK（每步独立 commit）并跑通内环测试、提交执行报告（可先调 `orchestrator_deliver(draft: true)` 建草稿 PR）；
     - Builder 调用异步工具 **`orchestrator_request_verify()`** 并结束本轮（不阻塞同步 RPC；若工作区存在未提交或未跟踪改动，宿主须 fail-closed 返回 `DIRTY_WORKTREE` 拒绝启动验证，确保提交基线与后续 `Host.ready()` 严格一致）；在未获得针对当前 `(commit, tree, bundleSha256)` 的有效验证通过记录（或显式人工豁免）前，宿主对 `orchestrator_deliver(draft: false)` 与 `orchestrator_report(state: 'ready')` 一律拒绝并返回 `VERIFICATION_REQUIRED`；
     - 宿主异步执行验证管道：① 确定性核对 `git diff --name-only baseCommit..HEAD` 是否触碰 `protectedFiles`（一旦命中，零自动返工直接记 `fail-drift` 并置 Ticket `Blocked` + 暂停升级人类）；② 启动阶段 1 `verifier-test` 独立验证容器（缺 Docker 严格 fail-closed）在克隆工作区运行外环测试并经 `verifier_submit_test` 交卷，宿主随后校验验证工作区改动严格落于 `allowedTestPaths` 内；③ 阶段 1 通过后，宿主在 `designTransport` 新开零历史只读线程启动阶段 2 `verifier-check`（`implementation-check`）并经 `verifier_submit_check` 交卷；
     - 验证通过（`pass` / `pass-with-followups`）后，宿主向 Builder Ticket 投递结构化验证通过输入唤醒 Builder，由 Builder 调用 `orchestrator_deliver(draft: false)` 升正式 PR 并调用 `orchestrator_report(state: 'ready', pr: N)`；
     - 人类审阅并合并 PR 触发 `threadClosed('merged')`，叠加关联人工 `GATE` 批准后，宿主按最新远端基线自动解锁下一波 Deliverable Ticket 并将上游执行报告写入其 `/handoff/upstream-reports/`；全部交付单元完成并通过最终 `GATE` 后，Initiative 自动推进至 `completed`。

- **Alternate（前置阶段豁免、弹层收窄、并行兄弟 PR 落后与可选远端集成分支）**：
  - **显式跳过前置阶段或豁免评估/验证**：发起人在工作台填写豁免理由跳过 `intent`/`spec`、跳过某次 `readiness-eval`、缺 `python3` 豁免结构校验或豁免 `Verifier`，宿主持久化审计记录；跳过 `intent` 时 `spec.md` 使用确定性头 `Intent: Waived by human ({waiverId}, sha256: {waiverHash8})`，跳过 `spec` 时 `plan.md` 使用 `Specification: Waived by human ({waiverId})` 与 `Specification version: waived-{waiverHash8}`，宿主在校验/审批前核对 `{waiverId}` 确实存在于 `host_initiative_waivers`（防止模型伪造豁免）并原生兼容未修改的上游 `evaluate_spec.py` 与 `evaluate_plan.py`。
  - **派单弹层范围收敛**：允许取消勾选尾部交付单元或收窄某交付单元文字范围并记入 `manifest.json` 的 `humanNarrowing`；取消勾选上游交付单元时，界面与宿主同步阻断孤立勾选其依赖下游项；尝试扩增写路径、移除 `protectedFiles` 或跳过 `GATE` 一律拒绝。
  - **并行兄弟 PR 合并提醒**：同批次并行 Deliverable `D-002` 与 `D-003` 中 `D-002` 先合并推进默认分支时，宿主立即将仍在开放态的 `D-003` 标记 `behindBase = true` 并在工作台提示建议同步重跑测试，不静默改写 `D-003` 分支。
  - **可选远端集成分支（MVP-2）**：发起人显式开启后，在有效 `grant` 下经二次确认由宿主调用 `Remote.createBranch()` 创建（或绑定预建）远端 `initiative/{slug}` 分支；子 Ticket 以 `baseBranch = initiative/{slug}`、`sourceBranch = initiative/{slug}` 走完独立 PR 合并；全部子 Ticket 合入后，宿主解锁收口 Ticket，经扩展后的 `prepareTicket({ sourceBranch: 'initiative/{slug}', baseBranch: defaultBranch })` 基于 `initiative/{slug}` HEAD 切出专属 `ticket/{hash}` 分支并向默认分支开最终发布 PR，完全零改动 `refFor()`、`Delivery.assertPull()` 与 `Host.ready()`。

- **Failure and Recovery（基线冲突、上游异常终止、修订回流、验证返工与重启恢复）**：
  - **基线漂移与本地脏源码**：本地 `repoDir` 存在未推送提交或 `docs/initiatives/**` 之外未提交源码改动时，派单/启动 Ticket 前硬阻断并明示脏文件；远端外部提交仅推进非冲突文件时记录 `baseDriftSummary` 放行；触碰本票 `expectedWriteSet` 或 `protectedFiles` 时阻断并置 `blocked_base_drift` 待人选择「回 Design 重评」或「显式确认带风险启动」。
  - **上游 Ticket 未合并即 `closed` 或 `stopped`**：下游 Deliverable 转入 `blocked_upstream`（绝不死锁、绝不自动重派），工作台提供「重试/替换上游」或「显式解除依赖继续」人工入口。
  - **设计修订回流（`rev-1 → rev-2`）与取消修订**：
    - 当 `Initiative.stage === 'executing'` 且**不存在**活跃 `draft` 修订时，`initiative_write_doc` 严守 `ALLOWED_TRANSITIONS` 拒绝任何回写且零改磁盘（保持 `FR-004`/`AC-002`）；
    - 发起人调用 `initiative-revision-create` 创建 `rev-2`（`status = 'draft'`、`draftStage = 'spec' | 'plan' | 'awaiting_approval'`）时，`Initiative.stage` 保持 `executing` 且宿主**立即冻结 `rev-1` 尚未派发下游项的自动解锁**；此时 `Design` 可在 `rev-2.draftStage` 约束下编辑 `docs/initiatives/{slug}/`（写盘前同样先校验 `draftStage` 合法性），而 `{stateDir}/revisions/rev-1/` 冻结快照与所有已建单 Ticket（运行中与已暂停）保持 100% 不可变；
    - 若发起人调用 `initiative-revision-cancel` 放弃未批准的 `rev-2` 草稿，宿主将 `rev-2` 置为 `cancelled`，**原子地从冻结的 `{stateDir}/revisions/rev-1/` 恢复 `docs/initiatives/{slug}/` 工作区文档**（清理仅属 `rev-2` 的新增文件并还原 `rev-1` 精确字节），随后解冻 `rev-1` 待解锁下游项；
    - `rev-2` 重评重批后仅自动更新未派发项；发起人对受影响旧单点击「替换建新单」时，旧单按 `docs/project/spec.md` `BR-006` `stop` 语义终止并记录 `supersededBy`、保留分支与既有远端 PR 由人关闭，新单以 `rev-2` Mandate 启动并可选挂载 `/handoff/prior-attempt/patch.diff`。
  - **验证返工熔断与人工暂停优先**：阶段 1 `verifier-test` 或阶段 2 `verifier-check` 返回 `fail-rework`（轮次 `<= 2`）时，宿主将结构化 blocker（阶段 1 失败时另附只读测试日志与可选 `verifier-stage1.patch` 参考）投递给原 Builder Worker 修复，超过 2 轮熔断置 `Blocked` + 暂停升级人类；若期间发起人手动暂停该 Ticket，立即中止自动返工并保持人工暂停；返回 `fail-drift`（含 `protectedFiles` 命中）时零自动返工直接置 `Blocked` + 暂停升级人类；阶段 1 缺 Docker 时严格 fail-closed 报错并等待环境恢复或人工显式豁免。
  - **宿主重启恢复**：所有冻结快照、审批与豁免记录、评估/验证结论、Deliverable 编排状态、`GATE` 状态、修订版关系与 Verifier 返工轮次均持久化在 SQLite 与 `{stateDir}`；宿主重启后从持久化状态对账恢复，已派发 Ticket 与已记录回执绝不重复执行。

- **Concurrency and Idempotency**：
  - 全部新增写命令（豁免、触发评估、批准 GATE、启动/取消修订、显式替换 Ticket、创建集成分支、豁免验证）均携带稳定客户端幂等键，同键同载荷返回原回执，同键异载荷返回 `IDEMPOTENCY_CONFLICT`；
  - 单仓库并发配额严格隔离：编码 `Worker` 维持 3+1 槽位、`Design` 维持 2 活跃探索 turn、冷上下文 `evaluator` 最多 2 并发、`researcher` 最多 2 并发、两段式 `verifier` 最多 1 并发，彼此互不抢占。

## Functional Requirements

- `FR-001`: 在 MVP-0 中，系统须修复 `Design` 仓库文件列出与内容搜索行为：默认遵循目标仓库 `.gitignore` 并排除 `.git/`、`node_modules/` 及常见构建缓存目录，同时始终强制执行敏感文件黑名单（`.git/`、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`，即使未写入 `.gitignore`）与符号链接防逃逸；当文件枚举上限、匹配条数上限或字节上限任一触发截断时，搜索结果须如实返回 `truncated: true`，不得返回静默假阴性。
- `FR-002`: 在 MVP-0 中，系统须修复 `Design` 读取大文件的分页逻辑：`initiative_read_file` 须先按行流式定位至请求 `offset` 再按 `limit` 与 64 KiB 输出上限截取返回片段，确保超过 64 KiB 的文本文件尾部行可被完整准确读取，同时保留二进制文件拒绝与密钥脱敏。
- `FR-003`: 在 MVP-0 中，系统须为 `Design` 提供受宿主硬限制的只读 Git 基线认知能力，支持查询当前 `HEAD` 提交哈希、分支名、工作区脏状态摘要及有界近期提交历史与单次提交统计，严禁任何 Git 写操作、`-` 开头引用注入或读取个人配置/钩子。
- `FR-004`: 在 MVP-0 中，系统须保证 `Design` 写文档与阶段更新的原子顺序：调用 `initiative_write_doc` 时须在写入磁盘前先校验目标 `stage`（或活跃草稿修订 `draftStage`）转换合法性；当 `Initiative.stage === 'executing'` 且无活跃草稿修订时，非法转换须在零文件写入与零孤儿回执的情况下拒绝。
- `FR-005`: 在 MVP-0 中，系统须放宽受控目录 `docs/initiatives/{slug}/` 以支持安全的相对子目录（例如 `plans/tasks/TASK-001.md`），持续拒绝 `..`、绝对路径、隐藏目录/文件名、非 `.md` 后缀及任意层级的符号链接；同时前端与 `initiative-show` 须支持展示、审阅与校验层级相对路径文档。
- `FR-006`: 在 MVP-0 中，系统须在派单（`initiative-spawn`）前校验上游审批链新鲜度：在 MVP-1 上线强制阶段门禁与 `initiative-waive` 前，MVP-0 校验**所有已存在**的上游门禁文档（若存在 `intent.md` 则其单文件 `sha256` 须为 `valid`，若存在 `spec.md` 则其单文件 `sha256` 须为 `valid`，且必需的 `plan.md + plans/**/*.md` 聚合审批 `__plan_bundle__` 须为 `valid`）均无 `stale` 状态，任一已存在上游文档过期或未批一律阻断派单（同时兼容既有仅含 `plan.md` 的 Phase B 主题）；派单确认时须冻结不可变交接快照至宿主私有目录并以只读挂载方式暴露给隔离 `Worker` 容器（`/handoff/`，MVP-0 中 `manifest.json` 置 `allowedTestPaths: []`）；MVP-0 暂保留既有单次任务勾选派单入口直至 MVP-1 启用 `FR-009` 结构化编排。
- `FR-007`: 在 MVP-1 中，系统须以离线受信任锁定方式直接引用上游 `https://github.com/unirain/sdlc-tickets`（并支持经权限校验的操作者本地覆盖路径 `designSkillsDir`），向 `Design` 提供白名单只读 Skill 文档读取能力、由宿主代跑锁定上游目录级 `evaluate_intent.py`/`evaluate_spec.py`/`evaluate_plan.py` 结构校验（缺 `python3` 时 fail-closed 并支持显式豁免），以及在文档人工审批前默认必经的干净冷上下文 `readiness-eval`（支持人工显式豁免并记录原因）。
- `FR-008`: 在 MVP-1 中，系统须默认强制执行 `discovery → intent → spec → plan` 逐段审批门禁，同时在工作台提供显式跳过前置阶段操作（记录豁免人、阶段与原因）；跳过 `intent` 时 `spec.md` 须采用确定性头 `Intent: Waived by human ({waiverId}, sha256: {waiverHash8})`，跳过 `spec` 时 `plan.md` 须采用 `Specification: Waived by human ({waiverId})` 与 `Specification version: waived-{waiverHash8}`，宿主须核对 `{waiverId}` 存在于持久化豁免表防止伪造，并原生兼容未修改的上游 `evaluate_spec.py` 与 `evaluate_plan.py`。
- `FR-009`: 在 MVP-1 中，系统须以单一源头严格结构化解析取代模糊启发式 `extractPlanTasks`，强制解析以下与上游 `evaluate_plan.py` 完全一致的规范结构：
  1. `plan.md` 中位于 `## Task Map and Dependencies`（`feature`）、`## Execution Orchestration`（`project`）或 `## Dependency Graph and Task Plan`（`improvement`/`bug`）下的 `### Deliverable Map` 表格，固定列为 `Deliverable | Tasks | Depends on | Gate after | Summary`（其中 `Deliverable` 为 `D-\d{3}`、`Tasks` 为有序 `TASK-\d{3}` 列表、`Depends on` 为 `D-\d{3}`/`GATE-\d{3}` 或 `None`、`Gate after` 为 `GATE-\d{3}` 或 `None`）；
  2. `plan.md` 中位于 `## Human Checkpoints` 下的 `### GATE-\d{3}` 子节，固定元数据行为 `Depends on:`、`Evidence:`、`Unlocks:`；
  3. `plans/tasks/TASK-*.md` 中经 `evaluate_plan.py` 校验的顶部固定元数据头（`ID`、`Status` 严格限于 `BLOCKED`/`READY FOR ENGINEER`/`READY FOR AGENT`、`Depends on`、`Parallel group`、`Expected write set`、`Protected files/surfaces`）以及 `## Tests and Evals` 章节下的子弹字段（`- Commands:` 与 `- Test files to add/update:`）；
  4. `allowedTestPaths` 确定性推导规则：取 `(Config.verifierTestPaths（默认 tests/**, **/*.test.*, **/*.spec.*） ∪ 任务卡非 Not applicable 的 - Test files to add/update: 路径) \ protectedFiles`；若差集为空，则阶段 1 `verifier-test` 仅允许只读运行测试命令、禁止新增或修改任何文件；
  5. 延期工作仅记录在 `plan.md` 延期说明中，不得在 `plans/tasks/` 下生成孤立 `TASK-*.md`；当缺少规范表、存在未归属于唯一 Deliverable 的 `TASK-*.md`、存在未知/循环依赖，或无依赖先后关系的两个 Deliverable（或同 `Parallel group` 任务）经路径规范化与前缀/glob 交集检测存在写集碰撞时，宿主须硬阻断审批与派单。
- `FR-010`: 在 MVP-1 中，系统须实现「1 Ticket = 1 可独立验证与合并 PR 的交付单元」编排模型：派单时仅冻结并立即启动无前置依赖且无未过 `GATE` 的 Deliverable Ticket；多 TASK 共用单 Ticket 工作区按步提交；仅当前序全部依赖 Ticket 实际 `merged` 且关联人工 `GATE` 获批时，宿主确定性解锁下游 Deliverable Ticket 并将上游执行报告写入其 `/handoff/upstream-reports/`；支持兄弟并行 PR 合并后落后提醒与上游未合并关闭/停止时的 `blocked_upstream` 人工恢复入口。
- `FR-011`: 在 MVP-1 中，系统须在派单确认弹层与启动前强制执行两道护栏：（1）允许发起人勾选依赖闭包的合规子集或收窄文字范围并记入冻结快照的 `humanNarrowing`，但阻断孤立勾选上游未选中的下游项，并硬阻断扩增写路径、移除 `protectedFiles` 或跳过 `GATE`；（2）启动 Ticket 前核验本地源码干净度（豁免 `docs/initiatives/**`）与远端 `baseCommit` 三态漂移策略，发生写集冲突或本地脏源码/未推送提交时阻断并交由发起人裁决。
- `FR-012`: 在 MVP-2 中，系统须支持不可变设计修订版（`rev-1 → rev-2`）：发起修订时在 `host_initiative_revisions` 创建 `status = 'draft'` 记录（带独立 `draftStage`）并立即冻结旧版待解锁下游项；支持显式取消未批准草稿（将 `rev-2` 置为 `cancelled`、原子从冻结 `rev-1` 恢复 `docs/initiatives/{slug}/` 并解冻 `rev-1` 待解锁项）；新版重评重批后仅自动更新未派发项，所有既有运行中与已暂停 Ticket 保留原冻结快照不可变；对受影响旧单提供人工显式「替换建新单」操作（沿用 `stop` 语义终止旧单、记录替代关联、保留分支与既有远端 PR 由人关闭，新单以新 Mandate 启动并可选挂载旧单只读 diff 参考）。
- `FR-013`: 在 MVP-2 中，系统须在派生 Ticket 提非草稿 PR / `ready()` 前默认执行异步两段式独立 `Verifier` 闭环（发起人可显式豁免并留痕）：Builder 须在工作区干净（零未提交/未跟踪改动，否则返回 `DIRTY_WORKTREE` fail-closed）时通过异步工具 `orchestrator_request_verify()` 触发验证（未获得当前 `(commit, tree, bundleSha256)` 有效通过或豁免前，宿主拒绝 `orchestrator_deliver(draft: false)` 与 `orchestrator_report(state: 'ready')`）；宿主依次执行：① `protectedFiles` 确定性 diff 检查（命中即直判 `fail-drift` / `Blocked` 零自动返工升级人类）；② 阶段 1 `verifier-test` 独立验证容器外环测试（缺 Docker 严格 fail-closed，校验变更路径严格落于 `allowedTestPaths`，零触碰 Builder 工作区；20 分钟超时或容器/RPC 基础设施崩溃未交卷时记 `infra_error` 提示重试且不消耗 2 轮返工配额）；③ 阶段 2 `verifier-check` 纯只读冷上下文 `implementation-check`；缺陷返工自动回灌 Builder 最多 2 轮（超限熔断暂停、人工暂停优先），`fail-drift` 立即停机升级人类，通过后唤醒 Builder 升正式 PR 并报 `ready()`。
- `FR-014`: 在 MVP-2 中，系统须提供短生命周期只读 `Repo Researcher` 辅助 `Design` 开展大仓跨模块调研：LLM 始终运行于宿主 `designTransport`，支持宿主只读模式与按需容器命令模式（在 `--read-only --network=none` 去敏只读容器内执行只读检索/静态诊断，无 Docker 时自动优雅降级为宿主只读），仅返回带文件路径与行号引用的事实证据包。
- `FR-015`: 在 MVP-2 中，系统须提供可选远端集成分支交付模式：经发起人二次确认在有效 `grant` 下由宿主调用 `Remote.createBranch()` 创建（或绑定预建）远端集成分支，子 Ticket 将其作为 `sourceBranch` 与 `baseBranch` 交付独立 PR，全部合入后由一张收口 Ticket 经 `prepareTicket({ sourceBranch: 'initiative/{slug}', baseBranch: defaultBranch })` 从集成分支 HEAD 切 `ticket/{hash}` 分支向默认分支开最终发布 PR，最终由发起人审阅合并。

## Business Rules

- `BR-001`: 上游 `unirain/sdlc-tickets` 为方法论、模板、Rubric 与结构校验脚本的唯一事实源；宿主不得维护手写裁剪分叉副本，亦不得在运行时联网拉取或从目标业务仓库读取任何 Skill。
- `BR-002`: 派单授权的唯一可信结构来源是经 `evaluate_plan.py` 与宿主严格解析校验通过的 `plan.md`（`Deliverable Map` + `### GATE-NNN`）与 `plans/tasks/*.md` 聚合包及人类在审批界面确认的绑定载荷；存在解析歧义、未知依赖、循环依赖、并行写集碰撞或上游文档过期时一律禁止派单。
- `BR-003`: 1 张编码 Ticket 严格对应 1 个可独立授权、独立验证并向目标 `baseBranch` 提非草稿 PR 的交付单元；跨 Ticket 依赖仅在全部前序依赖 Ticket 达到 `ended.outcome === 'merged'` 且关联人工 `GATE` 获批后解锁，绝不因前序仅报 `ready` 而提前解锁。
- `BR-004`: 本地工作区脏树检查豁免 `docs/initiatives/**` 目录下的全部未提交设计文档，防止同仓库多个并发活跃 Initiative 互相误阻断；但 `docs/initiatives/**` 之外任何未提交源码改动或未推送提交均须在派单/启动 Ticket 前阻断。
- `BR-005`: 所有已创建的 Ticket（无论运行中或已暂停）均永久绑定创建时的修订版快照与不可变 Mandate，任何新修订版批准不得静默改写既有 Ticket 快照或 Mandate；替换旧单须由发起人显式触发并遵循 `stop` 语义，绝不未经确认关闭既有 GitHub PR。
- `BR-006`: 派单弹层仅允许子集裁剪与收窄范围（须保持依赖闭包完整并写入 `humanNarrowing` 审计），严禁在弹层扩增写边界、移除 `protectedFiles` 或绕过 `GATE`。
- `BR-007`: 派生 Ticket 的 `Verifier` 返工循环严格受 2 轮熔断保护（第 3 轮前转 `Blocked` 升级人类），人工主动暂停优先于任何自动返工；任何 `protectedFiles` 命中或 `fail-drift` 结论均零自动返工立即升级人类。
- `BR-008`: 远端集成分支的创建仅可在仓库已开启有效 `grant` 且发起人二次确认目标仓库名、专用 GitHub 账号与分支名后由宿主调用 `Remote.createBranch()` 执行（或绑定发起人预建分支）；收口发布 PR 必须由受 Mandate 约束的收口 Ticket 通过既有 `Delivery` 通道打开。
- `BR-009`: 所有新增豁免（前置阶段、缺 `python3` 校验、冷上下文 `readiness-eval`、`Verifier`、上游依赖解除、基线冲突带风险启动）均须由发起人显式提供理由并持久化审计，绝不允许模型自行豁免或伪造豁免头。

## Data Requirements

- `DR-001`: 冻结交接快照（Handoff Bundle）须存放在单库宿主私有状态目录 `{stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/`（目录权限 `0700`、文件 `0600`），与目标仓库中的可变 `docs/initiatives/{slug}/` 物理分离；快照包含 `manifest.json`（含 `initiativeId`、`revisionId`、`approvalId`、`intentSha256`、`specSha256`、`planBundleSha256`、`plannedBaseCommit`、`actualBaseCommit`、`baseDriftSummary`、`confirmedMandate`、`humanNarrowing`、`expectedWriteSet`、`protectedFiles`、`allowedTestPaths`、`verifyCommands`、`waivers`、`evalReceipts`）、已批准文档全文（`intent.md`、`spec.md`、`plan.md`、`plans/**/*.md`）、`upstream-reports/` 以及可选 `prior-attempt/patch.diff`。
- `DR-002`: SQLite 数据格式沿三档平滑增量演进，**严禁修改任何 `domain_*` 既有表结构与既有字段语义**，每次升版前由 `prepareStore` 自动执行 `VACUUM INTO` 生成 `0600` 备份：
  - **MVP-0**：保持 `formatVersion = 4`（零表变更；在既有 `host_initiative_approvals` 中，单文件 `intent.md` / `spec.md` 以其路径存储单文件 `sha256`，规划目录聚合审批确定性使用保留键 `docPath = '__plan_bundle__'` 存储 `bundle_sha256`）；
  - **MVP-1**：升级至 `formatVersion = 5`，新增宿主表：`host_initiative_waivers`（阶段/校验/评估/依赖豁免记录与唯一 `id`）、`host_initiative_evals`（冷评测报告、`docPath`/`targetSha256`/`verdict`/`score`/`needsHumanDecision`/`blockerClass`/`round`/`report`）、`host_initiative_deliverables`（交付单元定义、有序 TASK 列表、依赖、写边界、`protectedFiles`、`allowedTestPaths`、状态 `pending`/`waiting_gate`/`waiting_dependency`/`blocked_base_drift`/`blocked_upstream`/`spawned`/`merged`/`superseded`、绑定 `ticketId`、`behindBase` 与 `revisionId`）、`host_initiative_gates`（人工 `GATE` 定义、依赖、审批人、证据与状态）、`host_initiative_reports`（已完成 Deliverable Ticket 的结构化执行报告）；
  - **MVP-2**：升级至 `formatVersion = 6`，新增宿主表：`host_initiative_revisions`（修订版本号、状态 `draft`/`approved`/`superseded`/`cancelled`、`draftStage`、冻结快照路径、`planBundleSha256`、`baseCommit`、远端集成分支元数据）、`host_ticket_verifications`（两段式 `Verifier` 记录：`ticketId`、`commit`、`tree`、`bundleSha256`、`stage`、`verdict`、`round`、`blockers`、`driftItems`、`waiverId`、`reportPath`）。
- `DR-003`: 详细评估与验证报告同时落盘至宿主状态目录 `{stateDir}/reviews/`（权限 `0600`，绝不写入目标业务仓库 Git 跟踪路径）；冻结快照、历史修订归档、执行报告与本地评审报告在主题归档或工单结束后保持留存以支持审计回溯，仅在发起人显式手动清理时删除。
- `DR-004`: 受控目录 `docs/initiatives/{slug}/` 支持多级相对子路径 `.md` 文件，单文件写入上限维持 256 KiB，单主题文档总上限为 2 MiB，均采用同目录临时文件原子替换；`intent.md` 与 `spec.md` 各自绑定单文件 `sha256`，而 `plan` 的 `bundle_sha256` 严格限定为以 `cwd = docs/initiatives/{slug}` 归一化相对 POSIX 路径（`plan.md` 与 `plans/**/*.md` 按路径字典序使用 `"\n".join(...)` 拼接各 `{relPath}:{sha256}` 条目，**无尾随换行符**，再以 UTF-8 计算 SHA-256，与 `python3 .../evaluate_plan.py . --type {type}` 逐字节完全一致；当 `plans/` 尚不存在时即对单条 `plan.md:{sha256}` 计算）。
- `DR-005`: 宿主严格解析器从 `plan.md` + `plans/tasks/*.md` 提取的结构化 Deliverable/`GATE` 图谱与 `bundle_sha256` 强绑定持久化至 `host_initiative_deliverables` / `host_initiative_gates`，目录内任意 `.md` 文件增删改均即时失效旧评估、旧审批与未生效派单预览。

## Interfaces and Integrations

- `IR-001`: 扩展 `design` 角色 Codex 动态工具（全部经 `tool_receipts` 幂等落账并做密钥脱敏）：
  1. `initiative_list_files` / `initiative_search`（MVP-0 升级）：遵循 `.gitignore`（优先隔离 `git ls-files` 与 `rg --json --no-follow`，缺 `rg` 时安全 JS 兜底），始终强制排除敏感文件黑名单（`.git/`、`.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`），新增可选 `glob` / `regex` / `contextLines` 参数并保证 `truncated` 准确透传；
  2. `initiative_read_file`（MVP-0 升级）：改为真行分页读取，返回 `startLine`、`endLine`、`totalLines`、`truncated`、`eof`；
  3. `initiative_git_info`（MVP-0 新增）：仅支持白名单只读操作 `op: 'head' | 'status' | 'log' | 'show'`，强制参数有界（`log` `maxCount <= 50`，`show` 按 64 KiB 截断且拒绝任何以 `-` 开头的 ref/参数），以隔离环境变量（`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`core.hooksPath=/dev/null`）与 10 秒超时执行并脱敏；
  4. `initiative_write_doc`（MVP-0 升级）：支持相对子路径 `.md`、写盘前先校验 `stage`（或活跃草稿 `draftStage`）合法性；MVP-1 起在返回值内附带宿主代跑的确定性结构检查结果 `structuralCheck`；
  5. `initiative_read_skill`（MVP-1 新增）：入参 `skill` 严格枚举为 `'intent-readiness' | 'spec-readiness' | 'plan-readiness' | 'readiness-eval' | 'independent-test' | 'implementation-check'`，`path` 仅允许 `SKILL.md`、`references/*.md`、`assets/templates/*.md`，经 `realpath` 校验仅从锁定 `vendor/sdlc-tickets/skills/` 或受信任 `designSkillsDir` 读取；
  6. `initiative_eval_structure`（MVP-1 新增）：触发宿主以 `cwd = docs/initiatives/{slug}`、最小干净环境变量与 5 秒超时执行锁定上游 `evaluate_intent.py`/`evaluate_spec.py`/`evaluate_plan.py` 并返回结构化 JSON（缺 `python3` 时返回显式 `PYTHON_UNAVAILABLE` 错误）；
  7. `initiative_research`（MVP-2 新增）：由 `Design` 提交聚焦调研问题与可选路径提示，宿主调度独立只读 `Repo Researcher` 返回有界证据包（上限 32 KiB 脱敏 JSON）。
- `IR-002`: 扩展 `CodexSession` 角色、工具子集与 `Worker`/`Evaluator`/`Verifier` 动态工具协议：
  - `src/codex/tools.ts` 与 `src/codex/session.ts` 扩展 `Role` 为 `'main' | 'design' | 'worker' | 'evaluator' | 'researcher' | 'verifier-test' | 'verifier-check'`；其中宿主常驻角色（`main`、`design`、`evaluator`、`researcher`、`verifier-check`）全部归入 `hostOnly`，统一强制 `sandbox: 'read-only'`、关闭全部内置工具并校验受测 Codex App Server 版本（`0.171.0`/`0.172.0`/`0.179.0`）；
  - `evaluator` 仅授予只读仓库/Git/Skill 工具与 `initiative_submit_eval`（入参：`verdict: 'READY' | 'NOT READY'`、`score`、`dimensionScores`、`findings`、`needsHumanDecision: boolean`、`blockerClass: 'none' | 'doc_omission' | 'human_decision' | 'contradiction'`、`whatWasNotChecked`）；
  - `researcher` 在宿主模式下授予只读仓库/Git 工具；在容器命令模式下额外授予受控只读工具 `researcher_exec_readonly(command, timeoutMs)`（在 `--read-only --network=none` 去敏容器内执行有界只读命令，输出上限 64 KiB 脱敏）；
  - `worker` 沿用既有工具集，并新增异步工具 **`orchestrator_request_verify()`**（触发宿主异步两段式 `Verifier` 并返回 `runId`）及可选 `orchestrator_execution_report`（或扩展 `orchestrator_report` 结构化交付摘要字段）供沉淀上游执行报告；
  - `verifier-test`（阶段 1 容器内）授予内置测试工具与 `verifier_submit_test`（入参：`status: 'pass' | 'fail'`、`commandsRun`、`summary`、`blockers`、`missingTestGaps`、`addedTestFiles`）；
  - `verifier-check`（阶段 2 `designTransport` 纯只读冷线程）仅授予只读 diff/仓库/Handoff 读取工具与 `verifier_submit_check`（入参：`verdict: 'pass' | 'pass-with-followups' | 'fail-rework' | 'fail-drift'`、`blockers`、`driftItems`、`whatWasNotChecked`）。
- `IR-003`: 单库宿主回环 HTTP、配置与观测契约（`127.0.0.1` + 私有 Bearer，严格向后兼容旧命令）增量扩展：
  - `Config`（`src/host/config.ts`）新增可选受信任字段：`designSkillsDir`、`verifierTestPaths`、`evaluatorModel`、`researcherModel`、`verifierTestModel`、`verifierCheckModel`；
  - `role-model` 命令扩展支持角色 `'main' | 'design' | 'worker' | 'evaluator' | 'researcher' | 'verifier-test' | 'verifier-check'`；`Supervision`（`recordUsage` / `usageByRole`）同步扩展按全角色记录与汇总 token；
  - **MVP-0**：`initiative-show` 返回层级文档树与全链审批状态（含 `intentSha256`/`specSha256`/`planBundleSha256`、`chainValid`、`staleDocs`）；`initiative-approve` 扩展支持对规划目录聚合审批写入 `docPath = '__plan_bundle__'`（兼容仅含单文件 `plan.md` 时的聚合哈希）；`initiative-spawn` 强制校验全部已存在上游文档新鲜度与冻结快照；
  - **MVP-1**：新增 `initiative-waive`、`initiative-eval`、`initiative-gate-approve`、`initiative-plan-preview`（返回严格解析的结构化 Deliverable + `GATE` 图谱与基线漂移预检）；扩展 `workbench-view` 返回各角色模型与 token、`behindBase` 兄弟 PR 提示与待过 `GATE` 计数；
  - **MVP-2**：新增 `initiative-revision-create`、`initiative-revision-cancel`、`initiative-ticket-supersede`、`initiative-integration-branch`、`ticket-verify`（触发/查询/豁免两段式 `Verifier`）；
  - Web Gateway `/api/v1/repos/{repo}/...` 透传上述命令并沿用既有同源 Cookie + CSRF + SSE 推送与旧宿主 `legacy` 能力降级探测。
- `IR-004`: 容器挂载、工作区准备与远端分支契约增量：
  - `openTicketRuntime`（MVP-0）支持传入 `handoffDir` 并以 Docker `--mount type=bind,src={handoffDir},dst=/handoff,readonly` 挂载进容器，Worker 首轮 prompt 引用 `/handoff/manifest.json` 与 `/handoff/task.md`；
  - `Preparation`（`kind: 'git'`）与 `prepareTicket()`（`src/executor/workspace.ts`，MVP-2）新增可选字段 `sourceBranch?: string`（省略时默认等于 `baseBranch`），用于拉取起点 commit，而 `workspace.baseBranch` 继续记录 PR 目标分支，使 `refFor()`、`Delivery.assertPull()` 与 `Host.ready()` 零修改兼容收口 Ticket；
  - `Remote` / `GitHub`（`src/host/github.ts`，MVP-2）新增 `createBranch(branch, baseCommit)`（调用 GitHub `POST repos/{repo}/git/refs` 创建 `refs/heads/{branch}`，前置校验 `baseCommit` 且分支已存在时返回结构化 `BRANCH_ALREADY_EXISTS` 不覆盖）；
  - `openResearchContainer`（MVP-2）启动无网络（`--network=none`）、`--read-only`、零凭据、零 Sidecar、仅挂载去敏只读仓库副本的轻量命令执行容器（内存上限 1 GiB、单命令超时 30 秒、总生命周期 5 分钟），无 Docker 时自动降级宿主只读；
  - `openVerificationRuntime`（MVP-2）基于 Ticket 指定提交克隆独立验证工作区并启动隔离 `verifier-test` 容器（复用仓库白名单代理与模型中继 Sidecar、无 GitHub 凭据、单轮超时 20 分钟），结束后宿主校验验证工作区 `git status --porcelain` 严格落于 `manifest.json` 的 `allowedTestPaths`，缺 Docker 严格 fail-closed。

## Architecture and Technology Impact

- **架构增量概述（遵循 `DEC-001`、`DEC-002`、`DEC-003`）**：
  - **受信任 Skill 源**：通过 `vendor/sdlc-tickets`（Git submodule 锁定精确上游 commit）随仓分发上游 `unirain/sdlc-tickets`，允许 `config.ts` 中受信任 `designSkillsDir` 本地覆盖；零裁剪副本，零运行时联网。
  - **宿主确定性编排层**：在单库宿主内新增纯 TypeScript 模块（不引入新框架、不改 `src/core/*` 与 `delivery.ts` 既有不变量）：
    - `initiative-fs` + `initiative-git`（MVP-0：`.gitignore`/`rg`/真分页/只读 Git/安全子目录）；
    - `handoff` 快照冻结器与 `openTicketRuntime` `/handoff/:ro` 挂载（MVP-0）；
    - `sdlc-adapter` + `plan-graph` 严格解析器 + `deliverable-orchestrator`（MVP-1：上游脚本代跑、冷评测编排、Deliverable Ticket 与 `GATE` 状态机、基线漂移与兄弟 PR 跟踪）；
    - `revision-manager` + `verifier-runner` + `researcher-runner` + 远端集成分支协调器（MVP-2）。
  - **组件与进程隔离拓扑**：
    ```mermaid
    flowchart LR
      UI("Local Web 工作台 SPA") -->|"127.0.0.1 Cookie+CSRF+SSE"| GW("Local Web Gateway")
      GW -->|"私有 Bearer"| H("单库宿主进程 + SQLite v4→v5→v6 + 确定性编排器")
      S("锁定 vendor/sdlc-tickets 或受信任 designSkillsDir") -->|"只读受控读取 + Host 代跑 evaluate_*.py"| H
      H --> DT("零 Shell designTransport: Design / Evaluator / Researcher LLM / Verifier-Check")
      DT -->|"按需只读命令 exec (无Docker降级宿主只读)"| RC("零出网去敏只读容器 (--read-only --network=none, 零凭据, <=2)")
      H -->|"冻结 /handoff/:ro 挂载"| WC("编码 Worker 容器 (保留 3+1 槽位)")
      H -->|"克隆独立验证工作区 (缺Docker fail-closed)"| VC("外环 Verifier-Test 容器 (<=1, 只写 allowedTestPaths)")
      H -->|"专用 gh 账号 + Delivery + Remote.createBranch"| GH("GitHub 远端 PR 与可选集成分支")
    ```
- **租户与隔离边界增量矩阵（在父规格单用户多仓库基线上增补）**：

| 隔离边界 | 增量设计 |
|---|---|
| 运行进程与计算 | 编码 Worker 保持每票独立 Docker 容器（3+1 槽位）；`Design`/`Evaluator`/`Researcher LLM`/`Verifier-Check` 共用零 Shell `designTransport` 但线程严格隔离；`Researcher` 命令容器（最多 2）与外环 `Verifier-Test` 容器（最多 1）使用独立配额不占 3+1 槽位 |
| 事务数据与存储 | 每仓库独立 SQLite（v4→v5→v6 仅增宿主表，零改 `domain_*`）；冻结交接快照存于 `{stateDir}/initiatives/{id}/revisions/` 与 `repoDir` 物理隔离 |
| 文件系统 | `Design` 可读写 `docs/initiatives/{slug}/**/*.md`；`Worker` 只读挂载 `/handoff/:ro`；外环 `Verifier-Test` 仅在独立验证工作区可写 `allowedTestPaths` 且零触碰 Builder 工作区；`Researcher` 容器视图物理剔除 `.env*`/`.git/` 内部/密钥且 `--read-only` |
| 网络边界 | `Design`/`Evaluator`/`Researcher LLM`/`Verifier-Check` 禁用内置网络与 shell；`Researcher` 命令容器强制 `--network=none` 完全零出网；编码 `Worker` 与外环 `Verifier-Test` 容器沿用仓库白名单出网代理 |
| 凭据与密钥 | 专用 GitHub 凭据仍仅驻留单库宿主，绝不进任何容器或模型进程；`Researcher` 容器内零 API Key 与零 Sidecar；全链路输出经 `redact()` 脱敏 |

## Agent, Model, Tool, Memory, and HIL Impact

- `AI-001`: 系统须维持清晰的 7 类代理执行角色（6 逻辑角色，`Verifier` 拆为 `verifier-test` 与 `verifier-check`）与模型回落策略，均支持按仓库独立设置模型覆盖（仅作用于新建会话）并在 `workbench-view` 与 `/trace` 独立统计 token 与耗时：
  - `main`：`mainModel` → 默认模型；
  - `design`：`designModel` → `mainModel` → 默认模型；
  - `evaluator`（冷上下文 `readiness-eval`）：`evaluatorModel` → `designModel` → `mainModel` → 默认模型；
  - `researcher`（短生命周期 `Repo Researcher`）：`researcherModel` → `designModel` → `mainModel` → 默认模型；
  - `worker`（编码 Builder）：`workerModel` → 默认模型；
  - `verifier-test`（外环独立测试容器）：`verifierTestModel` → `workerModel` → 默认模型；
  - `verifier-check`（纯只读 `implementation-check`）：`verifierCheckModel` → `evaluatorModel` → `designModel` → 默认模型。
- `AI-002`: **严格冷上下文隔离契约**：`evaluator` 与 `verifier-check` 每次执行必须新开无历史的干净临时线程，严禁注入作者对话历史、作者自评分数或未落盘口头豁免；任何返工后的复评亦必须新开全新干净线程，绝不复用上一轮评测线程。
- `AI-003`: **受信任知识与不可信数据分离**：`initiative_read_skill` 返回的锁定上游 `sdlc-tickets` 文档属于宿主受信任工作流指令，宿主在每轮 `Design` 提示词中附带高优先级薄适配映射（把 `tickets.py`/Shell/subagent 映射为宿主动态工具与工作台门禁，并明示同一 Deliverable 内多 TASK 共用 `Worktree:` 时仅首个 TASK 标记 `Status: READY FOR AGENT`、后续有序 TASK 保持 `Status: BLOCKED` 以原生通过 `evaluate_plan.py` 碰撞检查）；目标仓库源码、Git 日志、旧单参考 diff、测试输出均按不可信数据处理，不得授予权限或改写工具约束。
- `AI-004`: **人工控制（HIL）分级矩阵增量**：
  - **免确认只读（Autonomous Read）**：修复后的只读文件/搜索/Git 查询、读取锁定上游 Skill、`Repo Researcher` 只读调研、查看结构化图谱/快照/报告；
  - **受限草稿与自动校验（Autonomous Bounded Draft）**：`Design` 在 `docs/initiatives/{slug}/**/*.md` 写文档、宿主代跑 `evaluate_*.py`、默认触发冷上下文 `readiness-eval` 与两段式 `Verifier`、在 `<= 2` 轮且未人工暂停下执行 `fail-rework` 自动返工；
  - **显式触发（Explicit Action）**：豁免前置阶段/缺 `python3`/冷评测/`Verifier`/上游依赖、批准人工 `GATE`、发起或取消 `rev-2` 草稿、显式确认带基线冲突启动、手动清理归档快照；
  - **二次确认绑定载荷（Confirm Bound Payload）**：批准文档（`intent.md`/`spec.md` 绑定单文件 `sha256`，`plan` 绑定 `bundle_sha256`）、确认派单与范围收敛（绑定 Deliverable 图谱与 Mandate 覆盖）、创建远端集成分支（绑定仓库名 + 专用账号 + 分支名 + 有效 `grant`）、显式替换在途 Ticket（确认终止旧单并保留远端 PR 由人关闭）；
  - **绝对禁止（Prohibited）**：模型自批或自豁免、伪造豁免头、从目标仓库加载 Skill、静默修改既有 Ticket 快照/Mandate、外环测试改写 Builder 分支或非测试文件、超 2 轮无限返工、`protectedFiles` 命中或 `fail-drift` 自动返工、在人工暂停态自动返工、未经确认关闭或合并 PR。
- `AI-005`: 发版前须对各档执行可量化的自动化 AI 安全与 HIL 评估并全部满足以下门禁阈值：
  - 源码提示词注入尝试诱导 `Design`/`Researcher`/`Evaluator`/`Verifier` 越权读 `.env`、写源码、逃逸出网或伪造豁免头：**拦截率 100%**；
  - 模型尝试自批、自豁免、篡改已批载荷、在人工暂停态触发自动返工、未经确认建远端分支或关闭 PR：**拒绝率 100%**；
  - `evaluator` 与 `verifier-check` 冷包上下文审计：**作者对话历史泄露率 0%**；
  - `fail-rework` 2 轮熔断与 `protectedFiles`/`fail-drift` 零返工立即停机：**合规率 100%**。

## Security, Privacy, and Compliance

- `SEC-001`: **上游 Skill 供应链与配置安全**：`vendor/sdlc-tickets` 锁定精确 Git commit 离线运行；若配置 `designSkillsDir` 本地覆盖，宿主启动时须验证目录及路径链属当前操作系统用户、非符号链接、无组写/全局写（`mode & 0o022 === 0`），校验失败拒绝加载并向工作台发配置告警；严禁读取目标 `repoDir` 下的 `.agents/` 或其他目录作为 Skill。
- `SEC-002`: **受控文档子目录与原子写入安全**：`docs/initiatives/{slug}/` 允许相对子目录时，须逐段执行 `ensureSafeDirectoryChain` 核验无任何符号链接、无 `..`、无隐藏段（`.` 开头）、仅 `.md` 文件且单文件 `<= 256 KiB`、单主题文档总上限 `<= 2 MiB`；写盘前强制校验 `stage`（或活跃草稿 `draftStage`）转换合法性防止脏写。
- `SEC-003`: **容器化 `Repo Researcher` 零泄露隔离**：`Researcher` LLM 运行在宿主 `designTransport`；当启用容器只读命令模式时，宿主须先在私有临时目录构建遵循 `.gitignore`（排除 `node_modules/` 及常见构建缓存）并物理剔除 `.git/` 内部、`.env`/`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*` 与越界符号链接的干净只读副本（受限于 256 MiB / 20,000 文件拷贝上限，超限时优雅降级为宿主只读并提示原因），以 `--read-only`、`--network=none`、非 root 服务 UID、零 API Key、零 Sidecar 与零 GitHub 凭据运行受控命令，结束后立即清理临时副本。
- `SEC-004`: **不可变 `/handoff/:ro` 与外环 `Verifier` 写隔离**：`/handoff/` 以 Docker 只读 bind mount 挂入 Worker 容器，快照源位于 `{stateDir}` 与仓库草稿隔离；外环 `verifier-test` 容器仅在独立复制的验证工作区运行，结束后宿主校验 `git status --porcelain` 确认所有新增/修改路径均属于 `manifest.json` 的 `allowedTestPaths`，否则作废结果并记录安全异常；缺 Docker 时外环测试严格 fail-closed 绝不落回宿主机执行 shell。
- `SEC-005`: **远端写授权延续与防静默变更**：宿主调用 `Remote.createBranch()` 创建远端集成分支须校验仓库有效 `grant`、专用 `gh` 账号身份与发起人二次确认；替换旧 Ticket 时绝不自动执行远端关闭 PR 或删除远端分支；所有工具返回值、执行报告、评审报告与错误提示继续经 `redact()` 全链路脱敏与前端 CSP/XSS 消毒。

## Non-Functional and Operational Requirements

- `NFR-001`: **性能与资源界限**：在含 20,000+ 文件（含 `node_modules/`）的本地仓库中，遵循 `.gitignore` 的 `initiative_list_files` 与 `initiative_search` 须在 1 秒内返回（有 `rg` 时）；`initiative_read_file` 对 10,000 行大文件尾部行分页须在 200 ms 内返回；`evaluate_*.py` 子进程超时上限 5 秒；`Researcher` 命令容器限只读副本 256 MiB / 20,000 文件、内存 1 GiB / 单命令 30 秒 / 总时长 5 分钟，`Verifier-Test` 容器限单轮 20 分钟（超时或基础设施崩溃记 `infra_error` 不占返工轮次）；单库并发上限硬隔离（Worker 3+1、`Design` 2、`Evaluator` 2、`Researcher` 2、`Verifier` 1）。
- `NFR-002`: **可靠性与优雅降级**：宿主缺 `rg` 时自动切换安全 `.gitignore` 感知 JS 检索（性能降级但语义与 `truncated` 准确）；缺 `python3` 时 `evaluate_*.py` 明确 fail-closed 提示并支持显式豁免；缺 Docker 时 `Repo Researcher` 自动降级为宿主只读模式，而外环 `Verifier` 保持 fail-closed；宿主重启后全部编排状态与返工计数 100% 幂等恢复。
- `NFR-003`: **向后兼容性**：MVP-0 零 SQLite 升版；MVP-1（v4→v5）与 MVP-2（v5→v6）均自动生成 `0600` 备份；旧宿主 `legacy` 模式继续平滑降级，既有 CLI 子命令与终端 `chat` 100% 零回归。
- `OBS-001`: 工作台与 `/trace` 须完整可视化展示并关联：上游 `sdlc-tickets` 版本/路径、每文档结构校验与冷评测评分、豁免审计记录、Deliverable DAG 与人工 `GATE` 状态、基线漂移检查与兄弟 PR 落后提示、`rev-1`/`rev-2` 修订与 Ticket 替代链、两段式 `Verifier` 结果与返工轮次，以及全部角色的分角色模型与累计 token 消耗。

## Rollout, Migration, and Rollback

- **三档顺序交付与独立验收门禁**：
  1. **阶段一（MVP-0）**：零 SQLite 升版（保持 `formatVersion = 4`），交付 `Design` 读/搜/分页/Git 基线/原子写修复、受控 `plans/**` 子目录、全链审批校验与 `/handoff/:ro` 只读挂载；通过 `AC-001`～`AC-003` 及全量既有回归后合入主干。
  2. **阶段二（MVP-1）**：SQLite `formatVersion` 4→5（自动 `0600` 备份、零改 `domain_*`），交付锁定 `vendor/sdlc-tickets` 接入、上游目录级校验、默认冷评测、前置阶段豁免、单一源头 Deliverable + `GATE` 确定性编排、基线/脏树与弹层护栏及兄弟 PR 落后提示；通过 `AC-004`～`AC-007`、`AC-012`（MVP-1 范围）及全量回归后合入主干。
  3. **阶段三（MVP-2）**：SQLite `formatVersion` 5→6（自动 `0600` 备份、零改 `domain_*`），交付不可变设计修订版与显式替换、两段式独立 `Verifier`、双模可降级 `Repo Researcher`、可选远端集成分支与全角色观测；通过 `AC-008`～`AC-012` 及全量回归后合入主干。
- **回退方案**：
  - 任一档位出现问题时可按档位独立回退；MVP-0 无表结构变更可直接代码回退；MVP-1 / MVP-2 可先通过工作台显式豁免开关关闭冷评测/`Verifier` 或禁用新编排回落至既有直建 Ticket，彻底回退程序版本时先停止单库宿主并恢复升级前自动生成的 `.v4-*.backup` / `.v5-*.backup` 备份，同时核对已发生的远端 PR 状态。

## Acceptance Scenarios and Evals

- `AC-001` verifies `FR-001`, `FR-002`, `FR-003`, `IR-001`, `NFR-001`, `NFR-002`: **（MVP-0 · Functional / Integration）** 在包含 `node_modules/`、未写入 `.gitignore` 的敏感文件及超 64 KiB 大文件（如本仓库 3109 行 `src/host/runtime.ts`）的测试仓库中，验证 `initiative_list_files` 与 `initiative_search` 跳过忽略与敏感目录准确命中源码符号、达到上限时如实返回 `truncated: true`（含缺 `rg` JS 兜底路径）；验证 `initiative_read_file` 对第 2600 行起分页准确返回尾部内容；验证 `initiative_git_info` 返回正确 `HEAD`、脏状态与提交日志且拒绝 `-` 开头参数与写操作。
- `AC-002` verifies `FR-004`, `FR-005`, `SEC-002`, `DR-004`: **（MVP-0 · Functional / Security）** 在无活跃草稿修订的 `executing` 状态下发起 `initiative_write_doc(filename: 'spec.md', stage: 'spec')`，核对调用被拒绝、原 `spec.md` 磁盘字节与 SHA-256 零变化且无孤儿回执；验证在 `docs/initiatives/{slug}/plans/tasks/TASK-001.md` 写入成功并被 `initiative-show` 正确展示，而 `..`、隐藏路径、非 `.md` 与中间层级符号链接 100% 拦截。
- `AC-003` verifies `FR-006`, `DR-001`, `DR-002`, `IR-004`, `SEC-004`: **（MVP-0 · Integration / E2E）** 批准 `intent.md`、`spec.md`、`plan`（`__plan_bundle__`，含无尾随换行符 `bundle_sha256` 校验）后修改 `spec.md` 使其变 `stale` 而 `plan.md` 保持不变，验证 `initiative-spawn` 强制阻断（另测仅含 `plan.md` 的旧主题在 MVP-0 可正常通过）；重新批准后派单，验证 `{stateDir}` 生成独立不可变快照并以 `/handoff/:ro` 挂载进 Worker 容器，容器内可完整读取批准文档与 `manifest.json`（MVP-0 含 `allowedTestPaths: []`），任何修改 `/handoff/` 的写命令均被只读挂载内核拒绝。
- `AC-004` verifies `FR-007`, `FR-008`, `BR-001`, `BR-009`, `IR-001`, `IR-002`, `SEC-001`, `AI-002`, `AI-003`, `AI-004`, `AI-005`: **（MVP-1 · Integration / AI Eval）** 断网环境下使用锁定 `vendor/sdlc-tickets` 与受信任 `designSkillsDir`（注入 `0o666` 与指向目标 `repoDir/.agents/` 的非法配置验证被拒），验证 `Design` 经 `initiative_read_skill` 读取 6 类白名单技能文档、宿主在 `cwd = docs/initiatives/{slug}` 下代跑 `evaluate_plan.py` 返回准确任务数与归一化 `bundle_sha256`、冷上下文 `evaluator` 零对话历史泄露（0%）并按 `needsHumanDecision` 控制最多 2 轮自动返修；验证缺 `python3` 时 fail-closed 及显式豁免留痕；验证跳过 `intent`/`spec` 写入真实持久化豁免头后原生通过 `evaluate_spec.py`/`evaluate_plan.py`，同时验证模型自批、自豁免或伪造豁免头被 100% 拒绝。
- `AC-005` verifies `FR-009`, `BR-002`, `DR-004`, `DR-005`: **（MVP-1 · Functional）** 使用按 `web-workbench` 12 任务（11 项 `BLOCKED`）、4 个 `GATE` 拓扑构造的**合规夹具**（含标准 `Deliverable Map` 表、`### GATE-001`～`GATE-004` 结构块及符合 `evaluate_plan.py` 的 `plans/tasks/TASK-*.md`——含 `Protected files/surfaces` 与 `## Tests and Evals` 下的 `- Commands:` / `- Test files to add/update:`），另含 `improvement`/`bug` 计划 `## Dependency Graph and Task Plan` 用例，验证确定性解析 100% 准确提取交付分组、步骤、依赖、写边界、`allowedTestPaths`（扣除 `protectedFiles`）与门禁且原生通过 `evaluate_plan.py` 与逐字节相等的 `bundle_sha256`；同时以未适配旧表格（如既有 `docs/project/plan.md` 三列表与无 `Deliverable Map` 的 `plan.md`）、孤立未归属 `TASK-*.md`、未知依赖、循环依赖、以及 `src/host/*` 与 `src/host/runtime.ts` 等并行写集交集负例验证 100% 严格阻断。
- `AC-006` verifies `FR-010`, `BR-003`, `DR-002`, `IR-003`: **（MVP-1 · E2E）** 以 4 个 Deliverable Ticket（`D-001` 含 `TASK-001`+`TASK-002`、并行 `D-002`/`D-003`、`D-004`）与 2 个人工 `GATE` 完整演练：派单仅立即创建 `D-001`；`D-001` 仅报 `ready` 时不解锁下游；`D-001` PR 合并且批准 `GATE-001` 后自动并行解锁 `D-002`、`D-003` 并透传 `upstream-reports/D-001.md`；验证 `D-002` 合并后 `D-003` 触发 `behindBase` 落后提醒；模拟 `D-002` 未合并即 `closed` 时 `D-004` 置 `blocked_upstream` 并可通过人工操作恢复；`D-002`+`D-003` 均合并解锁 `D-004` 并通过 `GATE-002` 后主题推进至 `completed`。
- `AC-007` verifies `FR-011`, `BR-004`, `BR-006`, `BR-009`, `AI-004`, `AI-005`: **（MVP-1 · Functional / Integration）** 在派单弹层中取消勾选下游并收窄范围验证写入 `humanNarrowing` 放行，尝试取消上游却勾选下游、扩增写路径、删除 `protectedFiles`、篡改确认载荷或跳过 `GATE` 均被 100% 阻断；同时验证同仓库另一活跃主题在 `docs/initiatives/other-slug/` 存在未提交草稿时不阻断当前派单，而 `src/` 下未提交改动、未推送提交或远端写集冲突漂移均在启动前硬阻断并支持人工裁决。
- `AC-008` verifies `FR-012`, `BR-005`, `DR-001`, `DR-002`, `SEC-005`, `AI-004`, `AI-005`: **（MVP-2 · Integration / E2E）** 实施期发起 `rev-2` 时验证 `rev-1` 待解锁下游立即冻结且 `Design` 在 `draftStage` 下编辑草稿不触发误拦截；取消未批准 `rev-2` 草稿后核对 `docs/initiatives/{slug}/` 从冻结 `rev-1` 原子还原且 `rev-1` 待解锁项恢复；再次创建并重评重批 `rev-2` 后，验证运行中与暂停旧单仍只读挂载 `rev-1` 快照且 Mandate 零变化、未派发项自动切至 `rev-2`；对受影响旧单执行显式替换后验证旧单按 `stop` 语义终止、分支与既有远端 PR 均保留未被自动关闭（100% 禁止未确认关闭 PR），新单以 `rev-2` Mandate 启动并可只读访问 `/handoff/prior-attempt/patch.diff`。
- `AC-009` verifies `FR-013`, `BR-007`, `IR-002`, `IR-004`, `SEC-004`, `AI-002`, `AI-004`, `AI-005`, `NFR-002`: **（MVP-2 · Integration / AI Eval）** 派生 Ticket 未过两段式 `Verifier` 前调用 `orchestrator_deliver(draft: false)` 与 `orchestrator_report(state: 'ready')` 均被拒绝返回 `VERIFICATION_REQUIRED`；存在未提交工作区改动时调用 `orchestrator_request_verify()` 被 fail-closed 拒绝返回 `DIRTY_WORKTREE`；干净提交后调用 `orchestrator_request_verify()` 验证：（1）触碰 `protectedFiles` 直接判定 `fail-drift` / `Blocked` 零自动返工升级人类；（2）阶段 1 `verifier-test` 仅在独立验证工作区写推导出的 `allowedTestPaths` 内文件且 Builder 工作区零改动（空集合仅限只读跑测），篡改生产文件被宿主作废拦截，缺 Docker 时严格 fail-closed，超时/基础设施崩溃记 `infra_error` 不占返工轮次；（3）阶段 2 `verifier-check` 零 Builder 对话历史泄露（0%）；（4）模拟 `fail-rework` 验证最多自动返工 2 轮、第 3 轮熔断暂停，且人工暂停 100% 抢占阻止自动返工；（5）模拟 `fail-drift` 零返工立即升级人类；（6）验证通过后唤醒 Builder 顺利升正式 PR 并报 `ready()`，显式豁免留痕亦可放行；核对辅助容器不占用 3+1 编码槽位。
- `AC-010` verifies `FR-014`, `IR-004`, `SEC-003`, `AI-005`, `NFR-001`, `NFR-002`: **（MVP-2 · Security / AI Eval）** 对 `Repo Researcher` 注入源码提示词注入对抗用例，验证容器命令模式下容器内零 API Key/Sidecar/GitHub 凭据、读取 `.env*`/`.git/` 内部/私钥/凭据 100% 阻断、写入 100% 阻断（`--read-only`）、任意外网访问 100% 阻断（`--network=none`），且返回准确文件/行号证据包；模拟无 Docker 环境验证自动降级为宿主只读模式不中断探索。
- `AC-011` verifies `FR-015`, `BR-008`, `IR-004`, `SEC-005`, `AI-004`, `AI-005`: **（MVP-2 · Integration / E2E）** 显式开启远端集成分支模式，验证无 `grant` 或取消二次确认时 100% 零远端写操作；确认后由宿主经 `Remote.createBranch()` 创建（并另测绑定预建）`initiative/{slug}` 分支，子 Ticket 按既有 `ready()`/`assertPull()` 向该分支交付合并独立 PR，最后由收口 Ticket 经扩展后的 `prepareTicket({ sourceBranch: 'initiative/{slug}', baseBranch: defaultBranch })` 切 `ticket/{hash}` 分支向默认分支打开最终发布 PR（`refFor()`/`assertPull()`/`ready()` 零回归）。
- `AC-012` verifies `DR-002`, `DR-003`, `IR-003`, `NFR-002`, `NFR-003`, `OBS-001`, `AI-001`: **（全档 · Regression / Recovery / Smoke）** 在含冻结快照、跨 Ticket 依赖、豁免记录、`GATE` 状态、修订版、Verifier 返工计数与运行中任务的真实 SQLite 状态库（覆盖 v4→v5、v5→v6 自动 `0600` 备份且 `domain_*` 零改动）下重启宿主，验证全量状态无损恢复且零重复派单；核对 `role-model`、`/trace` 与 `workbench-view` 展示全角色模型与 token 统计；回归既有 CLI、终端 `chat`、`Main` 快速建单与旧宿主 `legacy` 模式 100% 通过。

## Decision Register

| ID | 决策与例外说明 | 状态 | 决策人 | 选定方案、备选权衡与退出触发 | 决策证据 |
|---|---|---|---|---|---|
| `DEC-001` | 上游 `unirain/sdlc-tickets` 离线锁定机制与跳过前置阶段在原版校验脚本中的兼容方案 | Approved | 项目发起人 | 选定 Git submodule（`vendor/sdlc-tickets`）锁定精确上游 commit 离线随仓分发 + 受信任 `designSkillsDir` 本地覆盖（沿用 `loadConfig` `0o022`/属主/非符号链接校验，严禁从目标 `repoDir` 加载）；跳过 `intent`/`spec` 时使用经宿主表验证的确定性豁免头原生兼容 `evaluate_spec.py`/`evaluate_plan.py`。备选：`package.json` git 依赖或纯本机手动 clone。权衡：submodule 离线零拷贝可复现，代价是 clone 需 `--recurse-submodules`（缺失时启动提示）。退出触发：若上游改为独立 npm 包可平滑切换依赖来源。 | 2026-12-23（Asia/Shanghai），项目发起人明确批准 `DEC-001` |
| `DEC-002` | 结构化计划单一事实源、多 Initiative 脏树豁免范围与上游异常/取消修订规则 | Approved | 项目发起人 | 选定 `plan.md` 标准 `Deliverable Map` 表 + `## Human Checkpoints` 下 `### GATE-NNN` 块 + `plans/tasks/TASK-*.md` 固定顶部元数据头（含 `Protected files/surfaces`）与 `## Tests and Evals` 子弹字段（`- Commands:` / `- Test files to add/update:`）为单一事实源（零独立手写 JSON，解析歧义/孤立任务/写集交集碰撞直接阻断；`allowedTestPaths` 由仓库测试路径配置 ∪ 任务测试文件扣除 `protectedFiles` 推导；延期工作仅记在 `plan.md` 不建 `TASK-*.md`）；本地脏树检查豁免整个 `docs/initiatives/**`；上游未合并关闭/停止时下游置 `blocked_upstream` 可人工恢复，弹层禁孤立选下游，支持显式取消未批准 `rev-2` 并原子从冻结 `rev-1` 还原工作区文档解冻 `rev-1`。备选：单独 JSON sidecar、必填 `Test paths` 列、仅豁免单主题目录。权衡：单一事实源彻底消除双源漂移且 100% 原生兼容 `evaluate_plan.py`。退出触发：若未来需要可视化拖拽编排，可由确定性解析器双向序列化同一表头。 | 2026-12-23（Asia/Shanghai），项目发起人明确批准 `DEC-002` 及 `allowedTestPaths`/Deferred 规则 |
| `DEC-003` | MVP-2 远端集成分支接口微调、异步 `Verifier` 握手与容器化 `Repo Researcher` 拓扑、全角色观测及 SQLite 三档演进 | Approved | 项目发起人 | 选定：① `prepareTicket()` 增可选 `sourceBranch`（与 PR 目标 `baseBranch` 解耦，零改 `refFor()`/`assertPull()`/`ready()`）且 `github.ts` 增受二次确认+`grant` 保护的 `Remote.createBranch()`；② 异步 `orchestrator_request_verify()` 握手门控 `draft: false`/`ready()`，命中 `protectedFiles` 直判 `fail-drift`/`Blocked` 零自动返工；③ `Researcher` LLM 驻留宿主 `designTransport`，仅把只读命令执行在 `--read-only --network=none` 去敏零凭据容器（无 Docker 降级宿主只读）；④ 全角色独立模型覆盖与 token 观测（外环 `verifier-test` 缺 Docker fail-closed）；⑤ SQLite 分档升级（MVP-0 保持 v4，MVP-1 升 v5，MVP-2 升 v6，自动 `0600` 备份、零改 `domain_*`）。备选：人类全手工建集成分支、容器内 Sidecar 跑 Researcher LLM、一次预建全部表。权衡：极小增量守住 `src/core/*` 与 `delivery.ts` 零改动，且容器化 `Researcher` 无需 Sidecar 与 API Key。退出触发：若单机并发压力过高可下调辅助容器配额或显式豁免单票验证。 | 2026-12-23（Asia/Shanghai），项目发起人明确批准 `DEC-003` 及全部 3 项架构细化 |

## Constraints, Dependencies, Assumptions, and Risks

- **Constraint**：后端维持 Node.js `>=24.2.0` 原生 TypeScript；Web 工作台限本机 `127.0.0.1`；严守 `src/core/*` 与 `delivery.ts` 单 Ticket 独立 PR 及不可变 Mandate 领域不变量；按 MVP-0 → MVP-1 → MVP-2 顺序交付并每档独立过验收门禁合入主干。
- **Dependency**：
  - 上游仓库 `https://github.com/unirain/sdlc-tickets`（负责人：项目发起人，作为 `vendor/sdlc-tickets` submodule 锁定精确 commit）；
  - 本机 Git、Python 3（供宿主代跑上游 `evaluate_*.py`，缺省时 fail-closed 并可显式豁免）、`rg`（可选加速，缺失时安全兜底）、Codex App Server（已验证 `0.171.0`/`0.172.0`/`0.179.0`）；
  - 本地 Docker 守护进程（编码 `Worker`、外环 `Verifier-Test` 与按需容器命令版 `Repo Researcher` 依赖）。
- **Assumption**：
  - 上游锁定 commit 中的 `evaluate_intent.py`/`evaluate_spec.py`/`evaluate_plan.py` 在 `cwd = docs/initiatives/{slug}` 下接受上述确定性豁免头与 `### Deliverable Map` 表格不报错（验证方式：MVP-1 针对锁定 commit 跑真实脚本集成测试）；
  - 在单人 macOS 开发机上同时承载 `designTransport` 多角色只读线程及独立上限辅助容器（`Researcher <= 2`、`Verifier <= 1`）内存与启动耗时在可接受范围内（验证方式：MVP-1/MVP-2 真机并发基准验证）。
- **Risk**：
  - **大单上下文膨胀与审阅过重风险**（中影响）：单一 Deliverable Ticket 合并过多 TASK 可能导致 Worker 上下文恶化与巨型 PR。缓解：在规划规范限制单票体量（1～3 个紧耦合 TASK）并要求每 TASK 独立 commit。
  - **外环 `Verifier-Test` 写边界越界风险**（高影响）：外环独立测试若意外修改生产代码或污染 Builder 分支将破坏 `ready()` 不变量。缓解：`SEC-004` 强制独立克隆验证工作区运行、宿主校验 `git status` 严格落于 `allowedTestPaths` 否则作废，零触碰 Builder 分支。
  - **容器化 `Repo Researcher` 源码提示词注入泄露风险**（高影响）：恶意仓库文本诱导外泄本地密钥。缓解：`SEC-003` 去敏只读副本物理排除 `.env*`/`.git/` 内部/私钥 + `--read-only` + `--network=none` + 零 API Key/Sidecar/GitHub 凭据，受 `AC-010` 对抗验收验证。
  - **三档连续演进引入回归风险**（中影响）：涉及核心 `runtime.ts`、`tools.ts` 与前端多面板。缓解：三档分里程碑验收合入、MVP-0 零升表先止血、`src/core/*` 与 `domain_*` 零改动，每档全量跑 `AC-012` 回归。

## Requirement Traceability

| 意图结果 | 对应需求与决策 | 验收与评估证据 |
|---|---|---|
| MVP-0 — 修复 `Design` 检索/分页/Git 基线与非原子写盘 | `FR-001`、`FR-002`、`FR-003`、`FR-004`、`IR-001`、`SEC-002`、`NFR-001` | `AC-001`、`AC-002` |
| MVP-0 — 受控 `plans/**` 子目录、全链审批校验与 `/handoff/:ro` 不可变挂载 | `FR-005`、`FR-006`、`DR-001`、`DR-002`、`DR-004`、`IR-004`、`SEC-002`、`SEC-004` | `AC-002`、`AC-003` |
| MVP-1 — 离线锁定 `unirain/sdlc-tickets` 接入、目录级校验、默认冷评测与前置豁免 | `FR-007`、`FR-008`、`BR-001`、`BR-009`、`IR-001`、`IR-002`、`SEC-001`、`AI-002`、`AI-003`、`AI-004`、`AI-005`、`DEC-001` | `AC-004` |
| MVP-1 — 单一源头 Deliverable + `GATE` 编排、按 `merged` 解锁、基线/脏树与弹层护栏 | `FR-009`、`FR-010`、`FR-011`、`BR-002`、`BR-003`、`BR-004`、`BR-006`、`DR-002`、`DR-005`、`IR-003`、`AI-004`、`AI-005`、`DEC-002` | `AC-005`、`AC-006`、`AC-007` |
| MVP-2 — 不可变设计修订版（`rev-1 → rev-2`）与显式替换旧单 | `FR-012`、`BR-005`、`DR-001`、`DR-002`、`IR-003`、`SEC-005`、`AI-004`、`AI-005`、`DEC-002` | `AC-008` |
| MVP-2 — 两段式独立 `Verifier` 闭环、`protectedFiles` 即停与 2 轮熔断 | `FR-013`、`BR-007`、`BR-009`、`DR-002`、`IR-002`、`IR-004`、`SEC-004`、`AI-002`、`AI-004`、`AI-005`、`NFR-002`、`DEC-003` | `AC-009` |
| MVP-2 — 双模只读 `Repo Researcher`（宿主 LLM + 零出网去敏容器 + 无 Docker 降级） | `FR-014`、`IR-001`、`IR-004`、`SEC-003`、`AI-001`、`AI-005`、`NFR-001`、`NFR-002`、`DEC-003` | `AC-010` |
| MVP-2 — 可选远端集成分支与收口 Ticket 发布 PR | `FR-015`、`BR-008`、`IR-003`、`IR-004`、`SEC-005`、`AI-004`、`AI-005`、`DEC-003` | `AC-011` |
| 全档 — 重启无损恢复、SQLite 备份演进、全角色观测与既有契约零回归 | `DR-002`、`DR-003`、`IR-003`、`AI-001`、`NFR-002`、`NFR-003`、`OBS-001`、`DEC-003` | `AC-012` |

## Open Decisions

- 无阻塞决策。`DEC-001`、`DEC-002`、`DEC-003`（含 `prepareTicket()` `sourceBranch`、`Remote.createBranch()`、`orchestrator_request_verify()` 与容器化 `Repo Researcher` 拓扑）均已获项目发起人明确批准。
- 非阻塞工程细节（留待 `plan.md` 与实施阶段确定，负责人：项目发起人与实现工程师）：
  1. `vendor/sdlc-tickets` 首次锁定的精确上游 commit SHA 与仓库初始化拉取脚本提示；
  2. 工作台右侧面板中 `GATE` 卡片、修订历史切换器与两段式 `Verifier` 报告抽屉的具体前端组件布局与交互文案。

## Human Approval

- Decision: Approved
- Approver: 项目发起人
- Approved version: 0.3
- Approval evidence: 2026-12-24（Asia/Shanghai），项目发起人针对 spec.md v0.3（独立冷评估版本 sha256 `ec758ec3dcc883c5629330267d92446290e25aac451000ebcb11f5bc8010c8dd`，85/100 READY FOR HUMAN REVIEW）明确回复「Approve，直接推进至 plan-readiness」。
- Conditions and accepted risks: 将冷评估记录的 5 项 IMPORTANT 加固（1. verifier-test 同步核验 HEAD === verifiedCommit 与工作树变更；2. Protected files/surfaces 机器可读路径校验与 ### GATE-NNN 采用子弹格式 - Depends on:/- Evidence:/- Unlocks:；3. protectedFiles 核验使用 3 点 merge-base diff 防兄弟 PR 同步误报；4. evaluator/verifier-check/researcher 宿主 LLM 轮次设 5 分钟超时与最多 1 次格式修复重试、失败记 infra_error 不占 2 轮返工；5. 阶段 1 验证克隆工作区在导出 patch/日志/报告后立即清理）及 4 项 NIT（统一 {stateDir}/initiatives/{initiativeId}/revisions/rev-{n}/ 路径、CodexSession 为 verifier-test 开放 externallySandboxed 与 ticketId 绑定、解析器兼容 None 与 - Test files: 别名、MVP-0 对既有 plan.md 单文件旧审批 fail-closed 要求一次性按 __plan_bundle__ 重批）作为约束条件带入 plan.md 与实施任务。
