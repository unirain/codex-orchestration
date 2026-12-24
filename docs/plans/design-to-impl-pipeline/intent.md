# Intent: Design-to-Impl 全链路 SDLC 协作管线（MVP-0 / MVP-1 / MVP-2）

Type: Feature
Status: APPROVED — READY FOR SPEC
Owner: 项目发起人
Parent: codex-orchestration（个人持续开发 Agent 与 Local Web 工作台）
Last updated: 2026-12-23

## Context and Evidence

当前 `codex-orchestration` 已完成 Local Web 工作台 Phase A 与 Phase B，具备单入口 `Main` 路由、零 Shell `Design` 探索会话、受控文档目录 `docs/initiatives/{slug}/`、文档审批与 `Worker` 隔离容器执行基础。但在面向真实仓库的代码审计与临时 Git/Host 实测（基线提交 `073a9af910d561b2c614202ba601a547983a9520`）中，暴露出 `Design` 探索与 `Impl` 实施衔接上的五类结构性断点：

1. **探索读能力存在静默失真与盲区**：当前文件列出与搜索不遵循 `.gitignore`（未排除 `node_modules/` 等依赖目录），扫描达到上限后搜索接口丢失截断标记，在仓库根目录搜索已存在符号 `useWorkbenchStore` 会错误返回 0 条且 `truncated=false`；大文件按行分页读取前先截断前 64 KiB，导致读取 3109 行的 `src/host/runtime.ts` 后半段返回空内容；同时 `Design` 完全缺乏 Git 基线、提交历史与工作区脏状态认知。
2. **`Design` 运行时缺乏上游方法论与校验支撑**：`Design` 仅依赖一段固定系统指令，没有接入 `https://github.com/unirain/sdlc-tickets` 中既有的 `intent-readiness`、`spec-readiness`、`plan-readiness`、`readiness-eval` 规范与确定性校验脚本；且当前受控目录禁止子目录，导致上游 `plan-readiness` 的 `plans/tasks/*.md` 与目录级校验器无法原生工作。
3. **计划解析启发式不可靠且丢失门禁**：实测 `docs/features/web-workbench/plan.md` 时，现有启发式解析器默认全选 12 项任务，忽略了子任务文件中 11 项 `BLOCKED` 状态及人工 `GATE`；实测 `docs/project/plan.md` 时，甚至将 `TASK-002` 的依赖列 `TASK-001` 误解析为任务范围（`scope`）。
4. **交接上下文断层与审批/基线漂移**：修改已批准的 `spec.md` 后，尽管 `spec.md` 已变 `stale`，只要 `plan.md` 仍为 `valid` 依然允许派单；`Worker` 基于远端默认分支准备隔离工作区，既可能与 `Design` 所见本地基线不一致，又无法访问本地未提交的 `docs/initiatives/{slug}/` 批准文档，开工时仅拿到两行标题与范围摘要。
5. **实施期粒度和修订回流与既有领域不变量冲突**：既有 `ready()` 与 `assertPull()` 强制每张开放 Ticket 拥有独立非草稿 PR、独立分支与提交测试验证；且当前在 `executing` 阶段尝试向 `spec` 回写文档时，会先覆写磁盘文件再因非法阶段转换抛错，导致无回执脏写。

这些问题使复杂需求无法可靠地从「想法探索与规格设计」平滑交接到「多阶段可控编码、验证与合入」。

## User Need and Affected Roles

