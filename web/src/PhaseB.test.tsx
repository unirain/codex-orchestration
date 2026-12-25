import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import { createContractHarness, createPhaseBFixtureState } from './test/contractFixture.ts'

describe('Local Web Workbench Phase B SPA (TASK-011)', () => {
  const originalHref = window.location.href
  const originalWidth = window.innerWidth

  beforeEach(() => {
    window.history.replaceState(null, '', '/?token=launch-token-64bytes')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 })
  })

  afterEach(() => {
    window.history.replaceState(null, '', originalHref)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalWidth })
    delete (window as unknown as { __docXss?: boolean }).__docXss
    vi.restoreAllMocks()
  })

  it('sanitizes malicious XSS in spec.md and triggers zero POST requests during passive initiative/doc switching', async () => {
    const harness = createContractHarness(createPhaseBFixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // Sidebar lists initiatives; click init-1 to open 文档 panel
    const init1Btn = await screen.findByTestId('initiative-nav-init-1')
    const postCountBefore = harness.calls.filter((c) => c.method === 'POST').length

    fireEvent.click(init1Btn)
    await waitFor(() => {
      expect(screen.getByTestId('documents-panel')).toBeInTheDocument()
    })

    // Switch to spec.md containing <script> and javascript: link
    fireEvent.click(await screen.findByTestId('doc-tab-spec.md'))
    await waitFor(() => {
      expect(screen.getByTestId('doc-markdown-view')).toHaveTextContent('安全数据契约')
    })

    const mdView = screen.getByTestId('doc-markdown-view')
    expect(mdView.querySelector('script')).toBeNull()
    expect(mdView.innerHTML).not.toContain('javascript:')
    expect((window as unknown as { __docXss?: boolean }).__docXss).toBeUndefined()

    // Switch passively to init-2 and back to init-1
    fireEvent.click(screen.getByTestId('initiative-nav-init-2'))
    await waitFor(() => {
      expect(screen.getByTestId('doc-approval-status')).toHaveTextContent('审批已失效')
    })
    fireEvent.click(screen.getByTestId('initiative-nav-init-1'))
    await waitFor(() => {
      expect(screen.getByTestId('doc-tab-plan.md')).toBeInTheDocument()
    })

    // Strictly zero POST calls during passive switching
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postCountBefore)
  })

  it('blocks direct spawn when plan bundle is stale or only has a legacy plan.md approval and requires __plan_bundle__ re-approval first', async () => {
    const state = createPhaseBFixtureState()
    const init1 = state.initiatives!.org__demo[0]
    init1.planBundle!.approvalStatus = 'stale'
    init1.planBundle!.latestApproval = null
    init1.planBundle!.requiresReapproval = true
    init1.planBundle!.legacyApproval = {
      id: 'appr-legacy-plan-1',
      initiativeId: 'init-1',
      docPath: 'plan.md',
      sha256: 'a'.repeat(64),
      approver: 'me',
      approvedAt: 1797581100000,
    }

    const harness = createContractHarness(state)
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await waitFor(() => {
      expect(screen.getByTestId('stale-spawn-blocked')).toBeInTheDocument()
    })

    expect(screen.getByTestId('stale-spawn-blocked')).toHaveTextContent('__plan_bundle__')
    expect(screen.getByTestId('open-spawn-btn')).toBeDisabled()
    expect(screen.getByTestId('approve-doc-btn')).toHaveTextContent('重新批准规划包')
  })

  it('renders nested relative-path doc tree (plans/tasks/TASK-001.md), sanitizes XSS in nested docs, approves via __plan_bundle__, and blocks spawn when upstream spec.md is stale', async () => {
    const state = createPhaseBFixtureState()
    const init1 = state.initiatives!.org__demo[0]
    const specDoc = init1.docs.find((d) => d.filename === 'spec.md')!
    specDoc.approvalStatus = 'stale'
    specDoc.latestApproval = {
      id: 'appr-spec-old',
      initiativeId: 'init-1',
      docPath: 'spec.md',
      sha256: '9'.repeat(64),
      approver: 'me',
      approvedAt: 1797581000000,
    }
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    expect(await screen.findByTestId('doc-tree')).toBeInTheDocument()
    expect(screen.getByTestId('doc-dir-plans')).toBeInTheDocument()
    expect(screen.getByTestId('doc-dir-plans/tasks')).toBeInTheDocument()

    // Select nested task card and verify XSS sanitization inside nested doc
    fireEvent.click(screen.getByTestId('doc-tab-plans/tasks/TASK-001.md'))
    await waitFor(() => {
      expect(screen.getByTestId('doc-markdown-view')).toHaveTextContent('定义图谱节点与边表结构')
    })
    const mdView = screen.getByTestId('doc-markdown-view')
    expect(mdView.innerHTML).not.toContain('onerror')
    expect((window as unknown as { __docXss?: boolean }).__docXss).toBeUndefined()

    // Approving from plans/tasks/TASK-001.md sends docPath='__plan_bundle__' + planBundleSha256
    fireEvent.click(screen.getByTestId('approve-doc-btn'))
    await waitFor(() => {
      const approveCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/approve'))
      expect(approveCall).toBeDefined()
      expect(approveCall?.body?.docPath).toBe('__plan_bundle__')
      expect(approveCall?.body?.sha256).toBe('5'.repeat(64))
    })

    // Upstream spec.md is stale -> spawn modal does NOT open and spawn button stays disabled
    expect(screen.queryByTestId('spawn-modal')).toBeNull()
    expect(await screen.findByTestId('upstream-chain-blocked')).toHaveTextContent('spec.md')
    expect(screen.getByTestId('open-spawn-btn')).toBeDisabled()

    // Jump to stale spec.md, re-approve it, then spawn becomes enabled on plan.md
    fireEvent.click(screen.getByTestId('jump-upstream-spec.md'))
    await waitFor(() => {
      expect(screen.getByTestId('active-doc-path')).toHaveTextContent('spec.md')
    })
    fireEvent.click(screen.getByTestId('approve-doc-btn'))
    await waitFor(() => {
      const specCall = harness.calls.find(
        (c) => c.url.endsWith('/initiatives/init-1/approve') && c.body?.docPath === 'spec.md',
      )
      expect(specCall).toBeDefined()
      expect(specCall?.body?.sha256).toBe('2'.repeat(64))
    })

    fireEvent.click(screen.getByTestId('doc-tab-plan.md'))
    await waitFor(() => {
      expect(screen.queryByTestId('upstream-chain-blocked')).toBeNull()
      expect(screen.getByTestId('open-spawn-btn')).toBeEnabled()
    })
  })

  it('opens spawn confirmation modal on __plan_bundle__ approval, cancels with zero spawn calls, and submits edited selection with idempotency key', async () => {
    const state = createPhaseBFixtureState()
    state.spawnDelayMs = 40
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await screen.findByTestId('doc-tab-plan.md')
    fireEvent.click(screen.getByTestId('doc-tab-plan.md'))

    const approveBtn = await screen.findByTestId('approve-doc-btn')
    fireEvent.click(approveBtn)

    // Approve request must target __plan_bundle__ with planBundleSha256
    await waitFor(() => {
      const approveCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/approve'))
      expect(approveCall?.body?.docPath).toBe('__plan_bundle__')
      expect(approveCall?.body?.sha256).toBe('5'.repeat(64))
    })

    // Spawn modal pops up automatically after approving plan bundle (Deliverable / GATE narrowing mode)
    await screen.findByTestId('spawn-modal')
    expect(screen.getByTestId('spawn-title-0')).toHaveValue('D-001: Build schema')
    expect(screen.getByTestId('spawn-title-1')).toHaveValue('D-002: Sync worker')
    expect(screen.getByTestId('spawn-writeset-D-001')).toHaveTextContent('src/schema/**')
    expect(screen.getByTestId('spawn-protected-D-001')).toHaveTextContent('src/core/*')
    expect(screen.getByTestId('spawn-gates-readonly')).toHaveTextContent('GATE-001')

    // Cancel must not call /spawn
    fireEvent.click(screen.getByTestId('spawn-cancel-btn'))
    expect(harness.calls.some((c) => c.url.endsWith('/spawn'))).toBe(false)

    // Re-open spawn modal from valid plan.md
    fireEvent.click(await screen.findByTestId('open-spawn-btn'))
    await screen.findByTestId('spawn-modal')

    // Uncheck D-002 -> cascades and disables downstream D-003 automatically; enter humanNarrowing on D-001
    fireEvent.click(screen.getByTestId('spawn-check-D-002'))
    expect(screen.getByTestId('spawn-check-D-003')).not.toBeChecked()
    expect(screen.getByTestId('spawn-check-D-003')).toBeDisabled()
    fireEvent.change(screen.getByTestId('spawn-narrowing-D-001'), {
      target: { value: 'Custom schema mandate narrowing' },
    })

    const confirmBtn = screen.getByTestId('spawn-confirm-btn')
    fireEvent.click(confirmBtn)

    // Button enters submitting busy state immediately
    expect(screen.getByTestId('spawn-confirm-btn')).toBeDisabled()
    expect(screen.getByTestId('spawn-confirm-btn')).toHaveTextContent('提交 Engine 事务中…')

    await waitFor(() => {
      const spawnCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/spawn'))
      expect(spawnCall).toBeDefined()
      expect(spawnCall?.headers?.['X-CSRF-Token']).toBe(harness.state.csrfToken)
      expect(spawnCall?.body?.repository).toBe('org/demo')
      expect(typeof spawnCall?.body?.id).toBe('string')
      expect(spawnCall?.body?.deliverables).toEqual([
        {
          deliverableId: 'D-001',
          selected: true,
          title: 'D-001: Build schema',
          scope: 'Build schema',
          humanNarrowing: 'Custom schema mandate narrowing',
        },
        {
          deliverableId: 'D-002',
          selected: false,
          title: 'D-002: Sync worker',
          scope: 'Sync worker',
        },
        {
          deliverableId: 'D-003',
          selected: false,
          title: 'D-003: Optional backfill',
          scope: 'Optional backfill',
        },
      ])
    })

    await waitFor(() => {
      expect(screen.queryByTestId('spawn-modal')).toBeNull()
      expect(screen.getByTestId('jump-ticket-ticket-spawn-1')).toBeInTheDocument()
    })
  })

  it('handles 409 APPROVAL_STALE cleanly when plan.md changed before spawn confirm', async () => {
    const state = createPhaseBFixtureState()
    state.spawnStaleError = true
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    fireEvent.click(await screen.findByTestId('doc-tab-plan.md'))
    fireEvent.click(await screen.findByTestId('approve-doc-btn'))
    await screen.findByTestId('spawn-modal')

    fireEvent.click(screen.getByTestId('spawn-confirm-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('spawn-modal-error')).toHaveTextContent('APPROVAL_STALE')
    })
  })

  it('supports bidirectional Initiative <-> Ticket navigation and /trace inspection', async () => {
    const harness = createContractHarness(createPhaseBFixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // Initiative -> Ticket
    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    const jumpTicketBtn = await screen.findByTestId('jump-ticket-ticket-1')
    fireEvent.click(jumpTicketBtn)

    await waitFor(() => {
      expect(screen.getByTestId('diff-panel')).toBeInTheDocument()
    })

    // Switch to 过程 tab -> see initiative link & load /trace
    fireEvent.click(screen.getByTestId('tab-ctrl'))
    expect(screen.getByTestId('jump-initiative-init-1')).toHaveTextContent('creator-kg')

    fireEvent.click(screen.getByTestId('load-ticket-trace-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('ticket-trace-info')).toHaveTextContent('doc=__plan_bundle__')
    })

    // Ticket -> Initiative
    fireEvent.click(screen.getByTestId('jump-initiative-init-1'))
    await waitFor(() => {
      expect(screen.getByTestId('documents-panel')).toBeInTheDocument()
    })
  })

  it('persists initiative follow-up draft across switches, guards IME Enter, and archives cleanly', async () => {
    const harness = createContractHarness(createPhaseBFixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await screen.findByTestId('composer-initiative-strip')
    const followupInput = (await screen.findByTestId(
      'composer-input',
    )) as HTMLTextAreaElement

    fireEvent.compositionStart(followupInput)
    fireEvent.change(followupInput, { target: { value: '补充达人缓存过期时间' } })
    fireEvent.keyDown(followupInput, { key: 'Enter', code: 'Enter' })
    expect(harness.calls.some((c) => c.url.endsWith('/message'))).toBe(false)
    expect(localStorage.getItem('orch.web.init-draft.v1:org__demo::init-1')).toBe(
      '补充达人缓存过期时间',
    )

    // Switch to init-2 and back -> draft preserved
    fireEvent.click(screen.getByTestId('initiative-nav-init-2'))
    await waitFor(() => {
      expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('')
    })
    fireEvent.click(screen.getByTestId('initiative-nav-init-1'))
    await waitFor(() => {
      expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe(
        '补充达人缓存过期时间',
      )
    })

    // End composition and press Enter -> sends message
    const restoredInput = screen.getByTestId('composer-input')
    fireEvent.compositionEnd(restoredInput)
    fireEvent.keyDown(restoredInput, { key: 'Enter', code: 'Enter' })

    await waitFor(() => {
      const msgCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/message'))
      expect(msgCall).toBeDefined()
      expect(msgCall?.body?.text).toBe('补充达人缓存过期时间')
      expect(msgCall?.body?.repository).toBe('org/demo')
      expect(localStorage.getItem('orch.web.init-draft.v1:org__demo::init-1')).toBeNull()
    })

    // Archive initiative
    fireEvent.click(screen.getByTestId('archive-initiative-btn'))
    await waitFor(() => {
      expect(harness.calls.some((c) => c.url.endsWith('/initiatives/init-1/archive'))).toBe(true)
      expect(screen.getByTestId('archive-initiative-btn')).toBeDisabled()
    })
  })

  it('distinguishes light Q&A reply, Design SSE timeline, initiative.update SSE, legacy hiding, and narrow viewport tabs', async () => {
    const harness = createContractHarness(createPhaseBFixtureState())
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
    expect(stream).toHaveTextContent('轻问答 · 直接回复')
    expect(screen.getByTestId('artifact-init-init-1')).toBeInTheDocument()

    // Emit Design exploration SSE activity & initiative.update
    const socket = harness.sockets[0]
    act(() => {
      socket.emitOpen()
      socket.emit('activity.batch', {
        repoKey: 'org__demo',
        repository: 'org/demo',
        instanceId: 'inst-demo-1',
        latestSeq: 25,
        items: [
          {
            seq: 25,
            instanceId: 'inst-demo-1',
            owner: 'initiative:init-1',
            kind: 'tool',
            status: 'running',
            summary: 'Design 只读检索 src/models/creator.ts',
            startedAt: 1797582100000,
          },
        ],
      })
      socket.emit('initiative.update', {
        repoKey: 'org__demo',
        repository: 'org/demo',
        initiatives: [
          {
            id: 'init-1',
            title: '达人知识图谱',
            slug: 'creator-kg',
            stage: 'executing',
            pendingApproval: false,
            ticketIds: ['ticket-1'],
            updatedAt: 1797582200000,
          },
        ],
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId('sse-timeline-initiative:init-1')).toHaveTextContent(
        'Design 只读检索 src/models/creator.ts',
      )
    })

    // Switch to legacy repo -> Phase B hidden and zero /initiatives requests issued
    const legacyCallsBefore = harness.calls.filter((c) => c.url.includes('/org__legacy/initiatives')).length
    fireEvent.click(screen.getByTestId('repo-nav-org__legacy'))
    await waitFor(() => {
      expect(screen.getByTestId('legacy-badge')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('tab-doc')).toBeNull()
    expect(screen.queryByTestId('initiative-list')).toBeNull()
    expect(harness.calls.filter((c) => c.url.includes('/org__legacy/initiatives')).length).toBe(
      legacyCallsBefore,
    )
  })

  it('keeps 文档 | Diff | 过程 tabs reachable on narrow viewport (< 1060px)', async () => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 840 })
    const harness = createContractHarness(createPhaseBFixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await screen.findByTestId('topbar-repo')
    fireEvent.click(screen.getByLabelText('切换右侧面板'))
    expect(screen.getByTestId('tab-doc')).toBeVisible()
    expect(screen.getByTestId('tab-diff')).toBeVisible()
    expect(screen.getByTestId('tab-ctrl')).toBeVisible()

    fireEvent.click(screen.getByTestId('tab-doc'))
    await waitFor(() => {
      expect(screen.getByTestId('documents-panel')).toBeVisible()
    })
  })
})
