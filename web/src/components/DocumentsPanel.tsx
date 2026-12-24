import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  PLAN_BUNDLE_DOC_PATH,
  type DocApprovalStatus,
  type DocTreeNode,
  type InitiativeDetailResponse,
  type InitiativeDoc,
  type InitiativeListItem,
  type RepoSummary,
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

const ROOT_PRIORITY: Record<string, number> = {
  'intent.md': 0,
  'spec.md': 1,
  'plan.md': 2,
}

function isPlanBundleMemberPath(filename: string): boolean {
  const n = filename.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase()
  return n === 'plan.md' || n.startsWith('plans/')
}

function isPlanBundleDoc(doc: InitiativeDoc | null | undefined): boolean {
  if (!doc) return false
  if (doc.inPlanBundle !== undefined) return doc.inPlanBundle
  return isPlanBundleMemberPath(doc.filename)
}

function isGateDocPath(filename: string): boolean {
  const n = filename.toLowerCase()
  return n === 'intent.md' || n === 'spec.md' || isPlanBundleMemberPath(n)
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function buildClientDocTree(docs: readonly InitiativeDoc[]): DocTreeNode[] {
  interface MutableDir {
    name: string
    path: string
    files: DocTreeNode[]
    dirs: Map<string, MutableDir>
  }
  const root: MutableDir = { name: '', path: '', files: [], dirs: new Map() }
  for (const doc of docs) {
    const parts = doc.filename.split('/').filter(Boolean)
    if (parts.length === 0) continue
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      const dirPath = cur.path ? `${cur.path}/${seg}` : seg
      let child = cur.dirs.get(seg)
      if (!child) {
        child = { name: seg, path: dirPath, files: [], dirs: new Map() }
        cur.dirs.set(seg, child)
      }
      cur = child
    }
    cur.files.push({
      name: parts[parts.length - 1],
      path: doc.filename,
      kind: 'file',
      approvalStatus: doc.approvalStatus,
      inPlanBundle: isPlanBundleDoc(doc),
    })
  }
  const finalize = (dir: MutableDir, isRoot: boolean): DocTreeNode[] => {
    const files = [...dir.files].sort((a, b) => {
      if (isRoot) {
        const pa = ROOT_PRIORITY[a.name] ?? 100
        const pb = ROOT_PRIORITY[b.name] ?? 100
        if (pa !== pb) return pa - pb
      }
      return compareCodePoints(a.name, b.name)
    })
    const dirs = Array.from(dir.dirs.values())
      .sort((a, b) => compareCodePoints(a.name, b.name))
      .map(
        (d): DocTreeNode => ({
          name: d.name,
          path: d.path,
          kind: 'dir',
          inPlanBundle: d.path === 'plans' || d.path.startsWith('plans/'),
          children: finalize(d, false),
        }),
      )
    return [...files, ...dirs]
  }
  return finalize(root, true)
}

