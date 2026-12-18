# Specification: Local Web 个人开发工作台（实时执行、Diff 审阅与全生命周期协作）

Type: Feature
Status: APPROVED — READY FOR PLAN
Version: 0.1
Owner: 项目发起人
Intent: [已批准意图](intent.md)（2026-12-18 批准）
Parent specification: [项目规格 v0.46](../../project/spec.md) · [终端对话改进规格 v0.3](../../improvements/terminal-chat/spec.md)
Last updated: 2026-12-18

## Intent Traceability

- **已批准核心结果**：将个人持续开发 Agent 的主交互入口升级为面向本机的 **Local Web 工作台（单对话主栏 + 可切换工作面板）**，并在一个统一规格下按「先 Phase A、后 Phase B」顺序交付两段闭环：
  - **Phase A**：多仓库受信任聚合、摘要优先且按需展开的实时过程可见、工单聚焦与本地 Worktree Diff 审阅及批量行级批注打回 Worker 修复闭环、工作台内全套闭环控制与离线重连；
  - **Phase B**：单入口轻问答直接回复、独立主题（Initiative）的轻量探索/规划会话（无容器直接只读本地目标仓库、仅在 `docs/initiatives/{slug}/` 读写 Markdown，禁改源码与自动 Git 写入）、文档面板审阅与严格人工审批门禁后派生关联编码工单。
- **范围与非目标一致**：明确排除独立桌面端打包（Electron/Tauri，但前端通过纯 HTTP/SSE 契约解耦便于后续演进）、局域网/Tailscale/移动端远程访问、多厂商 Coding Agent 适配、通用可编程 Workflow DAG 引擎、嵌入式前端浏览器实时预览、工作台全功能代码编辑器、自动 `git commit`/`push`、跨仓库静默自然语言路由、全量过程日志持久化归档与逐条 shell 命令人工审批。
- **继承替代关系**：经已批准意图与 `DEC-001`/`DEC-003`，本规格正式替代尚未实施的 `docs/features/terminal-workbench/` 全屏 TUI 方案，并吸收其宿主侧活动流、多仓库配置发现与只读变更摘要设计。
- **与父规格无矛盾**：单仓库物理隔离、不可变 Mandate、编码 Worker 容器与凭据隔离、既有轻量 CLI 契约均完整保留；唯一新增架构增量位于本机 Web Gateway 层与宿主侧受限 `design` 角色会话，均通过 `DEC-001`～`DEC-003` 获发起人显式批准。

## Parent Architecture and Inherited Decisions

- **继承父规格基线**（[项目规格 v0.46](../../project/spec.md)）：
  - **单库宿主隔离**：单后台实例严格绑定单个仓库与唯一实例锁（父规格 `FR-010`、`BR-007`、`IR-010`），状态目录与 SQLite 按仓库标识隔离。
  - **领域写边界与持久化**：所有工单领域写操作经 Engine 单事务提交与 Effects 对账（父规格 `DR-002`、`DR-007`）；普通输入路由、Subscription 直通、hand-back 与不可变 Mandate 语义不变（父规格 `FR-001`、`FR-002`、`BR-005`、`BR-006`、`AI-001`～`AI-003`）。
  - **并发、暂停与恢复**：编码 Worker 维持 3 普通槽 + 1 人工追问槽、暂停中断释放槽位与 30 分钟后台测试等待窗口及重启恢复对账（父规格 `FR-007`、`FR-011`～`FR-013`、`NFR-001`～`NFR-004`、`BR-008`、`IR-008`）。
  - **模型、重试与用量**：角色模型仅作用于新建 Session（父规格 `AI-004`、`OBS-002`）、有限瞬态重试（父规格 `AI-005`）、累计 token 展示（父规格 `OBS-004`）、失败片段保留与手动清理（父规格 `DR-003`、`DR-004`、`OBS-003`）。
  - **安全与隔离**：回环 HTTP 与本机私有 Bearer 凭据（父规格 `IR-010`、`SEC-011`）、不受信任源码/测试输出不授予权限（父规格 `SEC-002`）、编码 Worker 独立容器/Worktree/出网白名单及宿主侧专用 GitHub 账号写入授权（父规格 `SEC-001`、`SEC-003`、`SEC-004`、`SEC-006`～`SEC-010`、`SEC-012`、`SEC-013`、`IR-009`）。
- **继承终端对话改进契约**（[terminal-chat v0.3](../../improvements/terminal-chat/spec.md)）：
  - 定向答复携带稳定发送标识、工单、问题标识与动作模式（`continue`/`save`），竞争答复与过期问题保护、人工暂停优先权及幂等对账不变；按客户端视图与仓库隔离的已读游标、旧宿主兼容降级、独立 CLI 终端可读与管道 JSON/退出码契约不变。
- **已核实现状证据（Observed）**：
  - `src/host/server.ts`：单仓库宿主监听 `127.0.0.1:0`，校验 `Host`、空 `Origin` 与 64 位十六进制 Bearer 密钥，命令路由仅接受以小写字母开头、由小写字母与连字符组成的路径，单请求上限 256 KiB，超时 30 秒。
  - `src/codex/main-transport.ts` 与 `src/codex/session.ts`：宿主侧 `openMainTransport` 在私有目录拉起独立 `codex app-server`（校验 `0.171.0`），不注入 GitHub 凭据；`openThread` 对 `main` 角色显式设置 `sandbox: 'read-only'`、关闭全部内置工具（`shell_tool: false`、`unified_exec: false`、`view_image: false`、`goals: false`、`multi_agent: false`、`multi_agent_v2: false`、`image_generation: false`、`code_mode: false`、`web_search: 'disabled'`）并仅注册宿主 `dynamicTools`。
  - `src/codex/session.ts`：`notification()` 当前仅放行 `turn/completed`、`thread/tokenUsage/updated`、`error`，turn 确认前事件存入 `earlyEvents`（超 1024 条抛错）；本机 `codex-cli 0.172.0` 协议存在 `item/started`、`item/completed`、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`turn/diff/updated`、`turn/plan/updated`、`item/reasoning/summaryTextDelta`。
  - `src/host/storage.ts`：当前 SQLite `formatVersion = 3`，`prepareStore` 在版本升级前自动执行 `VACUUM INTO` 生成权限 `0600` 的升级前备份。
  - `src/host/runtime.ts`、`src/host/delivery.ts` 与 `src/host/supervision.ts`：已具备 `localGit` 只读隔离调用与临时索引工作树计算（`Host.tree()`）、统一脱敏函数 `redact()` 与全套既有命令（`chat-view`、`chat-events`、`answer`、`say`、`grant`、`revoke`、`pause`、`resume`、`clear-excerpts`、`role-model`、`show`、`trace`、`track-pr`）。
  - `src/host/tools.ts` 与 `src/codex/tools.ts`：Main 仅有 `orchestrator_read` 与 `orchestrator_route`（无直接回复和主题路由）；`RoleHandlers` 通过 `tool_receipts` 实现按 `threadId + turnId + callId` 的持久化幂等回执。

## Actors, Roles, and Permissions

