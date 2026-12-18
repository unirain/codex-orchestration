import React, { useEffect, useMemo, useState } from 'react'
import type {
  ActivitySummary,
  ChatEvent,
  OptimisticMessage,
  RepoSummary,
  WorkbenchTicket,
} from '../types.ts'
import { formatClockTime, formatDurationSec } from '../utils/id.ts'
import { renderSafeMarkdown } from '../utils/markdown.ts'

export interface ConversationStreamProps {
  activeRepo: RepoSummary | null
  chatEvents: ChatEvent[]
  optimisticMessages: OptimisticMessage[]
  activities: ActivitySummary[]
  tickets: WorkbenchTicket[]
  activating: boolean
  activationSteps: string[]
  onActivateRepo: (repoKey: string) => void
  onOpenTicketArtifact: (ticketId: string) => void
  onPauseTicket: (ticketId: string) => void
  onStartDirected: (ticketId: string) => void
}

const Stopwatch: React.FC<{ active: boolean; startedAt: number }> = ({ active, startedAt }) => {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])

  const elapsedSec = Math.max(0, Math.floor((now - startedAt) / 1000))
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
    chatEvents,
    optimisticMessages,
    activities,
    tickets,
    activating,
    activationSteps,
    onActivateRepo,
    onOpenTicketArtifact,
    onPauseTicket,
    onStartDirected,
  }) {
    const [collapsedRuns, setCollapsedRuns] = useState<Record<string, boolean>>({})

    const ticketById = useMemo(() => {
      const m = new Map<string, WorkbenchTicket>()
      for (const t of tickets) m.set(t.id, t)
      return m
    }, [tickets])

    const activityGroups = useMemo(() => {
      if (!activities.length) return []
      const byOwner = new Map<string, ActivitySummary[]>()
      for (const act of activities) {
        const list = byOwner.get(act.owner) ?? []
        list.push(act)
        byOwner.set(act.owner, list)
      }
      return Array.from(byOwner.entries()).map(([owner, items]) => {
        const latest = items[items.length - 1]
        const ticket = ticketById.get(owner)
        const isTicketRunning = ticket?.status === 'running' && !ticket.pauseCause
        const hasRunningStep = items.some(
          (it) => it.status === 'started' || it.status === 'running' || it.status === 'in_progress',
        )
        const active = Boolean(isTicketRunning || hasRunningStep)
        const paused = Boolean(ticket?.pauseCause || ticket?.status === 'paused')
        const startedAt = items[0]?.startedAt ?? Date.now()
        return {
          owner,
          items: items.slice(-6),
          totalCount: items.length,
          latest,
          ticket,
          active,
          paused,
          startedAt,
        }
      })
    }, [activities, ticketById])

    const attentionTickets = useMemo(
      () => tickets.filter((t) => Boolean(t.question || t.attention)),
      [tickets],
    )

    if (!activeRepo) {
      return (
        <div className="stream" data-testid="conversation-stream">
          <div style={{ margin: 'auto', color: 'var(--text-3)', fontSize: 13.5 }}>
            暂未发现受信任仓库配置，请检查本机配置后重试。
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
            当前仓库运行旧版后台（兼容模式 legacy）：{activeRepo.legacyReason || '不支持 Phase A workbench/activity/changes/review/retry/grant-check 扩展命令'}，仅保留基础对话与状态查看。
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
            已连接 <span className="mono">{activeRepo.repository}</span>，在下方输入需求或问题开始对话。
          </div>
        )}

        {chatEvents.map((ev) => {
          if (ev.kind === 'user' || ev.kind === 'answer') {
            return (
              <div key={`${ev.seq}-${ev.id}`} className="turn user">
                <div className="user-msg">{ev.text}</div>
              </div>
            )
          }
          const linkedTicket = ev.ticket ? ticketById.get(ev.ticket) : undefined
          const tagLabel =
            ev.kind === 'accepted'
              ? ev.ticket
                ? `已接单 · ${ev.ticket}`
                : '已接单'
              : ev.ticket
                ? `工单 · ${ev.ticket}`
                : 'Agent'
          return (
            <div key={`${ev.seq}-${ev.id}`} className="turn">
              <div className="turn-head">
                <span className={`turn-tag ${ev.ticket ? 'accent' : ''}`}>{tagLabel}</span>
                {linkedTicket && <span>{linkedTicket.status}</span>}
              </div>
              <SafeMarkdownContent text={ev.text} />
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
          const isCollapsed = collapsedRuns[group.owner] ?? !group.active
          const done = !group.active && !group.paused
          const canPause = Boolean(group.ticket && group.active && !group.paused)
          const title =
            group.owner === 'main'
              ? group.active
                ? 'Main 正在评估路由…'
                : 'Main 路由评估记录'
              : group.active
                ? `${group.owner} · 实时推进中…`
                : group.paused
                  ? `${group.owner} · 已暂停`
                  : `${group.owner} · 最近执行过程`

          return (
            <div key={`sse-${group.owner}`} className="turn" data-testid={`sse-timeline-${group.owner}`}>
              <div className={`sse-live ${done ? 'done' : ''} ${group.paused ? 'paused' : ''}`}>
                <div className="sse-head">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {group.active ? (
                      <span className="spin" />
                    ) : group.paused ? (
                      <span className="dot amber" />
                    ) : (
                      <span className="dot green" />
                    )}
                    <strong>{title}</strong>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Stopwatch active={group.active} startedAt={group.startedAt} />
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
                    可切库或关页继续后台推进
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
