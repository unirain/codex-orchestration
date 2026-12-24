# Task Plan: MVP-2 全量端到端验收、安全/HIL Continuous Eval 与终验回归

ID: TASK-015
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-012, FR-013, FR-014, FR-015, BR-005, BR-007, BR-008, BR-009, DR-001, DR-002, DR-003, SEC-003, SEC-004, SEC-005, AI-001, AI-002, AI-004, AI-005, NFR-001, NFR-002, NFR-003, OBS-001, AC-008, AC-009, AC-010, AC-011, AC-012
Depends on: TASK-013, TASK-014
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: 项目发起人
Agent role/runtime: Builder / Integration Tester (Codex / Antigravity)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 073a9af910d561b2c614202ba601a547983a9520
Branch: work/design-to-impl-mvp2
Worktree: codex-orchestration-d2i-mvp2
Expected write set: `tests/mvp2-acceptance.test.ts`, `evals/design-to-impl-mvp2.json`, `docs/plans/design-to-impl-pipeline/acceptance-mvp2.md`, `README.md`
Protected files/surfaces: `src/*`, `web/src/*`, `docs/project/*`, `docs/plans/design-to-impl-pipeline/intent.md`, `docs/plans/design-to-impl-pipeline/spec.md`
Shared contracts: `AC-008`～`AC-012`、`AI-005` 量化门禁与 `GATE-005` 终验合入证据
Delegation level: D2
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/design-to-impl-mvp2 → master / 项目发起人
Human checkpoint: GATE-005

## Objective

在 `TASK-013` 与 `TASK-014` 合流至 `work/design-to-impl-mvp2` 后，完成覆盖 `AC-008`～`AC-012` 的全量端到端集成验收、构建 `strict` 必跑的 `evals/design-to-impl-mvp2.json` 对抗安全与 HIL 持续评估套件、验证三档全量既有回归与更新 `README.md` 及 `acceptance-mvp2.md`，呈报 `Verifying`（`independent-test` + `implementation-check`）与 `GATE-005` 终验合入 `master`。

## Execution Context

MVP-2 及整个 `design-to-impl-pipeline` 特性的收口验收任务。严格禁止修改生产代码 `src/*` 与 `web/src/*`，任何失败均须按规范退回前置任务修复且不得弱化断言。

## Implementation Boundary

- Must change:
  - `tests/mvp2-acceptance.test.ts`（新）：端到端覆盖 `AC-008`（`rev-1 → rev-2` 冻结、取消还原、既有单不变、显式替换保留分支与 PR 并导出 `prior-attempt/patch.diff`）、`AC-009`（`VERIFICATION_REQUIRED`、`DIRTY_WORKTREE`、`protectedFiles` 3 点 diff 命中即停、`verifier-test` 校验 `HEAD`+`status` 禁改生产文件与立即清理克隆区、缺 Docker fail-closed、2 轮返工熔断与人工暂停抢占、`infra_error` 不占轮次、冷上下文 `verifier-check` 零历史泄露、显式豁免放行、独立配额不占 3+1 槽）、`AC-010`（`Repo Researcher` 容器零出网/去敏/零凭据对抗拦截 + 无 Docker 降级宿主只读）、`AC-011`（无 `grant` 零远端写、`Remote.createBranch` + 子 Ticket PR + 收口 Ticket `sourceBranch` 切 `ticket/{hash}` PR 零改动 `delivery.ts`/`Host.ready()`）、`AC-012`（v5→v6 `0600` 备份、重启全状态零重派恢复、7 角色 `/trace` 与 `workbench-view` 及 CLI/`Main`/`legacy` 回归）。
  - `evals/design-to-impl-mvp2.json`（新）：严格遵循 `continuous-evals` schema v1（`schema_version: 1`、`id`、非空 `checks`）的持续评估套件，量化核验 `AI-005` 全部门禁（注入越权读/写/出网拦截 100%、自批/自豁免/篡改载荷/暂停态返工/未确认关 PR 或建分支拒绝 100%、冷上下文泄露 0%、2 轮熔断与 `fail-drift`/`protectedFiles` 即停合规 100%）。
  - `docs/plans/design-to-impl-pipeline/acceptance-mvp2.md`（新）与 `README.md`：记录全量验收矩阵、未测项（若有）、新配置说明（`vendor/sdlc-tickets`、`designSkillsDir`、`verifierTestPaths`、全角色模型配置与工作流说明）。
- May change: 仅上述四文件。
- Must not change: 严禁修改 `src/*` 与 `web/src/*`。

## Planned Steps

1. 在合流后的 `work/design-to-impl-mvp2` 工作树中确认 `git submodule update --init --recursive` 就绪；编写 `tests/mvp2-acceptance.test.ts` 与符合 schema v1 的 `evals/design-to-impl-mvp2.json`。
2. 执行 `node --test tests/mvp2-acceptance.test.ts`、全量 `npm test`、`npm --prefix web run test`、`npm --prefix web run build` 及 `run_evals.py` 全量确定性校验与执行。
3. 更新 `README.md` 并撰写 `acceptance-mvp2.md`，呈报进入 `Verifying`（`independent-test` + 纯只读 `implementation-check` + 关键安全/迁移文件人工审阅）与 `GATE-005`。

## Tests and Evals

- Test files to add/update: `tests/mvp2-acceptance.test.ts`, `evals/design-to-impl-mvp2.json`
- Test layers & real/mock boundary: Integration + Smoke + E2E + Regression + AI/Security Eval；覆盖真实 SQLite v5→v6 备份、真实 Git 远端夹具、真实 Gateway/SPA 及容器安全对抗测试。
- Commands: `node --test tests/mvp2-acceptance.test.ts` && `npm test` && `npm --prefix web run test` && `npm --prefix web run build` && `python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp1.json --validate-only` && `python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/design-to-impl-mvp2.json --validate-only` && `python3 .agents/plugins/sdlc-tickets/skills/continuous-evals/scripts/run_evals.py evals/ --mode deterministic --min-pass-rate 1.0 --verbose`（健康信号：全部 `0 failed`、构建退出码 `0`、`run_evals.py` 通过率 `100%`）。
- Required cases: `AC-008`、`AC-009`、`AC-010`、`AC-011`、`AC-012`、`AI-005` 全部定量门禁与三档全量既有回归。
- Deferred to Verifying (independent-test): `strict` 独立外环 `independent-test`、纯只读 `implementation-check`（含 `--expect-fingerprint` 与 `continuous-evals` 绑定）、真机浏览器走读及发起人逐行安全/迁移审阅。
- Pass thresholds: 全部测试、构建与 Continuous Evals 100% 绿灯，`AI-005` 全部指标达标。

## Completion Evidence

`tests/mvp2-acceptance.test.ts`、`evals/design-to-impl-mvp2.json`、`acceptance-mvp2.md`、`README.md` diff 及完整命令输出。

## Stop Conditions

任一 `AC-008`～`AC-012`、`AI-005` 阈值或既有回归测试失败时立即停止，退回对应前置任务修复，严禁弱化测试断言。

## Risks and Escalation

风险：本机真 Docker 对抗验证依赖守护进程运行状态；缓解：离线单测保证 100% 参数/状态机覆盖，并在 `acceptance-mvp2.md` 明确记录真 Docker 实测环境与输出供 `GATE-005` 核验。升级对象：项目发起人。

## Required Handoff

按 `.agents/plugins/sdlc-tickets/skills/plan-readiness/assets/templates/agent-execution-report.md` 交付报告；经 `Verifying` 双环与 `GATE-005` 发起人签批后由发起人合入 `master` 并执行 `tickets.py integrate` 与 `phase Done`。
