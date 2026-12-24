import { WorkbenchApiClient } from '../api/client.ts'
import type { EventSourceFactory, EventSourceLike } from '../api/sse.ts'
import {
  ALL_ROLES,
  PLAN_BUNDLE_DOC_PATH,
  type ActivityDetailEntry,
  type ActivitySummary,
  type BaseDriftResult,
  type ChatEvent,
  type ConfigWarning,
  type DebugTraceDetail,
  type GrantCheckResponse,
  type InitiativeDeliverable,
  type InitiativeDetailResponse,
  type InitiativeEvalRecord,
  type InitiativeGate,
  type InitiativeListItem,
  type InitiativePlanPreviewResponse,
  type InitiativeRevision,
  type InitiativeSpawnDeliverableInput,
  type InitiativeSpawnTaskInput,
  type InitiativeWaiver,
  type IntegrationBranchMode,
  type PlanDeliverableNode,
  type PlanGateNode,
  type RepoSummary,
  type RevisionDraftStage,
  type Role,
  type TicketChangesResponse,
  type TicketVerificationRecord,
  type TicketVerifyStatusResponse,
  type TraceResponse,
  type WorkbenchView,
  type WorktreePreflightResult,
} from '../types.ts'

export class MockEventSource implements EventSourceLike {
  readonly url: string
  onopen: ((ev: Event) => unknown) | null = null
  onerror: ((ev: Event) => unknown) | null = null
  private listeners = new Map<string, Array<(ev: MessageEvent) => void>>()
  closed = false

  constructor(url: string) {
    this.url = url
  }

  addEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(listener)
    this.listeners.set(type, arr)
  }

  emitOpen(): void {
    this.onopen?.(new Event('open'))
  }

  emitError(): void {
    this.onerror?.(new Event('error'))
  }

  emit(type: string, payload: unknown, lastEventId = ''): void {
    const arr = this.listeners.get(type) ?? []
    const ev = new MessageEvent(type, {
      data: JSON.stringify(payload),
      lastEventId,
    })
    for (const fn of arr) fn(ev)
  }

  close(): void {
    this.closed = true
  }
}

export interface RecordedCall {
  method: string
  url: string
  body?: Record<string, unknown>
  headers?: Record<string, string>
}

export interface ContractFixtureState {
  repos: RepoSummary[]
  configWarnings: ConfigWarning[]
  canManageBindings?: boolean
  manageDisabledReason?: string
  pickedDirectoryPath?: string
  workbenches: Record<string, WorkbenchView>
  chatEvents: Record<string, ChatEvent[]>
  activities: Record<string, ActivityDetailEntry[]>
  changes: Record<string, Record<string, TicketChangesResponse>>
  grantCheckResponses: Record<string, GrantCheckResponse>
  grantCheckDelayMs?: number
  reviewConflictTrees?: Record<string, string>
  initiatives?: Record<string, InitiativeDetailResponse[]>
  planPreviews?: Record<string, InitiativePlanPreviewResponse>
  traces?: Record<string, TraceResponse>
  debugTraces?: Record<string, DebugTraceDetail[]>
  ticketVerifications?: Record<string, Record<string, TicketVerifyStatusResponse>>
  spawnDelayMs?: number
  spawnStaleError?: boolean
  spawnBaseDriftConflict?: boolean
  approveErrorByDoc?: Record<string, { status: number; code: string; error: string }>
  evalResponses?: Record<string, { status: 'ready' | 'needs_human_decision' | 'max_rounds_reached' | 'infra_error' | 'not_ready'; eval: InitiativeEvalRecord }>
  expectedToken?: string
  csrfToken: string
}

export function createDefaultFixtureState(): ContractFixtureState {
  const demoView: WorkbenchView = {
    version: 1,
    legacy: false,
    capabilities: {
      workbenchView: true,
      activity: true,
      changes: true,
      review: true,
      retry: true,
      grantCheck: true,
    },
    stream: 'stream-demo-1',
    repo: 'org/demo',
    instanceId: 'inst-demo-1',
    remoteWrites: false,
    githubAccount: 'bot-account',
    slots: {
      worker: { occupied: 1, limit: 4, standardLimit: 3 },
      design: { active: 0, limit: 2 },
    },
    tokens: { main: 1200, worker: 4800, design: 0 },
    models: { main: 'gpt-5.4', worker: 'gpt-5.4', design: null },
    tickets: [
      {
        id: 'ticket-1',
        title: 'Fix address validation',
        status: 'ready',
        stage: { stage: 'person', action: 'review' },
        canRetry: false,
        mandate: {
          strength: 'explicit',
          policyVersion: 'terminal-1',
          scope: 'Validate email format',
        },
        initiativeId: null,
        deniedTargets: [],
        tests: [
          {
            id: 'test-1',
            ticketId: 'ticket-1',
            assignmentId: 'assignment:ticket-1:0',
            command: 'npm test TOKEN=[REDACTED]',
            commit: 'abc1234',
            dirty: false,
            image: 'sha256:abc',
            startedAt: 1797581000000,
            endedAt: 1797581005000,
            status: 'passed',
            exitCode: 0,
            excerpt: null,
            truncated: false,
            cleared: false,
          },
        ],
        pulls: [{ number: 42, settled: false }],
        deliveries: [],
        tokens: 4800,
        createdAt: '2026-12-18T08:00:00.000Z',
        updatedAt: '2026-12-18T08:05:00.000Z',
      },
      {
        id: 'ticket-2',
        title: 'Paused ticket for review protection',
        status: 'paused',
        pauseCause: 'manual',
        stage: { stage: 'working' },
        canRetry: false,
        mandate: { scope: 'Handle edge case' },
        initiativeId: null,
        deniedTargets: [],
        tests: [],
        pulls: [],
        deliveries: [],
        tokens: 900,
      },
    ],
    activeInitiatives: [],
    latestActivitySeq: 18,
    latestChatSeq: 2,
    faults: [],
    deniedTargets: [],
  }

  return {
    csrfToken: 'csrf-secret-hex-001',
    expectedToken: 'launch-token-64bytes',
    repos: [
      {
        repoKey: 'org__demo',
        repository: 'org/demo',
        state: 'connected',
        defaultSelected: true,
        legacy: false,
        capabilities: { ...demoView.capabilities },
        instanceId: 'inst-demo-1',
        remoteWrites: false,
        githubAccount: 'bot-account',
        runningTickets: 1,
        activeInitiatives: 0,
        attentionCount: 0,
        faultCount: 0,
      },
      {
        repoKey: 'org__legacy',
        repository: 'org/legacy',
        state: 'legacy',
        defaultSelected: false,
        legacy: true,
        legacyReason: 'Host does not support workbench commands',
        capabilities: {
          workbenchView: false,
          activity: false,
          changes: false,
          review: false,
          retry: false,
          grantCheck: false,
        },
        instanceId: null,
        remoteWrites: false,
        githubAccount: null,
        runningTickets: 0,
        activeInitiatives: 0,
        attentionCount: 0,
        faultCount: 0,
      },
      {
        repoKey: 'org__idle',
        repository: 'org/idle',
        state: 'stopped',
        defaultSelected: false,
        legacy: false,
        capabilities: {
          workbenchView: false,
          activity: false,
          changes: false,
          review: false,
          retry: false,
          grantCheck: false,
        },
        instanceId: null,
        remoteWrites: false,
        githubAccount: 'bot-account',
        runningTickets: 0,
        activeInitiatives: 0,
        attentionCount: 0,
        faultCount: 0,
      },
    ],
    configWarnings: [
      {
        path: '/Users/me/.config/codex-orchestration/repos/bad.json',
        reason: 'Config file must not be group/world writable',
      },
    ],
    workbenches: {
      org__demo: demoView,
      org__legacy: {
        version: 1,
        legacy: true,
        legacyReason: 'Host does not support workbench commands',
        capabilities: {
          workbenchView: false,
          activity: false,
          changes: false,
          review: false,
          retry: false,
          grantCheck: false,
        },
        stream: 'stream-legacy',
        repo: 'org/legacy',
        instanceId: null,
        remoteWrites: false,
        githubAccount: null,
        tickets: [
          {
            id: 'legacy-1',
            title: 'Legacy ticket status',
            status: 'running',
          },
        ],
        activeInitiatives: [],
        latestActivitySeq: 0,
        latestChatSeq: 1,
        faults: [],
      },
    },
    chatEvents: {
      org__demo: [
        { seq: 1, id: 'u1', kind: 'user', text: '修复邮箱校验逻辑' },
        {
          seq: 2,
          id: 'ack1',
          kind: 'accepted',
          text: '已接单，正在修复邮箱校验逻辑。',
          ticket: 'ticket-1',
        },
      ],
      org__legacy: [
        { seq: 1, id: 'lu1', kind: 'user', text: '旧仓库状态查看' },
      ],
    },
    activities: {
      org__demo: [
        {
          seq: 18,
          instanceId: 'inst-demo-1',
          owner: 'ticket-1',
          kind: 'command',
          status: 'completed',
          summary: 'Command completed: npm test (exit 0)',
          startedAt: 1797581000000,
          endedAt: 1797581005000,
          durationMs: 5000,
          hasDetail: true,
          truncated: false,
          detail: 'Authorization: [REDACTED]\nAll 12 tests passed',
        },
      ],
    },
    changes: {
      org__demo: {
        'ticket-1': {
          ticket: 'ticket-1',
          state: 'ok',
          baseCommit: 'f5c922f7fc44badf4a4290620bcad0bfcabd002e',
          baseBranch: 'master',
          branch: 'ticket/ticket-1',
          baseTree: '9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b',
          files: [
            {
              path: 'src/validate.ts',
              status: 'modified',
              additions: 2,
              deletions: 1,
              binary: false,
            },
            {
              path: 'tests/validate.test.ts',
              status: 'added',
              additions: 1,
              deletions: 0,
              binary: false,
            },
          ],
          diffs: [
            {
              path: 'src/validate.ts',
              patch: [
                'diff --git a/src/validate.ts b/src/validate.ts',
                '--- a/src/validate.ts',
                '+++ b/src/validate.ts',
                '@@ -14,3 +14,4 @@ export function validateEmail(email: string) {',
                "-  if (!email.includes('@')) return false",
                "+  const clean = email.trim().toLowerCase()",
                "+  if (!clean.includes('@')) return false",
                '   return true',
              ].join('\n'),
              truncated: false,
              binary: false,
            },
          ],
          truncated: false,
        },
        'ticket-2': {
          ticket: 'ticket-2',
          state: 'ok',
          baseCommit: 'f5c922f',
          baseBranch: 'master',
          branch: 'ticket/ticket-2',
          baseTree: 'tree-paused-001',
          files: [
            { path: 'src/paused.ts', status: 'modified', additions: 1, deletions: 0, binary: false },
          ],
          diffs: [
            {
              path: 'src/paused.ts',
              patch: [
                '@@ -1,2 +1,3 @@',
                ' export const ok = true',
                '+export const pausedLine = 2',
              ].join('\n'),
              truncated: false,
              binary: false,
            },
          ],
          truncated: false,
        },
      },
    },
    grantCheckResponses: {
      org__demo: {
        repository: 'org/demo',
        githubAccount: 'bot-account',
        configured: true,
        verified: true,
        canPush: true,
        remoteWrites: false,
      },
    },
    reviewConflictTrees: {},
    initiatives: {},
    traces: {},
  }
}

