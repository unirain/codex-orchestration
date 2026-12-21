import React, { useEffect, useMemo, useRef, useState } from 'react'
import type {
  InitiativeDetailResponse,
  InitiativeDoc,
  InitiativeListItem,
  RepoSummary,
} from '../types.ts'
import { renderSafeMarkdown } from '../utils/markdown.ts'
import { loadInitiativeDraft, saveInitiativeDraft } from '../utils/storage.ts'

export interface DocumentsPanelProps {
  activeRepo: RepoSummary | null
  canUseInitiatives: boolean
  initiativeSummary: InitiativeListItem | null
  detail: InitiativeDetailResponse | null
  activeDocName: string
  docLoading: boolean
  onSelectDoc: (filename: string) => void
  onApproveDoc: (initiativeId: string, docPath: string, sha256: string) => Promise<void>
  onOpenSpawnModal: () => void
  onArchiveInitiative: (initiativeId: string) => Promise<void>
  onSendFollowup: (initiativeId: string, text: string, clearInput: () => void) => Promise<void>
  onOpenTicket: (ticketId: string) => void
}

const STAGE_ORDER = [
  'discovery',
  'intent',
  'spec',
  'plan',
  'awaiting_approval',
  'executing',
  'completed',
] as const

const SafeDocMarkdown: React.FC<{ content: string }> = React.memo(function SafeDocMarkdown({
  content,
}) {
  const safeHtml = useMemo(() => renderSafeMarkdown(content), [content])
  return (
    <div
      className="md-view"
      data-testid="doc-markdown-view"
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  )
})

