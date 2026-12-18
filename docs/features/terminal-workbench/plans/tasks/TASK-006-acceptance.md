# TASK-006 · tmux PTY 端到端验收、回归、文档与真机走读清单

ID: TASK-006
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001、FR-006、FR-007、NFR-001、NFR-002、NFR-003、OBS-001、SEC-003、AC-001、AC-002、AC-003、AC-004、AC-005、AC-006、AC-007
Depends on: TASK-005
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地 Codex 开发者（tester 与文档），同一工作树内可附加只读审阅代理
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2–3 个实现、验证与修正回合，另加发起人真机走读
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: 0404588ba524e25244ec1dd62dcabc3f8ce55383，从 TASK-005 交接修订续接且须已通过 GATE-002
Branch: work/terminal-workbench
Worktree: 相邻目录 codex-orchestration-terminal-workbench，单写入者
Expected write set: 新建 tests/workbench-pty.test.ts、README.md（工作台用法、多仓库配置、回退开关章节）、新建 docs/features/terminal-workbench/acceptance.md
Protected files/surfaces: 全部 src/ 生产代码（发现缺陷时停止并回到对应任务）、已批准的 intent.md、spec.md 与 plan.md、docs/project/*
Shared contracts: GATE-001 冻结的宿主命令契约；工作台按键表与命令集合
Delegation level: D2
Monitoring level: M2
Supervision units: 2
Overnight-safe: No
Integration target/owner: work/terminal-workbench 经 GATE-003 后由项目发起人合入 master
Human checkpoint: GATE-003 真机走读与合入批准

## Objective

以真实 CLI 在 tmux 伪终端中验证 `AC-001`～`AC-007`，完成回归与文档，并交付发起人真机走读清单。

## Execution Context

- 依据[规格 v0.1](../../spec.md)「Acceptance Scenarios and Evals」与[主计划](../../plan.md)「Human Checkpoints」。
- 基线观察：`tests/terminal-pty.test.ts` 用 tmux 会话驱动真实 `src/cli.ts`、`serve()` 夹具宿主与代理丢包，并以 `skip: !tmux` 适配无 tmux 环境；`docs/improvements/terminal-chat/acceptance.md` 是现有验收记录格式参照。

## Implementation Boundary

- Must change：`tests/workbench-pty.test.ts` 覆盖 `AC-001`～`AC-007` 可自动化的部分，包括 200 条高频活动注入下的中文草稿与光标保持、80 列窄屏折叠、三个配置（其一权限过宽）下的发现与隔离、`grant` 确认与取消、脱敏与 ANSI 注入、旧宿主兼容、退出后终端主屏恢复、管道模式下 `say`/`status`/`show`/`trace` 的 JSON 与退出码不含 TUI 控制序列；README 更新；`acceptance.md` 记录环境、命令、结果与真机走读清单（中文输入法候选窗、鼠标滚轮、拖选复制、真实 `0.171.0` 会话中观察到的事件类型）。
- May change：测试辅助函数（限测试目录）。
- Must not change：生产代码；已批准文档。

## Planned Steps

1. 编写 PTY 用例，复用既有 tmux 驱动方式。
2. 运行全量 `npm test`，记录结果。
3. 更新 README 与新建 `acceptance.md`。
4. 准备真机走读清单交发起人执行，回填观察结果。

## Tests and Evals

- Commands：`node --test tests/workbench-pty.test.ts`，随后 `npm test`。
- Required cases：规格 `AC-001`～`AC-007` 中可自动化的全部断言；`AC-006` 中的中文输入法与拖选复制、`AC-001` 中真实 `0.171.0` 事件观察由发起人走读。
- Pass thresholds：PTY 用例与全量测试全部通过；走读清单每项有发起人记录的结果。

## Completion Evidence

测试输出；`acceptance.md`；README 变更；发起人走读记录；最终修订号。

## Stop Conditions

验收发现生产代码缺陷时停止，记录复现步骤并回到对应任务修复；需要修改已批准文档；真机走读发现阻塞性中文输入或复制问题时，交发起人决定修复还是先启用回退开关。

## Risks and Escalation

tmux 版本与鼠标配置差异可能导致 PTY 用例不稳定：对时序断言使用等待条件而非固定延时，并在交接中记录 tmux 版本。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接，附 `GATE-003` 证据包，供发起人批准合入。