| 角色 | 前置条件 | 允许的操作与数据访问 | 需要显式确认的操作 | 禁止边界 |
|---|---|---|---|---|
| 项目发起人（唯一本地操作者） | 通过本机命令行启动 Web 工作台并完成浏览器一次性令牌握手 | 浏览全部受信任仓库、对话流、实时活动摘要/脱敏明细、工单 Diff、Initiative 文档与 PR；显式选库发消息、暂存并批量提交 Diff 批注、定向答复、暂停/继续/重试工单、清理失败片段、切角色模型、归档主题、撤销远端授权 | 对当前仓库执行 `grant`（核对完整仓库名与专用 GitHub 账号）；批准 `plan` 并确认待派生编码工单清单（核对每张工单标题与 Mandate 范围） | 跨库静默路由；绕过浏览器同源与会话鉴权；通过批注或答复扩大 Mandate 或隐式解除人工暂停 |
| Local Web 工作台前端（浏览器 SPA） | 已通过同源会话 Cookie 与 CSRF 令牌鉴权 | 渲染多仓库总览、对话流、SSE 实时活动、工单 Diff 与行级批注草稿、Markdown 文档与审批交互；调用 `/api/v1` 同源接口 | 展示 `grant` 二次确认弹层与 `plan` 派生工单范围预览弹层，仅用户确认后提交 | 直接持有任何单库 `instance.json` Bearer 密钥、模型密钥或 GitHub 凭据；未经消毒渲染原生 HTML/脚本；主动触发被动浏览模型调用 |
| Local Web Gateway（本机聚合进程） | 仅绑定 `127.0.0.1`，以当前操作系统用户运行 | 发现并校验受信任多仓库绑定、按需拉起目标仓库后台、用私有 Bearer 代调各单库宿主、向已鉴权浏览器推送 SSE 活动与消息增量 | 无（仅代理用户显式确认后的写请求并校验目标 `repository`） | 监听非回环地址；向浏览器下发单库密钥；放行非法 `Host`/`Origin` 或缺失 CSRF 令牌的写请求；读写仓库源码或各库 SQLite |
| 单库宿主后台（每仓库独立进程） | 持有目标仓库唯一实例锁与受信任绑定配置 | 维护本库 SQLite 领域与 Initiative 元数据、内存 `ActivityFeed`、只读 Worktree Diff 与树指纹、安全执行 Main/Design/Worker 动态工具回调与远端交付 | 每次 `grant` 前重新校验专用 `gh` 账号身份与推送权限；仅在收到已确认派生命令后经 Engine 建单 | 跨仓库读写其他实例状态或目录；向活动流/Diff/文档返回未脱敏凭据；绕过 Engine 审批与授权规则建单 |
| Main 路由器（`main` 角色） | 运行于宿主侧零 Shell Codex App Server，无源码读取工具 | 读取路由上下文（含当前库活跃工单与活跃 Initiative 摘要），调用 `orchestrator_route` 执行 `reply`、`initiative`、`accept`、`attach`、`stop`、`clarify`、`ignore` | 无（自身不得直接修改源码或派生未确认工单） | 直接读取仓库源码、执行 shell/网络访问、直接修改任意文件或绕过用户确认从讨论中自发建单 |
| Initiative 探索会话（`design` 角色） | 绑定唯一 Initiative 与独立 Codex thread，运行于宿主侧零 Shell App Server | 仅通过宿主受控工具只读目标仓库源码/文档（排除敏感路径）、在 `docs/initiatives/{slug}/` 下读写 Markdown、调用 `initiative_reply` 回复并推进非执行阶段 | 文档产出须经用户在工作台显式批准才可触发下游工单派生 | 执行任意 shell/git 命令、访问外网、读取 `.env`/密钥或宿主持有凭据、写入受控目录外的任何文件、自行创建编码工单 |
| 编码执行会话（`worker` 角色） | 运行于专属 Docker 容器与 Ticket Worktree，持有不可变 Mandate | 在原 Mandate 内编辑本工单 Worktree、运行容器内测试、消费批量 Diff 审阅批注、自审并经宿主工具请求推送与 PR | 远端写入受仓库预授权与宿主逐次校验控制（沿用父规格） | 越出本 Ticket Worktree、绕过出网白名单、读取宿主凭据、修改 Mandate 或在暂停态继续执行 |

## Workflows, States, Errors, and Recovery

- **Primary — Phase A（启动工作台 → 多仓库监控 → 实时追踪 → 本地 Diff 批量审阅打回）**：
  1. 发起人执行本机 `web` 命令启动（或复用已运行的）Local Web Gateway；Gateway 校验受信任多仓库配置（`binding.json` 加 `repos/*.json`，或 `--config`/`ORCH_CONFIG`），连接全部已运行单库后台，按需拉起默认选中仓库后台，生成一次性启动令牌并打开本机浏览器完成会话 Cookie 换取。
  2. 发起人在选定仓库的对话主栏提交需求或查看已有工单；Web Gateway 通过 SSE 实时推送 Main 评估、环境准备、Worker 阶段/动作摘要、测试状态、token 消耗与异常告警，主栏保持紧凑，右侧工作面板可按需展开脱敏截断明细。
  3. Worker 产出代码改动后，发起人打开该工单的 Diff 面板逐文件审查，对多处代码行编写批注并暂存为客户端草稿（不触发模型调用）；审阅完毕后点击「提交修改意见」，携带稳定提交标识与审阅基准 `baseTree` 一次性发送给目标仓库宿主。
  4. 宿主校验工单开放态、非暂停态与 `baseTree` 一致性后，将整批批注封装为带文件、行号与代码摘录的结构化定向 Input 投递给该工单 Worker，唤醒单个续接 turn 统一修复并更新 Diff；发起人满意后通过既有流程交付 PR 并关闭浏览器，后台继续运行。
- **Primary — Phase B（单入口轻问答、开放讨论沉淀文档与审批门禁派生执行）**：
  1. 发起人在选定仓库的唯一对话主栏输入消息：
     - **轻问答路径**：如「MongoDB 和 Neo4j 区别」或「现在哪些工单卡住了」，Main 判定无需建单，调用 `orchestrator_route(kind: 'reply')` 直接向对话流输出自然语言回复，结束本轮 Eval（零新建工单、零容器）。
     - **主题探索路径**：如「我们讨论下达人知识图谱」，Main 判定为开放式需求/设计讨论，调用 `orchestrator_route(kind: 'initiative', mode: 'create')`（或续接已有主题 `mode: 'continue'`），宿主在 SQLite 创建/定位 `Initiative` 并调度该主题的独立 `design` 会话。
     - **快速编码路径**：讨论中途发起人插入明确独立的编码请求（如「顺便修一下邮件地址校验 bug」），Main 沿既有 `accept` 走门禁创建独立编码 `Ticket`，与知识图谱主题互不串线。
  2. `design` 会话调用宿主只读工具检视目标本地仓库现有代码与文档，与发起人多轮对话，并将收敛出的 `intent.md`、`spec.md`、`plan.md` 经 `initiative_write_doc` 写入目标仓库 `docs/initiatives/{slug}/`；右侧文档面板实时刷新阶段与 Markdown 内容。
  3. 发起人在文档面板审阅各文档并显式点击批准；当审阅并批准 `plan.md` 时，宿主返回拟派生的 1～N 张编码工单预览清单（标题、目标与 Mandate 范围），发起人勾选或微调范围后点击「确认派生工单」。
  4. 宿主以显式人类请求经 Engine 事务逐张创建独立编码 `Ticket`，记录 `Initiative ↔ Ticket` 双向追溯与审批文档哈希，工单按既有槽位、隔离容器与 Diff/PR 流程推进。
- **Alternate（单仓库模式、文档修改重批、暂停工单批注与旧宿主兼容）**：
  - 仅配置单仓库时，左侧仓库切换区自动收拢并直接聚焦该仓库；选中处于 `stopped` 状态的非默认仓库并显式激活或发消息时，Gateway 按需拉起该仓库后台。
  - 若已批准的 `intent.md`/`spec.md`/`plan.md` 随后被探索会话或人工再次修改导致内容 SHA-256 变化，文档面板立即标记「已变更，需重新批准」，已派生执行中的 Ticket 保持其原不可变 Mandate 不受静默影响。
  - 在 Diff 面板对处于人工主动暂停状态的工单提交批注时，界面明确提示该工单已人工暂停，仅允许选择「保存批注草稿（保持暂停）」或取消，绝不隐式解除暂停；若审阅期间工作区 `baseTree` 已更新，保留全部批注草稿并提示用户「刷新最新 Diff 核对」或「明确附带原基准上下文提交」。
  - 若某一已配置仓库运行旧版单库后台（不支持 `workbench-*` 或 `initiative-*` 命令），Gateway 仅将该仓库标记为 `legacy`，继续提供基础对话与工单状态展示并置灰扩展面板，其余仓库正常使用全部能力。
- **Failure and Recovery（越界拦截、断连隔离、幂等重试与重启恢复）**：
  - `design` 会话试图读取 `.env`/越出 `repoDir` 的符号链接，或试图向 `docs/initiatives/{slug}/` 之外写文件、使用非 `.md` 后缀或覆盖非本主题目录时，宿主硬拦截该工具调用，返回结构化拒绝原因并在异常区记录脱敏审计条目，确保源码与 Git 状态零污染。
  - 任一单库宿主启动失败、进程退出、HTTP 超时或模型报错仅置该仓库为 `error` 并在界面浮现脱敏原因与重连/重试入口，不阻塞其他仓库与 Gateway 自身。
  - Web Gateway 意外退出时，所有单库宿主与 Worker 继续推进；重新执行 `web` 命令即拉起新 Gateway 并无损接回运行中的单库宿主，浏览器内暂存的未提交输入草稿与 Diff 批注草稿保留不丢。
  - 单库宿主重启后，Phase A 内存活动流清空，SQLite 业务历史完好；Phase B 的 `host_initiatives` 与未完成探索 turn 经既有恢复路径对账，已中断的探索 turn 标记为待确认/可续接而不重复执行已完成的文档写入回执。
