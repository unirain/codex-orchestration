import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  clearLaunchTokenFromUrl,
  extractLaunchTokenFromLocation,
  WorkbenchApiClient,
} from '../api/client.ts'
import { type EventSourceFactory, WorkbenchSSEClient } from '../api/sse.ts'
import type { TraceModalState } from '../components/TraceModal.tsx'
import {
  PLAN_BUNDLE_DOC_PATH,
  type ActiveInitiativeSummary,
  type ActivityDetailEntry,
  type ActivitySummary,
  type AddRepoPayload,
  type ChatEvent,
  type ConfigWarning,
  type DebugTraceDetail,
  type DebugTraceSummary,
  type GrantCheckResponse,
  type InitiativeDetailResponse,
  type InitiativeListItem,
  type InitiativeSpawnTaskInput,
  type OptimisticMessage,
  type ProjectDefaults,
  type ProjectProbeResult,
  type ReposDiscoveryResponse,
  type RepoSummary,
  type ReviewConflict,
  type ReviewStrategy,
  type SSEActivityBatchPayload,
  type SSEChatEventsPayload,
  type SSEInitiativeUpdatePayload,
  type SSEInstanceResetPayload,
  type SSERepoStatePayload,
  type SSEWorkbenchUpdatePayload,
  type StagedReviewComment,
  type StreamConnectionState,
  type TicketChangesResponse,
  type TraceResponse,
  type WorkbenchView,
} from '../types.ts'
import { createStableId } from '../utils/id.ts'
import {
  loadReviewDrafts,
  loadTheme,
  saveInitiativeDraft,
  saveReviewDrafts,
  saveTheme,
  type ThemeMode,
} from '../utils/storage.ts'

export type InspectorTab = 'doc' | 'diff' | 'ctrl' | 'trace'
export type DiffViewMode = 'unified' | 'split'

export interface DirectedReplyTarget {
  repoKey: string
  ticketId: string
  questionId: string
  questionText: string
  defaultMode: 'continue' | 'save'
}

export interface ToastItem {
  id: string
  message: string
}

export interface GrantModalState {
  open: boolean
  mode: 'grant' | 'revoke'
  checking: boolean
  submitting: boolean
  repoKey: string
  repository: string
  githubAccount: string | null
  checkResult: GrantCheckResponse | null
  error: string | null
}

export interface ConflictModalState {
  open: boolean
  kind: 'base-tree-conflict' | 'paused-protect'
  repoKey: string
  repository: string
  ticketId: string
  conflict?: ReviewConflict
  pendingComments: StagedReviewComment[]
  requestedBaseTree?: string
}

export interface SpawnModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  initiativeTitle: string
  slug: string
  approvalId: string
  docSha256: string
  idempotencyId: string
  tasks: InitiativeSpawnTaskInput[]
  error: string | null
}

export interface AddProjectModalState {
  open: boolean
  loadingDefaults: boolean
  picking: boolean
  probing: boolean
  submitting: boolean
  defaults: ProjectDefaults | null
  probe: ProjectProbeResult | null
  error: string | null
}

export interface RemoveProjectModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  error: string | null
}

interface RepoRuntimeData {
  workbench: WorkbenchView | null
  chatEvents: ChatEvent[]
  activities: ActivitySummary[]
  activityDetails: Record<number, ActivityDetailEntry>
  optimisticMessages: OptimisticMessage[]
  changesByTicket: Record<string, TicketChangesResponse>
  initiatives: InitiativeListItem[]
  initiativeDetails: Record<string, InitiativeDetailResponse>
  traceByKey: Record<string, TraceResponse>
  debugTraces: DebugTraceSummary[]
  debugTraceDetails: Record<string, DebugTraceDetail>
  lastChatSeq: number
  lastActivitySeq: number
}

function emptyRepoData(): RepoRuntimeData {
  return {
    workbench: null,
    chatEvents: [],
    activities: [],
    activityDetails: {},
    optimisticMessages: [],
    changesByTicket: {},
    initiatives: [],
    initiativeDetails: {},
    traceByKey: {},
    debugTraces: [],
    debugTraceDetails: {},
    lastChatSeq: 0,
    lastActivitySeq: 0,
  }
}

export function hasInitiativesCapability(
  repo?: RepoSummary | null,
  workbench?: WorkbenchView | null,
): boolean {
  if (!repo) return false
  if (repo.legacy || workbench?.legacy) return false
  if (workbench?.capabilities?.initiatives !== undefined) {
    return Boolean(workbench.capabilities.initiatives)
  }
  return Boolean(repo.capabilities?.initiatives)
}

function activeSummariesToListItems(
  incoming: ActiveInitiativeSummary[],
  existing: InitiativeListItem[],
): InitiativeListItem[] {
  const existingMap = new Map(existing.map((it) => [it.id, it]))
  return incoming.map((a) => {
    const prev = existingMap.get(a.id)
    return {
      id: a.id,
      title: a.title,
      slug: a.slug,
      stage: a.stage,
      model: prev?.model ?? null,
      requestedModel: prev?.requestedModel ?? null,
      createdAt: prev?.createdAt ?? a.updatedAt,
      updatedAt: a.updatedAt,
      archivedAt: a.stage === 'archived' ? (prev?.archivedAt ?? a.updatedAt) : null,
      docCount: a.docCount ?? prev?.docCount ?? 0,
      running: a.running ?? prev?.running ?? false,
      pendingApproval: a.pendingApproval,
      ticketCount: a.ticketIds.length,
      ticketIds: a.ticketIds,
    }
  })
}

function mergeChatEvents(existing: ChatEvent[], incoming: ChatEvent[]): { items: ChatEvent[]; maxSeq: number } {
  if (incoming.length === 0) {
    return { items: existing, maxSeq: existing.at(-1)?.seq ?? 0 }
  }
  const bySeq = new Map<number, ChatEvent>()
  for (const ev of existing) bySeq.set(ev.seq, ev)
  for (const ev of incoming) bySeq.set(ev.seq, ev)
  const sorted = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
  return { items: sorted, maxSeq: sorted.at(-1)?.seq ?? 0 }
}

function mergeActivities(existing: ActivitySummary[], incoming: ActivitySummary[]): { items: ActivitySummary[]; maxSeq: number } {
  if (incoming.length === 0) {
    return { items: existing, maxSeq: existing.at(-1)?.seq ?? 0 }
  }
  const bySeq = new Map<number, ActivitySummary>()
  for (const item of existing) bySeq.set(item.seq, item)
  for (const item of incoming) {
    if (typeof item.replacesSeq === 'number') {
      bySeq.delete(item.replacesSeq)
    }
    bySeq.set(item.seq, item)
  }
  const allSorted = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)

  const perOwner = new Map<string, ActivitySummary[]>()
  for (const item of allSorted) {
    const list = perOwner.get(item.owner) ?? []
    list.push(item)
    if (list.length > 50) list.shift()
    perOwner.set(item.owner, list)
  }
  const bounded = Array.from(perOwner.values())
    .flat()
    .sort((a, b) => a.seq - b.seq)

  return { items: bounded, maxSeq: allSorted.at(-1)?.seq ?? 0 }
}

export interface UseWorkbenchStoreOptions {
  apiClient?: WorkbenchApiClient
  eventSourceFactory?: EventSourceFactory
  batchWindowMs?: number
}

