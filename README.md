# codex-orchestration

本地持续推进的 Codex agent 编排项目：用户从一个终端入口交代、补充、暂停和查询多项开发工作，后台管理 Codex session 并在授权范围内持续推进。

## 文档

- [intent.md](docs/project/intent.md) — 项目意图与范围
- [spec.md](docs/project/spec.md) — 系统规格
- [plan.md](docs/project/plan.md) — 已批准的实施顺序与任务契约
- [验收证据](docs/acceptance.md) — 44 项有效验收的实测环境及复跑入口
- [UML 架构图集](docs/uml/README.md) — 组件、领域对象、消息路由、后台接续、PR 收尾与重启恢复
- [Design-to-Impl 全链路 SDLC 管线规格与验收](docs/plans/design-to-impl-pipeline/spec.md) — MVP-0 / MVP-1 / MVP-2 规格、冻结契约与分档验收记录（[MVP-0](docs/plans/design-to-impl-pipeline/acceptance-mvp0.md) · [MVP-1](docs/plans/design-to-impl-pipeline/acceptance-mvp1.md) · [MVP-2](docs/plans/design-to-impl-pipeline/acceptance-mvp2.md)）

## 获取源码与初始化子模块

本仓库通过 Git submodule（`vendor/sdlc-tickets`）离线锁定上游 `https://github.com/unirain/sdlc-tickets` 方法论文档与结构校验脚本（零裁剪副本、运行时零联网）。克隆仓库或切出新工作树后请初始化子模块：

```sh
git clone --recurse-submodules <repo-url>
# 或在已有工作树中初始化/更新子模块
git submodule update --init --recursive
```

## 双任务路由演示

使用 Node.js 24.2 或更高版本，从仓库根目录运行。执行 npm ci 安装已锁定版本的 Pi 终端组件；领域演示使用 Node 内置的 TypeScript、SQLite 与测试运行器。

```sh
npm ci
npm test
npm run demo:routing
```

演示依次输入「调整 follow up」「发送邮件有 bug」「刚才的 follow up，先改触发条件」。每一步打印不可变 Trigger 的原文、收到该消息的 Ticket、交回理由、接手者及实际端口调用次数。三步产生的新增 Eval 次数依次为 1、1、0，Worker 启动请求数依次为 1、1、0。Assessor 和 Worker 使用确定的测试应答，Engine、事务、订阅与提交后投递均使用实际实现。[演示入口](examples/routing.ts)

默认演示在临时目录运行。若需在退出后检查 SQLite，传入一个尚未存在的数据库路径。

```sh
npm run demo:routing -- ./routing-review.sqlite
sqlite3 ./routing-review.sqlite 'select id, json(value) from domain_disposition;'
```

来源对话的键为 `terminal:default`。在 `domain_decision` 和 `domain_ticket` 中可核对授权决定及两份 Mandate，在 `domain_effect` 中可核对投递和回执。每次 Engine 写命令及其待发操作共用一个 SQLite 事务，宿主以稳定 Effect ID 对账并执行已提交的操作。

领域代码基于 DeepSeek Harness Team 开源的 dsh-superagent-prototype（修订 `8c32a9d`），采用其 Thread、Eval、Decision、Mandate、Ticket 与 Assignment 模型。本地适配绑定终端操作者和仓库，限制 Gate 的可接单来源，以 SQLite 保存状态、事件历史和待投递记录。[原型源码](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9d/src/core) · [原型 MIT 许可](licenses/deepseek-superagent.txt)

## 启动真实后台

首版在本机 Node、Git、GitHub CLI、Docker 和 Codex App Server 上运行。已验证的主机与容器 Codex 版本为 0.171.0。工作目录和状态目录必须位于 Docker 能挂载的位置。macOS / Colima 下请选用户主目录中的位置。宿主工作树由程序管理，目标仓库的 origin 指向本次绑定的仓库。

先在本机准备一个带 Node、Git 和 Linux Codex 的固定版本开发镜像。测试中使用 `orch-local/codex-node:0.171.0`。仓库内的示例 Dockerfile 供操作者构建自己的可信镜像，Ticket 启动时只使用本机已准备的镜像。[准备镜像的命令](src/executor/container/README.md) · [镜像示例](src/executor/container/Dockerfile.example)

将如下绑定保存在 `~/.config/codex-orchestration/binding.json`，目录归当前用户所有，建议文件权限为 600。改为自己的仓库、路径和服务身份。专用 gh 配置须已登录绑定账号且具备该仓库的推送权限。模型凭据从指定的环境变量读取。