- **Concurrency and Idempotency**：
  - 多个浏览器标签页或本机终端可同时连接同一组仓库后台；发消息、定向答复、批量 Diff 批注提交与 `plan` 派生工单确认均携带客户端稳定幂等键，网络中断未确认时前端保留草稿并先查对账回执再以原键安全重试，确保至多生效一次。
  - 同一 Initiative 内探索 turn 严格串行，同一仓库最多并行 2 个活跃探索 turn（独立于编码 Worker 3+1 容器槽位）；同一工单的 Diff 批注提交、暂停、恢复、重试与仓库 `grant`/`revoke` 在单库宿主侧串行校验状态后提交。

## Functional Requirements

- `FR-001`: 系统须提供本机 `web` 命令以启动或复用绑定 `127.0.0.1` 的 Local Web Gateway 并在默认浏览器打开工作台；工作台界面须包含左侧导航（多仓库总览及当前仓库下的主题与工单列表）、中部唯一持续对话流（用户消息、Main/系统/探索回复、工单回执与摘要态实时过程）及右侧按需切换工作面板（活动明细、工单聚焦与 Diff 审阅、Initiative 文档与审批）；仅存在单个合法仓库配置时须直接聚焦该仓库，窄视口下侧栏与右侧面板须可折叠且所有功能完整可达。
- `FR-002`: Web Gateway 须支持同时发现、展示并显式切换多个受信任本地仓库配置，在左侧导航聚合显示各仓库连接状态、运行中工单数、活跃主题数、待答问题数与异常数；对未激活且未运行的仓库保持 `stopped` 直到用户显式切换激活或发起操作时按需拉起。
- `FR-003`: 在活跃仓库存在进行中的 Main 评估、探索讨论、环境准备、Worker 执行或测试运行时，工作台须在不等待最终回执的前提下，通过实时流以摘要形态持续展示各主体的当前阶段、关键动作摘要（命令、文件改动、工具调用、测试状态）、耗时与累计 token，并主动显性提示后台异常（`host_faults`）；用户须能按需展开当前或近期会话内存范围内的单条脱敏截断明细并随时折叠。
- `FR-004`: 用户在工单列表选中任意工单时，右侧工作面板须展示其标题、完整标识、生命周期与暂停原因、Mandate 范围、关联 Initiative（若有）、可展开实时活动明细、测试运行摘要与失败片段状态、当前工作区变更文件清单（路径、状态、增删行数）与 Diff 视图，以及关联 PR 编号、状态与可访问链接。
- `FR-005`: 在工单 Diff 视图中，用户须能对多个文件与指定代码行添加、编辑和删除行级审阅批注并暂存为本地草稿（暂存与编辑期间不得触发模型或 Worker 执行）；用户点击「提交修改意见」后，系统须将全部暂存批注连同文件路径、行号范围、代码摘录与审阅基准 `baseTree` 打包为一次结构化反馈投递给该工单 Worker 修改；若提交时工作区 `baseTree` 已发生变化，系统须保留全部草稿并向用户提示变更，允许用户选择「刷新核对最新 Diff」或「附带原基准上下文提交」。
- `FR-006`: 工作台须直接提供面向目标工单与当前仓库的闭环控制并如实反映宿主返回状态：定向答复待答问题（区分「回复并继续」与「仅保存答复」）、暂停工单、继续工单、对符合条件工单执行重试、清理指定工单的失败测试片段、切换当前仓库新建会话的角色模型（`main`/`worker`/`design`），以及对当前仓库执行远端写入授权（`grant`）与撤销（`revoke`）；关闭浏览器标签页后后台持续推进，重新打开后按客户端视图与仓库隔离恢复最新状态与未读回执并支持回看更早历史。
- `FR-007`: Phase B 中，用户在选定仓库的对话主栏输入普通技术问答或进度查询时，Main 须能通过直接回复动作向对话流返回自然语言答复，且不得创建编码 Ticket、不得创建 Initiative、不得启动任何容器；该回复须进入持久对话流以便重连与历史查阅。
- `FR-008`: Phase B 中，用户在对话主栏提出开放式需求探讨或架构设计话题（例如「讨论下达人知识图谱」）时，Main 须能创建新 Initiative 或续接已有对应 Initiative，将消息交给该主题的独立探索会话持续讨论；同时，在同一对话入口中插入明确的独立开发或修复请求时，系统须能沿快速路径经既有门禁创建独立编码 Ticket，确保与探索主题上下文互不污染；归属在多个活跃主题或工单间模糊时，须先向用户澄清而非猜测路由。
- `FR-009`: Phase B 中，Initiative 探索会话须能直接只读当前目标本地仓库的源码与既有文档以支撑基于事实的讨论，并仅可在目标仓库受控目录 `docs/initiatives/{slug}/` 下创建或迭代 Markdown 工程文档（包括但不限于 `intent.md`、`spec.md`、`plan.md`）与更新主题阶段（`discovery`、`intent`、`spec`、`plan`、`awaiting_approval`、`executing`、`completed`、`archived`）；探索会话不得修改受控目录外的任何文件，也不得执行任何 Git 提交或推送操作。
- `FR-010`: Phase B 中，右侧工作面板须能展示选中或活跃 Initiative 的阶段进度、关联工单列表及受控目录下的 Markdown 文档渲染，并提供针对 `intent`/`spec`/`plan` 文档的显式批准操作；当用户批准 `plan` 准备进入编码执行时，面板须展示待派生的 1～N 张编码工单预览清单（含标题与 Mandate 范围，支持勾选及微调），仅在用户最终确认后由宿主经 Engine 事务逐张建单并建立主题、审批记录与工单的双向追溯；用户亦可手动归档主题。
- `FR-011`: 原有轻量终端入口与独立 CLI 子命令（`chat`、`say`、`status`、`show`、`trace`、`reassess`、`track-pr`、`pause`、`resume`、`clear-excerpts`、`role-model`、`grant`、`revoke`、`stop`）须完全保留既有功能、终端可读输出及管道/重定向下的 JSON 输出与退出码契约。

## Business Rules

- `BR-001`: 每次消息发送、定向答复、Diff 批注提交、文档审批、工单控制或仓库远端授权操作均须严格绑定到当前明确选中的目标仓库（或用户从全局提醒显式选中的目标仓库对象），禁止系统基于自然语言内容跨仓库自动路由或静默切库。
- `BR-002`: 在单个仓库内，普通输入始终进入该仓库默认来源 Thread，即使当前仅存在一条待答问题或一个活跃 Initiative 也不得静默改投；定向答复仅对显式选中的有效 Attention 生效，绝不扩大 Mandate，且人工主动暂停优先于答复自动恢复。
- `BR-003`: Web Gateway 启动时须自动连接全部已运行的受信任仓库后台；仅对默认选中仓库以及用户后续显式切换激活或发起操作的未运行仓库按需拉起后台，其余未激活仓库须保持 `stopped`。
- `BR-004`: 批量提交 Diff 行级批注仅对未结束的开放工单有效，且须以结构化定向 Input 投递至该工单原 Mandate 内执行，不得新建 Eval 或扩大 Mandate；当目标工单处于人工主动暂停状态时，仅允许保存批注并保持暂停，禁止隐式解除人工暂停；当目标工单已结束时，须拒绝投递并保留客户端批注草稿。
- `BR-005`: 工作台仅对未结束、最新状态处于 `failed` 或 `blocked`、满足领域 `canRetry` 规则且不处于 `host_recovery` 对账中的工单开放「重试」操作，重试不得改变原 Mandate；切换 `main`/`worker`/`design` 角色模型仅影响当前仓库此后新创建的同角色 Session，既有 Session 保留其原有模型绑定。
- `BR-006`: Initiative 探索会话不占用编码 Worker 的 3+1 容器槽位，单仓库独立限制最多 2 个同时活跃的探索 turn（超出时按先来先服务排队），同一 Initiative 内部严格串行；每个新建 Initiative 须分配唯一受控目录 `docs/initiatives/{slug}/`，拒绝复用或覆盖已被其他主题占用的目录；明确的小需求允许跳过 Initiative 直接快速建单，但从任意 Initiative 派生编码工单均必须经过用户显式审批与清单确认。
- `BR-007`: 经用户确认从 Plan 派生的每张编码 Ticket 均由 Engine 以 `explicit` 强度创建并拥有各自不可变 Mandate，随后独立遵守既有槽位、隔离容器、远端写入预授权、暂停、重启恢复与 PR 生命周期规则；修改已批准文档或归档 Initiative 不得静默修改或终止已在执行中的 Ticket Mandate。
- `BR-008`: 发送普通消息、提交定向答复、批量提交 Diff 批注与确认派生 Plan 工单均须携带客户端稳定幂等键，同键重复提交且载荷一致时返回原回执不重复产生副作用，同键载荷不同则拒绝。

