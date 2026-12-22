import React, { useEffect, useMemo, useState } from 'react'
import type {
  ActivitySummary,
  DebugTraceSummary,
  InitiativeListItem,
  RepoSummary,
  WorkbenchTicket,
} from '../types.ts'
import { formatClockTime, formatDurationSec } from '../utils/id.ts'

export interface ActiveRunsBarProps {
  activeRepo: RepoSummary | null
  canUseInitiatives: boolean
  activities: ActivitySummary[]
  debugTraces?: DebugTraceSummary[]
  tickets: WorkbenchTicket[]
  initiatives: InitiativeListItem[]
  onOpenInitiativeArtifact: (initiativeId: string) => void
  onOpenMessageTrace?: (traceId: string) => void
  onPauseTicket: (ticketId: string) => void
}

/**
 * Filter out low-level protocol echoes, cumulative token counters, and redundant
 * wrapper lifecycle events from the live pinned progress strip.
 * Raw records remain intact in ControlPanel ("过程") and Trace for full debugging.
 */
export function isLowLevelActivityNoise(step: ActivitySummary): boolean {
  if (step.status === 'failed' || step.status === 'error' || step.kind === 'error') {
    return false
  }
  const s = step.summary.trim()
  if (!s) return true
  if (/^Token usage:/i.test(s)) return true
  if (/^(Started|Completed)\s+userMessage\b/i.test(s)) return true
  if (/^Exploring initiative:/i.test(s)) return true
  if (/^(Routed message to initiative:|Queued user message to initiative\b)/i.test(s)) return true
  if (/^(Evaluating candidate|Worker turn started)$/i.test(s)) return true
  return false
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
    <span className="mono active-run-timer">
      {formatDurationSec(elapsedSec)}
    </span>
  )
}

export interface ActiveRunGroup {
  owner: string
  visibleItems: ActivitySummary[]
  currentStep: ActivitySummary | null
  ticket?: WorkbenchTicket
  isInitiative: boolean
  initId: string | null
  initItem?: InitiativeListItem
  active: boolean
  failed: boolean
  paused: boolean
  startedAt: number
  endedAt?: number
  latestTraceId: string | null
}

