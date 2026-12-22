import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { App } from './App.tsx'
import { isLowLevelActivityNoise } from './components/ActiveRunsBar.tsx'
import { createContractHarness, createDefaultFixtureState } from './test/contractFixture.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Local Web Workbench — Project Onboarding & Binding Management', () => {
  it('shows empty onboarding CTA with 0 repos, picks & probes directory, adds project and auto-activates', async () => {
    const state = createDefaultFixtureState()
    state.repos = []
    state.pickedDirectoryPath = '/Users/demo/workspace/my-service'
    const harness = createContractHarness(state)

    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    const emptyAddBtn = await screen.findByTestId('empty-add-project-btn')
    fireEvent.click(emptyAddBtn)

    await screen.findByTestId('add-project-modal')
    await waitFor(() => {
      expect((screen.getByTestId('add-repo-codex-input') as HTMLInputElement).value).toBe('/opt/homebrew/bin/codex')
    })

    // Click native directory picker -> triggers probe -> fills repository automatically
    fireEvent.click(screen.getByTestId('pick-dir-btn'))

    await waitFor(() => {
      expect((screen.getByTestId('add-repo-dir-input') as HTMLInputElement).value).toBe('/Users/demo/workspace/my-service')
      expect((screen.getByTestId('add-repo-name-input') as HTMLInputElement).value).toBe('acme/my-service')
      expect(screen.getByTestId('probe-result-badge')).toHaveTextContent('Git 仓库')
    })

    // Submit form -> saves binding & switches to new repo
    fireEvent.click(screen.getByTestId('add-project-submit-btn'))

    await waitFor(() => {
      expect(screen.queryByTestId('add-project-modal')).toBeNull()
    })

    const addCall = harness.calls.find((c) => c.method === 'POST' && c.url === '/api/v1/repos')
    expect(addCall).toBeTruthy()
    expect(addCall?.body?.repository).toBe('acme/my-service')
    expect(addCall?.body?.repoDir).toBe('/Users/demo/workspace/my-service')

    // Auto-activation requested after save
    await waitFor(() => {
      const actCall = harness.calls.find((c) => c.method === 'POST' && c.url.includes('/acme__my-service/activate'))
      expect(actCall).toBeTruthy()
    })
  })

  it('allows removing a project binding with explicit confirmation without touching code', async () => {
    const state = createDefaultFixtureState()
    const harness = createContractHarness(state)

    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    await screen.findByTestId('repo-nav-org__demo')
    fireEvent.click(screen.getByTestId('repo-remove-org__demo'))

    const modal = await screen.findByTestId('remove-project-modal')
    expect(modal).toHaveTextContent('仅删除对应的本地绑定配置文件')
    fireEvent.click(screen.getByTestId('remove-project-confirm-btn'))

    await waitFor(() => {
      expect(screen.queryByTestId('remove-project-modal')).toBeNull()
      expect(screen.queryByTestId('repo-nav-org__demo')).toBeNull()
    })

    const removeCall = harness.calls.find((c) => c.method === 'POST' && c.url === '/api/v1/repos/org__demo/remove')
    expect(removeCall?.body).toEqual({
      repository: 'org/demo',
      confirmRepository: 'org/demo',
    })
  })

  it('rehydrates CSRF token from /api/v1/session on page reload without URL launch token', async () => {
    const state = createDefaultFixtureState()
    state.repos = []
    const harness = createContractHarness(state)
    // Simulate a reloaded page where the cookie persists but in-memory csrfToken starts null
    harness.apiClient.setCsrfToken(null)

    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    const emptyAddBtn = await screen.findByTestId('empty-add-project-btn')
    fireEvent.click(emptyAddBtn)
    await screen.findByTestId('add-project-modal')

    const probeCall = harness.calls.find((c) => c.method === 'POST' && c.url === '/api/v1/repos/probe')
    expect(probeCall?.headers?.['X-CSRF-Token']).toBe(state.csrfToken)
  })

  it('replaces started activity step via replacesSeq and shows failed timeline instead of spinning forever', async () => {
    const state = createDefaultFixtureState()
    state.activities['org__demo'] = []
    const harness = createContractHarness(state)

    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)
    await screen.findByTestId('conversation-stream')
    await waitFor(() => expect(harness.sockets.length).toBeGreaterThan(0))

    const sock = harness.sockets[harness.sockets.length - 1]
    sock.emit('activity.batch', {
      repoKey: 'org__demo',
      repository: 'org/demo',
      instanceId: 'inst-demo-1',
      latestSeq: 1,
      items: [
        {
          seq: 1,
          instanceId: 'inst-demo-1',
          owner: 'main',
          kind: 'lifecycle',
          status: 'started',
          summary: 'Opening main session',
          startedAt: Date.now() - 1000,
          hasDetail: false,
          truncated: false,
        },
      ],
    })

    const timeline = await screen.findByTestId('sse-timeline-main')
    expect(timeline).toHaveTextContent('Main 正在评估路由…')
    expect(timeline).toHaveTextContent('Opening main session')

    sock.emit('activity.batch', {
      repoKey: 'org__demo',
      repository: 'org/demo',
      instanceId: 'inst-demo-1',
      latestSeq: 2,
      items: [
        {
          seq: 2,
          replacesSeq: 1,
          instanceId: 'inst-demo-1',
          owner: 'main',
          kind: 'error',
          status: 'failed',
          summary: 'Session open failed: bad version',
          startedAt: Date.now() - 1000,
          endedAt: Date.now(),
          durationMs: 1000,
          hasDetail: true,
          truncated: false,
        },
      ],
    })

    await waitFor(() => {
      const updated = screen.getByTestId('sse-timeline-main')
      expect(updated).toHaveTextContent('Main 执行异常')
      expect(updated).toHaveTextContent('Session open failed: bad version')
      expect(updated).not.toHaveTextContent('Opening main session')
    })
  })

  it('disables add button with clear reason in read-only single-file --config mode', async () => {
    const state = createDefaultFixtureState()
    state.repos = []
    state.canManageBindings = false
    state.manageDisabledReason = '当前以单文件 --config 模式启动'
    const harness = createContractHarness(state)

    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    const emptyAddBtn = await screen.findByTestId('empty-add-project-btn')
    expect(emptyAddBtn).toBeDisabled()
    expect(screen.getByTestId('sidebar-add-project-btn')).toBeDisabled()
    expect(screen.getByText('当前以单文件 --config 模式启动')).toBeInTheDocument()
  })

  it('renders idle discovery initiative without false spinner/待批, labels Design reply as 主题, and dismisses faults', async () => {
    const state = createDefaultFixtureState()
    const repo = state.repos[0]
    repo.capabilities.initiatives = true
    repo.faultCount = 1
    state.workbenches['org__demo'].capabilities.initiatives = true
    state.workbenches['org__demo'].faults = [
      { owner: 'main', message: 'Missing or invalid initiativeId' },
    ]
    state.workbenches['org__demo'].activeInitiatives = [
      {
        id: 'init-arch',
        title: '梳理当前工程结构与架构',
        slug: 'project-architecture-overview',
        stage: 'discovery',
        docCount: 1,
        running: false,
        pendingApproval: false,
        ticketIds: [],
        updatedAt: Date.now(),
      },
    ]
    state.initiatives = {
      org__demo: [
        {
          repo: 'org/demo',
          initiative: {
            id: 'init-arch',
            title: '梳理当前工程结构与架构',
            slug: 'project-architecture-overview',
            stage: 'discovery',
            hasSession: true,
            running: false,
            createdAt: Date.now() - 5000,
            updatedAt: Date.now(),
            archivedAt: null,
          },
          docs: [
            {
              filename: 'architecture-overview.md',
              path: 'docs/initiatives/project-architecture-overview/architecture-overview.md',
              bytes: 1200,
              sha256: 'abc1234567890',
              content: '# Architecture',
              approvalStatus: 'unapproved',
            },
          ],
          approvals: [],
          tickets: [],
          turns: [],
        },
      ],
    }
    state.chatEvents['org__demo'] = [
      {
        seq: 1,
        id: 'u-1',
        kind: 'user',
        text: '梳理下这个工程',
      },
      {
        seq: 2,
        id: 'n-1',
        kind: 'notice',
        initiative: 'init-arch',
        text: '已开启探索主题「梳理当前工程结构与架构」(project-architecture-overview)。',
      },
      {
        seq: 3,
        id: 'r-1',
        kind: 'reply',
        initiative: 'init-arch',
        text: '已完成工程结构与架构梳理。',
      },
      {
        seq: 4,
        id: 'r-2',
        kind: 'reply',
        text: '这是一条普通轻问答回复。',
      },
    ]

    const harness = createContractHarness(state)
    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    const navItem = await screen.findByTestId('initiative-nav-init-arch')
    expect(navItem).toHaveTextContent('1文档')
    expect(navItem).not.toHaveTextContent('待批')
    expect(navItem.querySelector('.spin')).toBeNull()
    expect(navItem.querySelector('.dot')).not.toBeNull()

    const stream = screen.getByTestId('conversation-stream')
    expect(stream).toHaveTextContent('主题 · 梳理当前工程结构与架构')
    expect(stream).toHaveTextContent('轻问答 · 直接回复')
    const artifactButtons = screen.getAllByTestId('artifact-init-init-arch')
    expect(artifactButtons.length).toBe(1)
    expect(artifactButtons[0]).toHaveTextContent('查看主题「梳理当前工程结构与架构」文档')
    expect(artifactButtons[0]).not.toHaveTextContent('文档与审批')

    // Dismiss stale fault
    const dismissBtn = screen.getByTestId('fault-dismiss-main')
    fireEvent.click(dismissBtn)
    await waitFor(() => {
      expect(screen.queryByTestId('faults-section')).toBeNull()
    })
    const clearCall = harness.calls.find((c) => c.url.endsWith('/faults/clear'))
    expect(clearCall?.body).toMatchObject({ repository: 'org/demo', owner: 'main' })
  })

  it('displays clickable reply metrics under assistant answer, opens Trace tab in inspector panel, and expands to fullscreen modal', async () => {
    const state = createDefaultFixtureState()
    state.chatEvents['org__demo'] = [
      { seq: 1, id: 'q-trace-1', kind: 'user', text: '分析数据采集是否存在优化空间' },
      {
        seq: 2,
        id: 'notice-trace-1',
        kind: 'notice',
        initiative: 'init-1',
        text: '已继续探索主题「梳理当前工程结构与架构」(project-architecture-overview)。',
      },
      {
        seq: 3,
        id: 'r-trace-1',
        kind: 'reply',
        initiative: 'init-1',
        text: '已完成分析。',
        traceId: 'q-trace-1',
        metrics: {
          durationMs: 2450,
          totalTokens: 18420,
          inputTokens: 15000,
          cachedInputTokens: 11700,
          cacheWriteInputTokens: 0,
          outputTokens: 3420,
          reasoningOutputTokens: 920,
          cacheHitRate: 0.78,
          totalToolCalls: 3,
          components: ['Engine', 'Main', 'Design'],
          models: ['deepseek-flash'],
          status: 'completed',
        },
      },
    ]
    state.debugTraces = {
      org__demo: [
        {
          repo: 'org/demo',
          summary: {
            id: 'q-trace-1',
            chatMessageId: 'q-trace-1',
            outputMessageIds: ['r-trace-1'],
            source: 'chat',
            question: '分析数据采集是否存在优化空间',
            createdAt: 1797830000000,
            status: 'completed',
            durationMs: 2450,
            routeKind: 'initiative',
            routeReason: 'Architecture optimization exploration',
            initiative: {
              id: 'init-1',
              title: '梳理当前工程结构与架构',
              slug: 'project-architecture-overview',
              stage: 'discovery',
            },
            ticketIds: [],
            components: ['Engine', 'Main', 'Design'],
            models: [
              { component: 'Main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' },
              { component: 'Design', role: 'design', provider: 'deepseek', model: 'deepseek-flash' },
            ],
            toolCounts: {
              orchestrator_read: 1,
              orchestrator_route: 1,
              initiative_read_file: 1,
            },
            totalToolCalls: 3,
            totalTokens: 18420,
            usage: {
              totalTokens: 18420,
              inputTokens: 15000,
              cachedInputTokens: 11700,
              cacheWriteInputTokens: 0,
              outputTokens: 3420,
              reasoningOutputTokens: 920,
              cacheHitRate: 0.78,
            },
            errorCount: 0,
            hasRecordedSpans: true,
          },
          decision: {
            id: 'dec-1',
            evalId: 'eval-1',
            kind: 'ignore',
            reason: 'Architecture optimization exploration',
            ticketId: null,
            at: '2026-12-21T06:00:00Z',
          },
          turns: [
            {
              id: 'turn-main-1',
              seq: 1,
              component: 'Main',
              role: 'main',
              owner: 'main',
              name: 'main.route',
              provider: 'deepseek',
              model: 'deepseek-flash',
              requestedModel: 'deepseek-flash',
              status: 'completed',
              startedAt: 1797830000000,
              endedAt: 1797830000800,
              durationMs: 800,
              tokens: 2100,
              usage: {
                totalTokens: 2100,
                inputTokens: 1800,
                cachedInputTokens: 900,
                cacheWriteInputTokens: 0,
                outputTokens: 300,
                reasoningOutputTokens: 0,
                cacheHitRate: 0.5,
              },
              assignmentId: 'eval-1',
              initiativeId: 'init-1',
              ticketId: null,
              request: { eval: 'eval-1', triggers: [{ id: 'q-trace-1', text: '分析数据采集是否存在优化空间' }] },
              requestTruncated: false,
              error: null,
              inferred: false,
              tools: [
                {
                  id: 't-1',
                  seq: 2,
                  component: 'Main',
                  role: 'main',
                  tool: 'orchestrator_read',
                  provider: 'deepseek',
                  model: 'deepseek-flash',
                  status: 'completed',
                  startedAt: 1797830000200,
                  endedAt: 1797830000220,
                  durationMs: 20,
                  request: {},
                  requestTruncated: false,
                  response: { evalId: 'eval-1' },
                  responseTruncated: false,
                  error: null,
                  inferred: false,
                },
                {
                  id: 't-2',
                  seq: 3,
                  component: 'Main',
                  role: 'main',
                  tool: 'orchestrator_route',
                  provider: 'deepseek',
                  model: 'deepseek-flash',
                  status: 'completed',
                  startedAt: 1797830000500,
                  endedAt: 1797830000530,
                  durationMs: 30,
                  request: { kind: 'initiative', mode: 'continue', initiativeId: 'init-1' },
                  requestTruncated: false,
                  response: { routed: 'initiative', slug: 'project-architecture-overview' },
                  responseTruncated: false,
                  error: null,
                  inferred: false,
                },
              ],
            },
            {
              id: 'turn-design-1',
              seq: 4,
              component: 'Design',
              role: 'design',
              owner: 'initiative:init-1',
              name: 'design.explore',
              provider: 'deepseek',
              model: 'deepseek-flash',
              requestedModel: 'deepseek-flash',
              status: 'completed',
              startedAt: 1797830000900,
              endedAt: 1797830002450,
              durationMs: 1550,
              tokens: 16320,
              usage: {
                totalTokens: 16320,
                inputTokens: 13200,
                cachedInputTokens: 10800,
                cacheWriteInputTokens: 0,
                outputTokens: 3120,
                reasoningOutputTokens: 920,
                cacheHitRate: 10800 / 13200,
              },
              assignmentId: 'it-1',
              initiativeId: 'init-1',
              ticketId: null,
              request: { message: '分析数据采集是否存在优化空间' },
              requestTruncated: false,
              error: null,
              inferred: false,
              tools: [
                {
                  id: 't-3',
                  seq: 5,
                  component: 'Design',
                  role: 'design',
                  tool: 'initiative_read_file',
                  provider: 'deepseek',
                  model: 'deepseek-flash',
                  status: 'completed',
                  startedAt: 1797830001100,
                  endedAt: 1797830001118,
                  durationMs: 18,
                  request: { path: 'packages/backend/src/sources/collect.ts', startLine: 1, endLine: 120 },
                  requestTruncated: false,
                  response: { ok: true, path: 'packages/backend/src/sources/collect.ts', totalLines: 240 },
                  responseTruncated: false,
                  error: null,
                  inferred: false,
                },
              ],
            },
          ],
          outputs: [{ id: 'r-trace-1', seq: 3, kind: 'reply', text: '已完成分析。', initiative: 'init-1' }],
          tests: [],
          faults: [],
        },
      ],
    }

    const harness = createContractHarness(state)
    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    // User question bubble & Topbar no longer render standalone Trace buttons
    const replyMetricsBtn = await screen.findByTestId('reply-metrics-r-trace-1')
    expect(screen.queryByTestId('msg-trace-btn-q-trace-1')).toBeNull()
    expect(screen.queryByTestId('topbar-trace-btn')).toBeNull()
    expect(screen.queryByTestId('reply-metrics-notice-trace-1')).toBeNull()

    // Assistant reply displays compact duration, token total, cache hit rate, and tools
    expect(replyMetricsBtn).toHaveTextContent('2.5s')
    expect(replyMetricsBtn).toHaveTextContent('18.4k tokens')
    expect(replyMetricsBtn).toHaveTextContent('缓存 78%')
    expect(replyMetricsBtn).toHaveTextContent('3 tools')
    expect(replyMetricsBtn.getAttribute('title')).toContain('输入 15,000')
    expect(replyMetricsBtn.getAttribute('title')).toContain('缓存命中 11,700 (78%)')

    // Clicking the reply metrics bar opens the right inspector panel on the Trace tab
    fireEvent.click(replyMetricsBtn)
    await screen.findByTestId('trace-panel')
    await waitFor(() => {
      expect(screen.getByTestId('trace-panel-components')).toHaveTextContent('Engine')
      expect(screen.getByTestId('trace-panel-components')).toHaveTextContent('Main')
      expect(screen.getByTestId('trace-panel-components')).toHaveTextContent('Design')
      expect(screen.getByTestId('trace-panel-models')).toHaveTextContent('deepseek/deepseek-flash')
      expect(screen.getByTestId('trace-panel-usage')).toHaveTextContent('缓存 78%')
    })

    // Expand tool inline in the 500px panel to inspect arguments & response
    const panelToolBtn = screen.getByTestId('trace-panel-tool-initiative_read_file-0')
    fireEvent.click(panelToolBtn)
    await waitFor(() => {
      expect(screen.getByTestId('trace-panel-inspector-request')).toHaveTextContent(
        'packages/backend/src/sources/collect.ts',
      )
      expect(screen.getByTestId('trace-panel-inspector-response')).toHaveTextContent('"totalLines": 240')
    })

    // Expand to fullscreen 3-column Trace modal from inside the panel
    fireEvent.click(screen.getByTestId('trace-expand-btn'))
    await screen.findByTestId('trace-modal')
    await waitFor(() => {
      expect(screen.getByTestId('trace-components')).toHaveTextContent('Design')
      expect(screen.getByTestId('trace-models')).toHaveTextContent('deepseek/deepseek-flash')
    })
    fireEvent.click(screen.getByTestId('trace-tool-initiative_read_file-0'))
    await waitFor(() => {
      expect(screen.getByTestId('trace-inspector-request')).toHaveTextContent(
        'packages/backend/src/sources/collect.ts',
      )
      expect(screen.getByTestId('trace-inspector-response')).toHaveTextContent('"totalLines": 240')
    })

    // Close fullscreen modal and return to list view inside the inspector panel
    fireEvent.click(screen.getByTestId('trace-close-btn'))
    await waitFor(() => {
      expect(screen.queryByTestId('trace-modal')).toBeNull()
    })
    fireEvent.click(screen.getByTestId('trace-panel-back'))
    await screen.findByTestId('trace-panel-item-q-trace-1')
  })

  it('matches assistant reply metrics via preceding user chatMessageId when daemon omits traceId/outputMessageIds', async () => {
    const state = createDefaultFixtureState()
    state.chatEvents['org__demo'] = [
      { seq: 1, id: 'q-legacy-1', kind: 'user', text: '梳理下工程' },
      { seq: 2, id: 'n-legacy-1', kind: 'notice', initiative: 'init-1', text: '已开启探索主题' },
      { seq: 3, id: 'r-legacy-1', kind: 'reply', initiative: 'init-1', text: '已完成工程梳理。' },
    ]
    state.debugTraces = {
      org__demo: [
        {
          repo: 'org/demo',
          summary: {
            id: 'q-legacy-1',
            chatMessageId: 'q-legacy-1',
            source: 'chat',
            question: '梳理下工程',
            createdAt: 1797830000000,
            status: 'completed',
            durationMs: 34200,
            routeKind: 'initiative',
            routeReason: null,
            initiative: { id: 'init-1', title: '梳理工程结构与架构', slug: 'project-overview', stage: 'discovery' },
            ticketIds: [],
            components: ['Engine', 'Main', 'Design'],
            models: [{ component: 'Design', role: 'design', provider: 'deepseek', model: 'deepseek-flash' }],
            toolCounts: { initiative_read_file: 49 },
            totalToolCalls: 49,
            totalTokens: 28500,
            errorCount: 0,
            hasRecordedSpans: true,
          },
          decision: null,
          turns: [],
          outputs: [],
          tests: [],
          faults: [],
        },
      ],
    }

    const harness = createContractHarness(state)
    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    const bar = await screen.findByTestId('reply-metrics-r-legacy-1')
    expect(bar).toHaveTextContent('34.2s')
    expect(bar).toHaveTextContent('28.5k tokens')
    expect(bar).toHaveTextContent('49 tools')
  })

  it('supports drag-resizing sidebar and right inspector panel with bounds, keyboard nudge, and double-click reset', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, writable: true, configurable: true })
    const state = createDefaultFixtureState()
    const harness = createContractHarness(state)
    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    const body = await screen.findByTestId('workbench-body')
    const sideResizer = screen.getByTestId('resizer-sidebar')
    const inspResizer = screen.getByTestId('resizer-inspector')

    expect(body.style.getPropertyValue('--sidebar-w')).toBe('248px')
    expect(body.style.getPropertyValue('--inspector-w')).toBe('500px')

    // Drag right inspector handle left by 180px -> widens inspector to 680px
    fireEvent.mouseDown(inspResizer, { button: 0, clientX: 940 })
    fireEvent.mouseMove(window, { clientX: 760 })
    fireEvent.mouseUp(window)
    expect(body.style.getPropertyValue('--inspector-w')).toBe('680px')

    // Drag sidebar handle right by 72px -> widens sidebar to 320px
    fireEvent.mouseDown(sideResizer, { button: 0, clientX: 248 })
    fireEvent.mouseMove(window, { clientX: 320 })
    fireEvent.mouseUp(window)
    expect(body.style.getPropertyValue('--sidebar-w')).toBe('320px')

    // Keyboard ArrowLeft on inspector widens by 24px
    fireEvent.keyDown(inspResizer, { key: 'ArrowLeft' })
    expect(body.style.getPropertyValue('--inspector-w')).toBe('704px')

    // Double-click resets each panel back to its default width
    fireEvent.doubleClick(inspResizer)
    expect(body.style.getPropertyValue('--inspector-w')).toBe('500px')
    fireEvent.doubleClick(sideResizer)
    expect(body.style.getPropertyValue('--sidebar-w')).toBe('248px')
  })

  it('hides completed Main/Design activity cards from conversation stream (merged into Trace), keeps live runs with Trace link, and explains silently ignored turns', async () => {
    const state = createDefaultFixtureState()
    state.chatEvents['org__demo'] = [
      { seq: 1, id: 'q-greet', kind: 'user', text: '你好呀' },
    ]
    state.activities['org__demo'] = [
      {
        seq: 1,
        instanceId: 'inst-demo-1',
        owner: 'main',
        kind: 'lifecycle',
        status: 'completed',
        summary: 'Turn completed',
        startedAt: 1797830000000,
        endedAt: 1797830001200,
      },
      {
        seq: 2,
        instanceId: 'inst-demo-1',
        owner: 'initiative:init-done',
        kind: 'lifecycle',
        status: 'completed',
        summary: 'Turn completed',
        startedAt: 1797830002000,
        endedAt: 1797830033000,
      },
      {
        seq: 3,
        instanceId: 'inst-demo-1',
        owner: 'initiative:init-live',
        kind: 'tool',
        status: 'running',
        summary: 'Call tool: initiative_read_file',
        startedAt: 1797830040000,
      },
    ]
    state.debugTraces = {
      org__demo: [
        {
          repo: 'org/demo',
          summary: {
            id: 'q-greet',
            chatMessageId: 'q-greet',
            outputMessageIds: [],
            source: 'chat',
            question: '你好呀',
            createdAt: 1797830000000,
            status: 'completed',
            durationMs: 1200,
            routeKind: 'ignore',
            routeReason: '这是一句普通问候',
            initiative: null,
            ticketIds: [],
            components: ['Engine', 'Main'],
            models: [{ component: 'Main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' }],
            toolCounts: { orchestrator_read: 1, orchestrator_route: 1 },
            totalToolCalls: 2,
            totalTokens: 500,
            errorCount: 0,
            hasRecordedSpans: true,
          },
          decision: null,
          turns: [],
          outputs: [],
          tests: [],
          faults: [],
        },
      ],
    }

    const harness = createContractHarness(state)
    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    // Completed Main & Design cards are NOT rendered in the conversation stream
    const ignoredNote = await screen.findByTestId('ignored-turn-note-q-greet')
    expect(ignoredNote).toHaveTextContent('已评估（未触发回复：这是一句普通问候）')
    expect(screen.queryByTestId('sse-timeline-main')).toBeNull()
    expect(screen.queryByTestId('sse-timeline-initiative:init-done')).toBeNull()

    // Actively running initiative card IS still shown inline
    expect(screen.getByTestId('sse-timeline-initiative:init-live')).toHaveTextContent(
      'Call tool: initiative_read_file',
    )

    // Clicking the ignored note opens Trace panel focused on that trace
    fireEvent.click(ignoredNote)
    await screen.findByTestId('trace-panel')
    await waitFor(() => {
      expect(screen.getByTestId('trace-panel-detail')).toHaveTextContent('这是一句普通问候')
    })
  })

  it('surfaces stale-code restart pill in Topbar and daemon restart/stop controls in ControlPanel', async () => {
    const state = createDefaultFixtureState()
    state.repos[0].staleCode = true
    const harness = createContractHarness(state)
    render(<App storeOptions={{ apiClient: harness.apiClient, eventSourceFactory: harness.eventSourceFactory, batchWindowMs: 5 }} />)

    // Topbar shows stale-code restart pill and clicking it restarts daemon and clears stale badge
    const staleBtn = await screen.findByTestId('topbar-restart-stale-btn')
    fireEvent.click(staleBtn)
    await waitFor(() => {
      expect(screen.queryByTestId('topbar-restart-stale-btn')).toBeNull()
    })
    expect(harness.calls.some((c) => c.url.endsWith('/org__demo/restart'))).toBe(true)

    // ControlPanel exposes restart & stop buttons
    fireEvent.click(screen.getByTestId('tab-ctrl'))
    const stopBtn = await screen.findByTestId('stop-repo-btn')
    fireEvent.click(stopBtn)
    await waitFor(() => {
      expect(screen.getByTestId('activate-repo-btn')).toBeInTheDocument()
    })
    expect(harness.calls.some((c) => c.url.endsWith('/org__demo/stop'))).toBe(true)
  })

  it('pins active runs above conversation stream, filters low-level noise, expands on demand, softens routing notices, and hides redundant doc cards', async () => {
    const state = createDefaultFixtureState()
    const repo = state.repos[0]
    repo.capabilities.initiatives = true
    state.workbenches['org__demo'].capabilities.initiatives = true
    state.workbenches['org__demo'].activeInitiatives = [
      {
        id: 'init-proj',
        title: '梳理工程结构与架构',
        slug: 'project-overview',
        stage: 'discovery',
        docCount: 1,
        running: true,
        pendingApproval: false,
        ticketIds: [],
        updatedAt: Date.now(),
      },
    ]
    state.initiatives = {
      org__demo: [
        {
          repo: 'org/demo',
          initiative: {
            id: 'init-proj',
            title: '梳理工程结构与架构',
            slug: 'project-overview',
            stage: 'discovery',
            hasSession: true,
            running: true,
            createdAt: Date.now() - 5000,
            updatedAt: Date.now(),
            archivedAt: null,
          },
          docs: [
            {
              filename: 'discovery.md',
              path: 'docs/initiatives/project-overview/discovery.md',
              bytes: 1200,
              sha256: 'abc1234567890',
              content: '# Discovery',
              approvalStatus: 'unapproved',
            },
          ],
          approvals: [],
          tickets: [],
          turns: [],
        },
      ],
    }
    state.chatEvents['org__demo'] = [
      { seq: 1, id: 'u-1', kind: 'user', text: '梳理下工程' },
      {
        seq: 2,
        id: 'n-1',
        kind: 'notice',
        initiative: 'init-proj',
        text: '已开启探索主题「梳理工程结构与架构」(project-overview)。',
      },
      {
        seq: 3,
        id: 'r-1',
        kind: 'reply',
        initiative: 'init-proj',
        text: '已完成工程梳理并写入 `docs/initiatives/project-overview/discovery.md`。',
        traceId: 'u-1',
      },
      { seq: 4, id: 'u-2', kind: 'user', text: '我们接下来可以做什么' },
      {
        seq: 5,
        id: 'n-2',
        kind: 'notice',
        initiative: 'init-proj',
        text: '已继续探索主题「梳理工程结构与架构」(project-overview)。',
      },
      {
        seq: 6,
        id: 'r-2',
        kind: 'reply',
        initiative: 'init-proj',
        text: '基于现有梳理，建议下一步从架构风险深挖或安全边界设计中选一个继续。',
        traceId: 'u-2',
      },
    ]
    state.debugTraces = {
      org__demo: [
        {
          repo: 'org/demo',
          summary: {
            id: 'u-1',
            chatMessageId: 'u-1',
            outputMessageIds: ['r-1'],
            source: 'chat',
            question: '梳理下工程',
            createdAt: 1797830000000,
            status: 'completed',
            durationMs: 41400,
            routeKind: 'initiative',
            routeReason: 'Create overview initiative',
            initiative: { id: 'init-proj', title: '梳理工程结构与架构', slug: 'project-overview', stage: 'discovery' },
            ticketIds: [],
            components: ['Engine', 'Main', 'Design'],
            models: [{ component: 'Design', role: 'design', provider: 'deepseek', model: 'deepseek-flash' }],
            toolCounts: { orchestrator_read: 1, orchestrator_route: 1, initiative_write_doc: 1, initiative_reply: 1 },
            totalToolCalls: 4,
            totalTokens: 735100,
            errorCount: 0,
            hasRecordedSpans: true,
          },
          decision: null,
          turns: [],
          outputs: [],
          tests: [],
          faults: [],
        },
        {
          repo: 'org/demo',
          summary: {
            id: 'u-2',
            chatMessageId: 'u-2',
            outputMessageIds: ['r-2'],
            source: 'chat',
            question: '我们接下来可以做什么',
            createdAt: 1797830100000,
            status: 'completed',
            durationMs: 11100,
            routeKind: 'initiative',
            routeReason: 'Continue initiative',
            initiative: { id: 'init-proj', title: '梳理工程结构与架构', slug: 'project-overview', stage: 'discovery' },
            ticketIds: [],
            components: ['Engine', 'Main', 'Design'],
            models: [{ component: 'Design', role: 'design', provider: 'deepseek', model: 'deepseek-flash' }],
            toolCounts: { orchestrator_read: 1, orchestrator_route: 1, initiative_reply: 1 },
            totalToolCalls: 3,
            totalTokens: 211700,
            errorCount: 0,
            hasRecordedSpans: true,
          },
          decision: null,
          turns: [],
          outputs: [],
          tests: [],
          faults: [],
        },
      ],
    }
    state.activities['org__demo'] = [
      {
        seq: 1,
        instanceId: 'inst-1',
        owner: 'initiative:init-proj',
        kind: 'lifecycle',
        status: 'info',
        summary: 'Routed message to initiative: 梳理工程结构与架构',
        startedAt: 1797830200000,
      },
      {
        seq: 2,
        instanceId: 'inst-1',
        owner: 'initiative:init-proj',
        kind: 'lifecycle',
        status: 'completed',
        summary: 'Design session resumed (deepseek-flash)',
        startedAt: 1797830200100,
        endedAt: 1797830200200,
      },
      {
        seq: 3,
        instanceId: 'inst-1',
        owner: 'initiative:init-proj',
        kind: 'lifecycle',
        status: 'started',
        summary: 'Exploring initiative: 梳理工程结构与架构',
        startedAt: 1797830200250,
      },
      {
        seq: 4,
        instanceId: 'inst-1',
        owner: 'initiative:init-proj',
        kind: 'lifecycle',
        status: 'info',
        summary: 'Token usage: 717538',
        startedAt: 1797830200300,
      },
      {
        seq: 5,
        instanceId: 'inst-1',
        owner: 'initiative:init-proj',
        kind: 'lifecycle',
        status: 'completed',
        summary: 'Completed userMessage',
        startedAt: 1797830200350,
      },
      {
        seq: 6,
        instanceId: 'inst-1',
        owner: 'initiative:init-proj',
        kind: 'reasoning',
        status: 'started',
        summary: 'Thinking',
        startedAt: 1797830201000,
      },
    ]

    const harness = createContractHarness(state)
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
          batchWindowMs: 5,
        }}
      />,
    )

    // Pinned bar lives outside & above the scrolling conversation stream
    const activeBar = await screen.findByTestId('active-runs-bar')
    const stream = screen.getByTestId('conversation-stream')
    expect(stream.contains(activeBar)).toBe(false)
    expect(
      Boolean(activeBar.compareDocumentPosition(stream) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)

    // Default compact row shows latest meaningful step ('Thinking') and filters out low-level noise
    const designRow = screen.getByTestId('sse-timeline-initiative:init-proj')
    expect(activeBar.contains(designRow)).toBe(true)
    expect(designRow).toHaveTextContent('Design · 梳理工程结构与架构')
    expect(designRow).toHaveTextContent('Thinking')
    expect(designRow).not.toHaveTextContent('Token usage: 717538')
    expect(designRow).not.toHaveTextContent('Completed userMessage')
    expect(designRow).not.toHaveTextContent('Exploring initiative:')
    expect(designRow).not.toHaveTextContent('Routed message to initiative:')
    // Collapsed by default: earlier step not visible until expanded
    expect(designRow).not.toHaveTextContent('Design session resumed (deepseek-flash)')

    // Expand toggle reveals filtered meaningful steps only (still excludes noise)
    fireEvent.click(screen.getByTestId('sse-expand-initiative:init-proj'))
    expect(designRow).toHaveTextContent('Design session resumed (deepseek-flash)')
    expect(designRow).toHaveTextContent('Thinking')
    expect(designRow).not.toHaveTextContent('Token usage: 717538')
    expect(designRow).not.toHaveTextContent('Completed userMessage')

    // Routing notice renders as lightweight inline meta without duplicate turn-head badge
    const routeNotice = screen.getByTestId('route-notice-n-2')
    expect(routeNotice).toHaveTextContent('已继续探索主题「梳理工程结构与架构」')
    expect(routeNotice.querySelector('.turn-tag')).toBeNull()

    // Doc card appears ONLY for r-1 (wrote doc), NOT duplicated under plain follow-up r-2
    const docCards = screen.getAllByTestId('artifact-init-init-proj')
    expect(docCards.length).toBe(1)

    // Clicking expand button again collapses the step list back to compact single line
    fireEvent.click(screen.getByTestId('sse-expand-initiative:init-proj'))
    expect(designRow).not.toHaveTextContent('Design session resumed (deepseek-flash)')
    expect(designRow).toHaveTextContent('Thinking')

    // Raw unfiltered activities remain visible in ControlPanel ("过程") for debugging
    fireEvent.click(screen.getByTestId('tab-ctrl'))
    const ctrlPanel = await screen.findByTestId('control-panel')
    expect(ctrlPanel).toHaveTextContent('Token usage: 717538')
    expect(ctrlPanel).toHaveTextContent('Completed userMessage')

    // Error steps are NEVER filtered out even if summary matches noise patterns
    expect(
      isLowLevelActivityNoise({
        seq: 99,
        instanceId: 'inst-1',
        owner: 'main',
        kind: 'error',
        status: 'failed',
        summary: 'Token usage: parse failed',
        startedAt: Date.now(),
      }),
    ).toBe(false)
  })

  it('auto-scrolls conversation stream on user prompt, incoming replies when near bottom, top-bar resize, and repo switch without hijacking manual scroll-up', async () => {
    const state = createDefaultFixtureState()
    state.chatEvents['org__demo'] = [
      { seq: 1, id: 'u-old-1', kind: 'user', text: '历史问题 1' },
      { seq: 2, id: 'r-old-1', kind: 'reply', text: '历史回答 1' },
    ]
    const resizeCallbacks = new Set<() => void>()
    const origResizeObserver = globalThis.ResizeObserver
    class MockResizeObserver {
      private cb: () => void
      constructor(cb: () => void) {
        this.cb = cb
        resizeCallbacks.add(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resizeCallbacks.delete(this.cb)
      }
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
    try {
      const harness = createContractHarness(state)
      render(
        <App
          storeOptions={{
            apiClient: harness.apiClient,
            eventSourceFactory: harness.eventSourceFactory,
            batchWindowMs: 5,
          }}
        />,
      )

      const stream = await screen.findByTestId('conversation-stream')
      await waitFor(() => {
        expect(stream).toHaveTextContent('历史回答 1')
      })

      let mockScrollHeight = 1400
      let mockClientHeight = 500
      Object.defineProperty(stream, 'scrollHeight', {
        configurable: true,
        get: () => mockScrollHeight,
      })
      Object.defineProperty(stream, 'clientHeight', {
        configurable: true,
        get: () => mockClientHeight,
      })

      // 1. User manually scrolls up to read earlier messages -> incoming reply must NOT hijack scrollTop
      stream.scrollTop = 120
      fireEvent.scroll(stream)

      const sock = harness.sockets[0]
      mockScrollHeight = 1700
      act(() => {
        sock.emitOpen()
        sock.emit('chat.events', {
          repoKey: 'org__demo',
          repository: 'org/demo',
          items: [{ seq: 3, id: 'r-bg-1', kind: 'reply', text: '后台补充回复' }],
        })
      })
      await waitFor(() => {
        expect(stream).toHaveTextContent('后台补充回复')
      })
      expect(stream.scrollTop).toBe(120)

      // 2. While scrolled up, viewport resize must NOT pull the user back to bottom
      mockClientHeight = 450
      act(() => {
        for (const cb of resizeCallbacks) cb()
      })
      expect(stream.scrollTop).toBe(120)

      // 3. Submitting a new prompt MUST force-scroll to bottom so user sees their question
      const input = screen.getByTestId('composer-input') as HTMLTextAreaElement
      mockScrollHeight = 2000
      fireEvent.change(input, { target: { value: '我的新提问' } })
      fireEvent.click(screen.getByTestId('send-btn'))
      await waitFor(() => {
        expect(stream).toHaveTextContent('我的新提问')
        expect(stream.scrollTop).toBe(2000)
      })

      // 4. Subsequent assistant reply MUST auto-scroll to bottom so user sees the answer too
      mockScrollHeight = 2450
      act(() => {
        sock.emit('chat.events', {
          repoKey: 'org__demo',
          repository: 'org/demo',
          items: [{ seq: 5, id: 'r-new-1', kind: 'reply', text: '这是新提问的答案' }],
        })
      })
      await waitFor(() => {
        expect(stream).toHaveTextContent('这是新提问的答案')
        expect(stream.scrollTop).toBe(2450)
      })

      // 5. Top pinned bar shrinking stream height (>80px) while pinned to bottom:
      // Simulate real browser clamped scrollTop (= scrollHeight - clientHeight = 2000) before shrink
      mockClientHeight = 450
      mockScrollHeight = 2450
      stream.scrollTop = 2000
      fireEvent.scroll(stream)
      // Shrink viewport by 130px (>80px threshold) and trigger ResizeObserver -> must re-pin to scrollHeight
      mockClientHeight = 320
      act(() => {
        for (const cb of resizeCallbacks) cb()
      })
      expect(stream.scrollTop).toBe(2450)

      // Also verify handleScroll viewport-shrink guard when scroll fires before ResizeObserver
      stream.scrollTop = 2130
      fireEvent.scroll(stream)
      mockClientHeight = 200 // shrinks by 120px (>80px)
      fireEvent.scroll(stream)
      expect(stream.scrollTop).toBe(2450)

      // 6. User scrolls up to read history, then manually scrolls back within 80px of bottom -> auto-scroll resumes
      stream.scrollTop = 80
      fireEvent.scroll(stream)
      expect(stream.scrollTop).toBe(80)
      stream.scrollTop = 2210 // 2450 - 2210 - 200 = 40px (<= 80px threshold)
      fireEvent.scroll(stream)
      mockScrollHeight = 2700
      act(() => {
        sock.emit('chat.events', {
          repoKey: 'org__demo',
          repository: 'org/demo',
          items: [{ seq: 6, id: 'r-resumed-1', kind: 'reply', text: '滑回底部后的新回复' }],
        })
      })
      await waitFor(() => {
        expect(stream).toHaveTextContent('滑回底部后的新回复')
        expect(stream.scrollTop).toBe(2700)
      })

      // 7. Scroll up again, then switch repository -> resets stick-to-bottom and scrolls to bottom
      stream.scrollTop = 80
      fireEvent.scroll(stream)
      expect(stream.scrollTop).toBe(80)
      mockScrollHeight = 1600
      fireEvent.click(screen.getByTestId('repo-nav-org__legacy'))
      await waitFor(() => {
        expect(screen.getByTestId('legacy-badge')).toBeInTheDocument()
      })
      const legacyStream = screen.getByTestId('conversation-stream')
      expect(legacyStream.scrollTop).toBe(legacyStream.scrollHeight)
    } finally {
      globalThis.ResizeObserver = origResizeObserver
    }
  })
})
