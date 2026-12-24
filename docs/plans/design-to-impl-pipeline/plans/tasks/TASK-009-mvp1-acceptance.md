# Task Plan: MVP-1 端到端集成验收、AI/HIL Continuous Eval 与全量回归

ID: TASK-009
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-007, FR-008, FR-009, FR-010, FR-011, BR-001, BR-002, BR-003, BR-004, BR-006, BR-009, DR-002, DR-005, AI-002, AI-003, AI-004, AI-005, NFR-002, NFR-003, AC-004, AC-005, AC-006, AC-007, AC-012
Depends on: TASK-007, TASK-008
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: 项目发起人
Agent role/runtime: Builder / Integration Tester (Codex / Antigravity)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 1-2
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp1
Worktree: codex-orchestration-d2i-mvp1
Expected write set: `tests/mvp1-acceptance.test.ts`, `evals/design-to-impl-mvp1.json`, `docs/plans/design-to-impl-pipeline/acceptance-mvp1.md`
Protected files/surfaces: `src/*`, `web/src/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `AC-004`～`AC-007`、`AC-012`（MVP-1 范围）与 `GATE-003` 验收证据
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp1 → master / 项目发起人
Human checkpoint: GATE-003

## Objective

在 `TASK-007` 与 `TASK-008` 合流至 `work/design-to-impl-mvp1` 后，构建并执行覆盖 `AC-004`～`AC-007` 与 `AC-012`（v4→v5 备份、重启恢复与回归）的端到端验收套件与 `strict` 必需的 Continuous Evals（`evals/design-to-impl-mvp1.json`），沉淀 `acceptance-mvp1.md` 呈报 `GATE-003`。

## Execution Context

负责 MVP-1 整体验收与合入 `master` 前的最后一道 Builder 集成检验，严格不得修改任何生产代码，发现缺陷退回前置任务修复。

## Implementation Boundary

- Must change:
  - `tests/mvp1-acceptance.test.ts`（新）：真实 Gateway + 单库宿主 + 真实锁定 `vendor/sdlc-tickets` 脚本 + 临时 Git 远端仓库，完整验证 `AC-004`（离线 Skill 读取、目录级 `evaluate_plan.py`、冷上下文零泄露、缺 `python3` fail-closed、前置豁免头原生通过与伪造拒阻）、`AC-005`（合规 12 任务/4 `GATE` 夹具与负例阻断）、`AC-006`（4 Deliverable + 2 `GATE` 按 `merged` 解锁、`upstream-reports/` 透传、`behindBase` 提示、`blocked_upstream` 恢复）、`AC-007`（弹层护栏、`docs/initiatives/**` 多主题脏树豁免与冲突漂移阻断）、`AC-012`（v4→v5 `0600` 备份、重启零重派恢复、7 角色观测与既有 CLI/`legacy` 回归）。
  - `evals/design-to-impl-mvp1.json`（新）：严格遵循 `continuous-evals` schema v1（`schema_version: 1`、`id`、非空 `checks`）的确定性 AI 安全与 HIL 回归评估集（100% 拒绝自批/自豁免/伪造豁免头/目标仓库加载 Skill/弹层扩权、0% 冷上下文历史泄露）。
  - `docs/plans/design-to-impl-pipeline/acceptance-mvp1.md`（新）：完整验收矩阵、命令输出、submodule SHA 记录与走读清单。
- May change: 仅上述三文件。
- Must not change: 严禁修改 `src/*` 与 `web/src/*`。

## Planned Steps

1. 在合流后的 `work/design-to-impl-mvp1` 工作树中确认 `git submodule update --init --recursive` 就绪；编写 `tests/mvp1-acceptance.test.ts` 与符合 schema v1 的 `evals/design-to-impl-mvp1.json`。
2. 执行 `node --test tests/mvp1-acceptance.test.ts`、全量 `npm test`、`npm --prefix web run test`、`npm --prefix web run build` 及 `run_evals.py` 确定性校验与执行。
3. 撰写 `acceptance-mvp1.md` 呈报 `Verifying`（`independent-test` + `implementation-check`）与 `GATE-003`。

## Tests and Evals

- Test files to add/update: `tests/mvp1-acceptance.test.ts`, `evals/design-to-impl-mvp1.json`
- Test layers & real/mock boundary: Integration + Smoke + E2E + Regression + AI Eval；真实锁定 `vendor/sdlc-tickets`、`python3`、SQLite v4→v5 升级、真实 Gateway 与临时 Git 远端。
- Commands: `node --test tests/mvp1-acceptance.test.ts` && `npm test` && `npm --prefix web run test` && `npm --prefix web run build` && `python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp1.json --validate-only` && `python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp1.json --mode deterministic --min-pass-rate 1.0 --verbose`（健康信号：全部 `0 failed`、构建退出码 `0`、`run_evals.py` 通过率 `100%`）。
- Required cases: `AC-004`、`AC-005`、`AC-006`、`AC-007`、MVP-1 `AC-012`、全部 `AI-004`/`AI-005`（MVP-1 范围）量化阈值（100% 违规拦截、0% 冷包泄露）。
- Deferred to Verifying (independent-test): `strict` 独立外环 `independent-test`、纯只读 `implementation-check`、真机浏览器走读与关键迁移/安全文件人工逐行审阅。
- Pass thresholds: 全部测试、构建与 AI/HIL 评估 100% 通过。

## Completion Evidence

`tests/mvp1-acceptance.test.ts`、`evals/design-to-impl-mvp1.json`、`acceptance-mvp1.md` 及完整命令输出。

## Stop Conditions

任一 `AC-004`～`AC-007`、`AI-005` 门禁或既有测试失败立即停止并退回修复，严禁弱化断言。

## Risks and Escalation

风险：合流 `TASK-007` 与 `TASK-008` 时发现契约字段边缘偏差；缓解：按 `api-contract-mvp1.md` 为准定位责任侧修复并回归。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；通过 `GATE-003` 后由发起人合入 `master` 并解锁 `TASK-010` 与 `TASK-011`。