```json
{
  "repository": "OWNER/REPO",
  "repoDir": "/absolute/path/to/checkout",
  "actor": "local-owner",
  "codex": "/absolute/path/to/codex",
  "image": "orch-local/codex-node:0.171.0",
  "prepare": {"kind": "git"},
  "provider": "deepseek",
  "modelKeyEnv": "DEEPSEEK_API_KEY",
  "allow": [],
  "github": {
    "repo": "OWNER/REPO",
    "account": "AGENT-ACCOUNT",
    "gh": "/absolute/path/to/gh",
    "configDir": "/absolute/path/to/dedicated-gh-config"
  }
}
```

`allow` 接受精确的依赖源，例如 `registry.npmjs.org:443`。空列表适用于使用预装工具的项目。Git 准备模式使用远端默认分支。可指定 `baseBranch`（以及可选 `sourceBranch`，省略时默认等于 `baseBranch`，用于集成分支收口等场景），或使用 `{"kind":"empty"}`、`{"kind":"command","command":"…"}`。准备命令仅来自操作者管理的绑定文件。OpenAI 服务可选 `"provider": "openai"` 和相应的凭据变量。

除基础字段外，绑定配置支持以下可选受信任扩展项：
- **7 角色独立模型覆盖**：`mainModel`、`workerModel`、`designModel`、`evaluatorModel`、`researcherModel`、`verifierTestModel`、`verifierCheckModel`，新建对应角色会话按回落链（`evaluator → design → main`、`researcher → design → main`、`verifier-test → worker`、`verifier-check → evaluator → design → main`）读取；亦可运行期通过 `node src/cli.ts role-model <role> <model|default>` 或 Web 控制台热切换（仅影响新建会话）。
- **`designSkillsDir`**（可选）：受信任的本地 `sdlc-tickets` 覆写目录，须为绝对路径、属当前操作系统用户、非符号链接、全祖先链无组写/全局写（`mode & 0o022 === 0`），且严禁指向目标业务仓库 `repoDir` 内部（含符号链接绕过）。未配置时默认只读加载随仓锁定的 `vendor/sdlc-tickets`。
- **`verifierTestPaths`**（可选）：阶段 1 外环独立测试容器（`verifier-test`）允许写入的相对路径/glob 白名单，默认 `["tests/**", "**/*.test.*", "**/*.spec.*"]`；运行期与任务卡 `- Test files to add/update:` 取并集后扣除 `protectedFiles` 形成 `allowedTestPaths`（差集为空时仅允许只读运行测试）。

```sh
node src/cli.ts grant
node src/cli.ts chat
node src/cli.ts web
```

### Local Web 工作台

先在 `web/` 子目录安装依赖并构建静态资源，然后启动本机回环 Web 工作台（默认监听 `127.0.0.1` 随机端口并自动在默认浏览器打开含一次性令牌的地址；可用 `--port N`、`--no-open` 或 `--config PATH` 指定配置路径）：

```sh
npm --prefix web ci
npm --prefix web run build
npm --prefix web run test

node src/cli.ts web
node src/cli.ts web --port 4173 --no-open
node src/cli.ts --config ~/.config/codex-orchestration/repos web
```

