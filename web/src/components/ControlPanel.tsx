import React, { useMemo, useState } from 'react'
import {
  ALL_ROLES,
  MVP1_EXTENDED_ROLES,
  type ActivityDetailEntry,
  type ActivitySummary,
  type DebugTraceDetail,
  type DebugTraceSummary,
  type RepoSummary,
  type Role,
  type RoleLatencyMetrics,
  type TicketStage,
  type TraceResponse,
  type WorkbenchTicket,
  type WorkbenchView,
} from '../types.ts'
import { formatClockTime } from '../utils/id.ts'
import { formatMs, formatTokens } from '../utils/traceFormat.ts'

export interface ControlPanelProps {
  activeRepo: RepoSummary | null
  workbench: WorkbenchView | null
  ticket: WorkbenchTicket | null
  activities: ActivitySummary[]
  activityDetails: Record<number, ActivityDetailEntry>
  debugTraces?: DebugTraceSummary[]
  debugTraceDetails?: Record<string, DebugTraceDetail>
  usageByRole?: Partial<Record<Role, number>>
  latencyByRole?: Partial<Record<Role, RoleLatencyMetrics>>
  canUseInitiatives?: boolean
  canUseMvp1?: boolean
  canUseMvp2?: boolean
  traceByKey?: Record<string, TraceResponse>
  onPause: (ticketId: string) => void
  onResume: (ticketId: string) => void
  onRetry: (ticketId: string) => void
  onClearExcerpts: (ticketId: string) => void
  onTrackPr: (ticketId: string, pr: number) => void
  onSetRoleModel: (role: Role, model: string) => void
  onLoadActivityDetail: (seq: number) => Promise<ActivityDetailEntry | null>
  onStartDirected: (ticketId: string) => void
  onOpenInitiative?: (initiativeIdOrSlug: string) => void
  onOpenTicket?: (ticketId: string) => void
  onLoadTrace?: (query: { ticket?: string; initiative?: string }) => Promise<TraceResponse | null>
  repoActionBusy?: boolean
  onRestartRepo?: (repoKey: string) => void
  onStopRepo?: (repoKey: string) => void
}

const ROLE_LABELS: Record<Role, string> = {
  main: 'main',
  design: 'design',
  worker: 'worker',
  evaluator: 'evaluator',
  researcher: 'researcher',
  'verifier-test': 'verifier-test',
  'verifier-check': 'verifier-check',
}

const EXTENDED_ROLE_SET = new Set<Role>(MVP1_EXTENDED_ROLES)

function formatStage(stage?: TicketStage): string {
  if (!stage) return '未知'
  if (stage.stage === 'person') {
    const labels: Record<string, string> = {
      delivery: '等待交付确认',
      answer: '等待定向答复',
      review: '待审阅 Diff',
      blocked: '已阻塞',
      failed: '执行失败',
    }
    return labels[stage.action] ?? `等待处理 (${stage.action})`
  }
  if (stage.stage === 'working') {
    return stage.action === 'queued' ? '排队调度中' : '执行中'
  }
  if (stage.stage === 'idle') return '空闲等待中'
  if (stage.stage === 'ended') return '已结束'
  return String((stage as { stage?: string }).stage ?? '未知')
}

function formatMandate(mandate: WorkbenchTicket['mandate']): string {
  if (!mandate) return '—'
  if (typeof mandate === 'string') return mandate
  if (typeof mandate.scope === 'string' && mandate.scope) return mandate.scope
  return JSON.stringify(mandate)
}