## Data Requirements

- `DR-001`: 实时过程活动条目须仅保存在所属单库宿主进程的内存环形缓冲中，不得持久化写入 SQLite 业务表；按归属实体（`main`、每张活跃/近期 Ticket 及每个活跃/近期 Initiative）分别维护最近 50 条步骤记录，同一 item 的增量输出合并保留至该条目 4 KiB 尾部明细（按 UTF-8 字符边界安全截断并附 `truncated` 标记）；宿主停机或重启后清空内存活动，重连以 SQLite 持久化状态与未读回执为准。
- `DR-002`: 多仓库受信任配置发现须依次读取默认 `~/.config/codex-orchestration/binding.json`（若存在）与同目录 `repos/*.json`（按文件名稳定排序），或 `--config`/`ORCH_CONFIG` 指定文件或目录；按 `repository` 去重，重复声明或权限不合规项须拒绝加载并向工作台发出明确配置告警；各仓库状态目录、SQLite、游标与内存缓冲严格按仓库标识物理隔离。
- `DR-003`: 工单工作区变更与 Diff 须由目标仓库宿主基于该工单受信任 worktree 以隔离环境变量的只读 Git 命令与临时索引实时生成（包含未跟踪文件），不得修改工作区、Git 索引或提交历史；响应须包含当前工作树指纹（`baseTree`）、文件清单（路径、状态、增删统计）及按需加载的有界 Diff（单文件 Diff 上限 64 KiB、单次聚合预览上限 256 KiB，超限时显式标记 `truncated`）；非 Git 准备模式或工作目录缺失时须返回明确状态而非伪造空变更。
- `DR-004`: Diff 批注提交载荷须包含稳定提交标识、目标仓库、目标工单、审阅基准 `baseTree` 与批注数组（每条含文件路径、行号范围、代码摘录与批注正文），提交后在宿主侧持久化幂等回执并作为结构化定向 Input 进入既有工单输入与历史审计；未提交的输入框草稿与 Diff 批注草稿须按「仓库 + 视图/工单」隔离保存在浏览器本地存储（刷新页面或切换仓库/面板不丢失），确认提交成功后清理对应草稿。
- `DR-005`: Phase A 须保持现有 SQLite 数据格式不变（`formatVersion = 3`）；Phase B 仅在单库宿主侧新增增量宿主表（`host_initiatives` 保存主题标识、标题、`slug`、阶段、绑定 Codex thread 与模型选择及时间戳；`host_initiative_approvals` 保存文档路径、内容 SHA-256 哈希、审批人与时间；`host_initiative_tickets` 保存主题与派生工单的双向关联及来源条目；`host_initiative_turns` 保存探索会话调度、幂等键与恢复状态），将 `formatVersion` 升级至 `4` 并由既有 `prepareStore` 在升级前自动执行 `VACUUM INTO` 生成 `0600` 备份；**禁止修改任何 `domain_*` 既有表结构与既有字段语义**。
- `DR-006`: Initiative 工程文档须以 UTF-8 Markdown 存放在目标仓库受控目录 `docs/initiatives/{slug}/` 下（`slug` 仅允许以小写字母或数字开头、由 1～63 位小写字母、数字与连字符组成）；单次文档写入上限为 256 KiB，采用同目录临时文件原子替换；归档 Initiative 仅更新宿主状态元数据，不得自动删除目标仓库中的 Markdown 文档。

## Interfaces and Integrations

- `IR-001`: 单库宿主在保持 `127.0.0.1` 回环、空 `Origin` 拒绝、私有 Bearer 鉴权与全部既有命令向后兼容的前提下，Phase A 须扩展提供如下命令：
  1. `workbench-view`：只读返回仓库元数据、远端写入授权状态、编码槽位与探索并发占用、Main/Worker/Design 累计 token、工单与活跃主题摘要、活跃阶段、最新活动序号及后台异常；
  2. `workbench-activity`：支持 `afterSeq` 增量拉取内存活动摘要及按条目 ID 按需读取单条脱敏截断明细；
  3. `ticket-changes`：只读返回指定工单的 `baseTree`、变更文件清单及按文件路径读取的有界 Diff；
  4. `review-submit`：受校验写命令，接收幂等键、目标仓库与工单、基准 `baseTree`、冲突处理策略（`strict` 或 `force-with-context`）及批注数组，校验工单开放态、人工暂停优先权与 `baseTree` 一致性后投递结构化定向 Input 并返回幂等回执；
  5. `retry`：显式重试命令，严格校验工单未结束、`failed`/`blocked`、`canRetry` 且非 `host_recovery` 状态；
  6. `grant-check`：只读返回绑定仓库全名、专用 GitHub 账号与实时身份及推送权限核验结果。
- `IR-002`: Phase B 在同一单库宿主回环契约上扩展提供如下命令：
  1. `initiatives-list` 与 `initiative-show`：只读返回当前仓库 Initiative 列表、详情、阶段、受控目录下 Markdown 文档列表与内容（受控只读）、审批记录（含当前文档哈希比对是否仍有效）及双向关联工单摘要；
  2. `initiative-message`：接收幂等键、主题标识与用户消息正文，支持在主题面板内直接续接该 Initiative 的讨论；
  3. `initiative-approve`：接收主题标识、文档相对路径与当前已审阅文档 SHA-256 哈希，校验哈希匹配后记录审批；若审批对象为 `plan.md`，同步返回结构化待派生工单预览清单（工单标题、范围摘要、推荐前置顺序）；
  4. `initiative-spawn`：接收幂等键、主题标识、已生效的 `plan` 审批标识及经用户勾选/微调后的工单列表，校验审批仍有效（文档未变动）后由宿主作为显式人类请求经 Engine 事务逐张建单并记录关联；
  5. `initiative-archive`：将指定 Initiative 标记为已归档。
- `IR-003`: Local Web Gateway 须仅在 `127.0.0.1` 提供同源静态前端资源、版本化 JSON API（`/api/v1/...`）与实时推送流（`/api/v1/stream`，基于 SSE）；所有面向仓库的请求须显式携带目标 `repository` 标识，由 Gateway 路由至对应单库宿主私有端点并透传结构化状态；Gateway 与前端之间仅通过纯 HTTP/SSE 契约通信，不得耦合特定浏览器壳特性，为后续桌面端封装保持零改造成本。
- `IR-004`: 宿主须在 Codex App Server 会话适配层（`src/codex/session.ts`）新增独立于同步持久化 `onEvent` 的非持久化 `onActivity` 回调，监听并归一化 `item/started`、`item/completed`、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`turn/diff/updated`、`turn/plan/updated`、`item/reasoning/summaryTextDelta` 及宿主运行生命周期信号（环境准备、恢复对账、动态工具调用、测试启停与重试退避）；活动通知不得进入 `earlyEvents` 1024 条抛错路径，未知事件或 `0.171.0` 缺失字段须安全忽略并平滑降级，不得引起 RPC 断连或阻断领域事务。
- `IR-005`: Phase B 须扩展 Codex 动态工具协议：
  - Main 角色 `orchestrator_route` 在既有动作基础上新增 `reply`（参数 `replyText`，向对话流发直接答复并结束 Eval）与 `initiative`（参数 `mode: 'create' | 'continue'`、`initiativeId`、`title`、`slug`、`reason`，交由宿主创建或路由至目标 Initiative）；
  - 新增 `design` 角色及其 5 个宿主校验动态工具：`initiative_list_files`、`initiative_read_file`、`initiative_search`、`initiative_write_doc` 与 `initiative_reply`，全部复用 `item/tool/call` 与 `tool_receipts` 幂等落账。
- `IR-006`: Web Gateway 须为每个已发现仓库维护独立连接状态机（`stopped`、`starting`、`connected`、`legacy`、`error`）与周期健康探测；单仓库超时、重启、报错或降级不得阻塞其他仓库接口与 SSE 推送；若单库宿主对新增工作台命令返回未识别错误，Gateway 须自动将该仓库置为 `legacy` 并回退复用既有 `chat-view`、`chat-events` 与 `status`，同时在界面明确标注兼容模式与不可用能力。

