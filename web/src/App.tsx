import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActiveRunsBar } from './components/ActiveRunsBar.tsx'
import { Composer } from './components/Composer.tsx'
import { ControlPanel } from './components/ControlPanel.tsx'
import { ConversationStream } from './components/ConversationStream.tsx'
import { DiffPanel } from './components/DiffPanel.tsx'
import { DocumentsPanel } from './components/DocumentsPanel.tsx'
import {
  AddProjectModal,
  CommandPaletteModal,
  ConflictModal,
  DeliverableRecoveryModal,
  GrantModal,
  IntegrationBranchModal,
  RemoveProjectModal,
  RevisionActionModal,
  SpawnTicketsModal,
  SupersedeTicketModal,
  VerifyWaiverModal,
  WaiverModal,
} from './components/Modals.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { Topbar } from './components/Topbar.tsx'
import { TraceModal } from './components/TraceModal.tsx'
import { TracePanel } from './components/TracePanel.tsx'
import { type UseWorkbenchStoreOptions, useWorkbenchStore } from './state/useWorkbenchStore.ts'
import {
  DEFAULT_INSPECTOR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  loadAllRepoReviewDraftCounts,
  loadPanelWidths,
  MAX_SIDEBAR_WIDTH,
  MIN_CENTER_WIDTH,
  MIN_INSPECTOR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  savePanelWidths,
} from './utils/storage.ts'

export interface AppProps {
  storeOptions?: UseWorkbenchStoreOptions
}