export const ControlPanel: React.FC<ControlPanelProps> = React.memo(function ControlPanel({
  activeRepo,
  workbench,
  ticket,
  activities,
  activityDetails,
  debugTraces = [],
  debugTraceDetails = {},
  usageByRole = {},
  latencyByRole = {},
  onPause,
  onResume,
  onRetry,
  onClearExcerpts,
  onTrackPr,
  onSetRoleModel,
  onLoadActivityDetail,
  onStartDirected,
  canUseInitiatives = false,
  canUseMvp1 = false,
  canUseMvp2 = false,
  traceByKey = {},
  onOpenInitiative,
  onOpenTicket,
  onLoadTrace,
  repoActionBusy = false,
  onRestartRepo,
  onStopRepo,
}) {
  const [expandedSeqs, setExpandedSeqs] = useState<Record<number, boolean>>({})
  const [loadingSeq, setLoadingSeq] = useState<number | null>(null)
  const [loadingTrace, setLoadingTrace] = useState(false)
  const [prInput, setPrInput] = useState('')
  const [modelDrafts, setModelDrafts] = useState<Partial<Record<Role, string>>>({})

  const roleLatencyMs = useMemo(() => {
    const totals: Partial<Record<Role, { ms: number; avgMs: number | null; count: number }>> = {}
    const authoritative = workbench?.latencyByRole ?? latencyByRole
    if (authoritative && Object.keys(authoritative).length > 0) {
      for (const r of ALL_ROLES) {
        const m = authoritative[r]
        if (m && (m.count > 0 || m.totalDurationMs > 0)) {
          totals[r] = {
            ms: m.totalDurationMs,
            avgMs: m.avgDurationMs,
            count: m.count,
          }
        }
      }
      if (Object.keys(totals).length > 0) return totals
    }
    const seenTurnIds = new Set<string>()
    for (const det of Object.values(debugTraceDetails)) {
      for (const turn of det.turns ?? []) {
        if (seenTurnIds.has(turn.id)) continue
        seenTurnIds.add(turn.id)
        const r = turn.role as Role
        if (!ALL_ROLES.includes(r) || typeof turn.durationMs !== 'number') continue
        const cur = totals[r] ?? { ms: 0, avgMs: null, count: 0 }
        cur.ms += turn.durationMs
        cur.count += 1
        cur.avgMs = cur.count > 0 ? Math.round(cur.ms / cur.count) : null
        totals[r] = cur
      }
    }
    if (seenTurnIds.size === 0) {
      // Fallback approximate latency attribution from trace summaries when details haven't been opened yet
      for (const tr of debugTraces) {
        if (typeof tr.durationMs !== 'number') continue
        const roles = new Set<Role>()
        for (const m of tr.models) {
          const r = m.role as Role
          if (ALL_ROLES.includes(r)) roles.add(r)
        }
        if (roles.size === 1) {
          const [only] = [...roles]
          const cur = totals[only] ?? { ms: 0, avgMs: null, count: 0 }
          cur.ms += tr.durationMs
          cur.count += 1
          cur.avgMs = cur.count > 0 ? Math.round(cur.ms / cur.count) : null
          totals[only] = cur
        }
      }
    }
    return totals
  }, [debugTraceDetails, debugTraces, latencyByRole, workbench?.latencyByRole])

  const ticketActivities = useMemo(() => {
    if (!ticket) return activities.slice(-20)
    const own = activities.filter((a) => a.owner === ticket.id)
    return own.length > 0 ? own.slice(-30) : activities.slice(-20)
  }, [activities, ticket])

  if (!activeRepo) {
    return (
      <div style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center' }}>
        暂无仓库
      </div>
    )
  }

  const isLegacy = Boolean(activeRepo.legacy || workbench?.legacy)
  const slots = workbench?.slots
  const tokens = workbench?.tokens
  const effectiveUsageByRole: Record<Role, number> = {
    main: workbench?.usageByRole?.main ?? usageByRole.main ?? tokens?.main ?? 0,
    design: workbench?.usageByRole?.design ?? usageByRole.design ?? tokens?.design ?? 0,
    worker: workbench?.usageByRole?.worker ?? usageByRole.worker ?? tokens?.worker ?? 0,
    evaluator: workbench?.usageByRole?.evaluator ?? usageByRole.evaluator ?? tokens?.evaluator ?? 0,
    researcher: workbench?.usageByRole?.researcher ?? usageByRole.researcher ?? tokens?.researcher ?? 0,
    'verifier-test':
      workbench?.usageByRole?.['verifier-test'] ??
      usageByRole['verifier-test'] ??
      tokens?.['verifier-test'] ??
      0,
    'verifier-check':
      workbench?.usageByRole?.['verifier-check'] ??
      usageByRole['verifier-check'] ??
      tokens?.['verifier-check'] ??
      0,
  }
  const totalTokens = ALL_ROLES.reduce((sum, r) => sum + effectiveUsageByRole[r], 0)
  const models = workbench?.models
  const sdlcSource = workbench?.sdlcSource
  const pendingGateCount = workbench?.pendingGateCount ?? activeRepo.pendingGateCount ?? 0
  const behindBaseCount = workbench?.behindBaseCount ?? activeRepo.behindBaseCount ?? 0

  const toggleDetail = async (seq: number) => {
    const nextOpen = !expandedSeqs[seq]
    setExpandedSeqs((prev) => ({ ...prev, [seq]: nextOpen }))
    if (nextOpen && !activityDetails[seq]) {
      setLoadingSeq(seq)
      await onLoadActivityDetail(seq)
      setLoadingSeq((cur) => (cur === seq ? null : cur))
    }
  }

  const isEnded = Boolean(
    ticket && (ticket.stage?.stage === 'ended' || ['completed', 'failed', 'cancelled'].includes(ticket.status)),
  )
  const isPaused = Boolean(ticket && (ticket.status === 'paused' || ticket.pauseCause))
  const canRetry = Boolean(
    ticket && !isLegacy && activeRepo.capabilities.retry && !isEnded && ticket.canRetry,
  )

  let retryDisabledReason = ''
  if (ticket) {
    if (isLegacy || !activeRepo.capabilities.retry) {
      retryDisabledReason = '兼容模式不支持重试'
    } else if (isEnded) {
      retryDisabledReason = '已结束工单不可重试'
    } else if (!ticket.canRetry) {
      retryDisabledReason = '仅 failed/blocked 且非恢复对账(host_recovery)状态支持重试'
    }
  }

  return (
    <div data-testid="control-panel">
      <div className="block">
        <div className="block-title">当前仓库运行态</div>
        <div className="kv">
          <div className="kv-k">后台进程</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              className={`count-pill ${
                activeRepo.state === 'connected'
                  ? activeRepo.staleCode
                    ? 'amber'
                    : 'green'
                  : activeRepo.state === 'error'
                    ? 'red'
                    : ''
              }`}
              data-testid="repo-daemon-state"
            >
              {activeRepo.state === 'connected'
                ? activeRepo.staleCode
                  ? '运行中 · 代码已更新'
                  : '运行中'
                : activeRepo.state === 'legacy'
                  ? '运行中 (legacy)'
                  : activeRepo.state === 'starting'
                    ? '启动中…'
                    : activeRepo.state === 'error'
                      ? '异常'
                      : '已停止'}
            </span>
            {onRestartRepo && (
              <button
                type="button"
                className={`flat-btn ${activeRepo.staleCode ? 'primary' : ''}`}
                style={{ height: 24, padding: '0 8px', fontSize: 12 }}
                disabled={repoActionBusy || activeRepo.state === 'starting'}
                onClick={() => onRestartRepo(activeRepo.repoKey)}
                data-testid="restart-repo-btn"
              >
                {repoActionBusy ? '处理中…' : '重启后台'}
              </button>
            )}
            {onStopRepo && (activeRepo.state === 'connected' || activeRepo.state === 'legacy' || activeRepo.state === 'error') && (
              <button
                type="button"
                className="flat-btn subtle"
                style={{ height: 24, padding: '0 8px', fontSize: 12 }}
                disabled={repoActionBusy}
                onClick={() => onStopRepo(activeRepo.repoKey)}
                data-testid="stop-repo-btn"
              >
                停止后台
              </button>
            )}
          </div>
          <div className="kv-k">并发槽位</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="mono" data-testid="slots-summary">
              {slots
                ? `编码 ${slots.worker.occupied}/${slots.worker.limit} (常规 ${slots.worker.standardLimit}) · 探索 ${slots.design.active}/${slots.design.limit}${
                    slots.evaluator ? ` · 评测 ${slots.evaluator.active}/${slots.evaluator.limit}` : ''
                  }${
                    slots.researcher ? ` · 调研 ${slots.researcher.active}/${slots.researcher.limit}` : ''
                  }${
                    slots.verifier ? ` · 验证 ${slots.verifier.active}/${slots.verifier.limit}` : ''
                  }`
                : '兼容模式未上报槽位'}
            </div>
            {slots && (
              <div className="slot-gauges-wrap" data-testid="auxiliary-slots-gauges">
                <div className="slot-group">
                  <span className="slot-group-label">编码 Worker 槽位（3+1）</span>
                  <div className="slot-gauge-row" data-testid="gauge-worker">
                    <span className="mono">Worker</span>
                    <span className="slot-gauge-bar">
                      <span
                        className="slot-gauge-fill accent"
                        style={{
                          width: `${Math.min(100, Math.round((slots.worker.occupied / Math.max(1, slots.worker.limit)) * 100))}%`,
                        }}
                      />
                    </span>
                    <span className="mono">
                      {slots.worker.occupied}/{slots.worker.limit}
                    </span>
                  </div>
                </div>
                <div className="slot-group">
                  <span className="slot-group-label">辅助并发配额（独立于编码 3+1 槽）</span>
                  <div className="slot-aux-grid">
                    <div
                      className={`slot-aux-chip ${!canUseMvp2 ? 'muted' : ''}`}
                      data-testid="gauge-researcher"
                      title="Repo Researcher 独立配额（上限 2，不占用编码 Worker 槽位）"
                    >
                      <span className="mono">Researcher</span>
                      <span className="mono strong">
                        {slots.researcher
                          ? `${slots.researcher.active}/${slots.researcher.limit}`
                          : canUseMvp2
                            ? '0/2'
                            : '需 MVP-2'}
                      </span>
                    </div>
                    <div
                      className={`slot-aux-chip ${!canUseMvp2 ? 'muted' : ''}`}
                      data-testid="gauge-verifier"
                      title="两段式独立 Verifier 独立配额（上限 1，不占用编码 Worker 槽位）"
                    >
                      <span className="mono">Verifier</span>
                      <span className="mono strong">
                        {slots.verifier
                          ? `${slots.verifier.active}/${slots.verifier.limit}`
                          : canUseMvp2
                            ? '0/1'
                            : '需 MVP-2'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {sdlcSource && (
            <>
              <div className="kv-k">SDLC 规范源</div>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                data-testid="sdlc-source-summary"
              >
                <span className={`count-pill ${sdlcSource.available ? 'green' : 'red'}`}>
                  {sdlcSource.available ? '可用' : '不可用'}
                </span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {sdlcSource.source ?? '未配置'}
                  {sdlcSource.revision ? ` @ ${sdlcSource.revision.slice(0, 7)}` : ''}
                </span>
                {sdlcSource.error && (
                  <span style={{ fontSize: 11.5, color: 'var(--red)' }}>{sdlcSource.error}</span>
                )}
              </div>
            </>
          )}

          {(canUseMvp1 || pendingGateCount > 0 || behindBaseCount > 0) && (
            <>
              <div className="kv-k">编排门禁</div>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                data-testid="control-mvp1-counters"
              >
                <span
                  className={`count-pill ${pendingGateCount > 0 ? 'amber' : ''}`}
                  data-testid="control-pending-gates"
                >
                  待批 GATE: {pendingGateCount}
                </span>
                <span
                  className={`count-pill ${behindBaseCount > 0 ? 'amber' : ''}`}
                  data-testid="control-behind-base"
                >
                  基线落后: {behindBaseCount}
                </span>
              </div>
            </>
          )}

          <div className="kv-k">累计用量</div>
          <div className="mono" data-testid="tokens-summary" style={{ fontSize: 12 }}>
            {tokens || workbench?.usageByRole
              ? `${totalTokens.toLocaleString()} tokens (main ${formatTokens(effectiveUsageByRole.main, true)} · design ${formatTokens(effectiveUsageByRole.design, true)} · worker ${formatTokens(effectiveUsageByRole.worker, true)} · eval ${formatTokens(effectiveUsageByRole.evaluator, true)} · research ${formatTokens(effectiveUsageByRole.researcher, true)} · v-test ${formatTokens(effectiveUsageByRole['verifier-test'], true)} · v-check ${formatTokens(effectiveUsageByRole['verifier-check'], true)})`
              : '兼容模式未上报'}
          </div>
          <div className="kv-k">角色模型 (7)</div>
          <div className="role-model-list" data-testid="role-model-list">
            {ALL_ROLES.map((role) => {
              const current = models?.[role] ?? ''
              const val = modelDrafts[role] ?? current
              const isExtended = EXTENDED_ROLE_SET.has(role)
              const disabled =
                (role === 'design' && isLegacy) ||
                (isExtended && (isLegacy || !canUseMvp1))
              const roleTok = effectiveUsageByRole[role]
              const lat = roleLatencyMs[role]
              return (
                <div
                  key={role}
                  className={`role-model-row ${disabled ? 'disabled' : ''}`}
                  data-testid={`role-model-row-${role}`}
                >
                  <div className="role-model-head">
                    <span className="mono role-model-name">{ROLE_LABELS[role]}</span>
                    <span className="mono role-model-stats" data-testid={`role-tokens-${role}`}>
                      {formatTokens(roleTok, true)} tok
                      {lat
                        ? ` · ${lat.avgMs !== null ? `avg ${formatMs(lat.avgMs, true)}` : formatMs(lat.ms, true)} (${lat.count})`
                        : ''}
                    </span>
                  </div>
                  <div className="role-model-controls">
                    <input
                      type="text"
                      value={val}
                      disabled={disabled}
                      placeholder={disabled ? '需 MVP-1 宿主' : 'default (fallback)'}
                      aria-label={`${role} 角色模型`}
                      data-testid={`role-model-input-${role}`}
                      onChange={(e) =>
                        setModelDrafts((prev) => ({ ...prev, [role]: e.target.value }))
                      }
                      style={{
                        flex: 1,
                        minWidth: 0,
                        background: 'var(--bg)',
                        border: '1px solid var(--line-strong)',
                        borderRadius: 5,
                        padding: '3px 7px',
                        fontSize: 12,
                      }}
                    />
                    <button
                      type="button"
                      className="flat-btn"
                      style={{ height: 26, fontSize: 12 }}
                      disabled={disabled}
                      title={disabled ? '当前宿主为 legacy 或未启用 MVP-1，无法配置该角色模型' : undefined}
                      onClick={() => onSetRoleModel(role, val.trim())}
                      data-testid={`role-model-apply-${role}`}
                    >
                      应用
                    </button>
                  </div>
                </div>
              )
            })}
            {(isLegacy || !canUseMvp1) && (
              <div
                style={{ fontSize: 11.5, color: 'var(--text-3)' }}
                data-testid="role-model-degrade-hint"
              >
                {isLegacy
                  ? '兼容模式 (legacy)：design 及 MVP-1 扩展角色模型选择器已禁用。'
                  : '当前宿主未启用 MVP-1（capabilities.mvp1 = false），扩展 4 角色选择器已置灰。'}
              </div>
            )}
          </div>
        </div>
      </div>

      {ticket ? (
        <>
          <div className="block">
            <div className="block-title">工单详情与控制</div>
            <div className="kv">
              <div className="kv-k">标题</div>
              <div style={{ fontWeight: 500 }}>{ticket.title}</div>
              <div className="kv-k">完整 ID</div>
              <div className="mono" style={{ wordBreak: 'break-all' }}>
                {ticket.id}
              </div>
              <div className="kv-k">状态</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className="mono">{ticket.status}</span>
                <span>·</span>
                <span>{formatStage(ticket.stage)}</span>
                {ticket.deliverableId && (
                  <span className="count-pill accent mono" data-testid="ticket-deliverable-badge">
                    {ticket.deliverableId}
                  </span>
                )}
                {ticket.revisionId && (
                  <span className="count-pill mono" data-testid="ticket-revision-badge">
                    {ticket.revisionId}
                  </span>
                )}
                {ticket.verification && (
                  <span
                    className={`count-pill mono ${
                      ticket.verification.verdict === 'pass' ||
                      ticket.verification.verdict === 'pass-with-followups'
                        ? 'green'
                        : ticket.verification.verdict === 'fail-drift' ||
                            ticket.verification.verdict === 'infra_error'
                          ? 'red'
                          : 'amber'
                    }`}
                    data-testid="ticket-verify-badge"
                  >
                    Verifier: {ticket.verification.verdict} ({ticket.verification.round}/
                    {ticket.verification.maxRounds})
                  </span>
                )}
                {ticket.behindBase && (
                  <span className="count-pill amber" data-testid="ticket-behind-base-badge">
                    ⚠ 基线落后 (behindBase)
                  </span>
                )}
                {ticket.pauseCause && (
                  <span className="count-pill amber">
                    暂停原因: {ticket.pauseCause}
                  </span>
                )}
              </div>
              {(ticket.supersededByTicketId || ticket.supersedesTicketId) && (
                <>
                  <div className="kv-k">替代链</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {ticket.supersedesTicketId && (
                      <button
                        type="button"
                        className="count-pill mono"
                        onClick={() => onOpenTicket?.(ticket.supersedesTicketId!)}
                        data-testid="ctrl-supersedes-link"
                      >
                        替代旧单 {ticket.supersedesTicketId} →
                      </button>
                    )}
                    {ticket.supersededByTicketId && (
                      <button
                        type="button"
                        className="count-pill amber mono"
                        onClick={() => onOpenTicket?.(ticket.supersededByTicketId!)}
                        data-testid="ctrl-superseded-by-link"
                      >
                        已被替换 → {ticket.supersededByTicketId}
                      </button>
                    )}
                  </div>
                </>
              )}
              <div className="kv-k">Mandate</div>
              <div style={{ wordBreak: 'break-word' }}>{formatMandate(ticket.mandate)}</div>
              {(ticket.initiativeId || ticket.initiativeSlug) && (
                <>
                  <div className="kv-k">溯源主题</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      {canUseInitiatives && onOpenInitiative ? (
                        <button
                          type="button"
                          className="count-pill accent mono"
                          onClick={() =>
                            onOpenInitiative(ticket.initiativeId ?? ticket.initiativeSlug!)
                          }
                          data-testid={`jump-initiative-${ticket.initiativeId ?? ticket.initiativeSlug}`}
                        >
                          查看主题 {ticket.initiativeSlug ?? ticket.initiativeId} →
                        </button>
                      ) : (
                        <span className="mono">{ticket.initiativeSlug ?? ticket.initiativeId}</span>
                      )}
                      {ticket.approvalId && (
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                          approval: {ticket.approvalId}
                        </span>
                      )}
                    </div>
                  </div>
                </>
              )}
              {onLoadTrace && !isLegacy && (
                <>
                  <div className="kv-k">文档审批溯源</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>
                      <button
                        type="button"
                        className="flat-btn subtle"
                        style={{ height: 24, padding: '0 8px', fontSize: 12 }}
                        disabled={loadingTrace}
                        onClick={async () => {
                          setLoadingTrace(true)
                          try {
                            await onLoadTrace({ ticket: ticket.id })
                          } finally {
                            setLoadingTrace(false)
                          }
                        }}
                        data-testid="load-ticket-trace-btn"
                      >
                        {loadingTrace ? '查询中…' : '查看文档审批溯源'}
                      </button>
                    </div>
                    {traceByKey[`ticket:${ticket.id}`]?.tickets?.[0]?.initiative && (
                      <div className="detail-pre mono" data-testid="ticket-trace-info">
                        {`doc=${traceByKey[`ticket:${ticket.id}`]!.tickets![0]!.initiative!.docPath} · sha=${traceByKey[`ticket:${ticket.id}`]!.tickets![0]!.initiative!.docSha256}`}
                      </div>
                    )}
                    {traceByKey[`ticket:${ticket.id}`]?.tickets?.[0]?.deliverable && (
                      <div className="detail-pre mono" data-testid="ticket-deliverable-trace">
                        {(() => {
                          const d = traceByKey[`ticket:${ticket.id}`]!.tickets![0]!.deliverable!
                          return `deliverable=${d.deliverableId} (${d.revisionId}) · status=${d.status}${d.behindBase ? ' · behindBase=true' : ''}${d.blockedReason ? ` · blocked=${d.blockedReason}` : ''}`
                        })()}
                      </div>
                    )}
                  </div>
                </>
              )}
              <div className="kv-k">关联 PR</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {ticket.pulls && ticket.pulls.length > 0 ? (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {ticket.pulls.map((p) => (
                      <a
                        key={p.number}
                        href={`https://github.com/${activeRepo.repository}/pull/${p.number}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="count-pill accent mono"
                        style={{ textDecoration: 'none' }}
                      >
                        PR #{p.number} ({p.settled ? 'settled' : 'open'})
                      </a>
                    ))}
                  </div>
                ) : (
                  <span style={{ color: 'var(--text-3)', fontSize: 12 }}>暂无关联 PR</span>
                )}
                {!isEnded && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="number"
                      min={1}
                      placeholder="PR 编号"
                      value={prInput}
                      onChange={(e) => setPrInput(e.target.value)}
                      style={{
                        width: 96,
                        background: 'var(--bg)',
                        border: '1px solid var(--line-strong)',
                        borderRadius: 5,
                        padding: '2px 7px',
                        fontSize: 12,
                      }}
                    />
                    <button
                      type="button"
                      className="flat-btn"
                      style={{ height: 26, fontSize: 12 }}
                      disabled={!Number.isSafeInteger(Number(prInput)) || Number(prInput) <= 0}
                      onClick={() => {
                        const n = Number(prInput)
                        if (n > 0) {
                          onTrackPr(ticket.id, n)
                          setPrInput('')
                        }
                      }}
                    >
                      关联 PR
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
              {!isEnded &&
                (isPaused ? (
                  <button
                    type="button"
                    className="flat-btn primary"
                    onClick={() => onResume(ticket.id)}
                    data-testid="resume-ticket-btn"
                  >
                    继续
                  </button>
                ) : (
                  <button
                    type="button"
                    className="flat-btn"
                    onClick={() => onPause(ticket.id)}
                    data-testid="pause-ticket-btn"
                  >
                    暂停
                  </button>
                ))}

              <button
                type="button"
                className="flat-btn"
                disabled={!canRetry}
                title={retryDisabledReason}
                onClick={() => onRetry(ticket.id)}
                data-testid="retry-ticket-btn"
              >
                重试
              </button>

              <button
                type="button"
                className="flat-btn"
                onClick={() => onClearExcerpts(ticket.id)}
                data-testid="clear-excerpts-btn"
              >
                清理失败片段
              </button>

              {(ticket.question || ticket.attention) && (
                <button
                  type="button"
                  className="flat-btn primary"
                  onClick={() => onStartDirected(ticket.id)}
                >
                  定向答复
                </button>
              )}
            </div>
            {retryDisabledReason && (
              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                重试不可用：{retryDisabledReason}
              </div>
            )}
          </div>

          {ticket.tests && ticket.tests.length > 0 && (
            <div className="block">
              <div className="block-title">测试运行摘要</div>
              {ticket.tests.map((testRun) => (
                <div
                  key={testRun.id}
                  style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12.5,
                      gap: 8,
                    }}
                  >
                    <span className="mono" style={{ wordBreak: 'break-all' }}>
                      {testRun.command}
                    </span>
                    <span
                      style={{
                        flexShrink: 0,
                        color:
                          testRun.status === 'passed'
                            ? 'var(--green)'
                            : testRun.status === 'running'
                              ? 'var(--accent)'
                              : 'var(--red)',
                      }}
                    >
                      {testRun.status}
                    </span>
                  </div>
                  {testRun.excerpt && (
                    <div className="detail-pre mono">{testRun.excerpt}</div>
                  )}
                  {testRun.cleared && !testRun.excerpt && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>失败片段已清理</div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="block">
            <div className="block-title">内存实时活动（每实体最多 50 条 · 脱敏）</div>
            {isLegacy || !activeRepo.capabilities.activity ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                兼容模式 (legacy) 不支持实时活动明细查询。
              </div>
            ) : ticketActivities.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>暂无活动记录</div>
            ) : (
              ticketActivities.map((act) => {
                const expanded = Boolean(expandedSeqs[act.seq])
                const detail = activityDetails[act.seq]
                return (
                  <div
                    key={act.seq}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      paddingBottom: 8,
                      borderBottom: '1px solid var(--line)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 12.5,
                      }}
                    >
                      <span style={{ wordBreak: 'break-word' }}>
                        <span className="mono" style={{ color: 'var(--text-3)', marginRight: 6 }}>
                          #{act.seq}
                        </span>
                        {act.summary}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <span className="mono" style={{ color: 'var(--text-3)', fontSize: 11.5 }}>
                          {formatClockTime(act.endedAt ?? act.startedAt)}
                        </span>
                        {act.hasDetail && (
                          <button
                            type="button"
                            className="flat-btn subtle"
                            style={{ height: 22, padding: '0 6px', fontSize: 11.5 }}
                            onClick={() => void toggleDetail(act.seq)}
                            data-testid={`activity-detail-btn-${act.seq}`}
                          >
                            {expanded ? '收起' : '展开明细'}
                          </button>
                        )}
                      </div>
                    </div>
                    {expanded && (
                      <div className="detail-pre mono" data-testid={`activity-detail-${act.seq}`}>
                        {loadingSeq === act.seq
                          ? '读取脱敏明细中…'
                          : detail?.detail || '（无详细输出）'}
                        {detail?.truncated ? '\n[已按 4 KiB 尾部安全截断]' : ''}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </>
      ) : (
        <div style={{ padding: 24, color: 'var(--text-3)', textAlign: 'center', fontSize: 13 }}>
          当前仓库暂无工单
        </div>
      )}
    </div>
  )
})
