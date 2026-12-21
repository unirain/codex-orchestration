import React, { useEffect, useMemo, useState } from 'react'
import type {
  DebugTraceDetail,
  DebugTraceStatus,
  DebugTraceSummary,
  DebugTraceToolSpan,
  DebugTraceTurnGroup,
} from '../types.ts'
import { formatClockTime } from '../utils/id.ts'

export interface TraceModalState {
  open: boolean
  repoKey: string
  repository: string
  loadingList: boolean
  loadingDetail: boolean
  traces: DebugTraceSummary[]
  selectedId: string | null
  detail: DebugTraceDetail | null
  error: string | null
}

export interface TraceModalProps {
  modal: TraceModalState
  onClose: () => void
  onRefresh: () => void
  onSelectTrace: (traceId: string) => void
  onOpenInitiative?: (initiativeId: string) => void
  onOpenTicket?: (ticketId: string) => void
}

type SelectedRecord =
  | { kind: 'turn'; turn: DebugTraceTurnGroup }
  | { kind: 'tool'; turn: DebugTraceTurnGroup; tool: DebugTraceToolSpan }
  | null

function statusDot(status: DebugTraceStatus): string {
  if (status === 'completed') return 'green'
  if (status === 'running') return 'accent'
  if (status === 'failed') return 'red'
  if (status === 'queued' || status === 'interrupted') return 'amber'
  return 'dim'
}

function statusLabel(status: DebugTraceStatus): string {
  if (status === 'completed') return '完成'
  if (status === 'running') return '运行中'
  if (status === 'failed') return '失败'
  if (status === 'queued') return '排队中'
  if (status === 'interrupted') return '已中断'
  return status
}

function sourceLabel(source: DebugTraceSummary['source']): string {
  if (source === 'initiative_followup') return '主题追问'
  if (source === 'answer') return '定向答复'
  return '对话提问'
}

function formatMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`
  const min = Math.floor(ms / 60_000)
  const sec = ((ms % 60_000) / 1000).toFixed(1)
  return `${min}m ${sec}s`
}

function formatTokens(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toLocaleString()
}

function formatJson(value: unknown): string {
  if (value === null || value === undefined) return '（无数据）'
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function summarizeToolArgs(tool: DebugTraceToolSpan): string {
  const req = tool.request
  if (req && typeof req === 'object' && !Array.isArray(req)) {
    const o = req as Record<string, unknown>
    if (typeof o.path === 'string') {
      const range =
        typeof o.startLine === 'number' || typeof o.endLine === 'number'
          ? `:${o.startLine ?? 1}-${o.endLine ?? ''}`
          : ''
      return `${o.path}${range}`
    }
    if (typeof o.query === 'string') return `"${o.query}"`
    if (typeof o.kind === 'string') {
      const extra = [o.mode, o.slug, o.title, o.ticketId].filter((v) => typeof v === 'string' && v).join(' · ')
      return extra ? `${o.kind} (${extra})` : o.kind
    }
    if (typeof o.command === 'string') return o.command
    if (typeof o.stage === 'string') return `stage=${o.stage}`
    if (typeof o.dir === 'string') return o.dir
    if (typeof o.prefix === 'string') return o.prefix
    const keys = Object.keys(o)
    if (keys.length > 0) {
      return keys
        .slice(0, 3)
        .map((k) => `${k}=${typeof o[k] === 'string' ? String(o[k]).slice(0, 32) : JSON.stringify(o[k])}`)
        .join(', ')
    }
  }
  const resp = tool.response
  if (resp && typeof resp === 'object' && !Array.isArray(resp)) {
    const r = resp as Record<string, unknown>
    if (typeof r.path === 'string') return r.path
    if (Array.isArray(r.files)) return `${r.files.length} files`
    if (typeof r.query === 'string' && Array.isArray(r.matches)) return `"${r.query}" → ${r.matches.length} hits`
  }
  return ''
}

export const TraceModal: React.FC<TraceModalProps> = ({
  modal,
  onClose,
  onRefresh,
  onSelectTrace,
  onOpenInitiative,
  onOpenTicket,
}) => {
  const [searchQuery, setSearchQuery] = useState('')
  const [componentFilter, setComponentFilter] = useState<string>('ALL')
  const [selectedRecordKey, setSelectedRecordKey] = useState<string | null>(null)
  const [collapsedTurns, setCollapsedTurns] = useState<Record<string, boolean>>({})
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const detail = modal.detail

  // Auto-select first tool (or first turn) whenever detail changes
  useEffect(() => {
    if (!detail) {
      setSelectedRecordKey(null)
      return
    }
    const firstTurn = detail.turns[0]
    if (!firstTurn) {
      setSelectedRecordKey(null)
      return
    }
    if (firstTurn.tools[0]) {
      setSelectedRecordKey(`tool::${firstTurn.id}::${firstTurn.tools[0].id}`)
    } else {
      setSelectedRecordKey(`turn::${firstTurn.id}`)
    }
  }, [detail?.summary.id, detail])

  const filteredTraces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return modal.traces.filter((t) => {
      if (componentFilter !== 'ALL' && !t.components.includes(componentFilter)) {
        return false
      }
      if (!q) return true
      const haystack = [
        t.question,
        t.id,
        t.routeKind ?? '',
        t.initiative?.title ?? '',
        t.initiative?.slug ?? '',
        ...t.components,
        ...t.models.map((m) => m.model),
        ...Object.keys(t.toolCounts),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [modal.traces, searchQuery, componentFilter])

  const selectedRecord: SelectedRecord = useMemo(() => {
    if (!detail || !selectedRecordKey) return null
    for (const turn of detail.turns) {
      if (selectedRecordKey === `turn::${turn.id}`) {
        return { kind: 'turn', turn }
      }
      for (const tool of turn.tools) {
        if (selectedRecordKey === `tool::${turn.id}::${tool.id}`) {
          return { kind: 'tool', turn, tool }
        }
      }
    }
    return null
  }, [detail, selectedRecordKey])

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

  if (!modal.open) return null

  const copyPayload = (label: string, value: unknown) => {
    const text = formatJson(value)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopiedKey(label)
        setTimeout(() => setCopiedKey((cur) => (cur === label ? null : cur)), 1500)
      })
    }
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trace-modal-title"
      data-testid="trace-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="trace-modal">
        <div className="trace-head">
          <div className="trace-head-l">
            <span id="trace-modal-title" style={{ fontWeight: 600, fontSize: 14 }}>
              Trace 调试观测
            </span>
            <span className="count-pill mono">{modal.repository}</span>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
              按问题追踪组件链路 · 模型 · 工具调用 · 请求参数与返回
            </span>
          </div>
          <div className="trace-head-r">
            <button
              type="button"
              className="flat-btn"
              style={{ height: 27, fontSize: 12 }}
              disabled={modal.loadingList || modal.loadingDetail}
              onClick={onRefresh}
              data-testid="trace-refresh-btn"
            >
              {modal.loadingList || modal.loadingDetail ? '刷新中…' : '刷新'}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="关闭 Trace 面板"
              data-testid="trace-close-btn"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="trace-body">
          {/* Column 1: Question list */}
          <div className="trace-list-col" data-testid="trace-question-list">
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
                {(['ALL', 'Main', 'Design', 'Worker'] as const).map((comp) => (
                  <button
                    key={comp}
                    type="button"
                    className={`file-chip ${componentFilter === comp ? 'active' : ''}`}
                    style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                    onClick={() => setComponentFilter(comp)}
                  >
                    {comp === 'ALL' ? '全部' : comp}
                  </button>
                ))}
              </div>
            </div>

            <div className="trace-list-scroll">
              {modal.loadingList && modal.traces.length === 0 ? (
                <div className="trace-empty">
                  <span className="spin" /> 加载执行轨迹…
                </div>
              ) : filteredTraces.length === 0 ? (
                <div className="trace-empty">暂无匹配的提问记录</div>
              ) : (
                filteredTraces.map((item) => {
                  const active = item.id === modal.selectedId
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`trace-q-item ${active ? 'active' : ''}`}
                      onClick={() => onSelectTrace(item.id)}
                      data-testid={`trace-item-${item.id}`}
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
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          {item.totalToolCalls} tools
                          {item.totalTokens > 0 ? ` · ${formatTokens(item.totalTokens)} tok` : ''}
                        </span>
                      </div>
                      <div className="trace-q-text">{item.question}</div>
                      <div className="trace-q-tags">
                        {item.components.map((c) => (
                          <span key={c} className="trace-comp-pill">
                            {c}
                          </span>
                        ))}
                        {item.errorCount > 0 && (
                          <span className="count-pill red">!{item.errorCount}</span>
                        )}
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>

          {/* Column 2: Trajectory timeline & waterfall */}
          <div className="trace-main-col" data-testid="trace-trajectory">
            {modal.error ? (
              <div className="trace-empty" style={{ color: 'var(--red)' }}>
                读取 Trace 失败：{modal.error}
              </div>
            ) : modal.loadingDetail && !detail ? (
              <div className="trace-empty">
                <span className="spin" /> 正在加载调用链详情…
              </div>
            ) : !detail ? (
              <div className="trace-empty">在左侧选择一个提问以观测其组件调用与工具轨迹</div>
            ) : (
              <div className="trace-main-scroll">
                {/* Summary header */}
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
                        <span className="count-pill accent mono">
                          route: {detail.summary.routeKind}
                        </span>
                      )}
                      {detail.summary.durationMs !== null && (
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                          总耗时 {formatMs(detail.summary.durationMs)}
                        </span>
                      )}
                    </div>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {detail.summary.id}
                    </span>
                  </div>

                  <div className="trace-summary-q">{detail.summary.question}</div>

                  {detail.summary.routeReason && (
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                      路由理由：{detail.summary.routeReason}
                    </div>
                  )}

                  <div className="trace-kv-grid">
                    <div className="trace-kv-k">调用组件</div>
                    <div className="trace-pill-row" data-testid="trace-components">
                      {detail.summary.components.map((comp, idx) => (
                        <React.Fragment key={comp}>
                          {idx > 0 && <span style={{ color: 'var(--text-3)', fontSize: 11 }}>→</span>}
                          <span className="trace-comp-pill strong">{comp}</span>
                        </React.Fragment>
                      ))}
                    </div>

                    <div className="trace-kv-k">使用模型</div>
                    <div className="trace-pill-row" data-testid="trace-models">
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

                    <div className="trace-kv-k">工具汇总</div>
                    <div className="trace-pill-row" data-testid="trace-tool-summary">
                      {Object.keys(detail.summary.toolCounts).length > 0 ? (
                        Object.entries(detail.summary.toolCounts).map(([toolName, count]) => (
                          <span key={toolName} className="count-pill mono">
                            {toolName} ×{count}
                          </span>
                        ))
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>无工具调用</span>
                      )}
                    </div>

                    <div className="trace-kv-k">资源消耗</div>
                    <div className="mono" style={{ fontSize: 12, color: 'var(--text-2)' }}>
                      {detail.summary.totalToolCalls} 次工具调用 ·{' '}
                      {detail.summary.totalTokens.toLocaleString()} tokens
                      {detail.summary.initiative && onOpenInitiative && (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="trace-link-btn"
                            onClick={() => {
                              onClose()
                              onOpenInitiative(detail.summary.initiative!.id)
                            }}
                          >
                            打开主题 {detail.summary.initiative.slug} →
                          </button>
                        </>
                      )}
                      {detail.summary.ticketIds.map((tid) =>
                        onOpenTicket ? (
                          <React.Fragment key={tid}>
                            {' · '}
                            <button
                              type="button"
                              className="trace-link-btn"
                              onClick={() => {
                                onClose()
                                onOpenTicket(tid)
                              }}
                            >
                              打开工单 {tid} →
                            </button>
                          </React.Fragment>
                        ) : null,
                      )}
                    </div>
                  </div>
                </div>

                {/* Turn-by-turn trajectory */}
                <div className="trace-section-title">
                  执行轨迹 ({detail.turns.length} 个组件轮次 · {detail.summary.totalToolCalls} 次工具调用)
                </div>

                {detail.turns.length === 0 ? (
                  <div className="trace-empty" style={{ padding: 20 }}>
                    尚未产生组件执行轮次（可能仍在排队等待调度）
                  </div>
                ) : (
                  detail.turns.map((turn, tIdx) => {
                    const turnKey = `turn::${turn.id}`
                    const turnSelected = selectedRecordKey === turnKey
                    const isTurnCollapsed = Boolean(collapsedTurns[turn.id])
                    return (
                      <div key={turn.id} className="trace-turn-card" data-testid={`trace-turn-${turn.role}-${tIdx}`}>
                        <div className={`trace-turn-head-wrap ${turnSelected ? 'selected' : ''}`}>
                          <button
                            type="button"
                            className="trace-turn-head"
                            onClick={() => setSelectedRecordKey(turnKey)}
                          >
                            <div className="trace-turn-head-l">
                              {turn.status === 'running' ? (
                                <span className="spin" />
                              ) : (
                                <span className={`dot ${statusDot(turn.status)}`} />
                              )}
                              <span className="trace-comp-pill strong">{turn.component}</span>
                              <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>
                                {turn.name}
                              </span>
                              {turn.model && (
                                <span className="count-pill mono">
                                  {turn.provider ? `${turn.provider}/` : ''}
                                  {turn.model}
                                </span>
                              )}
                              {turn.inferred && (
                                <span
                                  className="count-pill"
                                  title="该轮次运行于本次 Trace 埋点之前，已从持久化回执还原"
                                >
                                  历史回放
                                </span>
                              )}
                            </div>
                            <div className="trace-turn-head-r mono">
                              {turn.tokens !== null && (
                                <span>{formatTokens(turn.tokens)} tok</span>
                              )}
                              <span>{formatMs(turn.durationMs)}</span>
                            </div>
                          </button>
                          {turn.tools.length > 0 && (
                            <button
                              type="button"
                              className="trace-turn-toggle mono"
                              onClick={() =>
                                setCollapsedTurns((prev) => ({
                                  ...prev,
                                  [turn.id]: !prev[turn.id],
                                }))
                              }
                              title={isTurnCollapsed ? '展开工具列表' : '收起工具列表'}
                              aria-label={isTurnCollapsed ? '展开工具列表' : '收起工具列表'}
                            >
                              {isTurnCollapsed ? `▸ ${turn.tools.length}` : '▾'}
                            </button>
                          )}
                        </div>

                        {turn.error && (
                          <div className="trace-inline-err mono">异常：{turn.error}</div>
                        )}

                        {!isTurnCollapsed && turn.tools.length > 0 && (
                          <div className="trace-tool-list">
                            {turn.tools.map((tool, idx) => {
                              const toolKey = `tool::${turn.id}::${tool.id}`
                              const isSelected = selectedRecordKey === toolKey
                              const argPreview = summarizeToolArgs(tool)
                              const pct =
                                typeof tool.durationMs === 'number'
                                  ? Math.max(4, Math.min(100, Math.round((tool.durationMs / maxToolDuration) * 100)))
                                  : 0
                              return (
                                <button
                                  key={tool.id}
                                  type="button"
                                  className={`trace-tool-row ${isSelected ? 'selected' : ''} ${
                                    tool.status === 'failed' ? 'err' : ''
                                  }`}
                                  onClick={() => setSelectedRecordKey(toolKey)}
                                  data-testid={`trace-tool-${tool.tool}-${idx}`}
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
                                      <span className="trace-bar-track">
                                        <span className="trace-bar-fill" style={{ width: `${pct}%` }} />
                                      </span>
                                    )}
                                    <span className="mono">{formatMs(tool.durationMs)}</span>
                                  </span>
                                </button>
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
                        <span>{testRun.command}</span>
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
              </div>
            )}
          </div>

          {/* Column 3: Record Inspector */}
          <div className="trace-inspector-col" data-testid="trace-record-inspector">
            {!selectedRecord ? (
              <div className="trace-empty">点击中间任意组件轮次或工具调用查看完整请求参数与返回</div>
            ) : selectedRecord.kind === 'tool' ? (
              <div className="trace-insp-scroll">
                <div className="trace-insp-head">
                  <span className="count-pill accent">Tool Call</span>
                  <span className="mono" style={{ fontWeight: 600, fontSize: 13 }}>
                    {selectedRecord.tool.tool}
                  </span>
                </div>

                {selectedRecord.tool.inferred && (
                  <div className="trace-note">
                    历史回放记录：由持久化工具回执推演；后续新提问将完整记录原始请求参数与精确耗时。
                  </div>
                )}

                <div className="trace-insp-meta">
                  <div className="trace-kv-k">所属组件</div>
                  <div className="mono">
                    {selectedRecord.tool.component} ({selectedRecord.tool.role})
                  </div>
                  <div className="trace-kv-k">使用模型</div>
                  <div className="mono">
                    {selectedRecord.tool.provider ?? '—'} / {selectedRecord.tool.model ?? '—'}
                  </div>
                  <div className="trace-kv-k">状态 / 耗时</div>
                  <div className="mono">
                    {statusLabel(selectedRecord.tool.status)} · {formatMs(selectedRecord.tool.durationMs)}
                  </div>
                  {selectedRecord.tool.startedAt > 0 && (
                    <>
                      <div className="trace-kv-k">调用时间</div>
                      <div className="mono">{formatClockTime(selectedRecord.tool.startedAt)}</div>
                    </>
                  )}
                </div>

                {selectedRecord.tool.error && (
                  <div className="trace-inline-err mono">错误：{selectedRecord.tool.error}</div>
                )}

                <div className="trace-payload-block">
                  <div className="trace-payload-head">
                    <span>
                      请求参数 (Arguments)
                      {selectedRecord.tool.requestTruncated ? ' · 已截断' : ''}
                    </span>
                    <button
                      type="button"
                      className="flat-btn subtle"
                      style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                      onClick={() => copyPayload('tool-req', selectedRecord.tool.request)}
                    >
                      {copiedKey === 'tool-req' ? '已复制' : '复制'}
                    </button>
                  </div>
                  <pre className="trace-pre mono" data-testid="trace-inspector-request">
                    {formatJson(selectedRecord.tool.request)}
                  </pre>
                </div>

                <div className="trace-payload-block">
                  <div className="trace-payload-head">
                    <span>
                      返回结果 (Response)
                      {selectedRecord.tool.responseTruncated ? ' · 已截断' : ''}
                    </span>
                    <button
                      type="button"
                      className="flat-btn subtle"
                      style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                      onClick={() => copyPayload('tool-resp', selectedRecord.tool.response)}
                    >
                      {copiedKey === 'tool-resp' ? '已复制' : '复制'}
                    </button>
                  </div>
                  <pre className="trace-pre mono" data-testid="trace-inspector-response">
                    {formatJson(selectedRecord.tool.response)}
                  </pre>
                </div>
              </div>
            ) : (
              <div className="trace-insp-scroll">
                <div className="trace-insp-head">
                  <span className="count-pill accent">Component Turn</span>
                  <span className="mono" style={{ fontWeight: 600, fontSize: 13 }}>
                    {selectedRecord.turn.component} · {selectedRecord.turn.name}
                  </span>
                </div>

                <div className="trace-insp-meta">
                  <div className="trace-kv-k">角色 / 归属</div>
                  <div className="mono">
                    {selectedRecord.turn.role} · {selectedRecord.turn.owner}
                  </div>
                  <div className="trace-kv-k">使用模型</div>
                  <div className="mono">
                    {selectedRecord.turn.provider ?? '—'} / {selectedRecord.turn.model ?? '—'}
                    {selectedRecord.turn.requestedModel &&
                    selectedRecord.turn.requestedModel !== selectedRecord.turn.model
                      ? ` (requested: ${selectedRecord.turn.requestedModel})`
                      : ''}
                  </div>
                  <div className="trace-kv-k">状态 / 耗时</div>
                  <div className="mono">
                    {statusLabel(selectedRecord.turn.status)} · {formatMs(selectedRecord.turn.durationMs)}
                  </div>
                  <div className="trace-kv-k">Token 用量</div>
                  <div className="mono">
                    {selectedRecord.turn.tokens !== null
                      ? selectedRecord.turn.tokens.toLocaleString()
                      : '—'}
                  </div>
                  <div className="trace-kv-k">工具调用数</div>
                  <div className="mono">{selectedRecord.turn.tools.length} 次</div>
                </div>

                {selectedRecord.turn.error && (
                  <div className="trace-inline-err mono">错误：{selectedRecord.turn.error}</div>
                )}

                <div className="trace-payload-block">
                  <div className="trace-payload-head">
                    <span>
                      轮次请求输入 (Turn Input)
                      {selectedRecord.turn.requestTruncated ? ' · 已截断' : ''}
                    </span>
                    <button
                      type="button"
                      className="flat-btn subtle"
                      style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                      onClick={() => copyPayload('turn-req', selectedRecord.turn.request)}
                    >
                      {copiedKey === 'turn-req' ? '已复制' : '复制'}
                    </button>
                  </div>
                  <pre className="trace-pre mono" data-testid="trace-inspector-request">
                    {formatJson(selectedRecord.turn.request)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