- **受信任多仓库配置**：未传 `--config` 或 `ORCH_CONFIG` 时，工作台自动读取 `~/.config/codex-orchestration/binding.json`（若存在）与同目录 `repos/*.json`（按文件名稳定排序）；所有相关配置目录与 `.json` 文件须归当前用户所有、非符号链接且无组写/全局写权限，重复 `repository` 绑定将被整组拒绝并在工作台告警区提示。未激活仓库默认保持 `stopped`，仅在启动默认库或显式切换/操作时按需拉起。
- **实时监控与 Diff 审阅（Phase A）**：通过 SSE 实时推送活跃状态、角色累计 token、工单清单与按 `owner` 保留最近 50 条（4 KiB UTF-8 尾部截断并脱敏）的活动流；支持按文件或全文预览工单未提交/未跟踪 Diff（含 `baseTree` 校验），并在行级 Diff 上批量提交批注（幂等防重、`baseTree` 冲突检查与 `force-with-context` 显式覆盖、严格遵循人工暂停优先权）以及执行 `pause` / `resume` / `retry` / `clear-excerpts` / `role-model` / 只读 `grant-check` → `grant` / `revoke`。
- **单入口轻问答与 Design-to-Impl 全链路 SDLC 协作管线（Phase B + MVP-0 / MVP-1 / MVP-2）**：
  - **智能路由与探索底座（MVP-0）**：同一对话入口由 `Main` 零源码自动分流（普通问答直接 `reply`、清晰独立编码走快速 `accept`、开放需求创建或续接 `Initiative`）；`Design` 在零 Shell 宿主会话中使用 `.gitignore` 感知 + 敏感黑名单强制排除的 `rg`/JS 检索（准确透传 `truncated`）、真行分页大文件读取、隔离环境变量的只读 Git 基线查询（`initiative_git_info`）与写前校验 `stage` 的原子写盘，在受控目录 `docs/initiatives/{slug}/`（支持安全相对子目录 `plans/**/*.md`）沉淀文档；派单前校验所有已存在上游审批链新鲜度及 `__plan_bundle__` 聚合哈希，并将不可变交接快照冻结至 `{stateDir}/initiatives/{id}/revisions/rev-{n}/` 以只读挂载（`/handoff/:ro`）注入编码 Worker 容器。
  - **锁定上游规范、冷上下文评测与 Deliverable/`GATE` 编排（MVP-1）**：离线读取锁定 `vendor/sdlc-tickets`（或受信任 `designSkillsDir`）中的 6 类白名单技能，宿主代跑目录级 `evaluate_intent.py`/`evaluate_spec.py`/`evaluate_plan.py`（缺 `python3` 时 fail-closed，支持显式人工豁免），文档审批前默认触发零对话历史冷上下文 `readiness-eval`（最多 2 轮自动返修，需人类决策立即停机）并支持持久化防伪前置阶段豁免头；以单一源头严格结构化解析（`plan.md` 标准 `Deliverable Map` + `### GATE-NNN` + `plans/tasks/TASK-*.md`）实现「1 Ticket = 1 可独立合并 PR 的交付单元」，仅按上游 `merged` + 人工 `GATE` 确定性解锁下游并透传 `/handoff/upstream-reports/`；支持派单弹层范围收敛护栏（禁扩权/删保护/跳门禁）、本地脏源码（豁免 `docs/initiatives/**`）与远端基线漂移拦截、并行兄弟 PR `behindBase` 提示及 `blocked_upstream` 恢复。
  - **不可变设计修订、两段式 `Verifier`、只读 `Repo Researcher` 与可选集成分支（MVP-2）**：
    - **不可变修订回流（`rev-1 → rev-2`）**：发起草稿修订立即冻结旧版待解锁下游；支持取消草稿并原子逐字节还原 `docs/initiatives/{slug}/` 且解冻旧版；新版获批后仅自动更新未派发项，所有运行中与已暂停旧单保持 100% 不可变，对受影响旧单提供人工显式「替换建新单」（遵循 `stop` 语义绝不自动关闭远端 PR 或删分支，并向新单只读挂载脱敏 `0600` `/handoff/prior-attempt/patch.diff`）。
    - **异步两段式独立 `Verifier`**：派生 Ticket 在提非草稿 PR（`draft: false`）与报 `ready()` 前须通过针对当前 `(commit, tree, bundleSha256)` 的独立验证或显式人工豁免（`VERIFICATION_REQUIRED`）；Builder 干净提交后调用 `orchestrator_request_verify()`（脏树 fail-closed `DIRTY_WORKTREE`），宿主依次执行 ① 3 点 merge-base diff（`{targetBaseRef}...HEAD`）`protectedFiles` 确定性检查（命中零返工即停 `fail-drift`）→ ② 阶段 1 `verifier-test` 独立克隆验证容器（缺 Docker 严格 fail-closed `DOCKER_UNAVAILABLE`，核验 `HEAD === verifiedCommit` 且工作树改动严格落于 `allowedTestPaths`，导出 patch 后立即删除克隆区）→ ③ 阶段 2 `verifier-check` 零历史冷上下文审查；`fail-rework` 最多自动返工 2 轮（第 3 轮熔断暂停，人工暂停 100% 抢占），`infra_error` 不占返工配额。
    - **双模只读 `Repo Researcher`**：`Design` 按需调用 `initiative_research`，LLM 驻留宿主 `designTransport`，命令在 `--read-only --network=none`、零 API Key/Sidecar/GitHub 凭据且物理剔除 `.git/`/`.env*`/密钥的临时只读容器内执行（无 Docker 或超 256 MiB / 20,000 文件上限时自动优雅降级为宿主只读），仅返回脱敏 `<= 32 KiB` 的 `file:line` 事实证据包。
    - **可选远端集成分支**：在有效 `grant` 与二次确认（仓库名 + 专用 GitHub 账号 + 分支名）后由宿主创建或绑定 `initiative/{slug}`，子 Ticket 向该分支交付独立 PR，全部合入后自动解锁收口票 `D-RELEASE` 从集成分支 HEAD 切 `ticket/{hash}` 向默认分支发起最终发布 PR（零改动 `delivery.ts` 与 `Host.ready()`）。
    - **独立并发与 7 角色观测**：编码 Worker 维持 3+1 容器槽位，辅助配额（`Design <= 2`、`Evaluator <= 2`、`Researcher <= 2`、`Verifier <= 1`）严格独立互不抢占；支持 `node src/cli.ts role-model <main|design|worker|evaluator|researcher|verifier-test|verifier-check> <model|default>` 与工作台 `/trace` 全角色 token/耗时统计，兼容旧版 MVP-1 / Phase B / `legacy` 宿主平滑降级。