- **项目发起人（唯一本地开发者与最终决策人）**：希望在单个本机工作台入口中，对中大型需求获得高质量的代码认知、结构化设计访谈、客观冷上下文评审、可审计的审批门禁、清晰的多交付单元分波次实施以及安全的变更修订回流，而无需手工复制粘贴上下文、手动拼凑任务依赖或冒着静默越权的风险放任 Agent 编码。
- **前台路由器（`Main` 角色）**：继续保持零源码读取与单入口分流职责，清晰区分轻问答、主题探索与快速直建编码单，不受 `Design` 能力增强影响。
- **设计主脑（`Design` 角色）**：需要准确完整的仓库只读认知与直接复用上游 `unirain/sdlc-tickets` 方法论的能力，在可控阶段门禁内产出经验证的设计与计划文档，并可在大仓复杂调研时按需委派只读调研代理。
- **只读调研代理（`Repo Researcher` 角色）**：短生命周期、零写权限的聚焦调研辅助角色，负责在大仓跨模块探索时检索并提炼带文件路径与行号引用的事实证据包交回 `Design`，避免原始源码塞爆主设计线程上下文。
- **宿主确定性编排器（Host 进程代码）**：承担受信任的校验脚本执行、不可变交接快照冻结、跨 Ticket 依赖与人工 `GATE` 调度、基线漂移拦截、修订版管理与验证返工计数，不依赖大模型充当项目经理。
- **编码执行器（`Worker` 角色）**：在隔离容器内直接读取已批准的完整只读上下文快照与上游交付报告，在不可变 Mandate 与清晰写边界内按步骤完成交付单元、产出可合并 PR 并响应验证返工反馈。
- **独立冷上下文评估器（`Readiness Evaluator` 角色）**：严格只读、与设计对话隔离的冷上下文评估角色，在人类审批 `intent.md`、`spec.md`、`plan.md` 前独立核验文档质量与代码事实声明，消除作者自评偏见。
- **独立验证器（`Verifier` 角色）**：在派生 Ticket 交付前执行两段独立校验——先由外环测试阶段在独立验证工作区以受控只写测试边界执行黑盒/集成/回归测试（绝不直接改写 Builder 的 Ticket 工作区或分支提交），再由纯只读冷上下文实现漂移审校（`implementation-check`）核对代码与测试证据是否忠实于已批准设计。

## Current State

- 用户可以在 Web 工作台发起 Initiative，与 `Design` 讨论并在 `docs/initiatives/{slug}/` 平铺写入 Markdown，批准 `plan.md` 后由启发式解析一次性派生 1～N 张彼此孤立的 `Worker` Ticket。
- **不足之处**：
  - `Design` 检索漏报、大文件截断失真、无 Git 认知，导致设计易脱离代码真相；
  - 缺少与上游 `unirain/sdlc-tickets` 的直接衔接及独立冷评测，文档质量与结构依赖模型临场发挥；
  - 派单不检查上游 `intent`/`spec` 是否过期，不校验设计基线与本地/远端基线漂移，且 `Worker` 看不到批准文档正文；
  - 所有派生任务无视依赖与人工 `GATE` 一次性全派发，且粗暴按细粒度 TASK 建单会与“单 Ticket = 单独立可合并 PR”的领域交付模型冲突；
  - 实施期发现设计缺陷时无合法安全的修订回流路径，甚至存在写盘后再报错的脏写缺陷。

## Desired Outcome

建成一条端到端可控、可审计、可分阶段验收的 **Design-to-Impl 全链路 SDLC 协作管线**，覆盖 **MVP-0 → MVP-1 → MVP-2** 三档演进目标：

1. **可信的探索与交接底座（MVP-0）**：`Design` 对仓库文件、搜索截断状态、大文件分页和 Git 基线具备真实无失真的只读认知；阶段写入满足原子校验不脏写；受控目录支持层级子文档；审批派单强制核验全链新鲜度并向隔离 `Worker` 冻结投递只读完整交接包，终结盲写。
2. **原生方法论驱动与交付单元编排（MVP-1）**：直接以受信任方式离线锁定引用上游 `https://github.com/unirain/sdlc-tickets` 作为唯一事实源（零裁剪副本），让 `Design` 完整获得分阶段规范、目录级结构校验与默认必经（可显式豁免）的独立冷上下文 `readiness-eval`；以结构化交付计划取代模糊启发式，按「1 Ticket = 1 可独立验证与合并的 PR 交付单元」分单（多个紧耦合 TASK 共用单 Ticket/工作区），由宿主代码按前序 PR 实际合并与人工 `GATE` 批准有序解锁下游 Ticket，并把上游交付摘要自动透传给下游。
3. **修订回流、独立验证与深度调研闭环（MVP-2）**：支持实施期不可变设计修订版（修订起草期冻结旧版下游自动解锁，新版重评重批后仅重排未派发任务，既有 Ticket 保持不可变快照并支持人工显式替换与已有改动参考）；默认在派生 Ticket 提正式 PR/`ready()` 前引入两段式独立 Verifier 闭环（独立验证工作区只写测试的外环测试 + 纯只读实现漂移检查，支持人工豁免，缺陷有限自动返工、设计漂移立即升级人类）；提供支持宿主只读与按需零出网只读容器模式且可优雅降级的 `Repo Researcher`；并为无法拆分直接合入主干的破坏性跨模块重构提供受控远端集成分支交付模式。

