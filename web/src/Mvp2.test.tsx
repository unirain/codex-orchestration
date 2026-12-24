import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import { createContractHarness, createMvp2FixtureState } from './test/contractFixture.ts'
import { ALL_ROLES } from './types.ts'

describe('Local Web Workbench MVP-2 SPA (TASK-014)', () => {
  const originalHref = window.location.href
  const originalWidth = window.innerWidth

  beforeEach(() => {
    window.history.replaceState(null, '', '/?token=launch-token-64bytes')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
  })

  afterEach(() => {
    window.history.replaceState(null, '', originalHref)
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: originalWidth,
    })
    delete (window as unknown as { __vfyXss?: boolean }).__vfyXss
    delete (window as unknown as { __evalXss?: boolean }).__evalXss
    delete (window as unknown as { __repXss?: boolean }).__repXss
    delete (window as unknown as { __docXss?: boolean }).__docXss
    vi.restoreAllMocks()
  })

  it('issues ZERO POST calls during passive revision switching, Verifier report drawer inspection, and Trace replacement chain browsing, and sanitizes XSS in Verifier report & patch summary', async () => {
    const harness = createContractHarness(createMvp2FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // 1. Open DocumentsPanel and passively switch revisions (rev-2 -> rev-1 -> rev-2)
    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await screen.findByTestId('mvp2-revision-bar')

    const postCountAfterBoot = harness.calls.filter((c) => c.method === 'POST').length

    expect(screen.getByTestId('revision-chip-rev-1')).toBeInTheDocument()
    expect(screen.getByTestId('revision-chip-rev-2')).toBeInTheDocument()

    // Switch passively to historical rev-1 -> read-only snapshot card appears
    fireEvent.click(screen.getByTestId('revision-chip-rev-1'))
    const histCard = await screen.findByTestId('revision-history-card')
    expect(histCard).toHaveTextContent('rev-1')
    expect(histCard).toHaveTextContent('superseded')
    expect(histCard).toHaveTextContent('只读浏览 · 零模型调用')

    // Return to rev-2
    fireEvent.click(screen.getByTestId('revision-back-latest-btn'))
    expect(screen.queryByTestId('revision-history-card')).toBeNull()

    // 2. Open DiffPanel for ticket-1 -> auto-fetches GET /verify, then expand Verifier report drawer
    fireEvent.click(screen.getByTestId('tab-diff'))
    await screen.findByTestId('verifier-status-bar')
    await waitFor(() => {
      expect(
        harness.calls.some(
          (c) => c.method === 'GET' && c.url.endsWith('/tickets/ticket-1/verify'),
        ),
      ).toBe(true)
    })

    fireEvent.click(screen.getByTestId('toggle-verifier-drawer-btn'))
    const drawer = await screen.findByTestId('verifier-report-drawer')
    expect(drawer).toBeInTheDocument()

    // Verify XSS payloads in BOTH Verifier report markdown and Stage 1 patch summary are stripped by DOMPurify
    const reportMd = screen.getByTestId('verifier-report-markdown')
    expect(reportMd).toHaveTextContent('Detected protected file hit on src/core/engine.ts')
    expect(reportMd.querySelector('script')).toBeNull()
    expect(reportMd.innerHTML).not.toContain('javascript:')
    expect(reportMd.innerHTML).not.toContain('onerror')

    const patchMd = screen.getByTestId('verifier-patch-summary')
    expect(patchMd).toHaveTextContent('src/core/engine.ts')
    expect(patchMd.querySelector('script')).toBeNull()
    expect(patchMd.innerHTML).not.toContain('onerror')
    expect((window as unknown as { __vfyXss?: boolean }).__vfyXss).toBeUndefined()

    // Switch passively to historical Stage 1 test record tab inside drawer
    fireEvent.click(screen.getByTestId('verifier-record-tab-vrec-stage1-0'))
    expect(screen.getByTestId('verifier-report-markdown')).toHaveTextContent(
      'All 8 outer-loop black-box assertions passed',
    )
    fireEvent.click(screen.getByTestId('close-verifier-drawer-btn'))
    expect(screen.queryByTestId('verifier-report-drawer')).toBeNull()

    // 3. Open TracePanel and inspect replacement chain links (ticket-old-d1 -> ticket-new-d1)
    fireEvent.click(screen.getByTestId('tab-trace'))
    const chain = await screen.findByTestId('trace-supersede-chain')
    expect(chain).toHaveTextContent('ticket-old-d1')
    expect(chain).toHaveTextContent('ticket-new-d1')
    expect(screen.getByTestId('trace-revisions-strip')).toHaveTextContent('rev-2 (approved)')

    // Strictly ZERO POST calls during ALL passive navigation & inspection!
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postCountAfterBoot)
  })

  it('creates draft revision (rev-3), displays frozen-unlocks banner, and cancels draft revision with zero-POST modal cancel protection', async () => {
    const harness = createContractHarness(createMvp2FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    await screen.findByTestId('create-revision-btn')

    const postBefore = harness.calls.filter((c) => c.method === 'POST').length

    // Open Create Revision modal and CANCEL -> ZERO POST
    fireEvent.click(screen.getByTestId('create-revision-btn'))
    await screen.findByTestId('revision-modal')
    expect(screen.getByTestId('revision-create-notice')).toHaveTextContent('downstreamFrozen = true')
    fireEvent.click(screen.getByTestId('revision-cancel-btn'))
    expect(screen.queryByTestId('revision-modal')).toBeNull()
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBefore)

    // Re-open and test Chinese IME protection + submit rev-3 draft
    fireEvent.click(screen.getByTestId('create-revision-btn'))
    await screen.findByTestId('revision-modal')
    fireEvent.change(screen.getByTestId('revision-draft-stage-select'), {
      target: { value: 'plan' },
    })
    const reasonInput = screen.getByTestId('revision-reason-input')
    fireEvent.compositionStart(reasonInput)
    fireEvent.change(reasonInput, { target: { value: '补充集成分支回滚计划' } })
    fireEvent.keyDown(reasonInput, { key: 'Enter', metaKey: true })
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBefore)
    fireEvent.compositionEnd(reasonInput)

    fireEvent.click(screen.getByTestId('revision-confirm-btn'))
    await waitFor(() => {
      const createCall = harness.calls.find(
        (c) => c.method === 'POST' && c.url.endsWith('/initiatives/init-1/revisions'),
      )
      expect(createCall).toBeDefined()
      expect(createCall?.headers?.['X-CSRF-Token']).toBe(harness.state.csrfToken)
      expect(createCall?.body?.repository).toBe('org/demo')
      expect(createCall?.body?.draftStage).toBe('plan')
      expect(createCall?.body?.reason).toBe('补充集成分支回滚计划')
      expect(typeof createCall?.body?.id).toBe('string')
    })

    // Frozen downstream unlocks banner appears with cancel-draft entry
    const frozenBanner = await screen.findByTestId('revision-frozen-banner')
    expect(frozenBanner).toHaveTextContent('rev-3')
    expect(frozenBanner).toHaveTextContent('已冻结')

    const postBeforeCancelDraft = harness.calls.filter((c) => c.method === 'POST').length

    // Open Cancel Draft Revision confirmation modal and CANCEL -> ZERO POST
    fireEvent.click(screen.getByTestId('cancel-revision-btn'))
    await screen.findByTestId('revision-modal')
    expect(screen.getByTestId('revision-cancel-notice')).toHaveTextContent('按字节原子还原')
    fireEvent.click(screen.getByTestId('revision-cancel-btn'))
    expect(screen.queryByTestId('revision-modal')).toBeNull()
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeCancelDraft)

    // Re-open and confirm Cancel Draft Revision -> POST /revisions/cancel & unfreezes
    fireEvent.click(screen.getByTestId('cancel-revision-btn'))
    await screen.findByTestId('revision-modal')
    fireEvent.click(screen.getByTestId('revision-confirm-btn'))

    await waitFor(() => {
      const cancelCall = harness.calls.find(
        (c) => c.method === 'POST' && c.url.endsWith('/initiatives/init-1/revisions/cancel'),
      )
      expect(cancelCall).toBeDefined()
      expect(cancelCall?.body?.revisionId).toBe('rev-3')
      expect(typeof cancelCall?.body?.id).toBe('string')
    })

    await waitFor(() => {
      expect(screen.queryByTestId('revision-frozen-banner')).toBeNull()
      expect(screen.getByTestId('create-revision-btn')).toBeInTheDocument()
    })
  })

  it('highlights affected in-flight tickets, enforces explicit Supersede modal (PR preserved, cancel = zero POST), and updates replacement chain', async () => {
    const harness = createContractHarness(createMvp2FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    const affectedBanner = await screen.findByTestId('affected-tickets-banner')
    expect(affectedBanner).toHaveTextContent('ticket-1')
    expect(affectedBanner).toHaveTextContent('rev-1 → rev-2')

    const postBefore = harness.calls.filter((c) => c.method === 'POST').length

    // Open Supersede Ticket modal -> verify PR-preservation warning & cancel emits ZERO POST
    fireEvent.click(screen.getByTestId('supersede-ticket-btn-ticket-1'))
    await screen.findByTestId('supersede-modal')
    expect(screen.getByTestId('supersede-pr-notice')).toHaveTextContent('绝不会自动关闭或删除')
    expect(screen.getByTestId('supersede-include-patch-checkbox')).toBeChecked()
    expect(screen.getByTestId('supersede-confirm-btn')).toBeDisabled()

    fireEvent.click(screen.getByTestId('supersede-cancel-btn'))
    expect(screen.queryByTestId('supersede-modal')).toBeNull()
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBefore)

    // Re-open, test IME guard, enter reason, submit with prior patch enabled
    fireEvent.click(screen.getByTestId('supersede-ticket-btn-ticket-1'))
    await screen.findByTestId('supersede-modal')
    const reasonInput = screen.getByTestId('supersede-reason-input')
    fireEvent.compositionStart(reasonInput)
    fireEvent.change(reasonInput, { target: { value: '按 rev-2 契约重建工单，旧 PR 人工关闭' } })
    fireEvent.keyDown(reasonInput, { key: 'Enter', metaKey: true })
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBefore)
    fireEvent.compositionEnd(reasonInput)

    fireEvent.click(screen.getByTestId('supersede-confirm-btn'))
    await waitFor(() => {
      const supCall = harness.calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/initiatives/init-1/tickets/ticket-1/supersede'),
      )
      expect(supCall).toBeDefined()
      expect(supCall?.body?.repository).toBe('org/demo')
      expect(supCall?.body?.targetRevisionId).toBe('rev-2')
      expect(supCall?.body?.includePriorPatch).toBe(true)
      expect(supCall?.body?.reason).toBe('按 rev-2 契约重建工单，旧 PR 人工关闭')
      expect(typeof supCall?.body?.id).toBe('string')
    })

    // Affected banner clears for ticket-1 and replacement chain link appears in TracePanel
    await waitFor(() => {
      expect(screen.queryByTestId('affected-ticket-row-ticket-1')).toBeNull()
    })
    fireEvent.click(screen.getByTestId('tab-trace'))
    const chain = await screen.findByTestId('trace-supersede-chain')
    expect(chain).toHaveTextContent('ticket-sup-ticket-1')
  })

  it('disables remote integration branch creation without active grant, enforces double confirmation with repo/account/branch, and emits zero POST on cancel', async () => {
    // Part A: remoteWrites = false (no active grant) -> remote create MUST be disabled with clear explanation
    const stateNoGrant = createMvp2FixtureState()
    stateNoGrant.repos[0].remoteWrites = false
    stateNoGrant.workbenches.org__demo.remoteWrites = false
    const harnessNoGrant = createContractHarness(stateNoGrant)

    const { unmount } = render(
      <App
        storeOptions={{
          apiClient: harnessNoGrant.apiClient,
          eventSourceFactory: harnessNoGrant.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    fireEvent.click(await screen.findByTestId('open-integration-branch-btn'))
    await screen.findByTestId('integration-branch-modal')

    const postBeforeNoGrant = harnessNoGrant.calls.filter((c) => c.method === 'POST').length
    expect(screen.getByTestId('ib-no-grant-warning')).toHaveTextContent('未开启有效远端写入授权')
    expect(screen.getByTestId('ib-double-confirm-checkbox')).toBeDisabled()
    expect(screen.getByTestId('ib-confirm-btn')).toBeDisabled()

    // Canceling emits ZERO POST
    fireEvent.click(screen.getByTestId('ib-cancel-btn'))
    expect(screen.queryByTestId('integration-branch-modal')).toBeNull()
    expect(harnessNoGrant.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeNoGrant)
    unmount()

    // Part B: remoteWrites = true -> double-confirmation displays full repo + account + branch, cancel = 0 POST, confirm sends exact payload
    const stateWithGrant = createMvp2FixtureState()
    stateWithGrant.repos[0].remoteWrites = true
    stateWithGrant.workbenches.org__demo.remoteWrites = true
    const harnessGrant = createContractHarness(stateWithGrant)

    render(
      <App
        storeOptions={{
          apiClient: harnessGrant.apiClient,
          eventSourceFactory: harnessGrant.eventSourceFactory,
        }}
      />,
    )

    fireEvent.click(await screen.findByTestId('initiative-nav-init-1'))
    fireEvent.click(await screen.findByTestId('open-integration-branch-btn'))
    await screen.findByTestId('integration-branch-modal')

    const postBeforeGrant = harnessGrant.calls.filter((c) => c.method === 'POST').length
    expect(screen.queryByTestId('ib-no-grant-warning')).toBeNull()
    expect(screen.getByTestId('ib-confirm-repo')).toHaveTextContent('org/demo')
    expect(screen.getByTestId('ib-confirm-account')).toHaveTextContent('bot-account')
    expect(screen.getByTestId('ib-confirm-branch')).toHaveTextContent('initiative/creator-kg')
    // Must check double-confirmation box first
    expect(screen.getByTestId('ib-confirm-btn')).toBeDisabled()

    // Cancel emits ZERO POST
    fireEvent.click(screen.getByTestId('ib-cancel-btn'))
    expect(harnessGrant.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeGrant)

    // Re-open, confirm triple, and create integration branch
    fireEvent.click(screen.getByTestId('open-integration-branch-btn'))
    await screen.findByTestId('integration-branch-modal')
    fireEvent.click(screen.getByTestId('ib-double-confirm-checkbox'))
    expect(screen.getByTestId('ib-confirm-btn')).toBeEnabled()
    fireEvent.click(screen.getByTestId('ib-confirm-btn'))

    await waitFor(() => {
      const ibCall = harnessGrant.calls.find(
        (c) =>
          c.method === 'POST' && c.url.endsWith('/initiatives/init-1/integration-branch'),
      )
      expect(ibCall).toBeDefined()
      expect(ibCall?.body?.action).toBe('create')
      expect(ibCall?.body?.branch).toBe('initiative/creator-kg')
      expect(ibCall?.body?.confirm).toEqual({
        repository: 'org/demo',
        account: 'bot-account',
        branch: 'initiative/creator-kg',
      })
      expect(typeof ibCall?.body?.id).toBe('string')
    })

    await waitFor(() => {
      expect(screen.getByTestId('integration-branch-badge')).toHaveTextContent(
        'initiative/creator-kg (宿主创建)',
      )
    })

    // Switch to disable mode and verify clean disable
    fireEvent.click(screen.getByTestId('open-integration-branch-btn'))
    await screen.findByTestId('ib-mode-disable')
    fireEvent.click(screen.getByTestId('ib-mode-disable'))
    fireEvent.click(screen.getByTestId('ib-confirm-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('integration-branch-badge')).toHaveTextContent('未启用')
    })

    // Test attach pre-existing branch mode with explicit double confirmation
    fireEvent.click(screen.getByTestId('open-integration-branch-btn'))
    await screen.findByTestId('ib-mode-attach')
    fireEvent.click(screen.getByTestId('ib-mode-attach'))
    fireEvent.change(screen.getByTestId('ib-branch-input'), {
      target: { value: 'release/precreated-kg' },
    })
    expect(screen.getByTestId('ib-confirm-branch')).toHaveTextContent('release/precreated-kg')
    fireEvent.click(screen.getByTestId('ib-double-confirm-checkbox'))
    fireEvent.click(screen.getByTestId('ib-confirm-btn'))

    await waitFor(() => {
      const attachCall = harnessGrant.calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/initiatives/init-1/integration-branch') &&
          c.body?.action === 'attach',
      )
      expect(attachCall).toBeDefined()
      expect(attachCall?.body?.branch).toBe('release/precreated-kg')
      expect(attachCall?.body?.confirm).toEqual({
        repository: 'org/demo',
        account: 'bot-account',
        branch: 'release/precreated-kg',
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('integration-branch-badge')).toHaveTextContent(
        'release/precreated-kg (绑定预建)',
      )
    })
  })

  it('renders securityViolation & infra_error Verifier notices clearly and closes MVP-2 modals on Escape with zero POST', async () => {
    const state = createMvp2FixtureState()
    const rec = state.ticketVerifications!.org__demo['ticket-1'].latest!
    rec.verdict = 'infra_error'
    rec.stage = 'test'
    rec.securityViolation = true
    rec.driftItems = []
    state.workbenches.org__demo.tickets[0].verification!.verdict = 'infra_error'
    state.workbenches.org__demo.tickets[0].verification!.stage = 'test'
    state.workbenches.org__demo.tickets[0].verification!.securityViolation = true
    state.workbenches.org__demo.tickets[0].verification!.driftItems = []

    const harness = createContractHarness(state)
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    expect(await screen.findByTestId('verifier-security-banner')).toHaveTextContent(
      'VERIFIER_SECURITY_VIOLATION',
    )
    expect(screen.getByTestId('verifier-infra-banner')).toHaveTextContent('未计入 2 轮返工配额')

    const postBeforeEsc = harness.calls.filter((c) => c.method === 'POST').length
    fireEvent.click(screen.getByTestId('open-verify-waiver-btn'))
    await screen.findByTestId('verify-waiver-modal')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByTestId('verify-waiver-modal')).toBeNull()
    })
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeEsc)
  })

  it('renders fail-drift / protectedFiles Choice A & Choice B decision UI, rework fuse 2/2 banner, manual verify trigger, and explicit waive verification modal', async () => {
    const harness = createContractHarness(createMvp2FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // ticket-1 is default active ticket in DiffPanel with fail-drift + protected_file
    const driftBanner = await screen.findByTestId('verifier-drift-decision-banner')
    expect(driftBanner).toHaveTextContent('protectedFiles')
    expect(screen.getByTestId('verifier-drift-items')).toHaveTextContent('src/core/engine.ts')
    expect(screen.getByTestId('verifier-stage1-badge')).toHaveTextContent('protectedFiles')
    expect(screen.getByTestId('verifier-stage2-badge')).toHaveTextContent('fail-drift')

    const postBeforeChoices = harness.calls.filter((c) => c.method === 'POST').length

    // Choice A: rework code -> shows guidance & selects violating file with ZERO POST
    fireEvent.click(screen.getByTestId('drift-choice-a-btn'))
    expect(await screen.findByTestId('drift-choice-a-guide')).toHaveTextContent('选项 A')
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeChoices)

    // Choice B: create a design revision -> opens RevisionActionModal prefilled with drift reason (canceling = ZERO POST)
    fireEvent.click(screen.getByTestId('drift-choice-b-btn'))
    await screen.findByTestId('revision-modal')
    expect(
      (screen.getByTestId('revision-reason-input') as HTMLTextAreaElement).value,
    ).toContain('fail-drift')
    fireEvent.click(screen.getByTestId('revision-cancel-btn'))
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeChoices)

    // Switch to ticket-2 -> rework fuse tripped (2/2)
    fireEvent.click(screen.getByTestId('ticket-nav-ticket-2'))
    await waitFor(() => {
      expect(screen.getByTestId('verifier-rework-counter')).toHaveTextContent('返工 2/2 · 已熔断')
    })
    expect(screen.getByTestId('verifier-fuse-banner')).toHaveTextContent('自动返工熔断已触发')

    // Trigger manual verification run
    fireEvent.click(screen.getByTestId('trigger-verifier-btn'))
    await waitFor(() => {
      const runCall = harness.calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/tickets/ticket-2/verify') &&
          c.body?.action === 'run',
      )
      expect(runCall).toBeDefined()
      expect(runCall?.body?.repository).toBe('org/demo')
      expect(typeof runCall?.body?.id).toBe('string')
    })

    // Explicit Waive Verification modal: cancel = ZERO POST, then IME-safe submit with reason
    const postBeforeWaive = harness.calls.filter((c) => c.method === 'POST').length
    fireEvent.click(screen.getByTestId('open-verify-waiver-btn'))
    await screen.findByTestId('verify-waiver-modal')
    expect(screen.getByTestId('verify-waiver-confirm-btn')).toBeDisabled()
    fireEvent.click(screen.getByTestId('verify-waiver-cancel-btn'))
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeWaive)

    fireEvent.click(screen.getByTestId('open-verify-waiver-btn'))
    await screen.findByTestId('verify-waiver-modal')
    const wReason = screen.getByTestId('verify-waiver-reason-input')
    fireEvent.compositionStart(wReason)
    fireEvent.change(wReason, { target: { value: '发起人已人工复核边界条件，显式豁免验证' } })
    fireEvent.keyDown(wReason, { key: 'Enter', metaKey: true })
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBeforeWaive)
    fireEvent.compositionEnd(wReason)

    fireEvent.click(screen.getByTestId('verify-waiver-confirm-btn'))
    await waitFor(() => {
      const waiveCall = harness.calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/tickets/ticket-2/verify') &&
          c.body?.action === 'waive',
      )
      expect(waiveCall).toBeDefined()
      expect(waiveCall?.body?.reason).toBe('发起人已人工复核边界条件，显式豁免验证')
      expect(typeof waiveCall?.body?.id).toBe('string')
    })

    await waitFor(() => {
      expect(screen.getByTestId('verifier-gate-badge')).toHaveTextContent('✓ 验证已豁免')
    })
  })

  it('displays live Researcher & Verifier auxiliary gauges separately from 3+1 Worker slots, 7-role latency/tokens, and degrades gracefully when capabilities.mvp2 = false', async () => {
    const harness = createContractHarness(createMvp2FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // 1. ControlPanel on MVP-2 host
    fireEvent.click(await screen.findByTestId('tab-ctrl'))
    await screen.findByTestId('auxiliary-slots-gauges')

    expect(screen.getByTestId('gauge-worker')).toHaveTextContent('2/4')
    expect(screen.getByTestId('gauge-researcher')).toHaveTextContent('1/2')
    expect(screen.getByTestId('gauge-verifier')).toHaveTextContent('1/1')

    // All 7 roles show tokens AND latency metrics
    for (const role of ALL_ROLES) {
      expect(screen.getByTestId(`role-tokens-${role}`)).toHaveTextContent('avg')
    }
    expect(screen.getByTestId('role-tokens-researcher')).toHaveTextContent('1.9s')
    expect(screen.getByTestId('role-tokens-verifier-test')).toHaveTextContent('14.0s')

    // 2. Switch to MVP-1-only host (capabilities.mvp1 = true, capabilities.mvp2 = false)
    fireEvent.click(screen.getByTestId('repo-nav-org__mvp1only'))
    await waitFor(() => {
      expect(screen.getByTestId('gauge-researcher')).toHaveTextContent('需 MVP-2')
      expect(screen.getByTestId('gauge-verifier')).toHaveTextContent('需 MVP-2')
    })

    // DocumentsPanel disables MVP-2 actions cleanly on older host
    fireEvent.click(screen.getByTestId('tab-doc'))
    await screen.findByTestId('doc-mvp2-degraded-pill')
    expect(screen.getByTestId('create-revision-btn')).toBeDisabled()
    expect(screen.getByTestId('open-integration-branch-btn')).toBeDisabled()

    // DiffPanel disables Verifier triggers cleanly and NEVER calls GET /verify on !capabilities.mvp2
    fireEvent.click(screen.getByTestId('tab-diff'))
    await screen.findByTestId('verifier-mvp2-degraded')
    expect(screen.getByTestId('trigger-verifier-btn')).toBeDisabled()
    expect(screen.getByTestId('open-verify-waiver-btn')).toBeDisabled()
    expect(
      harness.calls.some((c) => c.url.includes('/org__mvp1only/tickets/') && c.url.endsWith('/verify')),
    ).toBe(false)
  })
})
