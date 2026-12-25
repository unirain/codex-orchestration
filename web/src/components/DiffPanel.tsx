import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { DiffViewMode } from '../state/useWorkbenchStore.ts'
import type {
  RepoSummary,
  StagedReviewComment,
  TicketChangesResponse,
  TicketVerificationRecord,
  TicketVerifyStatusResponse,
  WorkbenchTicket,
} from '../types.ts'
import { buildSplitDiffRows, parseUnifiedDiff } from '../utils/diff.ts'
import { formatClockTime, formatDurationSec } from '../utils/id.ts'
import { renderSafeMarkdown } from '../utils/markdown.ts'

export interface DiffPanelProps {
  activeRepo: RepoSummary | null
  canUseMvp2?: boolean
  ticket: WorkbenchTicket | null
  changes: TicketChangesResponse | null
  changesLoading: boolean
  fileLoading: boolean
  diffMode: DiffViewMode
  activeFilePath: string | null
  stagedComments: StagedReviewComment[]
  reviewBusy: { idempotencyId: string; startedAt: number } | undefined
  verifyStatus?: TicketVerifyStatusResponse | null
  verifyLoading?: boolean
  verifyBusy?: boolean
  onToggleDiffMode: () => void
  onSelectFile: (path: string) => void
  onRefreshChanges: () => void
  onAddComment: (comment: Omit<StagedReviewComment, 'id'>) => void
  onUpdateComment: (commentId: string, newText: string) => void
  onDeleteComment: (commentId: string) => void
  onSubmitReview: () => void
  onRefreshVerify?: () => void
  onTriggerVerify?: (ticketId: string) => void
  onOpenVerifyWaiver?: (opts: {
    ticketId: string
    commit?: string | null
    tree?: string | null
    bundleSha256?: string | null
  }) => void
  onOpenCreateRevisionFromDrift?: (opts: {
    initiativeId: string
    slug: string
    reason: string
  }) => void
  onOpenTicket?: (ticketId: string) => void
}

function verdictTone(verdict: string | null | undefined): string {
  if (!verdict || verdict === 'pending') return ''
  if (verdict === 'pass' || verdict === 'pass-with-followups') return 'green'
  if (verdict === 'fail-drift' || verdict === 'infra_error') return 'red'
  return 'amber'
}

