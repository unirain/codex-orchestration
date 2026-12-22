import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  ActivitySummary,
  ChatEvent,
  ChatEventMetrics,
  DebugTraceSummary,
  InitiativeListItem,
  OptimisticMessage,
  RepoSummary,
  WorkbenchTicket,
} from '../types.ts'
import { renderSafeMarkdown } from '../utils/markdown.ts'
import {
  computeCacheHitRate,
  formatCachePct,
  formatMs,
  formatReplyMetricsTooltip,
  formatTokens,
  summaryToMetrics,
} from '../utils/traceFormat.ts'
import { deriveActiveRunGroups } from './ActiveRunsBar.tsx'

export interface ConversationStreamProps {
  activeRepo: RepoSummary | null
  canUseInitiatives: boolean
  chatEvents: ChatEvent[]
  optimisticMessages: OptimisticMessage[]
  activities?: ActivitySummary[]
  debugTraces?: DebugTraceSummary[]
  tickets: WorkbenchTicket[]
  initiatives: InitiativeListItem[]
  activating: boolean
  activationSteps: string[]
  onActivateRepo: (repoKey: string) => void
  onAddProject?: () => void
  canManageBindings?: boolean
  manageDisabledReason?: string | null
  onOpenTicketArtifact: (ticketId: string) => void
  onOpenInitiativeArtifact: (initiativeId: string) => void
  onOpenMessageTrace?: (traceId: string) => void
  onStartDirected: (ticketId: string) => void
}

const AUTO_SCROLL_THRESHOLD_PX = 80

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= AUTO_SCROLL_THRESHOLD_PX
}

const SafeMarkdownContent: React.FC<{ text: string }> = React.memo(function SafeMarkdownContent({
  text,
}) {
  const safeHtml = useMemo(() => renderSafeMarkdown(text), [text])
  return <div className="turn-text" dangerouslySetInnerHTML={{ __html: safeHtml }} />
})

