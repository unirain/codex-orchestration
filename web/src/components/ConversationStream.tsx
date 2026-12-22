import React, { useEffect, useMemo, useState } from 'react'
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
import { formatClockTime, formatDurationSec } from '../utils/id.ts'
import { renderSafeMarkdown } from '../utils/markdown.ts'
import {
  computeCacheHitRate,
  formatCachePct,
  formatMs,
  formatReplyMetricsTooltip,
  formatTokens,
  summaryToMetrics,
} from '../utils/traceFormat.ts'

export interface ConversationStreamProps {
  activeRepo: RepoSummary | null
  canUseInitiatives: boolean
  chatEvents: ChatEvent[]
  optimisticMessages: OptimisticMessage[]
  activities: ActivitySummary[]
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
  onPauseTicket: (ticketId: string) => void
  onStartDirected: (ticketId: string) => void
}

const Stopwatch: React.FC<{ active: boolean; startedAt: number; endedAt?: number }> = ({
  active,
  startedAt,
  endedAt,
}) => {
  const [now, setNow] = useState(() => endedAt ?? Date.now())

  useEffect(() => {
    if (!active) {
      if (endedAt !== undefined) setNow(endedAt)
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active, endedAt])

  const refTime = active ? now : (endedAt ?? now)
  const elapsedSec = Math.max(0, Math.floor((refTime - startedAt) / 1000))
  return (
    <span className="mono" style={{ color: 'var(--text-3)' }}>
      {formatDurationSec(elapsedSec)}
    </span>
  )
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
    activities,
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
    onPauseTicket,
    onStartDirected,
  }) {
    const [collapsedRuns, setCollapsedRuns] = useState<Record<string, boolean>>({})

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

    const activityGroups = useMemo(() => {
      if (!activities.length) return []
      const byOwner = new Map<string, ActivitySummary[]>()
      for (const act of activities) {
        const list = byOwner.get(act.owner) ?? []
        list.push(act)
        byOwner.set(act.owner, list)
      }
      const isStepRunning = (it: ActivitySummary) =>
        it.status === 'started' || it.status === 'running' || it.status === 'in_progress'
      const isTurnTerminal = (it: ActivitySummary) =>
        it.kind === 'lifecycle' &&
        (it.status === 'completed' || it.status === 'failed' || it.status === 'error') &&
        /^Turn\s+/i.test(it.summary)

      return Array.from(byOwner.entries())
        .map(([owner, allItems]) => {
          // Scope timeline & stopwatch to the current/latest run instead of spanning prior completed turns
          let runStartIdx = 0
          for (let i = allItems.length - 1; i >= 0; i--) {
            if (isTurnTerminal(allItems[i])) {
              if (i < allItems.length - 1) {
                runStartIdx = i + 1
              } else {
                // Find start of this most recently terminated run (after the prior terminal boundary)
                let prevTerm = -1
                for (let j = i - 1; j >= 0; j--) {
                  if (isTurnTerminal(allItems[j])) {
                    prevTerm = j
                    break
                  }
                }
                runStartIdx = prevTerm + 1
              }
              break
            }
          }
          const runItems = allItems.slice(runStartIdx)
          const latest = runItems[runItems.length - 1]
          const ticket = ticketById.get(owner)
          const isInitiative = owner.startsWith('initiative:')
          const initId = isInitiative ? owner.slice('initiative:'.length) : null
          const initItem = initId ? initiativeById.get(initId) : undefined
          const isTicketRunning = ticket?.status === 'running' && !ticket.pauseCause
          const isInitRunning = Boolean(initItem?.running)
          const failed = Boolean(latest && (latest.status === 'failed' || latest.status === 'error'))
          const endedWithTerminalLifecycle = Boolean(
            latest && latest.kind === 'lifecycle' && latest.status === 'completed' && /^Turn\s+/i.test(latest.summary),
          )
          const hasRunningStep = !endedWithTerminalLifecycle && runItems.some(isStepRunning)
          const active = Boolean(isTicketRunning || isInitRunning || (hasRunningStep && !failed))
          const paused = Boolean(ticket?.pauseCause || ticket?.status === 'paused')
          const startedAt = runItems[0]?.startedAt ?? Date.now()
          const endedAt = active ? undefined : (latest?.endedAt ?? latest?.startedAt)
          const latestTraceId = isInitiative
            ? (debugTraces.find(
                (tr) => tr.initiative?.id === initId || tr.initiative?.slug === initId,
              )?.id ?? null)
            : ticket
              ? (debugTraces.find((tr) => tr.ticketIds.includes(ticket.id))?.id ?? null)
              : (debugTraces[0]?.id ?? null)
          return {
            owner,
            items: runItems.slice(-6),
            totalCount: runItems.length,
            latest,
            ticket,
            isInitiative,
            initId,
            initItem,
            active,
            failed,
            paused,
            startedAt,
            endedAt,
            latestTraceId,
          }
        })
        // Completed execution records live in the Trace panel & reply metrics bar; only show live/paused/failed runs inline
        .filter((g) => g.active || g.paused || g.failed)
    }, [activities, debugTraces, initiativeById, ticketById])

    const attentionTickets = useMemo(
      () => tickets.filter((t) => Boolean(t.question || t.attention)),
      [tickets],
    )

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
      <div className="stream" data-testid="conversation-stream">
        {activeRepo.legacy && (
          <div className="legacy-banner" data-testid="legacy-notice">
            当前仓库运行旧版后台（兼容模式 legacy）：{activeRepo.legacyReason || '不支持 Phase A/B 扩展命令（Diff、主题文档、活动流、重试与 grant-check）'}，仅保留基础对话与状态查看。
          </div>
        )}

        {chatEvents.length === 0 && optimisticMessages.length === 0 && activityGroups.length === 0 && (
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
          const matchedTrace = !isInitiativeRoutingNotice
            ? ((ev.traceId ? traceById.get(ev.traceId) : undefined) ??
              traceByOutputMsgId.get(ev.id) ??
              fallbackTraceByEventId.get(ev.id))
            : undefined
          const resolvedTraceId = !isInitiativeRoutingNotice
            ? (matchedTrace?.id ?? ev.traceId ?? null)
            : null
          const resolvedMetrics: ChatEventMetrics | null = !isInitiativeRoutingNotice
            ? (matchedTrace ? summaryToMetrics(matchedTrace) : (ev.metrics ?? null))
            : null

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
            !isInitiativeRoutingNotice &&
            (metricSegments.length > 0 ||
              resolvedMetrics?.status === 'running' ||
              canOpenTrace)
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
              {ev.initiative && canUseInitiatives && ev.kind !== 'notice' && (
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

        {activityGroups.map((group) => {
          const isCollapsed = collapsedRuns[group.owner] ?? (!group.active && !group.failed)
          const done = !group.active && !group.paused && !group.failed
          const canPause = Boolean(group.ticket && group.active && !group.paused)
          let title = ''
          if (group.owner === 'main') {
            title = group.active
              ? 'Main 正在评估路由…'
              : group.failed
                ? 'Main 执行异常'
                : 'Main 路由评估记录'
          } else if (group.isInitiative) {
            const label = group.initItem?.title || group.initId || '主题'
            title = group.active
              ? `Design 探索「${label}」推进中…`
              : group.failed
                ? `Design 探索「${label}」异常`
                : `Design 探索「${label}」记录`
          } else {
            title = group.active
              ? `${group.owner} · 实时推进中…`
              : group.failed
                ? `${group.owner} · 执行异常`
                : group.paused
                  ? `${group.owner} · 已暂停`
                  : `${group.owner} · 最近执行过程`
          }

          return (
            <div key={`sse-${group.owner}`} className="turn" data-testid={`sse-timeline-${group.owner}`}>
              <div
                className={`sse-live ${done ? 'done' : ''} ${group.paused ? 'paused' : ''} ${group.failed ? 'failed' : ''}`}
              >
                <div className="sse-head">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {group.active ? (
                      <span className="spin" />
                    ) : group.failed ? (
                      <span className="dot red" />
                    ) : group.paused ? (
                      <span className="dot amber" />
                    ) : (
                      <span className="dot green" />
                    )}
                    <strong>{title}</strong>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Stopwatch active={group.active} startedAt={group.startedAt} endedAt={group.endedAt} />
                    {canPause && (
                      <button
                        type="button"
                        className="flat-btn subtle"
                        style={{ height: 24, padding: '0 7px', fontSize: 12 }}
                        onClick={() => onPauseTicket(group.owner)}
                        data-testid={`sse-pause-${group.owner}`}
                      >
                        暂停
                      </button>
                    )}
                    {group.isInitiative && group.initId && canUseInitiatives && (
                      <button
                        type="button"
                        className="flat-btn subtle"
                        style={{ height: 24, padding: '0 7px', fontSize: 12, color: 'var(--accent)' }}
                        onClick={() => onOpenInitiativeArtifact(group.initId!)}
                      >
                        查看文档
                      </button>
                    )}
                    {onOpenMessageTrace && !activeRepo.legacy && group.latestTraceId && (
                      <button
                        type="button"
                        className="flat-btn subtle mono"
                        style={{ height: 24, padding: '0 7px', fontSize: 11.5 }}
                        onClick={() => onOpenMessageTrace(group.latestTraceId!)}
                        data-testid={`sse-trace-${group.owner}`}
                      >
                        Trace ↗
                      </button>
                    )}
                    {!group.active && group.items.length > 0 && (
                      <button
                        type="button"
                        className="flat-btn subtle"
                        style={{ height: 24, padding: '0 7px', fontSize: 12 }}
                        onClick={() =>
                          setCollapsedRuns((prev) => ({
                            ...prev,
                            [group.owner]: !isCollapsed,
                          }))
                        }
                      >
                        {isCollapsed ? `展开 ${group.items.length} 步` : '收起'}
                      </button>
                    )}
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="sse-steps">
                    {group.items.map((step) => {
                      const isStepActive =
                        step.status === 'started' ||
                        step.status === 'running' ||
                        step.status === 'in_progress'
                      const isStepErr = step.status === 'failed' || step.status === 'error'
                      return (
                        <div
                          key={step.seq}
                          className={`sse-step ${isStepActive ? 'active' : ''}`}
                        >
                          <span className="sse-step-l">
                            <span
                              style={{
                                width: 14,
                                display: 'inline-flex',
                                justifyContent: 'center',
                              }}
                            >
                              {isStepErr ? '!' : isStepActive ? <span className="spin" /> : '✓'}
                            </span>
                            <span>{step.summary}</span>
                          </span>
                          <span
                            className="mono"
                            style={{ color: 'var(--text-3)', fontSize: 11.5 }}
                          >
                            {formatClockTime(step.endedAt ?? step.startedAt)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}

                {group.active && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                    {group.isInitiative
                      ? '独立零 Shell 探索中 · 仅只读源码并写入受控 Markdown 目录'
                      : '可切库或关页继续后台推进'}
                  </div>
                )}
              </div>
            </div>
          )
        })}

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