## Expected Behavior

1. **阶段门禁、豁免与默认冷上下文评审**：
   - 新建 Initiative 默认遵循 `discovery → intent → spec → plan` 逐段推进与审批门禁，任一已批准上游文档变更都会使下游派单阻断直到重新评估与批准；
   - 每份 `intent.md`、`spec.md`、`plan.md` 提交人工审批前，**默认必须先通过**上游确定性结构校验与独立干净冷上下文 `readiness-eval`；
   - 面对轻量或中等需求，发起人可在工作台显式跳过前置阶段（如跳过 `intent` 或 `spec` 直接进入 `plan`）或显式豁免某次冷上下文 `readiness-eval`，系统必须记录豁免人、豁免范围与理由；被显式豁免的前置阶段须作为已记录前置条件传入 `plan` 结构校验与 `readiness-eval`，不得静默绕过或伪造上游批准。
2. **上游 `sdlc-tickets` 方法论与按需只读调研**：
   - `Design` 按当前所处阶段受控读取离线锁定的上游 `sdlc-tickets` 对应规范、模板与评分细则，保存文档后由宿主代跑上游目录级确定性结构校验并即时返回问题；若运行环境缺失 `python3`，结构校验须明确失败阻断（fail-closed）并提示缺省原因，仅在发起人显式确认豁免并留痕后方可继续；
   - 在 MVP-2 中，当 `Design` 面临大仓跨模块调研需求时，可触发短生命周期 `Repo Researcher` 执行聚焦代码检索并仅返回带文件/行号引用的事实证据包；`Repo Researcher` 支持宿主只读与按需只读容器两种模式，本机未运行 Docker 时自动降级为宿主只读模式且不中断设计对话。
3. **结构化审批、范围收敛与基线核验**：
   - `plan` 审批向发起人展示与 `plan.md` 及 `plans/tasks/*.md` 单一事实源一致的结构化交付图谱（Deliverable Ticket 分组、包含的 TASK 步骤、跨 Ticket 依赖、人工 `GATE`、写边界、受保护面与验证要求），并绑定人审确认载荷；
   - 派单确认时允许发起人勾选子集或收窄范围（作为显式人类覆盖记入冻结交接包），但阻止在确认弹层中静默扩大写边界、移除保护文件或跳过 `GATE`；
   - 启动每张 Ticket 前核验远端目标基线与本地工作区状态：若本地 `repoDir` 存在未推送提交或对 `docs/initiatives/{slug}/` 之外源码文件的未提交改动，阻断派单并提示同步（`docs/initiatives/{slug}/` 目录内的未提交设计文档显式豁免不触发脏树阻断）；若远端基线与设计基线一致或仅包含前序已合并 Ticket 的预期推进则放行；若远端外部提交未触碰本票写集与受保护面则记录漂移摘要放行；若触碰本票写集或受保护面则在启动前硬阻断并交由发起人裁决。
4. **交付单元执行、解锁与两段式独立验证**：
   - 仅当交付单元的全部前置 Ticket 已实际合并且关联人工 `GATE` 已获批准时，宿主才创建并启动该 Ticket，并将其冻结快照与上游执行报告以只读方式挂载给隔离 `Worker`；
   - 同一 Ticket 内包含多个有序 TASK 时，由同一 `Worker` 在同一工作区内按步提交并交付单个完整可合并 PR；并行兄弟 PR 合并导致其他开放 PR 落后基线时，系统显性提示建议同步重验；
   - 在 MVP-2 中，派生 Ticket 在通过验证进入非草稿 PR / `ready()` 交付前默认须通过独立 `Verifier`（发起人可显式豁免并留痕）：
     - 先在独立验证工作区运行外环测试（受控仅限写测试文件，绝不直接修改 Builder 的 Ticket 工作区或分支提交）；若发现缺测或缺陷，将结构化 `fail-rework` 反馈投递给原 Builder Worker 在其 Mandate 内修复补测，最多自动返工 2 轮，超过 2 轮熔断暂停升级人类；**人工主动暂停始终优先于自动返工**；
     - 外环测试通过后进入纯只读冷上下文 `implementation-check`，核对实际 Diff、测试证据与受保护文件是否忠实于已批准设计；若判定 `fail-drift`（实现偏离设计或发现原设计不可行），立即停止自动返工并升级人类裁决；通过后放行正式 PR / `ready()` 进入人工审阅合并。
