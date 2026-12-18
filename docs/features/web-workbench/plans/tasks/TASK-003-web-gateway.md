# TASK-003 · 多仓库配置发现、后台按需拉起与 Local Web Gateway

ID: TASK-003
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001、FR-002、FR-006、FR-011、BR-001、BR-003、DR-002、IR-003、IR-006、SEC-001、SEC-002、SEC-004、SEC-005、NFR-001、NFR-003、NFR-004、OBS-001、AC-001、AC-002、AC-004、AC-009、AC-010
Depends on: TASK-002, GATE-001
Parallel group: PG-PHASE-A-APP
Parallelization class: Parallel-independent
Primary engineer: 项目发起人
Agent role/runtime: 本地后端/安全网关代理（builder-gateway）+ 独立只读安全审阅代理（auditor）
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 3–5 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-a-gateway，自 GATE-001 冻结修订新建，验收通过后合入 work/web-workbench-a
Worktree: 相邻目录 codex-orchestration-web-workbench-a-gateway（与 TASK-004 隔离，独立写入）
Expected write set: src/host/config.ts、新建 src/host/launch.ts、新建 src/web/gateway.ts、新建 src/web/auth.ts、新建 src/web/pool.ts、src/cli.ts（复用 launch 并新增 web 子命令）、新建 tests/config-discovery.test.ts、新建 tests/web-gateway.test.ts
Protected files/surfaces: web/*（归 TASK-004 独占写入，严禁触碰）、src/core/*、src/domain.ts、src/store.ts、src/host/server.ts（单库回环安全不变）、src/host/runtime.ts、src/terminal/*、既有 CLI 子命令输出与退出码
Shared contracts: 严格实现 GATE-001 冻结的 docs/features/web-workbench/api-contract-a.md（同源 /api/v1 REST、/api/v1/stream SSE 与 /auth/exchange 协议）
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: work/web-workbench-a，项目发起人（协调者合流至 TASK-005）
Human checkpoint: 本任务含浏览器安全面（SEC-001），须经只读安全审阅代理核验并由发起人重点抽检鉴权与跨站用例后，与 TASK-004 共同合流进入 TASK-005 与 GATE-002

## Objective

实现受信任多仓库配置发现与后台按需拉起抽取，构建仅绑定 `127.0.0.1` 的薄 Local Web Gateway（一次性令牌换 `HttpOnly; SameSite=Strict` 会话 Cookie + `Host`/`Origin`/`Sec-Fetch-Site`/CSRF + CSP、多库连接池含 `legacy` 降级、`/api/v1` REST 与 SSE 实时推送、静态托管 `web/dist/`），并在 `src/cli.ts` 接入前台 `web` 命令同时保持既有 CLI 零回归。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-001`、`FR-002`、`FR-011`、`BR-001`、`BR-003`、`DR-002`、`IR-003`、`IR-006`、`SEC-001`、`SEC-005`、`NFR-001`、`NFR-003` 与[主计划](../../plan.md) 的 `IMP-002`、`IMP-003`。
- 基线观察：`src/host/config.ts` 的 `loadConfig()` 实现单文件当前用户属主与无组/全局写权限校验；`src/cli.ts` 第 72～92 行内联了单库后台拉起与探测逻辑；单库宿主 `src/host/server.ts` 拒绝一切带 `Origin` 头请求并要求私有 64 位十六进制 Bearer 密钥。
- 依赖 `GATE-001` 冻结的 Phase A 宿主 6 个扩展命令与 `docs/features/web-workbench/api-contract-a.md`；与 `TASK-004`（`web/*`）在 `PG-PHASE-A-APP` 组内零文件重叠并行推进。

## Implementation Boundary

- Must change：
  - `src/host/config.ts` 新增 `discoverBindings()`（支持默认 `binding.json` 加 `repos/*.json` 或 `--config`/`ORCH_CONFIG` 指定文件或目录；逐目录与逐文件做属主、非符号链接、无组/全局写校验；重复 `repository` 全部拒绝并产出告警列表）；
  - 新建 `src/host/launch.ts` 抽出 `connectOrStartHost()` 并在 `src/cli.ts` 复用；
  - 新建 `src/web/auth.ts`、`src/web/pool.ts`、`src/web/gateway.ts`：
    - 仅绑定 `127.0.0.1`（随机端口或 `--port`）；强校验 `Host`、`Origin`/`Sec-Fetch-Site` 与严格 CSP 头；一次性高熵启动令牌（5 分钟过期、单次有效）经 `/auth/exchange` 换 `HttpOnly; SameSite=Strict; Path=/` Cookie 与 CSRF 令牌；全部写接口强制校验 `X-CSRF-Token`；单库 Bearer 密钥严禁进入响应体、Header 或前端静态页；
    - `pool.ts` 维护各仓库独立状态机（`stopped`/`starting`/`connected`/`legacy`/`error`），启动自动连全部已运行库，仅按需拉起默认选中库与显式激活库；单库断连或报错绝不阻塞他库；识别旧宿主自动降级 `legacy`；
    - `/api/v1/...` 代理所有 Phase A 读写命令并校验目标 `repository`；`/api/v1/stream` 以 SSE 推送活跃库 1 秒内与非活跃库 3 秒内增量更新，支持前端按 `afterSeq` / `Last-Event-ID` 断线重连补齐遗漏事件与心跳保活，无客户端连接时自动暂停高频拉取；托管预构建 `web/dist/` 静态产物（未构建时给出明确提示）；
  - `src/cli.ts` 新增 `web` 前台命令（支持可选 `--port` 与 `--no-open` 参数；未传 `--no-open` 时用 macOS `open` 打开含一次性令牌的本机 URL，`Ctrl+C` 仅停 Gateway 不停单库后台）。
- May change：向 `gateway.ts` 提供可编程工厂函数以便测试在不拉起浏览器的情况下执行完整 HTTP/SSE 安全测试。
- Must not change：既有 CLI 子命令的参数解析、TTY 输出、管道 JSON 与退出码；单库宿主 `src/host/server.ts` 安全校验；`src/core/*` 与 SQLite。

## Planned Steps

1. 实现 `discoverBindings()` 与 `src/host/launch.ts`，编写 `tests/config-discovery.test.ts` 验证属主/权限过宽/符号链接拒绝、重复 `repository` 双拒告警与默认选中顺序。
2. 实现 `src/web/auth.ts` 与 `src/web/pool.ts`，覆盖一次性令牌单次消费、Cookie+CSRF、`Host`/`Origin` 拒绝、`legacy` 宿主降级与单库故障隔离。
3. 实现 `src/web/gateway.ts` 的 `/api/v1` REST、SSE 推送流、严格 CSP 与静态产物托管，并在 `src/cli.ts` 接入 `web` 子命令。
4. 编写 `tests/web-gateway.test.ts` 全面验证跨站/DNS Rebinding/重放令牌/缺 CSRF/零单库密钥泄漏/按需拉起/SSE 延迟与旧宿主降级，再运行全量 `npm test`。

## Tests and Evals

- Commands：`node --test tests/config-discovery.test.ts tests/web-gateway.test.ts` 及 `npm test`。
- Required cases：非 `127.0.0.1` `Host` 拒绝；跨站 `Origin` 拒绝；无 Cookie 或缺 `X-CSRF-Token` 写请求 403；一次性启动令牌二次使用拒绝；响应体与 HTML 零单库 Bearer 密钥；权限过宽与冲突配置文件被拒并告警；3 仓库中仅已运行与默认选中库被连接/拉起、未激活库保持 `stopped`；断开仓库 B 不影响仓库 A；旧版宿主自动置 `legacy`；活跃库活动增量 1 秒内经 SSE 到达；既有 CLI 管道 JSON 与退出码不变。
- Pass thresholds：全部测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、改动文件清单、全部测试输出、`/api/v1` 与 SSE 事件载荷契约文档片段，以及跨站/CSP/Cookie 响应头实测摘录。

## Stop Conditions

无法在不降低 `SEC-001` 浏览器安全强度的前提下实现同源鉴权或 SSE；改动波及既有 CLI 管道 JSON 输出；需要修改单库宿主 `server.ts` 放松 `Origin` 拒绝策略。出现任一情况暂停并上报发起人。

## Risks and Escalation

本任务直接面对本机浏览器安全边界（`SEC-001`、`SEC-005`），设 `D2/M2` 与 4 监督单位；实现后须经只读安全审阅代理逐项核对 `SEC-001`/`SEC-005` 并由项目发起人复核，确认无契约漂移后再与 `TASK-004` 合流至 `TASK-005`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接：实际修订、文件列表、与 `api-contract-a.md` 一致性核对、测试输出与遗留风险。协调者将其与 `TASK-004` 合流至 `work/web-workbench-a` 后解锁 `TASK-005`。