- **生命周期与安全边界**：Gateway 仅绑定 `127.0.0.1`，通过一次性高熵启动令牌换取 `HttpOnly; SameSite=Strict` 会话 Cookie 与内存态 `X-CSRF-Token`，下发严格 CSP 头且永不向前端暴露单库 Bearer 密钥；按 `Ctrl+C`（`SIGINT`/`SIGTERM`）仅停止 Web Gateway，已启动的单库后台与 Worker 保持后台运行，重新执行 `node src/cli.ts web` 即可无损接回。

### 终端对话与独立 CLI 命令

交互终端默认使用 Pi TUI。Enter 发送，Shift+Enter 或 Ctrl+J 换行。后台回执按任务标题显示；/status 列出工单，/show 序号可看详情和来源消息标识，/trace 可查看最近一条可见用户消息的路由。独立运行 say、status、show、trace 时，屏幕显示可读内容，管道和重定向保留 JSON。

有待答问题时按 **Ctrl+R**，用方向键和 Enter 选中问题。编辑器标出目标任务和提交动作。仅因这个问题等待的工单可「回复并继续」，满槽时先排队；用户主动暂停或暂停来源未知时只保存答复。Esc 返回原来的普通草稿；没有选中问题时输入的一律按普通对话分流。/exit 退出界面，宿主继续工作。

重连按本机终端视图和仓库分别记录已读位置，/history 可逐页回看更早的消息。可用 ORCH_VIEW_ID 为同一个阅读视图设置稳定名称；不同并发终端使用各自的视图。旧宿主会显示兼容模式，仍可查看工单或使用原有控制命令。要启用定向答复，在空闲时用同一绑定和状态目录 stop，再用本版本 chat 启动。已有暂停原因无法确认时保留人工恢复。

```sh
node src/cli.ts say '修一下邮件地址校验，先复现问题，再修复并发 PR。'
node src/cli.ts status
node src/cli.ts show TICKET_ID
node src/cli.ts trace TRIGGER_ID
node src/cli.ts reassess TRIGGER_ID
node src/cli.ts track-pr TICKET_ID 123
node src/cli.ts clear-excerpts TICKET_ID
node src/cli.ts role-model worker deepseek-flash
node src/cli.ts revoke
node src/cli.ts stop
```

`track-pr` 将绑定仓库的一个 PR 作为上下文跟踪。已结束工单的原文、Decision、Mandate、报告和交付收据仍能通过 `trace`（支持按 Trigger、Ticket 或 Initiative 双向追溯）查询。推送和建 PR 是独立的宿主写操作，可在两步之间撤权。停止后台后再次连接会触发恢复对账。当前 SQLite 宿主增量格式版本为 `6`（`PRAGMA user_version = 6`，增量涵盖 MVP-1 编排/评估/豁免/门禁表与 MVP-2 修订/验证表）；当旧版 `v3` / `v4` / `v5` 数据库升级至 `v6` 时，宿主在 `prepareStore()` 打开前会自动通过 `VACUUM INTO` 在状态目录生成权限 `0600` 的 `store.sqlite.v<N>-<uuid>.backup` 只读快照且零改动原有 `domain_*` 表结构（若检测到更高版本如 `v7` 则 fail-closed 拒绝打开）。如需人工升级前备份或回滚：先执行 `stop` 并确认后台退出，再备份/恢复兼容的 `.v<N>-*.backup`（重命名回 `store.sqlite`）、绑定配置及会话卷，核对远端已发生的写入与 PR 状态后再继续。

默认状态目录为 `~/.local/state/codex-orchestration` 下以仓库标识计算的子目录。同一绑定使用同一个状态根。`ORCH_CONFIG` 或 `--config` 可指定绑定路径，独立验收环境可用 `ORCH_STATE_ROOT` 指向另一处私有状态根。请保留实例信息文件和模型服务目录的原有权限。

## 集成验证

`npm test` 运行离线用例。设置 `CODEX_TEST_BIN` 为已验证的绝对可执行路径可启动真实本机 App Server 并使用可控响应服务。设置 `ORCH_TEST_IMAGE` 可运行真实容器用例。下列完整组合还会使用专用 DeepSeek 凭据发起真实模型调用。

```sh
CODEX_TEST_BIN=/absolute/path/to/codex \
CODEX_LIVE_DEEPSEEK=1 \
ORCH_TEST_IMAGE=orch-local/codex-node:0.171.0 \
ORCH_DEEPSEEK_LIVE=1 npm test
```