export const DocumentsPanel: React.FC<DocumentsPanelProps> = React.memo(
  function DocumentsPanel({
    activeRepo,
    canUseInitiatives,
    initiativeSummary,
    detail,
    activeDocName,
    docLoading,
    onSelectDoc,
    onApproveDoc,
    onOpenSpawnModal,
    onArchiveInitiative,
    onSendFollowup,
    onOpenTicket,
  }) {
    const repoKey = activeRepo?.repoKey ?? ''
    const initId = detail?.initiative.id ?? initiativeSummary?.id ?? ''
    const [followupText, setFollowupText] = useState(() =>
      repoKey && initId ? loadInitiativeDraft(repoKey, initId) : '',
    )
    const [approving, setApproving] = useState(false)
    const [archiving, setArchiving] = useState(false)
    const [sendingFollowup, setSendingFollowup] = useState(false)
    const isComposingRef = useRef(false)
    const prevKeyRef = useRef(`${repoKey}::${initId}`)

    useEffect(() => {
      const nextKey = `${repoKey}::${initId}`
      if (prevKeyRef.current !== nextKey) {
        prevKeyRef.current = nextKey
        setFollowupText(repoKey && initId ? loadInitiativeDraft(repoKey, initId) : '')
        isComposingRef.current = false
      }
    }, [repoKey, initId])

    if (!activeRepo) {
      return (
        <div style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center' }}>
          暂无仓库
        </div>
      )
    }

    if (!canUseInitiatives) {
      return (
        <div
          style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }}
          data-testid="doc-legacy-disabled"
        >
          <div style={{ fontWeight: 600, color: 'var(--amber)' }}>
            兼容模式 · 主题与文档面板不可用
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            {activeRepo.legacyReason ||
              '当前单库宿主不支持 Phase B initiatives-* 命令（capabilities.initiatives = false），已保留 Phase A 对话、Diff 与控制能力。'}
          </div>
        </div>
      )
    }

    if (!initiativeSummary && !detail) {
      return (
        <div
          style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center', fontSize: 13 }}
          data-testid="doc-empty-state"
        >
          当前仓库暂无活跃探索主题。在对话流提出开放式需求或架构讨论即可开启主题。
        </div>
      )
    }

    const stage = detail?.initiative.stage ?? initiativeSummary?.stage ?? 'discovery'
    const isArchived = stage === 'archived'
    const curStageIdx = STAGE_ORDER.indexOf(stage as (typeof STAGE_ORDER)[number])
    const docs: InitiativeDoc[] = detail?.docs ?? []
    const activeDoc =
      docs.find((d) => d.filename === activeDocName) ??
      docs.find((d) => d.filename === 'plan.md') ??
      docs[0] ??
      null

    const linkedTickets = detail?.tickets ?? []
    const isPlanDoc = activeDoc?.filename === 'plan.md'
    const canSpawnFromPlan = Boolean(
      !isArchived && isPlanDoc && activeDoc?.approvalStatus === 'valid',
    )

    const handleApprove = async () => {
      if (!activeDoc || !initId || approving || isArchived) return
      setApproving(true)
      try {
        await onApproveDoc(initId, activeDoc.filename, activeDoc.sha256)
      } finally {
        setApproving(false)
      }
    }

    const handleArchive = async () => {
      if (!initId || archiving || isArchived) return
      setArchiving(true)
      try {
        await onArchiveInitiative(initId)
      } finally {
        setArchiving(false)
      }
    }

    const triggerFollowupSend = () => {
      const trimmed = followupText.trim()
      if (!trimmed || !initId || sendingFollowup || isArchived) return
      setSendingFollowup(true)
      const clearFn = () => {
        setFollowupText('')
        if (repoKey && initId) saveInitiativeDraft(repoKey, initId, '')
      }
      void onSendFollowup(initId, trimmed, clearFn).finally(() => {
        setSendingFollowup(false)
      })
    }

    return (
      <div className="doc-panel" data-testid="documents-panel">
        <div className="stage-line" data-testid="initiative-stage-line">
          {STAGE_ORDER.map((s, idx) => {
            const cls =
              curStageIdx >= 0
                ? idx < curStageIdx
                  ? 'done'
                  : idx === curStageIdx
                    ? 'cur'
                    : ''
                : ''
            return (
              <React.Fragment key={s}>
                {idx > 0 && <span>/</span>}
                <span className={`stage-node ${cls}`}>
                  {idx < curStageIdx ? '✓ ' : ''}
                  {s}
                </span>
              </React.Fragment>
            )
          })}
          {isArchived && <span className="count-pill amber">archived</span>}
        </div>

        <div className="doc-meta">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>
              {detail?.initiative.title ?? initiativeSummary?.title}
            </div>
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
              {detail?.initiative.slug ?? initiativeSummary?.slug}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div className="tabs" style={{ flexWrap: 'wrap' }}>
              {docs.map((d) => (
                <button
                  type="button"
                  key={d.filename}
                  className={`file-chip mono ${activeDoc?.filename === d.filename ? 'active' : ''}`}
                  onClick={() => onSelectDoc(d.filename)}
                  data-testid={`doc-tab-${d.filename}`}
                >
                  {d.filename}
                </button>
              ))}
            </div>

            {activeDoc && (
              <span
                className="mono"
                title={`SHA-256: ${activeDoc.sha256}`}
                data-testid="doc-approval-status"
                style={{
                  fontSize: 11.5,
                  color:
                    activeDoc.approvalStatus === 'valid'
                      ? 'var(--green)'
                      : activeDoc.approvalStatus === 'stale'
                        ? 'var(--red)'
                        : 'var(--text-3)',
                }}
              >
                {activeDoc.approvalStatus === 'valid'
                  ? `✓ 已批准 · ${activeDoc.sha256.slice(0, 7)}`
                  : activeDoc.approvalStatus === 'stale'
                    ? `已变更 · 审批已失效 (${activeDoc.sha256.slice(0, 7)})`
                    : ['intent.md', 'spec.md', 'plan.md'].includes(activeDoc.filename.toLowerCase())
                      ? `待批准 · ${activeDoc.sha256.slice(0, 7)}`
                      : `探索文档 · ${activeDoc.sha256.slice(0, 7)}`}
              </span>
            )}
          </div>

          {activeDoc && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="flat-btn primary"
                  disabled={isArchived || activeDoc.approvalStatus === 'valid' || approving}
                  onClick={() => void handleApprove()}
                  data-testid="approve-doc-btn"
                >
                  {approving
                    ? '批准中…'
                    : activeDoc.approvalStatus === 'valid'
                      ? `${activeDoc.filename} 已批准`
                      : activeDoc.approvalStatus === 'stale'
                        ? `重新批准 ${activeDoc.filename}`
                        : `批准 ${activeDoc.filename}`}
                </button>

                {isPlanDoc && (
                  <button
                    type="button"
                    className="flat-btn"
                    disabled={!canSpawnFromPlan}
                    onClick={onOpenSpawnModal}
                    data-testid="open-spawn-btn"
                  >
                    派生编码工单
                  </button>
                )}
              </div>

              <button
                type="button"
                className="flat-btn subtle"
                style={{ fontSize: 12 }}
                disabled={isArchived || archiving}
                title="归档仅更新主题状态，不影响已派生并运行中的编码工单"
                onClick={() => void handleArchive()}
                data-testid="archive-initiative-btn"
              >
                {isArchived ? '已归档' : archiving ? '归档中…' : '归档主题'}
              </button>
            </div>
          )}

          {isPlanDoc && activeDoc?.approvalStatus === 'stale' && (
            <div
              style={{
                padding: '7px 10px',
                borderRadius: 6,
                background: 'var(--red-bg)',
                color: 'var(--red)',
                fontSize: 12,
              }}
              data-testid="stale-spawn-blocked"
            >
              plan.md 内容已变更，原审批（{activeDoc.latestApproval?.sha256.slice(0, 7) ?? '旧版本'}）已失效。为防止错派任务，已禁止基于旧审批直接派生，请先重新批准最新文档。
            </div>
          )}

          {linkedTickets.length > 0 && (
            <div
              style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: 'var(--text-3)' }}
              data-testid="initiative-linked-tickets"
            >
              <span>关联工单</span>
              {linkedTickets.map((t) => (
                <button
                  type="button"
                  key={t.ticketId}
                  className="count-pill accent mono"
                  onClick={() => onOpenTicket(t.ticketId)}
                  title={`${t.title} (${t.status}) · approval ${t.approvalId}`}
                  data-testid={`jump-ticket-${t.ticketId}`}
                >
                  {t.ticketId} →
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="doc-scroll">
          {docLoading ? (
            <div className="skel-wrap" data-testid="doc-skeleton">
              <div className="skel" style={{ width: '48%' }} />
              <div className="skel" style={{ width: '90%' }} />
              <div className="skel" style={{ width: '76%' }} />
              <div className="skel" style={{ width: '82%' }} />
            </div>
          ) : activeDoc ? (
            <SafeDocMarkdown content={activeDoc.content} />
          ) : (
            <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>
              探索会话尚未写入受控 Markdown 文档。
            </div>
          )}
        </div>

        <div className="init-msg-box">
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <textarea
              value={followupText}
              disabled={isArchived || sendingFollowup}
              placeholder={
                isArchived
                  ? '该主题已归档，无法继续发送探索消息'
                  : '在当前主题内继续补充需求或讨论…'
              }
              aria-label="主题续接消息输入框"
              data-testid="initiative-followup-input"
              onChange={(e) => {
                const v = e.target.value
                setFollowupText(v)
                if (repoKey && initId) saveInitiativeDraft(repoKey, initId, v)
              }}
              onCompositionStart={() => {
                isComposingRef.current = true
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  const nativeComposing = Boolean((e.nativeEvent as KeyboardEvent).isComposing)
                  if (isComposingRef.current || nativeComposing || e.keyCode === 229) return
                  e.preventDefault()
                  triggerFollowupSend()
                }
              }}
            />
            <button
              type="button"
              className="flat-btn primary"
              style={{ height: 30, flexShrink: 0 }}
              disabled={isArchived || sendingFollowup || !followupText.trim()}
              onClick={triggerFollowupSend}
              data-testid="initiative-followup-send"
            >
              {sendingFollowup ? '发送中…' : '发送至主题'}
            </button>
          </div>
        </div>
      </div>
    )
  },
)