5. **不可变修订回流与显式替换**：
   - 实施中需修改设计时，发起人创建新的设计修订版（如 `rev-2`）；在 `rev-2` 起草与评估期间，宿主**冻结 `rev-1` 尚未派发下游计划项的自动解锁**，避免在待废止修订下继续派发新单；同时原 `rev-1` 冻结快照与所有已创建 Ticket（含运行中与已暂停）保持完全不可变；
   - `rev-2` 经重评重批后自动更新尚未派发的后续计划项；对受影响的已建单 Ticket，工作台高亮提示并由发起人显式决定放行完成或执行「替换建新单」——替换操作沿用既有人工 `stop` 语义终止旧单（记录替代关联、保留旧单分支/提交与审计记录，任何已打开的 GitHub PR 留待发起人自行关闭，不触发未经确认的远端写操作），再以 `rev-2` 新 Mandate 建新单，并可选择将旧单已有改动导出为新单只读参考。
6. **可选远端集成分支交付模式（MVP-2）**：
   - 仅当某跨模块破坏性重构无法安全拆分为直接合入默认分支的独立 PR 时，发起人可在工作台显式启用远端集成分支模式；
   - 远端集成分支的创建由发起人二次确认后经宿主在仓库有效 `grant` 授权下代建（或直接绑定发起人预建的远端分支）；各子 Ticket 将该远端分支作为目标 `baseBranch` 并沿用既有单票独立 PR 规则验证与合入；全部子 Ticket 合并且整体验证通过后，由一张显式收口 Ticket（按既有 Mandate 与 `ready()` 规则）创建从集成分支到默认分支的最终发布 PR，最终合并仍由发起人执行。

## Key Scenarios

- Primary: 发起人在工作台开启多阶段特性主题，先借助修复后的只读检索与 Git 基线完成代码调研，再按上游 `sdlc-tickets` 规范依次完成 `intent.md`、`spec.md`、`plan.md` 与 `plans/tasks/*.md`（含 2 个人工 `GATE` 与 4 个 Deliverable Ticket）；每阶段经目录级结构校验与默认独立冷评测后由发起人批准；派单冻结 `rev-1` 交接包并仅先启动无前置的 `D1`（内含紧耦合的 `TASK-001` 与 `TASK-002`），`D1` 通过独立 Verifier 交付 PR 合并且发起人批准 `GATE-001` 后自动并行解锁写集无冲突的 `D2` 与 `D3`，二者均合并后解锁 `D4` 跑完端到端验收并交付 PR，经 Verifier 通过与 `GATE-002` 批准后主题完成。
- Edge: 发起人在某中等需求中于工作台显式跳过 `intent` 与 `spec`（或显式豁免某次 `readiness-eval` / `Verifier`），系统留存完整豁免审计记录后推进，并将跳过前置阶段作为已记录条件传给下游评估；在派单弹层中取消勾选某一交付单元并收窄另一单元范围，系统记录人类收窄覆盖而不破坏原文档哈希，但尝试在弹层扩写边界或绕过 `GATE` 时明确阻断；当本机未运行 Docker 时，`Repo Researcher` 自动降级为宿主只读模式且不阻塞探索。
- Failure/recovery: （1）`D2` 实施中途发现既定协议不可行触发阻塞或 Verifier 判定 `fail-drift`，自动返工立即停止，发起人开启 `rev-2` 修订设计（期间自动冻结 `rev-1` 待解锁下游项）并重评重批，运行中的无关单保持 `rev-1` 不变、未派发的 `D4` 自动切换至 `rev-2`、`D2` 由发起人显式替换建新单（沿用 `stop` 语义、保留旧分支及既有远端 PR 交人关闭、可选导出旧改动参考）；（2）在 `D2` 启动前远端主干外部提交修改了 `D2` 写集文件或本地存在未提交源码改动，宿主在启动前拦截并提示裁决；（3）`Design` 在非可写阶段发起带非法阶段跳转的写文档操作，系统先拒绝状态流转且磁盘文档零变化；（4）外环测试触发缺陷返工期间发起人手动暂停该 Ticket，系统立即尊重人工暂停不继续自动返工；（5）宿主重启后，冻结快照、跨 Ticket 依赖、豁免记录、`GATE` 审批、修订版关系与 Verifier 返工计数均完整恢复不重派。