export function deriveActiveRunGroups(params: {
  activities: ActivitySummary[]
  debugTraces: DebugTraceSummary[]
  tickets: WorkbenchTicket[]
  initiatives: InitiativeListItem[]
}): ActiveRunGroup[] {
  const { activities, debugTraces, tickets, initiatives } = params
  if (!activities.length) return []

  const ticketById = new Map<string, WorkbenchTicket>()
  for (const t of tickets) ticketById.set(t.id, t)

  const initiativeById = new Map<string, InitiativeListItem>()
  for (const init of initiatives) {
    initiativeById.set(init.id, init)
    initiativeById.set(init.slug, init)
  }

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
        latest &&
          latest.kind === 'lifecycle' &&
          latest.status === 'completed' &&
          /^Turn\s+/i.test(latest.summary),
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

      const filtered = runItems.filter((step) => !isLowLevelActivityNoise(step))
      const visibleItems = filtered.slice(-8)
      const currentStep = visibleItems[visibleItems.length - 1] ?? null

      return {
        owner,
        visibleItems,
        currentStep,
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
    // Completed execution records live in the Trace panel & reply metrics bar; only show live/paused/failed runs pinned at top
    .filter((g) => g.active || g.paused || g.failed)
}

export const ActiveRunsBar: React.FC<ActiveRunsBarProps> = React.memo(function ActiveRunsBar({
  activeRepo,
  canUseInitiatives,
  activities,
  debugTraces = [],
  tickets,
  initiatives,
  onOpenInitiativeArtifact,
  onOpenMessageTrace,
  onPauseTicket,
}) {
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({})

  const groups = useMemo(
    () => deriveActiveRunGroups({ activities, debugTraces, tickets, initiatives }),
    [activities, debugTraces, initiatives, tickets],
  )

  if (
    !activeRepo ||
    activeRepo.state === 'stopped' ||
    activeRepo.state === 'starting' ||
    activeRepo.state === 'error' ||
    groups.length === 0
  ) {
    return null
  }

  return (
    <div
      className="active-runs-bar"
      role="region"
      aria-label="运行中的后台任务"
      data-testid="active-runs-bar"
    >
      <div className="active-runs-inner">
        {groups.map((group) => {
          const runKey = `${activeRepo.repoKey}::${group.owner}`
          const isExpanded = expandedRuns[runKey] ?? group.failed
          const canPause = Boolean(group.ticket && group.active && !group.paused)
          let title = ''
          if (group.owner === 'main') {
            title = group.active
              ? 'Main 正在评估路由…'
              : group.failed
                ? 'Main 执行异常'
                : 'Main 路由评估'
          } else if (group.isInitiative) {
            const label = group.initItem?.title || group.initId || '主题'
            title = group.active
              ? `Design · ${label}`
              : group.failed
                ? `Design 异常 · ${label}`
                : `Design · ${label}`
          } else {
            title = group.active
              ? `${group.owner} · 实时推进中…`
              : group.failed
                ? `${group.owner} · 执行异常`
                : group.paused
                  ? `${group.owner} · 已暂停`
                  : group.owner
          }

          const inlineSummary =
            group.currentStep?.summary ?? (group.active ? '推进中…' : '')
          const showInlineSummary = Boolean(
            inlineSummary && (!isExpanded || group.visibleItems.length === 0),
          )

          return (
            <div
              key={`sse-${group.owner}`}
              className={`active-run-row ${group.failed ? 'failed' : group.paused ? 'paused' : 'running'}`}
              data-testid={`sse-timeline-${group.owner}`}
            >
              <div className="active-run-head">
                <button
                  type="button"
                  className="active-run-toggle-area"
                  disabled={group.visibleItems.length === 0}
                  onClick={() => {
                    if (group.visibleItems.length === 0) return
                    setExpandedRuns((prev) => ({
                      ...prev,
                      [runKey]: !isExpanded,
                    }))
                  }}
                  aria-expanded={group.visibleItems.length > 0 ? isExpanded : undefined}
                  title={
                    group.visibleItems.length > 0
                      ? isExpanded
                        ? '点击收起执行步骤'
                        : '点击展开执行步骤'
                      : title
                  }
                >
                  {group.active ? (
                    <span className="spin" />
                  ) : group.failed ? (
                    <span className="dot red" />
                  ) : (
                    <span className="dot amber" />
                  )}
                  <strong className="active-run-title">{title}</strong>
                  {showInlineSummary && (
                    <>
                      <span className="active-run-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="active-run-step">{inlineSummary}</span>
                    </>
                  )}
                </button>

                <div className="active-run-actions">
                  <Stopwatch
                    active={group.active}
                    startedAt={group.startedAt}
                    endedAt={group.endedAt}
                  />
                  {canPause && (
                    <button
                      type="button"
                      className="flat-btn subtle active-run-btn"
                      onClick={() => onPauseTicket(group.owner)}
                      data-testid={`sse-pause-${group.owner}`}
                    >
                      暂停
                    </button>
                  )}
                  {group.isInitiative && group.initId && canUseInitiatives && (
                    <button
                      type="button"
                      className="flat-btn subtle active-run-btn accent"
                      onClick={() => onOpenInitiativeArtifact(group.initId!)}
                    >
                      查看文档
                    </button>
                  )}
                  {onOpenMessageTrace && !activeRepo.legacy && group.latestTraceId && (
                    <button
                      type="button"
                      className="flat-btn subtle mono active-run-btn"
                      onClick={() => onOpenMessageTrace(group.latestTraceId!)}
                      data-testid={`sse-trace-${group.owner}`}
                    >
                      Trace ↗
                    </button>
                  )}
                  {group.visibleItems.length > 0 && (
                    <button
                      type="button"
                      className="flat-btn subtle active-run-btn"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedRuns((prev) => ({
                          ...prev,
                          [runKey]: !isExpanded,
                        }))
                      }
                      data-testid={`sse-expand-${group.owner}`}
                    >
                      {isExpanded ? '收起 ▴' : `展开 ${group.visibleItems.length} ▾`}
                    </button>
                  )}
                </div>
              </div>

              {isExpanded && group.visibleItems.length > 0 && (
                <div className="active-run-body">
                  <div className="sse-steps">
                    {group.visibleItems.map((step) => {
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
                            <span className="active-run-step-icon">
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
                  {group.active && (
                    <div className="active-run-footnote">
                      {group.isInitiative
                        ? '独立零 Shell 探索中 · 仅只读源码并写入受控 Markdown 目录'
                        : '可切库或关页继续后台推进'}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
})