export function createPhaseBFixtureState(): ContractFixtureState {
  const base = createDefaultFixtureState()
  const demoRepo = base.repos[0]
  demoRepo.capabilities.initiatives = true
  demoRepo.activeInitiatives = 2

  const wb = base.workbenches.org__demo
  wb.capabilities.initiatives = true
  wb.slots = {
    worker: { occupied: 1, limit: 4, standardLimit: 3 },
    design: { active: 1, limit: 2 },
  }
  wb.tokens = { main: 1200, worker: 4800, design: 3100 }
  wb.models = { main: 'gpt-5.4', worker: 'gpt-5.4', design: 'deepseek-reasoner' }
  wb.tickets[0].initiativeId = 'init-1'
  wb.tickets[0].initiativeSlug = 'creator-kg'
  wb.tickets[0].approvalId = 'appr-init-1'
  wb.activeInitiatives = [
    {
      id: 'init-1',
      title: '达人知识图谱',
      slug: 'creator-kg',
      stage: 'awaiting_approval',
      docCount: 3,
      running: false,
      pendingApproval: true,
      ticketIds: ['ticket-1'],
      updatedAt: 1797582000000,
    },
    {
      id: 'init-2',
      title: '出网监控增强',
      slug: 'egress-audit',
      stage: 'spec',
      docCount: 1,
      running: false,
      pendingApproval: false,
      ticketIds: [],
      updatedAt: 1797581500000,
    },
  ]

  base.chatEvents.org__demo.push({
    seq: 3,
    id: 'reply-1',
    kind: 'reply',
    text: '当前有 1 个待批主题和 2 张工单，本次轻问答未创建新工单。',
  })
  base.chatEvents.org__demo.push({
    seq: 4,
    id: 'init-msg-1',
    kind: 'initiative',
    text: '已生成 `plan.md` 与 `spec.md`，请前往文档面板审阅批准。',
    initiative: 'init-1',
  })

  base.initiatives = {
    org__demo: [
      {
        repo: 'org/demo',
        initiative: {
          id: 'init-1',
          title: '达人知识图谱',
          slug: 'creator-kg',
          stage: 'awaiting_approval',
          model: 'deepseek-reasoner',
          requestedModel: 'deepseek-reasoner',
          hasSession: true,
          createdAt: 1797581000000,
          updatedAt: 1797582000000,
          archivedAt: null,
        },
        docs: [
          {
            filename: 'intent.md',
            path: 'docs/initiatives/creator-kg/intent.md',
            bytes: 120,
            sha256: '1'.repeat(64),
            content: '# Intent\n统一达人关系图谱查询。',
            approvalStatus: 'valid',
            approvalTarget: 'doc',
            inPlanBundle: false,
            latestApproval: {
              id: 'appr-intent-1',
              initiativeId: 'init-1',
              docPath: 'intent.md',
              sha256: '1'.repeat(64),
              approver: 'me',
              approvedAt: 1797581200000,
            },
          },
          {
            filename: 'spec.md',
            path: 'docs/initiatives/creator-kg/spec.md',
            bytes: 210,
            sha256: '2'.repeat(64),
            content:
              '# Spec\n\n<script>window.__docXss=true</script>\n\n[bad](javascript:alert(1)) 安全数据契约。',
            approvalStatus: 'valid',
            approvalTarget: 'doc',
            inPlanBundle: false,
            latestApproval: {
              id: 'appr-spec-1',
              initiativeId: 'init-1',
              docPath: 'spec.md',
              sha256: '2'.repeat(64),
              approver: 'me',
              approvedAt: 1797581300000,
            },
          },
          {
            filename: 'plan.md',
            path: 'docs/initiatives/creator-kg/plan.md',
            bytes: 340,
            sha256: '3'.repeat(64),
            content: '# Plan\n- [ ] Build schema\n- [ ] Sync worker\n- [ ] Optional backfill',
            approvalStatus: 'unapproved',
            approvalTarget: '__plan_bundle__',
            inPlanBundle: true,
            latestApproval: null,
          },
          {
            filename: 'plans/tasks/TASK-001.md',
            path: 'docs/initiatives/creator-kg/plans/tasks/TASK-001.md',
            bytes: 180,
            sha256: '4'.repeat(64),
            content:
              '# Task Plan: Build schema\n\n<img src=x onerror="window.__docXss=true" />定义图谱节点与边表结构。',
            approvalStatus: 'unapproved',
            approvalTarget: '__plan_bundle__',
            inPlanBundle: true,
            latestApproval: null,
          },
        ],
        intentSha256: '1'.repeat(64),
        specSha256: '2'.repeat(64),
        planBundleSha256: '5'.repeat(64),
        planBundle: {
          sha256: '5'.repeat(64),
          entries: [
            { path: 'plan.md', sha256: '3'.repeat(64), bytes: 340 },
            { path: 'plans/tasks/TASK-001.md', sha256: '4'.repeat(64), bytes: 180 },
          ],
          approvalStatus: 'unapproved',
          latestApproval: null,
          legacyApproval: null,
          requiresReapproval: false,
          error: null,
        },
        chainValid: false,
        staleDocs: [],
        unapprovedDocs: ['__plan_bundle__'],
        approvals: [],
        proposedTickets: [
          {
            tempId: 'D-001',
            deliverableId: 'D-001',
            title: 'D-001: Build schema',
            scope: 'Create nodes and edges',
            tasks: ['TASK-001'],
            dependsOn: [],
            gateAfter: 'GATE-001',
            expectedWriteSet: ['src/schema/**'],
            protectedFiles: ['src/core/*'],
            allowedTestPaths: ['tests/**'],
            verifyCommands: ['npm test'],
            selected: true,
          },
          {
            tempId: 'D-002',
            deliverableId: 'D-002',
            title: 'D-002: Sync worker',
            scope: 'Periodic ingestion',
            tasks: ['TASK-002'],
            dependsOn: ['D-001'],
            gateAfter: null,
            expectedWriteSet: ['src/sync/**'],
            protectedFiles: ['src/core/*'],
            allowedTestPaths: ['tests/**'],
            verifyCommands: ['npm test'],
            selected: true,
          },
          {
            tempId: 'D-003',
            deliverableId: 'D-003',
            title: 'D-003: Optional backfill',
            scope: 'Run dry-run backfill',
            tasks: ['TASK-003'],
            dependsOn: ['D-002'],
            gateAfter: null,
            expectedWriteSet: ['src/backfill/**'],
            protectedFiles: ['src/core/*'],
            allowedTestPaths: ['tests/**'],
            verifyCommands: ['npm test'],
            selected: false,
          },
        ],
        planGraph: {
          ok: true,
          issues: [],
          bundleSha256: '5'.repeat(64),
          deliverables: [
            {
              id: 'D-001',
              summary: 'Build schema',
              taskIds: ['TASK-001'],
              dependsOn: [],
              gateAfter: 'GATE-001',
              expectedWriteSet: ['src/schema/**'],
              protectedFiles: ['src/core/*'],
              allowedTestPaths: ['tests/**'],
              verifyCommands: ['npm test'],
            },
            {
              id: 'D-002',
              summary: 'Sync worker',
              taskIds: ['TASK-002'],
              dependsOn: ['D-001'],
              gateAfter: null,
              expectedWriteSet: ['src/sync/**'],
              protectedFiles: ['src/core/*'],
              allowedTestPaths: ['tests/**'],
              verifyCommands: ['npm test'],
            },
            {
              id: 'D-003',
              summary: 'Optional backfill',
              taskIds: ['TASK-003'],
              dependsOn: ['D-002'],
              gateAfter: null,
              expectedWriteSet: ['src/backfill/**'],
              protectedFiles: ['src/core/*'],
              allowedTestPaths: ['tests/**'],
              verifyCommands: ['npm test'],
            },
          ],
          gates: [
            {
              id: 'GATE-001',
              dependsOn: ['D-001'],
              evidence: 'Schema tests passing',
              unlocks: ['D-002'],
            },
          ],
          tasks: [],
        },
        tickets: [
          {
            ticketId: 'ticket-1',
            taskTitle: 'Fix address validation',
            approvalId: 'appr-init-1',
            createdAt: 1797581800000,
            title: 'Fix address validation',
            status: 'ready',
            stage: { stage: 'person', action: 'review' },
            mandate: { strength: 'explicit', scope: 'Validate email format' },
          },
        ],
        turns: [],
      },
      {
        repo: 'org/demo',
        initiative: {
          id: 'init-2',
          title: '出网监控增强',
          slug: 'egress-audit',
          stage: 'spec',
          model: 'deepseek-reasoner',
          requestedModel: 'deepseek-reasoner',
          hasSession: true,
          createdAt: 1797581000000,
          updatedAt: 1797581500000,
          archivedAt: null,
        },
        docs: [
          {
            filename: 'spec.md',
            path: 'docs/initiatives/egress-audit/spec.md',
            bytes: 90,
            sha256: 'sha-egress-4444444',
            content: '# Spec\n出网代理日志规范。',
            approvalStatus: 'stale',
            latestApproval: {
              id: 'appr-old',
              initiativeId: 'init-2',
              docPath: 'spec.md',
              sha256: 'sha-old-0000000',
              approver: 'me',
              approvedAt: 1797581100000,
            },
          },
        ],
        approvals: [],
        proposedTickets: [],
        tickets: [],
        turns: [],
      },
    ],
  }

  base.traces = {
    'org__demo::ticket:ticket-1': {
      tickets: [
        {
          id: 'ticket-1',
          initiative: {
            initiativeId: 'init-1',
            slug: 'creator-kg',
            title: '达人知识图谱',
            stage: 'awaiting_approval',
            approvalId: 'appr-init-1',
            docPath: '__plan_bundle__',
            docSha256: '5'.repeat(64),
          },
        },
      ],
    },
  }

  return base
}

export function createMvp1FixtureState(): ContractFixtureState {
  const base = createPhaseBFixtureState()
  const demoRepo = base.repos[0]
  demoRepo.capabilities.mvp1 = true
  demoRepo.pendingGateCount = 1
  demoRepo.behindBaseCount = 1

  const wb = base.workbenches.org__demo
  wb.capabilities.mvp1 = true
  wb.sdlcSource = {
    source: 'vendor',
    root: 'vendor/sdlc-tickets/skills',
    revision: '32e5f1c3fc2c39baefa91518bd6742360e9a541c',
    available: true,
    error: null,
  }
  wb.pendingGateCount = 1
  wb.behindBaseCount = 1
  wb.slots = {
    worker: { occupied: 2, limit: 4, standardLimit: 3 },
    design: { active: 1, limit: 2 },
    evaluator: { active: 0, limit: 2 },
    researcher: { active: 0, limit: 2 },
    verifier: { active: 0, limit: 1 },
  }
  wb.tokens = {
    main: 1200,
    design: 3100,
    worker: 4800,
    evaluator: 2450,
    researcher: 620,
    'verifier-test': 1500,
    'verifier-check': 880,
  }
  wb.usageByRole = { ...wb.tokens }
  wb.models = {
    main: 'gpt-5.4',
    design: 'deepseek-reasoner',
    worker: 'gpt-5.4',
    evaluator: 'gpt-5.4-mini',
    researcher: 'deepseek-chat',
    'verifier-test': 'gpt-5.4',
    'verifier-check': 'gpt-5.4-mini',
  }
  wb.tickets[0].deliverableId = 'D-003'
  wb.tickets[0].behindBase = true

  // Add a Phase B-only (non-MVP1) repo to verify graceful degradation on !capabilities.mvp1
  base.repos.push({
    repoKey: 'org__phaseb',
    repository: 'org/phaseb-only',
    state: 'connected',
    defaultSelected: false,
    legacy: false,
    capabilities: {
      workbenchView: true,
      activity: true,
      changes: true,
      review: true,
      retry: true,
      grantCheck: true,
      initiatives: true,
      mvp1: false,
    },
    instanceId: 'inst-phaseb-1',
    remoteWrites: false,
    githubAccount: null,
    runningTickets: 0,
    activeInitiatives: 0,
    attentionCount: 0,
    faultCount: 0,
  })
  base.workbenches.org__phaseb = {
    version: 1,
    legacy: false,
    capabilities: {
      workbenchView: true,
      activity: true,
      changes: true,
      review: true,
      retry: true,
      grantCheck: true,
      initiatives: true,
      mvp1: false,
    },
    stream: 'stream-phaseb',
    repo: 'org/phaseb-only',
    instanceId: 'inst-phaseb-1',
    remoteWrites: false,
    githubAccount: null,
    slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
    tokens: { main: 100, worker: 200, design: 50 },
    models: { main: 'gpt-5.4', worker: 'gpt-5.4', design: 'deepseek-reasoner' },
    tickets: [],
    activeInitiatives: [],
    latestActivitySeq: 0,
    latestChatSeq: 0,
    faults: [],
  }
  base.chatEvents.org__phaseb = []
  base.initiatives!.org__phaseb = []

  const planDeliverables: PlanDeliverableNode[] = [
    {
      id: 'D-001',
      summary: 'Schema & storage foundation',
      taskIds: ['TASK-001', 'TASK-002'],
      dependsOn: [],
      gateAfter: 'GATE-001',
      expectedWriteSet: ['src/schema/**', 'src/storage.ts'],
      protectedFiles: ['src/core/*', 'src/host/delivery.ts'],
      allowedTestPaths: ['tests/**'],
      verifyCommands: ['npm test'],
    },
    {
      id: 'D-002',
      summary: 'Gateway API transport',
      taskIds: ['TASK-003'],
      dependsOn: ['GATE-001'],
      gateAfter: null,
      expectedWriteSet: ['src/web/gateway.ts', 'src/web/pool.ts'],
      protectedFiles: ['src/core/*', 'web/src/*'],
      allowedTestPaths: ['tests/web-*.test.ts'],
      verifyCommands: ['npm test'],
    },
    {
      id: 'D-003',
      summary: 'Web SPA panel & modals',
      taskIds: ['TASK-004'],
      dependsOn: ['GATE-001'],
      gateAfter: null,
      expectedWriteSet: ['web/src/**'],
      protectedFiles: ['src/*'],
      allowedTestPaths: ['web/src/*.test.tsx'],
      verifyCommands: ['npm --prefix web run test'],
    },
    {
      id: 'D-004',
      summary: 'End-to-end acceptance & evals',
      taskIds: ['TASK-005'],
      dependsOn: ['D-002', 'D-003'],
      gateAfter: 'GATE-002',
      expectedWriteSet: ['tests/mvp1-acceptance.test.ts', 'evals/**'],
      protectedFiles: ['src/core/*'],
      allowedTestPaths: ['tests/**'],
      verifyCommands: ['npm test'],
    },
  ]

  const planGates: PlanGateNode[] = [
    {
      id: 'GATE-001',
      dependsOn: ['D-001'],
      evidence: 'Schema migration + contract frozen',
      unlocks: ['D-002', 'D-003'],
    },
    {
      id: 'GATE-002',
      dependsOn: ['D-004'],
      evidence: 'Full acceptance & continuous evals green',
      unlocks: [],
      isTerminal: true,
    },
  ]

  const init1 = base.initiatives!.org__demo[0]
  init1.sdlcSource = wb.sdlcSource
  init1.planGraph = {
    ok: true,
    issues: [],
    planType: 'feature',
    deliverableMapHeading: 'Task Map and Dependencies',
    bundleSha256: '5'.repeat(64),
    deliverables: planDeliverables,
    gates: planGates,
    tasks: [],
  }
  init1.proposedTickets = planDeliverables.map((d) => ({
    tempId: d.id,
    deliverableId: d.id,
    title: `${d.id}: ${d.summary}`,
    scope: d.summary,
    tasks: d.taskIds,
    dependsOn: d.dependsOn,
    gateAfter: d.gateAfter,
    expectedWriteSet: d.expectedWriteSet,
    protectedFiles: d.protectedFiles,
    allowedTestPaths: d.allowedTestPaths,
    verifyCommands: d.verifyCommands,
    selected: true,
  }))

  const planEvalRecord: InitiativeEvalRecord = {
    id: 'eval-plan-1',
    initiativeId: 'init-1',
    docPath: PLAN_BUNDLE_DOC_PATH,
    targetSha256: '5'.repeat(64),
    verdict: 'READY',
    score: 91,
    dimensionScores: { completeness: 92, safety: 95, testability: 88 },
    findings: [
      {
        severity: 'NIT',
        dimension: 'testability',
        summary: '建议在窄屏 390px 下核对顶栏标签溢出',
        recommendation: '补充视觉闭环截图验收',
      },
    ],
    needsHumanDecision: false,
    blockerClass: 'none',
    round: 1,
    whatWasNotChecked: 'Runtime Docker daemon connectivity',
    reportPath: '.codex/tickets/reviews/init-1-plan.md',
    report: [
      '# Cold Readiness Evaluation (Round 1)',
      '',
      'Verdict: **READY FOR HUMAN REVIEW** (`91 / 100`).',
      '',
      '<script>window.__evalXss=true</script>',
      '',
      '<img src="x" onerror="window.__evalXss=true" />',
      '',
      '[unsafe](javascript:alert(1))',
      '',
      'All Deliverable boundaries and protected surfaces verified.',
    ].join('\n'),
    threadId: 'cold-thread-eval-001',
    model: 'gpt-5.4-mini',
    idempotencyKey: 'eval-init-1-r1',
    payloadHash: 'e'.repeat(64),
    createdAt: 1797581950000,
  }

  init1.evals = [planEvalRecord]
  init1.latestEvals = {
    'intent.md': null,
    'spec.md': null,
    __plan_bundle__: planEvalRecord,
  }
  init1.waivers = [
    {
      id: 'W-stage-001',
      initiativeId: 'init-1',
      kind: 'stage',
      target: 'intent',
      targetSha256: null,
      reason: '发起人确认复用既有意图基线',
      waivedBy: 'me',
      waiverHash: 'a1b2c3d4e5f60718',
      idempotencyKey: 'waive-seed-1',
      payloadHash: 'w'.repeat(64),
      createdAt: 1797581150000,
    },
  ]

  const deliverablesRuntime: InitiativeDeliverable[] = [
    {
      id: 'del-row-1',
      initiativeId: 'init-1',
      deliverableId: 'D-001',
      revisionId: 'rev-1',
      planBundleSha256: '5'.repeat(64),
      summary: 'Schema & storage foundation',
      tasks: ['TASK-001', 'TASK-002'],
      dependsOn: [],
      gateAfter: 'GATE-001',
      expectedWriteSet: ['src/schema/**', 'src/storage.ts'],
      protectedFiles: ['src/core/*', 'src/host/delivery.ts'],
      allowedTestPaths: ['tests/**'],
      verifyCommands: ['npm test'],
      status: 'merged',
      ticketId: 'ticket-d1',
      behindBase: false,
      humanNarrowing: null,
      supersededByTicketId: null,
      blockedReason: null,
      createdAt: 1797581500000,
      updatedAt: 1797581700000,
    },
    {
      id: 'del-row-2',
      initiativeId: 'init-1',
      deliverableId: 'D-002',
      revisionId: 'rev-1',
      planBundleSha256: '5'.repeat(64),
      summary: 'Gateway API transport',
      tasks: ['TASK-003'],
      dependsOn: ['GATE-001'],
      gateAfter: null,
      expectedWriteSet: ['src/web/gateway.ts', 'src/web/pool.ts'],
      protectedFiles: ['src/core/*', 'web/src/*'],
      allowedTestPaths: ['tests/web-*.test.ts'],
      verifyCommands: ['npm test'],
      status: 'waiting_gate',
      ticketId: null,
      behindBase: false,
      humanNarrowing: null,
      supersededByTicketId: null,
      blockedReason: null,
      createdAt: 1797581500000,
      updatedAt: 1797581700000,
    },
    {
      id: 'del-row-3',
      initiativeId: 'init-1',
      deliverableId: 'D-003',
      revisionId: 'rev-1',
      planBundleSha256: '5'.repeat(64),
      summary: 'Web SPA panel & modals',
      tasks: ['TASK-004'],
      dependsOn: ['GATE-001'],
      gateAfter: null,
      expectedWriteSet: ['web/src/**'],
      protectedFiles: ['src/*'],
      allowedTestPaths: ['web/src/*.test.tsx'],
      verifyCommands: ['npm --prefix web run test'],
      status: 'spawned',
      ticketId: 'ticket-1',
      behindBase: true,
      humanNarrowing: '保持纯平低密度视觉风格',
      supersededByTicketId: null,
      blockedReason: null,
      createdAt: 1797581500000,
      updatedAt: 1797581800000,
    },
    {
      id: 'del-row-4',
      initiativeId: 'init-1',
      deliverableId: 'D-004',
      revisionId: 'rev-1',
      planBundleSha256: '5'.repeat(64),
      summary: 'End-to-end acceptance & evals',
      tasks: ['TASK-005'],
      dependsOn: ['D-002', 'D-003'],
      gateAfter: 'GATE-002',
      expectedWriteSet: ['tests/mvp1-acceptance.test.ts', 'evals/**'],
      protectedFiles: ['src/core/*'],
      allowedTestPaths: ['tests/**'],
      verifyCommands: ['npm test'],
      status: 'blocked_upstream',
      ticketId: null,
      behindBase: false,
      humanNarrowing: null,
      supersededByTicketId: null,
      blockedReason: 'Upstream D-002 closed without merge',
      createdAt: 1797581500000,
      updatedAt: 1797581850000,
    },
  ]

  const gatesRuntime: InitiativeGate[] = [
    {
      id: 'gate-row-1',
      initiativeId: 'init-1',
      gateId: 'GATE-001',
      revisionId: 'rev-1',
      planBundleSha256: '5'.repeat(64),
      dependsOn: ['D-001'],
      evidence: 'Schema migration + contract frozen',
      unlocks: ['D-002', 'D-003'],
      status: 'pending',
      approvedBy: null,
      approvedAt: null,
      approvalNote: null,
      idempotencyKey: null,
      payloadHash: null,
      createdAt: 1797581500000,
      updatedAt: 1797581500000,
    },
    {
      id: 'gate-row-2',
      initiativeId: 'init-1',
      gateId: 'GATE-002',
      revisionId: 'rev-1',
      planBundleSha256: '5'.repeat(64),
      dependsOn: ['D-004'],
      evidence: 'Full acceptance & continuous evals green',
      unlocks: [],
      status: 'pending',
      approvedBy: null,
      approvedAt: null,
      approvalNote: null,
      idempotencyKey: null,
      payloadHash: null,
      createdAt: 1797581500000,
      updatedAt: 1797581500000,
    },
  ]

  init1.deliverables = deliverablesRuntime
  init1.gates = gatesRuntime
  init1.pendingGateCount = 2
  init1.behindBaseCount = 1
  init1.blockedDeliverableCount = 1
  init1.reports = [
    {
      id: 'rep-d1',
      initiativeId: 'init-1',
      deliverableId: 'D-001',
      ticketId: 'ticket-d1',
      revisionId: 'rev-1',
      summary: 'Completed schema migration v4 -> v5 with automatic 0600 backup.',
      filesChanged: ['src/storage.ts'],
      testsRun: [{ command: 'npm test', status: 'passed' }],
      followups: [],
      reportMarkdown: '### D-001 Report\n<script>window.__repXss=true</script>\nAll migration tests passed.',
      createdAt: 1797581700000,
    },
  ]
  init1.tickets[0].deliverableId = 'D-003'
  init1.tickets[0].behindBase = true

  base.planPreviews = {
    'org__demo::init-1': {
      ok: true,
      repo: 'org/demo',
      initiativeId: 'init-1',
      slug: 'creator-kg',
      planBundleSha256: '5'.repeat(64),
      issues: [],
      graph: {
        planType: 'feature',
        deliverableMapHeading: 'Task Map and Dependencies',
        bundleSha256: '5'.repeat(64),
        deliverables: planDeliverables,
        gates: planGates,
        tasks: [],
      },
      wave1DeliverableIds: ['D-001'],
      preflight: {
        worktree: {
          isGitRepo: true,
          clean: true,
          code: 'OK',
          dirtyFiles: [],
          ignoredInitiativeFiles: ['docs/initiatives/other-topic/spec.md'],
          unpushedCommits: 0,
          upstreamRef: 'origin/master',
          message: null,
        } satisfies WorktreePreflightResult,
        plannedBaseCommit: 'de5fb38000000000000000000000000000000000',
        baseDriftByDeliverable: {
          'D-001': {
            state: 'no_drift',
            plannedBaseCommit: 'de5fb38000000000000000000000000000000000',
            actualBaseCommit: 'de5fb38000000000000000000000000000000000',
            baseBranch: 'master',
            changedFiles: [],
            conflictingFiles: [],
            summary: null,
          } satisfies BaseDriftResult,
        },
      },
      chainValid: true,
      staleDocs: [],
      unapprovedDocs: [],
      latestPlanEval: planEvalRecord,
      waivers: init1.waivers,
      evalsCount: 1,
    },
  }

  base.traces!['org__demo::ticket:ticket-1'] = {
    tickets: [
      {
        id: 'ticket-1',
        initiative: {
          initiativeId: 'init-1',
          slug: 'creator-kg',
          title: '达人知识图谱',
          stage: 'awaiting_approval',
          approvalId: 'appr-init-1',
          docPath: '__plan_bundle__',
          docSha256: '5'.repeat(64),
        },
        deliverable: {
          deliverableId: 'D-003',
          revisionId: 'rev-1',
          status: 'spawned',
          behindBase: true,
          blockedReason: null,
        },
      },
    ],
  }
  base.traces!['org__demo::init:init-1'] = {
    sdlcSource: wb.sdlcSource,
    models: wb.models,
    usageByRole: wb.usageByRole,
    initiative: init1.initiative,
    waivers: init1.waivers,
    evals: init1.evals,
    deliverables: init1.deliverables,
    gates: init1.gates,
    reports: init1.reports,
    pendingGateCount: 2,
    behindBaseCount: 1,
  }

  base.debugTraces = {
    org__demo: [
      {
        repo: 'org/demo',
        summary: {
          id: 'trace-eval-1',
          source: 'initiative_followup',
          question: '对达人知识图谱规划包执行冷上下文评估',
          createdAt: 1797581940000,
          status: 'completed',
          durationMs: 3200,
          routeKind: 'design',
          routeReason: '冷评测规划包',
          initiative: { id: 'init-1', title: '达人知识图谱', slug: 'creator-kg', stage: 'awaiting_approval' },
          ticketIds: ['ticket-1'],
          components: ['Design', 'Evaluator'],
          models: [
            { component: 'Design', role: 'design', provider: 'deepseek', model: 'deepseek-reasoner' },
            { component: 'Evaluator', role: 'evaluator', provider: 'openai', model: 'gpt-5.4-mini' },
          ],
          toolCounts: { initiative_eval_structure: 1, initiative_submit_eval: 1 },
          totalToolCalls: 2,
          totalTokens: 2450,
          usage: {
            totalTokens: 2450,
            inputTokens: 1800,
            cachedInputTokens: 600,
            cacheWriteInputTokens: 0,
            outputTokens: 650,
            reasoningOutputTokens: 200,
            cacheHitRate: 0.33,
          },
          errorCount: 0,
          hasRecordedSpans: true,
        },
        decision: null,
        turns: [
          {
            id: 'turn-eval-1',
            seq: 1,
            component: 'Evaluator',
            role: 'evaluator',
            owner: 'initiative:init-1',
            name: 'readiness-eval',
            provider: 'openai',
            model: 'gpt-5.4-mini',
            requestedModel: 'gpt-5.4-mini',
            status: 'completed',
            startedAt: 1797581940000,
            endedAt: 1797581943200,
            durationMs: 3200,
            tokens: 2450,
            usage: null,
            assignmentId: null,
            initiativeId: 'init-1',
            ticketId: null,
            request: { docPath: '__plan_bundle__' },
            requestTruncated: false,
            error: null,
            inferred: false,
            tools: [],
          },
        ],
        outputs: [],
        tests: [],
        faults: [],
      },
    ],
  }

  return base
}

