import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import {
  resolveDeliverableGraphMaps,
  validateSpawnSubmissionGuardrails,
} from './state/useWorkbenchStore.ts'
import { createContractHarness, createMvp1FixtureState } from './test/contractFixture.ts'
import { ALL_ROLES, MVP1_EXTENDED_ROLES, PLAN_BUNDLE_DOC_PATH } from './types.ts'

describe('Local Web Workbench MVP-1 SPA (TASK-008)', () => {
  const originalHref = window.location.href
  const originalWidth = window.innerWidth

  beforeEach(() => {
    window.history.replaceState(null, '', '/?token=launch-token-64bytes')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
  })

  afterEach(() => {
    window.history.replaceState(null, '', originalHref)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalWidth })
    delete (window as unknown as { __evalXss?: boolean }).__evalXss
    delete (window as unknown as { __repXss?: boolean }).__repXss
    delete (window as unknown as { __docXss?: boolean }).__docXss
    vi.restoreAllMocks()
  })

  it('triggers zero POST requests during passive browsing of docs, eval drawer, waivers, and DAG/GATE views, and sanitizes XSS in eval & execution reports', async () => {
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

    const postCountBefore = harness.calls.filter((c) => c.method === 'POST').length

    // Check structural check badge and cold eval badge on plan.md
    expect(screen.getByTestId('doc-structure-badge')).toHaveTextContent('结构校验通过 · 4D/2G')
    expect(screen.getByTestId('doc-eval-badge')).toHaveTextContent('冷评测 READY · 91/100 · R1/2')

    // Expand cold-context readiness-eval raw report drawer (DOMPurify sanitized)
    fireEvent.click(screen.getByTestId('toggle-eval-drawer-btn'))
    const evalMd = await screen.findByTestId('eval-report-markdown')
    expect(evalMd).toHaveTextContent('READY FOR HUMAN REVIEW')
    expect(evalMd.querySelector('script')).toBeNull()
    expect(evalMd.innerHTML).not.toContain('onerror')
    expect(evalMd.innerHTML).not.toContain('javascript:')
    expect((window as unknown as { __evalXss?: boolean }).__evalXss).toBeUndefined()

    // Toggle waiver audit log
    fireEvent.click(screen.getByTestId('toggle-waivers-btn'))
    expect(screen.getByTestId('waiver-audit-log')).toHaveTextContent('W-stage-001')

    // Switch passively to Deliverable DAG & GATE sub-tab and expand upstream execution report
    fireEvent.click(screen.getByTestId('doc-subtab-dag'))
    expect(await screen.findByTestId('deliverable-dag-view')).toBeInTheDocument()
    expect(screen.getByTestId('dag-behind-base-banner')).toHaveTextContent('D-003')
    expect(screen.getByTestId('deliverable-behind-base-D-003')).toHaveTextContent('behindBase')
    expect(screen.getByTestId('deliverable-status-D-004')).toHaveTextContent('上游异常阻塞')

    const repCard = screen.getByTestId('exec-report-D-001')
    fireEvent.click(repCard.querySelector('button')!)
    const repMd = await screen.findByTestId('exec-report-md-D-001')
    expect(repMd).toHaveTextContent('All migration tests passed')
    expect(repMd.querySelector('script')).toBeNull()
    expect((window as unknown as { __repXss?: boolean }).__repXss).toBeUndefined()

    // Switch back to docs and browse spec.md & intent.md
    fireEvent.click(screen.getByTestId('doc-subtab-docs'))
    fireEvent.click(screen.getByTestId('doc-tab-spec.md'))
    fireEvent.click(screen.getByTestId('doc-tab-intent.md'))

    // Strictly ZERO POST calls during all passive navigation & report inspection!
    expect(harness.calls.filter((c) => c.method === 'POST').length).toBe(postCountBefore)
  })

  it('triggers cold-context readiness-eval on demand, handles NOT READY / needsHumanDecision, and records explicit stage/eval/structure waivers with IME guard', async () => {
    const state = createMvp1FixtureState()
    state.approveErrorByDoc = {
      'org__demo::init-1::__plan_bundle__': {
        status: 409,
        code: 'EVAL_REQUIRED',
        error: 'Fresh passing readiness-eval required before approval',
      },
    }
    state.evalResponses = {
      'org__demo::init-1::__plan_bundle__': {
        status: 'needs_human_decision',
        eval: {
          id: 'eval-r2',
          initiativeId: 'init-1',
          docPath: PLAN_BUNDLE_DOC_PATH,
          targetSha256: '5'.repeat(64),
          verdict: 'NOT READY',
          score: 68,
          dimensionScores: { safety: 70, clarity: 66 },
          findings: [
            {
              severity: 'BLOCKER',
              dimension: 'safety',
              summary: '需操作者确认回滚窗口边界',
              recommendation: '明确数据库恢复演练步骤',
            },
          ],
          needsHumanDecision: true,
          blockerClass: 'human_decision',
          round: 2,
          whatWasNotChecked: 'Production backup speed',
          reportPath: '.codex/tickets/reviews/init-1-plan-r2.md',
          report: '## Round 2 Verdict\nNeeds human decision on rollback SLA.',
          threadId: 'cold-thread-eval-002',
          model: 'gpt-5.4-mini',
          idempotencyKey: 'eval-r2',
          payloadHash: 'e'.repeat(64),
          createdAt: Date.now(),
        },
      },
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
    await screen.findByTestId('approve-doc-btn')

    // Attempt approve -> 409 EVAL_REQUIRED banner with action shortcuts
    fireEvent.click(screen.getByTestId('approve-doc-btn'))
    const alert = await screen.findByTestId('doc-gate-alert')
    expect(alert).toHaveTextContent('EVAL_REQUIRED')

    // Trigger cold eval explicitly from banner shortcut
    fireEvent.click(screen.getByTestId('alert-run-eval-btn'))
    await waitFor(() => {
      const evalCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/eval'))
      expect(evalCall).toBeDefined()
      expect(evalCall?.headers?.['X-CSRF-Token']).toBe(harness.state.csrfToken)
      expect(evalCall?.body?.docPath).toBe(PLAN_BUNDLE_DOC_PATH)
      expect(typeof evalCall?.body?.id).toBe('string')
    })

    await waitFor(() => {
      expect(screen.getByTestId('doc-eval-badge')).toHaveTextContent('NOT READY · 68/100 · R2/2')
      expect(screen.getByTestId('doc-eval-human-decision')).toHaveTextContent('需人工裁决')
    })

    // Open explicit WaiverModal, switch to stage waiver ('intent'), test IME guard on Cmd+Enter
    fireEvent.click(screen.getByTestId('open-waiver-btn'))
    await screen.findByTestId('waiver-modal')
    fireEvent.change(screen.getByTestId('waiver-kind-select'), { target: { value: 'stage' } })
    fireEvent.change(screen.getByTestId('waiver-target-select'), { target: { value: 'intent' } })

    const reasonInput = screen.getByTestId('waiver-reason-input')
    expect(screen.getByTestId('waiver-confirm-btn')).toBeDisabled()

    // Chinese IME composing Cmd+Enter must NOT submit
    fireEvent.compositionStart(reasonInput)
    fireEvent.change(reasonInput, { target: { value: '发起人确认跳过前置意图阶段' } })
    fireEvent.keyDown(reasonInput, { key: 'Enter', metaKey: true })
    expect(harness.calls.some((c) => c.url.endsWith('/waive'))).toBe(false)

    // End composition and submit explicitly
    fireEvent.compositionEnd(reasonInput)
    fireEvent.click(screen.getByTestId('waiver-confirm-btn'))

    await waitFor(() => {
      const waiveCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/waive'))
      expect(waiveCall).toBeDefined()
      expect(waiveCall?.body?.kind).toBe('stage')
      expect(waiveCall?.body?.target).toBe('intent')
      expect(waiveCall?.body?.reason).toBe('发起人确认跳过前置意图阶段')
      expect(typeof waiveCall?.body?.id).toBe('string')
    })

    // Deterministic stage waiver header displayed for operator copy
    const headerOut = await screen.findByTestId('waiver-header-output')
    expect(headerOut).toHaveTextContent('Intent: Waived by human')
    fireEvent.click(screen.getByTestId('waiver-done-btn'))
    expect(screen.queryByTestId('waiver-modal')).toBeNull()
  })

  it('enforces cascading dependency disable in spawn modal, keeps writeSet/protectedFiles/GATE strictly read-only, and blocks escalation attempts', async () => {
    const state = createMvp1FixtureState()
    const init1 = state.initiatives!.org__demo[0]
    // Mark plan bundle valid so we can open spawn modal directly
    init1.planBundle!.approvalStatus = 'valid'
    init1.planBundle!.latestApproval = {
      id: 'appr-plan-valid',
      initiativeId: 'init-1',
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: '5'.repeat(64),
      approver: 'me',
      approvedAt: 1797582000000,
    }
    // Reset deliverables to none already satisfied so cascading from D-001 applies to all 4
    init1.deliverables = []
    init1.gates = []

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
    fireEvent.click(await screen.findByTestId('open-spawn-btn'))
    await screen.findByTestId('spawn-modal')

    // Wait for GET plan-preview hydration (must be pure GET, zero POSTs to spawn)
    await waitFor(() => {
      expect(harness.calls.some((c) => c.method === 'GET' && c.url.endsWith('/plan-preview'))).toBe(true)
    })

    // Verify expectedWriteSet, protectedFiles, and GATEs are rendered read-only (no editable inputs or skip checkboxes)
    const wsBox = screen.getByTestId('spawn-writeset-D-001')
    expect(wsBox).toHaveTextContent('src/schema/**')
    expect(wsBox.querySelector('input, textarea, button')).toBeNull()

    const protBox = screen.getByTestId('spawn-protected-D-001')
    expect(protBox).toHaveTextContent('src/core/*')
    expect(protBox.querySelector('input, textarea, button')).toBeNull()

    const gatesBox = screen.getByTestId('spawn-gates-readonly')
    expect(gatesBox).toHaveTextContent('GATE-001')
    expect(gatesBox).toHaveTextContent('GATE-002')
    expect(gatesBox.querySelector('input[type="checkbox"]')).toBeNull()

    // Unchecking D-002 cascades and disables downstream D-004, while D-001 and D-003 stay checked
    fireEvent.click(screen.getByTestId('spawn-check-D-002'))
    expect(screen.getByTestId('spawn-check-D-002')).not.toBeChecked()
    expect(screen.getByTestId('spawn-check-D-004')).not.toBeChecked()
    expect(screen.getByTestId('spawn-check-D-004')).toBeDisabled()
    expect(screen.getByTestId('spawn-cascade-hint-D-004')).toHaveTextContent('上游 D-002 未勾选')
    expect(screen.getByTestId('spawn-check-D-001')).toBeChecked()
    expect(screen.getByTestId('spawn-check-D-003')).toBeChecked()

    // Unchecking D-001 cascades across GATE-001 and disables D-002, D-003, AND D-004!
    fireEvent.click(screen.getByTestId('spawn-check-D-001'))
    expect(screen.getByTestId('spawn-check-D-001')).not.toBeChecked()
    expect(screen.getByTestId('spawn-check-D-002')).toBeDisabled()
    expect(screen.getByTestId('spawn-check-D-003')).not.toBeChecked()
    expect(screen.getByTestId('spawn-check-D-003')).toBeDisabled()
    expect(screen.getByTestId('spawn-check-D-004')).toBeDisabled()
    expect(screen.getByTestId('spawn-confirm-btn')).toBeDisabled()

    // Re-check D-001 -> D-002 & D-003 re-enable (user opts to spawn only D-001 with humanNarrowing)
    fireEvent.click(screen.getByTestId('spawn-check-D-001'))
    expect(screen.getByTestId('spawn-check-D-002')).toBeEnabled()
    expect(screen.getByTestId('spawn-check-D-003')).toBeEnabled()
    expect(screen.getByTestId('spawn-check-D-004')).toBeDisabled()

    fireEvent.change(screen.getByTestId('spawn-narrowing-D-001'), {
      target: { value: '仅落地 SQLite v5 schema 迁移与备份单测' },
    })

    fireEvent.click(screen.getByTestId('spawn-confirm-btn'))
    await waitFor(() => {
      const spawnCall = harness.calls.find((c) => c.url.endsWith('/initiatives/init-1/spawn'))
      expect(spawnCall).toBeDefined()
      const dels = spawnCall?.body?.deliverables as Array<Record<string, unknown>>
      expect(dels[0]).toMatchObject({
        deliverableId: 'D-001',
        selected: true,
        humanNarrowing: '仅落地 SQLite v5 schema 迁移与备份单测',
      })
      expect(dels[1]).toMatchObject({ deliverableId: 'D-002', selected: false })
      expect(dels[2]).toMatchObject({ deliverableId: 'D-003', selected: false })
      expect(dels[3]).toMatchObject({ deliverableId: 'D-004', selected: false })
      // Never sends write-set escalation, protected-file removal, or skipGates
      expect(spawnCall?.body?.skipGates).toBeUndefined()
      expect(dels[0].expectedWriteSet).toBeUndefined()
      expect(dels[0].protectedFiles).toBeUndefined()
    })
  })

  it('blocks programmatic write-set escalation, protectedFiles removal, GATE skipping, and orphaned downstream selection via guardrail validator', () => {
    const deliverables = [
      {
        deliverableId: 'D-001',
        title: 'D-001',
        summary: 'Base',
        scope: 'Base',
        humanNarrowing: '',
        selected: true,
        tasks: ['TASK-001'],
        dependsOn: [],
        gateAfter: 'GATE-001',
        expectedWriteSet: ['src/a.ts'],
        protectedFiles: ['src/core/*'],
        allowedTestPaths: ['tests/**'],
        verifyCommands: ['npm test'],
      },
      {
        deliverableId: 'D-002',
        title: 'D-002',
        summary: 'Child',
        scope: 'Child',
        humanNarrowing: '',
        selected: true,
        tasks: ['TASK-002'],
        dependsOn: ['GATE-001'],
        gateAfter: null,
        expectedWriteSet: ['src/b.ts'],
        protectedFiles: ['src/core/*'],
        allowedTestPaths: ['tests/**'],
        verifyCommands: ['npm test'],
      },
    ]
    const gates = [
      { id: 'GATE-001', dependsOn: ['D-001'], evidence: 'ok', unlocks: ['D-002'] },
    ]
    const maps = resolveDeliverableGraphMaps(deliverables, gates)
    expect(maps.transitiveUpstreams['D-002']).toEqual(['D-001'])
    expect(maps.transitiveDownstreams['D-001']).toEqual(['D-002'])

    const modalStub = { isDeliverableMode: true, deliverables, gates }

    expect(
      validateSpawnSubmissionGuardrails(modalStub, {
        deliverables: [{ deliverableId: 'D-001', selected: true, expectedWriteSet: ['src/a.ts', 'src/core/hack.ts'] }],
      })?.code,
    ).toBe('WRITE_SET_ESCALATION_FORBIDDEN')

    expect(
      validateSpawnSubmissionGuardrails(modalStub, {
        deliverables: [{ deliverableId: 'D-001', selected: true, protectedFiles: [] }],
      })?.code,
    ).toBe('PROTECTED_FILES_REMOVAL_FORBIDDEN')

    expect(
      validateSpawnSubmissionGuardrails(modalStub, {
        deliverables: [{ deliverableId: 'D-001', selected: true, skipGate: true }],
      })?.code,
    ).toBe('GATE_SKIP_FORBIDDEN')

    expect(
      validateSpawnSubmissionGuardrails(modalStub, {
        deliverables: [{ deliverableId: 'D-001', selected: true }],
        skipGates: ['GATE-001'],
      })?.code,
    ).toBe('GATE_SKIP_FORBIDDEN')

    expect(
      validateSpawnSubmissionGuardrails(modalStub, {
        deliverables: [
          { deliverableId: 'D-001', selected: false },
          { deliverableId: 'D-002', selected: true },
        ],
      })?.code,
    ).toBe('DEPENDENCY_CLOSURE_VIOLATION')
  })

  it('surfaces DIRTY_WORKTREE & BASE_DRIFT_CONFLICT in spawn modal and executes human base-drift & blocked_upstream recovery + GATE approval', async () => {
    const state = createMvp1FixtureState()
    const init1 = state.initiatives!.org__demo[0]
    init1.planBundle!.approvalStatus = 'valid'
    init1.planBundle!.latestApproval = {
      id: 'appr-plan-valid',
      initiativeId: 'init-1',
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: '5'.repeat(64),
      approver: 'me',
      approvedAt: 1797582000000,
    }
    const preview = state.planPreviews!['org__demo::init-1']
    preview.preflight.worktree = {
      isGitRepo: true,
      clean: false,
      code: 'DIRTY_WORKTREE',
      dirtyFiles: ['src/uncommitted.ts'],
      ignoredInitiativeFiles: ['docs/initiatives/other/spec.md'],
      unpushedCommits: 0,
      upstreamRef: 'origin/master',
      message: 'Uncommitted changes outside docs/initiatives/**',
    }
    preview.preflight.baseDriftByDeliverable['D-002'] = {
      state: 'conflicting_drift',
      plannedBaseCommit: 'de5fb3800000',
      actualBaseCommit: 'ff9911220000',
      baseBranch: 'master',
      changedFiles: ['src/web/gateway.ts'],
      conflictingFiles: ['src/web/gateway.ts'],
      summary: 'Remote base touched src/web/gateway.ts',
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
    fireEvent.click(await screen.findByTestId('open-spawn-btn'))
    await screen.findByTestId('spawn-modal')

    // DIRTY_WORKTREE and BASE_DRIFT_CONFLICT banners render accurately
    expect(await screen.findByTestId('spawn-worktree-alert')).toHaveTextContent('src/uncommitted.ts')
    expect(screen.getByTestId('spawn-worktree-alert')).toHaveTextContent('已豁免同仓主题文档')
    expect(screen.getByTestId('spawn-base-drift-alert')).toHaveTextContent('src/web/gateway.ts')

    // Open Base Drift Resolution modal from spawn modal and submit waive_base_drift on D-002
    fireEvent.click(screen.getByTestId('spawn-resolve-drift-D-002'))
    await screen.findByTestId('recovery-modal')
    expect(screen.getByTestId('recovery-confirm-btn')).toBeDisabled()
    fireEvent.change(screen.getByTestId('recovery-reason-input'), {
      target: { value: '发起人确认基线变更仅涉及注释，带风险继续启动' },
    })
    fireEvent.click(screen.getByTestId('recovery-confirm-btn'))

    await waitFor(() => {
      const recCall = harness.calls.find((c) => c.url.endsWith('/deliverable-recover'))
      expect(recCall).toBeDefined()
      expect(recCall?.body?.deliverableId).toBe('D-002')
      expect(recCall?.body?.action).toBe('waive_base_drift')
      expect(recCall?.body?.reason).toBe('发起人确认基线变更仅涉及注释，带风险继续启动')
    })

    // Switch to DAG & GATE tab: GATE-002 disabled (D-004 unmet), GATE-001 enabled (D-001 merged)
    fireEvent.click(screen.getByTestId('doc-subtab-dag'))
    await screen.findByTestId('deliverable-dag-view')
    expect(screen.getByTestId('approve-gate-btn-GATE-002')).toBeDisabled()
    expect(screen.getByTestId('gate-unmet-GATE-002')).toHaveTextContent('D-004')
    expect(screen.getByTestId('approve-gate-btn-GATE-001')).toBeEnabled()

    // Approve GATE-001 with note
    fireEvent.change(screen.getByTestId('gate-note-GATE-001'), { target: { value: '合同与迁移全部通过' } })
    fireEvent.click(screen.getByTestId('approve-gate-btn-GATE-001'))

    await waitFor(() => {
      const gateCall = harness.calls.find((c) => c.url.endsWith('/gate-approve'))
      expect(gateCall).toBeDefined()
      expect(gateCall?.body?.gateId).toBe('GATE-001')
      expect(gateCall?.body?.note).toBe('合同与迁移全部通过')
      expect(gateCall?.body?.planBundleSha256).toBe('5'.repeat(64))
    })
    await waitFor(() => {
      expect(screen.getByTestId('gate-status-GATE-001')).toHaveTextContent('已批准')
    })

    // Recover blocked_upstream D-004 via retry_upstream
    fireEvent.click(screen.getByTestId('recover-deliverable-btn-D-004'))
    await screen.findByTestId('recovery-modal')
    fireEvent.click(screen.getByTestId('recovery-confirm-btn'))

    await waitFor(() => {
      const recCalls = harness.calls.filter((c) => c.url.endsWith('/deliverable-recover'))
      expect(recCalls).toHaveLength(2)
      expect(recCalls[1].body?.deliverableId).toBe('D-004')
      expect(recCalls[1].body?.action).toBe('retry_upstream')
    })
  })

  it('displays all 7 roles in ControlPanel & TracePanel, updates extended role models, and degrades gracefully on Phase B-only & legacy repos', async () => {
    const harness = createContractHarness(createMvp1FixtureState())
    render(
      <App
        storeOptions={{
          apiClient: harness.apiClient,
          eventSourceFactory: harness.eventSourceFactory,
        }}
      />,
    )

    // Open ControlPanel
    fireEvent.click(await screen.findByTestId('tab-ctrl'))
    await screen.findByTestId('control-panel')

    // Verify sdlcSource, pending GATEs, behindBase counters, ticket behindBase badge, and all 7 roles
    expect(screen.getByTestId('sdlc-source-summary')).toHaveTextContent('vendor @ 32e5f1c')
    expect(screen.getByTestId('control-pending-gates')).toHaveTextContent('待批 GATE: 1')
    expect(screen.getByTestId('control-behind-base')).toHaveTextContent('基线落后: 1')
    expect(screen.getByTestId('ticket-deliverable-badge')).toHaveTextContent('D-003')
    expect(screen.getByTestId('ticket-behind-base-badge')).toHaveTextContent('behindBase')

    for (const role of ALL_ROLES) {
      expect(screen.getByTestId(`role-model-input-${role}`)).toBeEnabled()
      expect(screen.getByTestId(`role-tokens-${role}`)).toBeInTheDocument()
    }

    // Update evaluator role model -> POST /role-model with role='evaluator'
    fireEvent.change(screen.getByTestId('role-model-input-evaluator'), {
      target: { value: 'gpt-5.4' },
    })
    fireEvent.click(screen.getByTestId('role-model-apply-evaluator'))

    await waitFor(() => {
      const rmCall = harness.calls.find(
        (c) => c.url.endsWith('/role-model') && c.body?.role === 'evaluator',
      )
      expect(rmCall).toBeDefined()
      expect(rmCall?.body?.model).toBe('gpt-5.4')
      expect(rmCall?.body?.repository).toBe('org/demo')
    })

    // Check TracePanel 7-role telemetry & eval/waiver audit strip
    fireEvent.click(screen.getByTestId('tab-trace'))
    await screen.findByTestId('trace-panel')
    expect(screen.getByTestId('trace-role-telemetry')).toHaveTextContent('evaluator: 2.5k')
    expect(screen.getByTestId('trace-filter-evaluator')).toBeInTheDocument()
    expect(screen.getByTestId('trace-filter-researcher')).toBeInTheDocument()
    expect(screen.getByTestId('trace-filter-verifier')).toBeInTheDocument()

    // Filter by Evaluator -> trace-eval-1 stays visible
    fireEvent.click(screen.getByTestId('trace-filter-evaluator'))
    expect(screen.getByTestId('trace-panel-item-trace-eval-1')).toBeInTheDocument()

    // Switch to Phase B-only repo (!capabilities.mvp1) -> 4 extended roles disabled, main/worker/design enabled
    fireEvent.click(screen.getByTestId('repo-nav-org__phaseb'))
    fireEvent.click(await screen.findByTestId('tab-ctrl'))
    await waitFor(() => {
      expect(screen.getByTestId('role-model-degrade-hint')).toHaveTextContent('capabilities.mvp1 = false')
    })
    expect(screen.getByTestId('role-model-input-main')).toBeEnabled()
    expect(screen.getByTestId('role-model-input-design')).toBeEnabled()
    expect(screen.getByTestId('role-model-input-worker')).toBeEnabled()
    for (const extRole of MVP1_EXTENDED_ROLES) {
      expect(screen.getByTestId(`role-model-input-${extRole}`)).toBeDisabled()
      expect(screen.getByTestId(`role-model-apply-${extRole}`)).toBeDisabled()
    }

    // Switch to legacy repo -> design + 4 extended roles disabled
    fireEvent.click(screen.getByTestId('repo-nav-org__legacy'))
    await waitFor(() => {
      expect(screen.getByTestId('legacy-badge')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('tab-ctrl'))
    await waitFor(() => {
      expect(screen.getByTestId('role-model-input-design')).toBeDisabled()
    })
    for (const extRole of MVP1_EXTENDED_ROLES) {
      expect(screen.getByTestId(`role-model-input-${extRole}`)).toBeDisabled()
    }
  })

  it('resolves pre-spawn Wave-1 BASE_DRIFT_CONFLICT via POST /waive (not /deliverable-recover), refreshes plan-preview, and completes spawn cleanly', async () => {
    const state = createMvp1FixtureState()
    const init1 = state.initiatives!.org__demo[0]
    init1.planBundle!.approvalStatus = 'valid'
    init1.planBundle!.latestApproval = {
      id: 'appr-plan-valid',
      initiativeId: 'init-1',
      docPath: PLAN_BUNDLE_DOC_PATH,
      sha256: '5'.repeat(64),
      approver: 'me',
      approvedAt: 1797582000000,
    }
    // Pre-spawn state: NO host_initiative_deliverables rows exist yet!
    init1.deliverables = []
    init1.gates = []
    state.spawnBaseDriftConflict = true

    const actualBaseCommit = 'ab12cd34ef567890ab12cd34ef567890ab12cd34'
    const preview = state.planPreviews!['org__demo::init-1']
    preview.preflight.worktree = {
      isGitRepo: true,
      clean: true,
      code: 'OK',
      dirtyFiles: [],
      ignoredInitiativeFiles: [],
      unpushedCommits: 0,
      upstreamRef: 'origin/master',
      message: null,
    }
    preview.preflight.baseDriftByDeliverable['D-001'] = {
      state: 'conflicting_drift',
      plannedBaseCommit: '1111111111111111111111111111111111111111',
      actualBaseCommit,
      baseBranch: 'master',
      changedFiles: ['src/schema/index.ts'],
      conflictingFiles: ['src/schema/index.ts'],
      summary: 'Remote base touched src/schema/index.ts',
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
    fireEvent.click(await screen.findByTestId('open-spawn-btn'))
    await screen.findByTestId('spawn-modal')

    // 1. Pre-spawn conflict banner appears for Wave-1 D-001
    expect(await screen.findByTestId('spawn-base-drift-alert')).toHaveTextContent('src/schema/index.ts')

    // 2. Test pre-spawn retry_unlock: refreshes GET /plan-preview and NEVER calls /deliverable-recover
    const previewCountBeforeRetry = harness.calls.filter(
      (c) => c.method === 'GET' && c.url.endsWith('/plan-preview'),
    ).length
    fireEvent.click(screen.getByTestId('spawn-resolve-drift-D-001'))
    await screen.findByTestId('recovery-modal')
    fireEvent.click(screen.getByTestId('recovery-option-retry_unlock').querySelector('input')!)
    fireEvent.click(screen.getByTestId('recovery-confirm-btn'))
    await waitFor(() => {
      const previewCalls = harness.calls.filter(
        (c) => c.method === 'GET' && c.url.endsWith('/plan-preview'),
      )
      expect(previewCalls.length).toBeGreaterThan(previewCountBeforeRetry)
    })
    expect(harness.calls.some((c) => c.url.endsWith('/deliverable-recover'))).toBe(false)
    await screen.findByTestId('spawn-modal')

    // 3. Test pre-spawn reopen_design: closes modal, focuses Design composer, NEVER calls /deliverable-recover
    fireEvent.click(screen.getByTestId('spawn-resolve-drift-D-001'))
    await screen.findByTestId('recovery-modal')
    fireEvent.click(screen.getByTestId('recovery-option-reopen_design').querySelector('input')!)
    fireEvent.click(screen.getByTestId('recovery-confirm-btn'))
    await waitFor(() => {
      expect(screen.queryByTestId('recovery-modal')).toBeNull()
      expect(screen.queryByTestId('spawn-modal')).toBeNull()
    })
    await waitFor(() => {
      expect(screen.getByTestId('composer-initiative-strip')).toBeInTheDocument()
      expect(document.activeElement).toBe(screen.getByTestId('composer-input'))
    })
    expect(harness.calls.some((c) => c.url.endsWith('/deliverable-recover'))).toBe(false)

    // 4. Re-open spawn modal, submit waive_base_drift -> MUST call POST /waive (kind='base_drift', target='D-001:<sha>'),
    //    refresh plan-preview, reopen spawn modal with waived banner, and allow POST /spawn to succeed!
    fireEvent.click(screen.getByTestId('open-spawn-btn'))
    await screen.findByTestId('spawn-base-drift-alert')
    fireEvent.click(screen.getByTestId('spawn-resolve-drift-D-001'))
    await screen.findByTestId('recovery-modal')

    const previewCountBeforeWaive = harness.calls.filter(
      (c) => c.method === 'GET' && c.url.endsWith('/plan-preview'),
    ).length
    fireEvent.change(screen.getByTestId('recovery-reason-input'), {
      target: { value: '发起人确认远端 schema 改动兼容，显式豁免后派单' },
    })
    fireEvent.click(screen.getByTestId('recovery-confirm-btn'))

    await waitFor(() => {
      const waiveCall = harness.calls.find(
        (c) => c.method === 'POST' && c.url.endsWith('/initiatives/init-1/waive'),
      )
      expect(waiveCall).toBeDefined()
      expect(waiveCall?.body?.kind).toBe('base_drift')
      expect(waiveCall?.body?.target).toBe(`D-001:${actualBaseCommit}`)
      expect(waiveCall?.body?.reason).toBe('发起人确认远端 schema 改动兼容，显式豁免后派单')
    })

    // Strictly ZERO calls to /deliverable-recover for unpersisted pre-spawn deliverable
    expect(harness.calls.some((c) => c.url.endsWith('/deliverable-recover'))).toBe(false)

    // plan-preview refreshed & spawn modal reopened showing waived info instead of blocking conflict alert
    await waitFor(() => {
      const previewCalls = harness.calls.filter(
        (c) => c.method === 'GET' && c.url.endsWith('/plan-preview'),
      )
      expect(previewCalls.length).toBeGreaterThan(previewCountBeforeWaive)
    })
    await screen.findByTestId('spawn-modal')
    expect(await screen.findByTestId('spawn-base-drift-waived-info')).toHaveTextContent('D-001')
    expect(screen.queryByTestId('spawn-base-drift-alert')).toBeNull()

    // Proceed to spawn -> succeeds cleanly!
    fireEvent.click(screen.getByTestId('spawn-confirm-btn'))
    await waitFor(() => {
      const spawnCall = harness.calls.find(
        (c) => c.method === 'POST' && c.url.endsWith('/initiatives/init-1/spawn'),
      )
      expect(spawnCall).toBeDefined()
      expect(screen.queryByTestId('spawn-modal')).toBeNull()
    })
  })
})