function buildVerifierFallbackMarkdown(rec: TicketVerificationRecord): string {
  const lines: string[] = [
    `### Verifier Report · \`${rec.stage}\` (${rec.verdict})`,
    `- **Commit**: \`${rec.commit.slice(0, 12)}\` · **Tree**: \`${rec.tree.slice(0, 12)}\` · **Round**: \`${rec.round}/2\``,
  ]
  if (rec.commandsRun.length > 0) {
    lines.push(`- **Commands**: ${rec.commandsRun.map((c) => `\`${c}\``).join(', ')}`)
  }
  if (rec.addedTestFiles.length > 0) {
    lines.push(`- **Added Test Files**: ${rec.addedTestFiles.map((f) => `\`${f}\``).join(', ')}`)
  }
  if (rec.driftItems.length > 0) {
    lines.push('', '#### Drift / Protected Files')
    for (const d of rec.driftItems) {
      lines.push(`- **[${d.kind}]** ${d.file ? `\`${d.file}\` ` : ''}${d.summary}${d.evidence ? ` — ${d.evidence}` : ''}`)
    }
  }
  if (rec.blockers.length > 0) {
    lines.push('', '#### Findings & Blockers')
    for (const b of rec.blockers) {
      lines.push(`- **[${b.severity}]** ${b.file ? `\`${b.file}\` ` : ''}${b.summary}${b.recommendation ? ` (建议: ${b.recommendation})` : ''}`)
    }
  }
  if (rec.whatWasNotChecked) {
    lines.push('', `> **未检查范围**: ${rec.whatWasNotChecked}`)
  }
  return lines.join('\n')
}

const SafeVerifierMarkdown: React.FC<{ content: string; testId: string; className?: string }> =
  React.memo(function SafeVerifierMarkdown({ content, testId, className = 'md-view eval-md-view' }) {
    const safeHtml = useMemo(() => renderSafeMarkdown(content), [content])
    return (
      <div
        className={className}
        data-testid={testId}
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
    )
  })

const BusyStopwatch: React.FC<{ startedAt: number }> = ({ startedAt }) => {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const t = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    }, 1000)
    return () => clearInterval(t)
  }, [startedAt])
  return <span className="mono">{formatDurationSec(elapsed)}</span>
}

interface CommentEditorProps {
  title: string
  initialValue?: string
  submitLabel: string
  onCancel: () => void
  onSave: (text: string) => void
}

const CommentEditor: React.FC<CommentEditorProps> = React.memo(function CommentEditor({
  title,
  initialValue = '',
  submitLabel,
  onCancel,
  onSave,
}) {
  const [value, setValue] = useState(initialValue)
  const taRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    taRef.current?.focus()
  }, [])

  return (
    <div className="cmt-box" data-testid="comment-editor">
      <div style={{ fontSize: 11.5, color: 'var(--accent)' }}>{title}</div>
      <textarea
        ref={taRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="写下具体修改建议…"
        aria-label="行级批注输入框"
        data-testid="comment-editor-input"
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <button
          type="button"
          className="flat-btn subtle"
          style={{ height: 26 }}
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="button"
          className="flat-btn primary"
          style={{ height: 26 }}
          disabled={!value.trim()}
          onClick={() => onSave(value.trim())}
          data-testid="save-comment-btn"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  )
})

interface CommentCardProps {
  comment: StagedReviewComment
  isEditing: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: (text: string) => void
  onDelete: () => void
}

const CommentCard: React.FC<CommentCardProps> = React.memo(function CommentCard({
  comment,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
}) {
  if (isEditing) {
    return (
      <CommentEditor
        title={`编辑批注 · ${comment.path}:L${comment.startLine}`}
        initialValue={comment.comment}
        submitLabel="保存"
        onCancel={onCancelEdit}
        onSave={onSaveEdit}
      />
    )
  }

  return (
    <div className="cmt-box" data-testid={`staged-comment-${comment.id}`}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 11.5,
          color: 'var(--text-3)',
        }}
      >
        <span>
          暂存草稿 · L{comment.startLine}
          {comment.endLine > comment.startLine ? `-${comment.endLine}` : ''}
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 20, padding: '0 5px', fontSize: 11 }}
            onClick={onStartEdit}
          >
            编辑
          </button>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 20, padding: '0 5px', fontSize: 11 }}
            onClick={onDelete}
          >
            删除
          </button>
        </div>
      </div>
      <div style={{ fontSize: 13, color: 'var(--text)', whiteSpace: 'pre-wrap' }}>
        {comment.comment}
      </div>
    </div>
  )
})

export const DiffPanel: React.FC<DiffPanelProps> = React.memo(function DiffPanel({
  activeRepo,
  canUseMvp2 = false,
  ticket,
  changes,
  changesLoading,
  fileLoading,
  diffMode,
  activeFilePath,
  stagedComments,
  reviewBusy,
  verifyStatus = null,
  verifyLoading = false,
  verifyBusy = false,
  onToggleDiffMode,
  onSelectFile,
  onRefreshChanges,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
  onSubmitReview,
  onRefreshVerify,
  onTriggerVerify,
  onOpenVerifyWaiver,
  onOpenCreateRevisionFromDrift,
  onOpenTicket,
}) {
  const [addingTarget, setAddingTarget] = useState<{
    path: string
    line: number
    snippet: string
  } | null>(null)
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)
  const [verifierDrawerOpen, setVerifierDrawerOpen] = useState(false)
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const [choiceASelected, setChoiceASelected] = useState(false)

  useEffect(() => {
    setAddingTarget(null)
    setEditingCommentId(null)
    setVerifierDrawerOpen(false)
    setSelectedRecordId(null)
    setChoiceASelected(false)
  }, [ticket?.id, activeRepo?.repoKey])

  const selectedFileSummary = useMemo(() => {
    if (!changes?.files.length) return null
    if (activeFilePath) {
      return changes.files.find((f) => f.path === activeFilePath) ?? changes.files[0]
    }
    return changes.files[0]
  }, [changes, activeFilePath])

  const activeFileDiff = useMemo(() => {
    if (!changes || !selectedFileSummary) return null
    return changes.diffs.find((d) => d.path === selectedFileSummary.path) ?? null
  }, [changes, selectedFileSummary])

  const parsedLines = useMemo(
    () => (activeFileDiff && !activeFileDiff.binary ? parseUnifiedDiff(activeFileDiff.patch) : []),
    [activeFileDiff],
  )

  const splitRows = useMemo(
    () => (diffMode === 'split' ? buildSplitDiffRows(parsedLines) : []),
    [diffMode, parsedLines],
  )

  if (!activeRepo) {
    return (
      <div style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center' }}>
        暂无仓库
      </div>
    )
  }

  if (activeRepo.legacy || !activeRepo.capabilities.changes) {
    return (
      <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="diff-legacy-disabled">
        <div style={{ fontWeight: 600, color: 'var(--amber)' }}>
          兼容模式 (legacy) · Diff 审阅不可用
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
          {activeRepo.legacyReason || '当前单库宿主不支持 ticket-changes 与 review-submit 扩展命令，请升级单库后台或切换至「过程」面板查看基础状态。'}
        </div>
      </div>
    )
  }

  if (!ticket) {
    return (
      <div style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center' }}>
        暂无工单 Diff
      </div>
    )
  }

  if (changesLoading && !changes) {
    return (
      <div className="skel-wrap" data-testid="diff-skeleton">
        <div className="skel" style={{ width: '45%' }} />
        <div className="skel" style={{ width: '92%', height: 18 }} />
        <div className="skel" style={{ width: '78%' }} />
        <div className="skel" style={{ width: '86%' }} />
      </div>
    )
  }

  const files = changes?.files ?? []
  const totalAdd = files.reduce((sum, f) => sum + f.additions, 0)
  const totalDel = files.reduce((sum, f) => sum + f.deletions, 0)
  const isEnded =
    ticket.stage?.stage === 'ended' ||
    /^(completed|failed|cancelled|merged|closed|dropped|stopped)$/.test(ticket.status)
  const canReview = activeRepo.capabilities.review && !isEnded
  const isBusy = Boolean(reviewBusy)

  // Two-stage Verifier computed state (strictly read-only; zero POST)
  const verifySummary = ticket.verification ?? null
  const verifyRecords = verifyStatus?.records ?? []
  const latestRecord = verifyStatus?.latest ?? verifyRecords[0] ?? null
  const activeJob = verifyStatus?.activeJob ?? null
  const activeJobState = activeJob?.state ?? verifySummary?.activeJobStatus ?? null
  const maxRounds = verifyStatus?.maxReworkRounds ?? verifySummary?.maxRounds ?? 2
  const reworkRounds = verifyStatus?.reworkRounds ?? verifySummary?.round ?? latestRecord?.round ?? 0
  const latestVerdict = latestRecord?.verdict ?? verifySummary?.verdict ?? null
  const latestStage = latestRecord?.stage ?? verifySummary?.stage ?? null
  const allDriftItems =
    latestRecord?.driftItems ??
    verifySummary?.driftItems ??
    []
  const allBlockers =
    latestRecord?.blockers ??
    verifySummary?.blockers ??
    []
  const hasProtectedHit =
    latestStage === 'protected_diff' ||
    allDriftItems.some((d) => d.kind === 'protected_file')
  const isFailDrift = latestVerdict === 'fail-drift' || hasProtectedHit
  const isFuseTripped = reworkRounds >= maxRounds && latestVerdict === 'fail-rework'
  const isSecurityViolation = Boolean(
    latestRecord?.securityViolation || verifySummary?.securityViolation,
  )
  const isInfraError = latestVerdict === 'infra_error'
  const gateAllowed = Boolean(
    verifyStatus?.gate?.allowed ||
      latestVerdict === 'pass' ||
      latestVerdict === 'pass-with-followups' ||
      latestVerdict === 'waived',
  )
  const stage1Record = verifyRecords.find((r) => r.stage === 'test') ?? null
  const stage2Record = verifyRecords.find((r) => r.stage === 'check') ?? null

  const stage1Badge = (() => {
    if (latestVerdict === 'waived' || latestStage === 'waived') {
      return { tone: 'amber', text: '阶段 1 外环测试: 已豁免' }
    }
    if (latestStage === 'protected_diff') {
      return { tone: 'red', text: '阶段 1 外环测试: 拦截(protectedFiles)' }
    }
    if (stage1Record) {
      return {
        tone: verdictTone(stage1Record.verdict),
        text: `阶段 1 外环测试: ${stage1Record.verdict}`,
      }
    }
    if (latestStage === 'test' && latestVerdict) {
      return { tone: verdictTone(latestVerdict), text: `阶段 1 外环测试: ${latestVerdict}` }
    }
    if (latestStage === 'check' && latestVerdict) {
      return { tone: 'green', text: '阶段 1 外环测试: pass' }
    }
    if (activeJobState) {
      return { tone: 'accent', text: `阶段 1 外环测试: ${activeJobState}` }
    }
    return { tone: '', text: '阶段 1 外环测试: 待运行' }
  })()

  const stage2Badge = (() => {
    if (latestVerdict === 'waived' || latestStage === 'waived') {
      return { tone: 'amber', text: '阶段 2 只读核查: 已豁免' }
    }
    if (stage2Record) {
      return {
        tone: verdictTone(stage2Record.verdict),
        text: `阶段 2 只读核查: ${stage2Record.verdict}`,
      }
    }
    if (latestStage === 'check' && latestVerdict) {
      return { tone: verdictTone(latestVerdict), text: `阶段 2 只读核查: ${latestVerdict}` }
    }
    if (latestStage === 'protected_diff') {
      return { tone: 'red', text: '阶段 2 只读核查: fail-drift' }
    }
    if (activeJobState) {
      return { tone: 'accent', text: `阶段 2 只读核查: 排队中` }
    }
    return { tone: '', text: '阶段 2 只读核查: 待运行' }
  })()

  const activeDrawerRecord: TicketVerificationRecord | null =
    (selectedRecordId && verifyRecords.find((r) => r.id === selectedRecordId)) ||
    latestRecord ||
    (verifySummary
      ? {
          id: verifySummary.id,
          ticketId: ticket.id,
          initiativeId: ticket.initiativeId ?? null,
          deliverableId: ticket.deliverableId ?? null,
          revisionId: ticket.revisionId ?? null,
          commit: verifySummary.commit,
          tree: verifySummary.tree,
          bundleSha256: verifySummary.bundleSha256,
          stage: (['protected_diff', 'test', 'check', 'waived'].includes(verifySummary.stage)
            ? verifySummary.stage
            : 'check') as TicketVerificationRecord['stage'],
          verdict: (['pass', 'pass-with-followups', 'fail-rework', 'fail-drift', 'infra_error', 'waived'].includes(
            verifySummary.verdict,
          )
            ? verifySummary.verdict
            : 'fail-rework') as TicketVerificationRecord['verdict'],
          round: verifySummary.round,
          blockers: verifySummary.blockers.map((b) => ({
            severity: (['BLOCKER', 'IMPORTANT', 'NIT'].includes(b.severity)
              ? b.severity
              : 'IMPORTANT') as 'BLOCKER' | 'IMPORTANT' | 'NIT',
            summary: b.summary,
            file: b.file,
          })),
          driftItems: verifySummary.driftItems.map((d) => ({
            kind: (['protected_file', 'spec_drift', 'plan_drift', 'decision_drift', 'scope_creep'].includes(
              d.kind,
            )
              ? d.kind
              : 'spec_drift') as TicketVerificationRecord['driftItems'][number]['kind'],
            summary: d.summary,
            file: d.file,
            pattern: d.pattern,
          })),
          commandsRun: [],
          addedTestFiles: [],
          whatWasNotChecked: '',
          waiverId: verifySummary.waiverId,
          reportPath: verifySummary.reportPath,
          patchPath: verifySummary.patchPath,
          threadId: null,
          model: null,
          securityViolation: verifySummary.securityViolation,
          idempotencyKey: null,
          payloadHash: null,
          createdAt: verifySummary.updatedAt,
          completedAt: verifySummary.updatedAt,
        }
      : null)

  const showVerifierBar = Boolean(
    canUseMvp2 ||
      verifySummary ||
      verifyStatus ||
      (activeRepo.capabilities.mvp1 && activeRepo.capabilities.mvp2 === false && ticket.deliverableId),
  )

  const verifierSection = showVerifierBar ? (
    <div className="verifier-bar-wrap" data-testid="verifier-status-bar">
      <div className="verifier-top-row">
        <div className="verifier-badges">
          <span className={`count-pill ${stage1Badge.tone}`} data-testid="verifier-stage1-badge">
            {stage1Badge.text}
          </span>
          <span className={`count-pill ${stage2Badge.tone}`} data-testid="verifier-stage2-badge">
            {stage2Badge.text}
          </span>
          <span
            className={`count-pill mono ${
              isFuseTripped ? 'red' : reworkRounds > 0 ? 'amber' : ''
            }`}
            data-testid="verifier-rework-counter"
          >
            返工 {reworkRounds}/{maxRounds}
            {isFuseTripped ? ' · 已熔断 (Blocked)' : ''}
          </span>
          <span
            className={`count-pill ${gateAllowed ? 'green' : latestVerdict ? verdictTone(latestVerdict) : ''}`}
            data-testid="verifier-gate-badge"
          >
            {gateAllowed
              ? latestVerdict === 'waived'
                ? '✓ 验证已豁免'
                : '✓ 验证通过'
              : activeJobState
                ? `验证 ${activeJobState}…`
                : '待验证门禁'}
          </span>
          {allBlockers.length > 0 && (
            <span className="count-pill red mono" data-testid="verifier-blockers-count">
              缺陷 ×{allBlockers.length}
            </span>
          )}
          {!canUseMvp2 && (
            <span className="count-pill" data-testid="verifier-mvp2-degraded">
              需 MVP-2 宿主
            </span>
          )}
        </div>

        <div className="verifier-actions">
          {activeDrawerRecord && (
            <button
              type="button"
              className={`flat-btn subtle compact-btn ${verifierDrawerOpen ? 'active-chip' : ''}`}
              onClick={() => setVerifierDrawerOpen((prev) => !prev)}
              data-testid="toggle-verifier-drawer-btn"
            >
              {verifierDrawerOpen
                ? '收起报告'
                : `验证报告${verifyRecords.length > 0 ? ` (${verifyRecords.length})` : ''}`}
            </button>
          )}
          {onRefreshVerify && canUseMvp2 && (
            <button
              type="button"
              className="flat-btn subtle compact-btn"
              disabled={verifyLoading}
              onClick={onRefreshVerify}
              data-testid="refresh-verifier-btn"
            >
              {verifyLoading ? '刷新…' : '刷新状态'}
            </button>
          )}
          <button
            type="button"
            className="flat-btn subtle compact-btn"
            disabled={!canUseMvp2 || isEnded || verifyBusy || Boolean(activeJobState)}
            title={!canUseMvp2 ? '当前宿主未启用 MVP-2 (capabilities.mvp2 = false)' : undefined}
            onClick={() => onTriggerVerify?.(ticket.id)}
            data-testid="trigger-verifier-btn"
          >
            {verifyBusy ? '入队中…' : activeJobState ? '验证中…' : '运行验证'}
          </button>
          <button
            type="button"
            className="flat-btn subtle compact-btn"
            disabled={!canUseMvp2 || isEnded}
            title={!canUseMvp2 ? '当前宿主未启用 MVP-2 (capabilities.mvp2 = false)' : undefined}
            onClick={() =>
              onOpenVerifyWaiver?.({
                ticketId: ticket.id,
                commit: latestRecord?.commit ?? verifySummary?.commit ?? changes?.baseCommit ?? null,
                tree: latestRecord?.tree ?? verifySummary?.tree ?? changes?.baseTree ?? null,
                bundleSha256: latestRecord?.bundleSha256 ?? verifySummary?.bundleSha256 ?? null,
              })
            }
            data-testid="open-verify-waiver-btn"
          >
            显式豁免验证
          </button>
        </div>
      </div>

      {isSecurityViolation && (
        <div className="doc-banner danger" data-testid="verifier-security-banner">
          <div>
            <strong>安全拦截（VERIFIER_SECURITY_VIOLATION）：</strong>
            阶段 1 外环测试容器尝试越界写入 <code className="mono">allowedTestPaths</code> 之外或篡改{' '}
            <code className="mono">HEAD</code>，结果已被宿主 fail-closed 作废。
          </div>
        </div>
      )}

      {isFailDrift && (
        <div className="doc-banner danger verifier-drift-banner" data-testid="verifier-drift-decision-banner">
          <div>
            <strong>
              ⛔ {hasProtectedHit ? '命中受保护面 (protectedFiles) · ' : ''}设计漂移即停（fail-drift · 零自动返工）
            </strong>
            ：工单已置为 <code className="mono">Blocked</code> 并暂停，请做出人工裁决：
          </div>
          {allDriftItems.length > 0 && (
            <ul className="compact-list" data-testid="verifier-drift-items">
              {allDriftItems.map((item, idx) => (
                <li key={idx} className="mono">
                  [{item.kind}] {item.file ? `${item.file} ` : ''}
                  {item.pattern ? `(pattern: ${item.pattern}) ` : ''}
                  {item.summary}
                </li>
              ))}
            </ul>
          )}
          <div className="verifier-drift-choices">
            <button
              type="button"
              className="flat-btn compact-btn"
              onClick={() => {
                setChoiceASelected(true)
                const firstFile = allDriftItems.find((d) => d.file)?.file
                if (firstFile && files.some((f) => f.path === firstFile)) {
                  onSelectFile(firstFile)
                }
              }}
              data-testid="drift-choice-a-btn"
            >
              选项 A：坚持原设计（返工代码）
            </button>
            <button
              type="button"
              className="flat-btn primary compact-btn"
              disabled={!canUseMvp2 || !ticket.initiativeId}
              title={
                !canUseMvp2
                  ? '需 MVP-2 宿主'
                  : !ticket.initiativeId
                    ? '该工单未关联设计主题，无法发起设计修订'
                    : '跳转到关联主题发起新设计修订草稿'
              }
              onClick={() => {
                if (!ticket.initiativeId) return
                const summary = allDriftItems
                  .map((d) => `${d.kind}${d.file ? `:${d.file}` : ''} ${d.summary}`)
                  .join('; ')
                onOpenCreateRevisionFromDrift?.({
                  initiativeId: ticket.initiativeId,
                  slug: ticket.initiativeSlug ?? ticket.initiativeId,
                  reason: `因工单 ${ticket.id} Verifier 判定 fail-drift（${summary || '设计漂移'}），发起新修订对齐设计。`,
                })
              }}
              data-testid="drift-choice-b-btn"
            >
              选项 B：修订设计（发起新修订）
            </button>
          </div>
          {choiceASelected && (
            <div className="verifier-choice-a-guide" data-testid="drift-choice-a-guide">
              ✓ 已选择 <strong>选项 A（坚持原设计）</strong>：请在下方 Diff 定位并批注违规改动（回退对受保护文件的修改），提交修改意见或在「过程」面板手动恢复工单返工。
            </div>
          )}
        </div>
      )}

      {isFuseTripped && (
        <div className="doc-banner danger" data-testid="verifier-fuse-banner">
          <div>
            <strong>⚡ 自动返工熔断已触发（{reworkRounds}/{maxRounds} · Blocked）：</strong>
            已达到最大 2 轮自动返工上限，宿主已暂停自动返工并升级人工处理。请审阅验证报告后在下方批注修复，或按需执行显式豁免。
          </div>
        </div>
      )}

      {isInfraError && (
        <div className="doc-banner warn" data-testid="verifier-infra-banner">
          <div>
            <strong>基础设施异常（infra_error）：</strong>
            验证容器/超时异常<strong>未计入 2 轮返工配额</strong>。环境恢复后可点击「运行验证」重试，或人工核对后显式豁免。
          </div>
        </div>
      )}

      {verifierDrawerOpen && activeDrawerRecord && (
        <div className="verifier-drawer" data-testid="verifier-report-drawer">
          <div className="drawer-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong>两段式 Verifier 验证报告原文</strong>
              <span className={`count-pill ${verdictTone(activeDrawerRecord.verdict)}`}>
                {activeDrawerRecord.stage} · {activeDrawerRecord.verdict}
              </span>
              <span className="count-pill mono">
                Round {activeDrawerRecord.round}/{maxRounds}
              </span>
              {activeDrawerRecord.waiverId && (
                <span className="count-pill amber mono">waiver: {activeDrawerRecord.waiverId}</span>
              )}
            </div>
            <button
              type="button"
              className="flat-btn subtle compact-btn"
              onClick={() => setVerifierDrawerOpen(false)}
              data-testid="close-verifier-drawer-btn"
            >
              收起
            </button>
          </div>

          {verifyRecords.length > 1 && (
            <div className="eval-round-tabs" role="tablist" aria-label="验证历史记录切换">
              {verifyRecords.map((rec) => (
                <button
                  key={rec.id}
                  type="button"
                  className={`file-chip mono ${activeDrawerRecord.id === rec.id ? 'active' : ''}`}
                  onClick={() => setSelectedRecordId(rec.id)}
                  data-testid={`verifier-record-tab-${rec.id}`}
                >
                  R{rec.round} · {rec.stage} ({rec.verdict})
                </button>
              ))}
            </div>
          )}

          <div className="eval-meta-grid mono">
            <span>commit={activeDrawerRecord.commit.slice(0, 10)}</span>
            <span>tree={activeDrawerRecord.tree.slice(0, 10)}</span>
            {activeDrawerRecord.bundleSha256 && (
              <span>bundle={activeDrawerRecord.bundleSha256.slice(0, 10)}</span>
            )}
            {activeDrawerRecord.revisionId && <span>rev={activeDrawerRecord.revisionId}</span>}
            {activeDrawerRecord.model && <span>model={activeDrawerRecord.model}</span>}
            {activeDrawerRecord.threadId && (
              <span>cold-thread={activeDrawerRecord.threadId.slice(0, 12)}</span>
            )}
            <span>{formatClockTime(activeDrawerRecord.completedAt ?? activeDrawerRecord.createdAt)}</span>
          </div>

          {(activeDrawerRecord.commandsRun.length > 0 || activeDrawerRecord.addedTestFiles.length > 0) && (
            <div className="verifier-meta-lists mono">
              {activeDrawerRecord.commandsRun.length > 0 && (
                <div>命令：{activeDrawerRecord.commandsRun.join(' ; ')}</div>
              )}
              {activeDrawerRecord.addedTestFiles.length > 0 && (
                <div>外环新增测试：{activeDrawerRecord.addedTestFiles.join(', ')}</div>
              )}
            </div>
          )}

          {activeDrawerRecord.blockers.length > 0 && (
            <div className="eval-findings" data-testid="verifier-blockers-list">
              {activeDrawerRecord.blockers.map((b, i) => (
                <div key={i} className="eval-finding-row">
                  <span
                    className={`count-pill ${
                      b.severity === 'BLOCKER' ? 'red' : b.severity === 'IMPORTANT' ? 'amber' : ''
                    }`}
                  >
                    {b.severity}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: 12.5 }}>
                      {b.file && <code className="mono">{b.file} </code>}
                      {b.summary}
                    </div>
                    {b.recommendation && (
                      <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                        建议：{b.recommendation}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeDrawerRecord.whatWasNotChecked && (
            <div className="eval-not-checked">
              <strong>未检查范围：</strong>
              {activeDrawerRecord.whatWasNotChecked}
            </div>
          )}

          <div className="eval-raw-wrap">
            <div className="eval-raw-label">
              Verifier 完整报告（DOMPurify 安全消毒
              {activeDrawerRecord.reportPath ? ` · ${activeDrawerRecord.reportPath}` : ''}）
            </div>
            <SafeVerifierMarkdown
              content={activeDrawerRecord.report || buildVerifierFallbackMarkdown(activeDrawerRecord)}
              testId="verifier-report-markdown"
            />
          </div>

          {(activeDrawerRecord.patchSummary || activeDrawerRecord.patchPath) && (
            <div className="eval-raw-wrap">
              <div className="eval-raw-label">
                Stage 1 补丁摘要（DOMPurify 安全消毒
                {activeDrawerRecord.patchPath ? ` · ${activeDrawerRecord.patchPath}` : ''}）
              </div>
              <SafeVerifierMarkdown
                content={
                  activeDrawerRecord.patchSummary ||
                  `只读外环测试补丁导出路径：\`${activeDrawerRecord.patchPath}\`（权限 0600，绝未触碰 Builder 分支）`
                }
                testId="verifier-patch-summary"
              />
            </div>
          )}
        </div>
      )}
    </div>
  ) : null

  if (changes && changes.state !== 'ok') {
    return (
      <div data-testid="diff-panel">
        {verifierSection}
        <div
          style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }}
          data-testid="diff-unavailable"
        >
          <div style={{ fontWeight: 600 }}>
            {changes.state === 'missing' ? '工作区目录暂不存在' : '非 Git Worktree 模式'}
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            {changes.state === 'missing'
              ? `工单 ${ticket.id} 尚未准备本地 worktree 或目录已清理。`
              : `工单 ${ticket.id} 工作区缺少 Git 元数据（state: no-git），无法计算 baseTree 与 Diff。`}
          </div>
          <div>
            <button type="button" className="flat-btn" onClick={onRefreshChanges}>
              重新检查
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div data-testid="diff-panel">
      <div className="sticky-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, flexWrap: 'wrap' }}>
          <strong className="mono">{ticket.id}</strong>
          {ticket.revisionId && (
            <span className="count-pill mono" data-testid="diff-ticket-revision">
              {ticket.revisionId}
            </span>
          )}
          <span className="mono" style={{ color: 'var(--green)' }}>
            +{totalAdd}
          </span>
          <span className="mono" style={{ color: 'var(--red)' }}>
            -{totalDel}
          </span>
          {changes?.baseTree && (
            <span className="mono" style={{ color: 'var(--text-3)', fontSize: 11.5 }} title={changes.baseTree}>
              {changes.baseTree.slice(0, 7)}
            </span>
          )}
          {ticket.supersededByTicketId && (
            <button
              type="button"
              className="count-pill amber mono"
              onClick={() => onOpenTicket?.(ticket.supersededByTicketId!)}
              data-testid="diff-superseded-by-link"
            >
              已被替代 → {ticket.supersededByTicketId}
            </button>
          )}
          {ticket.supersedesTicketId && (
            <button
              type="button"
              className="count-pill mono"
              onClick={() => onOpenTicket?.(ticket.supersedesTicketId!)}
              data-testid="diff-supersedes-link"
            >
              替代旧单 {ticket.supersedesTicketId} →
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            onClick={onToggleDiffMode}
            data-testid="diff-mode-btn"
          >
            {diffMode === 'unified' ? 'Split' : 'Unified'}
          </button>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            onClick={onRefreshChanges}
            data-testid="refresh-diff-btn"
          >
            刷新
          </button>
          <button
            type="button"
            className="flat-btn primary"
            style={{ height: 26, fontSize: 12 }}
            disabled={!canReview || stagedComments.length === 0 || isBusy || !changes?.baseTree}
            onClick={onSubmitReview}
            data-testid="submit-review-btn"
          >
            {isBusy ? '提交中…' : `提交修改意见 (${stagedComments.length})`}
          </button>
        </div>
      </div>

      {verifierSection}

      {isBusy && reviewBusy && (
        <div className="diff-busy" data-testid="review-busy-bar">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="spin" />
            正在投递 {stagedComments.length} 条批注至 {ticket.id}…
          </span>
          <BusyStopwatch startedAt={reviewBusy.startedAt} />
        </div>
      )}

      {changes?.truncated && (
        <div
          style={{
            padding: '6px 14px',
            fontSize: 12,
            background: 'var(--amber-bg)',
            color: 'var(--amber)',
            borderBottom: '1px solid var(--line)',
          }}
        >
          多文件聚合预览已达 256 KiB 上限，点击具体文件芯片可按需加载单文件完整 Diff（上限 64 KiB）。
        </div>
      )}

      {files.length > 0 ? (
        <div className="file-bar">
          {files.map((f) => {
            const count = stagedComments.filter((c) => c.path === f.path).length
            const isActive = selectedFileSummary?.path === f.path
            return (
              <button
                type="button"
                key={f.path}
                className={`file-chip mono ${isActive ? 'active' : ''}`}
                onClick={() => {
                  setAddingTarget(null)
                  onSelectFile(f.path)
                }}
                data-testid={`file-chip-${f.path}`}
              >
                {f.path} {count > 0 ? `(${count})` : ''}
              </button>
            )
          })}
        </div>
      ) : (
        <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
          当前工作区暂无未提交变更
        </div>
      )}

      {fileLoading ? (
        <div className="skel-wrap" data-testid="diff-file-skeleton">
          <div className="skel" style={{ width: '50%' }} />
          <div className="skel" style={{ width: '88%' }} />
          <div className="skel" style={{ width: '72%' }} />
          <div className="skel" style={{ width: '80%' }} />
        </div>
      ) : selectedFileSummary && activeFileDiff?.binary ? (
        <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>
          二进制文件（{selectedFileSummary.path}），不支持行级 Diff 展示。
        </div>
      ) : selectedFileSummary && !activeFileDiff ? (
        <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>
          未获取到 {selectedFileSummary.path} 的 Diff 内容，请点击「刷新」重试。
        </div>
      ) : selectedFileSummary && activeFileDiff ? (
        <>
          {activeFileDiff.truncated && (
            <div
              style={{
                padding: '6px 14px',
                fontSize: 12,
                background: 'var(--amber-bg)',
                color: 'var(--amber)',
                borderBottom: '1px solid var(--line)',
              }}
            >
              单文件 Diff 已达 64 KiB 上限，以下为截断视图。
            </div>
          )}

          {diffMode === 'unified' ? (
            <table className="diff-tbl mono" data-testid="diff-unified-table">
              <tbody>
                {parsedLines.map((ln) => {
                  if (ln.type === 'hunk') {
                    return (
                      <tr key={ln.key} className="hunk">
                        <td colSpan={3}>{ln.text}</td>
                      </tr>
                    )
                  }
                  const lineNum = ln.anchorLine ?? 1
                  const lineComments = stagedComments.filter(
                    (c) => c.path === selectedFileSummary.path && c.startLine === lineNum,
                  )
                  const isAddingHere =
                    addingTarget &&
                    addingTarget.path === selectedFileSummary.path &&
                    addingTarget.line === lineNum
                  const prefix = ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '

                  return (
                    <React.Fragment key={ln.key}>
                      <tr className={ln.type}>
                        <td className="ln">{ln.oldLine ?? ''}</td>
                        <td className="ln">{ln.newLine ?? ''}</td>
                        <td className="code">
                          <button
                            type="button"
                            className={`plus-btn ${lineComments.length > 0 ? 'has' : ''}`}
                            aria-label={`批注第 ${lineNum} 行`}
                            data-testid={`add-comment-${lineNum}`}
                            onClick={() =>
                              setAddingTarget({
                                path: selectedFileSummary.path,
                                line: lineNum,
                                snippet: ln.text,
                              })
                            }
                          >
                            +
                          </button>
                          {prefix} {ln.text}
                        </td>
                      </tr>

                      {lineComments.map((c) => (
                        <tr key={c.id}>
                          <td colSpan={3} style={{ padding: 0 }}>
                            <CommentCard
                              comment={c}
                              isEditing={editingCommentId === c.id}
                              onStartEdit={() => setEditingCommentId(c.id)}
                              onCancelEdit={() => setEditingCommentId(null)}
                              onSaveEdit={(newText) => {
                                onUpdateComment(c.id, newText)
                                setEditingCommentId(null)
                              }}
                              onDelete={() => onDeleteComment(c.id)}
                            />
                          </td>
                        </tr>
                      ))}

                      {isAddingHere && (
                        <tr>
                          <td colSpan={3} style={{ padding: 0 }}>
                            <CommentEditor
                              title={`${selectedFileSummary.path}:L${lineNum} · 暂存行级批注`}
                              submitLabel="暂存"
                              onCancel={() => setAddingTarget(null)}
                              onSave={(commentText) => {
                                onAddComment({
                                  path: addingTarget.path,
                                  startLine: addingTarget.line,
                                  endLine: addingTarget.line,
                                  excerpt: addingTarget.snippet,
                                  comment: commentText,
                                })
                                setAddingTarget(null)
                              }}
                            />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <div className="mono" data-testid="diff-split-view">
              {splitRows.map((row) => {
                if (row.hunkText !== undefined) {
                  return (
                    <div
                      key={row.key}
                      style={{
                        padding: '5px 12px',
                        background: 'var(--bg-side)',
                        color: 'var(--text-3)',
                        fontSize: 11.5,
                        borderBottom: '1px solid var(--line)',
                      }}
                    >
                      {row.hunkText}
                    </div>
                  )
                }

                const lineNum = row.anchorLine ?? 1
                const lineComments = stagedComments.filter(
                  (c) => c.path === selectedFileSummary.path && c.startLine === lineNum,
                )
                const isAddingHere =
                  addingTarget &&
                  addingTarget.path === selectedFileSummary.path &&
                  addingTarget.line === lineNum

                return (
                  <React.Fragment key={row.key}>
                    <div className="split-row">
                      <div className={`split-col ${row.left.type === 'del' ? 'del' : ''}`}>
                        <div className="split-ln">{row.left.line ?? ''}</div>
                        <div className="split-code">{row.left.text}</div>
                      </div>
                      <div className={`split-col ${row.right.type === 'add' ? 'add' : ''}`}>
                        <div className="split-ln">{row.right.line ?? ''}</div>
                        <div className="split-code">
                          {row.anchorLine !== null && (
                            <button
                              type="button"
                              className={`plus-btn ${lineComments.length > 0 ? 'has' : ''}`}
                              aria-label={`批注第 ${lineNum} 行`}
                              onClick={() =>
                                setAddingTarget({
                                  path: selectedFileSummary.path,
                                  line: lineNum,
                                  snippet: row.anchorSnippet,
                                })
                              }
                            >
                              +
                            </button>
                          )}
                          {row.right.text}
                        </div>
                      </div>
                    </div>

                    {lineComments.map((c) => (
                      <CommentCard
                        key={c.id}
                        comment={c}
                        isEditing={editingCommentId === c.id}
                        onStartEdit={() => setEditingCommentId(c.id)}
                        onCancelEdit={() => setEditingCommentId(null)}
                        onSaveEdit={(newText) => {
                          onUpdateComment(c.id, newText)
                          setEditingCommentId(null)
                        }}
                        onDelete={() => onDeleteComment(c.id)}
                      />
                    ))}

                    {isAddingHere && (
                      <CommentEditor
                        title={`${selectedFileSummary.path}:L${lineNum} · 暂存行级批注`}
                        submitLabel="暂存"
                        onCancel={() => setAddingTarget(null)}
                        onSave={(commentText) => {
                          onAddComment({
                            path: addingTarget.path,
                            startLine: addingTarget.line,
                            endLine: addingTarget.line,
                            excerpt: addingTarget.snippet,
                            comment: commentText,
                          })
                          setAddingTarget(null)
                        }}
                      />
                    )}
                  </React.Fragment>
                )
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
})
