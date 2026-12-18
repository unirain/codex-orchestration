import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import { createContractHarness, createDefaultFixtureState } from './test/contractFixture.ts'

describe('Local Web Workbench Phase A SPA (TASK-004)', () => {
  const originalHref = window.location.href
  const originalWidth = window.innerWidth

  beforeEach(() => {
    window.history.replaceState(null, '', '/?token=launch-token-64bytes')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 })
  })

  afterEach(() => {
    window.history.replaceState(null, '', originalHref)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalWidth })
    vi.restoreAllMocks()
  })

  it('exchanges ?token= on boot, clears URL via replaceState, and keeps csrfToken out of storage', async () => {
    window.history.replaceState(null, '', '/?token=launch-token-64bytes&tab=main')
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    const harness = createContractHarness()

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('topbar-repo')).toHaveTextContent('org/demo')
    })

    const exchangeCall = harness.calls.find((c) => c.url === '/auth/exchange')
    expect(exchangeCall).toBeDefined()
    expect(exchangeCall?.body).toEqual({ token: 'launch-token-64bytes' })
    expect(replaceSpy).toHaveBeenCalled()
    expect(window.location.search).not.toContain('token=')
    expect(window.location.search).toContain('tab=main')
    expect(localStorage.getItem('csrfToken')).toBeNull()
    expect(sessionStorage.getItem('csrfToken')).toBeNull()
    expect(JSON.stringify(localStorage)).not.toContain(harness.state.csrfToken)
    expect(JSON.stringify(sessionStorage)).not.toContain(harness.state.csrfToken)
  })

  it('also exchanges #token= hash token and clears hash via replaceState', async () => {
    window.history.replaceState(null, '', '/#token=launch-token-64bytes')
    const harness = createContractHarness()

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('topbar-repo')).toHaveTextContent('org/demo')
    })

    expect(harness.calls.some((c) => c.url === '/auth/exchange')).toBe(true)
    expect(window.location.hash).not.toContain('token=')
  })

  it('sanitizes XSS payloads in chat messages and renders diff content as plain text', async () => {
    const state = createDefaultFixtureState()
    state.chatEvents.org__demo.push({
      seq: 3,
      id: 'xss-1',
      kind: 'message',
      text: '结果：<script>window.__pwned=true</script><img src="x" onerror="window.__pwned=true" /> [点我](javascript:alert(1))',
    })
    state.changes.org__demo['ticket-1'].diffs[0].patch = [
      '@@ -1,1 +1,2 @@',
      ' const safe = 1',
      '+const raw = "<script>alert(1)</script><img onerror=alert(2)>"',
    ].join('\n')

    const harness = createContractHarness(state)
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('conversation-stream')).toHaveTextContent('结果：')
    })

    const stream = screen.getByTestId('conversation-stream')
    expect(stream.querySelector('script')).toBeNull()
    expect(stream.innerHTML).not.toContain('onerror')
    expect(stream.innerHTML).not.toContain('javascript:')
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()

    await waitFor(() => {
      expect(screen.getByTestId('diff-unified-table')).toHaveTextContent('<script>alert(1)</script>')
    })
    expect(screen.getByTestId('diff-unified-table').querySelector('script')).toBeNull()
  })

  it('blocks Enter send during Chinese IME composition and allows Enter after compositionend', async () => {
    const harness = createContractHarness()
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    const input = await screen.findByTestId('composer-input')
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '修复导出中文乱码' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })

    // Must not send while composing
    expect(harness.calls.some((c) => c.url.endsWith('/say'))).toBe(false)
    expect(localStorage.getItem('orch.web.draft.v1:org__demo')).toBe('修复导出中文乱码')

    // End composition and press Enter
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })

    await waitFor(() => {
      const sayCall = harness.calls.find((c) => c.url.endsWith('/say'))
      expect(sayCall).toBeDefined()
      expect(sayCall?.body?.text).toBe('修复导出中文乱码')
      expect(sayCall?.body?.repository).toBe('org/demo')
      expect(sayCall?.headers?.['X-CSRF-Token']).toBe(harness.state.csrfToken)
    })
  })

  it('preserves Chinese composer draft and diff comment editor focus across 200 rapid SSE activity events', async () => {
    const harness = createContractHarness()
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
          batchWindowMs: 10,
        }}
      />,
    )

    const composer = (await screen.findByTestId('composer-input')) as HTMLTextAreaElement
    const addBtn = await screen.findByTestId('add-comment-15')
    fireEvent.click(addBtn)

    const cmtInput = (await screen.findByTestId('comment-editor-input')) as HTMLTextAreaElement
    cmtInput.focus()
    expect(document.activeElement).toBe(cmtInput)

    fireEvent.change(composer, { target: { value: '正在输入的中文草稿不能丢失' } })
    fireEvent.change(cmtInput, { target: { value: '正在编写的Diff批注不能失焦' } })

    const socket = harness.sockets[0]
    expect(socket).toBeDefined()

    // Inject 200 rapid activity events via SSE
    act(() => {
      socket.emitOpen()
      for (let i = 1; i <= 200; i++) {
        socket.emit(
          'activity.batch',
          {
            repoKey: 'org__demo',
            repository: 'org/demo',
            instanceId: 'inst-demo-1',
            latestSeq: 18 + i,
            items: [
              {
                seq: 18 + i,
                instanceId: 'inst-demo-1',
                owner: 'ticket-1',
                kind: 'command',
                status: i === 200 ? 'completed' : 'running',
                summary: `Step ${i} output chunk`,
                startedAt: 1797581000000 + i * 10,
              },
            ],
          },
          `org__demo:${18 + i}`,
        )
      }
    })

    // Wait for batched flush
    await waitFor(() => {
      expect(screen.getByTestId('sse-timeline-ticket-1')).toHaveTextContent('Step 200 output chunk')
    })

    expect(composer.value).toBe('正在输入的中文草稿不能丢失')
    expect(cmtInput.value).toBe('正在编写的Diff批注不能失焦')
    expect(document.activeElement).toBe(cmtInput)
  })

  it('stages/edits/deletes diff comments with zero write calls, submits batch review, and handles baseTree conflict & paused protection', async () => {
    const state = createDefaultFixtureState()
    state.reviewConflictTrees = { 'org__demo::ticket-1': 'new-tree-hash-999' }
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await screen.findByTestId('diff-unified-table')
    const writeCallsBefore = harness.calls.filter((c) => c.method === 'POST').length

    // Add comment on line 15
    fireEvent.click(screen.getByTestId('add-comment-15'))
    fireEvent.change(screen.getByTestId('comment-editor-input'), {
      target: { value: '请补充空字符串校验' },
    })
    fireEvent.click(screen.getByTestId('save-comment-btn'))

    // Add comment on line 16 then delete it
    fireEvent.click(screen.getByTestId('add-comment-16'))
    fireEvent.change(screen.getByTestId('comment-editor-input'), {
      target: { value: '临时批注' },
    })
    fireEvent.click(screen.getByTestId('save-comment-btn'))

    // Zero POST write calls during staging!
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(writeCallsBefore)
    const stored = JSON.parse(localStorage.getItem('orch.web.review.v1:org__demo::ticket-1') || '[]')
    expect(stored).toHaveLength(2)

    // Delete the second staged comment (zero write calls)
    const deleteButtons = screen.getAllByRole('button', { name: '删除' })
    fireEvent.click(deleteButtons[1])
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(writeCallsBefore)

    // Submit batch review -> triggers 409 BASE_TREE_CONFLICT
    fireEvent.click(screen.getByTestId('submit-review-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('conflict-modal')).toHaveTextContent('baseTree 冲突')
    })
    // Draft must still be preserved in localStorage
    expect(JSON.parse(localStorage.getItem('orch.web.review.v1:org__demo::ticket-1') || '[]')).toHaveLength(1)

    // Force-with-context resubmit
    fireEvent.click(screen.getByTestId('conflict-force-btn'))

    await waitFor(() => {
      const reviewCalls = harness.calls.filter((c) => c.url.endsWith('/tickets/ticket-1/review'))
      expect(reviewCalls).toHaveLength(2)
      expect(reviewCalls[0].body?.strategy).toBe('strict')
      expect(reviewCalls[0].body?.baseTree).toBe('9c59d52c94f8f50e0e74a1c3f1a6f8241d2e3a4b')
      expect(reviewCalls[1].body?.strategy).toBe('force-with-context')
      expect(reviewCalls[1].body?.repository).toBe('org/demo')
      expect(reviewCalls[1].body?.id).toBeTruthy()
    })

    // Draft cleared after successful submission
    await waitFor(() => {
      expect(localStorage.getItem('orch.web.review.v1:org__demo::ticket-1')).toBeNull()
    })

    // Now select manually paused ticket-2 and verify BR-004 pause protection modal
    fireEvent.click(screen.getByTestId('ticket-nav-ticket-2'))
    await screen.findByTestId('add-comment-2')
    fireEvent.click(screen.getByTestId('add-comment-2'))
    fireEvent.change(screen.getByTestId('comment-editor-input'), {
      target: { value: '暂停工单批注测试' },
    })
    fireEvent.click(screen.getByTestId('save-comment-btn'))
    fireEvent.click(screen.getByTestId('submit-review-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('conflict-modal')).toHaveTextContent('人工暂停优先权')
    })

    fireEvent.click(screen.getByTestId('paused-save-btn'))
    await waitFor(() => {
      const reviewCall = harness.calls.find((c) => c.url.endsWith('/tickets/ticket-2/review'))
      expect(reviewCall).toBeDefined()
      expect(harness.calls.some((c) => c.url.endsWith('/tickets/ticket-2/resume'))).toBe(false)
    })
  })

  it('runs async grant-check before unlocking confirm button, cancels cleanly, and grants only after confirm', async () => {
    const state = createDefaultFixtureState()
    state.grantCheckDelayMs = 40
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    const grantBtn = await screen.findByTestId('grant-btn')
    fireEvent.click(grantBtn)

    // Initially checking -> confirm button disabled
    const confirmBtn = await screen.findByTestId('grant-confirm-btn')
    expect(confirmBtn).toBeDisabled()
    expect(screen.getByTestId('grant-checking')).toBeInTheDocument()

    // Wait for grant-check completion
    await waitFor(() => {
      expect(screen.getByTestId('grant-check-verified')).toBeInTheDocument()
      expect(screen.getByTestId('grant-confirm-btn')).not.toBeDisabled()
    })

    expect(screen.getByTestId('grant-confirm-repo')).toHaveTextContent('org/demo')
    expect(screen.getByTestId('grant-confirm-account')).toHaveTextContent('bot-account')

    // Cancel must not call /grant
    fireEvent.click(screen.getByTestId('grant-cancel-btn'))
    expect(harness.calls.some((c) => c.url.endsWith('/grant'))).toBe(false)
    expect(screen.getByTestId('grant-btn')).toHaveTextContent('远端写入未授权')

    // Open again and confirm
    fireEvent.click(screen.getByTestId('grant-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('grant-confirm-btn')).not.toBeDisabled()
    })
    fireEvent.click(screen.getByTestId('grant-confirm-btn'))

    await waitFor(() => {
      const grantCall = harness.calls.find((c) => c.url.endsWith('/grant'))
      expect(grantCall).toBeDefined()
      expect(grantCall?.body).toEqual({
        repository: 'org/demo',
        confirmRepository: 'org/demo',
      })
      expect(screen.getByTestId('grant-btn')).toHaveTextContent('已授权推送 · bot-account')
    })
  })

  it('expands redacted activity detail on demand with zero write calls and displays config warnings', async () => {
    const harness = createContractHarness()
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await screen.findByTestId('topbar-repo')
    const postBefore = harness.calls.filter((c) => c.method === 'POST').length

    // Config warning popover
    fireEvent.click(screen.getByTestId('config-warnings-btn'))
    expect(screen.getByTestId('config-warnings-list')).toHaveTextContent('bad.json')

    // Control tab + expand activity detail
    fireEvent.click(screen.getByTestId('tab-ctrl'))
    const detailBtn = await screen.findByTestId('activity-detail-btn-18')
    fireEvent.click(detailBtn)

    await waitFor(() => {
      expect(screen.getByTestId('activity-detail-18')).toHaveTextContent('All 12 tests passed')
    })
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postBefore)
  })

  it('supports directed reply with continue/save mode selection', async () => {
    const state = createDefaultFixtureState()
    state.workbenches.org__demo.tickets[0].attention = '是否保留大小写兼容性？'
    state.workbenches.org__demo.tickets[0].question = {
      id: 'q-99',
      text: '是否保留大小写兼容性？',
      mode: 'continue',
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

    const ansBtn = await screen.findByTestId('answer-btn-ticket-1')
    fireEvent.click(ansBtn)

    expect(screen.getByTestId('directed-strip')).toHaveTextContent('ticket-1 (q-99)')
    fireEvent.change(screen.getByLabelText('定向答复动作'), { target: { value: 'save' } })
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '统一转小写即可' } })
    fireEvent.click(screen.getByTestId('send-btn'))

    await waitFor(() => {
      const ansCall = harness.calls.find((c) => c.url.endsWith('/answer'))
      expect(ansCall).toBeDefined()
      expect(ansCall?.body).toMatchObject({
        repository: 'org/demo',
        ticket: 'ticket-1',
        question: 'q-99',
        text: '统一转小写即可',
        mode: 'save',
      })
    })
  })

  it('clearly indicates legacy mode and disables unsupported Diff/activity/retry/grant-check operations', async () => {
    const harness = createContractHarness()
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    const legacyNav = await screen.findByTestId('repo-nav-org__legacy')
    fireEvent.click(legacyNav)

    await waitFor(() => {
      expect(screen.getByTestId('legacy-badge')).toBeInTheDocument()
      expect(screen.getByTestId('legacy-notice')).toBeInTheDocument()
      expect(screen.getByTestId('diff-legacy-disabled')).toBeInTheDocument()
    })

    // Ensure SPA never calls unsupported activity or changes endpoints on legacy repo
    expect(harness.calls.some((c) => c.url.includes('/org__legacy/activity'))).toBe(false)
    expect(harness.calls.some((c) => c.url.includes('/org__legacy/changes'))).toBe(false)

    // Retry must be disabled in Control tab
    fireEvent.click(screen.getByTestId('tab-ctrl'))
    expect(screen.getByTestId('retry-ticket-btn')).toBeDisabled()
  })

  it('collapses repo switcher in single-repo mode and remains reachable on narrow viewport (< 1060px)', async () => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 820 })

    const state = createDefaultFixtureState()
    state.repos = [state.repos[0]] // single repo
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await screen.findByTestId('topbar-repo')
    // Repo switcher hidden when only 1 repo exists
    expect(screen.queryByTestId('repo-switcher')).toBeNull()

    // Narrow viewport: sidebar & inspector start collapsed, toggleable via topbar buttons
    const inspector = screen.getByTestId('inspector-panel')
    expect(inspector.className).toContain('collapsed')

    fireEvent.click(screen.getByLabelText('切换右侧面板'))
    expect(inspector.className).not.toContain('collapsed')

    fireEvent.click(screen.getByLabelText('切换侧栏'))
    expect(screen.getByTestId('ticket-nav-ticket-1')).toBeVisible()
  })

  it('shows reconnect banner on SSE disconnect and resets activity cursor on instance.reset', async () => {
    const harness = createContractHarness()
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
          batchWindowMs: 5,
        }}
      />,
    )

    await screen.findByTestId('topbar-repo')
    const socket1 = harness.sockets[0]

    act(() => {
      socket1.emit('instance.reset', {
        repoKey: 'org__demo',
        repository: 'org/demo',
        previousInstanceId: 'inst-demo-1',
        instanceId: 'inst-demo-2',
        reason: 'host_restarted',
      })
    })

    await waitFor(() => {
      const wbCalls = harness.calls.filter((c) => c.url.endsWith('/org__demo/workbench'))
      expect(wbCalls.length).toBeGreaterThanOrEqual(2)
    })

    act(() => {
      socket1.emitError()
    })

    await waitFor(() => {
      expect(screen.getByTestId('sse-reconnect-bar')).toBeInTheDocument()
    })
  })

  it('displays Gateway lastError for errored repo and disables review submission on ended tickets', async () => {
    const state = createDefaultFixtureState()
    state.repos[0].state = 'error'
    state.repos[0].lastError = 'Host socket unreachable'
    const harness = createContractHarness(state)

    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('conversation-stream')).toHaveTextContent('Host socket unreachable')
    })

    // Also verify ended ticket (merged / stage: ended) disables Diff review submission even with staged comment
    const endedState = createDefaultFixtureState()
    endedState.workbenches.org__demo.tickets[0].status = 'merged'
    endedState.workbenches.org__demo.tickets[0].stage = { stage: 'ended' }
    const endedHarness = createContractHarness(endedState)

    render(
      <App
        storeOptions={{
          apiClient: endedHarness.apiClient,
          eventSourceFactory: endedHarness.eventSourceFactory,
        }}
      />,
    )

    const addBtn = await screen.findByTestId('add-comment-15')
    fireEvent.click(addBtn)
    fireEvent.change(await screen.findByTestId('comment-editor-input'), { target: { value: 'after merge' } })
    fireEvent.click(screen.getByTestId('save-comment-btn'))

    const submitBtn = await screen.findByTestId('submit-review-btn')
    expect(submitBtn).toBeDisabled()
  })
})