export function createMvp2FixtureState(): ContractFixtureState {
  const base = createMvp1FixtureState()
  const demoRepo = base.repos[0]
  demoRepo.capabilities.mvp2 = true

  const wb = base.workbenches.org__demo
  wb.capabilities.mvp2 = true
  wb.slots = {
    worker: { occupied: 2, limit: 4, standardLimit: 3 },
    design: { active: 1, limit: 2 },
    evaluator: { active: 1, limit: 2 },
    researcher: { active: 1, limit: 2 },
    verifier: { active: 1, limit: 1 },
  }
  wb.latencyByRole = {
    main: { count: 4, totalDurationMs: 2400, avgDurationMs: 600 },
    design: { count: 3, totalDurationMs: 9600, avgDurationMs: 3200 },
    worker: { count: 5, totalDurationMs: 42000, avgDurationMs: 8400 },
    evaluator: { count: 2, totalDurationMs: 6400, avgDurationMs: 3200 },
    researcher: { count: 2, totalDurationMs: 3800, avgDurationMs: 1900 },
    'verifier-test': { count: 2, totalDurationMs: 28000, avgDurationMs: 14000 },
    'verifier-check': { count: 2, totalDurationMs: 5200, avgDurationMs: 2600 },
  }

  const rev1: InitiativeRevision = {
    id: 'rev-row-1',
    initiativeId: 'init-1',
    revisionNumber: 1,
    revisionId: 'rev-1',
    status: 'superseded',
    draftStage: null,
    snapshotDir: '.codex/state/initiatives/init-1/revisions/rev-1',
    planBundleSha256: '4'.repeat(64),
    baseCommit: '1111111111111111111111111111111111111111',
    integrationBranch: null,
    integrationBranchMode: 'none',
    integrationBranchCreatedByHost: false,
    reason: 'Initial approved baseline',
    actor: 'me',
    createdAt: 1797581000000,
    updatedAt: 1797581500000,
    approvedAt: 1797581200000,
    cancelledAt: null,
    supersededAt: 1797582100000,
    idempotencyKey: 'rev-create-1',
    payloadHash: 'a'.repeat(64),
  }

  const rev2: InitiativeRevision = {
    id: 'rev-row-2',
    initiativeId: 'init-1',
    revisionNumber: 2,
    revisionId: 'rev-2',
    status: 'approved',
    draftStage: null,
    snapshotDir: '.codex/state/initiatives/init-1/revisions/rev-2',
    planBundleSha256: '5'.repeat(64),
    baseCommit: '2222222222222222222222222222222222222222',
    integrationBranch: null,
    integrationBranchMode: 'none',
    integrationBranchCreatedByHost: false,
    reason: 'Align schema contract with verifier findings',
    actor: 'me',
    createdAt: 1797581900000,
    updatedAt: 1797582100000,
    approvedAt: 1797582100000,
    cancelledAt: null,
    supersededAt: null,
    idempotencyKey: 'rev-create-2',
    payloadHash: 'b'.repeat(64),
  }

  const init1 = base.initiatives!.org__demo[0]
  init1.initiative.stage = 'executing'
  init1.revisions = [rev1, rev2]
  init1.activeRevision = rev2
  init1.draftRevision = null
  init1.downstreamFrozen = false
  init1.integrationBranch = {
    revisionId: 'rev-2',
    branch: null,
    mode: 'none',
    createdByHost: false,
  }
  init1.allDeliverables = [...(init1.deliverables ?? [])]

  // Update activeInitiatives summary with MVP-2 fields
  wb.activeInitiatives[0] = {
    ...wb.activeInitiatives[0],
    stage: 'executing',
    activeRevisionId: 'rev-2',
    draftRevisionId: null,
    draftStage: null,
    downstreamFrozen: false,
    integrationBranch: null,
    integrationBranchMode: 'none',
  }

  // ticket-1: in-flight ticket still on rev-1 (affected by rev-2!) AND hit protectedFiles / fail-drift
  wb.tickets[0] = {
    ...wb.tickets[0],
    status: 'blocked',
    pauseCause: 'verifier_drift',
    stage: { stage: 'person', action: 'blocked' },
    revisionId: 'rev-1',
    supersededByTicketId: null,
    supersedesTicketId: null,
    verification: {
      id: 'vrec-drift-1',
      stage: 'protected_diff',
      verdict: 'fail-drift',
      round: 0,
      maxRounds: 2,
      commit: 'aaaa111122223333444455556666777788889999',
      tree: 'bbbb111122223333444455556666777788889999',
      bundleSha256: '4'.repeat(64),
      blockersCount: 1,
      driftItemsCount: 1,
      blockers: [
        {
          severity: 'BLOCKER',
          summary: 'Modified protected engine invariant src/core/engine.ts',
          file: 'src/core/engine.ts',
        },
      ],
      driftItems: [
        {
          kind: 'protected_file',
          summary: '3-dot merge-base diff touched protected pattern src/core/*',
          file: 'src/core/engine.ts',
          pattern: 'src/core/*',
        },
      ],
      reportPath: '.codex/state/reviews/vrec-drift-1.md',
      patchPath: '.codex/state/reviews/vrec-drift-1.patch',
      waiverId: null,
      securityViolation: false,
      activeJobStatus: null,
      updatedAt: 1797582200000,
    },
  }

  // ticket-2: rework fuse tripped (2/2 fail-rework)
  wb.tickets[1] = {
    ...wb.tickets[1],
    initiativeId: 'init-1',
    initiativeSlug: 'creator-kg',
    deliverableId: 'D-002',
    revisionId: 'rev-2',
    status: 'paused',
    pauseCause: 'verifier_fuse',
    stage: { stage: 'person', action: 'blocked' },
    verification: {
      id: 'vrec-fuse-2',
      stage: 'check',
      verdict: 'fail-rework',
      round: 2,
      maxRounds: 2,
      commit: 'cccc111122223333444455556666777788889999',
      tree: 'dddd111122223333444455556666777788889999',
      bundleSha256: '5'.repeat(64),
      blockersCount: 1,
      driftItemsCount: 0,
      blockers: [
        {
          severity: 'BLOCKER',
          summary: 'Missing idempotency conflict check on edge case',
          file: 'src/paused.ts',
        },
      ],
      driftItems: [],
      reportPath: '.codex/state/reviews/vrec-fuse-2.md',
      patchPath: '.codex/state/reviews/vrec-fuse-2.patch',
      waiverId: null,
      securityViolation: false,
      activeJobStatus: null,
      updatedAt: 1797582250000,
    },
  }

  // Replacement chain pair: ticket-old-d1 (rev-1, stopped) -> ticket-new-d1 (rev-2, running, verified pass)
  wb.tickets.push(
    {
      id: 'ticket-old-d1',
      title: 'D-001: Build schema (rev-1)',
      status: 'stopped',
      stage: { stage: 'ended' },
      initiativeId: 'init-1',
      initiativeSlug: 'creator-kg',
      deliverableId: 'D-001',
      revisionId: 'rev-1',
      supersededByTicketId: 'ticket-new-d1',
      supersedesTicketId: null,
      mandate: { strength: 'explicit', scope: 'rev-1 schema' },
      pulls: [{ number: 51, settled: false }],
    },
    {
      id: 'ticket-new-d1',
      title: 'D-001: Build schema (rev-2)',
      status: 'ready',
      stage: { stage: 'person', action: 'review' },
      initiativeId: 'init-1',
      initiativeSlug: 'creator-kg',
      deliverableId: 'D-001',
      revisionId: 'rev-2',
      supersededByTicketId: null,
      supersedesTicketId: 'ticket-old-d1',
      mandate: { strength: 'explicit', scope: 'rev-2 schema' },
      verification: {
        id: 'vrec-pass-1',
        stage: 'check',
        verdict: 'pass',
        round: 1,
        maxRounds: 2,
        commit: 'eeee111122223333444455556666777788889999',
        tree: 'ffff111122223333444455556666777788889999',
        bundleSha256: '5'.repeat(64),
        blockersCount: 0,
        driftItemsCount: 0,
        blockers: [],
        driftItems: [],
        reportPath: '.codex/state/reviews/vrec-pass-1.md',
        patchPath: null,
        waiverId: null,
        securityViolation: false,
        activeJobStatus: null,
        updatedAt: 1797582300000,
      },
    },
  )

  init1.tickets = [
    {
      ...init1.tickets[0],
      status: 'blocked',
      revisionId: 'rev-1',
      deliverableId: 'D-003',
      supersededByTicketId: null,
      supersedesTicketId: null,
      verification: wb.tickets[0].verification,
    },
    {
      ticketId: 'ticket-old-d1',
      taskTitle: 'D-001: Build schema (rev-1)',
      approvalId: 'appr-rev1',
      createdAt: 1797581500000,
      title: 'D-001: Build schema (rev-1)',
      status: 'stopped',
      stage: { stage: 'ended' },
      deliverableId: 'D-001',
      revisionId: 'rev-1',
      supersededByTicketId: 'ticket-new-d1',
      supersedesTicketId: null,
    },
    {
      ticketId: 'ticket-new-d1',
      taskTitle: 'D-001: Build schema (rev-2)',
      approvalId: 'appr-rev2',
      createdAt: 1797582150000,
      title: 'D-001: Build schema (rev-2)',
      status: 'ready',
      stage: { stage: 'person', action: 'review' },
      deliverableId: 'D-001',
      revisionId: 'rev-2',
      supersededByTicketId: null,
      supersedesTicketId: 'ticket-old-d1',
      verification: wb.tickets[3].verification,
    },
  ]

  base.changes.org__demo['ticket-1'].files.push({
    path: 'src/core/engine.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    binary: false,
  })
  base.changes.org__demo['ticket-1'].diffs.push({
    path: 'src/core/engine.ts',
    patch: '@@ -1,2 +1,3 @@\n export const ENGINE = 1\n+export const unauthorized = true',
    truncated: false,
    binary: false,
  })
  base.changes.org__demo['ticket-new-d1'] = {
    ticket: 'ticket-new-d1',
    state: 'ok',
    baseCommit: '222222222222',
    baseBranch: 'master',
    branch: 'ticket/ticket-new-d1',
    baseTree: 'tree-new-d1',
    files: [{ path: 'src/schema.ts', status: 'modified', additions: 4, deletions: 0, binary: false }],
    diffs: [
      {
        path: 'src/schema.ts',
        patch: '@@ -1,2 +1,4 @@\n export const v = 6\n+export const rev = 2',
        truncated: false,
        binary: false,
      },
    ],
    truncated: false,
  }
  base.changes.org__demo['ticket-old-d1'] = {
    ticket: 'ticket-old-d1',
    state: 'missing',
    baseCommit: '111111111111',
    baseBranch: 'master',
    branch: 'ticket/ticket-old-d1',
    baseTree: null,
    files: [],
    diffs: [],
    truncated: false,
  }

  const driftRecord: TicketVerificationRecord = {
    id: 'vrec-drift-1',
    ticketId: 'ticket-1',
    initiativeId: 'init-1',
    deliverableId: 'D-003',
    revisionId: 'rev-1',
    commit: 'aaaa111122223333444455556666777788889999',
    tree: 'bbbb111122223333444455556666777788889999',
    bundleSha256: '4'.repeat(64),
    stage: 'protected_diff',
    verdict: 'fail-drift',
    round: 0,
    blockers: [
      {
        severity: 'BLOCKER',
        summary: 'Modified protected engine invariant src/core/engine.ts',
        file: 'src/core/engine.ts',
        recommendation: 'Revert src/core/engine.ts or revise approved spec/plan to rev-2',
      },
    ],
    driftItems: [
      {
        kind: 'protected_file',
        summary: '3-dot merge-base diff touched protected pattern src/core/*',
        file: 'src/core/engine.ts',
        pattern: 'src/core/*',
        evidence: 'git diff --name-only master...HEAD => src/core/engine.ts',
      },
    ],
    commandsRun: ['git diff --name-only master...HEAD'],
    addedTestFiles: [],
    whatWasNotChecked: 'Stage 1 & Stage 2 skipped after protectedFiles fail-drift hit',
    waiverId: null,
    reportPath: '.codex/state/reviews/vrec-drift-1.md',
    patchPath: '.codex/state/reviews/vrec-drift-1.patch',
    report:
      '## Verifier Drift Audit\nDetected protected file hit on `src/core/engine.ts`.\n<script>window.__vfyXss=true</script>\n[evil](javascript:alert(1))',
    patchSummary:
      '### Patch Summary\n<img src=x onerror="window.__vfyXss=true" />\n`src/core/engine.ts` (+1/-0)',
    threadId: 'cold-vfy-thread-001',
    model: 'gpt-5.4-mini',
    securityViolation: false,
    idempotencyKey: 'vfy-001',
    payloadHash: 'v'.repeat(64),
    createdAt: 1797582190000,
    completedAt: 1797582200000,
  }

  const stage1PriorRecord: TicketVerificationRecord = {
    id: 'vrec-stage1-0',
    ticketId: 'ticket-1',
    initiativeId: 'init-1',
    deliverableId: 'D-003',
    revisionId: 'rev-1',
    commit: '9999111122223333444455556666777788889999',
    tree: '8888111122223333444455556666777788889999',
    bundleSha256: '4'.repeat(64),
    stage: 'test',
    verdict: 'pass',
    round: 1,
    blockers: [],
    driftItems: [],
    commandsRun: ['npm test'],
    addedTestFiles: ['tests/outer-validate.test.ts'],
    whatWasNotChecked: 'Real remote GitHub PR API',
    waiverId: null,
    reportPath: '.codex/state/reviews/vrec-stage1-0.md',
    patchPath: '.codex/state/reviews/vrec-stage1-0.patch',
    report: '## Stage 1 Outer-Loop Tests\nAll 8 outer-loop black-box assertions passed.',
    patchSummary: 'Added `tests/outer-validate.test.ts` (+42/-0)',
    threadId: null,
    model: 'gpt-5.4',
    securityViolation: false,
    idempotencyKey: 'vfy-000',
    payloadHash: 'u'.repeat(64),
    createdAt: 1797582100000,
    completedAt: 1797582140000,
  }

  const fuseRecord: TicketVerificationRecord = {
    id: 'vrec-fuse-2',
    ticketId: 'ticket-2',
    initiativeId: 'init-1',
    deliverableId: 'D-002',
    revisionId: 'rev-2',
    commit: 'cccc111122223333444455556666777788889999',
    tree: 'dddd111122223333444455556666777788889999',
    bundleSha256: '5'.repeat(64),
    stage: 'check',
    verdict: 'fail-rework',
    round: 2,
    blockers: [
      {
        severity: 'BLOCKER',
        summary: 'Missing idempotency conflict check on edge case',
        file: 'src/paused.ts',
        recommendation: 'Return 409 IDEMPOTENCY_CONFLICT when payload differs',
      },
    ],
    driftItems: [],
    commandsRun: ['npm test'],
    addedTestFiles: ['tests/idempotency-edge.test.ts'],
    whatWasNotChecked: 'Load testing',
    waiverId: null,
    reportPath: '.codex/state/reviews/vrec-fuse-2.md',
    patchPath: '.codex/state/reviews/vrec-fuse-2.patch',
    report: '## Round 2/2 Check\nRework fuse tripped after 2 rounds.',
    patchSummary: 'Outer-loop edge test added.',
    threadId: 'cold-vfy-thread-002',
    model: 'gpt-5.4-mini',
    securityViolation: false,
    idempotencyKey: 'vfy-002',
    payloadHash: 'f'.repeat(64),
    createdAt: 1797582210000,
    completedAt: 1797582250000,
  }

  base.ticketVerifications = {
    org__demo: {
      'ticket-1': {
        ok: true,
        ticketId: 'ticket-1',
        initiativeId: 'init-1',
        deliverableId: 'D-003',
        revisionId: 'rev-1',
        reworkRounds: 1,
        maxReworkRounds: 2,
        activeJob: null,
        latest: driftRecord,
        records: [driftRecord, stage1PriorRecord],
        gate: {
          allowed: false,
          reason: 'VERIFICATION_REQUIRED',
          verification: driftRecord,
          waiverId: null,
        },
        verifierActive: 1,
        verifierQueued: 0,
      },
      'ticket-2': {
        ok: true,
        ticketId: 'ticket-2',
        initiativeId: 'init-1',
        deliverableId: 'D-002',
        revisionId: 'rev-2',
        reworkRounds: 2,
        maxReworkRounds: 2,
        activeJob: null,
        latest: fuseRecord,
        records: [fuseRecord],
        gate: {
          allowed: false,
          reason: 'VERIFICATION_REQUIRED',
          verification: fuseRecord,
          waiverId: null,
        },
        verifierActive: 0,
        verifierQueued: 0,
      },
      'ticket-new-d1': {
        ok: true,
        ticketId: 'ticket-new-d1',
        initiativeId: 'init-1',
        deliverableId: 'D-001',
        revisionId: 'rev-2',
        reworkRounds: 1,
        maxReworkRounds: 2,
        activeJob: null,
        latest: {
          ...stage1PriorRecord,
          id: 'vrec-pass-1',
          ticketId: 'ticket-new-d1',
          deliverableId: 'D-001',
          revisionId: 'rev-2',
          stage: 'check',
          verdict: 'pass',
          report: '## Stage 2 Check\nVerified clean against rev-2 specification.',
        },
        records: [
          {
            ...stage1PriorRecord,
            id: 'vrec-pass-1',
            ticketId: 'ticket-new-d1',
            deliverableId: 'D-001',
            revisionId: 'rev-2',
            stage: 'check',
            verdict: 'pass',
            report: '## Stage 2 Check\nVerified clean against rev-2 specification.',
          },
        ],
        gate: {
          allowed: true,
          reason: 'verified',
          verification: null,
          waiverId: null,
        },
        verifierActive: 0,
        verifierQueued: 0,
      },
    },
  }

  // Add an MVP-1-only host (capabilities.mvp1 = true, capabilities.mvp2 = false) to verify MVP-2 graceful degradation
  base.repos.push({
    repoKey: 'org__mvp1only',
    repository: 'org/mvp1-only',
    state: 'connected',
    defaultSelected: false,
    legacy: false,
    capabilities: {
      workbenchView: true,
      activity: true,
      changes: true,
      review: true,
      retry: true,
      grantCheck: true,
      initiatives: true,
      mvp1: true,
      mvp2: false,
    },
    instanceId: 'inst-mvp1-only',
    remoteWrites: true,
    githubAccount: 'bot-account',
    runningTickets: 1,
    activeInitiatives: 1,
    attentionCount: 0,
    faultCount: 0,
  })

  base.workbenches.org__mvp1only = {
    version: 1,
    legacy: false,
    capabilities: {
      workbenchView: true,
      activity: true,
      changes: true,
      review: true,
      retry: true,
      grantCheck: true,
      initiatives: true,
      mvp1: true,
      mvp2: false,
    },
    stream: 'stream-mvp1-only',
    repo: 'org/mvp1-only',
    instanceId: 'inst-mvp1-only',
    remoteWrites: true,
    githubAccount: 'bot-account',
    sdlcSource: wb.sdlcSource,
    slots: {
      worker: { occupied: 1, limit: 4, standardLimit: 3 },
      design: { active: 0, limit: 2 },
      evaluator: { active: 0, limit: 2 },
    },
    tokens: { main: 400, design: 600, worker: 1200, evaluator: 300 },
    usageByRole: { main: 400, design: 600, worker: 1200, evaluator: 300 },
    models: { main: 'gpt-5.4', design: 'deepseek-reasoner', worker: 'gpt-5.4', evaluator: 'gpt-5.4-mini' },
    tickets: [
      {
        id: 'mvp1-ticket-1',
        title: 'MVP-1 Deliverable Ticket',
        status: 'running',
        stage: { stage: 'working' },
        deliverableId: 'D-001',
        initiativeId: 'init-mvp1',
        initiativeSlug: 'legacy-mvp1',
      },
    ],
    activeInitiatives: [
      {
        id: 'init-mvp1',
        title: 'MVP-1 仅支持旧宿主主题',
        slug: 'legacy-mvp1',
        stage: 'executing',
        docCount: 1,
        pendingApproval: false,
        ticketIds: ['mvp1-ticket-1'],
        updatedAt: 1797582000000,
      },
    ],
    latestActivitySeq: 0,
    latestChatSeq: 0,
    faults: [],
  }
  base.chatEvents.org__mvp1only = []
  base.activities.org__mvp1only = []
  base.changes.org__mvp1only = {
    'mvp1-ticket-1': {
      ticket: 'mvp1-ticket-1',
      state: 'ok',
      baseCommit: '1234567',
      baseBranch: 'master',
      branch: 'ticket/mvp1-ticket-1',
      baseTree: 'tree-mvp1-1',
      files: [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, binary: false }],
      diffs: [{ path: 'src/a.ts', patch: '@@ -1,1 +1,2 @@\n export const a = 1\n+export const b = 2', truncated: false, binary: false }],
      truncated: false,
    },
  }
  base.initiatives!.org__mvp1only = [
    {
      repo: 'org/mvp1-only',
      initiative: {
        id: 'init-mvp1',
        title: 'MVP-1 仅支持旧宿主主题',
        slug: 'legacy-mvp1',
        stage: 'executing',
        createdAt: 1797581000000,
        updatedAt: 1797582000000,
        archivedAt: null,
      },
      docs: [
        {
          filename: 'plan.md',
          path: 'docs/initiatives/legacy-mvp1/plan.md',
          bytes: 80,
          sha256: '7'.repeat(64),
          content: '# Plan\nMVP-1 only host.',
          approvalStatus: 'valid',
        },
      ],
      approvals: [],
      tickets: [],
      turns: [],
    },
  ]

  return base
}

