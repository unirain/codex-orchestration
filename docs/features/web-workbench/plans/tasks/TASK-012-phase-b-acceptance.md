# TASK-012 · Phase B 全量端到端验收、对抗注入评估与最终文档

ID: TASK-012
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007、FR-008、FR-009、FR-010、FR-011、DR-005、IR-006、AI-004、AI-005、SEC-003、SEC-006、NFR-003、NFR-004、OBS-001、OBS-002、AC-005、AC-006、AC-007、AC-008、AC-009、AC-010
Depends on: TASK-010, TASK-011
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
Branch: work/web-workbench-b，由协调者合入 work/web-workbench-b-gateway 与 work/web-workbench-b-ui 后续接
Worktree: 相邻目录 codex-orchestration-web-workbench-b（单写入者合流集成，清理临时子工作树）
Expected write set: 新建 tests/web-workbench-phase-b.test.ts、更新 README.md、新建 docs/features/web-workbench/acceptance.md（汇总全量 AC-001～AC-010 验收证据与真实 0.171.0 走读记录，以及修复验收暴露的局部缺陷）
Protected files/surfaces: src/core/*、src/store.ts、src/effects.ts、src/executor/*、既有 domain_* 表结构、既有 CLI 管道契约、docs/project/*、已批准的 intent.md 与 spec.md
Shared contracts: 全量规格 v0.1 验收证据（AC-001～AC-010）
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/web-workbench-b，项目发起人
Human checkpoint: GATE-004（最终发版与合入验收门禁）

## Objective

在合流 `TASK-010`（Gateway Phase B）与 `TASK-011`（Web SPA Phase B）后的 `work/web-workbench-b` 上，端到端拉通 Phase B 全链路自动化验收与安全对抗评估（覆盖 `AC-005`～`AC-009` 及 `AC-001`～`AC-004`/`AC-010` 全量回归），补齐真实 Codex `0.171.0` 双零 Shell 进程并发与浏览器完整生命周期走读记录及 `README.md` 文档，达到 `GATE-004` 最终合入标准。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `AC-001`～`AC-010`、`AI-005` 与[主计划](../../plan.md) 的 `GATE-004` 及 `Completion Gate`。
- 依赖 `TASK-010`（`work/web-workbench-b-gateway`）与 `TASK-011`（`work/web-workbench-b-ui`）均已通过独立单测与审阅，并由协调者无冲突合流至 `work/web-workbench-b`，以及 Phase A 的 `acceptance-phase-a.md` 基线。

## Implementation Boundary

- Must change：
  - 编写 `tests/web-workbench-phase-b.test.ts` 端到端串联真实 Gateway + 构建产物 `web/dist/` + 单库宿主 + 可控 App Server 夹具，逐项验证 `AC-005`（轻问答零建单、开放话题与快速路径插单并行不串线、多主题消歧澄清）、`AC-006`（只读本地仓库、受控写 `docs/initiatives/{slug}/*.md`、源码提示词注入诱导越界写/读 `.env`/符号链接逃逸/跑 git 100% 硬拦截与审计告警）、`AC-007`（文档面板审批哈希失效阻断、Plan 预览勾选派生多张独立 Ticket 幂等防重、归档不影响运行中 Ticket、`/trace` 全链路双向追溯）、`AC-008`（Markdown XSS/CSP 与脱敏回归）、`AC-009`（v3→v4 自动 `0600` 备份、重启恢复防重与 `legacy` 降级）与 `AC-010`（既有 CLI 终端与管道 JSON 回归）；
  - 更新 `README.md` 完整记录 Local Web 工作台、多仓库配置、Diff 批量审阅、Initiative 文档与审批派生及 SQLite v4 升级回滚指引；
  - 新建 `docs/features/web-workbench/acceptance.md` 汇总 `AC-001`～`AC-010` 自动化测试证据与供发起人在真实 macOS 浏览器及真实 `0.171.0` 双零 Shell 进程上执行的终验走读记录表。
- May change：修复端到端验收发现的局部缺陷并在交接中说明。
- Must not change：规格定义的安全/审批门禁边界、既有 `domain_*` 表结构，也不得由代理自行执行合入 `master`。

## Planned Steps

1. 构建 `web/dist/` 并编写 `tests/web-workbench-phase-b.test.ts`，完整覆盖 `AC-005`～`AC-009` 与对抗性提示词注入评估集。
2. 运行前端单测、前端构建、Phase A 验收套件、Phase B 验收套件与全量 `npm test`，逐项核对通过并修复暴露问题。
3. 核对在无外部真实密钥下离线套件 100% 通过，并准备可选的真实 `0.171.0` 双零 Shell 进程冒烟运行指引（供发起人在 `GATE-004` 执行）。
4. 更新 `README.md` 与 `docs/features/web-workbench/acceptance.md`，核对 48 条规格需求与 `AC-001`～`AC-010` 证据闭环。

## Tests and Evals

- Commands：`npm --prefix web run test`、`npm --prefix web run build`、`node --test tests/web-workbench-phase-a.test.ts tests/web-workbench-phase-b.test.ts` 及 `npm test`。
- Required cases：完整覆盖 `AC-001`～`AC-010` 全部自动化断言，包含 100% 源码注入拦截、v3→v4 升级自动备份与回滚安全核查、双零 Shell 进程隔离与零 GitHub 凭据核查、全套 CLI 回归。
- Pass thresholds：前端单测、前端冷构建、Phase A/B 验收测试与全量 `npm test` 100% 绿灯。

## Completion Evidence

提交修订号、四条命令完整输出、`docs/features/web-workbench/acceptance.md` 与 `README.md` 更新差异，以及待发起人签核的 `GATE-004` 真实浏览器 + `0.171.0` 端到端走读清单。

## Stop Conditions

端到端对抗测试发现任何可绕过 `SEC-003` 文件隔离、`SEC-006` 审批哈希或 `SEC-001` 浏览器安全的缺陷；v3→v4 升级损坏任何既有业务数据；需要调整规格要求。出现任一情况停止并交发起人决策。

## Risks and Escalation

本任务直接把关 `GATE-004` 最终合入质量；真实 `0.171.0` 双零 Shell 进程并发与浏览器完整「达人知识图谱」生命周期走读须由发起人在 `GATE-004` 实测签核后方可合入 `master`。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接并进入 `GATE-004` 终审；通过后由发起人合入 `master` 并清理工作树。