function statusDotTone(status: DocApprovalStatus | undefined, path: string): string {
  if (status === 'valid') return 'green'
  if (status === 'stale') return 'red'
  return isGateDocPath(path) ? 'amber' : 'dim'
}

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
    const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({})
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
        setCollapsedDirs({})
        isComposingRef.current = false
      }
    }, [repoKey, initId])

    const docs: InitiativeDoc[] = detail?.docs ?? []
    const docTree = useMemo(
      () => (detail?.docTree && detail.docTree.length > 0 ? detail.docTree : buildClientDocTree(docs)),
      [detail?.docTree, docs],
    )
    const hasNestedDocs = useMemo(
      () => docs.some((d) => d.filename.includes('/')) || docTree.some((n) => n.kind === 'dir'),
      [docs, docTree],
    )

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
    const activeDoc =
      docs.find((d) => d.filename === activeDocName) ??
      docs.find((d) => d.filename === 'plan.md') ??
      docs[0] ??
      null

    const linkedTickets = detail?.tickets ?? []
    const planDoc = docs.find((d) => d.filename === 'plan.md') ?? null
    const isActiveInPlanBundle = isPlanBundleDoc(activeDoc)
    const planBundle = detail?.planBundle ?? null
    const planBundleSha256 = detail?.planBundleSha256 ?? planBundle?.sha256 ?? planDoc?.sha256 ?? null
    const planBundleStatus: DocApprovalStatus =
      planBundle?.approvalStatus ?? planDoc?.approvalStatus ?? 'unapproved'
    const planBundleCount =
      planBundle?.entries?.length ?? docs.filter((d) => isPlanBundleDoc(d)).length
    const requiresLegacyReapproval = Boolean(
      planBundle?.requiresReapproval ||
        (!planBundle?.latestApproval && planDoc?.latestApproval?.docPath === 'plan.md'),
    )

    const upstreamStale = detail?.staleDocs
      ? detail.staleDocs.filter((p) => p !== PLAN_BUNDLE_DOC_PATH)
      : docs
          .filter(
            (d) =>
              (d.filename === 'intent.md' || d.filename === 'spec.md') &&
              d.approvalStatus === 'stale',
          )
          .map((d) => d.filename)
    const upstreamUnapproved = detail?.unapprovedDocs
      ? detail.unapprovedDocs.filter((p) => p !== PLAN_BUNDLE_DOC_PATH)
      : docs
          .filter(
            (d) =>
              (d.filename === 'intent.md' || d.filename === 'spec.md') &&
              d.approvalStatus === 'unapproved',
          )
          .map((d) => d.filename)
    const upstreamBlockers = [...upstreamStale, ...upstreamUnapproved]

    const chainValid =
      detail?.chainValid !== undefined
        ? detail.chainValid
        : Boolean(
            planDoc &&
              planBundleStatus === 'valid' &&
              upstreamStale.length === 0 &&
              upstreamUnapproved.length === 0,
          )

    const effectiveStatus: DocApprovalStatus = activeDoc
      ? isActiveInPlanBundle
        ? planBundleStatus
        : activeDoc.approvalStatus
      : 'unapproved'
    const effectiveSha = activeDoc
      ? isActiveInPlanBundle
        ? planBundleSha256
        : activeDoc.sha256
      : null
    const canSpawnFromPlan = Boolean(
      !isArchived && isActiveInPlanBundle && planDoc && planBundleStatus === 'valid' && chainValid,
    )

    const handleApprove = async () => {
      if (!activeDoc || !initId || approving || isArchived || !effectiveSha) return
      setApproving(true)
      try {
        const targetDocPath = isActiveInPlanBundle ? PLAN_BUNDLE_DOC_PATH : activeDoc.filename
        await onApproveDoc(initId, targetDocPath, effectiveSha)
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

    const toggleDir = (dirPath: string) => {
      setCollapsedDirs((prev) => ({ ...prev, [dirPath]: !prev[dirPath] }))
    }

    const renderTreeNodes = (nodes: readonly DocTreeNode[], depth: number): React.ReactNode =>
      nodes.map((node) => {
        if (node.kind === 'dir') {
          const isCollapsed = Boolean(collapsedDirs[node.path])
          return (
            <React.Fragment key={`dir:${node.path}`}>
              <button
                type="button"
                className="doc-tree-dir mono"
                style={{ paddingLeft: 8 + depth * 14 }}
                onClick={() => toggleDir(node.path)}
                aria-expanded={!isCollapsed}
                title={node.path}
                data-testid={`doc-dir-${node.path}`}
              >
                <span className="doc-tree-caret">{isCollapsed ? '▸' : '▾'}</span>
                <span className="doc-tree-name">{node.name}/</span>
                {node.inPlanBundle && depth === 0 && <span className="doc-tree-tag">plan包</span>}
              </button>
              {!isCollapsed && node.children && renderTreeNodes(node.children, depth + 1)}
            </React.Fragment>
          )
        }
        const docStatus = node.inPlanBundle ? planBundleStatus : node.approvalStatus
        const isActive = activeDoc?.filename === node.path
        return (
          <button
            type="button"
            key={`file:${node.path}`}
            className={`doc-tree-file mono ${isActive ? 'active' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => onSelectDoc(node.path)}
            title={node.path}
            data-testid={`doc-tab-${node.path}`}
          >
            <span className={`dot ${statusDotTone(docStatus, node.path)}`} />
            <span className="doc-tree-name">{node.name}</span>
            {node.inPlanBundle && depth === 0 && <span className="doc-tree-tag">plan包</span>}
          </button>
        )
      })

    const approveButtonLabel = () => {
      if (!activeDoc) return ''
      if (approving) return '批准中…'
      if (isActiveInPlanBundle) {
        if (planBundleStatus === 'valid') return '规划包已批准'
        if (planBundleStatus === 'stale') return '重新批准规划包'
        return '批准规划包'
      }
      if (activeDoc.approvalStatus === 'valid') return `${activeDoc.filename} 已批准`
      if (activeDoc.approvalStatus === 'stale') return `重新批准 ${activeDoc.filename}`
      return `批准 ${activeDoc.filename}`
    }

    const approvalStatusText = () => {
      if (!activeDoc) return ''
      const shortSha = (effectiveSha ?? activeDoc.sha256).slice(0, 7)
      if (isActiveInPlanBundle) {
        const countTag = planBundleCount > 1 ? ` · ${planBundleCount} 文件` : ''
        if (planBundleStatus === 'valid') return `✓ 规划包已批准 · ${shortSha}${countTag}`
        if (planBundleStatus === 'stale') {
          return requiresLegacyReapproval
            ? `旧单文件审批需重批 · 审批已失效 (${shortSha})`
            : `规划包已变更 · 审批已失效 (${shortSha})`
        }
        return `规划包待批准 · ${shortSha}${countTag}`
      }
      if (activeDoc.approvalStatus === 'valid') return `✓ 已批准 · ${shortSha}`
      if (activeDoc.approvalStatus === 'stale') return `已变更 · 审批已失效 (${shortSha})`
      if (isGateDocPath(activeDoc.filename)) return `待批准 · ${shortSha}`
      return `探索文档 · ${shortSha}`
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
          <div className="doc-head-row">
            <div className="doc-title">
              {detail?.initiative.title ?? initiativeSummary?.title}
            </div>
            <span className="mono doc-slug">
              {detail?.initiative.slug ?? initiativeSummary?.slug}
            </span>
          </div>

          {hasNestedDocs ? (
            <div className="doc-tree" role="tree" aria-label="主题文档层级树" data-testid="doc-tree">
              {renderTreeNodes(docTree, 0)}
            </div>
          ) : (
            <div className="tabs doc-flat-tabs">
              {docs.map((d) => {
                const st = isPlanBundleDoc(d) ? planBundleStatus : d.approvalStatus
                return (
                  <button
                    type="button"
                    key={d.filename}
                    className={`file-chip mono ${activeDoc?.filename === d.filename ? 'active' : ''}`}
                    onClick={() => onSelectDoc(d.filename)}
                    data-testid={`doc-tab-${d.filename}`}
                  >
                    <span className={`dot ${statusDotTone(st, d.filename)}`} />
                    <span>{d.filename}</span>
                  </button>
                )
              })}
            </div>
          )}

          {activeDoc && (
            <div className="doc-status-row">
              <span
                className="mono doc-active-path"
                title={activeDoc.path}
                data-testid="active-doc-path"
              >
                {activeDoc.filename}
              </span>
              <span
                className="mono doc-status-text"
                title={
                  isActiveInPlanBundle && planBundleSha256
                    ? `Plan bundle SHA-256: ${planBundleSha256} (file SHA-256: ${activeDoc.sha256})`
                    : `SHA-256: ${activeDoc.sha256}`
                }
                data-testid="doc-approval-status"
                style={{
                  color:
                    effectiveStatus === 'valid'
                      ? 'var(--green)'
                      : effectiveStatus === 'stale'
                        ? 'var(--red)'
                        : 'var(--text-3)',
                }}
              >
                {approvalStatusText()}
              </span>
            </div>
          )}

          {activeDoc && (
            <div className="doc-actions-row">
              <div className="doc-actions-primary">
                <button
                  type="button"
                  className="flat-btn primary"
                  disabled={
                    isArchived ||
                    effectiveStatus === 'valid' ||
                    !effectiveSha ||
                    approving
                  }
                  onClick={() => void handleApprove()}
                  data-testid="approve-doc-btn"
                >
                  {approveButtonLabel()}
                </button>

                {isActiveInPlanBundle && (
                  <button
                    type="button"
                    className="flat-btn"
                    disabled={!canSpawnFromPlan}
                    title={
                      !chainValid && planBundleStatus === 'valid'
                        ? '上游文档审批链未就绪，请先批准或重批上游文档'
                        : undefined
                    }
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

          {isActiveInPlanBundle && planBundleStatus === 'stale' && (
            <div className="doc-banner danger" data-testid="stale-spawn-blocked">
              {requiresLegacyReapproval
                ? `检测到旧版单文件 plan.md 审批（${planBundle?.legacyApproval?.sha256.slice(0, 7) ?? activeDoc?.latestApproval?.sha256.slice(0, 7) ?? '旧版本'}），已按 fail-closed 阻断派单。请按聚合规划包（__plan_bundle__）一次性重新批准。`
                : planBundle?.error
                  ? `规划包校验失败（${planBundle.error}），已阻断派单，请修复文档后重新批准。`
                  : `规划包（plan.md / plans/**）内容已变更，原审批（${planBundle?.latestApproval?.sha256.slice(0, 7) ?? activeDoc?.latestApproval?.sha256.slice(0, 7) ?? '旧版本'}）已失效。为防止错派任务，已禁止基于旧审批直接派生，请先重新批准最新规划包。`}
            </div>
          )}

          {upstreamBlockers.length > 0 && (isActiveInPlanBundle || Boolean(planDoc)) && (
            <div
              className={`doc-banner ${upstreamStale.length > 0 ? 'danger' : 'warn'}`}
              data-testid="upstream-chain-blocked"
            >
              <div>
                {upstreamStale.length > 0
                  ? '上游门禁文档已变更过期，已阻断派单，请先重新批准：'
                  : '上游门禁文档尚未批准，派单前须完成审批：'}
              </div>
              <div className="doc-banner-links">
                {upstreamStale.map((docName) => (
                  <button
                    type="button"
                    key={`stale:${docName}`}
                    className="doc-banner-chip mono"
                    onClick={() => onSelectDoc(docName)}
                    data-testid={`jump-upstream-${docName}`}
                  >
                    {docName} · 已过期 →
                  </button>
                ))}
                {upstreamUnapproved.map((docName) => (
                  <button
                    type="button"
                    key={`unapproved:${docName}`}
                    className="doc-banner-chip mono"
                    onClick={() => onSelectDoc(docName)}
                    data-testid={`jump-upstream-${docName}`}
                  >
                    {docName} · 待批准 →
                  </button>
                ))}
              </div>
            </div>
          )}

          {linkedTickets.length > 0 && (
            <div
              style={{
                display: 'flex',
                gap: 6,
                alignItems: 'center',
                flexWrap: 'wrap',
                fontSize: 12,
                color: 'var(--text-3)',
              }}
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
