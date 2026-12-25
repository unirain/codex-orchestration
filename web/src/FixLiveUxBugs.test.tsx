import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import { createContractHarness, createMvp1FixtureState } from './test/contractFixture.ts'

describe('Fix live UX bugs: stale initiative cache & unified Composer target', () => {
  const originalHref = window.location.href
  const originalWidth = window.innerWidth

  beforeEach(() => {
    window.history.replaceState(null, '', '/?token=launch-token-64bytes')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
  })

  afterEach(() => {
    window.history.replaceState(null, '', originalHref)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalWidth })
    vi.restoreAllMocks()
  })

  it('auto-refreshes cached empty initiativeDetail on SSE initiative.update and exposes intent.md + approval controls', async () => {
    const state = createMvp1FixtureState()
    const detail1 = state.initiatives!['org__demo'].find((i) => i.initiative.id === 'init-1')!
    detail1.initiative = { ...detail1.initiative, stage: 'discovery', updatedAt: 1000 }
    detail1.docs = []
    detail1.approvalChain = {
      'intent.md': { present: false, sha256: null, status: 'unapproved', approvalId: null },
      'spec.md': { present: false, sha256: null, status: 'unapproved', approvalId: null },
      __plan_bundle__: { present: false, sha256: null, status: 'unapproved', approvalId: null },
    }
    detail1.chainValid = false
    detail1.staleDocs = []
    detail1.unapprovedDocs = []
    state.workbenches['org__demo'].activeInitiatives = [
      {
        id: detail1.initiative.id,
        title: detail1.initiative.title,
        slug: detail1.initiative.slug,
        stage: 'discovery',
        docCount: 0,
        running: true,
        pendingApproval: false,
        pendingGateCount: 0,
        behindBaseCount: 0,
        blockedDeliverableCount: 0,
        ticketIds: [],
        updatedAt: 1000,
      },
    ]

    const harness = createContractHarness(state)
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // 1. Open init-1 while it is still empty in discovery (caches empty snapshot)
    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await screen.findByTestId('documents-panel')
    expect(await screen.findByText('探索会话尚未写入受控 Markdown 文档。')).toBeInTheDocument()

    // 2. Design finishes writing intent.md on backend and SSE pushes initiative.update
    const intentDoc = {
      filename: 'intent.md',
      path: `docs/initiatives/${detail1.initiative.slug}/intent.md`,
      bytes: 120,
      sha256: '7de0bd2d9003102fccf66c948a9f7bac5955de6e10fbca1e5810377eae34fc61',
      content: '# Intent: health-summary\n\nObserved repository facts verified.',
      approvalStatus: 'unapproved' as const,
      latestApproval: null,
      approvalTarget: 'doc' as const,
      inPlanBundle: false,
    }
    detail1.initiative = { ...detail1.initiative, stage: 'intent', updatedAt: 2000 }
    detail1.docs = [intentDoc]
    detail1.approvalChain = {
      ...detail1.approvalChain,
      'intent.md': { present: true, sha256: intentDoc.sha256, status: 'unapproved', approvalId: null },
    }
    detail1.unapprovedDocs = ['intent.md']

    await act(async () => {
      harness.sockets[0]?.emit('initiative.update', {
        repoKey: 'org__demo',
        initiatives: [
          {
            id: detail1.initiative.id,
            title: detail1.initiative.title,
            slug: detail1.initiative.slug,
            stage: 'intent',
            docCount: 1,
            running: false,
            pendingApproval: true,
            pendingGateCount: 0,
            behindBaseCount: 0,
            blockedDeliverableCount: 0,
            ticketIds: [],
          },
        ],
      })
    })

    // 3. Without manual page reload, intent.md content + approve button + eval button MUST appear!
    await waitFor(
      () => {
        expect(screen.getByText(/Observed repository facts verified\./)).toBeInTheDocument()
      },
      { timeout: 3000 },
    )
    expect(screen.getByTestId('approve-doc-btn')).toHaveTextContent('批准 intent.md')
    expect(screen.getByTestId('run-eval-btn')).toBeInTheDocument()
  })

  it('refreshes cached initiativeDetail when clicking initiative nav / open-doc even without prior SSE', async () => {
    const state = createMvp1FixtureState()
    const detail1 = state.initiatives!['org__demo'].find((i) => i.initiative.id === 'init-1')!
    detail1.docs = []
    detail1.initiative = { ...detail1.initiative, stage: 'discovery' }
    detail1.approvalChain = {
      'intent.md': { present: false, sha256: null, status: 'unapproved', approvalId: null },
      'spec.md': { present: false, sha256: null, status: 'unapproved', approvalId: null },
      __plan_bundle__: { present: false, sha256: null, status: 'unapproved', approvalId: null },
    }
    detail1.chainValid = false
    detail1.staleDocs = []
    detail1.unapprovedDocs = []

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
    expect(await screen.findByText('探索会话尚未写入受控 Markdown 文档。')).toBeInTheDocument()

    // Mutate backend docs WITHOUT sending SSE, then click the initiative again
    const freshDoc = {
      filename: 'intent.md',
      path: `docs/initiatives/${detail1.initiative.slug}/intent.md`,
      bytes: 88,
      sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      content: '# Fresh Intent Loaded On Click',
      approvalStatus: 'unapproved' as const,
      latestApproval: null,
      approvalTarget: 'doc' as const,
      inPlanBundle: false,
    }
    detail1.initiative = { ...detail1.initiative, stage: 'intent', updatedAt: Date.now() + 5000 }
    detail1.docs = [freshDoc]
    detail1.approvalChain = {
      ...detail1.approvalChain,
      'intent.md': { present: true, sha256: freshDoc.sha256, status: 'unapproved', approvalId: null },
    }
    detail1.unapprovedDocs = ['intent.md']

    fireEvent.click(screen.getByTestId('initiative-nav-init-1'))
    await waitFor(() => {
      expect(screen.getByText(/Fresh Intent Loaded On Click/)).toBeInTheDocument()
    })
    expect(screen.getByTestId('approve-doc-btn')).toHaveTextContent('批准 intent.md')
  })

  it('removes duplicate right-panel chat box and unifies initiative messaging into main Composer with target chip', async () => {
    const harness = createContractHarness(createMvp1FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await screen.findByTestId('documents-panel')

    // 1. No duplicate chat box inside DocumentsPanel
    expect(screen.queryByTestId('initiative-followup-input')).toBeNull()
    expect(screen.queryByTestId('initiative-followup-send')).toBeNull()

    // 2. Main Composer shows active initiative target strip and sends directly to /initiatives/init-1/message
    expect(await screen.findByTestId('composer-initiative-strip')).toBeInTheDocument()
    const composer = screen.getByTestId('composer-input') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '请把版本号来源定为 AIHOT_RELEASE' } })
    fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })

    await waitFor(() => {
      const initCall = harness.calls.find(
        (c) => c.method === 'POST' && c.url.endsWith('/initiatives/init-1/message'),
      )
      expect(initCall).toBeDefined()
      expect(initCall?.body?.text).toBe('请把版本号来源定为 AIHOT_RELEASE')
    })
    expect(harness.calls.some((c) => c.method === 'POST' && c.url.endsWith('/say'))).toBe(false)

    // 3. Exiting initiative target switches main Composer back to Main (/say) and shows one-click retarget pill
    fireEvent.click(screen.getByTestId('composer-initiative-exit'))
    expect(screen.queryByTestId('composer-initiative-strip')).toBeNull()
    expect(screen.getByTestId('composer-initiative-retarget')).toBeInTheDocument()

    fireEvent.change(composer, { target: { value: '普通问题发给 Main' } })
    fireEvent.click(screen.getByTestId('send-btn'))
    await waitFor(() => {
      const sayCall = harness.calls.find((c) => c.method === 'POST' && c.url.endsWith('/say'))
      expect(sayCall).toBeDefined()
      expect(sayCall?.body?.text).toBe('普通问题发给 Main')
    })

    // 4. One-click retarget re-attaches the active initiative
    fireEvent.click(screen.getByTestId('composer-initiative-retarget'))
    expect(screen.getByTestId('composer-initiative-strip')).toBeInTheDocument()
  })
})