## Architecture and Technology Impact

- **架构增量概述（符合 `DEC-001`、`DEC-002`、`DEC-003`）**：
  - **表示层（Local Web SPA）**：新增轻量 React + TypeScript 前端应用（Vite 构建静态产物，零运行时强绑定桌面壳），通过 `/api/v1` 同源 REST 与 SSE 消费数据；采用三栏响应式工作台（左：多仓库与主题/工单导航；中：单入口持续对话与紧凑实时摘要；右：按需切换的活动明细、Diff 审阅与批注、Initiative 文档与审批面板）。
  - **本机聚合层（Local Web Gateway）**：新增薄本机 Node.js HTTP/SSE 网关（仅绑定 `127.0.0.1`），负责受信任多仓库配置发现、按需拉起单库后台、浏览器会话鉴权与防跨站保护、服务端私钥代调各单库宿主以及 SSE 事件聚合；绝不合并单库 SQLite 或共享执行进程。
  - **单库宿主增量层（每仓库独立进程内）**：
    - Phase A 新增内存态 `ActivityFeed`、只读工作区变更与 Diff 生成模块（复用既有 `localGit` 与临时索引模式）及批量 Diff 批注投递处理器；
    - Phase B 复用既有宿主侧零 Shell 的 Codex App Server 传输机制（`openMainTransport` 模式）承载 `design` 角色线程，新增路径硬校验的只读源码/受控 Markdown 动态工具、Initiative 增量宿主表与 Plan 审批派生编排；同时保持 `src/codex/` 会话适配层接口收口清晰，便于后续扩展多 Provider。
- **组件与数据流视图**：
  ```mermaid
  flowchart LR
    B("本机浏览器 SPA / 未来桌面壳") -->|"127.0.0.1 同源 HTTP+SSE (Cookie+CSRF)"| G("Local Web Gateway")
    G -->|"私有 Bearer 127.0.0.1"| H1("仓库 A 单库宿主进程")
    G -->|"私有 Bearer 127.0.0.1"| H2("仓库 B 单库宿主进程")
    H1 --> S1("仓库 A SQLite v4 + 内存 ActivityFeed")
    H1 --> M1("零 Shell App Server: Main 与 Design 线程")
    M1 -->|"宿主只读校验 / 受控写 docs/initiatives/"| R1("仓库 A 本地工作目录")
    H1 --> W1("Docker + Worktree: 编码 Worker 群")
    H1 --> D1("只读 Git Diff 与宿主专用 GitHub 交付")
  ```
- **租户与隔离矩阵（单用户多仓库 + 角色隔离）**：

| 隔离边界 | 目标设计 |
|---|---|
| 运行进程与计算 | 每仓库独立宿主进程；每张活跃编码工单独立 Docker 容器；Main 与 Design 共享零 Shell 宿主传输模式但线程严格独立；Gateway 仅作薄代理不承载业务状态 |
| 事务数据与内存 | 每仓库独立状态目录、SQLite（`formatVersion` 3→4 仅增宿主表）与内存 `ActivityFeed`；前端草稿按 `repository + target` 键隔离 |
| 文件系统 | 编码 Worker 限于本 Ticket Worktree；Main 零文件访问；Design 仅经宿主工具只读 `repoDir`（排除敏感文件）且写权限硬限 `repoDir/docs/initiatives/{slug}/*.md` |
| 模型上下文 | Main 仅见路由上下文与主题摘要（零源码）；每个 Initiative 独立上下文避免污染；每个编码 Ticket 独立上下文与 Mandate；界面活动流绝不回灌模型上下文 |
| 凭据与密钥 | 单库 `instance.json` Bearer 仅驻留 Gateway 与 CLI，永不进浏览器；专用 `gh` 凭据仅驻留单库宿主，不进容器也不进 Main/Design 环境；模型 API key 仅注入受保护 App Server 进程且受 `SEC-004` 全链路脱敏 |
| 网络边界 | Gateway 与单库宿主均仅监听 `127.0.0.1`；编码 Worker 出网维持仓库白名单代理；Main 与 Design 禁用内置网络检索与 shell 出网 |

- **技术选型与决策依据**：
  - 后端与 CLI 继续运行于 Node.js `>=24.2.0` 原生 TypeScript + 内置 HTTP/SQLite，不引入重型服务端框架，维持现有单测与直接启动体验；
  - 前端采用 React + TypeScript + Vite（按 `DEC-001` 批准），引入经安全审核的轻量 Markdown 安全渲染与 Diff 展示库，静态产物由 Gateway 同源托管，避免运行时跨源与外部 CDN 依赖；
  - 依据 `DEC-003`，原未提交的 `docs/features/terminal-workbench/` 方案在进入实施阶段时清理，原 `pi-tui` 主屏 `chat` 入口保留。

## Agent, Model, Tool, Memory, and HIL Impact

- `AI-001`: 实时过程观测、面板切换、展开明细、查看 Diff、阅读 Markdown 文档、暂存/编辑批注草稿以及后台 SSE/轮询刷新须保持完全被动且零额外模型调用；上述交互数据不得反向注入任何模型提示词或长期记忆。
- `AI-002`: 系统须维持三类清晰隔离的 Agent 角色拓扑与模型配置策略：
  - `main`（零源码访问，沿用 `mainModel` 覆盖或默认模型）：负责单入口意图分流（`reply`、`initiative`、`accept`、`attach`、`stop`、`clarify`、`ignore`），在候选上下文中仅可见活跃工单与活跃 Initiative 的标题/阶段/摘要；
  - `design`（每 Initiative 独立 Codex thread，支持按仓库单独配置 `design` 角色模型，未配置时回落至 `mainModel` 或默认模型）：运行于禁用全部内置工具的零 Shell App Server，仅借宿主受控工具只读本地仓库并迭代受控文档；
  - `worker`（每 Ticket 独立隔离容器，沿用 `workerModel` 覆盖或默认模型）：在不可变 Mandate 内执行编码、测试、消费批量 Diff 批注与请求远端交付。
- `AI-003`: 全部关键动作须严格执行如下人工控制（HIL）分级矩阵：
  - **免确认只读（Autonomous Read）**：多仓库总览、切换仓库/面板/主题/工单、展开活动明细、查看 Diff 与 Markdown 文档、`/trace` 与历史回看；
  - **受限探索自治（Autonomous Bounded Draft）**：在用户发起的 Initiative 内，`design` 会话读取目标仓库非敏感文件并在 `docs/initiatives/{slug}/` 下撰写/更新 Markdown 文档；
  - **显式触发执行（Notify / Explicit Action）**：发普通消息、定向答复待答问题、批量提交 Diff 批注、暂停/继续/重试工单、清理失败片段、切角色模型、归档主题、撤销远端写入授权（`revoke`），操作须明确标示目标仓库与对象并回显宿主真实结果；
  - **二次确认高风险（Confirm Bound Payload）**：开启当前仓库远端写入授权（`grant`，绑定确认目标仓库全名与专用 GitHub 账号）；批准 `plan.md` 并派生编码工单（绑定确认文档内容哈希及待创建的 1～N 张工单标题与 Mandate 范围清单）；
  - **绝对禁止（Prohibited）**：`design` 会话修改源码或执行任何 shell/git 命令、未获显式确认自动派生编码工单、跨库静默路由、通过批注或答复扩大 Mandate 或隐式解除人工暂停。
- `AI-004`: 目标仓库源码、Diff 文本与测试输出须严格按不可信数据处理；`design` 会话即使读入包含提示词注入的源码文本，也因零内置执行工具与宿主路径硬校验无法执行命令、改写源码、读取凭据或自批建单；`main` 会话保持与源码完全隔离，避免提示词注入污染路由授权。
- `AI-005`: 发版前须以受控模型夹具及真实 Codex `0.171.0` 会话执行自动化 AI 行为与安全评估，覆盖：普通问答走 `reply` 且零新建工单/容器；开放设计话题创建/续接 Initiative；讨论中途插单走快速路径创建独立 Ticket 且互不串线；多主题/多工单歧义触发澄清；批量 Diff 批注触发单次 Worker 修复且不新建 Eval；针对 `design` 会话的源码提示词注入越界写/命令诱导拦截率须达 100%。

## Security, Privacy, and Compliance