export const App: React.FC<AppProps> = ({ storeOptions }) => {
  const store = useWorkbenchStore(storeOptions)

  const [panelWidths, setPanelWidths] = useState(() => loadPanelWidths())
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  )
  const [draggingPane, setDraggingPane] = useState<'sidebar' | 'inspector' | null>(null)
  const panelWidthsRef = useRef(panelWidths)
  panelWidthsRef.current = panelWidths

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const maxSidebarWidth = useMemo(() => {
    const reserved = MIN_CENTER_WIDTH + (store.inspectorOpen ? MIN_INSPECTOR_WIDTH : 0)
    return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, viewportWidth - reserved))
  }, [store.inspectorOpen, viewportWidth])

  const effectiveSidebarWidth = useMemo(
    () => Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxSidebarWidth, panelWidths.sidebarWidth)),
    [maxSidebarWidth, panelWidths.sidebarWidth],
  )

  const maxInspectorWidth = useMemo(() => {
    const reserved = MIN_CENTER_WIDTH + (store.sidebarOpen ? effectiveSidebarWidth : 0)
    return Math.max(MIN_INSPECTOR_WIDTH, viewportWidth - reserved)
  }, [effectiveSidebarWidth, store.sidebarOpen, viewportWidth])

  const effectiveInspectorWidth = useMemo(
    () => Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxInspectorWidth, panelWidths.inspectorWidth)),
    [maxInspectorWidth, panelWidths.inspectorWidth],
  )

  const startResize = useCallback(
    (pane: 'sidebar' | 'inspector', e: React.MouseEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      const startX = e.clientX
      const initialWidth =
        pane === 'sidebar' ? effectiveSidebarWidth : effectiveInspectorWidth
      const vw = typeof window !== 'undefined' ? window.innerWidth : viewportWidth
      setDraggingPane(pane)
      document.body.classList.add('resizing')

      const onMove = (ev: MouseEvent) => {
        if (pane === 'sidebar') {
          const maxW = Math.max(
            MIN_SIDEBAR_WIDTH,
            Math.min(
              MAX_SIDEBAR_WIDTH,
              vw - MIN_CENTER_WIDTH - (store.inspectorOpen ? MIN_INSPECTOR_WIDTH : 0),
            ),
          )
          const next = Math.max(
            MIN_SIDEBAR_WIDTH,
            Math.min(maxW, Math.round(initialWidth + (ev.clientX - startX))),
          )
          setPanelWidths((prev) => ({ ...prev, sidebarWidth: next }))
        } else {
          const curSide = store.sidebarOpen ? panelWidthsRef.current.sidebarWidth : 0
          const maxW = Math.max(MIN_INSPECTOR_WIDTH, vw - MIN_CENTER_WIDTH - curSide)
          const next = Math.max(
            MIN_INSPECTOR_WIDTH,
            Math.min(maxW, Math.round(initialWidth + (startX - ev.clientX))),
          )
          setPanelWidths((prev) => ({ ...prev, inspectorWidth: next }))
        }
      }

      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        document.body.classList.remove('resizing')
        setDraggingPane(null)
        savePanelWidths(panelWidthsRef.current)
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [effectiveInspectorWidth, effectiveSidebarWidth, store.inspectorOpen, store.sidebarOpen, viewportWidth],
  )

  const resetPaneWidth = useCallback((pane: 'sidebar' | 'inspector') => {
    setPanelWidths((prev) => {
      const next =
        pane === 'sidebar'
          ? { ...prev, sidebarWidth: DEFAULT_SIDEBAR_WIDTH }
          : { ...prev, inspectorWidth: DEFAULT_INSPECTOR_WIDTH }
      savePanelWidths(next)
      return next
    })
  }, [])

  const handleResizerKeyDown = useCallback(
    (pane: 'sidebar' | 'inspector', e: React.KeyboardEvent) => {
      if (e.key === 'Home' || e.key === 'Enter') {
        e.preventDefault()
        resetPaneWidth(pane)
        return
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      const step = e.shiftKey ? 48 : 24
      const delta = e.key === 'ArrowRight' ? step : -step
      setPanelWidths((prev) => {
        const next =
          pane === 'sidebar'
            ? {
                ...prev,
                sidebarWidth: Math.max(
                  MIN_SIDEBAR_WIDTH,
                  Math.min(maxSidebarWidth, prev.sidebarWidth + delta),
                ),
              }
            : {
                ...prev,
                inspectorWidth: Math.max(
                  MIN_INSPECTOR_WIDTH,
                  Math.min(maxInspectorWidth, prev.inspectorWidth - delta),
                ),
              }
        savePanelWidths(next)
        return next
      })
    },
    [maxInspectorWidth, maxSidebarWidth, resetPaneWidth],
  )

  const tickets = store.activeData.workbench?.tickets ?? []
  const initiatives = store.activeData.initiatives ?? []
  const pendingApprovalCount = initiatives.filter((i) => i.pendingApproval || i.stage === 'awaiting_approval').length
  const faults = store.activeData.workbench?.faults ?? []

  const stagedComments = useMemo(() => {
    if (!store.activeRepoKey || !store.activeTicket) return []
    return store.getStagedComments(store.activeRepoKey, store.activeTicket.id)
  }, [store])

  const reviewDraftCounts = useMemo(() => {
    if (!store.activeRepoKey) return {}
    const ids = tickets.map((t) => t.id)
    const fromStorage = loadAllRepoReviewDraftCounts(store.activeRepoKey, ids)
    for (const tid of ids) {
      const list = store.getStagedComments(store.activeRepoKey, tid)
      if (list.length > 0) fromStorage[tid] = list.length
      else delete fromStorage[tid]
    }
    return fromStorage
  }, [store, tickets])

  const reviewBusy = useMemo(() => {
    if (!store.activeRepoKey || !store.activeTicket) return undefined
    return store.reviewBusyByKey[`${store.activeRepoKey}::${store.activeTicket.id}`]
  }, [store.activeRepoKey, store.activeTicket, store.reviewBusyByKey])

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        store.setCmdOpen((prev) => !prev)
        return
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'r') {
        const attnTicket = tickets.find((t) => Boolean(t.question || t.attention))
        if (attnTicket) {
          e.preventDefault()
          store.startDirectedReply(attnTicket.id)
        }
        return
      }
      if (e.key === 'Escape') {
        if (store.cmdOpen) store.setCmdOpen(false)
        if (store.grantModal.open) store.closeGrantModal()
        if (store.conflictModal.open) store.closeConflictModal()
        if (store.spawnModal.open && !store.spawnModal.submitting) store.closeSpawnModal()
        if (store.waiverModal.open && !store.waiverModal.submitting) store.closeWaiverModal()
        if (store.recoveryModal.open && !store.recoveryModal.submitting) store.closeRecoveryModal()
        if (store.revisionModal.open && !store.revisionModal.submitting) store.closeRevisionModal()
        if (store.supersedeModal.open && !store.supersedeModal.submitting) store.closeSupersedeModal()
        if (store.integrationBranchModal.open && !store.integrationBranchModal.submitting)
          store.closeIntegrationBranchModal()
        if (store.verifyWaiverModal.open && !store.verifyWaiverModal.submitting)
          store.closeVerifyWaiverModal()
        if (store.addProjectModal.open && !store.addProjectModal.submitting) store.closeAddProjectModal()
        if (store.removeProjectModal.open && !store.removeProjectModal.submitting) store.closeRemoveProjectModal()
        if (store.traceModal.open) store.closeTraceModal()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store, tickets])

  const handleToggleSidebar = useCallback(() => {
    store.setSidebarOpen((prev) => !prev)
  }, [store])

  const handleToggleInspector = useCallback(() => {
    store.setInspectorOpen((prev) => !prev)
  }, [store])

  const handleRefreshChanges = useCallback(() => {
    if (store.activeRepo && store.activeTicket) {
      void store.fetchTicketChanges(store.activeRepo.repoKey, store.activeTicket.id)
    }
  }, [store])

  const handleAddComment = useCallback(
    (comment: Parameters<typeof store.addStagedComment>[2]) => {
      if (!store.activeRepoKey || !store.activeTicket) return
      store.addStagedComment(store.activeRepoKey, store.activeTicket.id, comment)
    },
    [store],
  )

  const handleUpdateComment = useCallback(
    (commentId: string, newText: string) => {
      if (!store.activeRepoKey || !store.activeTicket) return
      store.updateStagedComment(store.activeRepoKey, store.activeTicket.id, commentId, newText)
    },
    [store],
  )

  const handleDeleteComment = useCallback(
    (commentId: string) => {
      if (!store.activeRepoKey || !store.activeTicket) return
      store.deleteStagedComment(store.activeRepoKey, store.activeTicket.id, commentId)
    },
    [store],
  )

  if (store.booting) {
    return (
      <div className="app">
        <div style={{ margin: 'auto', display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-2)' }}>
          <span className="spin" />
          <span>正在连接 Local Web 工作台…</span>
        </div>
      </div>
    )
  }

  if (store.authError) {
    return (
      <div className="app">
        <div
          style={{
            margin: 'auto',
            maxWidth: 420,
            padding: 24,
            borderRadius: 10,
            border: '1px solid var(--line-strong)',
            background: 'var(--bg-side)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
          role="alert"
          data-testid="auth-error-screen"
        >
          <div style={{ fontWeight: 600, color: 'var(--red)' }}>工作台会话未就绪</div>
          <div style={{ fontSize: 13.5, color: 'var(--text-2)' }}>{store.authError}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="app">
      <Topbar
        activeRepo={store.activeRepo}
        streamState={store.streamState}
        reconnectAttempt={store.reconnectAttempt}
        sidebarOpen={store.sidebarOpen}
        inspectorOpen={store.inspectorOpen}
        theme={store.theme}
        onToggleSidebar={handleToggleSidebar}
        onToggleInspector={handleToggleInspector}
        onToggleTheme={store.toggleTheme}
        onOpenCmd={() => store.setCmdOpen(true)}
        onOpenGrant={() => void store.openGrantFlow()}
        onRestartRepo={(rk) => void store.restartRepo(rk)}
        repoActionBusy={Boolean(
          store.activeRepo && store.repoLifecycleBusyKey === store.activeRepo.repoKey,
        )}
      />

      <div
        className="body"
        style={
          {
            '--sidebar-w': `${effectiveSidebarWidth}px`,
            '--inspector-w': `${effectiveInspectorWidth}px`,
          } as React.CSSProperties
        }
        data-testid="workbench-body"
      >
        <Sidebar
          open={store.sidebarOpen}
          repos={store.repos}
          activeRepoKey={store.activeRepoKey}
          canUseInitiatives={store.canUseInitiatives}
          initiatives={initiatives}
          activeInitiativeId={store.activeInitiativeSummary?.id ?? null}
          tickets={tickets}
          activeTicketId={store.activeTicket?.id ?? null}
          activeTab={store.activeTab}
          faults={faults}
          configWarnings={store.configWarnings}
          configWarningsOpen={store.configWarningsOpen}
          canManageBindings={store.canManageBindings}
          manageDisabledReason={store.manageDisabledReason}
          reviewDraftCounts={reviewDraftCounts}
          onSelectRepo={(rk) => void store.selectRepo(rk)}
          onAddProject={() => void store.openAddProjectModal()}
          onRemoveProject={store.openRemoveProjectModal}
          onSelectInitiative={(id) => store.selectInitiative(id, true)}
          onSelectTicket={(tid) => store.selectTicket(tid, true)}
          canClearFaults={Boolean(store.activeRepo && !store.activeRepo.legacy)}
          onClearFault={(owner) => void store.clearFault(owner)}
          onToggleConfigWarnings={() => store.setConfigWarningsOpen((prev) => !prev)}
        />

        {store.sidebarOpen && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整左侧边栏宽度（双击恢复默认）"
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={maxSidebarWidth}
            aria-valuenow={effectiveSidebarWidth}
            tabIndex={0}
            title="拖动调整侧栏宽度 · 双击恢复默认"
            className={`pane-resizer ${draggingPane === 'sidebar' ? 'dragging' : ''}`}
            data-testid="resizer-sidebar"
            onMouseDown={(e) => startResize('sidebar', e)}
            onDoubleClick={() => resetPaneWidth('sidebar')}
            onKeyDown={(e) => handleResizerKeyDown('sidebar', e)}
          />
        )}

        <main className="center">
          <ActiveRunsBar
            activeRepo={store.activeRepo}
            canUseInitiatives={store.canUseInitiatives}
            activities={store.activeData.activities}
            debugTraces={store.activeData.debugTraces}
            tickets={tickets}
            initiatives={initiatives}
            onOpenInitiativeArtifact={(id) => store.selectInitiative(id, true)}
            onOpenMessageTrace={(traceId) => void store.openTraceInPanel(traceId)}
            onPauseTicket={(tid) => void store.pauseTicket(tid)}
          />

          <ConversationStream
            activeRepo={store.activeRepo}
            canUseInitiatives={store.canUseInitiatives}
            chatEvents={store.activeData.chatEvents}
            optimisticMessages={store.activeData.optimisticMessages}
            activities={store.activeData.activities}
            debugTraces={store.activeData.debugTraces}
            tickets={tickets}
            initiatives={initiatives}
            activating={Boolean(
              store.activeRepo && store.activatingRepoKey === store.activeRepo.repoKey,
            )}
            activationSteps={store.activationSteps}
            onActivateRepo={(rk) => void store.activateRepo(rk)}
            onAddProject={() => void store.openAddProjectModal()}
            canManageBindings={store.canManageBindings}
            manageDisabledReason={store.manageDisabledReason}
            onOpenTicketArtifact={(tid) => store.selectTicket(tid, true)}
            onOpenInitiativeArtifact={(id) => store.selectInitiative(id, true)}
            onOpenMessageTrace={(traceId) => void store.openTraceInPanel(traceId)}
            onStartDirected={store.startDirectedReply}
          />

          <Composer
            activeRepo={store.activeRepo}
            directedTarget={store.directedTarget}
            onCancelDirected={store.cancelDirectedReply}
            initiativeTarget={store.initiativeTarget}
            availableInitiative={
              store.activeInitiativeSummary
                ? {
                    id: store.activeInitiativeSummary.id,
                    slug: store.activeInitiativeSummary.slug,
                    title: store.activeInitiativeSummary.title,
                    archived: store.activeInitiativeSummary.stage === 'archived',
                  }
                : null
            }
            onSelectInitiativeTarget={store.targetInitiativeInComposer}
            onClearInitiativeTarget={store.clearInitiativeTarget}
            onSend={store.sendMessage}
          />
        </main>

        {store.inspectorOpen && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整右侧面板宽度（双击恢复默认）"
            aria-valuemin={MIN_INSPECTOR_WIDTH}
            aria-valuemax={maxInspectorWidth}
            aria-valuenow={effectiveInspectorWidth}
            tabIndex={0}
            title="拖动调整面板宽度 · 双击恢复默认"
            className={`pane-resizer ${draggingPane === 'inspector' ? 'dragging' : ''}`}
            data-testid="resizer-inspector"
            onMouseDown={(e) => startResize('inspector', e)}
            onDoubleClick={() => resetPaneWidth('inspector')}
            onKeyDown={(e) => handleResizerKeyDown('inspector', e)}
          />
        )}

        <aside
          className={`inspector ${store.inspectorOpen ? '' : 'collapsed'}`}
          aria-label="右侧工作面板"
          data-testid="inspector-panel"
        >
          <div className="insp-head">
            <div className="tabs">
              {store.canUseInitiatives && (
                <button
                  type="button"
                  className={`tab ${store.activeTab === 'doc' ? 'active' : ''}`}
                  onClick={() => store.setActiveTab('doc')}
                  data-testid="tab-doc"
                >
                  文档{' '}
                  {pendingApprovalCount > 0 ? (
                    <span className="count-pill accent">待批</span>
                  ) : (
                    <span className="count-pill">{initiatives.length}</span>
                  )}
                </button>
              )}
              <button
                type="button"
                className={`tab ${store.activeTab === 'diff' ? 'active' : ''}`}
                onClick={() => store.setActiveTab('diff')}
                data-testid="tab-diff"
              >
                Diff <span className="count-pill accent">{stagedComments.length}</span>
              </button>
              <button
                type="button"
                className={`tab ${store.activeTab === 'ctrl' ? 'active' : ''}`}
                onClick={() => store.setActiveTab('ctrl')}
                data-testid="tab-ctrl"
              >
                过程
              </button>
              {store.activeRepo && !store.activeRepo.legacy && (
                <button
                  type="button"
                  className={`tab ${store.activeTab === 'trace' ? 'active' : ''}`}
                  onClick={() => {
                    store.setActiveTab('trace')
                    if (store.activeData.debugTraces.length === 0) {
                      void store.openTraceInPanel()
                    }
                  }}
                  data-testid="tab-trace"
                >
                  Trace{' '}
                  {store.activeData.debugTraces.some((t) => t.status === 'running') ? (
                    <span className="count-pill accent">运行</span>
                  ) : store.activeData.debugTraces.length > 0 ? (
                    <span className="count-pill">{store.activeData.debugTraces.length}</span>
                  ) : null}
                </button>
              )}
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => store.setInspectorOpen(false)}
              aria-label="收起面板"
            >
              ✕
            </button>
          </div>

          <div className="insp-body">
            {store.activeTab === 'doc' ? (
              <DocumentsPanel
                activeRepo={store.activeRepo}
                canUseInitiatives={store.canUseInitiatives}
                canUseMvp1={store.canUseMvp1}
                canUseMvp2={store.canUseMvp2}
                initiativeSummary={store.activeInitiativeSummary}
                detail={store.activeInitiativeDetail}
                affectedRunningDeliverables={
                  store.activeInitiativeDetail
                    ? (store.activeData.affectedRunningByInit[
                        store.activeInitiativeDetail.initiative.id
                      ] ?? [])
                    : []
                }
                activeDocName={store.activeDocName}
                docLoading={store.docLoading}
                evalBusyByKey={store.evalBusyByKey}
                gateBusyByKey={store.gateBusyByKey}
                docGateAlertByKey={store.docGateAlertByKey}
                onSelectDoc={store.selectInitiativeDoc}
                onApproveDoc={store.approveInitiativeDoc}
                onOpenSpawnModal={store.openSpawnModalFromPlan}
                onArchiveInitiative={store.archiveInitiative}
                onSendFollowup={store.sendInitiativeFollowup}
                onOpenTicket={(tid) => store.selectTicket(tid, true)}
                onRunEval={store.runInitiativeEval}
                onOpenWaiverModal={store.openWaiverModal}
                onApproveGate={store.approveInitiativeGate}
                onOpenRecoveryModal={store.openRecoveryModal}
                onOpenCreateRevisionModal={store.openCreateRevisionModal}
                onOpenCancelRevisionModal={store.openCancelRevisionModal}
                onOpenSupersedeModal={store.openSupersedeModal}
                onOpenIntegrationBranchModal={store.openIntegrationBranchModal}
              />
            ) : store.activeTab === 'diff' ? (
              <DiffPanel
                activeRepo={store.activeRepo}
                canUseMvp2={store.canUseMvp2}
                ticket={store.activeTicket}
                changes={store.activeChanges}
                changesLoading={store.changesLoading}
                fileLoading={store.fileLoading}
                diffMode={store.diffMode}
                activeFilePath={store.activeFilePath}
                stagedComments={stagedComments}
                reviewBusy={reviewBusy}
                verifyStatus={store.activeTicketVerify}
                verifyLoading={store.verifyLoading}
                verifyBusy={Boolean(
                  store.activeTicket && store.verifyBusyByTicket[store.activeTicket.id],
                )}
                onToggleDiffMode={() =>
                  store.setDiffMode((m) => (m === 'unified' ? 'split' : 'unified'))
                }
                onSelectFile={store.selectDiffFile}
                onRefreshChanges={handleRefreshChanges}
                onAddComment={handleAddComment}
                onUpdateComment={handleUpdateComment}
                onDeleteComment={handleDeleteComment}
                onSubmitReview={() => void store.submitStagedReview()}
                onRefreshVerify={
                  store.activeRepo && store.activeTicket
                    ? () =>
                        void store.fetchTicketVerifyStatus(
                          store.activeRepo!.repoKey,
                          store.activeTicket!.id,
                        )
                    : undefined
                }
                onTriggerVerify={(tid) => void store.triggerTicketVerify(tid)}
                onOpenVerifyWaiver={store.openVerifyWaiverModal}
                onOpenCreateRevisionFromDrift={(opts) => {
                  store.selectInitiative(opts.initiativeId, true)
                  store.openCreateRevisionModal({
                    initiativeId: opts.initiativeId,
                    slug: opts.slug,
                    defaultDraftStage: 'spec',
                    defaultReason: opts.reason,
                  })
                }}
                onOpenTicket={(tid) => store.selectTicket(tid, true)}
              />
            ) : store.activeTab === 'trace' ? (
              <TracePanel
                activeRepo={store.activeRepo}
                workbench={store.activeData.workbench}
                usageByRole={store.activeData.usageByRole}
                latencyByRole={store.activeData.latencyByRole}
                activeInitiativeDetail={store.activeInitiativeDetail}
                traceByKey={store.activeData.traceByKey}
                traces={store.activeData.debugTraces}
                selectedId={store.activeTraceId}
                detail={store.activeTraceDetail}
                loadingList={store.traceListLoading}
                loadingDetail={store.traceDetailLoading}
                error={store.traceError}
                viewMode={store.traceViewMode}
                onViewModeChange={store.setTraceViewMode}
                onSelectTrace={store.selectTrace}
                onRefresh={store.refreshTraces}
                onExpandFullscreen={() =>
                  void store.openTraceFullscreen(store.activeTraceId ?? undefined)
                }
                onOpenInitiative={(id) => store.selectInitiative(id, true)}
                onOpenTicket={(tid) => store.selectTicket(tid, true)}
                onLoadInitiativeTrace={(initId) => store.loadTrace({ initiative: initId })}
              />
            ) : (
              <ControlPanel
                activeRepo={store.activeRepo}
                workbench={store.activeData.workbench}
                ticket={store.activeTicket}
                activities={store.activeData.activities}
                activityDetails={store.activeData.activityDetails}
                debugTraces={store.activeData.debugTraces}
                debugTraceDetails={store.activeData.debugTraceDetails}
                usageByRole={store.activeData.usageByRole}
                latencyByRole={store.activeData.latencyByRole}
                canUseInitiatives={store.canUseInitiatives}
                canUseMvp1={store.canUseMvp1}
                canUseMvp2={store.canUseMvp2}
                traceByKey={store.activeData.traceByKey}
                onPause={(tid) => void store.pauseTicket(tid)}
                onResume={(tid) => void store.resumeTicket(tid)}
                onRetry={(tid) => void store.retryTicket(tid)}
                onClearExcerpts={(tid) => void store.clearExcerpts(tid)}
                onTrackPr={(tid, pr) => void store.trackPr(tid, pr)}
                onSetRoleModel={(role, model) => void store.setRoleModel(role, model)}
                onLoadActivityDetail={store.loadActivityDetail}
                onStartDirected={store.startDirectedReply}
                onOpenInitiative={(id) => store.selectInitiative(id, true)}
                onOpenTicket={(tid) => store.selectTicket(tid, true)}
                onLoadTrace={store.loadTrace}
                repoActionBusy={Boolean(
                  store.activeRepo && store.repoLifecycleBusyKey === store.activeRepo.repoKey,
                )}
                onRestartRepo={(rk) => void store.restartRepo(rk)}
                onStopRepo={(rk) => void store.stopRepo(rk)}
              />
            )}
          </div>
        </aside>
      </div>

      <GrantModal
        modal={store.grantModal}
        onClose={store.closeGrantModal}
        onConfirm={() => void store.confirmGrantAction()}
      />

      <ConflictModal
        modal={store.conflictModal}
        onClose={store.closeConflictModal}
        onRefresh={() => void store.refreshAfterConflict()}
        onForceSubmit={() => void store.forceSubmitAfterConflict()}
        onConfirmPausedSave={() => void store.confirmPausedReviewSubmit()}
      />

      <SpawnTicketsModal
        modal={store.spawnModal}
        onClose={store.closeSpawnModal}
        onConfirm={(submission) => void store.confirmSpawnTickets(submission)}
        onRefreshPreview={() => void store.refreshSpawnPreview()}
        onResolveBaseDrift={(deliverable, baseDrift) => {
          const spawnReturnContext = {
            initiativeTitle: store.spawnModal.initiativeTitle,
            approvalId: store.spawnModal.approvalId,
            docSha256: store.spawnModal.docSha256,
          }
          const initiativeId = store.spawnModal.initiativeId
          const slug = store.spawnModal.slug
          store.closeSpawnModal()
          store.openRecoveryModal({
            initiativeId,
            slug,
            deliverable,
            baseDrift,
            preSpawn: true,
            spawnReturnContext,
          })
        }}
      />

      <WaiverModal
        modal={store.waiverModal}
        onClose={store.closeWaiverModal}
        onSubmit={(input) => void store.submitWaiver(input)}
      />

      <DeliverableRecoveryModal
        modal={store.recoveryModal}
        onClose={store.closeRecoveryModal}
        onSubmit={(input) => void store.submitDeliverableRecovery(input)}
      />

      <RevisionActionModal
        modal={store.revisionModal}
        onClose={store.closeRevisionModal}
        onSubmit={(input) => void store.submitRevisionAction(input)}
      />

      <SupersedeTicketModal
        modal={store.supersedeModal}
        onClose={store.closeSupersedeModal}
        onConfirm={(input) => void store.confirmSupersedeTicket(input)}
      />

      <IntegrationBranchModal
        modal={store.integrationBranchModal}
        onClose={store.closeIntegrationBranchModal}
        onConfirm={(input) => void store.confirmIntegrationBranch(input)}
      />

      <VerifyWaiverModal
        modal={store.verifyWaiverModal}
        onClose={store.closeVerifyWaiverModal}
        onConfirm={(reason) => void store.confirmWaiveTicketVerify(reason)}
      />

      <AddProjectModal
        modal={store.addProjectModal}
        onClose={store.closeAddProjectModal}
        onPickDir={store.pickProjectDirectory}
        onProbeDir={store.probeProjectDir}
        onSubmit={(payload, activateNow) => void store.submitAddProject(payload, activateNow)}
      />

      <RemoveProjectModal
        modal={store.removeProjectModal}
        onClose={store.closeRemoveProjectModal}
        onConfirm={() => void store.confirmRemoveProject()}
      />

      <TraceModal
        modal={store.traceModal}
        onClose={store.closeTraceModal}
        onRefresh={store.refreshTraces}
        onSelectTrace={store.selectTrace}
        onOpenInitiative={(id) => store.selectInitiative(id, true)}
        onOpenTicket={(tid) => store.selectTicket(tid, true)}
      />

      <CommandPaletteModal
        open={store.cmdOpen}
        repos={store.repos}
        activeRepoKey={store.activeRepoKey}
        canManageBindings={store.canManageBindings}
        canUseInitiatives={store.canUseInitiatives}
        onClose={() => store.setCmdOpen(false)}
        onSelectRepo={(rk) => void store.selectRepo(rk)}
        onAddProject={() => void store.openAddProjectModal()}
        onRemoveProject={store.openRemoveProjectModal}
        onSwitchTab={(tab) => {
          store.setActiveTab(tab)
          store.setInspectorOpen(true)
        }}
        onOpenTrace={
          store.activeRepo && !store.activeRepo.legacy && store.activeRepo.state !== 'stopped'
            ? () => void store.openTraceInPanel()
            : undefined
        }
        onRestartActiveRepo={
          store.activeRepo
            ? () => void store.restartRepo(store.activeRepo!.repoKey)
            : undefined
        }
        onStopActiveRepo={
          store.activeRepo &&
          (store.activeRepo.state === 'connected' ||
            store.activeRepo.state === 'legacy' ||
            store.activeRepo.state === 'error')
            ? () => void store.stopRepo(store.activeRepo!.repoKey)
            : undefined
        }
        onToggleTheme={store.toggleTheme}
        onOpenGrant={() => void store.openGrantFlow()}
      />

      <div className="toast-wrap" aria-live="polite">
        {store.toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.message}
          </div>
        ))}
      </div>
    </div>
  )
}