## Scope

本特性统一立项、按 **MVP-0 → MVP-1 → MVP-2** 三档顺序分阶段交付并各自通过独立验收门禁合入主干：

- **MVP-0（探索读能力修复与不可变交接底座）**：
  - 修复 `Design` 仓库文件列出与搜索的 `.gitignore` 过滤、截断标记透传与大文件真行分页；
  - 为 `Design` 补齐只读 Git 基线认知（HEAD、工作区脏状态、近期提交历史）；
  - 修复 `Design` 写文档与阶段流转的非原子脏写缺陷；
  - 受控目录 `docs/initiatives/{slug}/` 放开安全的相对子目录支持（支撑 `plans/**/*.md`）并补齐上游审批链全链新鲜度校验；
  - 派单时冻结完整审批上下文（文档链、基线提交、评估元数据、最终确认 Mandate）至宿主私有目录并以只读方式挂载供隔离 `Worker` 读取。
- **MVP-1（原生 `unirain/sdlc-tickets` 接入与交付单元/人工门禁编排）**：
  - 受信任离线锁定引入上游 `https://github.com/unirain/sdlc-tickets`（支持受信任本地覆盖目录），提供 `Design` 按阶段受控读取上游规范/模板、宿主代跑上游目录级确定性结构校验（缺 `python3` 时 fail-closed 并支持显式豁免）与默认必经（可显式豁免）的独立冷上下文 `readiness-eval`；
  - 支持默认严格逐段门禁与工作台显式跳过前置阶段（含豁免记录并透传给下游校验/评审）；
  - 用单一源头严格结构化解析与人审绑定取代模糊启发式 `extractPlanTasks`，落地「1 Ticket = 1 可独立交付 PR」分单模型（多 TASK 共用单 Ticket/工作区）；
  - 宿主确定性编排跨 Ticket 依赖（严格按前序 PR 实际 `merged` 解锁）、人工 `GATE` 审批节点、派单基线与本地源码脏树检查（豁免 `docs/initiatives/{slug}/`）、弹层收敛/扩权护栏、兄弟 PR 合并落后提醒与上游 Execution Report 透传至下游交接包。
- **MVP-2（设计修订回流、两段式独立验证、只读调研与可选远端集成分支）**：
  - 不可变设计修订版（`rev-1 → rev-2`）管理（修订起草期冻结旧版下游自动解锁）、自动重排未派发项、既有在途/暂停 Ticket 保持原快照及显式「替换建新单」（遵循 `stop` 语义、留旧 PR 由人关闭、可选导出旧改动作为只读参考）；
  - 派生 Ticket 在进入非草稿 PR / `ready()` 前默认执行两段式独立 Verifier 闭环（受保护文件确定性检查 + 独立验证工作区只写测试的外环测试 + 纯只读冷上下文 `implementation-check`，支持人工豁免，缺陷最多 2 轮自动返工且人工暂停优先，设计漂移立即升级人类），运行于独立并发配额不占编码 Worker 3+1 槽位；
  - 独立短生命周期只读 `Repo Researcher`（同时支持宿主只读与按需零出网且排除敏感文件的只读容器模式，无 Docker 时优雅降级，运行于独立并发配额不占 3+1 编码槽位）；
  - 可选远端集成分支交付模式（经人类二次确认在有效 `grant` 下由宿主创建或绑定预建远端分支，子 Ticket 向集成分支提独立 PR，收口 Ticket 按 Mandate 创建合入默认分支的最终发布 PR）。

## Non-Goals and Must Remain Unchanged