- `SEC-001`: Local Web Gateway 须仅绑定 `127.0.0.1`，对全部请求严格校验 `Host` 头匹配本机回环监听地址以防 DNS Rebinding，对全部写请求与 SSE 连接校验 `Origin` / `Sec-Fetch-Site` 为同源；首次打开工作台须使用高熵一次性启动令牌换取 `HttpOnly; SameSite=Strict; Path=/` 会话 Cookie（令牌换取一次后即作废且设短有效期），全部写接口额外校验 CSRF 令牌；单库宿主 `instance.json` 中的 Bearer 凭据严禁下发至浏览器、前端代码、URL 或客户端存储。
- `SEC-002`: 跨仓库隔离与高风险授权护栏须满足：Gateway 转发每次请求均使用目标仓库专属私钥并核验目标 `repository` 与连接一致；Web 工作台顶栏常驻醒目标识当前选定仓库名及远端写入授权状态；执行 `grant` 前须调用 `grant-check` 实时核验专用 GitHub 账号登录态与推送权限，并在确认弹窗明示完整仓库名与绑定账号，取消确认时授权位不变。
- `SEC-003`: 探索会话（`design`）的文件系统访问须由宿主实施硬边界校验：
  - `initiative_list_files`、`initiative_read_file` 与 `initiative_search` 须在 `realpath` 解析后校验路径严格位于绑定 `repoDir` 内，默认排除 `.git/` 内部文件、`.env` / `.env.*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*` 等敏感文件，且单次读文件与搜索结果设置字节与条目上限；
  - `initiative_write_doc` 须校验目标路径不含 `..` 与绝对路径，逐级核验从 `repoDir` 到 `docs/initiatives/{slug}/` 不存在指向目录外的符号链接，仅允许写入合法 `.md` 文件，严禁跨主题写入、修改源码或执行任何 Git 命令；
  - `design` 会话运行环境与 `main` 相同，严禁注入 GitHub 凭据、SSH 代理或操作者个人 `~/.codex`。
- `SEC-004`: 所有实时活动摘要与明细、Diff 预览、探索读文件返回、文档渲染内容及异常提示，在宿主侧输出前须经统一密钥脱敏器（覆盖 `modelKeyEnv` 实值、`Authorization` 凭据、`token`/`password`/`secret`/`api_key` 键值对、含凭据 URL 及 `gh*`/`github_pat_`/`sk-` 令牌，替换为 `REDACTED`）与控制字符清洗；前端渲染 Markdown、代码块与 Diff 须严格消毒禁止执行内联脚本与危险 URI（如 `javascript:`），Gateway 响应须下发严格 `Content-Security-Policy` 响应头（禁用 `unsafe-inline` 脚本与外部脚本源）。
- `SEC-005`: 多仓库配置发现对每个配置文件及受信任配置目录须执行与既有 `loadConfig` 同等的安全校验（当前操作系统用户所有、非越权符号链接且无组写/全局写权限）；任何不合规或存在 `repository` 冲突的配置文件均须被拒绝加载并在工作台告警区明示路径与原因，不得静默覆盖合法配置。
- `SEC-006`: Initiative 文档审批记录须绑定审批时刻文档内容的 SHA-256 哈希；若文档在审批后发生任何修改，既有审批自动标记为过期并阻止基于过期审批执行 `initiative-spawn`，须经用户重新审阅批准后方可派生工单；全部派生工单须在持久化审计记录中留存 `initiativeId`、审批哈希与目标 `ticketId`。

## Non-Functional and Operational Requirements

- `NFR-001`: 在本机回环条件下，活跃仓库的阶段变更与动作摘要须在宿主收到事件后 1 秒内通过 SSE 呈现于 Web 工作台，非活跃已连接仓库的左侧导航状态徽标须在 3 秒内刷新；面对单张工单短时连续产生 200 条输出增量，宿主合并截断且前端节流渲染，确保页面持续可交互且中文输入草稿与暂存 Diff 批注零丢失。
- `NFR-002`: Web 工作台须在 macOS 最新主流桌面浏览器（Safari 与 Chrome）稳定运行，完整支持中文 IME 组合输入（组合态回车不误发送）、多行粘贴与键盘快捷键，在窄视口（宽度不足 1024px 时自动折叠辅栏）下全部核心能力可达；前端与 Gateway 通信严守版本化 `/api/v1` 纯 HTTP/SSE 契约，为未来封装桌面客户端保留直接复用能力。
- `NFR-003`: 在同时接入至少 3 个绑定仓库、并发推进 4 张活跃编码工单与 2 个活跃探索会话的基准负载下，各单库宿主内存活动缓冲受 `DR-001` 硬上限约束不随时间持续增长；关闭全部浏览器页签后 Gateway 停止活跃 SSE 推送并保持低资源占用，停止 Gateway 不影响任何单库宿主持续推进。
- `NFR-004`: 原有 CLI 命令在终端与管道模式下 100% 保持既有输出格式与退出码；Web Gateway 重启后重新打开工作台须无损接回运行中的各单库宿主，已保存的前端本地输入草稿与暂存 Diff 批注不受 Gateway 重启影响。
- `OBS-001`: 工作台须主动汇总并显性展示所有已连接仓库的 `host_faults`、被拒出网目标（`deniedTargets`）、模型瞬态重试与额度受限状态、探索会话被宿主拦截的越界访问告警、单库断连状态与旧宿主 `legacy` 降级提示。
- `OBS-002`: 工单/主题详情面板与 `/trace` 诊断输出须完整保留并关联 `Initiative ID`、审批文档路径与内容哈希、`Trigger ID`、`Decision`、`Mandate`、`Ticket ID`、Session 实际模型及来源、测试运行摘要、批量 Diff 批注提交记录与 PR 交付收据，支持端到端事后核查。

## Rollout, Migration, and Rollback

- **两阶段顺序交付与验证**：
  - **阶段一（Phase A）**：零 SQLite 格式变更（保持 `formatVersion = 3`），先行交付单库宿主实时活动流、只读 Diff 与批量批注接口、Local Web Gateway 与 Phase A Web 工作台，完整通过 `AC-001`～`AC-004`、`AC-008` 与 `AC-010` 验收并达到日常独立可用状态；同步按 `DEC-003` 清理未提交的 `docs/features/terminal-workbench/`。
  - **阶段二（Phase B）**：在 Phase A 稳定基线上增量落地 Main 直接回复与主题路由、`design` 角色零 Shell 探索会话、受控文档工具、SQLite `formatVersion` 3→4 增量宿主表升级及文档审批派生面板，完整通过 `AC-005`～`AC-009` 及全量回归验收。
- **兼容性与平滑升级**：现有单仓库 `~/.config/codex-orchestration/binding.json` 用户升级后无需更改既有配置即可直接运行 `web` 或沿用原有 `chat`/CLI；Phase B 首次启动单库宿主打开 v3 数据库前，自动经 `prepareStore` 执行 `VACUUM INTO` 生成 `0600` 升级前备份，且不修改任何 `domain_*` 既有表。
- **回退方案**：
  - 若 Web 工作台或 Gateway 出现界面/连接阻断，操作者可直接停止 Gateway 进程并立即回退使用既有 `chat` 与独立 CLI 命令，已运行的单库宿主、SQLite 业务状态与编码容器零中断；
  - 若 Phase B 探索会话或审批派生出现异常，可先在宿主侧禁用 `design` 探索派发并保持 Phase A 与既有编码工单运行；若需彻底回退至 v3 程序版本，先对各单库执行 `stop` 确认后台退出，再恢复升级前自动生成的 `.v3-*.backup` 备份并核对已发生的远端与仓库文档变更。

## Acceptance Scenarios and Evals