export const ConversationStream: React.FC<ConversationStreamProps> = React.memo(
  function ConversationStream({
    activeRepo,
    canUseInitiatives,
    chatEvents,
    optimisticMessages,
    activities = [],
    debugTraces = [],
    tickets,
    initiatives,
    activating,
    activationSteps,
    onActivateRepo,
    onAddProject,
    canManageBindings = true,
    manageDisabledReason = null,
    onOpenTicketArtifact,
    onOpenInitiativeArtifact,
    onOpenMessageTrace,
    onStartDirected,
  }) {
    const ticketById = useMemo(() => {
      const m = new Map<string, WorkbenchTicket>()
      for (const t of tickets) m.set(t.id, t)
      return m
    }, [tickets])

    const initiativeById = useMemo(() => {
      const m = new Map<string, InitiativeListItem>()
      for (const init of initiatives) {
        m.set(init.id, init)
        m.set(init.slug, init)
      }
      return m
    }, [initiatives])

    const { traceById, traceByOutputMsgId, traceByChatMsgId } = useMemo(() => {
      const byId = new Map<string, DebugTraceSummary>()
      const byMsg = new Map<string, DebugTraceSummary>()
      const byChat = new Map<string, DebugTraceSummary>()
      for (const tr of debugTraces) {
        byId.set(tr.id, tr)
        if (tr.chatMessageId && !byChat.has(tr.chatMessageId)) {
          byChat.set(tr.chatMessageId, tr)
        }
        if (Array.isArray(tr.outputMessageIds)) {
          for (const mid of tr.outputMessageIds) {
            if (!byMsg.has(mid)) byMsg.set(mid, tr)
          }
        }
      }
      return { traceById: byId, traceByOutputMsgId: byMsg, traceByChatMsgId: byChat }
    }, [debugTraces])

    const { fallbackTraceByEventId, answeredUserIds } = useMemo(() => {
      const map = new Map<string, DebugTraceSummary>()
      const answered = new Set<string>()
      let lastUserId: string | null = null
      for (const ev of chatEvents) {
        if (ev.kind === 'user' || ev.kind === 'answer') {
          lastUserId = ev.id
          continue
        }
        if (ev.traceId) answered.add(ev.traceId)
        const byOut = traceByOutputMsgId.get(ev.id)
        if (byOut) {
          answered.add(byOut.id)
          if (byOut.chatMessageId) answered.add(byOut.chatMessageId)
        }
        if (lastUserId && !(ev.kind === 'notice' && ev.initiative)) {
          const lastTrace = traceByChatMsgId.get(lastUserId) ?? traceById.get(lastUserId)
          const belongsToLastUser =
            !ev.traceId &&
            !byOut &&
            (!ev.ticket || Boolean(lastTrace?.ticketIds.includes(ev.ticket))) &&
            (!ev.initiative ||
              lastTrace?.initiative?.id === ev.initiative ||
              lastTrace?.initiative?.slug === ev.initiative)
          if (belongsToLastUser) answered.add(lastUserId)
        }
        if (ev.kind === 'notice' && ev.initiative) continue
        if (ev.traceId || byOut || !lastUserId) continue
        const candidate = traceByChatMsgId.get(lastUserId) ?? traceById.get(lastUserId)
        if (!candidate) continue
        const compatible = ev.initiative
          ? candidate.initiative?.id === ev.initiative || candidate.initiative?.slug === ev.initiative
          : ev.ticket
            ? candidate.ticketIds.includes(ev.ticket)
            : !candidate.initiative && candidate.ticketIds.length === 0
        if (compatible) {
          map.set(ev.id, candidate)
        }
      }
      return { fallbackTraceByEventId: map, answeredUserIds: answered }
    }, [chatEvents, traceByChatMsgId, traceById, traceByOutputMsgId])

    const { firstInitReplyId, latestInitReplyId } = useMemo(() => {
      const first = new Map<string, string>()
      const latest = new Map<string, string>()
      for (const ev of chatEvents) {
        if (ev.initiative && ev.kind !== 'notice' && ev.kind !== 'user' && ev.kind !== 'answer') {
          if (!first.has(ev.initiative)) first.set(ev.initiative, ev.id)
          latest.set(ev.initiative, ev.id)
        }
      }
      return { firstInitReplyId: first, latestInitReplyId: latest }
    }, [chatEvents])

    const hasActiveRuns = useMemo(
      () =>
        deriveActiveRunGroups({ activities, debugTraces, tickets, initiatives }).length > 0,
      [activities, debugTraces, initiatives, tickets],
    )

    const attentionTickets = useMemo(
      () => tickets.filter((t) => Boolean(t.question || t.attention)),
      [tickets],
    )

    const streamRef = useRef<HTMLDivElement | null>(null)
    const stickToBottomRef = useRef(true)
    const lastClientHeightRef = useRef(0)
    const prevRepoKeyRef = useRef<string | null>(null)
    const prevConnectedRef = useRef(false)
    const prevLastChatKeyRef = useRef<string | null>(null)
    const prevOptimisticTailRef = useRef<string | null>(null)
    const prevAttentionCountRef = useRef(0)

    const repoKey = activeRepo?.repoKey ?? null
    const isConnectedStream = Boolean(
      activeRepo &&
        activeRepo.state !== 'stopped' &&
        activeRepo.state !== 'starting' &&
        activeRepo.state !== 'error',
    )
    const lastChat = chatEvents.length > 0 ? chatEvents[chatEvents.length - 1] : null
    const lastChatKey = lastChat ? `${lastChat.seq}:${lastChat.id}` : null
    const lastChatIsUser = Boolean(
      lastChat && (lastChat.kind === 'user' || lastChat.kind === 'answer'),
    )
    const optimisticTail =
      optimisticMessages.length > 0
        ? optimisticMessages[optimisticMessages.length - 1].clientId
        : null
    const latestTraceSignature = debugTraces[0]
      ? `${debugTraces.length}:${debugTraces[0].id}:${debugTraces[0].status}:${debugTraces[0].totalTokens}`
      : '0'

    const handleScroll = useCallback(() => {
      const el = streamRef.current
      if (!el) return
      // If top pinned bar or window shrank the viewport while pinned to bottom,
      // keep sticking to bottom rather than interpreting the shrink as a manual scroll-up.
      if (
        lastClientHeightRef.current > 0 &&
        el.clientHeight < lastClientHeightRef.current &&
        stickToBottomRef.current
      ) {
        el.scrollTop = el.scrollHeight
        lastClientHeightRef.current = el.clientHeight
        return
      }
      lastClientHeightRef.current = el.clientHeight
      stickToBottomRef.current = isNearBottom(el)
    }, [])

    useLayoutEffect(() => {
      const el = streamRef.current
      const repoChanged = repoKey !== prevRepoKeyRef.current
      const justConnected = isConnectedStream && !prevConnectedRef.current
      const newOptimistic =
        optimisticTail !== null && optimisticTail !== prevOptimisticTailRef.current
      const newChatEvent = lastChatKey !== prevLastChatKeyRef.current
      const newUserTurn = newChatEvent && lastChatIsUser
      const newAttention = attentionTickets.length > prevAttentionCountRef.current

      prevRepoKeyRef.current = repoKey
      prevConnectedRef.current = isConnectedStream
      prevLastChatKeyRef.current = lastChatKey
      prevOptimisticTailRef.current = optimisticTail
      prevAttentionCountRef.current = attentionTickets.length

      if (repoChanged || justConnected || newOptimistic || newUserTurn) {
        stickToBottomRef.current = true
      }

      if (!el || !isConnectedStream) return
      if (
        repoChanged ||
        justConnected ||
        newOptimistic ||
        newUserTurn ||
        (stickToBottomRef.current &&
          (newChatEvent || newAttention || hasActiveRuns || latestTraceSignature !== '0'))
      ) {
        el.scrollTop = el.scrollHeight
        lastClientHeightRef.current = el.clientHeight
      }
    }, [
      repoKey,
      isConnectedStream,
      lastChatKey,
      lastChatIsUser,
      optimisticTail,
      attentionTickets.length,
      hasActiveRuns,
      latestTraceSignature,
    ])

    useEffect(() => {
      const el = streamRef.current
      if (!el || !isConnectedStream || typeof ResizeObserver === 'undefined') return
      lastClientHeightRef.current = el.clientHeight
      const observer = new ResizeObserver(() => {
        if (stickToBottomRef.current) {
          el.scrollTop = el.scrollHeight
        }
        lastClientHeightRef.current = el.clientHeight
      })
      observer.observe(el)
      return () => observer.disconnect()
    }, [isConnectedStream, repoKey])

    if (!activeRepo) {
      return (
        <div className="stream" data-testid="conversation-stream">
          <div className="empty-onboarding">
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>
              暂未发现受信任仓库配置
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-2)', lineHeight: 1.65 }}>
              添加一个本地项目目录即可开始单入口对话、探索设计文档、自动编码与本地 Diff 审阅。
            </div>
            {onAddProject && (
              <button
                type="button"
                className="flat-btn primary"
                disabled={!canManageBindings}
                onClick={onAddProject}
                data-testid="empty-add-project-btn"
              >
                + 添加第一个项目
              </button>
            )}
            {!canManageBindings && manageDisabledReason && (
              <div style={{ fontSize: 12, color: 'var(--amber)' }}>{manageDisabledReason}</div>
            )}
          </div>
        </div>
      )
    }

    if (
      activeRepo.state === 'stopped' ||
      activeRepo.state === 'starting' ||
      activeRepo.state === 'error'
    ) {
      const isStarting = activating || activeRepo.state === 'starting'
      return (
        <div className="stream" data-testid="conversation-stream">
          <div
            style={{
              margin: 'auto',
              maxWidth: 420,
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 600 }} className="mono">
              {activeRepo.repository}
            </div>
            {isStarting ? (
              <div className="sse-live" data-testid="repo-activation-progress">
                <div className="sse-head">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="spin" />
                    <strong>正在按需拉起单库后台…</strong>
                  </span>
                  <span className="mono" style={{ color: 'var(--text-3)' }}>
                    激活中
                  </span>
                </div>
                <div className="sse-steps">
                  {activationSteps.map((step, idx) => (
                    <div key={step} className="sse-step active">
                      <span className="sse-step-l">
                        {idx === 0 ? '✓' : <span className="spin" />}
                        <span>{step}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div style={{ color: 'var(--text-2)', fontSize: 13.5 }}>
                  {activeRepo.state === 'error'
                    ? `该仓库后台处于异常状态：${activeRepo.lastError || activeRepo.error || '连接失败'}。你可以尝试重新拉起后台。`
                    : '该仓库后台当前休眠，未占用本机资源。你可以按需拉起，或直接发消息自动激活。'}
                </div>
                <div>
                  <button
                    type="button"
                    className="flat-btn primary"
                    onClick={() => onActivateRepo(activeRepo.repoKey)}
                    data-testid="activate-repo-btn"
                  >
                    按需拉起单库后台
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )
    }

    return (
      <div
        ref={streamRef}
        className="stream"
        data-testid="conversation-stream"
        onScroll={handleScroll}
      >
        {activeRepo.legacy && (
          <div className="legacy-banner" data-testid="legacy-notice">
            当前仓库运行旧版后台（兼容模式 legacy）：{activeRepo.legacyReason || '不支持 Phase A/B 扩展命令（Diff、主题文档、活动流、重试与 grant-check）'}，仅保留基础对话与状态查看。
          </div>
        )}

        {chatEvents.length === 0 && optimisticMessages.length === 0 && !hasActiveRuns && (
          <div
            style={{
              margin: 'auto',
              maxWidth: 420,
              textAlign: 'center',
              color: 'var(--text-3)',
              fontSize: 13.5,
            }}
          >
            已连接 <span className="mono">{activeRepo.repository}</span>，在下方输入需求、技术问答或探索主题开始对话。
          </div>
        )}

        {chatEvents.map((ev) => {
          if (ev.kind === 'user' || ev.kind === 'answer') {
            const userTrace = traceByChatMsgId.get(ev.id) ?? traceById.get(ev.id)
            const wasSilentlyIgnored = Boolean(
              userTrace &&
                userTrace.status === 'completed' &&
                userTrace.routeKind === 'ignore' &&
                !userTrace.initiative &&
                userTrace.ticketIds.length === 0 &&
                !answeredUserIds.has(ev.id) &&
                (!userTrace.outputMessageIds || userTrace.outputMessageIds.length === 0),
            )
            return (
              <div key={`${ev.seq}-${ev.id}`} className="turn user">
                <div className="user-msg">{ev.text}</div>
                {wasSilentlyIgnored && userTrace && (
                  <button
                    type="button"
                    className="ignored-turn-meta mono"
                    onClick={() => onOpenMessageTrace?.(userTrace.id)}
                    disabled={!onOpenMessageTrace || activeRepo.legacy}
                    title={userTrace.routeReason ? `路由决定忽略：${userTrace.routeReason}` : 'Main 评估后未触发回复'}
                    data-testid={`ignored-turn-note-${ev.id}`}
                  >
                    <span>
                      已评估（未触发回复
                      {userTrace.routeReason ? `：${userTrace.routeReason.slice(0, 36)}${userTrace.routeReason.length > 36 ? '…' : ''}` : ''}
                      ）
                    </span>
                    {onOpenMessageTrace && !activeRepo.legacy && (
                      <span className="reply-metrics-hint">查看 Trace ↗</span>
                    )}
                  </button>
                )}
              </div>
            )
          }
          const linkedTicket = ev.ticket ? ticketById.get(ev.ticket) : undefined
          const linkedInit = ev.initiative ? initiativeById.get(ev.initiative) : undefined
          let tagLabel = 'Agent'
          let tagAccent = false
          if (ev.initiative || ev.kind === 'initiative') {
            tagLabel = linkedInit ? `主题 · ${linkedInit.title}` : `主题 · ${ev.initiative ?? '探索'}`
            tagAccent = true
          } else if (ev.kind === 'reply') {
            tagLabel = '轻问答 · 直接回复'
          } else if (ev.kind === 'accepted') {
            tagLabel = ev.ticket ? `已接单 · ${ev.ticket}` : '已接单'
            tagAccent = true
          } else if (ev.ticket) {
            tagLabel = `工单 · ${ev.ticket}`
            tagAccent = true
          }

          const initNeedsApproval = Boolean(
            linkedInit?.pendingApproval || linkedInit?.stage === 'awaiting_approval',
          )

          const isInitiativeRoutingNotice = ev.kind === 'notice' && Boolean(ev.initiative)
          if (isInitiativeRoutingNotice) {
            return (
              <div
                key={`${ev.seq}-${ev.id}`}
                className="turn route-notice"
                data-testid={`route-notice-${ev.id}`}
              >
                <span className="route-notice-dot" aria-hidden="true" />
                <span>{ev.text}</span>
              </div>
            )
          }

          const matchedTrace =
            (ev.traceId ? traceById.get(ev.traceId) : undefined) ??
            traceByOutputMsgId.get(ev.id) ??
            fallbackTraceByEventId.get(ev.id)
          const resolvedTraceId = matchedTrace?.id ?? ev.traceId ?? null
          const resolvedMetrics: ChatEventMetrics | null = matchedTrace
            ? summaryToMetrics(matchedTrace)
            : (ev.metrics ?? null)

          const hasDocWriteTool = Boolean(
            matchedTrace?.toolCounts && (matchedTrace.toolCounts['initiative_write_doc'] ?? 0) > 0,
          )
          const traceHasKnownTools = Boolean(
            matchedTrace && Object.keys(matchedTrace.toolCounts ?? {}).length > 0,
          )
          const mentionsInitiativeDoc = /docs\/initiatives\/[^\s`'"]+\.md/i.test(ev.text)
          const showInitDocCard = Boolean(
            ev.initiative &&
              canUseInitiatives &&
              (hasDocWriteTool ||
                mentionsInitiativeDoc ||
                (initNeedsApproval && latestInitReplyId.get(ev.initiative) === ev.id) ||
                (!traceHasKnownTools &&
                  firstInitReplyId.get(ev.initiative) === ev.id &&
                  (linkedInit?.docCount ?? 0) > 0)),
          )

          const cachePct = resolvedMetrics
            ? formatCachePct(
                computeCacheHitRate(
                  resolvedMetrics.inputTokens,
                  resolvedMetrics.cachedInputTokens,
                  resolvedMetrics.cacheHitRate,
                ),
              )
            : null
          const metricSegments: string[] = []
          if (resolvedMetrics) {
            if (typeof resolvedMetrics.durationMs === 'number') {
              metricSegments.push(formatMs(resolvedMetrics.durationMs, true))
            }
            if (resolvedMetrics.totalTokens > 0) {
              metricSegments.push(`${formatTokens(resolvedMetrics.totalTokens, true)} tokens`)
            }
            if (cachePct) {
              metricSegments.push(`缓存 ${cachePct}`)
            }
            if (resolvedMetrics.totalToolCalls > 0) {
              metricSegments.push(`${resolvedMetrics.totalToolCalls} tools`)
            }
          }
          const canOpenTrace = Boolean(resolvedTraceId && onOpenMessageTrace && !activeRepo.legacy)
          const showFooter =
            metricSegments.length > 0 ||
            resolvedMetrics?.status === 'running' ||
            canOpenTrace
          const metricsTooltip = resolvedMetrics
            ? formatReplyMetricsTooltip(resolvedMetrics, canOpenTrace)
            : canOpenTrace
              ? '点击在右侧面板查看 Trace'
              : ''

          return (
            <div key={`${ev.seq}-${ev.id}`} className="turn">
              <div className="turn-head">
                <span className={`turn-tag ${tagAccent ? 'accent' : ''}`}>{tagLabel}</span>
                {linkedTicket && <span>{linkedTicket.status}</span>}
                {linkedInit && <span>{linkedInit.stage}</span>}
              </div>
              <SafeMarkdownContent text={ev.text} />
              {showInitDocCard && ev.initiative && (
                <button
                  type="button"
                  className="artifact-strip"
                  onClick={() => onOpenInitiativeArtifact(ev.initiative!)}
                  data-testid={`artifact-init-${ev.initiative}`}
                >
                  <div className="artifact-l">
                    <span className="artifact-title">
                      {initNeedsApproval
                        ? `查看主题「${linkedInit?.title || ev.initiative}」文档与审批`
                        : `查看主题「${linkedInit?.title || ev.initiative}」文档`}
                    </span>
                    <span className="artifact-sub mono">
                      docs/initiatives/{linkedInit?.slug || ev.initiative}/ · {linkedInit?.stage || 'exploration'}
                    </span>
                  </div>
                  <span style={{ fontSize: 12.5, color: 'var(--accent)', flexShrink: 0 }}>
                    打开文档 →
                  </span>
                </button>
              )}
              {ev.ticket && (
                <button
                  type="button"
                  className="artifact-strip"
                  onClick={() => onOpenTicketArtifact(ev.ticket!)}
                  data-testid={`artifact-${ev.ticket}`}
                >
                  <div className="artifact-l">
                    <span className="artifact-title">
                      {activeRepo.legacy
                        ? `查看工单 ${ev.ticket} 状态`
                        : `审阅工单 ${ev.ticket} Diff 与过程`}
                    </span>
                    <span className="artifact-sub mono">
                      {linkedTicket?.title || ev.ticket}
                    </span>
                  </div>
                  <span style={{ fontSize: 12.5, color: 'var(--accent)', flexShrink: 0 }}>
                    打开 →
                  </span>
                </button>
              )}
              {showFooter && (
                <div className="reply-metrics-wrap">
                  <button
                    type="button"
                    className={`reply-metrics-bar mono ${canOpenTrace ? 'clickable' : ''}`}
                    onClick={() => {
                      if (canOpenTrace && resolvedTraceId && onOpenMessageTrace) {
                        onOpenMessageTrace(resolvedTraceId)
                      }
                    }}
                    disabled={!canOpenTrace}
                    title={metricsTooltip}
                    data-testid={`reply-metrics-${ev.id}`}
                  >
                    <span className="reply-metrics-items">
                      {resolvedMetrics?.status === 'running' && <span className="spin" />}
                      {metricSegments.length > 0 ? (
                        metricSegments.map((seg, i) => (
                          <React.Fragment key={seg}>
                            {i > 0 && <span className="reply-metrics-sep">·</span>}
                            <span className={seg.startsWith('缓存 ') ? 'reply-metrics-cache' : undefined}>
                              {seg}
                            </span>
                          </React.Fragment>
                        ))
                      ) : resolvedMetrics?.status === 'running' ? (
                        <span>统计更新中…</span>
                      ) : (
                        <span>执行轨迹</span>
                      )}
                    </span>
                    {canOpenTrace && (
                      <span className="reply-metrics-hint">查看 Trace ↗</span>
                    )}
                  </button>
                </div>
              )}
            </div>
          )
        })}

        {optimisticMessages.map((om) => (
          <div key={om.clientId} className="turn user" data-testid="optimistic-message">
            <div className="user-msg">{om.text}</div>
            <div className="turn-head">
              {om.status === 'sending' ? (
                <>
                  <span className="spin" />
                  <span>投递中…</span>
                </>
              ) : (
                <span style={{ color: 'var(--red)' }}>投递失败：{om.error}</span>
              )}
            </div>
          </div>
        ))}

        {attentionTickets.map((t) => {
          const qText = t.question?.text ?? t.attention ?? ''
          const qId = t.question?.id ?? ''
          return (
            <div key={`attn-${t.id}`} className="turn">
              <div className="attn-strip" data-testid={`attention-banner-${t.id}`}>
                <div style={{ fontWeight: 600, color: 'var(--amber)' }}>
                  待你确认 · {t.id} {qId ? `(${qId})` : ''}
                </div>
                <div>{qText}</div>
                <div>
                  <button
                    type="button"
                    className="flat-btn primary"
                    style={{ height: 28 }}
                    onClick={() => onStartDirected(t.id)}
                    data-testid={`answer-btn-${t.id}`}
                  >
                    定向答复 (Ctrl+R)
                  </button>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    )
  },
)
