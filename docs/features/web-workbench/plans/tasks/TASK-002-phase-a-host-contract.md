# TASK-002 · 宿主 Phase A 契约：聚合视图、只读 Diff、批量批注与闭环控制

ID: TASK-002
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-004、FR-005、FR-006、BR-002、BR-004、BR-005、BR-008、DR-003、DR-004、IR-001、SEC-002、SEC-004、AI-001、AI-003、AI-005、OBS-002、AC-002、AC-003、AC-004、AC-008
Depends on: TASK-001
Parallel group: None
Parallelization class: Sequential
Primary engineer: 项目发起人
Agent role/runtime: 本地开发者代理（builder）+ 独立只读安全与回归审阅代理（auditor）
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 3–5 个实现、验证与修正回合
Execution location: Local
Repository: unirain/codex-orchestration
Base revision: f5c922f7fc44badf4a4290620bcad0bfcabd002e
Branch: work/web-workbench-a，自 TASK-001 提交续接
Worktree: 相邻目录 codex-orchestration-web-workbench-a（单写入者，审阅代理只读共享）
Expected write set: 新建 src/host/changes.ts、新建 src/host/review.ts、src/host/chat.ts、src/host/runtime.ts（新增 6 个命令分派）、新建 docs/features/web-workbench/api-contract-a.md（冻结 Phase A /api/v1 REST 与 SSE 共享契约供并行前后端消费）、新建 tests/workbench-host-contract.test.ts、新建 tests/review-submit.test.ts
Protected files/surfaces: src/core/*（不改领域不变量）、src/store.ts、src/effects.ts、src/executor/*、src/host/storage.ts（维持 formatVersion = 3）、src/host/delivery.ts（只复用不改交付语义）、src/host/github.ts、既有命令请求响应契约、src/terminal/*
Shared contracts: Phase A 单库宿主 6 个扩展命令（workbench-view、workbench-activity、ticket-changes、review-submit、retry、grant-check）以及 Phase A 同源 /api/v1 REST 与 /api/v1/stream SSE 共享契约（docs/features/web-workbench/api-contract-a.md）
Delegation level: D3
Monitoring level: M2
Supervision units: 3
Overnight-safe: No
Integration target/owner: work/web-workbench-a，项目发起人
Human checkpoint: GATE-001（Phase A 宿主契约与 /api/v1 共享接口契约冻结，放行 PG-PHASE-A-APP 双轨并行）

## Objective

在单库宿主回环管理接口上补齐 Phase A 所需的聚合只读视图、增量活动查询、基于只读临时索引的工作区 `baseTree` 与有界 Diff、带幂等及陈旧/暂停护栏的批量行级批注提交（`review-submit`）、受控 `retry` 与只读 `grant-check`，保持零既有命令破坏与 `formatVersion = 3` 兼容。

## Execution Context

- 依据[规格 v0.1](../../spec.md) 的 `FR-004`～`FR-006`、`BR-004`、`BR-005`、`BR-008`、`DR-003`、`DR-004`、`IR-001`、`SEC-002`、`SEC-004` 与[主计划](../../plan.md)。
- 基线观察：`src/host/delivery.ts` 的 `localGit()` 与 `src/host/runtime.ts` 的 `Host.tree()` 已示范隔离环境变量与临时 `GIT_INDEX_FILE` 计算含未跟踪文件的树哈希；`src/host/chat.ts` 的 `answer()` 示范了稳定幂等键、目标仓库校验、暂停原因检查与 `domain_trigger` 定向投递模式；`src/host/runtime.ts` 已有 `remote.verify()`、`canRetry()` 与 `host_recovery` 检查。
- 依赖 `TASK-001` 提供的 `ActivityFeed` 只读查询与导出的统一 `redact()`。

## Implementation Boundary

- Must change：
  - 新建 `src/host/changes.ts`：只读临时索引计算 `state`（`ok`/`no-git`/`missing`）、`baseTree`、变更文件列表（路径、状态、增删行）、按文件读取 64 KiB 上限脱敏 Diff 与全工单 256 KiB 聚合预览并标 `truncated`，绝不改工作区或 Git 索引；
  - 新建 `src/host/review.ts`：实现 `review-submit`（校验 `repo`、稳定幂等键 `id`、开放工单、批注非空与结构合法、可选 `strategy` 下的 `baseTree` 冲突检测、人工暂停优先权——暂停态仅保存批注并维持暂停不解除），将整批批注打包为带文件/行号/摘录/基准的结构化定向 Input 投递原工单原 Mandate（不触发新 Eval）并落持久化幂等回执；
  - 扩展 `src/host/chat.ts` 与 `src/host/runtime.ts`：接入 `workbench-view`、`workbench-activity`、`ticket-changes`、`review-submit`、`retry`（仅开放且 `failed`/`blocked` 且 `canRetry` 且非 `host_recovery`）与 `grant-check`（只读返回仓库名、专用账号与 `remote.verify()` 结果，不改 `allow-write`）；
  - 新建 `docs/features/web-workbench/api-contract-a.md`：精确冻结 Phase A `/auth/exchange`、`/api/v1/repos`、`/api/v1/repos/:repoKey/...` 与 `/api/v1/stream` SSE（含 `afterSeq`/`Last-Event-ID`、错误码与脱敏载荷示例），作为 `GATE-001` 后 `TASK-003`（Gateway）与 `TASK-004`（Web SPA）并行开发的唯一契约基线。
- May change：在 `ChatHost` 既有初始化路径使用幂等表（与 `chat_answer` 同类）记录 `review-submit` 幂等回执，确保不提升 `formatVersion` 且旧表无改动。
- Must not change：任何既有命令（`say`、`answer`、`chat-view`、`chat-events`、`status`、`show`、`trace`、`grant`、`revoke`、`pause`、`resume` 等）的既有响应字段与语义；`src/core/*` 既有授权与 Mandate 规则；`formatVersion = 3` 与全部 `domain_*` 表结构。

## Planned Steps

1. 实现 `src/host/changes.ts`，覆盖 Git 正常、含未跟踪文件、非 Git 准备模式与目录缺失四种场景，并完成 64 KiB/256 KiB 截断与 `redact()` 脱敏。
2. 实现 `src/host/review.ts` 的 `review-submit`：幂等回执（同键同载荷返原回执、同键异载荷拒绝）、`baseTree` 冲突拒绝（`strict` 模式返回最新 `baseTree` 不丢草稿）、人工暂停态仅保存且不解除暂停、已结束工单拒绝、正常开放工单单次定向投递原 Mandate 且零新增 Eval。
3. 在 `src/host/chat.ts` 与 `src/host/runtime.ts` 接入 `workbench-view`、`workbench-activity`、`ticket-changes`、`review-submit`、`retry` 与 `grant-check`，对 `repo` 字段做绑定一致性校验。
4. 沉淀 `docs/features/web-workbench/api-contract-a.md`，逐接口给出请求/响应 JSON 与 SSE 事件载荷示例及错误码约定，确保前后端并行零歧义。
5. 编写 `tests/workbench-host-contract.test.ts` 与 `tests/review-submit.test.ts` 覆盖全部正向、冲突、幂等、暂停优先、脱敏与零新增模型 turn 断言，运行 `npm test` 回归。

## Tests and Evals

- Commands：`node --test tests/workbench-host-contract.test.ts tests/review-submit.test.ts` 及 `npm test`。
- Required cases：`ticket-changes` 对工作树零修改、准确产出 `baseTree` 与 64/256 KiB 截断及密钥脱敏；`review-submit` 批量 3 条批注仅产生 1 次定向 Input、零新 Eval、幂等重试不重复投递、`baseTree` 漂移在 `strict` 模式返回冲突且不投递、`force-with-context` 附带原基准成功投递、人工暂停工单仅保存且仍保持暂停、已结束工单拒绝；`retry` 拒绝 `host_recovery` 与非可重试工单；`grant-check` 只读不写 `allow-write`；只读接口调用零新增 `host_turns`。
- Pass thresholds：全部新增测试与全量 `npm test` 100% 通过。

## Completion Evidence

提交修订号、6 个新增命令的脱敏请求/响应 JSON 示例、完整测试输出，以及 `PRAGMA user_version` 维持 `3` 的核查记录。

## Stop Conditions

发现批量批注投递无法在不破坏 `src/core/` 既定 Mandate 或 Eval 不变量的情况下接入；`localGit` 临时索引对真实工作区产生副作用；需要修改 `formatVersion` 或既有命令返回结构。出现任一情况暂停并上报发起人。

## Risks and Escalation

`review-submit` 直接触及工单输入与人工暂停优先权，风险中高（M2 主动评审）；若定向 Input 与 `Engine` 现有唤醒/订阅逻辑存在边界冲突，立即暂停并交发起人确认是否需调整策略。

## Required Handoff

按[执行报告模板](../../../../../.agents/skills/plan-readiness/assets/templates/agent-execution-report.md)交接并进入 `GATE-001` 评审；经只读审阅代理核对无受保护面回归且由发起人冻结 6 个宿主命令与 `api-contract-a.md` 后，并行解锁 `TASK-003` 与 `TASK-004`（`PG-PHASE-A-APP`）。