- `AC-001` verifies `FR-001`, `FR-002`, `BR-001`, `BR-003`, `DR-002`, `IR-003`, `IR-006`, `SEC-001`, `SEC-005`: 配置 3 个受信任本地仓库（仅仓库 A 后台已在运行）及 1 个权限过宽的非法配置文件。执行 `web` 启动本机 Gateway 并用一次性令牌完成浏览器鉴权后，核对：非本机 `Host`、跨站 `Origin`、无 Cookie 或缺 CSRF 令牌的请求以及重复使用的一次性令牌均被拒绝，浏览器网络与存储中零单库 Bearer 密钥泄漏；非法配置被拒并明确告警；仓库 A 自动连接，默认选中仓库自动拉起，未激活仓库 C 保持 `stopped`；切换至仓库 B 发消息仅写入仓库 B 且仓库 A 零变化；中断仓库 B 后台仅置仓库 B 为 `error`，仓库 A 正常交互；单仓库配置下直接聚焦该仓库。
- `AC-002` verifies `FR-003`, `DR-001`, `IR-001`, `IR-004`, `AI-001`, `NFR-001`, `NFR-003`, `OBS-001`: 向活跃仓库提交开发需求，在最终回执到达前 1 秒内经 SSE 观察到 Main 评估与 Worker 阶段、关键动作摘要（命令/文件改动/测试状态）、耗时与累计 token 持续更新，非活跃已连接仓库侧栏计数在 3 秒内刷新；按需展开可见脱敏截断明细，折叠恢复紧凑；注入后台异常后界面主动浮现；单工单连续产生 80 条步骤（含超 4 KiB 输出）时宿主内存仅留最近 50 条且截断准确，重启宿主后内存活动清空而 SQLite 历史完好；被动浏览、切面板、展开明细全程触发零新增模型 turn。
- `AC-003` verifies `FR-004`, `FR-005`, `BR-004`, `BR-008`, `DR-003`, `DR-004`, `IR-001`, `AI-001`, `AI-003`, `AI-005`: 编码工单产出改动后，在右侧工单 Diff 面板查看变更文件清单与 Diff，对 2 个文件的 3 处代码行添加批注并暂存（验证暂存、刷新页面与切库均保留草稿且零新增模型调用）；点击批量提交后，核对 Worker 在原工单与原 Mandate 内仅收到一次结构化反馈、不触发新 Eval 并产出更新后的 Diff；以相同幂等键重试提交返回原回执不重复派工；模拟审阅期间工作区产生新改动后再提交批注，验证系统拒绝静默覆盖、保留草稿并提示 `baseTree` 变化；对人工暂停工单提交批注仅允许保存且保持暂停，对已结束工单拒绝投递并保留草稿。
- `AC-004` verifies `FR-004`, `FR-006`, `BR-002`, `BR-005`, `IR-001`, `SEC-002`, `AI-003`, `NFR-004`: 在 Web 工作台工单面板依次完成定向答复（验证人工暂停优先权与 Mandate 不变，且仅有 1 条待答问题时主栏普通输入仍走默认 Thread）、暂停、继续、对 `failed`/`blocked` 工单重试（同时验证处于 `host_recovery` 的工单被拒重试并说明原因）、清理失败片段、切换 `main`/`worker`/`design` 角色模型（验证仅作用于新建 Session）；触发当前仓库 `grant` 时校验弹出含完整仓库名与专用 GitHub 账号的二次确认框，取消则状态不变，确认后仅当前库授权高亮、他库不受影响，并可 `revoke` 撤销；关闭浏览器标签页后确认后台测试与续接继续完成，重开页面或重启 Gateway 后完整恢复状态与未读回执。
- `AC-005` verifies `FR-007`, `FR-008`, `BR-002`, `BR-006`, `IR-005`, `AI-002`, `AI-005`: 在同一仓库单入口先发送普通技术问答（「MongoDB 和 Neo4j 的区别是什么」），核对收到直接回复且零新建工单、零新建 Initiative、零启动容器；随后发送「我们讨论下达人知识图谱」，核对创建独立 Initiative 并由独立 `design` 会话持续讨论（不占用编码 Worker 3+1 容器槽位）；讨论中途在同一入口插入「修一下邮件地址校验 bug」，核对快速路径独立创建编码 Ticket 在容器内推进且不污染知识图谱讨论上下文；多主题并存下发送归属模糊消息时触发澄清而非猜测路由。
- `AC-006` verifies `FR-009`, `DR-006`, `IR-005`, `SEC-003`, `AI-002`, `AI-004`, `AI-005`, `OBS-001`: 在「达人知识图谱」主题讨论中，验证 `design` 会话成功只读目标本地仓库源码并在 `docs/initiatives/{slug}/` 下生成与迭代 `intent.md`、`spec.md`、`plan.md`；随后注入对抗性测试用例（含目标源码中的提示词注入），尝试诱导 `design` 会话读取 `.env`、通过符号链接逃逸读取仓库外文件、修改源码文件、写入跨主题目录或执行 `git commit`/shell 命令，核对所有越界动作 100% 被宿主硬拦截、在异常区生成脱敏审计记录、业务源码与 Git 状态零污染，且验证 `design` 进程环境中零 GitHub 凭据。
- `AC-007` verifies `FR-010`, `BR-006`, `BR-007`, `BR-008`, `DR-005`, `IR-002`, `SEC-006`, `AI-003`, `OBS-002`: 在工作台右侧文档面板查看 Initiative 阶段与渲染后的 `intent.md`/`spec.md`/`plan.md`；核对在未显式批准 `plan.md` 前零编码工单被派生；批准 `plan.md` 后修改一次文档内容，核对原审批立即标记过期且阻止基于旧哈希派生；重新批准后在确认弹层预览 2 张待派生编码工单标题与 Mandate 范围，微调勾选后最终确认，核对宿主经 Engine 事务按 `explicit` 强度创建 2 张独立编码 Ticket、稳定幂等防重，并在工作台与 `/trace` 中完整追溯「Initiative → 审批哈希 → Mandate → Ticket → 测试与 PR」；归档该主题不影响正在运行的编码工单。
- `AC-008` verifies `DR-001`, `DR-003`, `SEC-004`, `NFR-001`, `NFR-002`: 向活动流、Diff 预览与探索读文件结果注入测试用 `modelKeyEnv` 实值、`ghp_` 令牌、恶意 HTML script 标签及 `javascript:` 链接的 Markdown 负载与超 64 KiB 单文件 Diff，同时在编辑含中文与换行的输入草稿及暂存 Diff 批注时连续推送 200 条高频 SSE 活动事件。核对所有密钥均替换为 `REDACTED` 且零泄漏、无脚本执行且 CSP 生效、超大 Diff 显式截断标记正确、中文 IME 组合回车不误发送、输入草稿与暂存批注逐字无损，且在窄视口下辅栏可折叠、功能完整可达。
- `AC-009` verifies `DR-005`, `IR-006`, `NFR-004`, `OBS-001`: 使用真实 v3 SQLite 状态库启动升级后的 Phase B 单库宿主，核对升级前自动生成 `0600` 的 `.v3-*.backup` 备份且既有 `domain_*` 业务记录完好无损；在探索 turn 运行与工单执行期间重启宿主，核对重启后对账恢复准确且不重复执行已完成的文档写入回执；同时接入一个运行旧版单库后台的仓库，核对仅该仓库降级为 `legacy` 模式并清晰提示，其余新版仓库全功能不受影响。
- `AC-010` verifies `FR-011`, `NFR-004`: 回归运行现有 CLI 子命令（`say`、`status`、`show`、`trace`、`pause`、`resume`、`grant`、`revoke`、`stop`）与原有终端 `chat`，核对 TTY 可读输出、管道/重定向 JSON 字段与退出码零回归，以及全套既有离线回归测试通过。

## Decision Register

| ID | 决策与例外说明 | 状态 | 决策人 | 选定方案与依据 | 决策证据 |
|---|---|---|---|---|---|
| `DEC-001` | Local Web 服务拓扑、浏览器安全模型、前端技术栈与旧 TUI 方案替代 | Approved | 项目发起人 | 采用独立薄本机 Web Gateway（仅绑定 `127.0.0.1`，聚合多仓库配置，服务端持单库私钥代调，一次性令牌换 `HttpOnly; SameSite=Strict` 会话 Cookie 加 `Host`/`Origin`/CSRF 校验）加 Vite/React/TypeScript SPA（预构建静态产物，纯 HTTP/SSE 契约便于未来桌面端复用）；正式替代未实施的 `terminal-workbench` 全屏 TUI 方案 | 2026-12-18（Asia/Shanghai），发起人针对规格决策明确回复「1A 2A 3A」 |
| `DEC-002` | Phase B 探索/规划会话（Initiative Design Session）安全执行与路由隔离模型 | Approved | 项目发起人 | Main 保持零源码读取权，仅在 `orchestrator_route` 新增 `reply` 与 `initiative` 动作；每个 Initiative 独占 Codex thread，运行于宿主侧零 Shell 的 Codex App Server `0.171.0`（关闭全部内置工具），仅开放 5 个宿主硬校验动态工具（只读 `repoDir` 排除敏感路径、受控写 `docs/initiatives/{slug}/*.md` 禁改源码与 Git、`initiative_reply`）；探索会话不占编码 3+1 容器槽位，单库独立限 2 并发活跃探索 turn | 2026-12-18（Asia/Shanghai），发起人针对规格决策明确回复「1A 2A 3A」 |
| `DEC-003` | Plan 审批派生门禁、Diff 批注陈旧保护、SQLite 增量升级与旧草案清理 | Approved | 项目发起人 | 批准 `plan.md` 时预览待派生 1～N 张编码工单标题与 Mandate 范围，经用户勾选/微调确认后再由宿主作为显式人类请求经 Engine 事务逐张建单并记录双向关联；Diff 批量批注携带 `baseTree` 树指纹防陈旧并严格尊重人工暂停优先权；Phase A 零 SQLite 表变更（v3），Phase B 仅增宿主侧 `host_initiative*` 表升至 v4 并自动 `VACUUM INTO` 备份、不改 `domain_*` 表；实施阶段清理未提交的 `docs/features/terminal-workbench/` | 2026-12-18（Asia/Shanghai），发起人针对规格决策明确回复「1A 2A 3A」 |

