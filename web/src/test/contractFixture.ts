import { WorkbenchApiClient } from '../api/client.ts'
import type { EventSourceFactory, EventSourceLike } from '../api/sse.ts'
import type {
  ActivityDetailEntry,
  ActivitySummary,
  ChatEvent,
  ConfigWarning,
  GrantCheckResponse,
  RepoSummary,
  TicketChangesResponse,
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
  workbenches: Record<string, WorkbenchView>
  chatEvents: Record<string, ChatEvent[]>
  activities: Record<string, ActivityDetailEntry[]>
  changes: Record<string, Record<string, TicketChangesResponse>>
  grantCheckResponses: Record<string, GrantCheckResponse>
  grantCheckDelayMs?: number
  reviewConflictTrees?: Record<string, string>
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
  }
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

    if (method === 'GET' && path === '/api/v1/repos') {
      return jsonResponse(200, {
        repos: state.repos,
        configWarnings: state.configWarnings,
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
