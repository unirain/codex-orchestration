import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  clearLaunchTokenFromUrl,
  extractLaunchTokenFromLocation,
  WorkbenchApiClient,
} from '../api/client.ts'
import { type EventSourceFactory, WorkbenchSSEClient } from '../api/sse.ts'
import type {
  ActivityDetailEntry,
  ActivitySummary,
  ChatEvent,
  ConfigWarning,
  GrantCheckResponse,
  OptimisticMessage,
  ReposDiscoveryResponse,
  RepoSummary,
  ReviewConflict,
  ReviewStrategy,
  SSEActivityBatchPayload,
  SSEChatEventsPayload,
  SSEInstanceResetPayload,
  SSERepoStatePayload,
  SSEWorkbenchUpdatePayload,
  StagedReviewComment,
  StreamConnectionState,
  TicketChangesResponse,
  WorkbenchView,
} from '../types.ts'
import { createStableId } from '../utils/id.ts'
import {
  loadReviewDrafts,
  loadTheme,
  saveReviewDrafts,
  saveTheme,
  type ThemeMode,
} from '../utils/storage.ts'

export type InspectorTab = 'diff' | 'ctrl'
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

interface RepoRuntimeData {
  workbench: WorkbenchView | null
  chatEvents: ChatEvent[]
  activities: ActivitySummary[]
  activityDetails: Record<number, ActivityDetailEntry>
  optimisticMessages: OptimisticMessage[]
  changesByTicket: Record<string, TicketChangesResponse>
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
    lastChatSeq: 0,
    lastActivitySeq: 0,
  }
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
  for (const item of incoming) bySeq.set(item.seq, item)
  const allSorted = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)

  // Keep bounded per-owner window (DR-001: 50 items per owner, newest kept)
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
  const [activeRepoKey, setActiveRepoKey] = useState<string | null>(null)
  const [selectedTicketByRepo, setSelectedTicketByRepo] = useState<Record<string, string | null>>({})
  const [repoData, setRepoData] = useState<Record<string, RepoRuntimeData>>({})
  const [activeTab, setActiveTab] = useState<InspectorTab>('diff')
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
  const [cmdOpen, setCmdOpen] = useState(false)
  const [configWarningsOpen, setConfigWarningsOpen] = useState(false)

  const sseRef = useRef<WorkbenchSSEClient | null>(null)
  const activeRepoKeyRef = useRef<string | null>(null)
  activeRepoKeyRef.current = activeRepoKey
  const reposRef = useRef<RepoSummary[]>([])
  reposRef.current = repos

  // Apply theme to document root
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

  // Batched SSE event buffer so 200 rapid events coalesce cleanly without disturbing input focus
  const sseBufferRef = useRef<{
    reposSnapshot?: ReposDiscoveryResponse
    repoStates: SSERepoStatePayload[]
    workbenchUpdates: SSEWorkbenchUpdatePayload[]
    chatEvents: SSEChatEventsPayload[]
    activityBatches: SSEActivityBatchPayload[]
    instanceResets: SSEInstanceResetPayload[]
  }>({
    repoStates: [],
    workbenchUpdates: [],
    chatEvents: [],
    activityBatches: [],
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
        const [events, actRes] = await Promise.all([
          api.getChatEvents(key, 0).catch(() => [] as ChatEvent[]),
          !isLegacy && wb.capabilities?.activity !== false
            ? api.getActivity(key, { afterSeq: 0, limit: 200 }).catch(() => null)
            : Promise.resolve(null),
        ])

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
            },
          }
        })

        // Preload localStorage review drafts for known tickets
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

        // Ensure a ticket is selected if none yet
        setSelectedTicketByRepo((prev) => {
          if (prev[key] && wb.tickets.some((t) => t.id === prev[key])) return prev
          return { ...prev, [key]: wb.tickets[0]?.id ?? null }
        })

        // Update SSE cursors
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
    const resets = buf.instanceResets.splice(0)
    buf.reposSnapshot = undefined

    if (snapshot) {
      setRepos(snapshot.repos)
      setConfigWarnings(snapshot.configWarnings ?? [])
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
            }
          }
        }
        return next
      })
    }

    if (wbUpdates.length > 0 || chatBatches.length > 0 || actBatches.length > 0 || resets.length > 0) {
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

    // Update repo summary metadata from workbench updates
    if (wbUpdates.length > 0) {
      setRepos((prev) =>
        prev.map((r) => {
          let upd: SSEWorkbenchUpdatePayload | undefined
          for (let i = wbUpdates.length - 1; i >= 0; i--) {
            if (wbUpdates[i].repoKey === r.repoKey) {
              upd = wbUpdates[i]
              break
            }
          }
          if (!upd) return r
          const v = upd.view
          return {
            ...r,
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
        }),
      )
    }

    // On instance.reset for active repo, refresh workbench snapshot
    for (const reset of resets) {
      const target = reposRef.current.find((r) => r.repoKey === reset.repoKey)
      if (target && reset.repoKey === activeRepoKeyRef.current) {
        void loadRepoData({ ...target, instanceId: reset.instanceId }, true)
      }
    }
  }, [loadRepoData])

  const scheduleSSEFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = setTimeout(flushSSEBuffer, batchWindowMs)
  }, [batchWindowMs, flushSSEBuffer])

  // Boot: token exchange (if present) -> listRepos -> connect SSE -> load active repo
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
        }

        const discovery = await api.listRepos()
        if (cancelled) return
        setRepos(discovery.repos)
        setConfigWarnings(discovery.configWarnings ?? [])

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

  const selectedTicketId = activeRepoKey ? selectedTicketByRepo[activeRepoKey] ?? null : null

  const activeTicket = useMemo(() => {
    const list = activeData.workbench?.tickets ?? []
    if (list.length === 0) return null
    return list.find((t) => t.id === selectedTicketId) ?? list[0]
  }, [activeData.workbench, selectedTicketId])

  const activeChanges: TicketChangesResponse | null = useMemo(() => {
    if (!activeTicket) return null
    return activeData.changesByTicket[activeTicket.id] ?? null
  }, [activeData.changesByTicket, activeTicket])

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

  // Automatically fetch ticket changes when viewing Diff tab for a connected non-legacy ticket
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
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      const existingData = repoData[repoKey]
      sseRef.current?.connect({
        repoKey,
        afterSeq: existingData?.lastActivitySeq ?? 0,
        afterChat: existingData?.lastChatSeq ?? 0,
      })
      if (target && (target.state === 'connected' || target.state === 'legacy')) {
        await loadRepoData(target)
      }
    },
    [loadRepoData, repoData],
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

  const selectDiffFile = useCallback(
    (filePath: string) => {
      setActiveFilePath(filePath)
      if (!activeRepo || !activeTicket || activeRepo.legacy || !activeRepo.capabilities.changes) return
      const existing = activeData.changesByTicket[activeTicket.id]
      const alreadyHasPatch = existing?.diffs.some((d) => d.path === filePath)
      if (!alreadyHasPatch) {
        void fetchTicketChanges(activeRepo.repoKey, activeTicket.id, filePath, true)
      } else {
        // Brief lightweight skeleton transition for crisp feedback when switching files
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

        // Reconcile chat events immediately in case SSE is slightly behind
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
          // Receipt acknowledged via HTTP 200; remove optimistic spinner after reconciling or refresh workbench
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

        // Success: clear draft for this ticket, refresh diff & workbench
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

  return {
    booting,
    authError,
    theme,
    toggleTheme,
    repos,
    configWarnings,
    configWarningsOpen,
    setConfigWarningsOpen,
    activeRepoKey,
    activeRepo,
    activeData,
    activeTicket,
    activeChanges,
    activeTab,
    setActiveTab,
    diffMode,
    setDiffMode,
    activeFilePath,
    selectDiffFile,
    fileLoading,
    changesLoading,
    fetchTicketChanges,
    sidebarOpen,
    setSidebarOpen,
    inspectorOpen,
    setInspectorOpen,
    streamState,
    reconnectAttempt,
    activatingRepoKey,
    activationSteps,
    directedTarget,
    startDirectedReply,
    cancelDirectedReply,
    selectRepo,
    selectTicket,
    activateRepo,
    sendMessage,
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
    trackPr,
    setRoleModel,
    loadActivityDetail,
    cmdOpen,
    setCmdOpen,
    toasts,
    pushToast,
  }
}