export function createContractHarness(state: ContractFixtureState = createDefaultFixtureState()) {
  const calls: RecordedCall[] = []
  const sockets: MockEventSource[] = []

  const jsonResponse = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  const fetchMock: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString()
    const method = (init?.method ?? 'GET').toUpperCase()
    const parsedBody =
      typeof init?.body === 'string' && init.body
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined
    const headers = (init?.headers as Record<string, string> | undefined) ?? {}
    calls.push({ method, url: urlStr, body: parsedBody, headers })

    const url = new URL(urlStr, 'http://127.0.0.1:4321')
    const path = url.pathname

    if (method === 'POST' && path === '/auth/exchange') {
      if (state.expectedToken && parsedBody?.token !== state.expectedToken) {
        return jsonResponse(401, { code: 'INVALID_TOKEN', error: 'Invalid launch token' })
      }
      return jsonResponse(200, {
        ok: true,
        csrfToken: state.csrfToken,
        expiresAt: '2026-12-18T18:00:00.000Z',
      })
    }

    if (method === 'GET' && path === '/api/v1/session') {
      return jsonResponse(200, {
        ok: true,
        csrfToken: state.csrfToken,
        expiresAt: '2026-12-18T18:00:00.000Z',
      })
    }

    if (method === 'GET' && path === '/api/v1/repos') {
      return jsonResponse(200, {
        repos: state.repos,
        configWarnings: state.configWarnings,
        canManageBindings: state.canManageBindings ?? true,
        ...(state.manageDisabledReason ? { manageDisabledReason: state.manageDisabledReason } : {}),
      })
    }

    if (method === 'POST' && path === '/api/v1/system/pick-directory') {
      return jsonResponse(200, {
        supported: true,
        cancelled: !state.pickedDirectoryPath,
        path: state.pickedDirectoryPath ?? null,
      })
    }

    if (method === 'POST' && path === '/api/v1/repos/probe') {
      const dir = typeof parsedBody?.repoDir === 'string' ? parsedBody.repoDir.trim() : ''
      const canManage = state.canManageBindings ?? true
      const defaults = {
        canManageBindings: canManage,
        ...(state.manageDisabledReason ? { manageDisabledReason: state.manageDisabledReason } : {}),
        writableDir: '/Users/demo/.config/codex-orchestration/repos',
        actor: 'demo-user',
        image: 'orch-local/codex-node:0.171.0',
        codex: '/opt/homebrew/bin/codex',
        provider: 'openai' as const,
        modelKeyEnv: 'OPENAI_API_KEY',
        gh: '/opt/homebrew/bin/gh',
        envHints: [
          { name: 'OPENAI_API_KEY', provider: 'openai' as const, configured: true },
          { name: 'DEEPSEEK_API_KEY', provider: 'deepseek' as const, configured: false },
        ],
        pickerSupported: true,
      }
      if (!dir) return jsonResponse(200, { defaults })
      const leaf = dir.split('/').filter(Boolean).pop() ?? 'new-app'
      const suggestedRepository = `acme/${leaf}`
      return jsonResponse(200, {
        defaults,
        probe: {
          valid: true,
          repoDir: dir,
          isGitRepo: true,
          currentBranch: 'main',
          suggestedRepository,
          suggestedPrepareKind: 'git',
          alreadyBound: state.repos.some((r) => r.repository === suggestedRepository),
        },
      })
    }

    if (method === 'POST' && path === '/api/v1/repos') {
      if (state.canManageBindings === false) {
        return jsonResponse(409, { code: 'CONFIG_READONLY', error: state.manageDisabledReason ?? 'Readonly config' })
      }
      const repository = String(parsedBody?.repository ?? '').trim()
      if (!repository) {
        return jsonResponse(400, { code: 'BAD_REQUEST', error: 'Missing repository' })
      }
      if (state.repos.some((r) => r.repository === repository)) {
        return jsonResponse(409, { code: 'REPO_ALREADY_EXISTS', error: 'Duplicate repository' })
      }
      const repoKey = repository.replace(/\//g, '__')
      const created: RepoSummary = {
        repoKey,
        repository,
        state: 'stopped',
        defaultSelected: state.repos.length === 0,
        legacy: false,
        capabilities: {
          workbenchView: true,
          activity: true,
          changes: true,
          review: true,
          retry: true,
          grantCheck: true,
          initiatives: true,
        },
        instanceId: null,
        remoteWrites: false,
        githubAccount: null,
        runningTickets: 0,
        activeInitiatives: 0,
        attentionCount: 0,
        faultCount: 0,
      }
      state.repos = [...state.repos, created]
      return jsonResponse(201, {
        repo: created,
        repos: state.repos,
        configWarnings: state.configWarnings,
        canManageBindings: true,
      })
    }

    const repoMatch = /^\/api\/v1\/repos\/([^/]+)\/(.+)$/.exec(path)
    if (!repoMatch) {
      return jsonResponse(404, { code: 'NOT_FOUND', error: 'Unknown route' })
    }
    const repoKey = decodeURIComponent(repoMatch[1])
    const subPath = repoMatch[2]
    const repo = state.repos.find((r) => r.repoKey === repoKey)
    if (!repo) {
      return jsonResponse(404, { code: 'REPO_NOT_FOUND', error: 'Unknown repo' })
    }

    if (method === 'POST') {
      if (parsedBody?.repository !== repo.repository) {
        return jsonResponse(400, { code: 'REPO_MISMATCH', error: 'Repository mismatch' })
      }
    }

    if (method === 'POST' && subPath === 'remove') {
      if (parsedBody?.confirmRepository !== repo.repository) {
        return jsonResponse(400, { code: 'BAD_REQUEST', error: 'Confirm repository mismatch' })
      }
      state.repos = state.repos.filter((r) => r.repoKey !== repoKey)
      return jsonResponse(200, {
        removed: repo.repository,
        repos: state.repos,
        configWarnings: state.configWarnings,
        canManageBindings: state.canManageBindings ?? true,
      })
    }

    if (method === 'POST' && subPath === 'activate') {
      const updated: RepoSummary = {
        ...repo,
        state: 'connected',
        capabilities: {
          workbenchView: true,
          activity: true,
          changes: true,
          review: true,
          retry: true,
          grantCheck: true,
        },
        instanceId: `inst-${repoKey}`,
      }
      state.repos = state.repos.map((r) => (r.repoKey === repoKey ? updated : r))
      if (!state.workbenches[repoKey]) {
        state.workbenches[repoKey] = {
          version: 1,
          legacy: false,
          capabilities: { ...updated.capabilities },
          stream: `stream-${repoKey}`,
          repo: updated.repository,
          instanceId: updated.instanceId,
          remoteWrites: false,
          githubAccount: updated.githubAccount,
          slots: { worker: { occupied: 0, limit: 4, standardLimit: 3 }, design: { active: 0, limit: 2 } },
          tokens: { main: 0, worker: 0, design: 0 },
          models: { main: null, worker: null, design: null },
          tickets: [],
          activeInitiatives: [],
          latestActivitySeq: 0,
          latestChatSeq: 0,
          faults: [],
        }
      }
      return jsonResponse(200, { repo: updated })
    }

    if (method === 'POST' && subPath === 'stop') {
      const updated: RepoSummary = {
        ...repo,
        state: 'stopped',
        instanceId: null,
        staleCode: false,
        runningTickets: 0,
        activeInitiatives: 0,
      }
      state.repos = state.repos.map((r) => (r.repoKey === repoKey ? updated : r))
      return jsonResponse(200, { repo: updated })
    }

    if (method === 'POST' && subPath === 'restart') {
      const updated: RepoSummary = {
        ...repo,
        state: 'connected',
        staleCode: false,
        instanceId: `inst-${repoKey}-restarted`,
      }
      state.repos = state.repos.map((r) => (r.repoKey === repoKey ? updated : r))
      return jsonResponse(200, { repo: updated })
    }

    if (method === 'GET' && subPath === 'workbench') {
      const wb = state.workbenches[repoKey]
      if (!wb) return jsonResponse(503, { code: 'HOST_UNAVAILABLE', error: 'Host stopped' })
      return jsonResponse(200, wb)
    }

    if (method === 'GET' && subPath === 'events') {
      const after = Number(url.searchParams.get('after') ?? '0')
      const list = (state.chatEvents[repoKey] ?? []).filter((e) => e.seq > after)
      return jsonResponse(200, list)
    }

    if (method === 'GET' && subPath === 'activity') {
      if (repo.legacy) return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0')
      const items: ActivitySummary[] = (state.activities[repoKey] ?? [])
        .filter((a) => a.seq > afterSeq)
        .map(({ detail: _d, ...rest }) => rest)
      return jsonResponse(200, {
        instanceId: repo.instanceId,
        latestSeq: items.at(-1)?.seq ?? afterSeq,
        items,
      })
    }

    const actDetailMatch = /^activity\/(\d+)$/.exec(subPath)
    if (method === 'GET' && actDetailMatch) {
      if (repo.legacy) return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      const seq = Number(actDetailMatch[1])
      const entry = (state.activities[repoKey] ?? []).find((a) => a.seq === seq) ?? null
      return jsonResponse(200, { instanceId: repo.instanceId, entry })
    }

    const changesMatch = /^tickets\/([^/]+)\/changes$/.exec(subPath)
    if (method === 'GET' && changesMatch) {
      if (repo.legacy) return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      const tid = decodeURIComponent(changesMatch[1])
      const data = state.changes[repoKey]?.[tid]
      if (!data) return jsonResponse(404, { code: 'TICKET_NOT_FOUND', error: 'Unknown ticket' })
      const requestedPath = url.searchParams.get('path')
      if (requestedPath) {
        return jsonResponse(200, {
          ...data,
          diffs: [
            {
              path: requestedPath,
              patch: `@@ -1,1 +1,2 @@\n-old\n+new line in ${requestedPath}`,
              truncated: false,
              binary: false,
            },
          ],
        })
      }
      return jsonResponse(200, data)
    }

    const reviewMatch = /^tickets\/([^/]+)\/review$/.exec(subPath)
    if (method === 'POST' && reviewMatch) {
      const tid = decodeURIComponent(reviewMatch[1])
      const conflictTree = state.reviewConflictTrees?.[`${repoKey}::${tid}`]
      if (conflictTree && parsedBody?.strategy === 'strict' && parsedBody?.baseTree !== conflictTree) {
        return jsonResponse(409, {
          ok: false,
          conflict: true,
          code: 'BASE_TREE_CONFLICT',
          error: 'Workspace baseTree changed since review started',
          ticket: tid,
          requestedBaseTree: parsedBody?.baseTree,
          currentBaseTree: conflictTree,
          workspaceState: 'ok',
        })
      }
      const wb = state.workbenches[repoKey]
      const t = wb?.tickets.find((x) => x.id === tid)
      const isPaused = Boolean(t && (t.status === 'paused' || t.pauseCause))
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        ticket: tid,
        baseTree: parsedBody?.baseTree,
        currentBaseTree: conflictTree ?? parsedBody?.baseTree,
        strategy: parsedBody?.strategy ?? 'strict',
        status: isPaused ? 'paused' : 'queued',
        count: Array.isArray(parsedBody?.comments) ? parsedBody.comments.length : 0,
        triggerId: `review:${parsedBody?.id}`,
      })
    }

    if (method === 'POST' && subPath === 'say') {
      const list = state.chatEvents[repoKey] ?? []
      const nextSeq = (list.at(-1)?.seq ?? 0) + 1
      list.push({
        seq: nextSeq,
        id: String(parsedBody?.id ?? `msg-${nextSeq}`),
        kind: 'user',
        text: String(parsedBody?.text ?? ''),
      })
      state.chatEvents[repoKey] = list
      return jsonResponse(200, { trigger: parsedBody?.id, thread: 'terminal:default' })
    }

    if (method === 'POST' && subPath === 'answer') {
      return jsonResponse(200, {
        id: parsedBody?.id,
        ticket: parsedBody?.ticket,
        question: parsedBody?.question,
        status: parsedBody?.mode === 'save' ? 'paused' : 'queued',
      })
    }

    if (method === 'POST' && subPath === 'grant-check') {
      if (state.grantCheckDelayMs) {
        await new Promise((r) => setTimeout(r, state.grantCheckDelayMs))
      }
      const resp = state.grantCheckResponses[repoKey] ?? {
        repository: repo.repository,
        githubAccount: repo.githubAccount,
        configured: true,
        verified: true,
        canPush: true,
        remoteWrites: repo.remoteWrites,
      }
      return jsonResponse(200, resp)
    }

    if (method === 'POST' && subPath === 'grant') {
      if (parsedBody?.confirmRepository !== repo.repository) {
        return jsonResponse(400, { code: 'BAD_REQUEST', error: 'confirmRepository mismatch' })
      }
      repo.remoteWrites = true
      if (state.workbenches[repoKey]) state.workbenches[repoKey].remoteWrites = true
      return jsonResponse(200, { repository: repo.repository, remoteWrites: true })
    }

    if (method === 'POST' && subPath === 'revoke') {
      repo.remoteWrites = false
      if (state.workbenches[repoKey]) state.workbenches[repoKey].remoteWrites = false
      return jsonResponse(200, { repository: repo.repository, remoteWrites: false })
    }

    const pauseMatch = /^tickets\/([^/]+)\/pause$/.exec(subPath)
    if (method === 'POST' && pauseMatch) {
      return jsonResponse(200, { paused: decodeURIComponent(pauseMatch[1]) })
    }

    const resumeMatch = /^tickets\/([^/]+)\/resume$/.exec(subPath)
    if (method === 'POST' && resumeMatch) {
      return jsonResponse(200, { resumed: decodeURIComponent(resumeMatch[1]) })
    }

    const retryMatch = /^tickets\/([^/]+)\/retry$/.exec(subPath)
    if (method === 'POST' && retryMatch) {
      return jsonResponse(200, {
        retried: decodeURIComponent(retryMatch[1]),
        assignmentId: 'assignment:1',
        status: 'queued',
      })
    }

    if (method === 'POST' && subPath === 'role-model') {
      const role = String(parsedBody?.role ?? '') as Role
      const model = String(parsedBody?.model ?? '')
      if (!ALL_ROLES.includes(role)) {
        return jsonResponse(400, { code: 'BAD_REQUEST', error: `Unknown role: ${role}` })
      }
      if (repo.legacy && role !== 'main' && role !== 'worker') {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host does not support role' })
      }
      if (!repo.capabilities.mvp1 && !['main', 'worker', 'design'].includes(role)) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-1 SDLC orchestration commands',
        })
      }
      const wb = state.workbenches[repoKey]
      if (wb) {
        wb.models = {
          main: wb.models?.main ?? null,
          worker: wb.models?.worker ?? null,
          design: wb.models?.design ?? null,
          ...wb.models,
          [role]: model || null,
        }
      }
      return jsonResponse(200, { role, newSessionModel: model || 'default' })
    }

    if (method === 'GET' && subPath === 'traces') {
      if (repo.legacy) {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      }
      const list = (state.debugTraces?.[repoKey] ?? []).map((d) => d.summary)
      return jsonResponse(200, {
        repo: repo.repository,
        provider: 'deepseek',
        usageByRole: state.workbenches[repoKey]?.usageByRole,
        latencyByRole: state.workbenches[repoKey]?.latencyByRole,
        traces: list,
      })
    }

    const debugTraceShowMatch = /^traces\/([^/]+)$/.exec(subPath)
    if (method === 'GET' && debugTraceShowMatch) {
      if (repo.legacy) {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      }
      const id = decodeURIComponent(debugTraceShowMatch[1])
      const found = (state.debugTraces?.[repoKey] ?? []).find(
        (d) => d.summary.id === id || d.summary.chatMessageId === id,
      )
      if (!found) return jsonResponse(404, { code: 'TRACE_NOT_FOUND', error: 'Unknown trace' })
      return jsonResponse(200, found)
    }

    if (method === 'GET' && subPath === 'trace') {
      const ticketQ = url.searchParams.get('ticket')
      const initQ = url.searchParams.get('initiative')
      const trigQ = url.searchParams.get('trigger')
      const key = ticketQ
        ? `${repoKey}::ticket:${ticketQ}`
        : initQ
          ? `${repoKey}::init:${initQ}`
          : `${repoKey}::trig:${trigQ ?? ''}`
      return jsonResponse(200, state.traces?.[key] ?? { tickets: [], channel: [] })
    }

    if (method === 'POST' && subPath === 'faults/clear') {
      if (repo.legacy) {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      }
      const owner = String(parsedBody?.owner ?? '').trim()
      if (!owner) {
        return jsonResponse(400, { code: 'BAD_REQUEST', error: 'Fault owner is required' })
      }
      const wb = state.workbenches[repoKey]
      if (wb) {
        wb.faults = wb.faults.filter((f) => f.owner !== owner)
      }
      repo.faultCount = wb?.faults.length ?? 0
      return jsonResponse(200, { ok: true, owner, cleared: true })
    }

    if (method === 'GET' && subPath === 'initiatives') {
      if (repo.legacy || repo.capabilities.initiatives === false) {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      }
      const gateDocs = new Set(['intent.md', 'spec.md', 'plan.md'])
      const list: InitiativeListItem[] = (state.initiatives?.[repoKey] ?? []).map((d) => ({
        id: d.initiative.id,
        title: d.initiative.title,
        slug: d.initiative.slug,
        stage: d.initiative.stage,
        model: d.initiative.model,
        requestedModel: d.initiative.requestedModel,
        createdAt: d.initiative.createdAt,
        updatedAt: d.initiative.updatedAt,
        archivedAt: d.initiative.archivedAt,
        docCount: d.docs.length,
        running: Boolean(d.initiative.running),
        pendingApproval:
          d.initiative.stage !== 'archived' &&
          (d.initiative.stage === 'awaiting_approval' ||
            d.docs.some(
              (doc) => gateDocs.has(doc.filename.toLowerCase()) && doc.approvalStatus !== 'valid',
            )),
        ticketCount: d.tickets.length,
        ticketIds: d.tickets.map((t) => t.ticketId),
      }))
      return jsonResponse(200, { repo: repo.repository, initiatives: list })
    }

    const syncInitiativeChain = (detail: InitiativeDetailResponse) => {
      const isBundleMember = (f: string) => f === 'plan.md' || f.startsWith('plans/')
      const intentDoc = detail.docs.find((d) => d.filename === 'intent.md')
      const specDoc = detail.docs.find((d) => d.filename === 'spec.md')
      const planDoc = detail.docs.find((d) => d.filename === 'plan.md')
      const bundleStatus = detail.planBundle?.approvalStatus ?? planDoc?.approvalStatus ?? 'unapproved'
      const staleDocs: string[] = []
      const unapprovedDocs: string[] = []
      if (intentDoc) {
        if (intentDoc.approvalStatus === 'stale') staleDocs.push('intent.md')
        else if (intentDoc.approvalStatus === 'unapproved') unapprovedDocs.push('intent.md')
      }
      if (specDoc) {
        if (specDoc.approvalStatus === 'stale') staleDocs.push('spec.md')
        else if (specDoc.approvalStatus === 'unapproved') unapprovedDocs.push('spec.md')
      }
      if (planDoc) {
        if (bundleStatus === 'stale') staleDocs.push('__plan_bundle__')
        else if (bundleStatus === 'unapproved') unapprovedDocs.push('__plan_bundle__')
        for (const d of detail.docs) {
          if (isBundleMember(d.filename)) {
            d.inPlanBundle = true
            d.approvalTarget = '__plan_bundle__'
            d.approvalStatus = bundleStatus
            if (detail.planBundle) d.latestApproval = detail.planBundle.latestApproval ?? null
          }
        }
      }
      detail.intentSha256 = intentDoc?.sha256 ?? null
      detail.specSha256 = specDoc?.sha256 ?? null
      detail.planBundleSha256 = detail.planBundle?.sha256 ?? detail.planBundleSha256 ?? planDoc?.sha256 ?? null
      detail.staleDocs = staleDocs
      detail.unapprovedDocs = unapprovedDocs
      detail.chainValid = Boolean(planDoc && staleDocs.length === 0 && unapprovedDocs.length === 0)
      return detail
    }

    const initShowMatch = /^initiatives\/([^/]+)$/.exec(subPath)
    if (method === 'GET' && initShowMatch) {
      if (repo.legacy || repo.capabilities.initiatives === false) {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      }
      const idOrSlug = decodeURIComponent(initShowMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      return jsonResponse(200, syncInitiativeChain(detail))
    }

    const initMsgMatch = /^initiatives\/([^/]+)\/message$/.exec(subPath)
    if (method === 'POST' && initMsgMatch) {
      const idOrSlug = decodeURIComponent(initMsgMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      if (detail.initiative.stage === 'archived') {
        return jsonResponse(409, { code: 'INITIATIVE_ARCHIVED', error: 'Initiative archived' })
      }
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        stage: detail.initiative.stage,
        status: 'queued',
      })
    }

    const initPlanPreviewMatch = /^initiatives\/([^/]+)\/plan-preview$/.exec(subPath)
    if (method === 'GET' && initPlanPreviewMatch) {
      if (repo.legacy || !repo.capabilities.mvp1) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-1 SDLC orchestration commands',
        })
      }
      const idOrSlug = decodeURIComponent(initPlanPreviewMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const explicit =
        state.planPreviews?.[`${repoKey}::${detail.initiative.id}`] ??
        state.planPreviews?.[`${repoKey}::${detail.initiative.slug}`]
      if (explicit) {
        return jsonResponse(200, {
          ...explicit,
          waivers: detail.waivers ?? explicit.waivers,
        })
      }
      syncInitiativeChain(detail)
      return jsonResponse(200, {
        ok: Boolean(detail.planGraph?.ok ?? true),
        repo: repo.repository,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        planBundleSha256: detail.planBundleSha256 ?? null,
        issues: detail.planGraph?.issues ?? [],
        graph: detail.planGraph?.ok
          ? {
              planType: detail.planGraph.planType ?? 'feature',
              deliverableMapHeading: detail.planGraph.deliverableMapHeading ?? 'Task Map and Dependencies',
              bundleSha256: detail.planGraph.bundleSha256 ?? detail.planBundleSha256 ?? '',
              deliverables: detail.planGraph.deliverables,
              gates: detail.planGraph.gates,
              tasks: detail.planGraph.tasks,
            }
          : null,
        wave1DeliverableIds: (detail.planGraph?.deliverables ?? [])
          .filter((d) => d.dependsOn.length === 0)
          .map((d) => d.id),
        preflight: {
          worktree: {
            isGitRepo: true,
            clean: true,
            code: 'OK',
            dirtyFiles: [],
            ignoredInitiativeFiles: [],
            unpushedCommits: 0,
            upstreamRef: 'origin/master',
            message: null,
          },
          plannedBaseCommit: null,
          baseDriftByDeliverable: {},
        },
        chainValid: Boolean(detail.chainValid),
        staleDocs: detail.staleDocs ?? [],
        unapprovedDocs: detail.unapprovedDocs ?? [],
        latestPlanEval: detail.latestEvals?.[PLAN_BUNDLE_DOC_PATH] ?? null,
        waivers: detail.waivers ?? [],
        evalsCount: detail.evals?.length ?? 0,
      })
    }

    const initWaiveMatch = /^initiatives\/([^/]+)\/waive$/.exec(subPath)
    if (method === 'POST' && initWaiveMatch) {
      if (repo.legacy || !repo.capabilities.mvp1) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-1 SDLC orchestration commands',
        })
      }
      const idOrSlug = decodeURIComponent(initWaiveMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const reason = String(parsedBody?.reason ?? '').trim()
      if (!reason) return jsonResponse(400, { code: 'BAD_REQUEST', error: 'Reason required' })
      const kind = String(parsedBody?.kind ?? '') as InitiativeWaiver['kind']
      const target = String(parsedBody?.target ?? '')
      const waiver: InitiativeWaiver = {
        id: String(parsedBody?.waiverId ?? `W-${Date.now().toString(36)}`),
        initiativeId: detail.initiative.id,
        kind,
        target,
        targetSha256: typeof parsedBody?.targetSha256 === 'string' ? parsedBody.targetSha256 : null,
        reason,
        waivedBy: String(parsedBody?.waivedBy ?? 'me'),
        waiverHash: '9f8e7d6c5b4a3210',
        idempotencyKey: String(parsedBody?.id ?? ''),
        payloadHash: 'w'.repeat(64),
        createdAt: Date.now(),
      }
      detail.waivers = [...(detail.waivers ?? []), waiver]
      const header =
        kind === 'stage' && target === 'intent'
          ? `Intent: Waived by human (${waiver.id}, sha256: ${waiver.waiverHash.slice(0, 8)})`
          : kind === 'stage' && target === 'spec'
            ? {
                specification: `Specification: Waived by human (${waiver.id})`,
                specificationVersion: `Specification version: waived-${waiver.waiverHash.slice(0, 8)}`,
                lines: `Specification: Waived by human (${waiver.id})\nSpecification version: waived-${waiver.waiverHash.slice(0, 8)}`,
              }
            : null
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        waiver,
        header,
      })
    }

    const initEvalMatch = /^initiatives\/([^/]+)\/eval$/.exec(subPath)
    if (method === 'POST' && initEvalMatch) {
      if (repo.legacy || !repo.capabilities.mvp1) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-1 SDLC orchestration commands',
        })
      }
      const idOrSlug = decodeURIComponent(initEvalMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const docPath = String(parsedBody?.docPath ?? PLAN_BUNDLE_DOC_PATH) as
        | 'intent.md'
        | 'spec.md'
        | '__plan_bundle__'
      const custom = state.evalResponses?.[`${repoKey}::${detail.initiative.id}::${docPath}`]
      const targetSha256 =
        docPath === PLAN_BUNDLE_DOC_PATH
          ? (detail.planBundleSha256 ?? '5'.repeat(64))
          : (detail.docs.find((d) => d.filename === docPath)?.sha256 ?? '1'.repeat(64))
      const evalRecord: InitiativeEvalRecord = custom?.eval ?? {
        id: `eval-${docPath}-${Date.now()}`,
        initiativeId: detail.initiative.id,
        docPath,
        targetSha256,
        verdict: 'READY',
        score: 88,
        dimensionScores: { clarity: 90, grounding: 86 },
        findings: [],
        needsHumanDecision: false,
        blockerClass: 'none',
        round: 1,
        whatWasNotChecked: 'External production endpoints',
        reportPath: `.codex/tickets/reviews/${detail.initiative.slug}-${docPath}.md`,
        report: `# Cold Eval (${docPath})\nReady for review.\n<script>window.__evalXss=true</script>`,
        threadId: 'cold-eval-new-thread',
        model: 'gpt-5.4-mini',
        idempotencyKey: String(parsedBody?.id ?? ''),
        payloadHash: 'e'.repeat(64),
        createdAt: Date.now(),
      }
      detail.evals = [evalRecord, ...(detail.evals ?? [])]
      detail.latestEvals = {
        'intent.md': detail.latestEvals?.['intent.md'] ?? null,
        'spec.md': detail.latestEvals?.['spec.md'] ?? null,
        __plan_bundle__: detail.latestEvals?.[PLAN_BUNDLE_DOC_PATH] ?? null,
        [docPath]: evalRecord,
      }
      return jsonResponse(200, {
        ok: evalRecord.verdict !== 'infra_error',
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        docPath,
        targetSha256,
        status: custom?.status ?? (evalRecord.verdict === 'READY' ? 'ready' : 'not_ready'),
        eval: evalRecord,
        rounds: [evalRecord],
        autoRevised: false,
        roundsUsed: evalRecord.verdict === 'infra_error' ? 0 : evalRecord.round,
        maxRounds: 2,
      })
    }

    const initGateApproveMatch = /^initiatives\/([^/]+)\/gate-approve$/.exec(subPath)
    if (method === 'POST' && initGateApproveMatch) {
      if (repo.legacy || !repo.capabilities.mvp1) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-1 SDLC orchestration commands',
        })
      }
      const idOrSlug = decodeURIComponent(initGateApproveMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const gateId = String(parsedBody?.gateId ?? '')
      const gate = (detail.gates ?? []).find((g) => g.gateId === gateId)
      if (!gate) return jsonResponse(404, { code: 'GATE_NOT_FOUND', error: `Unknown gate: ${gateId}` })
      if (parsedBody?.planBundleSha256 && parsedBody.planBundleSha256 !== gate.planBundleSha256) {
        return jsonResponse(409, { code: 'STALE_GATE_PLAN_BUNDLE', error: 'Stale planBundleSha256' })
      }
      const unmet = gate.dependsOn.filter(
        (dep) => (detail.deliverables ?? []).find((d) => d.deliverableId === dep)?.status !== 'merged',
      )
      if (unmet.length > 0) {
        return jsonResponse(409, {
          code: 'GATE_DEPENDENCIES_UNMET',
          error: `Unmet deliverables: ${unmet.join(', ')}`,
        })
      }
      gate.status = 'approved'
      gate.approvedBy = String(parsedBody?.approver ?? 'me')
      gate.approvedAt = Date.now()
      gate.approvalNote = typeof parsedBody?.note === 'string' ? parsedBody.note : null
      const unlocked: Array<{ deliverableId: string; ticketId: string }> = []
      for (const did of gate.unlocks) {
        const del = (detail.deliverables ?? []).find((d) => d.deliverableId === did)
        if (del && (del.status === 'waiting_gate' || del.status === 'pending')) {
          del.status = 'spawned'
          del.ticketId = `ticket-unlock-${did.toLowerCase()}`
          unlocked.push({ deliverableId: did, ticketId: del.ticketId })
        }
      }
      const allDone =
        (detail.deliverables ?? []).every((d) => d.status === 'merged') &&
        (detail.gates ?? []).every((g) => g.status === 'approved')
      if (allDone) detail.initiative.stage = 'completed'
      detail.pendingGateCount = (detail.gates ?? []).filter((g) => g.status === 'pending').length
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        stage: detail.initiative.stage,
        gate,
        unlockedDeliverables: unlocked,
        blockedDeliverables: [],
        completed: allDone,
      })
    }

    const initRecoverMatch = /^initiatives\/([^/]+)\/deliverable-recover$/.exec(subPath)
    if (method === 'POST' && initRecoverMatch) {
      if (repo.legacy || !repo.capabilities.mvp1) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-1 SDLC orchestration commands',
        })
      }
      const idOrSlug = decodeURIComponent(initRecoverMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const did = String(parsedBody?.deliverableId ?? '')
      const action = String(parsedBody?.action ?? '')
      const reason = typeof parsedBody?.reason === 'string' ? parsedBody.reason.trim() : ''
      if ((action === 'waive_dependency' || action === 'waive_base_drift') && !reason) {
        return jsonResponse(400, { code: 'INVALID_RECOVERY_ACTION', error: 'Reason required' })
      }
      let del = (detail.deliverables ?? []).find((d) => d.deliverableId === did)
      if (!del) {
        del = {
          id: `del-${did}`,
          initiativeId: detail.initiative.id,
          deliverableId: did,
          revisionId: 'rev-1',
          planBundleSha256: detail.planBundleSha256 ?? '',
          summary: did,
          tasks: [],
          dependsOn: [],
          gateAfter: null,
          expectedWriteSet: [],
          protectedFiles: [],
          allowedTestPaths: [],
          verifyCommands: [],
          status: 'spawned',
          ticketId: `ticket-rec-${did}`,
          behindBase: false,
          humanNarrowing: null,
          supersededByTicketId: null,
          blockedReason: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }
      } else {
        del.status = action === 'reopen_design' ? 'pending' : 'spawned'
        del.blockedReason = null
        if (action !== 'reopen_design') del.ticketId = del.ticketId ?? `ticket-rec-${did.toLowerCase()}`
      }
      detail.blockedDeliverableCount = (detail.deliverables ?? []).filter(
        (d) => d.status === 'blocked_upstream' || d.status === 'blocked_base_drift',
      ).length
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        action,
        deliverable: del,
        note: `Recovered ${did} via ${action}`,
      })
    }

    const initApproveMatch = /^initiatives\/([^/]+)\/approve$/.exec(subPath)
    if (method === 'POST' && initApproveMatch) {
      const idOrSlug = decodeURIComponent(initApproveMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      if (detail.initiative.stage === 'archived') {
        return jsonResponse(409, { code: 'INITIATIVE_ARCHIVED', error: 'Initiative archived' })
      }
      const docPath = String(parsedBody?.docPath ?? '')
      const forcedErr = state.approveErrorByDoc?.[`${repoKey}::${detail.initiative.id}::${docPath}`]
      if (forcedErr) {
        return jsonResponse(forcedErr.status, { code: forcedErr.code, error: forcedErr.error })
      }
      if (docPath === 'plan.md' || docPath.startsWith('plans/')) {
        return jsonResponse(400, {
          code: 'INVALID_PLAN_APPROVAL_TARGET',
          error: `INVALID_PLAN_APPROVAL_TARGET: plan documents must be approved as __plan_bundle__`,
        })
      }
      if (docPath === '__plan_bundle__') {
        const planDoc = detail.docs.find((d) => d.filename === 'plan.md')
        if (!planDoc) return jsonResponse(404, { code: 'DOC_NOT_FOUND', error: 'plan.md not found' })
        const bundleSha = detail.planBundleSha256 ?? detail.planBundle?.sha256 ?? planDoc.sha256
        if (bundleSha !== parsedBody?.sha256) {
          return jsonResponse(409, {
            code: 'DOC_HASH_MISMATCH',
            error: 'Plan bundle hash mismatch',
            currentSha256: bundleSha,
          })
        }
        const approval = {
          id: `appr-__plan_bundle__-${Date.now()}`,
          initiativeId: detail.initiative.id,
          docPath: '__plan_bundle__',
          sha256: bundleSha,
          approver: String(parsedBody?.approver ?? 'me'),
          approvedAt: Date.now(),
        }
        if (detail.planBundle) {
          detail.planBundle.approvalStatus = 'valid'
          detail.planBundle.latestApproval = approval
          detail.planBundle.requiresReapproval = false
        }
        for (const d of detail.docs) {
          if (d.filename === 'plan.md' || d.filename.startsWith('plans/')) {
            d.approvalStatus = 'valid'
            d.latestApproval = approval
          }
        }
        detail.approvals.push(approval)
        syncInitiativeChain(detail)
        return jsonResponse(200, {
          ok: true,
          initiativeId: detail.initiative.id,
          slug: detail.initiative.slug,
          stage: detail.initiative.stage,
          approval,
          planBundleSha256: bundleSha,
          proposedTickets: detail.proposedTickets ?? [],
        })
      }
      const doc = detail.docs.find((d) => d.filename === docPath)
      if (!doc) return jsonResponse(404, { code: 'DOC_NOT_FOUND', error: 'Doc not found' })
      if (doc.sha256 !== parsedBody?.sha256) {
        return jsonResponse(409, {
          code: 'DOC_HASH_MISMATCH',
          error: 'Document hash mismatch',
          currentSha256: doc.sha256,
        })
      }
      const approval = {
        id: `appr-${docPath}-${Date.now()}`,
        initiativeId: detail.initiative.id,
        docPath,
        sha256: doc.sha256,
        approver: String(parsedBody?.approver ?? 'me'),
        approvedAt: Date.now(),
      }
      doc.approvalStatus = 'valid'
      doc.latestApproval = approval
      detail.approvals.push(approval)
      syncInitiativeChain(detail)
      return jsonResponse(200, {
        ok: true,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        stage: detail.initiative.stage,
        approval,
      })
    }

    const initSpawnMatch = /^initiatives\/([^/]+)\/spawn$/.exec(subPath)
    if (method === 'POST' && initSpawnMatch) {
      if (state.spawnDelayMs) {
        await new Promise((r) => setTimeout(r, state.spawnDelayMs))
      }
      const idOrSlug = decodeURIComponent(initSpawnMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      if (state.spawnStaleError) {
        if (detail.planBundle) detail.planBundle.approvalStatus = 'stale'
        const planDoc = detail.docs.find((d) => d.filename === 'plan.md')
        if (planDoc) planDoc.approvalStatus = 'stale'
        syncInitiativeChain(detail)
        return jsonResponse(409, { code: 'APPROVAL_STALE', error: 'plan bundle changed after approval' })
      }
      syncInitiativeChain(detail)
      if (detail.planBundle?.requiresReapproval) {
        return jsonResponse(409, {
          code: 'APPROVAL_STALE',
          error: 'Legacy plan.md approval requires re-approval as __plan_bundle__',
        })
      }
      if (!detail.chainValid) {
        return jsonResponse(409, {
          code: detail.staleDocs?.length ? 'APPROVAL_STALE' : 'APPROVAL_REQUIRED',
          error: `Approval chain invalid (${[...(detail.staleDocs ?? []), ...(detail.unapprovedDocs ?? [])].join(', ')})`,
        })
      }
      if (state.spawnBaseDriftConflict) {
        const preview =
          state.planPreviews?.[`${repoKey}::${detail.initiative.id}`] ??
          state.planPreviews?.[`${repoKey}::${detail.initiative.slug}`]
        const wave1Ids = preview?.wave1DeliverableIds ?? ['D-001']
        const allWaived = wave1Ids.every((did) => {
          const drift = preview?.preflight?.baseDriftByDeliverable?.[did]
          if (!drift || drift.state !== 'conflicting_drift') return true
          const exactTarget = drift.actualBaseCommit ? `${did}:${drift.actualBaseCommit}` : null
          return (detail.waivers ?? []).some(
            (w) =>
              w.kind === 'base_drift' &&
              (w.target === did || (exactTarget !== null && w.target === exactTarget)),
          )
        })
        if (!allWaived) {
          return jsonResponse(409, {
            code: 'BASE_DRIFT_CONFLICT',
            error: 'Remote baseCommit touched expectedWriteSet (src/schema/index.ts)',
          })
        }
      }
      if (Array.isArray(parsedBody?.skipGates) && parsedBody.skipGates.length > 0) {
        return jsonResponse(400, {
          code: 'GATE_SKIP_FORBIDDEN',
          error: 'Skipping GATE checkpoints in spawn modal is prohibited',
        })
      }
      const rawDeliverables = Array.isArray(parsedBody?.deliverables)
        ? (parsedBody.deliverables as InitiativeSpawnDeliverableInput[])
        : null
      if (rawDeliverables) {
        const planDelivs = detail.planGraph?.deliverables ?? []
        const byId = new Map(planDelivs.map((d) => [d.id, d]))
        const selectedIds = new Set<string>()
        for (const item of rawDeliverables) {
          const node = byId.get(item.deliverableId)
          if (item.skipGate) {
            return jsonResponse(400, { code: 'GATE_SKIP_FORBIDDEN', error: 'Cannot skip gate' })
          }
          if (node && item.expectedWriteSet) {
            if (item.expectedWriteSet.some((p) => !node.expectedWriteSet.includes(p))) {
              return jsonResponse(400, {
                code: 'WRITE_SET_ESCALATION_FORBIDDEN',
                error: 'Cannot expand expectedWriteSet',
              })
            }
          }
          if (node && item.protectedFiles) {
            if (node.protectedFiles.some((p) => !item.protectedFiles!.includes(p))) {
              return jsonResponse(400, {
                code: 'PROTECTED_FILES_REMOVAL_FORBIDDEN',
                error: 'Cannot remove protectedFiles',
              })
            }
          }
          if (item.selected !== false) selectedIds.add(item.deliverableId)
        }
        for (const did of selectedIds) {
          const node = byId.get(did)
          for (const dep of node?.dependsOn ?? []) {
            if (byId.has(dep) && !selectedIds.has(dep)) {
              return jsonResponse(400, {
                code: 'DEPENDENCY_CLOSURE_VIOLATION',
                error: `Cannot select ${did} without upstream ${dep}`,
              })
            }
          }
        }
        const selected = rawDeliverables.filter((d) => d.selected !== false)
        const skipped = rawDeliverables.filter((d) => d.selected === false).map((d) => d.deliverableId)
        detail.initiative.stage = 'executing'
        const spawned = selected.map((d, i) => {
          const tid = `ticket-spawn-${i + 1}`
          const title = d.title ?? d.deliverableId
          const scope = d.humanNarrowing ?? d.scope ?? d.deliverableId
          detail.tickets.push({
            ticketId: tid,
            taskTitle: title,
            approvalId: String(parsedBody?.approvalId ?? ''),
            createdAt: Date.now(),
            title,
            status: 'queued',
            stage: { stage: 'working', action: 'queued' },
            mandate: { strength: 'explicit', scope },
            deliverableId: d.deliverableId,
            behindBase: false,
          })
          state.workbenches[repoKey]?.tickets.push({
            id: tid,
            title,
            status: 'queued',
            stage: { stage: 'working', action: 'queued' },
            mandate: { strength: 'explicit', scope },
            initiativeId: detail.initiative.id,
            initiativeSlug: detail.initiative.slug,
            approvalId: String(parsedBody?.approvalId ?? ''),
            deliverableId: d.deliverableId,
            behindBase: false,
          })
          return {
            ticketId: tid,
            triggerId: `spawn-trig-${i}`,
            deliverableId: d.deliverableId,
            title,
            scope,
            mandate: { strength: 'explicit', scope, policyVersion: 'terminal-1' },
          }
        })
        return jsonResponse(200, {
          ok: true,
          id: parsedBody?.id,
          initiativeId: detail.initiative.id,
          slug: detail.initiative.slug,
          approvalId: parsedBody?.approvalId,
          docPath: PLAN_BUNDLE_DOC_PATH,
          docSha256: detail.planBundleSha256 ?? '',
          planBundleSha256: detail.planBundleSha256 ?? '',
          handoffRevision: 'rev-1',
          handoffManifestSha256: 'm'.repeat(64),
          stage: 'executing',
          tickets: spawned,
          deliverables: detail.deliverables ?? [],
          gates: detail.gates ?? [],
          skippedDeliverables: skipped,
          baseDriftSummary: null,
        })
      }
      const tasks = (parsedBody?.tasks ?? []) as InitiativeSpawnTaskInput[]
      const selected = tasks.filter((t) => t.selected)
      detail.initiative.stage = 'executing'
      const spawned = selected.map((t, i) => {
        const tid = `ticket-spawn-${i + 1}`
        detail.tickets.push({
          ticketId: tid,
          taskTitle: t.title,
          approvalId: String(parsedBody?.approvalId ?? ''),
          createdAt: Date.now(),
          title: t.title,
          status: 'queued',
          stage: { stage: 'working', action: 'queued' },
          mandate: { strength: 'explicit', scope: t.scope },
        })
        state.workbenches[repoKey]?.tickets.push({
          id: tid,
          title: t.title,
          status: 'queued',
          stage: { stage: 'working', action: 'queued' },
          mandate: { strength: 'explicit', scope: t.scope },
          initiativeId: detail.initiative.id,
          initiativeSlug: detail.initiative.slug,
          approvalId: String(parsedBody?.approvalId ?? ''),
        })
        return {
          ticketId: tid,
          triggerId: `spawn-trig-${i}`,
          title: t.title,
          scope: t.scope,
          mandate: { strength: 'explicit', scope: t.scope, policyVersion: 'terminal-1' },
        }
      })
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        approvalId: parsedBody?.approvalId,
        docSha256: detail.docs.find((d) => d.filename === 'plan.md')?.sha256 ?? '',
        stage: 'executing',
        tickets: spawned,
      })
    }

    const initArchiveMatch = /^initiatives\/([^/]+)\/archive$/.exec(subPath)
    if (method === 'POST' && initArchiveMatch) {
      const idOrSlug = decodeURIComponent(initArchiveMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      detail.initiative.stage = 'archived'
      detail.initiative.archivedAt = Date.now()
      return jsonResponse(200, {
        ok: true,
        id: detail.initiative.id,
        slug: detail.initiative.slug,
        stage: 'archived',
        archivedAt: detail.initiative.archivedAt,
      })
    }

    // ================= MVP-2 FROZEN CONTRACT MOCK ROUTES =================

    const initRevCreateMatch = /^initiatives\/([^/]+)\/revisions$/.exec(subPath)
    if (method === 'POST' && initRevCreateMatch) {
      if (repo.legacy || !repo.capabilities.mvp2) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-2 revision/verification/integration-branch commands',
        })
      }
      const idOrSlug = decodeURIComponent(initRevCreateMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      if (detail.draftRevision) {
        return jsonResponse(409, {
          code: 'DRAFT_REVISION_ALREADY_EXISTS',
          error: 'An active draft revision is already open',
        })
      }
      const existingRevs = detail.revisions ?? []
      const nextNum =
        existingRevs.reduce((max, r) => Math.max(max, r.revisionNumber), 0) + 1
      const frozenRev =
        detail.activeRevision ??
        existingRevs.find((r) => r.status === 'approved') ?? {
          id: 'rev-row-base',
          initiativeId: detail.initiative.id,
          revisionNumber: Math.max(1, nextNum - 1),
          revisionId: `rev-${Math.max(1, nextNum - 1)}`,
          status: 'approved' as const,
          draftStage: null,
          snapshotDir: `.codex/state/initiatives/${detail.initiative.id}/revisions/rev-${Math.max(1, nextNum - 1)}`,
          planBundleSha256: detail.planBundleSha256 ?? '5'.repeat(64),
          baseCommit: '2222222222222222222222222222222222222222',
          integrationBranch: detail.integrationBranch?.branch ?? null,
          integrationBranchMode: detail.integrationBranch?.mode ?? 'none',
          integrationBranchCreatedByHost: Boolean(detail.integrationBranch?.createdByHost),
          reason: null,
          actor: 'me',
          createdAt: Date.now() - 10000,
          updatedAt: Date.now() - 10000,
          approvedAt: Date.now() - 10000,
          cancelledAt: null,
          supersededAt: null,
          idempotencyKey: null,
          payloadHash: null,
        }
      const newRev: InitiativeRevision = {
        id: `rev-row-${nextNum}`,
        initiativeId: detail.initiative.id,
        revisionNumber: nextNum,
        revisionId: `rev-${nextNum}`,
        status: 'draft',
        draftStage: (typeof parsedBody?.draftStage === 'string'
          ? parsedBody.draftStage
          : 'spec') as RevisionDraftStage,
        snapshotDir: null,
        planBundleSha256: null,
        baseCommit: typeof parsedBody?.baseCommit === 'string' ? parsedBody.baseCommit : null,
        integrationBranch: detail.integrationBranch?.branch ?? null,
        integrationBranchMode: detail.integrationBranch?.mode ?? 'none',
        integrationBranchCreatedByHost: Boolean(detail.integrationBranch?.createdByHost),
        reason: typeof parsedBody?.reason === 'string' ? parsedBody.reason : null,
        actor: typeof parsedBody?.actor === 'string' ? parsedBody.actor : 'me',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        approvedAt: null,
        cancelledAt: null,
        supersededAt: null,
        idempotencyKey: String(parsedBody?.id ?? ''),
        payloadHash: 'r'.repeat(64),
      }
      detail.revisions = [...existingRevs, newRev]
      detail.draftRevision = newRev
      detail.activeRevision = frozenRev
      detail.downstreamFrozen = true
      const wbSummary = state.workbenches[repoKey]?.activeInitiatives.find(
        (i) => i.id === detail.initiative.id,
      )
      if (wbSummary) {
        wbSummary.draftRevisionId = newRev.revisionId
        wbSummary.draftStage = newRev.draftStage
        wbSummary.downstreamFrozen = true
      }
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        stage: detail.initiative.stage,
        revision: newRev,
        frozenRevision: frozenRev,
        downstreamFrozen: true,
      })
    }

    const initRevCancelMatch = /^initiatives\/([^/]+)\/revisions\/cancel$/.exec(subPath)
    if (method === 'POST' && initRevCancelMatch) {
      if (repo.legacy || !repo.capabilities.mvp2) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-2 revision/verification/integration-branch commands',
        })
      }
      const idOrSlug = decodeURIComponent(initRevCancelMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      if (!detail.draftRevision) {
        return jsonResponse(409, {
          code: 'NO_ACTIVE_DRAFT_REVISION',
          error: 'No active draft revision to cancel',
        })
      }
      const cancelled: InitiativeRevision = {
        ...detail.draftRevision,
        status: 'cancelled',
        cancelledAt: Date.now(),
        updatedAt: Date.now(),
      }
      detail.revisions = (detail.revisions ?? []).map((r) =>
        r.revisionId === cancelled.revisionId ? cancelled : r,
      )
      detail.draftRevision = null
      detail.downstreamFrozen = false
      const restored =
        detail.activeRevision ??
        (detail.revisions ?? []).find((r) => r.status === 'approved') ??
        cancelled
      const wbSummary = state.workbenches[repoKey]?.activeInitiatives.find(
        (i) => i.id === detail.initiative.id,
      )
      if (wbSummary) {
        wbSummary.draftRevisionId = null
        wbSummary.draftStage = null
        wbSummary.downstreamFrozen = false
      }
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        cancelledRevision: cancelled,
        restoredRevision: restored,
        restoredFiles: ['spec.md', 'plan.md'],
        removedFiles: ['plans/tasks/TASK-DRAFT.md'],
        downstreamFrozen: false,
        unlockedDeliverables: [],
        blockedDeliverables: [],
      })
    }

    const initSupersedeMatch = /^initiatives\/([^/]+)\/tickets\/([^/]+)\/supersede$/.exec(subPath)
    if (method === 'POST' && initSupersedeMatch) {
      if (repo.legacy || !repo.capabilities.mvp2) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-2 revision/verification/integration-branch commands',
        })
      }
      const idOrSlug = decodeURIComponent(initSupersedeMatch[1])
      const oldTicketId = decodeURIComponent(initSupersedeMatch[2])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const reason = String(parsedBody?.reason ?? '').trim()
      if (!reason) {
        return jsonResponse(400, { code: 'INVALID_ARGUMENT', error: 'reason is required' })
      }
      const targetRevisionId = String(
        parsedBody?.targetRevisionId ?? detail.activeRevision?.revisionId ?? 'rev-2',
      )
      const includePriorPatch = parsedBody?.includePriorPatch !== false
      const newTicketId = `ticket-sup-${oldTicketId}`
      const wb = state.workbenches[repoKey]
      const oldWbTicket = wb?.tickets.find((t) => t.id === oldTicketId)
      if (oldWbTicket?.status === 'merged') {
        return jsonResponse(409, {
          code: 'TICKET_ALREADY_MERGED',
          error: 'Cannot supersede an already merged ticket',
        })
      }
      const oldRevId = oldWbTicket?.revisionId ?? 'rev-1'
      const delivId = oldWbTicket?.deliverableId ?? null
      if (oldWbTicket) {
        oldWbTicket.status = 'stopped'
        oldWbTicket.stage = { stage: 'ended' }
        oldWbTicket.supersededByTicketId = newTicketId
      }
      wb?.tickets.push({
        id: newTicketId,
        title: `${oldWbTicket?.title ?? oldTicketId} (${targetRevisionId})`,
        status: 'queued',
        stage: { stage: 'working', action: 'queued' },
        initiativeId: detail.initiative.id,
        initiativeSlug: detail.initiative.slug,
        deliverableId: delivId,
        revisionId: targetRevisionId,
        supersededByTicketId: null,
        supersedesTicketId: oldTicketId,
      })
      const oldLink = detail.tickets.find((t) => t.ticketId === oldTicketId)
      if (oldLink) {
        oldLink.status = 'stopped'
        oldLink.stage = { stage: 'ended' }
        oldLink.supersededByTicketId = newTicketId
      }
      detail.tickets.push({
        ticketId: newTicketId,
        taskTitle: `${oldLink?.taskTitle ?? oldTicketId} (${targetRevisionId})`,
        approvalId: 'appr-sup',
        createdAt: Date.now(),
        title: `${oldLink?.title ?? oldTicketId} (${targetRevisionId})`,
        status: 'queued',
        stage: { stage: 'working', action: 'queued' },
        deliverableId: delivId,
        revisionId: targetRevisionId,
        supersededByTicketId: null,
        supersedesTicketId: oldTicketId,
      })
      for (const d of detail.deliverables ?? []) {
        if (d.ticketId === oldTicketId) {
          d.supersededByTicketId = newTicketId
        }
      }
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        oldTicketId,
        newTicketId,
        oldRevisionId: oldRevId,
        targetRevisionId,
        deliverableId: delivId,
        stopped: true,
        remotePrClosed: false,
        remoteBranchDeleted: false,
        priorPatchPath: includePriorPatch ? '.codex/state/handoff/prior-attempt/patch.diff' : null,
        handoffPriorPatch: includePriorPatch ? 'prior-attempt/patch.diff' : null,
        priorPatchBytes: includePriorPatch ? 1024 : 0,
        priorPatchTruncated: false,
        reason,
        actor: 'me',
        createdAt: Date.now(),
      })
    }

    const initIbMatch = /^initiatives\/([^/]+)\/integration-branch$/.exec(subPath)
    if (method === 'POST' && initIbMatch) {
      if (repo.legacy || !repo.capabilities.mvp2) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-2 revision/verification/integration-branch commands',
        })
      }
      const idOrSlug = decodeURIComponent(initIbMatch[1])
      const detail = (state.initiatives?.[repoKey] ?? []).find(
        (d) => d.initiative.id === idOrSlug || d.initiative.slug === idOrSlug,
      )
      if (!detail) return jsonResponse(404, { code: 'INITIATIVE_NOT_FOUND', error: 'Unknown initiative' })
      const action = String(parsedBody?.action ?? '') as 'create' | 'attach' | 'disable'
      const wb = state.workbenches[repoKey]
      const remoteWrites = Boolean(wb?.remoteWrites ?? repo.remoteWrites)
      const account = wb?.githubAccount ?? repo.githubAccount ?? null
      const branch =
        typeof parsedBody?.branch === 'string' && parsedBody.branch.trim()
          ? parsedBody.branch.trim()
          : action === 'create'
            ? `initiative/${detail.initiative.slug}`
            : null

      if (action === 'create' && !remoteWrites) {
        return jsonResponse(403, {
          code: 'GRANT_REQUIRED',
          error: 'GRANT_REQUIRED: active remote write grant required to create integration branch',
        })
      }
      if (action === 'create' || action === 'attach') {
        const confirm = parsedBody?.confirm as Record<string, unknown> | undefined
        if (
          !confirm ||
          confirm.repository !== repo.repository ||
          confirm.account !== account ||
          confirm.branch !== branch
        ) {
          return jsonResponse(403, {
            code: 'CONFIRMATION_REQUIRED',
            error: 'CONFIRMATION_REQUIRED: confirmation payload { repository, account, branch } mismatch',
          })
        }
      }
      const nextMode: IntegrationBranchMode =
        action === 'create' ? 'created' : action === 'attach' ? 'attached' : 'none'
      detail.integrationBranch = {
        revisionId: detail.activeRevision?.revisionId ?? 'rev-1',
        branch: action === 'disable' ? null : branch,
        mode: nextMode,
        createdByHost: action === 'create',
      }
      const wbSummary = wb?.activeInitiatives.find((i) => i.id === detail.initiative.id)
      if (wbSummary) {
        wbSummary.integrationBranch = detail.integrationBranch.branch
        wbSummary.integrationBranchMode = nextMode
      }
      return jsonResponse(200, {
        ok: true,
        id: parsedBody?.id,
        initiativeId: detail.initiative.id,
        slug: detail.initiative.slug,
        action,
        integrationBranch: detail.integrationBranch.branch,
        mode: nextMode,
        createdByHost: action === 'create',
        baseCommit: typeof parsedBody?.baseCommit === 'string' ? parsedBody.baseCommit : null,
        ref: action === 'disable' ? null : `refs/heads/${branch}`,
        repository: repo.repository,
        account,
      })
    }

    const ticketVerifyMatch = /^tickets\/([^/]+)\/verify$/.exec(subPath)
    if (ticketVerifyMatch) {
      if (repo.legacy || !repo.capabilities.mvp2) {
        return jsonResponse(422, {
          code: 'LEGACY_HOST',
          error: 'Connected host does not support MVP-2 revision/verification/integration-branch commands',
        })
      }
      const ticketId = decodeURIComponent(ticketVerifyMatch[1])
      if (method === 'GET') {
        const existing = state.ticketVerifications?.[repoKey]?.[ticketId]
        if (existing) return jsonResponse(200, existing)
        return jsonResponse(200, {
          ok: true,
          ticketId,
          initiativeId: null,
          deliverableId: null,
          revisionId: null,
          reworkRounds: 0,
          maxReworkRounds: 2,
          activeJob: null,
          latest: null,
          records: [],
          gate: {
            allowed: false,
            reason: 'VERIFICATION_REQUIRED',
            verification: null,
            waiverId: null,
          },
          verifierActive: 0,
          verifierQueued: 0,
        })
      }
      if (method === 'POST') {
        const action = String(parsedBody?.action ?? '')
        if (!state.ticketVerifications) state.ticketVerifications = {}
        if (!state.ticketVerifications[repoKey]) state.ticketVerifications[repoKey] = {}
        const cur = state.ticketVerifications[repoKey][ticketId] ?? {
          ok: true as const,
          ticketId,
          initiativeId: null,
          deliverableId: null,
          revisionId: null,
          reworkRounds: 0,
          maxReworkRounds: 2,
          activeJob: null,
          latest: null,
          records: [],
          gate: null,
          verifierActive: 0,
          verifierQueued: 0,
        }
        if (action === 'run') {
          const runId = `vrun-${Date.now().toString(36)}`
          cur.activeJob = {
            runId,
            commitSha: cur.latest?.commit ?? 'aaaa111122223333444455556666777788889999',
            treeSha: cur.latest?.tree ?? 'bbbb111122223333444455556666777788889999',
            bundleSha256: cur.latest?.bundleSha256 ?? '5'.repeat(64),
            state: 'queued',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }
          cur.verifierQueued = 1
          state.ticketVerifications[repoKey][ticketId] = cur
          return jsonResponse(200, {
            ok: true,
            id: parsedBody?.id,
            runId,
            ticketId,
            status: 'queued',
            commit: cur.activeJob.commitSha,
            tree: cur.activeJob.treeSha,
            bundleSha256: cur.activeJob.bundleSha256,
          })
        }
        if (action === 'waive') {
          const reason = String(parsedBody?.reason ?? '').trim()
          if (!reason) {
            return jsonResponse(400, { code: 'INVALID_ARGUMENT', error: 'reason is required' })
          }
          const waiverId = String(parsedBody?.waiverId ?? `W-vfy-${Date.now().toString(36)}`)
          const waivedRec: TicketVerificationRecord = {
            id: `vrec-waive-${Date.now().toString(36)}`,
            ticketId,
            initiativeId: cur.initiativeId,
            deliverableId: cur.deliverableId,
            revisionId: cur.revisionId,
            commit: String(parsedBody?.commit ?? cur.latest?.commit ?? 'aaaa111122223333444455556666777788889999'),
            tree: String(parsedBody?.tree ?? cur.latest?.tree ?? 'bbbb111122223333444455556666777788889999'),
            bundleSha256: String(parsedBody?.bundleSha256 ?? cur.latest?.bundleSha256 ?? '5'.repeat(64)),
            stage: 'waived',
            verdict: 'waived',
            round: cur.reworkRounds,
            blockers: [],
            driftItems: [],
            commandsRun: [],
            addedTestFiles: [],
            whatWasNotChecked: `Explicit human waiver: ${reason}`,
            waiverId,
            reportPath: null,
            patchPath: null,
            report: `## Verification Waived\nReason: ${reason}`,
            threadId: null,
            model: null,
            securityViolation: false,
            idempotencyKey: String(parsedBody?.id ?? ''),
            payloadHash: 'w'.repeat(64),
            createdAt: Date.now(),
            completedAt: Date.now(),
          }
          cur.latest = waivedRec
          cur.records = [waivedRec, ...cur.records]
          cur.activeJob = null
          cur.gate = {
            allowed: true,
            reason: 'waived',
            verification: waivedRec,
            waiverId,
          }
          state.ticketVerifications[repoKey][ticketId] = cur
          const wbTicket = state.workbenches[repoKey]?.tickets.find((t) => t.id === ticketId)
          if (wbTicket) {
            wbTicket.verification = {
              id: waivedRec.id,
              stage: 'waived',
              verdict: 'waived',
              round: cur.reworkRounds,
              maxRounds: 2,
              commit: waivedRec.commit,
              tree: waivedRec.tree,
              bundleSha256: waivedRec.bundleSha256,
              blockersCount: 0,
              driftItemsCount: 0,
              blockers: [],
              driftItems: [],
              reportPath: null,
              patchPath: null,
              waiverId,
              securityViolation: false,
              activeJobStatus: null,
              updatedAt: waivedRec.createdAt,
            }
          }
          return jsonResponse(200, {
            ok: true,
            id: parsedBody?.id,
            ticketId,
            waiverId,
            verification: waivedRec,
          })
        }
        return jsonResponse(400, { code: 'INVALID_ARGUMENT', error: `Unsupported action: ${action}` })
      }
    }

    return jsonResponse(404, { code: 'NOT_FOUND', error: `Unhandled ${method} ${subPath}` })
  }

  const eventSourceFactory: EventSourceFactory = (url) => {
    const es = new MockEventSource(url)
    sockets.push(es)
    return es
  }

  const apiClient = new WorkbenchApiClient(fetchMock)

  return {
    state,
    calls,
    sockets,
    apiClient,
    fetchMock,
    eventSourceFactory,
  }
}