- Non-goal: 不在仓库内手工复制或维护一套裁剪分叉版 `sdlc-tickets` 资产。
- Non-goal: 不引入新的 LLM 角色充当项目经理来调度依赖图、合并分支或决定解锁时机。
- Non-goal: 不新增绕过 PR 的“本地无 PR 静默合流结束 Ticket”生命周期，不取消人类对审批门禁、修订替换与 PR 合并的最终控制权。
- Non-goal: 绝不从被编排的目标业务仓库（如目标仓库下的 `.agents/skills/`）加载任何 Skill 或指令，运行时亦不联网拉取上游 Skill。
- Non-goal: 不允许外环测试直接改写 Builder 的 Ticket 工作区或分支提交，不允许替换旧单时未经确认自动关闭远端 PR。
- Non-goal: 不扩展多租户协同、局域网/公网远程访问、嵌入式代码编辑器或全自动无确认 `git push`/合并主干。
- Preserve: `Main` 角色的零源码读取、单入口分流（轻问答、主题探索、明确小需求快速直建 Ticket 跳过 Initiative）与路由隔离边界必须保持不变。
- Preserve: `src/core/*` 核心领域不变量、既有 `domain_*` SQLite 表结构、`ready()` 与 `assertPull()` 的单 Ticket 单独立 PR 归属模型、不可变 Mandate 语义（`docs/features/web-workbench/spec.md` `BR-007` 与 `docs/project/spec.md` `BR-006`）必须保持不变。
- Preserve: 单仓库物理隔离、编码 `Worker` 3+1 容器槽位（辅助验证与调研容器不得挤占该预算）、Docker + Worktree + 出网白名单代理 + 宿主专用 GitHub 账号凭据隔离、全链路脱敏与旧宿主 `legacy` 降级兼容必须保持不变。
- Preserve: 既有轻量终端 `chat` 入口及全部 CLI 子命令的终端输出、管道 JSON 与退出码契约必须保持不变。

## Acceptance

- **MVP-0 验收条件**：
  - 在包含 `node_modules/` 与超 64 KiB 大文件（如本仓库 3109 行的 `src/host/runtime.ts`）的仓库中，`Design` 根目录搜索可准确命中源码符号且在结果被截断时如实返回 `truncated=true`，大文件大行号分页可准确返回尾部内容，且可读取当前 `HEAD`、脏状态与近期提交历史。
  - 在不允许阶段回退的状态下发起带非法阶段参数的写文档调用时，请求被拒绝且目标磁盘文件字节内容与 SHA-256 零变化。
  - 在 `docs/initiatives/{slug}/plans/tasks/` 下写入受控子文档成功，越界路径、符号链接与非 `.md` 文件继续 100% 拦截；修改已批准的 `intent.md` 或 `spec.md` 后，即使 `plan.md` 未改动也必然阻断派单。
  - 派生出的 `Worker` 容器内可通过只读挂载直接读取完整的已批准 `intent.md`/`spec.md`/`plan.md`/任务定义、审批元数据与最终 Mandate，且容器内任何尝试修改该挂载目录的操作均被内核拒绝。
- **MVP-1 验收条件**：
  - 宿主离线锁定引用上游 `unirain/sdlc-tickets` 后（零运行时外网请求），`Design` 可按阶段读取上游规范与模板、触发目录级 `evaluate_*.py` 校验并通过默认必经的独立冷上下文完成 `readiness-eval`（不依赖目标业务仓库提供任何 Skill）；缺少 `python3` 时明确 fail-closed 并可按显式豁免留痕继续。
  - 默认严格模式下未审批上游文档或未过 `readiness-eval` 不可推进；工作台显式跳过前置阶段或豁免评估时留存可查审计记录，且跳过前置阶段的记录能正确透传至下游 `plan` 校验与评审。
  - 以包含 `BLOCKED` 子任务与多个人工 `GATE` 的真实计划（如 `web-workbench` Phase A 结构）实测：结构化图谱准确识别 Deliverable Ticket 分组、写边界与 `GATE`，派单时仅启动无前置的 Deliverable Ticket；其内部多 TASK 在同一工作区产出单个合规 PR；仅在该 PR 实际合并且人类批准关联 `GATE` 后，下游并行 Ticket 才基于新基线自动解锁并收到上游执行报告；在派单弹层中收窄范围可审计放行，尝试扩写边界或绕过 `GATE` 被明确阻断；存在本地未提交源码改动（排除 `docs/initiatives/{slug}/`）或远端冲突漂移时在启动前阻断并提示裁决。
