import React, { useMemo, useState } from 'react'
import type {
  ActivityDetailEntry,
  ActivitySummary,
  RepoSummary,
  TicketStage,
  TraceResponse,
  WorkbenchTicket,
  WorkbenchView,
} from '../types.ts'
import { formatClockTime } from '../utils/id.ts'

export interface ControlPanelProps {
  activeRepo: RepoSummary | null
  workbench: WorkbenchView | null
  ticket: WorkbenchTicket | null
  activities: ActivitySummary[]
  activityDetails: Record<number, ActivityDetailEntry>
  canUseInitiatives?: boolean
  traceByKey?: Record<string, TraceResponse>
  onPause: (ticketId: string) => void
  onResume: (ticketId: string) => void
  onRetry: (ticketId: string) => void
  onClearExcerpts: (ticketId: string) => void
  onTrackPr: (ticketId: string, pr: number) => void
  onSetRoleModel: (role: 'main' | 'worker' | 'design', model: string) => void
  onLoadActivityDetail: (seq: number) => Promise<ActivityDetailEntry | null>
  onStartDirected: (ticketId: string) => void
  onOpenInitiative?: (initiativeIdOrSlug: string) => void
  onLoadTrace?: (query: { ticket: string }) => Promise<TraceResponse | null>
  repoActionBusy?: boolean
  onRestartRepo?: (repoKey: string) => void
  onStopRepo?: (repoKey: string) => void
}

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
  onPause,
  onResume,
  onRetry,
  onClearExcerpts,
  onTrackPr,
  onSetRoleModel,
  onLoadActivityDetail,
  onStartDirected,
  canUseInitiatives = false,
  traceByKey = {},
  onOpenInitiative,
  onLoadTrace,
  repoActionBusy = false,
  onRestartRepo,
  onStopRepo,
}) {
  const [expandedSeqs, setExpandedSeqs] = useState<Record<number, boolean>>({})
  const [loadingSeq, setLoadingSeq] = useState<number | null>(null)
  const [loadingTrace, setLoadingTrace] = useState(false)
  const [prInput, setPrInput] = useState('')
  const [modelDrafts, setModelDrafts] = useState<{
    main?: string
    worker?: string
    design?: string
  }>({})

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
  const totalTokens = tokens ? tokens.main + tokens.worker + tokens.design : 0
  const models = workbench?.models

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
          <div className="mono" data-testid="slots-summary">
            {slots
              ? `编码 ${slots.worker.occupied}/${slots.worker.limit} (常规 ${slots.worker.standardLimit}) · 探索 ${slots.design.active}/${slots.design.limit}`
              : '兼容模式未上报槽位'}
          </div>
          <div className="kv-k">累计用量</div>
          <div className="mono" data-testid="tokens-summary">
            {tokens
              ? `${totalTokens.toLocaleString()} tokens (main ${tokens.main} · worker ${tokens.worker} · design ${tokens.design})`
              : '兼容模式未上报'}
          </div>
          <div className="kv-k">角色模型</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(['main', 'worker', 'design'] as const).map((role) => {
              const current = models?.[role] ?? ''
              const val = modelDrafts[role] ?? current
              const disabled = role === 'design' && isLegacy
              return (
                <div key={role} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className="mono" style={{ width: 52, fontSize: 12, color: 'var(--text-3)' }}>
                    {role}
                  </span>
                  <input
                    type="text"
                    value={val}
                    disabled={disabled}
                    placeholder="default"
                    aria-label={`${role} 角色模型`}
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
                    onClick={() => onSetRoleModel(role, val.trim())}
                  >
                    应用
                  </button>
                </div>
              )
            })}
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
              <div>
                <span className="mono">{ticket.status}</span>
                {' · '}
                <span>{formatStage(ticket.stage)}</span>
                {ticket.pauseCause && (
                  <span className="count-pill amber" style={{ marginLeft: 6 }}>
                    暂停原因: {ticket.pauseCause}
                  </span>
                )}
              </div>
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