export function useWorkbenchStore(options: UseWorkbenchStoreOptions = {}) {
  const api = useMemo(() => options.apiClient ?? new WorkbenchApiClient(), [options.apiClient])
  const batchWindowMs = options.batchWindowMs ?? 32

  const [booting, setBooting] = useState(true)
  const [authError, setAuthError] = useState<string | null>(null)
  const [theme, setThemeState] = useState<ThemeMode>(() => loadTheme())
  const [repos, setRepos] = useState<RepoSummary[]>([])
  const [configWarnings, setConfigWarnings] = useState<ConfigWarning[]>([])
  const [canManageBindings, setCanManageBindings] = useState(true)
  const [manageDisabledReason, setManageDisabledReason] = useState<string | null>(null)
  const [activeRepoKey, setActiveRepoKey] = useState<string | null>(null)
  const [selectedTicketByRepo, setSelectedTicketByRepo] = useState<Record<string, string | null>>({})
  const [selectedInitiativeByRepo, setSelectedInitiativeByRepo] = useState<Record<string, string | null>>({})
  const [repoData, setRepoData] = useState<Record<string, RepoRuntimeData>>({})
  const [activeTab, setActiveTab] = useState<InspectorTab>('diff')
  const [activeDocName, setActiveDocName] = useState<string>('plan.md')
  const [docLoading, setDocLoading] = useState(false)
  const [diffMode, setDiffMode] = useState<DiffViewMode>('unified')
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [changesLoading, setChangesLoading] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 1060 : true,
  )
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 1060 : true,
  )
  const [streamState, setStreamState] = useState<StreamConnectionState>('connecting')
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [activatingRepoKey, setActivatingRepoKey] = useState<string | null>(null)
  const [repoLifecycleBusyKey, setRepoLifecycleBusyKey] = useState<string | null>(null)
  const [activationSteps, setActivationSteps] = useState<string[]>([])
  const [directedTarget, setDirectedTarget] = useState<DirectedReplyTarget | null>(null)
  const [reviewDraftsByKey, setReviewDraftsByKey] = useState<Record<string, StagedReviewComment[]>>({})
  const [reviewBusyByKey, setReviewBusyByKey] = useState<Record<string, { idempotencyId: string; startedAt: number }>>({})
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [grantModal, setGrantModal] = useState<GrantModalState>({
    open: false,
    mode: 'grant',
    checking: false,
    submitting: false,
    repoKey: '',
    repository: '',
    githubAccount: null,
    checkResult: null,
    error: null,
  })
  const [conflictModal, setConflictModal] = useState<ConflictModalState>({
    open: false,
    kind: 'base-tree-conflict',
    repoKey: '',
    repository: '',
    ticketId: '',
    pendingComments: [],
  })
  const [spawnModal, setSpawnModal] = useState<SpawnModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    initiativeId: '',
    initiativeTitle: '',
    slug: '',
    approvalId: '',
    docSha256: '',
    idempotencyId: '',
    tasks: [],
    error: null,
  })
  const [addProjectModal, setAddProjectModal] = useState<AddProjectModalState>({
    open: false,
    loadingDefaults: false,
    picking: false,
    probing: false,
    submitting: false,
    defaults: null,
    probe: null,
    error: null,
  })
  const [removeProjectModal, setRemoveProjectModal] = useState<RemoveProjectModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    error: null,
  })
  const [selectedTraceByRepo, setSelectedTraceByRepo] = useState<Record<string, string | null>>({})
  const [traceViewMode, setTraceViewMode] = useState<'list' | 'detail'>('list')
  const [traceListLoading, setTraceListLoading] = useState(false)
  const [traceDetailLoading, setTraceDetailLoading] = useState(false)
  const [traceError, setTraceError] = useState<string | null>(null)
  const [traceFullscreenOpen, setTraceFullscreenOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [configWarningsOpen, setConfigWarningsOpen] = useState(false)

  const sseRef = useRef<WorkbenchSSEClient | null>(null)
  const activeRepoKeyRef = useRef<string | null>(null)
  activeRepoKeyRef.current = activeRepoKey
  const reposRef = useRef<RepoSummary[]>([])
  reposRef.current = repos
  const activeTabRef = useRef<InspectorTab>(activeTab)
  activeTabRef.current = activeTab
  const traceFullscreenOpenRef = useRef<boolean>(traceFullscreenOpen)
  traceFullscreenOpenRef.current = traceFullscreenOpen
  const selectedTraceByRepoRef = useRef<Record<string, string | null>>(selectedTraceByRepo)
  selectedTraceByRepoRef.current = selectedTraceByRepo
  const traceRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTokensDigestRef = useRef<Record<string, string>>({})

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme
    }
  }, [theme])

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === 'light' ? 'dark' : 'light'
      saveTheme(next)
      return next
    })
  }, [])

  const pushToast = useCallback((message: string) => {
    const id = createStableId('toast')
    setToasts((prev) => [...prev.slice(-3), { id, message }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3200)
  }, [])

  const sseBufferRef = useRef<{
    reposSnapshot?: ReposDiscoveryResponse
    repoStates: SSERepoStatePayload[]
    workbenchUpdates: SSEWorkbenchUpdatePayload[]
    chatEvents: SSEChatEventsPayload[]
    activityBatches: SSEActivityBatchPayload[]
    initiativeUpdates: SSEInitiativeUpdatePayload[]
    instanceResets: SSEInstanceResetPayload[]
  }>({
    repoStates: [],
    workbenchUpdates: [],
    chatEvents: [],
    activityBatches: [],
    initiativeUpdates: [],
    instanceResets: [],
  })
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const loadRepoData = useCallback(
    async (repoSummary: RepoSummary, forceReload = false) => {
      if (repoSummary.state !== 'connected' && repoSummary.state !== 'legacy') {
        return
      }
      const key = repoSummary.repoKey
      try {
        const wb = await api.getWorkbench(key)
        const isLegacy = Boolean(wb.legacy || repoSummary.legacy || repoSummary.state === 'legacy')
        const canInitiatives = hasInitiativesCapability(repoSummary, wb)

        const [events, actRes, initRes, tracesRes] = await Promise.all([
          api.getChatEvents(key, 0).catch(() => [] as ChatEvent[]),
          !isLegacy && wb.capabilities?.activity !== false
            ? api.getActivity(key, { afterSeq: 0, limit: 200 }).catch(() => null)
            : Promise.resolve(null),
          canInitiatives ? api.listInitiatives(key).catch(() => null) : Promise.resolve(null),
          !isLegacy ? api.listDebugTraces(key, 50).catch(() => null) : Promise.resolve(null),
        ])

        const initiativesList: InitiativeListItem[] = initRes
          ? initRes.initiatives
          : Array.isArray(wb.activeInitiatives) && wb.activeInitiatives.length > 0
            ? activeSummariesToListItems(wb.activeInitiatives, [])
            : []

        setRepoData((prev) => {
          const cur = prev[key] ?? emptyRepoData()
          const mergedEvents = forceReload ? mergeChatEvents([], events) : mergeChatEvents(cur.chatEvents, events)
          const mergedActs = actRes
            ? forceReload
              ? mergeActivities([], actRes.items)
              : mergeActivities(cur.activities, actRes.items)
            : { items: cur.activities, maxSeq: cur.lastActivitySeq }

          const confirmedIds = new Set(mergedEvents.items.map((e) => e.id))
          const remainingOptimistic = cur.optimisticMessages.filter(
            (om) => !confirmedIds.has(om.clientId),
          )

          return {
            ...prev,
            [key]: {
              ...cur,
              workbench: wb,
              chatEvents: mergedEvents.items,
              lastChatSeq: Math.max(mergedEvents.maxSeq, wb.latestChatSeq ?? wb.latest ?? 0),
              activities: mergedActs.items,
              lastActivitySeq: Math.max(mergedActs.maxSeq, wb.latestActivitySeq ?? 0, actRes?.latestSeq ?? 0),
              optimisticMessages: remainingOptimistic,
              initiatives: canInitiatives
                ? initiativesList.length > 0 || initRes
                  ? initiativesList
                  : cur.initiatives
                : [],
              debugTraces: tracesRes ? (tracesRes.traces ?? []) : cur.debugTraces,
            },
          }
        })

        if (wb.tokens) {
          lastTokensDigestRef.current[key] = `${wb.tokens.main}:${wb.tokens.worker}:${wb.tokens.design}`
        }

        if (wb.tickets.length > 0) {
          setReviewDraftsByKey((prev) => {
            const next = { ...prev }
            for (const t of wb.tickets) {
              const dk = `${key}::${t.id}`
              if (!(dk in next)) {
                const loaded = loadReviewDrafts(key, t.id)
                if (loaded.length > 0) next[dk] = loaded
              }
            }
            return next
          })
        }

        setSelectedTicketByRepo((prev) => {
          if (prev[key] && wb.tickets.some((t) => t.id === prev[key])) return prev
          return { ...prev, [key]: wb.tickets[0]?.id ?? null }
        })

        if (canInitiatives) {
          setSelectedInitiativeByRepo((prev) => {
            if (prev[key] && initiativesList.some((i) => i.id === prev[key] || i.slug === prev[key])) {
              return prev
            }
            return { ...prev, [key]: initiativesList[0]?.id ?? null }
          })
        }

        sseRef.current?.updateCursors({
          afterSeq: Math.max(wb.latestActivitySeq ?? 0, actRes?.latestSeq ?? 0),
          afterChat: wb.latestChatSeq ?? wb.latest ?? 0,
        })
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setStreamState('unauthorized')
          setAuthError('会话已过期或未授权，请从命令行重新打开工作台。')
        }
      }
    },
    [api],
  )

  const flushSSEBuffer = useCallback(() => {
    flushTimerRef.current = null
    const buf = sseBufferRef.current
    const snapshot = buf.reposSnapshot
    const repoStates = buf.repoStates.splice(0)
    const wbUpdates = buf.workbenchUpdates.splice(0)
    const chatBatches = buf.chatEvents.splice(0)
    const actBatches = buf.activityBatches.splice(0)
    const initUpdates = buf.initiativeUpdates.splice(0)
    const resets = buf.instanceResets.splice(0)
    buf.reposSnapshot = undefined

    if (snapshot) {
      setRepos(snapshot.repos)
      reposRef.current = snapshot.repos
      setConfigWarnings(snapshot.configWarnings ?? [])
      if (snapshot.canManageBindings !== undefined) {
        setCanManageBindings(Boolean(snapshot.canManageBindings))
      }
      setManageDisabledReason(snapshot.manageDisabledReason ?? null)
      const currentKey = activeRepoKeyRef.current
      if (currentKey && !snapshot.repos.some((r) => r.repoKey === currentKey)) {
        const fallback = snapshot.repos[0]?.repoKey ?? null
        setActiveRepoKey(fallback)
      } else if (!currentKey && snapshot.repos.length > 0) {
        const first = snapshot.repos.find((r) => r.defaultSelected) ?? snapshot.repos[0]
        setActiveRepoKey(first.repoKey)
      }
    }

    if (repoStates.length > 0) {
      setRepos((prev) => {
        const next = [...prev]
        for (const rs of repoStates) {
          const idx = next.findIndex((r) => r.repoKey === rs.repoKey)
          if (idx >= 0) {
            next[idx] = {
              ...next[idx],
              state: rs.state,
              legacy: rs.legacy,
              legacyReason: rs.legacyReason,
              error: rs.error,
              lastError: rs.lastError,
              capabilities: rs.capabilities,
              instanceId: rs.instanceId,
              staleCode: Boolean(rs.staleCode),
            }
          }
        }
        return next
      })
    }

    if (
      wbUpdates.length > 0 ||
      chatBatches.length > 0 ||
      actBatches.length > 0 ||
      initUpdates.length > 0 ||
      resets.length > 0
    ) {
      setRepoData((prev) => {
        const next = { ...prev }
        const ensure = (rk: string) => {
          if (!next[rk]) next[rk] = emptyRepoData()
          else next[rk] = { ...next[rk] }
          return next[rk]
        }

        for (const reset of resets) {
          const d = ensure(reset.repoKey)
          d.activities = []
          d.activityDetails = {}
          d.lastActivitySeq = 0
        }

        for (const u of wbUpdates) {
          const d = ensure(u.repoKey)
          d.workbench = u.view
          if (typeof u.view.latestActivitySeq === 'number' && u.view.latestActivitySeq > d.lastActivitySeq) {
            d.lastActivitySeq = u.view.latestActivitySeq
          }
          const chatSeq = u.view.latestChatSeq ?? u.view.latest
          if (typeof chatSeq === 'number' && chatSeq > d.lastChatSeq) {
            d.lastChatSeq = chatSeq
          }
          if (Array.isArray(u.view.activeInitiatives) && u.view.activeInitiatives.length > 0) {
            d.initiatives = activeSummariesToListItems(u.view.activeInitiatives, d.initiatives)
          }
        }

        for (const iu of initUpdates) {
          const d = ensure(iu.repoKey)
          d.initiatives = activeSummariesToListItems(iu.initiatives, d.initiatives)
          if (d.workbench) {
            d.workbench = { ...d.workbench, activeInitiatives: iu.initiatives }
          }
        }

        for (const cb of chatBatches) {
          const d = ensure(cb.repoKey)
          const merged = mergeChatEvents(d.chatEvents, cb.items)
          d.chatEvents = merged.items
          d.lastChatSeq = Math.max(d.lastChatSeq, cb.latest, merged.maxSeq)
          const confirmedIds = new Set(merged.items.map((e) => e.id))
          if (d.optimisticMessages.length > 0) {
            d.optimisticMessages = d.optimisticMessages.filter((om) => !confirmedIds.has(om.clientId))
          }
        }

        for (const ab of actBatches) {
          const d = ensure(ab.repoKey)
          const merged = mergeActivities(d.activities, ab.items)
          d.activities = merged.items
          d.lastActivitySeq = Math.max(d.lastActivitySeq, ab.latestSeq, merged.maxSeq)
        }

        return next
      })
    }

    if (wbUpdates.length > 0 || initUpdates.length > 0) {
      setRepos((prev) =>
        prev.map((r) => {
          let upd: SSEWorkbenchUpdatePayload | undefined
          for (let i = wbUpdates.length - 1; i >= 0; i--) {
            if (wbUpdates[i].repoKey === r.repoKey) {
              upd = wbUpdates[i]
              break
            }
          }
          let initUpd: SSEInitiativeUpdatePayload | undefined
          for (let i = initUpdates.length - 1; i >= 0; i--) {
            if (initUpdates[i].repoKey === r.repoKey) {
              initUpd = initUpdates[i]
              break
            }
          }
          if (!upd && !initUpd) return r
          const v = upd?.view
          return {
            ...r,
            ...(v
              ? {
                  remoteWrites: v.remoteWrites,
                  githubAccount: v.githubAccount,
                  legacy: v.legacy,
                  legacyReason: v.legacyReason ?? r.legacyReason,
                  capabilities: v.capabilities ?? r.capabilities,
                  instanceId: v.instanceId,
                  runningTickets: v.tickets.filter((t) => t.status === 'running').length,
                  attentionCount: v.tickets.filter((t) => Boolean(t.question || t.attention)).length,
                  faultCount: v.faults.length,
                }
              : {}),
            ...(initUpd
              ? {
                  activeInitiatives: initUpd.initiatives.filter((i) => i.stage !== 'archived').length,
                }
              : v && Array.isArray(v.activeInitiatives)
                ? { activeInitiatives: v.activeInitiatives.length }
                : {}),
          }
        }),
      )
    }

    for (const reset of resets) {
      const target = reposRef.current.find((r) => r.repoKey === reset.repoKey)
      if (target && reset.repoKey === activeRepoKeyRef.current) {
        void loadRepoData({ ...target, instanceId: reset.instanceId }, true)
      }
    }

    // Refresh debug traces in background when new chat messages, completed turns, or token updates arrive
    const curKey = activeRepoKeyRef.current
    if (curKey) {
      const curRepo = reposRef.current.find((r) => r.repoKey === curKey)
      if (curRepo && !curRepo.legacy && curRepo.state === 'connected') {
        const hasNewChat = chatBatches.some((cb) => cb.repoKey === curKey && cb.items.length > 0)
        const hasTurnActivity = actBatches.some(
          (ab) =>
            ab.repoKey === curKey &&
            ab.items.some(
              (it) =>
                it.kind === 'lifecycle' &&
                (it.status === 'completed' || it.status === 'failed' || it.status === 'info'),
            ),
        )
        let tokensChanged = false
        for (const u of wbUpdates) {
          if (u.repoKey === curKey && u.view.tokens) {
            const dig = `${u.view.tokens.main}:${u.view.tokens.worker}:${u.view.tokens.design}`
            if (lastTokensDigestRef.current[curKey] !== dig) {
              lastTokensDigestRef.current[curKey] = dig
              tokensChanged = true
            }
          }
        }
        if (hasNewChat || hasTurnActivity || tokensChanged) {
          if (traceRefreshTimerRef.current !== null) clearTimeout(traceRefreshTimerRef.current)
          traceRefreshTimerRef.current = setTimeout(() => {
            traceRefreshTimerRef.current = null
            if (activeRepoKeyRef.current !== curKey) return
            void api
              .listDebugTraces(curKey, 50)
              .then((listRes) => {
                const traces = listRes.traces ?? []
                setRepoData((prev) => {
                  const cur = prev[curKey] ?? emptyRepoData()
                  return {
                    ...prev,
                    [curKey]: { ...cur, debugTraces: traces },
                  }
                })
                const selectedId = selectedTraceByRepoRef.current[curKey]
                if (
                  selectedId &&
                  (activeTabRef.current === 'trace' || traceFullscreenOpenRef.current)
                ) {
                  void api
                    .getDebugTrace(curKey, selectedId)
                    .then((detail) => {
                      setRepoData((prev) => {
                        const cur = prev[curKey] ?? emptyRepoData()
                        return {
                          ...prev,
                          [curKey]: {
                            ...cur,
                            debugTraceDetails: {
                              ...cur.debugTraceDetails,
                              [detail.summary.id]: detail,
                              [selectedId]: detail,
                            },
                          },
                        }
                      })
                    })
                    .catch(() => {
                      /* ignore background detail refresh error */
                    })
                }
              })
              .catch(() => {
                /* ignore background trace list refresh error */
              })
          }, 300)
        }
      }
    }
  }, [api, loadRepoData])

  const scheduleSSEFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = setTimeout(flushSSEBuffer, batchWindowMs)
  }, [batchWindowMs, flushSSEBuffer])

  useEffect(() => {
    let cancelled = false

    const sse = new WorkbenchSSEClient(
      {
        onOpen: () => {
          if (cancelled) return
          setStreamState('connected')
          setReconnectAttempt(0)
        },
        onReconnecting: (attempt) => {
          if (cancelled) return
          setStreamState('reconnecting')
          setReconnectAttempt(attempt)
        },
        onReposSnapshot: (payload) => {
          sseBufferRef.current.reposSnapshot = payload
          scheduleSSEFlush()
        },
        onRepoState: (payload) => {
          sseBufferRef.current.repoStates.push(payload)
          scheduleSSEFlush()
        },
        onWorkbenchUpdate: (payload) => {
          sseBufferRef.current.workbenchUpdates.push(payload)
          scheduleSSEFlush()
        },
        onChatEvents: (payload) => {
          sseBufferRef.current.chatEvents.push(payload)
          scheduleSSEFlush()
        },
        onActivityBatch: (payload) => {
          sseBufferRef.current.activityBatches.push(payload)
          scheduleSSEFlush()
        },
        onInitiativeUpdate: (payload) => {
          sseBufferRef.current.initiativeUpdates.push(payload)
          scheduleSSEFlush()
        },
        onInstanceReset: (payload) => {
          sseBufferRef.current.instanceResets.push(payload)
          scheduleSSEFlush()
        },
      },
      options.eventSourceFactory,
    )
    sseRef.current = sse

    async function bootstrap() {
      try {
        const launchToken = extractLaunchTokenFromLocation()
        if (launchToken) {
          await api.exchangeToken(launchToken)
          clearLaunchTokenFromUrl()
        } else if (!api.getCsrfToken()) {
          await api.fetchSession()
        }

        const discovery = await api.listRepos()
        if (cancelled) return
        setRepos(discovery.repos)
        reposRef.current = discovery.repos
        setConfigWarnings(discovery.configWarnings ?? [])
        if (discovery.canManageBindings !== undefined) {
          setCanManageBindings(Boolean(discovery.canManageBindings))
        }
        setManageDisabledReason(discovery.manageDisabledReason ?? null)

        const initial =
          discovery.repos.find((r) => r.defaultSelected) ?? discovery.repos[0] ?? null
        const initialKey = initial?.repoKey ?? null
        setActiveRepoKey(initialKey)

        if (initial && (initial.state === 'connected' || initial.state === 'legacy')) {
          await loadRepoData(initial)
        }

        if (!cancelled) {
          sse.connect({ repoKey: initialKey, afterSeq: 0, afterChat: 0 })
        }
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && err.status === 401) {
          setStreamState('unauthorized')
          setAuthError(
            err.code === 'INVALID_TOKEN'
              ? '一次性启动令牌无效或已过期，请从终端重新启动工作台。'
              : '未登录或会话已过期，请使用终端启动链接打开工作台。',
          )
        } else {
          setAuthError(err instanceof Error ? err.message : '工作台初始化失败')
        }
      } finally {
        if (!cancelled) setBooting(false)
      }
    }

    void bootstrap()

    return () => {
      cancelled = true
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      if (traceRefreshTimerRef.current !== null) {
        clearTimeout(traceRefreshTimerRef.current)
        traceRefreshTimerRef.current = null
      }
      sse.close()
    }
  }, [api, loadRepoData, options.eventSourceFactory, scheduleSSEFlush])

  const activeRepo = useMemo(
    () => repos.find((r) => r.repoKey === activeRepoKey) ?? null,
    [repos, activeRepoKey],
  )

  const activeData = useMemo(
    () => (activeRepoKey ? repoData[activeRepoKey] ?? emptyRepoData() : emptyRepoData()),
    [activeRepoKey, repoData],
  )

  const canUseInitiatives = useMemo(
    () => hasInitiativesCapability(activeRepo, activeData.workbench),
    [activeRepo, activeData.workbench],
  )

  const selectedTicketId = activeRepoKey ? selectedTicketByRepo[activeRepoKey] ?? null : null
  const selectedInitiativeId = activeRepoKey ? selectedInitiativeByRepo[activeRepoKey] ?? null : null

  const activeTicket = useMemo(() => {
    const list = activeData.workbench?.tickets ?? []
    if (list.length === 0) return null
    return list.find((t) => t.id === selectedTicketId) ?? list[0]
  }, [activeData.workbench, selectedTicketId])

  const activeInitiativeSummary = useMemo(() => {
    const list = activeData.initiatives ?? []
    if (list.length === 0) return null
    return (
      list.find((i) => i.id === selectedInitiativeId || i.slug === selectedInitiativeId) ?? list[0]
    )
  }, [activeData.initiatives, selectedInitiativeId])

  const activeInitiativeDetail: InitiativeDetailResponse | null = useMemo(() => {
    if (!activeInitiativeSummary) return null
    return (
      activeData.initiativeDetails[activeInitiativeSummary.id] ??
      activeData.initiativeDetails[activeInitiativeSummary.slug] ??
      null
    )
  }, [activeData.initiativeDetails, activeInitiativeSummary])

  const activeChanges: TicketChangesResponse | null = useMemo(() => {
    if (!activeTicket) return null
    return activeData.changesByTicket[activeTicket.id] ?? null
  }, [activeData.changesByTicket, activeTicket])

  const fetchInitiativeDetail = useCallback(
    async (repoKey: string, initiativeIdOrSlug: string, showSkeleton = false) => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!hasInitiativesCapability(targetRepo, repoData[repoKey]?.workbench)) return null
      if (showSkeleton) setDocLoading(true)
      try {
        const detail = await api.getInitiative(repoKey, initiativeIdOrSlug)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              initiativeDetails: {
                ...cur.initiativeDetails,
                [detail.initiative.id]: detail,
                [detail.initiative.slug]: detail,
              },
            },
          }
        })
        if (detail.docs.length > 0) {
          setActiveDocName((prevDoc) => {
            if (detail.docs.some((d) => d.filename === prevDoc)) return prevDoc
            const plan = detail.docs.find((d) => d.filename === 'plan.md')
            return plan ? plan.filename : detail.docs[0].filename
          })
        }
        return detail
      } catch (err) {
        if (err instanceof ApiError && err.code !== 'LEGACY_HOST') {
          pushToast(`读取主题文档失败：${err.message}`)
        }
        return null
      } finally {
        setDocLoading(false)
      }
    },
    [api, pushToast, repoData],
  )

  useEffect(() => {
    if (
      activeTab === 'doc' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      canUseInitiatives &&
      activeInitiativeSummary &&
      !activeData.initiativeDetails[activeInitiativeSummary.id]
    ) {
      void fetchInitiativeDetail(activeRepo.repoKey, activeInitiativeSummary.id, true)
    }
  }, [
    activeTab,
    activeRepo,
    canUseInitiatives,
    activeInitiativeSummary,
    activeData.initiativeDetails,
    fetchInitiativeDetail,
  ])

  const fetchTicketChanges = useCallback(
    async (repoKey: string, ticketId: string, path?: string, showFileSkeleton = false) => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!targetRepo || targetRepo.legacy || targetRepo.capabilities?.changes === false) return
      if (showFileSkeleton) setFileLoading(true)
      else setChangesLoading(true)
      try {
        const res = await api.getTicketChanges(repoKey, ticketId, path)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          const existing = cur.changesByTicket[ticketId]
          let mergedDiffs = res.diffs
          if (path && existing) {
            const others = existing.diffs.filter((d) => d.path !== path)
            mergedDiffs = [...others, ...res.diffs]
          }
          const nextChanges: TicketChangesResponse = {
            ...res,
            diffs: mergedDiffs,
          }
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              changesByTicket: {
                ...cur.changesByTicket,
                [ticketId]: nextChanges,
              },
            },
          }
        })
        if (!path && res.files.length > 0) {
          setActiveFilePath((prevPath) =>
            prevPath && res.files.some((f) => f.path === prevPath) ? prevPath : res.files[0].path,
          )
        }
      } catch (err) {
        if (err instanceof ApiError) {
          pushToast(`加载 Diff 失败：${err.message}`)
        }
      } finally {
        setFileLoading(false)
        setChangesLoading(false)
      }
    },
    [api, pushToast],
  )

  useEffect(() => {
    if (
      activeTab === 'diff' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      !activeRepo.legacy &&
      activeRepo.capabilities.changes &&
      activeTicket &&
      !activeData.changesByTicket[activeTicket.id]
    ) {
      void fetchTicketChanges(activeRepo.repoKey, activeTicket.id)
    }
  }, [activeTab, activeRepo, activeTicket, activeData.changesByTicket, fetchTicketChanges])

  const selectRepo = useCallback(
    async (repoKey: string) => {
      setActiveRepoKey(repoKey)
      setDirectedTarget(null)
      setActiveFilePath(null)
      setTraceFullscreenOpen(false)
      setTraceError(null)
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      const existingData = repoData[repoKey]
      if (target && !hasInitiativesCapability(target, existingData?.workbench) && activeTab === 'doc') {
        setActiveTab(target.legacy ? 'ctrl' : 'diff')
      } else if (target && (target.legacy || target.state === 'stopped') && activeTab === 'trace') {
        setActiveTab(target.legacy ? 'ctrl' : 'diff')
      }
      sseRef.current?.connect({
        repoKey,
        afterSeq: existingData?.lastActivitySeq ?? 0,
        afterChat: existingData?.lastChatSeq ?? 0,
      })
      if (target && (target.state === 'connected' || target.state === 'legacy')) {
        await loadRepoData(target)
      }
    },
    [activeTab, loadRepoData, repoData],
  )

  const selectTicket = useCallback(
    (ticketId: string, openDiffTab = true) => {
      if (!activeRepoKey) return
      setSelectedTicketByRepo((prev) => ({ ...prev, [activeRepoKey]: ticketId }))
      setActiveFilePath(null)
      if (openDiffTab) {
        setActiveTab(activeRepo?.legacy ? 'ctrl' : 'diff')
      }
      setInspectorOpen(true)
      if (activeRepo && !activeRepo.legacy && activeRepo.capabilities.changes) {
        void fetchTicketChanges(activeRepo.repoKey, ticketId)
      }
    },
    [activeRepo, activeRepoKey, fetchTicketChanges],
  )

  const selectInitiative = useCallback(
    (initiativeIdOrSlug: string, openDocTab = true, preferredDoc?: string) => {
      if (!activeRepoKey) return
      if (!canUseInitiatives) {
        pushToast('当前仓库处于兼容模式，不支持主题文档面板')
        return
      }
      const list = activeData.initiatives ?? []
      const found = list.find((i) => i.id === initiativeIdOrSlug || i.slug === initiativeIdOrSlug)
      const targetId = found?.id ?? initiativeIdOrSlug
      setSelectedInitiativeByRepo((prev) => ({ ...prev, [activeRepoKey]: targetId }))
      if (preferredDoc) setActiveDocName(preferredDoc)
      if (openDocTab) setActiveTab('doc')
      setInspectorOpen(true)
      const cached = activeData.initiativeDetails[targetId]
      if (!cached) {
        void fetchInitiativeDetail(activeRepoKey, targetId, true)
      } else {
        setDocLoading(true)
        setTimeout(() => setDocLoading(false), 100)
      }
    },
    [activeData.initiativeDetails, activeData.initiatives, activeRepoKey, canUseInitiatives, fetchInitiativeDetail, pushToast],
  )

  const selectInitiativeDoc = useCallback((filename: string) => {
    setActiveDocName(filename)
    setDocLoading(true)
    setTimeout(() => setDocLoading(false), 100)
  }, [])

  const selectDiffFile = useCallback(
    (filePath: string) => {
      setActiveFilePath(filePath)
      if (!activeRepo || !activeTicket || activeRepo.legacy || !activeRepo.capabilities.changes) return
      const existing = activeData.changesByTicket[activeTicket.id]
      const alreadyHasPatch = existing?.diffs.some((d) => d.path === filePath)
      if (!alreadyHasPatch) {
        void fetchTicketChanges(activeRepo.repoKey, activeTicket.id, filePath, true)
      } else {
        setFileLoading(true)
        setTimeout(() => setFileLoading(false), 120)
      }
    },
    [activeData.changesByTicket, activeRepo, activeTicket, fetchTicketChanges],
  )

  const activateRepo = useCallback(
    async (repoKey: string): Promise<RepoSummary | null> => {
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!target) return null
      setActivatingRepoKey(repoKey)
      setActivationSteps([
        '校验受信任配置绑定与文件权限',
        '按需拉起单库宿主后台并取得实例锁',
        '建立同源 /api/v1/stream 实时订阅',
      ])
      try {
        const res = await api.activateRepo(repoKey, target.repository)
        const activated = res.repo
        setRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? activated : r)))
        if (activated.state === 'connected' || activated.state === 'legacy') {
          await loadRepoData(activated, true)
          sseRef.current?.connect({
            repoKey,
            afterSeq: 0,
            afterChat: 0,
          })
        }
        pushToast(`${activated.repository} 后台已就绪`)
        return activated
      } catch (err) {
        const msg = err instanceof Error ? err.message : '拉起仓库后台失败'
        pushToast(msg)
        return null
      } finally {
        setActivatingRepoKey(null)
        setActivationSteps([])
      }
    },
    [api, loadRepoData, pushToast],
  )

  const stopRepo = useCallback(
    async (repoKey: string): Promise<RepoSummary | null> => {
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!target) return null
      setRepoLifecycleBusyKey(repoKey)
      try {
        const res = await api.stopRepo(repoKey, target.repository)
        const stopped = res.repo
        setRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? stopped : r)))
        setRepoData((prev) => {
          const cur = prev[repoKey]
          if (!cur) return prev
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              activities: [],
              activityDetails: {},
              lastActivitySeq: 0,
            },
          }
        })
        pushToast(`已停止 ${stopped.repository} 后台`)
        return stopped
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '停止仓库后台失败')
        return null
      } finally {
        setRepoLifecycleBusyKey((cur) => (cur === repoKey ? null : cur))
      }
    },
    [api, pushToast],
  )

  const restartRepo = useCallback(
    async (repoKey: string): Promise<RepoSummary | null> => {
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!target) return null
      setRepoLifecycleBusyKey(repoKey)
      try {
        const res = await api.restartRepo(repoKey, target.repository)
        const restarted = res.repo
        setRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? restarted : r)))
        if (restarted.state === 'connected' || restarted.state === 'legacy') {
          await loadRepoData(restarted, true)
          sseRef.current?.connect({
            repoKey,
            afterSeq: 0,
            afterChat: 0,
          })
        }
        pushToast(`${restarted.repository} 后台已重启`)
        return restarted
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '重启仓库后台失败')
        return null
      } finally {
        setRepoLifecycleBusyKey((cur) => (cur === repoKey ? null : cur))
      }
    },
    [api, loadRepoData, pushToast],
  )

  const sendMessage = useCallback(
    async (rawText: string, clearInput: () => void, modeOverride?: 'continue' | 'save') => {
      const text = rawText.trim()
      if (!text || !activeRepo) return

      let currentRepo = activeRepo
      if (currentRepo.state === 'stopped' || currentRepo.state === 'error') {
        const activated = await activateRepo(currentRepo.repoKey)
        if (!activated) return
        currentRepo = activated
      }

      const rk = currentRepo.repoKey
      const clientId = createStableId('msg')
      const isDirected = directedTarget && directedTarget.repoKey === rk

      clearInput()

      const optimistic: OptimisticMessage = {
        clientId,
        text: isDirected ? `【定向答复 ${directedTarget.ticketId}】${text}` : text,
        kind: isDirected ? 'answer' : 'user',
        ticketId: isDirected ? directedTarget.ticketId : undefined,
        status: 'sending',
        createdAt: Date.now(),
      }

      setRepoData((prev) => {
        const cur = prev[rk] ?? emptyRepoData()
        return {
          ...prev,
          [rk]: {
            ...cur,
            optimisticMessages: [...cur.optimisticMessages, optimistic],
          },
        }
      })

      try {
        if (isDirected) {
          const target = directedTarget
          setDirectedTarget(null)
          await api.answer(rk, {
            repository: currentRepo.repository,
            id: clientId,
            ticket: target.ticketId,
            question: target.questionId,
            text,
            mode: modeOverride ?? target.defaultMode,
          })
          pushToast(`已提交定向答复至 ${target.ticketId}`)
        } else {
          await api.say(rk, currentRepo.repository, clientId, text)
        }

        const curAfterSeq = repoData[rk]?.lastChatSeq ?? 0
        const latestEvents = await api.getChatEvents(rk, curAfterSeq).catch(() => [])
        if (latestEvents.length > 0) {
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            const merged = mergeChatEvents(cur.chatEvents, latestEvents)
            const confirmedIds = new Set(merged.items.map((e) => e.id))
            return {
              ...prev,
              [rk]: {
                ...cur,
                chatEvents: merged.items,
                lastChatSeq: Math.max(cur.lastChatSeq, merged.maxSeq),
                optimisticMessages: cur.optimisticMessages.filter((om) => !confirmedIds.has(om.clientId)),
              },
            }
          })
        } else {
          await loadRepoData(currentRepo)
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            return {
              ...prev,
              [rk]: {
                ...cur,
                optimisticMessages: cur.optimisticMessages.filter((om) => om.clientId !== clientId),
              },
            }
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '消息投递失败'
        setRepoData((prev) => {
          const cur = prev[rk] ?? emptyRepoData()
          return {
            ...prev,
            [rk]: {
              ...cur,
              optimisticMessages: cur.optimisticMessages.map((om) =>
                om.clientId === clientId ? { ...om, status: 'error', error: msg } : om,
              ),
            },
          }
        })
        pushToast(msg)
      }
    },
    [activateRepo, activeRepo, api, directedTarget, loadRepoData, pushToast, repoData],
  )

  const sendInitiativeFollowup = useCallback(
    async (initiativeId: string, rawText: string, clearInput: () => void) => {
      const text = rawText.trim()
      if (!text || !activeRepo || !canUseInitiatives) return
      const rk = activeRepo.repoKey
      const idempotencyId = createStableId('imsg')
      try {
        await api.sendInitiativeMessage(rk, initiativeId, {
          repository: activeRepo.repository,
          id: idempotencyId,
          text,
        })
        clearInput()
        saveInitiativeDraft(rk, initiativeId, '')
        pushToast('已发送至主题探索会话')
        await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '发送主题消息失败')
      }
    },
    [activeRepo, api, canUseInitiatives, fetchInitiativeDetail, loadRepoData, pushToast],
  )

  const approveInitiativeDoc = useCallback(
    async (initiativeId: string, docPath: string, sha256: string) => {
      if (!activeRepo || !canUseInitiatives) return
      const rk = activeRepo.repoKey
      try {
        const res = await api.approveInitiativeDoc(rk, initiativeId, {
          repository: activeRepo.repository,
          docPath,
          sha256,
        })
        const updatedDetail = await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
        const isPlanBundle = docPath === PLAN_BUNDLE_DOC_PATH
        pushToast(isPlanBundle ? '已批准规划包 (__plan_bundle__)' : `已批准 ${docPath}`)

        if (isPlanBundle) {
          const chainBlocked = updatedDetail ? updatedDetail.chainValid === false : false
          if (chainBlocked) {
            const upstream = [
              ...(updatedDetail?.staleDocs ?? []),
              ...(updatedDetail?.unapprovedDocs ?? []),
            ].filter((d) => d !== PLAN_BUNDLE_DOC_PATH)
            pushToast(
              upstream.length > 0
                ? `规划包已批准，但上游文档尚未就绪（${upstream.join(', ')}），暂不可派单`
                : '规划包已批准，但上游审批链未就绪，暂不可派单',
            )
            return
          }
          const proposed = res.proposedTickets ?? updatedDetail?.proposedTickets ?? []
          if (proposed.length > 0) {
            setSpawnModal({
              open: true,
              submitting: false,
              repoKey: rk,
              repository: activeRepo.repository,
              initiativeId,
              initiativeTitle: updatedDetail?.initiative.title ?? res.slug,
              slug: res.slug,
              approvalId: res.approval.id,
              docSha256: res.approval.sha256,
              idempotencyId: createStableId('spawn'),
              tasks: proposed.map((p) => ({
                title: p.title,
                scope: p.scope,
                selected: p.selected,
              })),
              error: null,
            })
          }
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === 'DOC_HASH_MISMATCH') {
          pushToast('文档已发生变更，请刷新核对最新内容后再批准')
          await fetchInitiativeDetail(rk, initiativeId)
        } else if (err instanceof ApiError && err.code === 'INVALID_PLAN_APPROVAL_TARGET') {
          pushToast('规划文档必须按聚合规划包 (__plan_bundle__) 统一批准')
          await fetchInitiativeDetail(rk, initiativeId)
        } else {
          pushToast(err instanceof Error ? err.message : '批准文档失败')
        }
      }
    },
    [activeRepo, api, canUseInitiatives, fetchInitiativeDetail, loadRepoData, pushToast],
  )

  const openSpawnModalFromPlan = useCallback(() => {
    if (!activeRepo || !activeInitiativeDetail) return
    const planDoc = activeInitiativeDetail.docs.find((d) => d.filename === 'plan.md')
    const bundle = activeInitiativeDetail.planBundle
    const bundleStatus = bundle?.approvalStatus ?? planDoc?.approvalStatus
    const bundleApproval =
      bundle?.latestApproval ??
      (planDoc?.latestApproval?.docPath === PLAN_BUNDLE_DOC_PATH ? planDoc.latestApproval : null)

    if (bundle?.requiresReapproval) {
      pushToast('检测到旧版单文件 plan.md 审批，请先按规划包 (__plan_bundle__) 一次性重新批准')
      return
    }
    if (!planDoc || bundleStatus !== 'valid' || !bundleApproval) {
      pushToast('规划包尚未批准或已过期，请先重新审阅并批准')
      return
    }
    if (activeInitiativeDetail.chainValid === false) {
      const blockers = [
        ...(activeInitiativeDetail.staleDocs ?? []),
        ...(activeInitiativeDetail.unapprovedDocs ?? []),
      ]
      pushToast(
        blockers.length > 0
          ? `上游审批链未就绪（${blockers.join(', ')}），请先批准或重批上游文档`
          : '上游审批链未就绪，请先检查所有上游文档审批状态',
      )
      return
    }
    const proposed = activeInitiativeDetail.proposedTickets ?? []
    setSpawnModal({
      open: true,
      submitting: false,
      repoKey: activeRepo.repoKey,
      repository: activeRepo.repository,
      initiativeId: activeInitiativeDetail.initiative.id,
      initiativeTitle: activeInitiativeDetail.initiative.title,
      slug: activeInitiativeDetail.initiative.slug,
      approvalId: bundleApproval.id,
      docSha256: bundleApproval.sha256,
      idempotencyId: createStableId('spawn'),
      tasks: proposed.map((p) => ({
        title: p.title,
        scope: p.scope,
        selected: p.selected,
      })),
      error: null,
    })
  }, [activeInitiativeDetail, activeRepo, pushToast])

  const closeSpawnModal = useCallback(() => {
    setSpawnModal((prev) => ({ ...prev, open: false, submitting: false, error: null }))
  }, [])

  const confirmSpawnTickets = useCallback(
    async (tasks: InitiativeSpawnTaskInput[]) => {
      if (!spawnModal.open || spawnModal.submitting) return
      const selectedCount = tasks.filter((t) => t.selected).length
      if (selectedCount === 0) {
        setSpawnModal((prev) => ({ ...prev, error: '请至少勾选 1 项待派生工单' }))
        return
      }
      setSpawnModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.spawnInitiativeTickets(spawnModal.repoKey, spawnModal.initiativeId, {
          repository: spawnModal.repository,
          id: spawnModal.idempotencyId,
          approvalId: spawnModal.approvalId,
          tasks,
        })
        setSpawnModal((prev) => ({ ...prev, open: false, submitting: false, error: null }))
        pushToast(`已派生 ${res.tickets.length} 张独立编码工单`)
        await fetchInitiativeDetail(spawnModal.repoKey, spawnModal.initiativeId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === spawnModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg =
          err instanceof ApiError && (err.code === 'APPROVAL_STALE' || err.code === 'APPROVAL_REQUIRED')
            ? `审批链未就绪或已失效（${err.code}）：${err.message}`
            : err instanceof Error
              ? err.message
              : '派生工单失败'
        setSpawnModal((prev) => ({ ...prev, submitting: false, error: msg }))
        if (err instanceof ApiError && (err.code === 'APPROVAL_STALE' || err.code === 'APPROVAL_REQUIRED')) {
          await fetchInitiativeDetail(spawnModal.repoKey, spawnModal.initiativeId)
        }
      }
    },
    [api, fetchInitiativeDetail, loadRepoData, pushToast, spawnModal],
  )

  const archiveInitiative = useCallback(
    async (initiativeId: string) => {
      if (!activeRepo || !canUseInitiatives) return
      const rk = activeRepo.repoKey
      try {
        await api.archiveInitiative(rk, initiativeId, activeRepo.repository)
        pushToast('已归档主题（运行中的编码工单不受影响）')
        await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '归档主题失败')
      }
    },
    [activeRepo, api, canUseInitiatives, fetchInitiativeDetail, loadRepoData, pushToast],
  )

  const loadTrace = useCallback(
    async (query: { trigger?: string; ticket?: string; initiative?: string }): Promise<TraceResponse | null> => {
      if (!activeRepo) return null
      const rk = activeRepo.repoKey
      const cacheKey = query.ticket
        ? `ticket:${query.ticket}`
        : query.initiative
          ? `init:${query.initiative}`
          : `trig:${query.trigger ?? ''}`
      try {
        const res = await api.trace(rk, query)
        setRepoData((prev) => {
          const cur = prev[rk] ?? emptyRepoData()
          return {
            ...prev,
            [rk]: {
              ...cur,
              traceByKey: {
                ...cur.traceByKey,
                [cacheKey]: res,
              },
            },
          }
        })
        return res
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '读取追溯信息失败')
        return null
      }
    },
    [activeRepo, api, pushToast],
  )

  const getStagedComments = useCallback(
    (repoKey: string, ticketId: string): StagedReviewComment[] => {
      const dk = `${repoKey}::${ticketId}`
      return reviewDraftsByKey[dk] ?? loadReviewDrafts(repoKey, ticketId)
    },
    [reviewDraftsByKey],
  )

  const addStagedComment = useCallback(
    (repoKey: string, ticketId: string, comment: Omit<StagedReviewComment, 'id'>) => {
      const dk = `${repoKey}::${ticketId}`
      setReviewDraftsByKey((prev) => {
        const existing = prev[dk] ?? loadReviewDrafts(repoKey, ticketId)
        const nextList: StagedReviewComment[] = [
          ...existing,
          { ...comment, id: createStableId('cmt') },
        ]
        saveReviewDrafts(repoKey, ticketId, nextList)
        return { ...prev, [dk]: nextList }
      })
      pushToast('批注已暂存（零模型调用）')
    },
    [pushToast],
  )

  const updateStagedComment = useCallback(
    (repoKey: string, ticketId: string, commentId: string, newText: string) => {
      const dk = `${repoKey}::${ticketId}`
      setReviewDraftsByKey((prev) => {
        const existing = prev[dk] ?? loadReviewDrafts(repoKey, ticketId)
        const nextList = existing.map((c) =>
          c.id === commentId ? { ...c, comment: newText } : c,
        )
        saveReviewDrafts(repoKey, ticketId, nextList)
        return { ...prev, [dk]: nextList }
      })
      pushToast('批注草稿已更新（零写请求）')
    },
    [pushToast],
  )

  const deleteStagedComment = useCallback(
    (repoKey: string, ticketId: string, commentId: string) => {
      const dk = `${repoKey}::${ticketId}`
      setReviewDraftsByKey((prev) => {
        const existing = prev[dk] ?? loadReviewDrafts(repoKey, ticketId)
        const nextList = existing.filter((c) => c.id !== commentId)
        saveReviewDrafts(repoKey, ticketId, nextList)
        return { ...prev, [dk]: nextList }
      })
    },
    [],
  )

  const executeReviewSubmit = useCallback(
    async (
      repoKey: string,
      repository: string,
      ticketId: string,
      comments: StagedReviewComment[],
      baseTree: string,
      strategy: ReviewStrategy,
      stableId?: string,
    ) => {
      const dk = `${repoKey}::${ticketId}`
      const idempotencyId = stableId ?? createStableId('rev')
      setReviewBusyByKey((prev) => ({
        ...prev,
        [dk]: { idempotencyId, startedAt: Date.now() },
      }))

      try {
        const res = await api.submitReview(repoKey, ticketId, {
          repository,
          id: idempotencyId,
          baseTree,
          strategy,
          comments: comments.map((c) => ({
            path: c.path,
            startLine: c.startLine,
            endLine: c.endLine,
            ...(c.excerpt ? { excerpt: c.excerpt } : {}),
            comment: c.comment,
          })),
        })

        if (res.kind === 'conflict') {
          setConflictModal({
            open: true,
            kind: 'base-tree-conflict',
            repoKey,
            repository,
            ticketId,
            conflict: res.conflict,
            pendingComments: comments,
            requestedBaseTree: baseTree,
          })
          return
        }

        saveReviewDrafts(repoKey, ticketId, [])
        setReviewDraftsByKey((prev) => ({ ...prev, [dk]: [] }))
        setConflictModal((prev) => (prev.open ? { ...prev, open: false } : prev))

        if (res.receipt.status === 'paused') {
          pushToast(`已保存 ${res.receipt.count} 条批注，工单 ${ticketId} 维持暂停状态`)
        } else {
          pushToast(`已提交 ${res.receipt.count} 条批注，Worker 已接收修改`)
        }

        await fetchTicketChanges(repoKey, ticketId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg = err instanceof Error ? err.message : '提交批注失败'
        pushToast(msg)
      } finally {
        setReviewBusyByKey((prev) => {
          const next = { ...prev }
          delete next[dk]
          return next
        })
      }
    },
    [api, fetchTicketChanges, loadRepoData, pushToast],
  )

  const submitStagedReview = useCallback(async () => {
    if (!activeRepo || !activeTicket || !activeChanges) return
    if (activeRepo.legacy || !activeRepo.capabilities.review) {
      pushToast('当前仓库处于兼容模式，不支持批量 Diff 审阅')
      return
    }
    const comments = getStagedComments(activeRepo.repoKey, activeTicket.id)
    if (comments.length === 0) return

    const baseTree = activeChanges.baseTree
    if (!baseTree) {
      pushToast('当前工作区无有效 baseTree，无法提交审阅')
      return
    }

    const isManuallyPaused =
      activeTicket.status === 'paused' ||
      (Boolean(activeTicket.pauseCause) && activeTicket.pauseCause !== 'attention')

    if (isManuallyPaused) {
      setConflictModal({
        open: true,
        kind: 'paused-protect',
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        ticketId: activeTicket.id,
        pendingComments: comments,
        requestedBaseTree: baseTree,
      })
      return
    }

    await executeReviewSubmit(
      activeRepo.repoKey,
      activeRepo.repository,
      activeTicket.id,
      comments,
      baseTree,
      'strict',
    )
  }, [activeChanges, activeRepo, activeTicket, executeReviewSubmit, getStagedComments, pushToast])

  const confirmPausedReviewSubmit = useCallback(async () => {
    if (!conflictModal.open || conflictModal.kind !== 'paused-protect') return
    const { repoKey, repository, ticketId, pendingComments, requestedBaseTree } = conflictModal
    if (!requestedBaseTree) return
    await executeReviewSubmit(
      repoKey,
      repository,
      ticketId,
      pendingComments,
      requestedBaseTree,
      'strict',
    )
  }, [conflictModal, executeReviewSubmit])

  const refreshAfterConflict = useCallback(async () => {
    if (!conflictModal.open) return
    const { repoKey, ticketId } = conflictModal
    setConflictModal((prev) => ({ ...prev, open: false }))
    await fetchTicketChanges(repoKey, ticketId)
    pushToast('已刷新最新 Diff，批注草稿已保留')
  }, [conflictModal, fetchTicketChanges, pushToast])

  const forceSubmitAfterConflict = useCallback(async () => {
    if (!conflictModal.open || conflictModal.kind !== 'base-tree-conflict') return
    const { repoKey, repository, ticketId, pendingComments, requestedBaseTree } = conflictModal
    const baseTree = requestedBaseTree ?? conflictModal.conflict?.requestedBaseTree
    if (!baseTree) return
    await executeReviewSubmit(
      repoKey,
      repository,
      ticketId,
      pendingComments,
      baseTree,
      'force-with-context',
    )
  }, [conflictModal, executeReviewSubmit])

  const closeConflictModal = useCallback(() => {
    setConflictModal((prev) => ({ ...prev, open: false }))
  }, [])

  const openGrantFlow = useCallback(async () => {
    if (!activeRepo) return
    if (activeRepo.state !== 'connected' && activeRepo.state !== 'legacy') return

    if (activeRepo.remoteWrites) {
      setGrantModal({
        open: true,
        mode: 'revoke',
        checking: false,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        githubAccount: activeRepo.githubAccount,
        checkResult: null,
        error: null,
      })
      return
    }

    if (activeRepo.legacy || !activeRepo.capabilities.grantCheck) {
      setGrantModal({
        open: true,
        mode: 'grant',
        checking: false,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        githubAccount: activeRepo.githubAccount,
        checkResult: null,
        error: '当前仓库处于兼容模式 (legacy)，不支持 grant-check 前置核验，无法在此开启授权。',
      })
      return
    }

    setGrantModal({
      open: true,
      mode: 'grant',
      checking: true,
      submitting: false,
      repoKey: activeRepo.repoKey,
      repository: activeRepo.repository,
      githubAccount: activeRepo.githubAccount,
      checkResult: null,
      error: null,
    })

    try {
      const check = await api.grantCheck(activeRepo.repoKey, activeRepo.repository)
      setGrantModal((prev) =>
        prev.open && prev.repoKey === activeRepo.repoKey
          ? {
              ...prev,
              checking: false,
              githubAccount: check.githubAccount ?? prev.githubAccount,
              checkResult: check,
              error:
                check.verified && check.canPush
                  ? null
                  : check.reason || '专用 GitHub 账号身份或推送权限核验未通过',
            }
          : prev,
      )
    } catch (err) {
      setGrantModal((prev) =>
        prev.open && prev.repoKey === activeRepo.repoKey
          ? {
              ...prev,
              checking: false,
              error: err instanceof Error ? err.message : 'grant-check 核验失败',
            }
          : prev,
      )
    }
  }, [activeRepo, api])

  const closeGrantModal = useCallback(() => {
    setGrantModal((prev) => ({ ...prev, open: false }))
  }, [])

  const confirmGrantAction = useCallback(async () => {
    if (!grantModal.open) return
    if (grantModal.mode === 'grant') {
      if (grantModal.checking || !grantModal.checkResult?.verified || !grantModal.checkResult?.canPush) {
        return
      }
      setGrantModal((prev) => ({ ...prev, submitting: true }))
      try {
        await api.grant(grantModal.repoKey, grantModal.repository, grantModal.repository)
        setRepos((prev) =>
          prev.map((r) => (r.repoKey === grantModal.repoKey ? { ...r, remoteWrites: true } : r)),
        )
        setGrantModal((prev) => ({ ...prev, open: false, submitting: false }))
        pushToast(`已开启 ${grantModal.repository} 远端写入授权`)
        const target = reposRef.current.find((r) => r.repoKey === grantModal.repoKey)
        if (target) await loadRepoData(target)
      } catch (err) {
        setGrantModal((prev) => ({
          ...prev,
          submitting: false,
          error: err instanceof Error ? err.message : '授权失败',
        }))
      }
    } else {
      setGrantModal((prev) => ({ ...prev, submitting: true }))
      try {
        await api.revoke(grantModal.repoKey, grantModal.repository)
        setRepos((prev) =>
          prev.map((r) => (r.repoKey === grantModal.repoKey ? { ...r, remoteWrites: false } : r)),
        )
        setGrantModal((prev) => ({ ...prev, open: false, submitting: false }))
        pushToast(`已撤销 ${grantModal.repository} 远端写入授权`)
        const target = reposRef.current.find((r) => r.repoKey === grantModal.repoKey)
        if (target) await loadRepoData(target)
      } catch (err) {
        setGrantModal((prev) => ({
          ...prev,
          submitting: false,
          error: err instanceof Error ? err.message : '撤销失败',
        }))
      }
    }
  }, [api, grantModal, loadRepoData, pushToast])

  const pauseTicket = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      try {
        await api.pauseTicket(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast(`已暂停 ${ticketId}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '暂停失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const resumeTicket = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      try {
        await api.resumeTicket(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast(`已恢复 ${ticketId}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '恢复失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const retryTicket = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      if (activeRepo.legacy || !activeRepo.capabilities.retry) {
        pushToast('当前仓库处于兼容模式，不支持重试')
        return
      }
      try {
        await api.retryTicket(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast(`已触发 ${ticketId} 重试`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '重试失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const clearExcerpts = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      try {
        await api.clearExcerpts(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast('已清理失败测试片段')
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '清理失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const trackPr = useCallback(
    async (ticketId: string, prNumber: number) => {
      if (!activeRepo) return
      try {
        await api.trackPr(activeRepo.repoKey, ticketId, activeRepo.repository, prNumber)
        pushToast(`已关联 PR #${prNumber}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '关联 PR 失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const setRoleModel = useCallback(
    async (role: 'main' | 'worker' | 'design', model: string) => {
      if (!activeRepo) return
      try {
        const res = await api.setRoleModel(activeRepo.repoKey, activeRepo.repository, role, model)
        pushToast(`后续新建 ${role} 会话将使用 ${res.newSessionModel}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '切换模型失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const loadActivityDetail = useCallback(
    async (seq: number): Promise<ActivityDetailEntry | null> => {
      if (!activeRepo || activeRepo.legacy || !activeRepo.capabilities.activity) return null
      const rk = activeRepo.repoKey
      const cached = repoData[rk]?.activityDetails[seq]
      if (cached) return cached
      try {
        const res = await api.getActivityDetail(rk, seq)
        if (res.entry) {
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            return {
              ...prev,
              [rk]: {
                ...cur,
                activityDetails: {
                  ...cur.activityDetails,
                  [seq]: res.entry!,
                },
              },
            }
          })
        }
        return res.entry
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '读取活动明细失败')
        return null
      }
    },
    [activeRepo, api, pushToast, repoData],
  )

  const startDirectedReply = useCallback(
    (ticketId: string) => {
      if (!activeRepo || !activeData.workbench) return
      const ticket = activeData.workbench.tickets.find((t) => t.id === ticketId)
      if (!ticket) return
      const qId = ticket.question?.id ?? `q-${ticket.id}`
      const qText = ticket.question?.text ?? ticket.attention ?? ''
      const mode = ticket.question?.mode ?? 'continue'
      if (!qText) return
      setDirectedTarget({
        repoKey: activeRepo.repoKey,
        ticketId: ticket.id,
        questionId: qId,
        questionText: qText,
        defaultMode: mode,
      })
    },
    [activeData.workbench, activeRepo],
  )

  const cancelDirectedReply = useCallback(() => {
    setDirectedTarget(null)
  }, [])

  const openAddProjectModal = useCallback(async () => {
    setAddProjectModal({
      open: true,
      loadingDefaults: true,
      picking: false,
      probing: false,
      submitting: false,
      defaults: null,
      probe: null,
      error: null,
    })
    try {
      const res = await api.probeProject()
      setAddProjectModal((prev) => ({
        ...prev,
        loadingDefaults: false,
        defaults: res.defaults,
        error: res.defaults.canManageBindings
          ? null
          : (res.defaults.manageDisabledReason ?? '当前配置模式不可写'),
      }))
    } catch (err) {
      setAddProjectModal((prev) => ({
        ...prev,
        loadingDefaults: false,
        error: err instanceof Error ? err.message : '读取默认配置失败',
      }))
    }
  }, [api])

  const closeAddProjectModal = useCallback(() => {
    setAddProjectModal((prev) => (prev.submitting ? prev : { ...prev, open: false }))
  }, [])

  const probeProjectDir = useCallback(
    async (repoDir: string) => {
      const trimmed = repoDir.trim()
      if (!trimmed) {
        setAddProjectModal((prev) => ({ ...prev, probe: null, error: null }))
        return null
      }
      setAddProjectModal((prev) => ({ ...prev, probing: true, error: null }))
      try {
        const res = await api.probeProject(trimmed)
        setAddProjectModal((prev) => ({
          ...prev,
          probing: false,
          defaults: res.defaults,
          probe: res.probe ?? null,
          error: res.probe && !res.probe.valid ? (res.probe.error ?? '目录校验失败') : null,
        }))
        return res
      } catch (err) {
        setAddProjectModal((prev) => ({
          ...prev,
          probing: false,
          error: err instanceof Error ? err.message : '目录探测失败',
        }))
        return null
      }
    },
    [api],
  )

  const pickProjectDirectory = useCallback(async (): Promise<string | null> => {
    setAddProjectModal((prev) => ({ ...prev, picking: true, error: null }))
    try {
      const res = await api.pickDirectory()
      setAddProjectModal((prev) => ({
        ...prev,
        picking: false,
        error: res.error ?? null,
      }))
      if (res.path) {
        await probeProjectDir(res.path)
        return res.path
      }
      return null
    } catch (err) {
      setAddProjectModal((prev) => ({
        ...prev,
        picking: false,
        error: err instanceof Error ? err.message : '打开系统文件夹选择器失败',
      }))
      return null
    }
  }, [api, probeProjectDir])

  const submitAddProject = useCallback(
    async (payload: AddRepoPayload, activateNow: boolean) => {
      setAddProjectModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.addRepo(payload)
        setRepos(res.repos)
        reposRef.current = res.repos
        setConfigWarnings(res.configWarnings ?? [])
        setAddProjectModal({
          open: false,
          loadingDefaults: false,
          picking: false,
          probing: false,
          submitting: false,
          defaults: null,
          probe: null,
          error: null,
        })
        setActiveRepoKey(res.repo.repoKey)
        activeRepoKeyRef.current = res.repo.repoKey
        setDirectedTarget(null)
        setActiveFilePath(null)
        sseRef.current?.connect({
          repoKey: res.repo.repoKey,
          afterSeq: 0,
          afterChat: 0,
        })
        pushToast(`已添加项目 ${res.repo.repository}`)
        if (res.repo.state === 'connected' || res.repo.state === 'legacy') {
          await loadRepoData(res.repo, true)
        } else if (activateNow) {
          void activateRepo(res.repo.repoKey)
        }
      } catch (err) {
        setAddProjectModal((prev) => ({
          ...prev,
          submitting: false,
          error: err instanceof Error ? err.message : '保存项目绑定失败',
        }))
      }
    },
    [activateRepo, api, loadRepoData, pushToast],
  )

  const openRemoveProjectModal = useCallback((repoKey: string) => {
    const target = reposRef.current.find((r) => r.repoKey === repoKey)
    if (!target) return
    setRemoveProjectModal({
      open: true,
      submitting: false,
      repoKey: target.repoKey,
      repository: target.repository,
      error: null,
    })
  }, [])

  const closeRemoveProjectModal = useCallback(() => {
    setRemoveProjectModal((prev) => (prev.submitting ? prev : { ...prev, open: false }))
  }, [])

  const confirmRemoveProject = useCallback(async () => {
    const { repoKey, repository } = removeProjectModal
    if (!repoKey || !repository) return
    setRemoveProjectModal((prev) => ({ ...prev, submitting: true, error: null }))
    try {
      const res = await api.removeRepo(repoKey, repository, repository)
      setRepos(res.repos)
      reposRef.current = res.repos
      setConfigWarnings(res.configWarnings ?? [])
      setRemoveProjectModal({
        open: false,
        submitting: false,
        repoKey: '',
        repository: '',
        error: null,
      })
      if (activeRepoKeyRef.current === repoKey) {
        const nextRepo = res.repos[0] ?? null
        setActiveRepoKey(nextRepo?.repoKey ?? null)
        activeRepoKeyRef.current = nextRepo?.repoKey ?? null
        setDirectedTarget(null)
        setActiveFilePath(null)
        if (nextRepo) {
          sseRef.current?.connect({
            repoKey: nextRepo.repoKey,
            afterSeq: 0,
            afterChat: 0,
          })
          if (nextRepo.state === 'connected' || nextRepo.state === 'legacy') {
            void loadRepoData(nextRepo)
          }
        }
      }
      pushToast(`已移除绑定 ${res.removed}（代码目录未删除）`)
    } catch (err) {
      setRemoveProjectModal((prev) => ({
        ...prev,
        submitting: false,
        error: err instanceof Error ? err.message : '移除绑定失败',
      }))
    }
  }, [api, loadRepoData, pushToast, removeProjectModal])

  const clearFault = useCallback(
    async (owner: string) => {
      if (!activeRepo) return
      const rk = activeRepo.repoKey
      try {
        await api.clearFault(rk, activeRepo.repository, owner)
        setRepoData((prev) => {
          const cur = prev[rk]
          if (!cur?.workbench) return prev
          const nextFaults = cur.workbench.faults.filter((f) => f.owner !== owner)
          return {
            ...prev,
            [rk]: {
              ...cur,
              workbench: {
                ...cur.workbench,
                faults: nextFaults,
              },
            },
          }
        })
        setRepos((prev) =>
          prev.map((r) =>
            r.repoKey === rk ? { ...r, faultCount: Math.max(0, r.faultCount - 1) } : r,
          ),
        )
        pushToast(`已消除 ${owner} 异常提醒`)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '消除异常提醒失败')
      }
    },
    [activeRepo, api, pushToast],
  )

  const loadTraceDetailForRepo = useCallback(
    async (repoKey: string, traceId: string) => {
      setSelectedTraceByRepo((prev) => ({ ...prev, [repoKey]: traceId }))
      setTraceDetailLoading(true)
      setTraceError(null)
      try {
        const detail = await api.getDebugTrace(repoKey, traceId)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          const exists = cur.debugTraces.some(
            (t) => t.id === detail.summary.id || t.chatMessageId === traceId,
          )
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              debugTraces: exists
                ? cur.debugTraces.map((t) => (t.id === detail.summary.id ? detail.summary : t))
                : [detail.summary, ...cur.debugTraces],
              debugTraceDetails: {
                ...cur.debugTraceDetails,
                [detail.summary.id]: detail,
                [traceId]: detail,
              },
            },
          }
        })
        setSelectedTraceByRepo((prev) => ({ ...prev, [repoKey]: detail.summary.id }))
      } catch (err) {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceError(err instanceof Error ? err.message : '读取 Trace 详情失败')
        }
      } finally {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceDetailLoading(false)
        }
      }
    },
    [api],
  )

  const loadTracesForRepo = useCallback(
    async (repoKey: string, focusTraceId?: string, autoLoadFirstDetail = false) => {
      setTraceListLoading(true)
      setTraceError(null)
      try {
        const listRes = await api.listDebugTraces(repoKey, 50)
        const traces = listRes.traces ?? []
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          return {
            ...prev,
            [repoKey]: { ...cur, debugTraces: traces },
          }
        })
        const matched = focusTraceId
          ? traces.find(
              (t) =>
                t.id === focusTraceId ||
                t.chatMessageId === focusTraceId ||
                (Array.isArray(t.outputMessageIds) && t.outputMessageIds.includes(focusTraceId)),
            )
          : undefined
        const existingSelected = selectedTraceByRepoRef.current[repoKey]
        const keepExisting =
          existingSelected && traces.some((t) => t.id === existingSelected)
            ? existingSelected
            : null
        const targetId =
          matched?.id ?? focusTraceId ?? (autoLoadFirstDetail ? (keepExisting ?? traces[0]?.id ?? null) : keepExisting)
        if (targetId && (focusTraceId || autoLoadFirstDetail)) {
          await loadTraceDetailForRepo(repoKey, targetId)
        }
      } catch (err) {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceError(err instanceof Error ? err.message : '读取 Trace 列表失败')
        }
      } finally {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceListLoading(false)
        }
      }
    },
    [api, loadTraceDetailForRepo],
  )

  const openTraceInPanel = useCallback(
    async (focusTraceId?: string) => {
      if (!activeRepo || activeRepo.legacy) return
      const rk = activeRepo.repoKey
      setActiveTab('trace')
      setInspectorOpen(true)
      if (focusTraceId) {
        setTraceViewMode('detail')
        setSelectedTraceByRepo((prev) => ({ ...prev, [rk]: focusTraceId }))
        await loadTracesForRepo(rk, focusTraceId, true)
      } else {
        setTraceViewMode('list')
        await loadTracesForRepo(rk, undefined, false)
      }
    },
    [activeRepo, loadTracesForRepo],
  )

  const openTraceFullscreen = useCallback(
    async (focusTraceId?: string) => {
      if (!activeRepo || activeRepo.legacy) return
      const rk = activeRepo.repoKey
      setTraceFullscreenOpen(true)
      await loadTracesForRepo(rk, focusTraceId, true)
    },
    [activeRepo, loadTracesForRepo],
  )

  const closeTraceFullscreen = useCallback(() => {
    setTraceFullscreenOpen(false)
  }, [])

  const selectTrace = useCallback(
    (traceId: string) => {
      if (!activeRepoKey) return
      void loadTraceDetailForRepo(activeRepoKey, traceId)
    },
    [activeRepoKey, loadTraceDetailForRepo],
  )

  const refreshTraces = useCallback(() => {
    if (!activeRepo || activeRepo.legacy) return
    const rk = activeRepo.repoKey
    const selectedId = selectedTraceByRepoRef.current[rk] ?? undefined
    void loadTracesForRepo(rk, selectedId, Boolean(selectedId || traceFullscreenOpenRef.current))
  }, [activeRepo, loadTracesForRepo])

  useEffect(() => {
    if (
      activeTab === 'trace' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      !activeRepo.legacy &&
      activeData.debugTraces.length === 0 &&
      !traceListLoading
    ) {
      void loadTracesForRepo(activeRepo.repoKey, undefined, false)
    }
  }, [activeTab, activeRepo, activeData.debugTraces.length, traceListLoading, loadTracesForRepo])

  const activeTraceId = activeRepoKey ? (selectedTraceByRepo[activeRepoKey] ?? null) : null
  const activeTraceDetail = useMemo(() => {
    if (!activeTraceId) return null
    return activeData.debugTraceDetails[activeTraceId] ?? null
  }, [activeData.debugTraceDetails, activeTraceId])

  const traceModal: TraceModalState = useMemo(
    () => ({
      open: traceFullscreenOpen,
      repoKey: activeRepo?.repoKey ?? '',
      repository: activeRepo?.repository ?? '',
      loadingList: traceListLoading,
      loadingDetail: traceDetailLoading,
      traces: activeData.debugTraces,
      selectedId: activeTraceId,
      detail: activeTraceDetail,
      error: traceError,
    }),
    [
      activeData.debugTraces,
      activeRepo?.repoKey,
      activeRepo?.repository,
      activeTraceDetail,
      activeTraceId,
      traceDetailLoading,
      traceError,
      traceFullscreenOpen,
      traceListLoading,
    ],
  )

  return {
    booting,
    authError,
    theme,
    toggleTheme,
    repos,
    configWarnings,
    canManageBindings,
    manageDisabledReason,
    configWarningsOpen,
    setConfigWarningsOpen,
    activeRepoKey,
    activeRepo,
    activeData,
    canUseInitiatives,
    activeTicket,
    activeInitiativeSummary,
    activeInitiativeDetail,
    activeChanges,
    activeTab,
    setActiveTab,
    activeDocName,
    docLoading,
    selectInitiativeDoc,
    diffMode,
    setDiffMode,
    activeFilePath,
    selectDiffFile,
    fileLoading,
    changesLoading,
    fetchTicketChanges,
    fetchInitiativeDetail,
    sidebarOpen,
    setSidebarOpen,
    inspectorOpen,
    setInspectorOpen,
    streamState,
    reconnectAttempt,
    activatingRepoKey,
    repoLifecycleBusyKey,
    activationSteps,
    directedTarget,
    startDirectedReply,
    cancelDirectedReply,
    selectRepo,
    selectTicket,
    selectInitiative,
    activateRepo,
    stopRepo,
    restartRepo,
    sendMessage,
    sendInitiativeFollowup,
    approveInitiativeDoc,
    openSpawnModalFromPlan,
    spawnModal,
    closeSpawnModal,
    confirmSpawnTickets,
    archiveInitiative,
    loadTrace,
    getStagedComments,
    addStagedComment,
    updateStagedComment,
    deleteStagedComment,
    reviewBusyByKey,
    submitStagedReview,
    grantModal,
    openGrantFlow,
    closeGrantModal,
    confirmGrantAction,
    conflictModal,
    confirmPausedReviewSubmit,
    refreshAfterConflict,
    forceSubmitAfterConflict,
    closeConflictModal,
    pauseTicket,
    resumeTicket,
    retryTicket,
    clearExcerpts,
    clearFault,
    trackPr,
    setRoleModel,
    loadActivityDetail,
    addProjectModal,
    openAddProjectModal,
    closeAddProjectModal,
    pickProjectDirectory,
    probeProjectDir,
    submitAddProject,
    removeProjectModal,
    openRemoveProjectModal,
    closeRemoveProjectModal,
    confirmRemoveProject,
    traceModal,
    traceViewMode,
    setTraceViewMode,
    activeTraceId,
    activeTraceDetail,
    traceListLoading,
    traceDetailLoading,
    traceError,
    openTraceInPanel,
    openTraceModal: openTraceFullscreen,
    openTraceFullscreen,
    closeTraceModal: closeTraceFullscreen,
    closeTraceFullscreen,
    selectTrace,
    refreshTraces,
    cmdOpen,
    setCmdOpen,
    toasts,
    pushToast,
  }
}