- **MVP-2 验收条件**：
  - 实施期发起设计修订 `rev-2` 时，待解锁的 `rev-1` 下游项立即冻结不再新派；`rev-2` 重评重批后，原 `rev-1` 冻结快照与所有已建单 Ticket（含运行中与已暂停）均保持不可变，未派发任务自动切换到 `rev-2`；对受影响旧单执行显式替换后，旧单按 `stop` 语义留痕终止、分支保留且既有远端 PR 不被自动关闭，新单以 `rev-2` Mandate 启动并可访问旧单导出改动参考。
  - 派生 Ticket 在进入非草稿 PR / `ready()` 前默认触发两段式独立 Verifier：外环测试在独立验证工作区仅限写测试文件且零修改 Builder 工作区/提交；触碰受保护文件被确定性拦截；模拟缺陷触发 `fail-rework` 时最多自动返工 2 轮，第 3 轮前熔断暂停交人，且人工暂停立即抢占阻止自动返工；模拟设计偏离触发 `fail-drift` 时立即停止自动返工并升级人类；人类显式豁免 Verifier 时留存审计后放行；辅助容器不占用 3+1 编码 Worker 槽位。
  - 容器化 `Repo Researcher` 在对抗测试中满足：读取 `.env*`/`.git/` 内部/私钥/凭据文件 100% 阻断、任何写入操作 100% 阻断、任何外网请求（zero-egress）100% 阻断，并可返回带文件/行号引用的精炼证据包；在模拟无 Docker 环境时自动降级为宿主只读模式且探索不中断。
  - 启用可选远端集成分支模式时：经人类二次确认在有效 `grant` 下创建（或绑定预建）远端集成分支，多张依赖子 Ticket 均按既有 `ready()` 与 `assertPull()` 规则向该集成分支交付并合并独立 PR，最终由收口 Ticket 按 Mandate 打开指向默认分支的发布 PR 且等待人类合并。
- **全局回归与分档交付门禁**：MVP-0、MVP-1、MVP-2 每档合入主干前均须独立通过全量既有回归测试与对应档位验收场景，零破坏既有 CLI、`Main` 快速建单与安全隔离基线。

## Constraints and Guardrails

- **权限与人工控制边界（HIL）**：只有本地发起人可批准文档、豁免前置阶段、豁免 `readiness-eval`、通过人工 `GATE`、豁免 `Verifier`、二次确认创建远端集成分支、发起设计修订、显式替换在途 Ticket、确认派单范围及合并/关闭 PR；任何自动流程不得自批、静默扩权、静默更改既有 Mandate 或抢占人工暂停。
- **安全与信任边界**：
  - 上游 `sdlc-tickets` 资产只能来自宿主受信任离线锁定来源或经属主/权限校验的操作者受信任本地配置目录，绝不从目标业务仓库加载，也不在运行时联网拉取；
  - 冻结交接快照存放在宿主私有状态目录并以只读方式挂载给 `Worker`，与目标仓库中可变草稿目录物理隔离；
  - 容器化 `Repo Researcher` 须完全继承父规格 `docs/features/web-workbench/spec.md`（`DEC-002`、`SEC-003`、`AI-004`）安全护栏：基于排除 `.git/` 内部、`.env` / `.env.*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*` 的干净只读快照运行，强制零写权限与完全零出网（zero-egress）；
  - `Verifier` 严格隔离为「独立验证工作区只写测试的外环测试（零触碰 Builder 工作区）」+「纯只读冷上下文 `implementation-check`」；
  - `Design`、冷评测器、`Repo Researcher` 与 `Verifier` 均不得持有 GitHub 写凭据，所有输出延续全链路密钥脱敏。
- **资源与槽位边界**：`Repo Researcher` 与外环 `Verifier` 所需辅助容器须拥有独立并发上限，绝不占用编码 `Worker` 既有的 3+1 容器槽位预算。
- **数据完整性、审计留痕与保留策略**：所有文档审批、阶段与评估豁免、弹层收窄覆盖、基线漂移确认、`GATE` 批准、评估/验证报告、修订版切换与 Ticket 替换关系均须持久化留痕并与 SHA-256 哈希绑定；冻结交接快照、历史修订归档与本地评估/验证报告在主题归档或工单结束后继续保留以支撑审计回溯，仅允许发起人显式手动清理，不得自动静默删除。
- **兼容性与运行前提**：后端继续基于 Node.js 原生 TypeScript 运行；SQLite 升级须沿用自动备份且不改动任何既有 `domain_*` 表结构；三档交付必须保持每一档独立可用、可回退。
- **主要风险与失效后果**：
  - *双源计划漂移风险*：若人类审阅文档与机器执行图谱分离维护，可能导致授权范围与实际执行不一致；要求以单一受验文档元数据为源并在审批界面直接绑定渲染结构化图谱。
  - *大单上下文膨胀与并行 PR 基线过时风险*：单 Ticket 合并过多 TASK 会拉低实现质量并增大审阅难度，兄弟 PR 合并后其他开放 PR 的测试基准可能过时；须在规划规范约束单票体量并在兄弟 PR 合并后显性提示重验。
  - *依赖环境缺失风险*：宿主环境缺少 `rg`、`python3` 或 Docker 可能导致部分增强能力不可用；须提供清晰的确定性降级或 fail-closed 提示，不静默返回错误结果。

