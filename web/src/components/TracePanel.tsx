import React, { useEffect, useMemo, useState } from 'react'
import {
  ALL_ROLES,
  type DebugTraceDetail,
  type DebugTraceSummary,
  type InitiativeDetailResponse,
  type RepoSummary,
  type Role,
  type RoleLatencyMetrics,
  type TraceResponse,
  type WorkbenchView,
} from '../types.ts'
import { formatClockTime } from '../utils/id.ts'
import {
  computeCacheHitRate,
  formatCachePct,
  formatJson,
  formatMs,
  formatTokens,
  formatUsageBreakdown,
  sourceLabel,
  statusDot,
  statusLabel,
  summarizeToolArgs,
} from '../utils/traceFormat.ts'

export interface TracePanelProps {
  activeRepo: RepoSummary | null
  workbench?: WorkbenchView | null
  usageByRole?: Partial<Record<Role, number>>
  latencyByRole?: Partial<Record<Role, RoleLatencyMetrics>>
  activeInitiativeDetail?: InitiativeDetailResponse | null
  traceByKey?: Record<string, TraceResponse>
  traces: DebugTraceSummary[]
  selectedId: string | null
  detail: DebugTraceDetail | null
  loadingList: boolean
  loadingDetail: boolean
  error: string | null
  viewMode: 'list' | 'detail'
  onViewModeChange: (mode: 'list' | 'detail') => void
  onSelectTrace: (traceId: string) => void
  onRefresh: () => void
  onExpandFullscreen: () => void
  onOpenInitiative?: (initiativeId: string) => void
  onOpenTicket?: (ticketId: string) => void
  onLoadInitiativeTrace?: (initiativeId: string) => Promise<TraceResponse | null>
}

const TRACE_ROLE_FILTERS = [
  { value: 'ALL', label: '全部' },
  { value: 'Main', label: 'Main' },
  { value: 'Design', label: 'Design' },
  { value: 'Worker', label: 'Worker' },
  { value: 'Evaluator', label: 'Evaluator' },
  { value: 'Researcher', label: 'Researcher' },
  { value: 'Verifier', label: 'Verifier' },
] as const