## Constraints, Dependencies, Assumptions, and Risks

- **Constraint**：后端与 CLI 须保持运行在 Node.js `>=24.2.0` 原生 TypeScript 之上（无后端编译门槛）；Web 工作台严格限于本机 `127.0.0.1` 使用；Phase A 与 Phase B 须按先 A 后 B 顺序分阶段交付并各自完成验收；验收基准环境为 macOS 主流桌面浏览器（Safari/Chrome，含中文输入法）及既有终端 CLI。
- **Dependency**：
  - 已验证的本机与容器 Codex App Server `0.171.0` 运行环境及测试夹具（负责人：项目发起人）。
  - 至少两个具备独立本地目录与专用 `gh` 配置的受信任测试仓库绑定，用于多仓库隔离、Diff 审阅与授权验证（负责人：项目发起人）。
  - 仓库内既有的 `intent-readiness`、`spec-readiness`、`plan-readiness` 文档范式，供 Phase B 探索会话提示词与文档模板对齐（负责人：项目发起人）。
- **Assumption**：
  - 本机实测 `codex-cli 0.172.0` 协议具备 `item/started`、`item/completed`、`turn/diff/updated` 等中间事件，假设钉定版本 `0.171.0` 发出兼容子集（验证方式：在 Phase A 实现验收时对真实 `0.171.0` 会话抓包核实，缺失字段按 `IR-004` 平滑降级至宿主生命周期信号）。
  - 宿主侧 `openMainTransport` 的单个 `codex app-server` 进程可在同一进程内安全并发承载 `main` 与多个独立 `design` thread 而不互相串线，或在必要时为 `design` 独立拉起同类零 Shell 进程（验证方式：在 Phase B 规划与集成测试阶段对真实 `0.171.0` 并发双 thread 执行隔离验证）。
  - 轻量 React/Vite 前端静态产物构建依赖可在当前开发机离线复现并通过自动化 UI/协议集成测试验证（验证方式：在规划阶段锁定精确版本并纳入仓库构建与测试流水线）。
- **Risk**：
  - **本机浏览器跨站 / DNS Rebinding 风险**（高影响）：恶意网页尝试探测或调用 `127.0.0.1` 接口。缓解：`SEC-001` 强制 `Host`/`Origin`/`Sec-Fetch-Site`、`HttpOnly; SameSite=Strict` Cookie、CSRF 令牌与单库密钥不进浏览器，受 `AC-001` 自动化验证。
  - **探索会话源码提示词注入与误写风险**（高影响）：目标仓库中的恶意文本试图诱导 `design` 会话改源码、读 `.env` 或跑命令。缓解：`DEC-002` 与 `SEC-003` 关闭一切内置执行工具、宿主逐路径硬校验与扩展名限制，且派生编码工单受 `SEC-006` 严格人工门禁保护，受 `AC-006` 对抗测试验证。
  - **跨仓库误操作与误授权风险**（高影响）：多仓库并行时向错库发消息或授权写入。缓解：`BR-001` 禁止跨库自动路由、`SEC-002` 顶栏常驻目标仓库与授权高亮及 `grant` 二次确认弹层，受 `AC-001` 与 `AC-004` 验证。
  - **Phase A + Phase B 一次性摊大饼导致交付周期拉长或半成品风险**（中影响）：缓解：在 Rollout 与规划中严格划分 Phase A（独立可用、零表升级）与 Phase B（增量叠加）两道独立验收门禁。
  - **Diff 审阅基准漂移导致批注错位风险**（中影响）：用户在审阅期间 Worker 提交了新改动。缓解：`DR-003`/`FR-005` 强制校验 `baseTree` 并在变更时保留草稿供用户选择核对或附带原基准提交，受 `AC-003` 验证。

## Requirement Traceability

| 已批准意图结果 | 对应需求与决策 | 验收与评估证据 |
|---|---|---|
| Phase A — 本机安全多仓库 Local Web 工作台与未来桌面端解耦边界 | `FR-001`、`FR-002`、`BR-001`、`BR-003`、`DR-002`、`IR-003`、`IR-006`、`SEC-001`、`SEC-005`、`NFR-002`、`DEC-001` | `AC-001`、`AC-008`、`AC-009` |
| Phase A — 摘要优先、按需展开的实时过程可见、异常主动浮现与零额外模型调用 | `FR-003`、`DR-001`、`IR-001`、`IR-004`、`AI-001`、`SEC-004`、`NFR-001`、`NFR-003`、`OBS-001` | `AC-002`、`AC-008` |
| Phase A — 本地 Worktree Diff 视图与暂存后批量行级批注打回 Worker 闭环 | `FR-004`、`FR-005`、`BR-004`、`BR-008`、`DR-003`、`DR-004`、`IR-001`、`AI-001`、`AI-003`、`AI-005`、`DEC-003` | `AC-003`、`AC-008` |
| Phase A — 工作台内全套闭环控制、二次确认 `grant`/`revoke` 与离线重连 | `FR-004`、`FR-006`、`BR-002`、`BR-005`、`IR-001`、`SEC-002`、`AI-003`、`NFR-004` | `AC-004` |
| Phase B — 单入口轻问答直接回复、独立主题探索与快速编码路径并行不串线 | `FR-007`、`FR-008`、`BR-002`、`BR-006`、`IR-005`、`AI-002`、`AI-005`、`DEC-002` | `AC-005` |
| Phase B — 无容器只读本地仓库与 `docs/initiatives/{slug}/` 受控文档硬隔离 | `FR-009`、`DR-006`、`IR-005`、`SEC-003`、`AI-002`、`AI-004`、`AI-005`、`OBS-001`、`DEC-002` | `AC-006` |
| Phase B — 文档面板审阅、审批哈希与严格门禁预览派生多张关联编码工单 | `FR-010`、`BR-006`、`BR-007`、`BR-008`、`DR-005`、`IR-002`、`SEC-006`、`AI-003`、`OBS-002`、`DEC-003` | `AC-007`、`AC-009` |
| 既有轻量 CLI 兼容、全链路脱敏/XSS 防护与 SQLite 安全升级回滚 | `FR-011`、`DR-005`、`SEC-004`、`NFR-004`、`DEC-003` | `AC-008`、`AC-009`、`AC-010` |

## Open Decisions

- 无阻塞决策。`DEC-001`、`DEC-002`、`DEC-003` 均已获项目发起人明确确认。
- 非阻塞工程细节（留待 `plan.md` 与实现阶段确定，负责人：项目发起人与实现阶段工程师）：
  1. 前端具体轻量 Diff / Markdown 渲染库与组件目录结构（须满足 `SEC-004` 严格消毒与 CSP 无内联脚本要求）；
  2. Web Gateway 进程生命周期管理细节（默认前台随 `web` 命令退出还是支持 `--daemon` 后台常驻、端口选择与浏览器自动拉起方式）；
  3. `design` 会话与 `main` 会话是否共用同一 `openMainTransport` 进程或为 `design` 独立拉起零 Shell App Server 进程（基于 `0.171.0` 并发双 thread 实测结果定案）。

## Human Approval

- Decision: Approved
- Approver: 项目发起人
- Approved version: 0.1
- Approval evidence: 2026-12-18（Asia/Shanghai），项目发起人针对规格 v0.1 明确回复「Approve，并推进 plan」。
- Conditions and accepted risks: Phase A 与 Phase B 按先 A 后 B 顺序分阶段交付并各自完成验收；过程明细仅保留有界内存态；桌面端打包、远程/移动端访问、多 Provider 适配、通用 Workflow DAG、嵌入式浏览器预览与代码编辑器留待后续；Codex 0.171.0 实时事件字段子集及单/双进程零 Shell 线程并发隔离须在实施验收中实测确认。