## Dependencies and Assumptions

- Dependency: 上游仓库 `https://github.com/unirain/sdlc-tickets`（离线锁定引用，提供 `intent-readiness`、`spec-readiness`、`plan-readiness`、`readiness-eval`、`independent-test`、`implementation-check` 规范、模板与标准库 Python 校验脚本）。
- Dependency: 本机 Git、Python 3（供宿主代跑上游校验脚本，缺失时 fail-closed 提示）、`rg`（可选加速，缺失时需有安全等价的遵循 `.gitignore` 兜底）以及既有 Codex App Server 运行时。
- Dependency: 本地 Docker 环境（既有隔离 `Worker` 与 MVP-2 按需只读容器版 `Repo Researcher` 及外环独立测试容器依赖；无 Docker 时 `Repo Researcher` 降级为宿主只读）。
- Assumption: 上游 `unirain/sdlc-tickets` 的 `evaluate_plan.py` 与任务卡模板字段契约在锁定版本内保持稳定，可通过单一源头元数据解析出 Deliverable 分组与 `GATE` 依赖；将在 `spec.md` 与 MVP-1 集成测试中针对锁定版本实测验证。
- Assumption: 绝大多数多阶段特性可拆分为可安全独立合入默认分支的 Deliverable Ticket，远端集成分支仅作为 MVP-2 应对跨模块破坏性重构的可选路径；将在真实多任务演练中验证。
- Assumption: 在单人开发机上运行宿主侧零 Shell 冷上下文评估/验证会话以及独立并发上限的辅助容器，其内存与启动开销在可接受范围内；将在 MVP-1/MVP-2 真机实测验证。

## Open Questions

- 非阻塞（留待 `spec.md` 阶段细化决策，均不改变本意图范围与核心边界）：
  1. 上游 `unirain/sdlc-tickets` 在代码库中的具体离线锁定方式（Git submodule、构建时锁定依赖或随包内置锁定副本）以及受信任本地覆盖配置的具体配置结构与权限校验细则；
  2. Deliverable Ticket 与人工 `GATE` 在上游 `plan.md` / `plans/tasks/*.md` 中的精确声明语法与冲突校验细则；
  3. SQLite 增量宿主表的版本升级节奏（MVP-0 / MVP-1 / MVP-2 是否分档平滑升级）及旧宿主 `legacy` 兼容字段；
  4. MVP-2 两段式 `Verifier`（外环独立测试容器与只读 `implementation-check`）的具体并发上限、验证工作区准备与清理策略及工作台交互展示。

## Human Approval

- Decision: Approved
- Approver: 项目发起人
- Approval evidence: 2026-12-23（Asia/Shanghai），项目发起人针对 intent.md（独立冷评估版本 sha256 `9bf94312d209f46cb0332e15a05015fd869414b7e61ba97d49e74eacefd6919f`，91/100 READY FOR HUMAN APPROVAL）明确回复「Approve」。
- Conditions or accepted risks: 将第 2 轮独立评估记录的 5 项 IMPORTANT 边界（重启恢复与并行兄弟 PR 落后验收、多 Initiative 并发脏树豁免范围、上游未合并关闭或停止/弹层依赖完整性/取消 rev-2 解冻规则、上游 evaluate_plan.py 下前置跳过元数据表达、远端集成分支收口 Ticket 与 assertPull()/prepareTicket() 对齐）及 2 项 NIT（新角色模型与 token 可见性、外环 Verifier 缺 Docker 时 fail-closed）全部带入 spec.md 明确收敛。