export const TracePanel: React.FC<TracePanelProps> = React.memo(function TracePanel({
  activeRepo,
  workbench = null,
  usageByRole = {},
  latencyByRole = {},
  activeInitiativeDetail = null,
  traceByKey = {},
  traces,
  selectedId,
  detail,
  loadingList,
  loadingDetail,
  error,
  viewMode,
  onViewModeChange,
  onSelectTrace,
  onRefresh,
  onExpandFullscreen,
  onOpenInitiative,
  onOpenTicket,
  onLoadInitiativeTrace,
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [componentFilter, setComponentFilter] = useState<string>('ALL')
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [telemetryOpen, setTelemetryOpen] = useState(true)
  const [loadingInitTrace, setLoadingInitTrace] = useState(false)

  // Reset inline expansion when switching to a different trace
  useEffect(() => {
    setExpandedKey(null)
  }, [detail?.summary.id])

  const filteredTraces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const filterLower = componentFilter.toLowerCase()
    return traces.filter((t) => {
      if (componentFilter !== 'ALL') {
        const compMatch = t.components.some((c) => c.toLowerCase().includes(filterLower))
        const roleMatch = t.models.some((m) => m.role.toLowerCase().includes(filterLower))
        if (!compMatch && !roleMatch) return false
      }
      if (!q) return true
      const haystack = [
        t.question,
        t.id,
        t.routeKind ?? '',
        t.initiative?.title ?? '',
        t.initiative?.slug ?? '',
        ...t.components,
        ...t.models.map((m) => `${m.role} ${m.model}`),
        ...Object.keys(t.toolCounts),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [traces, searchQuery, componentFilter])

  const roleUsageMerged = useMemo(() => {
    const out: Record<Role, number> = {
      main: 0,
      design: 0,
      worker: 0,
      evaluator: 0,
      researcher: 0,
      'verifier-test': 0,
      'verifier-check': 0,
    }
    for (const r of ALL_ROLES) {
      out[r] = workbench?.usageByRole?.[r] ?? usageByRole[r] ?? workbench?.tokens?.[r] ?? 0
    }
    return out
  }, [usageByRole, workbench?.tokens, workbench?.usageByRole])

  const roleLatencyByTrace = useMemo(() => {
    const out: Partial<Record<Role, number>> = {}
    if (detail) {
      for (const turn of detail.turns) {
        const r = turn.role as Role
        if (ALL_ROLES.includes(r) && typeof turn.durationMs === 'number') {
          out[r] = (out[r] ?? 0) + turn.durationMs
        }
      }
    }
    return out
  }, [detail])

  const roleLatencyMerged = useMemo(() => {
    const out: Partial<Record<Role, RoleLatencyMetrics>> = {}
    for (const r of ALL_ROLES) {
      const m = workbench?.latencyByRole?.[r] ?? latencyByRole[r]
      if (m && (m.count > 0 || m.totalDurationMs > 0)) {
        out[r] = m
      }
    }
    return out
  }, [latencyByRole, workbench?.latencyByRole])

  const linkedInitId = detail?.summary.initiative?.id ?? activeInitiativeDetail?.initiative.id ?? null
  const linkedInitTrace = linkedInitId ? traceByKey[`init:${linkedInitId}`] : undefined
  const linkedEvals = linkedInitTrace?.evals ?? activeInitiativeDetail?.evals ?? []
  const linkedWaivers = linkedInitTrace?.waivers ?? activeInitiativeDetail?.waivers ?? []
  const linkedRevisions = linkedInitTrace?.revisions ?? activeInitiativeDetail?.revisions ?? []
  const linkedIntegrationBranch =
    linkedInitTrace?.integrationBranch ?? activeInitiativeDetail?.integrationBranch ?? null
  const sdlcSource = linkedInitTrace?.sdlcSource ?? workbench?.sdlcSource ?? activeInitiativeDetail?.sdlcSource

  const supersedeChains = useMemo(() => {
    const seen = new Set<string>()
    const chains: Array<{
      oldTicketId: string
      newTicketId: string
      deliverableId?: string | null
      oldRevisionId?: string | null
      newRevisionId?: string | null
    }> = []
    const addLink = (
      oldTicketId: string,
      newTicketId: string,
      deliverableId?: string | null,
      oldRevisionId?: string | null,
      newRevisionId?: string | null,
    ) => {
      const k = `${oldTicketId}->${newTicketId}`
      if (seen.has(k)) return
      seen.add(k)
      chains.push({ oldTicketId, newTicketId, deliverableId, oldRevisionId, newRevisionId })
    }
    const wbTickets = workbench?.tickets ?? []
    const wbById = new Map(wbTickets.map((t) => [t.id, t]))
    for (const t of wbTickets) {
      if (t.supersededByTicketId) {
        const rep = wbById.get(t.supersededByTicketId)
        addLink(t.id, t.supersededByTicketId, t.deliverableId, t.revisionId, rep?.revisionId)
      }
      if (t.supersedesTicketId) {
        const old = wbById.get(t.supersedesTicketId)
        addLink(t.supersedesTicketId, t.id, t.deliverableId, old?.revisionId, t.revisionId)
      }
    }
    for (const lt of activeInitiativeDetail?.tickets ?? []) {
      if (lt.supersededByTicketId) {
        addLink(lt.ticketId, lt.supersededByTicketId, lt.deliverableId, lt.revisionId, null)
      }
      if (lt.supersedesTicketId) {
        addLink(lt.supersedesTicketId, lt.ticketId, lt.deliverableId, null, lt.revisionId)
      }
    }
    for (const trTicket of linkedInitTrace?.tickets ?? []) {
      if (trTicket.deliverable?.supersededByTicketId) {
        addLink(
          trTicket.id,
          trTicket.deliverable.supersededByTicketId,
          trTicket.deliverable.deliverableId,
          trTicket.deliverable.revisionId,
          null,
        )
      }
      if (trTicket.supersedesTicketId) {
        addLink(
          trTicket.supersedesTicketId,
          trTicket.id,
          trTicket.deliverable?.deliverableId,
          null,
          trTicket.deliverable?.revisionId,
        )
      }
    }
    return chains
  }, [activeInitiativeDetail?.tickets, linkedInitTrace?.tickets, workbench?.tickets])

  const maxToolDuration = useMemo(() => {
    if (!detail) return 1
    let max = 1
    for (const turn of detail.turns) {
      for (const tool of turn.tools) {
        if (typeof tool.durationMs === 'number' && tool.durationMs > max) {
          max = tool.durationMs
        }
      }
    }
    return max
  }, [detail])

  const copyPayload = (label: string, value: unknown) => {
    const text = formatJson(value)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopiedKey(label)
        setTimeout(() => setCopiedKey((cur) => (cur === label ? null : cur)), 1500)
      })
    }
  }

  if (!activeRepo) {
    return (
      <div className="trace-empty" data-testid="trace-panel">
        暂无受信任仓库
      </div>
    )
  }

  if (activeRepo.legacy) {
    return (
      <div className="trace-empty" data-testid="trace-panel">
        兼容模式 (legacy) 暂不支持调用链 Trace 观测。
      </div>
    )
  }

  if (activeRepo.state === 'stopped' || activeRepo.state === 'error') {
    return (
      <div className="trace-empty" data-testid="trace-panel">
        当前仓库后台未连接，拉起后即可查看调用链 Trace。
      </div>
    )
  }

  const showDetail = viewMode === 'detail' && Boolean(selectedId || detail)
  const summaryUsage = detail?.summary.usage ?? null
  const summaryCachePct = formatCachePct(
    computeCacheHitRate(summaryUsage?.inputTokens, summaryUsage?.cachedInputTokens, summaryUsage?.cacheHitRate),
  )
  const summaryBreakdown = formatUsageBreakdown(summaryUsage)

  return (
    <div className="trace-panel" data-testid="trace-panel">
      <div className="sticky-bar trace-panel-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {showDetail ? (
            <button
              type="button"
              className="flat-btn subtle"
              style={{ height: 26, padding: '0 8px', fontSize: 12 }}
              onClick={() => onViewModeChange('list')}
              data-testid="trace-panel-back"
            >
              ← 全部提问 ({traces.length})
            </button>
          ) : (
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-2)' }}>
              提问调用链 ({traces.length})
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            disabled={loadingList || loadingDetail}
            onClick={onRefresh}
            data-testid="trace-panel-refresh"
          >
            {loadingList || loadingDetail ? '刷新中…' : '刷新'}
          </button>
          <button
            type="button"
            className="flat-btn"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            onClick={onExpandFullscreen}
            title="全屏三栏对比查看请求参数与返回结果"
            data-testid="trace-expand-btn"
          >
            全屏 ↗
          </button>
        </div>
      </div>

      {!showDetail ? (
        <div className="trace-panel-list-wrap">
          <div className="trace-filter-box">
            <input
              type="text"
              className="trace-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选问题、工具、模型…"
              aria-label="筛选 Trace"
            />
            <div className="trace-filter-chips">
              {TRACE_ROLE_FILTERS.map((comp) => (
                <button
                  key={comp.value}
                  type="button"
                  className={`file-chip ${componentFilter === comp.value ? 'active' : ''}`}
                  style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                  onClick={() => setComponentFilter(comp.value)}
                  data-testid={`trace-filter-${comp.value.toLowerCase()}`}
                >
                  {comp.label}
                </button>
              ))}
            </div>
          </div>

          {(workbench?.usageByRole ||
            Object.keys(usageByRole).length > 0 ||
            Object.keys(roleLatencyMerged).length > 0 ||
            sdlcSource ||
            linkedEvals.length > 0 ||
            linkedWaivers.length > 0 ||
            linkedRevisions.length > 0 ||
            supersedeChains.length > 0) && (
            <div className="trace-telemetry-box" data-testid="trace-role-telemetry">
              <div className="trace-telemetry-head">
                <button
                  type="button"
                  className="flat-btn subtle compact-btn"
                  style={{ paddingLeft: 0 }}
                  onClick={() => setTelemetryOpen((p) => !p)}
                >
                  {telemetryOpen ? '▾' : '▸'} 7 角色观测与评测/豁免溯源
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {sdlcSource && (
                    <span className={`count-pill ${sdlcSource.available ? 'green' : 'red'}`}>
                      {sdlcSource.source ?? 'sdlc'}
                      {sdlcSource.revision ? ` @ ${sdlcSource.revision.slice(0, 7)}` : ''}
                    </span>
                  )}
                  {linkedInitId && onLoadInitiativeTrace && (
                    <button
                      type="button"
                      className="flat-btn subtle compact-btn"
                      disabled={loadingInitTrace}
                      onClick={async () => {
                        setLoadingInitTrace(true)
                        try {
                          await onLoadInitiativeTrace(linkedInitId)
                        } finally {
                          setLoadingInitTrace(false)
                        }
                      }}
                      data-testid="trace-load-init-audit-btn"
                    >
                      {loadingInitTrace ? '拉取中…' : '拉取主题审计'}
                    </button>
                  )}
                </div>
              </div>

              {telemetryOpen && (
                <>
                  <div className="trace-role-chips">
                    {ALL_ROLES.map((role) => {
                      const lat = roleLatencyMerged[role]
                      return (
                        <span
                          key={role}
                          className="count-pill mono"
                          data-testid={`trace-role-chip-${role}`}
                          title={`${role}: model=${workbench?.models?.[role] ?? 'default'}${lat ? `, turns=${lat.count}, total=${formatMs(lat.totalDurationMs)}` : ''}`}
                        >
                          {role}: {formatTokens(roleUsageMerged[role], true)}
                          {lat
                            ? ` · ${lat.avgDurationMs !== null ? formatMs(lat.avgDurationMs, true) : formatMs(lat.totalDurationMs, true)}`
                            : ''}
                          {workbench?.models?.[role] ? ` (${workbench.models[role]})` : ''}
                        </span>
                      )
                    })}
                  </div>

                  {(linkedEvals.length > 0 ||
                    linkedWaivers.length > 0 ||
                    linkedRevisions.length > 0 ||
                    (linkedIntegrationBranch && linkedIntegrationBranch.mode !== 'none') ||
                    supersedeChains.length > 0) && (
                    <div className="trace-audit-strip" data-testid="trace-eval-waiver-section">
                      {linkedRevisions.length > 0 && (
                        <div className="trace-audit-item mono" data-testid="trace-revisions-strip">
                          <span className="count-pill accent">revisions</span>
                          {linkedRevisions.map((rev) => (
                            <span
                              key={rev.id}
                              className={`count-pill ${
                                rev.status === 'approved'
                                  ? 'green'
                                  : rev.status === 'draft'
                                    ? 'amber'
                                    : ''
                              }`}
                            >
                              {rev.revisionId} ({rev.status})
                            </span>
                          ))}
                          {linkedIntegrationBranch && linkedIntegrationBranch.mode !== 'none' && (
                            <span className="count-pill accent">
                              branch: {linkedIntegrationBranch.branch} ({linkedIntegrationBranch.mode})
                            </span>
                          )}
                        </div>
                      )}
                      {supersedeChains.length > 0 && (
                        <div
                          className="trace-audit-item mono"
                          data-testid="trace-supersede-chain"
                        >
                          <span className="count-pill amber">替代链</span>
                          {supersedeChains.map((ch) => (
                            <span
                              key={`${ch.oldTicketId}->${ch.newTicketId}`}
                              className="trace-chain-link-group"
                            >
                              {ch.deliverableId && <span className="dim-meta">{ch.deliverableId}</span>}
                              {onOpenTicket ? (
                                <button
                                  type="button"
                                  className="trace-link-btn mono"
                                  onClick={() => onOpenTicket(ch.oldTicketId)}
                                  data-testid={`trace-chain-old-${ch.oldTicketId}`}
                                >
                                  {ch.oldTicketId}
                                  {ch.oldRevisionId ? `(${ch.oldRevisionId})` : ''}
                                </button>
                              ) : (
                                <span>{ch.oldTicketId}</span>
                              )}
                              <span>→</span>
                              {onOpenTicket ? (
                                <button
                                  type="button"
                                  className="trace-link-btn mono"
                                  onClick={() => onOpenTicket(ch.newTicketId)}
                                  data-testid={`trace-chain-new-${ch.newTicketId}`}
                                >
                                  {ch.newTicketId}
                                  {ch.newRevisionId ? `(${ch.newRevisionId})` : ''}
                                </button>
                              ) : (
                                <span>{ch.newTicketId}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                      {linkedEvals.slice(0, 3).map((ev) => (
                        <div key={ev.id} className="trace-audit-item mono">
                          <span
                            className={`count-pill ${
                              ev.verdict === 'READY'
                                ? 'green'
                                : ev.verdict === 'infra_error'
                                  ? 'red'
                                  : 'amber'
                            }`}
                          >
                            eval {ev.verdict}
                          </span>
                          <span>
                            {ev.docPath} · R{ev.round}
                            {ev.score !== null ? ` · ${ev.score}/100` : ''}
                          </span>
                          {ev.model && <span className="dim-meta">{ev.model}</span>}
                        </div>
                      ))}
                      {linkedWaivers.slice(0, 3).map((w) => (
                        <div key={w.id} className="trace-audit-item mono">
                          <span className="count-pill amber">waiver:{w.kind}</span>
                          <span>
                            {w.target} · {w.id} ({w.waivedBy})
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div className="trace-panel-scroll" data-testid="trace-panel-list">
            {error && (
              <div className="trace-inline-err mono" style={{ margin: '8px 10px' }}>
                读取 Trace 失败：{error}
              </div>
            )}
            {loadingList && traces.length === 0 ? (
              <div className="trace-empty">
                <span className="spin" /> 加载执行轨迹…
              </div>
            ) : filteredTraces.length === 0 ? (
              <div className="trace-empty">暂无匹配的提问调用链记录</div>
            ) : (
              <div className="trace-panel-items">
                {filteredTraces.map((item) => {
                  const active = item.id === selectedId
                  const cachePct = formatCachePct(
                    computeCacheHitRate(
                      item.usage?.inputTokens,
                      item.usage?.cachedInputTokens,
                      item.usage?.cacheHitRate,
                    ),
                  )
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`trace-q-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        onSelectTrace(item.id)
                        onViewModeChange('detail')
                      }}
                      data-testid={`trace-panel-item-${item.id}`}
                    >
                      <div className="trace-q-top">
                        <span className="trace-q-status">
                          {item.status === 'running' ? (
                            <span className="spin" />
                          ) : (
                            <span className={`dot ${statusDot(item.status)}`} />
                          )}
                          <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                            {formatClockTime(item.createdAt)}
                          </span>
                          {item.durationMs !== null && (
                            <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                              · {formatMs(item.durationMs, true)}
                            </span>
                          )}
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          {item.totalTokens > 0 ? `${formatTokens(item.totalTokens, true)} tok` : ''}
                          {cachePct ? ` · 缓存 ${cachePct}` : ''}
                          {item.totalToolCalls > 0 ? ` · ${item.totalToolCalls} tools` : ''}
                        </span>
                      </div>
                      <div className="trace-q-text">{item.question}</div>
                      <div className="trace-q-tags">
                        {item.components.map((c) => (
                          <span key={c} className="trace-comp-pill">
                            {c}
                          </span>
                        ))}
                        {item.routeKind && (
                          <span className="count-pill mono" style={{ fontSize: 10.5 }}>
                            {item.routeKind}
                          </span>
                        )}
                        {item.errorCount > 0 && (
                          <span className="count-pill red">!{item.errorCount}</span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="trace-panel-scroll trace-panel-detail" data-testid="trace-panel-detail">
          {error ? (
            <div className="trace-empty" style={{ color: 'var(--red)' }}>
              读取 Trace 失败：{error}
            </div>
          ) : loadingDetail && (!detail || detail.summary.id !== selectedId) ? (
            <div className="trace-empty">
              <span className="spin" /> 正在加载调用链详情…
            </div>
          ) : !detail ? (
            <div className="trace-empty">请选择一条提问以观测其执行轨迹</div>
          ) : (
            <>
              <div className="trace-summary-card">
                <div className="trace-summary-top">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="count-pill">{sourceLabel(detail.summary.source)}</span>
                    <span
                      className={`count-pill ${
                        detail.summary.status === 'completed'
                          ? 'green'
                          : detail.summary.status === 'failed'
                            ? 'red'
                            : detail.summary.status === 'running'
                              ? 'accent'
                              : 'amber'
                      }`}
                    >
                      {statusLabel(detail.summary.status)}
                    </span>
                    {detail.summary.routeKind && (
                      <span className="count-pill accent mono">route: {detail.summary.routeKind}</span>
                    )}
                    {detail.summary.durationMs !== null && (
                      <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                        总耗时 {formatMs(detail.summary.durationMs)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="trace-summary-q">{detail.summary.question}</div>

                {detail.summary.routeReason && (
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    路由理由：{detail.summary.routeReason}
                  </div>
                )}

                <div className="trace-kv-grid">
                  <div className="trace-kv-k">调用组件</div>
                  <div className="trace-pill-row" data-testid="trace-panel-components">
                    {detail.summary.components.map((comp, idx) => (
                      <React.Fragment key={comp}>
                        {idx > 0 && <span style={{ color: 'var(--text-3)', fontSize: 11 }}>→</span>}
                        <span className="trace-comp-pill strong">{comp}</span>
                      </React.Fragment>
                    ))}
                  </div>

                  <div className="trace-kv-k">使用模型</div>
                  <div className="trace-pill-row" data-testid="trace-panel-models">
                    {detail.summary.models.length > 0 ? (
                      detail.summary.models.map((m) => (
                        <span
                          key={`${m.component}-${m.provider}-${m.model}`}
                          className="count-pill mono"
                        >
                          {m.component}: {m.provider}/{m.model}
                        </span>
                      ))
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>暂无模型调用记录</span>
                    )}
                  </div>

                  <div className="trace-kv-k">资源消耗</div>
                  <div
                    style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}
                    data-testid="trace-panel-usage"
                  >
                    <div className="trace-pill-row mono" style={{ fontSize: 12, color: 'var(--text-2)' }}>
                      <span>{detail.summary.totalTokens.toLocaleString()} tokens</span>
                      {summaryCachePct && (
                        <span className="count-pill green">缓存 {summaryCachePct}</span>
                      )}
                      <span>· {detail.summary.totalToolCalls} tools</span>
                    </div>
                    {summaryBreakdown && (
                      <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        {summaryBreakdown}
                      </div>
                    )}
                    {Object.keys(roleLatencyByTrace).length > 0 && (
                      <div className="trace-pill-row mono" style={{ fontSize: 11 }}>
                        {(Object.entries(roleLatencyByTrace) as Array<[Role, number]>).map(
                          ([r, ms]) => (
                            <span key={r} className="count-pill mono">
                              {r}: {formatMs(ms, true)}
                            </span>
                          ),
                        )}
                      </div>
                    )}
                    {(detail.summary.initiative || detail.summary.ticketIds.length > 0) && (
                      <div className="trace-pill-row" style={{ marginTop: 2 }}>
                        {detail.summary.initiative && onOpenInitiative && (
                          <button
                            type="button"
                            className="trace-link-btn"
                            onClick={() => onOpenInitiative(detail.summary.initiative!.id)}
                          >
                            打开主题 {detail.summary.initiative.slug} →
                          </button>
                        )}
                        {detail.summary.ticketIds.map((tid) => {
                          const tInfo = workbench?.tickets.find((t) => t.id === tid)
                          return (
                            <React.Fragment key={tid}>
                              {onOpenTicket ? (
                                <button
                                  type="button"
                                  className="trace-link-btn"
                                  onClick={() => onOpenTicket(tid)}
                                >
                                  打开工单 {tid}
                                  {tInfo?.revisionId ? ` (${tInfo.revisionId})` : ''} →
                                </button>
                              ) : null}
                              {tInfo?.supersededByTicketId && onOpenTicket && (
                                <button
                                  type="button"
                                  className="count-pill amber mono"
                                  onClick={() => onOpenTicket(tInfo.supersededByTicketId!)}
                                  data-testid={`trace-detail-superseded-by-${tid}`}
                                >
                                  已被替代 → {tInfo.supersededByTicketId}
                                </button>
                              )}
                              {tInfo?.supersedesTicketId && onOpenTicket && (
                                <button
                                  type="button"
                                  className="count-pill mono"
                                  onClick={() => onOpenTicket(tInfo.supersedesTicketId!)}
                                  data-testid={`trace-detail-supersedes-${tid}`}
                                >
                                  替代旧单 {tInfo.supersedesTicketId} →
                                </button>
                              )}
                            </React.Fragment>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="trace-section-title">
                执行轨迹 ({detail.turns.length} 轮 · {detail.summary.totalToolCalls} 次工具 · 点击展开参数)
              </div>

              {detail.turns.length === 0 ? (
                <div className="trace-empty" style={{ padding: 16 }}>
                  尚未产生组件执行轮次（可能仍在排队等待调度）
                </div>
              ) : (
                detail.turns.map((turn, tIdx) => {
                  const turnKey = `turn::${turn.id}`
                  const turnExpanded = expandedKey === turnKey
                  const turnCachePct = formatCachePct(
                    computeCacheHitRate(
                      turn.usage?.inputTokens,
                      turn.usage?.cachedInputTokens,
                      turn.usage?.cacheHitRate,
                    ),
                  )
                  const turnBreakdown = formatUsageBreakdown(turn.usage)
                  return (
                    <div
                      key={turn.id}
                      className="trace-turn-card"
                      data-testid={`trace-panel-turn-${turn.role}-${tIdx}`}
                    >
                      <div className={`trace-turn-head-wrap ${turnExpanded ? 'selected' : ''}`}>
                        <button
                          type="button"
                          className="trace-turn-head"
                          onClick={() =>
                            setExpandedKey((cur) => (cur === turnKey ? null : turnKey))
                          }
                        >
                          <div className="trace-turn-head-l">
                            {turn.status === 'running' ? (
                              <span className="spin" />
                            ) : (
                              <span className={`dot ${statusDot(turn.status)}`} />
                            )}
                            <span className="trace-comp-pill strong">{turn.component}</span>
                            <span className="mono" style={{ fontWeight: 600, fontSize: 12 }}>
                              {turn.name}
                            </span>
                            {turn.model && (
                              <span className="count-pill mono" style={{ fontSize: 10.5 }}>
                                {turn.model}
                              </span>
                            )}
                          </div>
                          <div className="trace-turn-head-r mono">
                            {turn.tokens !== null && (
                              <span>{formatTokens(turn.tokens, true)} tok</span>
                            )}
                            {turnCachePct && (
                              <span style={{ color: 'var(--green)' }}>缓存 {turnCachePct}</span>
                            )}
                            <span>{formatMs(turn.durationMs, true)}</span>
                          </div>
                        </button>
                      </div>

                      {turn.error && (
                        <div className="trace-inline-err mono" style={{ margin: '6px 10px' }}>
                          异常：{turn.error}
                        </div>
                      )}

                      {turnExpanded && (
                        <div className="trace-inline-drawer">
                          <div className="trace-insp-meta">
                            <div className="trace-kv-k">角色 / 模型</div>
                            <div className="mono">
                              {turn.role} · {turn.provider ?? '—'}/{turn.model ?? '—'}
                            </div>
                            <div className="trace-kv-k">状态 / 耗时</div>
                            <div className="mono">
                              {statusLabel(turn.status)} · {formatMs(turn.durationMs)}
                            </div>
                            <div className="trace-kv-k">Token 统计</div>
                            <div className="mono">
                              {turn.tokens !== null ? turn.tokens.toLocaleString() : '—'}
                              {turnBreakdown ? ` (${turnBreakdown})` : ''}
                            </div>
                          </div>
                          <div className="trace-payload-block">
                            <div className="trace-payload-head">
                              <span>
                                轮次请求输入 (Turn Input)
                                {turn.requestTruncated ? ' · 已截断' : ''}
                              </span>
                              <button
                                type="button"
                                className="flat-btn subtle"
                                style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                                onClick={() => copyPayload(`panel-turn-${turn.id}`, turn.request)}
                              >
                                {copiedKey === `panel-turn-${turn.id}` ? '已复制' : '复制'}
                              </button>
                            </div>
                            <pre className="trace-pre mono" data-testid="trace-panel-inspector-request">
                              {formatJson(turn.request)}
                            </pre>
                          </div>
                        </div>
                      )}

                      {turn.tools.length > 0 && (
                        <div className="trace-tool-list">
                          {turn.tools.map((tool, idx) => {
                            const toolKey = `tool::${turn.id}::${tool.id}`
                            const isExpanded = expandedKey === toolKey
                            const argPreview = summarizeToolArgs(tool)
                            const pct =
                              typeof tool.durationMs === 'number'
                                ? Math.max(4, Math.min(100, Math.round((tool.durationMs / maxToolDuration) * 100)))
                                : 0
                            return (
                              <React.Fragment key={tool.id}>
                                <button
                                  type="button"
                                  className={`trace-tool-row compact ${isExpanded ? 'selected' : ''} ${
                                    tool.status === 'failed' ? 'err' : ''
                                  }`}
                                  onClick={() =>
                                    setExpandedKey((cur) => (cur === toolKey ? null : toolKey))
                                  }
                                  data-testid={`trace-panel-tool-${tool.tool}-${idx}`}
                                >
                                  <span className="trace-tool-idx mono">#{idx + 1}</span>
                                  <span className="trace-tool-st">
                                    {tool.status === 'failed' ? '!' : tool.status === 'running' ? <span className="spin" /> : '✓'}
                                  </span>
                                  <span className="trace-tool-name mono">{tool.tool}</span>
                                  <span className="trace-tool-arg mono" title={argPreview}>
                                    {argPreview}
                                  </span>
                                  <span className="trace-tool-lat">
                                    {pct > 0 && (
                                      <span className="trace-bar-track" style={{ width: 28 }}>
                                        <span className="trace-bar-fill" style={{ width: `${pct}%` }} />
                                      </span>
                                    )}
                                    <span className="mono">{formatMs(tool.durationMs, true)}</span>
                                  </span>
                                </button>

                                {isExpanded && (
                                  <div className="trace-inline-drawer">
                                    {tool.inferred && (
                                      <div className="trace-note">
                                        历史回放记录：由持久化工具回执推演。
                                      </div>
                                    )}
                                    <div className="trace-insp-meta">
                                      <div className="trace-kv-k">组件 / 模型</div>
                                      <div className="mono">
                                        {tool.component} · {tool.provider ?? '—'}/{tool.model ?? '—'}
                                      </div>
                                      <div className="trace-kv-k">状态 / 耗时</div>
                                      <div className="mono">
                                        {statusLabel(tool.status)} · {formatMs(tool.durationMs)}
                                      </div>
                                    </div>
                                    {tool.error && (
                                      <div className="trace-inline-err mono">错误：{tool.error}</div>
                                    )}
                                    <div className="trace-payload-block">
                                      <div className="trace-payload-head">
                                        <span>
                                          请求参数 (Arguments)
                                          {tool.requestTruncated ? ' · 已截断' : ''}
                                        </span>
                                        <button
                                          type="button"
                                          className="flat-btn subtle"
                                          style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                                          onClick={() => copyPayload(`panel-req-${tool.id}`, tool.request)}
                                        >
                                          {copiedKey === `panel-req-${tool.id}` ? '已复制' : '复制'}
                                        </button>
                                      </div>
                                      <pre className="trace-pre mono" data-testid="trace-panel-inspector-request">
                                        {formatJson(tool.request)}
                                      </pre>
                                    </div>
                                    <div className="trace-payload-block">
                                      <div className="trace-payload-head">
                                        <span>
                                          返回结果 (Response)
                                          {tool.responseTruncated ? ' · 已截断' : ''}
                                        </span>
                                        <button
                                          type="button"
                                          className="flat-btn subtle"
                                          style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                                          onClick={() => copyPayload(`panel-resp-${tool.id}`, tool.response)}
                                        >
                                          {copiedKey === `panel-resp-${tool.id}` ? '已复制' : '复制'}
                                        </button>
                                      </div>
                                      <pre className="trace-pre mono" data-testid="trace-panel-inspector-response">
                                        {formatJson(tool.response)}
                                      </pre>
                                    </div>
                                  </div>
                                )}
                              </React.Fragment>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })
              )}

              {detail.tests.length > 0 && (
                <div className="trace-extra-block">
                  <div className="trace-section-title">关联测试运行 ({detail.tests.length})</div>
                  {detail.tests.map((testRun) => (
                    <div key={testRun.id} className="trace-kv-row mono">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {testRun.command}
                      </span>
                      <span className={`count-pill ${testRun.status === 'passed' ? 'green' : 'red'}`}>
                        {testRun.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {detail.faults.length > 0 && (
                <div className="trace-extra-block">
                  <div className="trace-section-title" style={{ color: 'var(--red)' }}>
                    关联异常 ({detail.faults.length})
                  </div>
                  {detail.faults.map((f, idx) => (
                    <div key={`${f.owner}-${idx}`} className="trace-inline-err mono">
                      <strong>{f.owner}</strong> · {f.message}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
})
