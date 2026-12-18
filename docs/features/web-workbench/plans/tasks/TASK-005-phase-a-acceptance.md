# TASK-005 · Phase A 端到端集成验收、清理旧草案与 CLI 回归

ID: TASK-005
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001、FR-002、FR-003、FR-004、FR-005、FR-006、FR-011、SEC-001、SEC-002、SEC-004、SEC-005、NFR-001、NFR-002、NFR-003、NFR-004、OBS-001、AC-001、AC-002、AC-003、AC-004、AC-008、AC-010
Depends on: TASK-003, TASK-004
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: 项目发起人
Agent role/runtime: 本地集成与验收代理（builder-verifier）+ 独立只读安全审阅代理（auditor）
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–3 个验证、修复与文档回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-a，由协调者合入 work/web-workbench-a-gateway 与 work/web-workbench-a-ui 后续接
Worktree: 相邻目录 codex-orchestration-web-workbench-a（单写入者合流集成，清理临时子工作树）
Expected write set: 新建 tests/web-workbench-phase-a.test.ts、移除旧草案 docs/features/terminal-workbench/（按 DEC-003）、更新 README.md、新建 docs/features/web-workbench/acceptance-phase-a.md（以及修复验收中暴露的缺陷）
Protected files/surfaces: src/core/*、src/store.ts、src/effects.ts、src/executor/*、src/host/storage.ts（维持 formatVersion = 3）、既有 CLI 管道契约、docs/project/*、已批准的 intent.md 与 spec.md
Shared contracts: Phase A 全链路验收证据（AC-001～AC-004、AC-008、AC-010）
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/web-workbench-a，项目发起人
Human checkpoint: GATE-002（Phase A 里程碑与真机浏览器走读门禁，通过后合入 master）

## Objective

端到端拉通「真实 Local Web Gateway + 构建产物 `web/dist/` + 多个夹具单库宿主 + 可控 Codex App Server 夹具」全链路自动化验收，覆盖 `AC-001`～`AC-004`、`AC-008` 与 `AC-010`，按 `DEC-003` 移除旧 `docs/features/terminal-workbench/` 目录，并补齐 Phase A 使用说明与真机浏览器走读清单，达到 `GATE-002` 可合入 `master` 标准。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `AC-001`～`AC-004`、`AC-008`、`AC-010`、`DEC-003` 与[主计划](../../plan.md) 的 `GATE-002`。
- 依赖 `TASK-003`（`work/web-workbench-a-gateway`）与 `TASK-004`（`work/web-workbench-a-ui`）均已通过独立单测与审阅，并由协调者无冲突合流至 `work/web-workbench-a`。
- 仓库既有的离线测试与夹具模式见 `tests/host-*.test.ts`、`tests/terminal-pty.test.ts` 与 `tests/fixtures/`。

## Implementation Boundary

- Must change：
  - 编写 `tests/web-workbench-phase-a.test.ts` 端到端串联真实多仓库配置发现、Gateway 鉴权握手、跨站/令牌拒绝、SSE 实时活动流与 200 条高频压测、本地 Diff 查看与批量行级批注提交（验证单次续接 Worker、零新 Eval、幂等防重、`baseTree` 冲突与人工暂停优先）、定向答复/暂停/继续/重试/切模型/`grant` 二次确认与 `revoke`、关闭断开后后台继续与重启 Gateway 重连恢复、`legacy` 旧宿主降级、脱敏与 CSP 验证以及既有 CLI 管道 JSON/退出码回归；
  - 按 `DEC-003` 移除旧草案 `docs/features/terminal-workbench/` 目录；
  - 更新 `README.md` 补充 `web` 命令、多仓库配置目录与前端构建说明；新建 `docs/features/web-workbench/acceptance-phase-a.md` 记录测试环境、命令输出与供发起人在真实 Safari/Chrome 及真实 `0.171.0` 上执行的走读清单。
- May change：修复验收测试暴露出的 Phase A 宿主、网关或前端局部缺陷，并在交接中逐项说明。
- Must not change：规格定义的行为边界、SQLite `formatVersion = 3`、`src/core/*` 不变量，也不得由代理自行执行合入 `master`。

## Planned Steps

1. 构建 `web/dist/` 并编写 `tests/web-workbench-phase-a.test.ts`，逐项映射 `AC-001`、`AC-002`、`AC-003`、`AC-004`、`AC-008` 与 `AC-010`。
2. 运行全套后端、前端与端到端验收测试，修复发现的集成问题。
3. 移除旧草案目录 `docs/features/terminal-workbench/` 并核对工作区状态干净。
4. 更新 `README.md` 与 `docs/features/web-workbench/acceptance-phase-a.md`（附真实浏览器中文 IME、Diff 批注、`grant` 弹层与 `0.171.0` 事件走读检查表）。

## Tests and Evals

- Commands：`npm --prefix web run test`、`npm --prefix web run build`、`node --test tests/web-workbench-phase-a.test.ts` 及 `npm test`。
- Required cases：完整覆盖 `AC-001`（鉴权/跨站/多库隔离/非法配置）、`AC-002`（SSE 1s/3s 实时流/50 条与 4 KiB 截断/零新增 turn）、`AC-003`（Diff 批量批注/零新 Eval/幂等/`baseTree` 冲突/暂停保护）、`AC-004`（控制闭环/`grant` 二次确认/离线重连）、`AC-008`（全链路脱敏/XSS 与 CSP/200 条高频压测）、`AC-010`（既有 CLI 终端与管道 JSON 回归）。
- Pass thresholds：全部自动化测试与构建 100% 绿灯，无跳过核心用例。

## Completion Evidence

提交修订号、四条命令完整输出、`docs/features/terminal-workbench/` 清理核对、`acceptance-phase-a.md` 与待发起人执行的 `GATE-002` 真机走读清单。

## Stop Conditions

端到端验收发现需变更规格契约、放松安全校验或修改 SQLite `formatVersion` 的根因问题；既有 CLI 管道测试回归失败无法局部修复。出现任一情况停止并交发起人决策。

## Risks and Escalation

本任务直接把关 `GATE-002` 合入 `master` 的里程碑质量；任何未解告警或真机走读阻塞项须显式列明，不得静默绕过。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接并进入 `GATE-002` 评审；待发起人完成真机走读并合入 `master` 后，再基于新 `master` 并行启动 Phase B 底座（`TASK-006` 与 `TASK-007`）。
