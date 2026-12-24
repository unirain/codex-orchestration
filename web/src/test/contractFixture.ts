import { WorkbenchApiClient } from '../api/client.ts'
import type { EventSourceFactory, EventSourceLike } from '../api/sse.ts'
import type {
  ActivityDetailEntry,
  ActivitySummary,
  ChatEvent,
  ConfigWarning,
  DebugTraceDetail,
  GrantCheckResponse,
  InitiativeDetailResponse,
  InitiativeListItem,
  InitiativeSpawnTaskInput,
  RepoSummary,
  TicketChangesResponse,
  TraceResponse,
  WorkbenchView,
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
  traces?: Record<string, TraceResponse>
  debugTraces?: Record<string, DebugTraceDetail[]>
  spawnDelayMs?: number
  spawnStaleError?: boolean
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
          { tempId: 'task-1', title: 'Build schema', scope: 'Create nodes and edges', selected: true },
          { tempId: 'task-2', title: 'Sync worker', scope: 'Periodic ingestion', selected: true },
          { tempId: 'task-3', title: 'Optional backfill', scope: 'Run dry-run backfill', selected: false },
        ],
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

    if (method === 'GET' && subPath === 'traces') {
      if (repo.legacy) {
        return jsonResponse(422, { code: 'LEGACY_HOST', error: 'Legacy host' })
      }
      const list = (state.debugTraces?.[repoKey] ?? []).map((d) => d.summary)
      return jsonResponse(200, { repo: repo.repository, provider: 'deepseek', traces: list })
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
    eventSourceFactory,
  }
}
