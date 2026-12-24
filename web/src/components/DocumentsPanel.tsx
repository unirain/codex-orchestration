import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { DocGateAlert } from '../state/useWorkbenchStore.ts'
import {
  PLAN_BUNDLE_DOC_PATH,
  type AffectedRunningDeliverable,
  type DocApprovalStatus,
  type DocTreeNode,
  type InitiativeDeliverable,
  type InitiativeDetailResponse,
  type InitiativeDoc,
  type InitiativeEvalRecord,
  type InitiativeGate,
  type InitiativeListItem,
  type InitiativeRevision,
  type InitiativeWaiver,
  type InitiativeWaiverKind,
  type IntegrationBranchMode,
  type RepoSummary,
  type RevisionDraftStage,
} from '../types.ts'
import { formatClockTime } from '../utils/id.ts'
import { renderSafeMarkdown } from '../utils/markdown.ts'
import { loadInitiativeDraft, saveInitiativeDraft } from '../utils/storage.ts'

export interface DocumentsPanelProps {
  activeRepo: RepoSummary | null
  canUseInitiatives: boolean
  canUseMvp1?: boolean
  canUseMvp2?: boolean
  initiativeSummary: InitiativeListItem | null
  detail: InitiativeDetailResponse | null
  affectedRunningDeliverables?: AffectedRunningDeliverable[]
  activeDocName: string
  docLoading: boolean
  evalBusyByKey?: Record<string, boolean>
  gateBusyByKey?: Record<string, boolean>
  docGateAlertByKey?: Record<string, DocGateAlert>
  onSelectDoc: (filename: string) => void
  onApproveDoc: (initiativeId: string, docPath: string, sha256: string) => Promise<void>
  onOpenSpawnModal: () => void
  onArchiveInitiative: (initiativeId: string) => Promise<void>
  onSendFollowup: (initiativeId: string, text: string, clearInput: () => void) => Promise<void>
  onOpenTicket: (ticketId: string) => void
  onRunEval?: (
    initiativeId: string,
    docPath: 'intent.md' | 'spec.md' | '__plan_bundle__',
  ) => Promise<void>
  onOpenWaiverModal?: (opts: {
    initiativeId: string
    slug: string
    kind: InitiativeWaiverKind
    target: string
    targetSha256?: string | null
  }) => void
  onApproveGate?: (
    initiativeId: string,
    gateId: string,
    opts?: { revisionId?: string; planBundleSha256?: string; note?: string },
  ) => Promise<void>
  onOpenRecoveryModal?: (opts: {
    initiativeId: string
    slug: string
    deliverable: InitiativeDeliverable
    upstreamOptions?: string[]
  }) => void
  onOpenCreateRevisionModal?: (opts: {
    initiativeId: string
    slug: string
    activeRevisionId?: string | null
    defaultDraftStage?: RevisionDraftStage
    defaultReason?: string
  }) => void
  onOpenCancelRevisionModal?: (opts: {
    initiativeId: string
    slug: string
    draftRevisionId: string
    activeRevisionId?: string | null
  }) => void
  onOpenSupersedeModal?: (opts: {
    initiativeId: string
    slug: string
    ticketId: string
    ticketTitle?: string
    deliverableId?: string | null
    oldRevisionId?: string | null
    targetRevisionId: string
  }) => void
  onOpenIntegrationBranchModal?: (opts: {
    initiativeId: string
    slug: string
    currentBranch?: string | null
    currentMode?: IntegrationBranchMode
  }) => void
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

type DocSubView = 'docs' | 'dag'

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

function resolveGateTargetDocPath(
  doc: InitiativeDoc | null | undefined,
): 'intent.md' | 'spec.md' | '__plan_bundle__' | null {
  if (!doc) return null
  if (isPlanBundleDoc(doc)) return PLAN_BUNDLE_DOC_PATH
  const lower = doc.filename.toLowerCase()
  if (lower === 'intent.md') return 'intent.md'
  if (lower === 'spec.md') return 'spec.md'
  return null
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

function deliverableStatusTone(status: InitiativeDeliverable['status']): string {
  if (status === 'merged') return 'green'
  if (status === 'spawned') return 'accent'
  if (status === 'blocked_upstream' || status === 'blocked_base_drift') return 'red'
  if (status === 'waiting_gate' || status === 'waiting_dependency') return 'amber'
  return ''
}

function deliverableStatusLabel(status: InitiativeDeliverable['status']): string {
  const labels: Record<InitiativeDeliverable['status'], string> = {
    pending: '待派发',
    waiting_gate: '等待 GATE',
    waiting_dependency: '等待上游合并',
    blocked_base_drift: '基线冲突阻塞',
    blocked_upstream: '上游异常阻塞',
    spawned: '执行中 (spawned)',
    merged: '已合并 (merged)',
    superseded: '已替代',
  }
  return labels[status] ?? status
}

function waiverKindLabel(kind: InitiativeWaiver['kind']): string {
  const labels: Record<InitiativeWaiver['kind'], string> = {
    stage: '前置阶段',
    structure: '结构校验',
    eval: '冷评测',
    verifier: '独立验证',
    dependency: '上游依赖',
    base_drift: '基线冲突',
  }
  return labels[kind] ?? kind
}

const SafeDocMarkdown: React.FC<{ content: string; testId?: string; className?: string }> =
  React.memo(function SafeDocMarkdown({
    content,
    testId = 'doc-markdown-view',
    className = 'md-view',
  }) {
    const safeHtml = useMemo(() => renderSafeMarkdown(content), [content])
    return (
      <div
        className={className}
        data-testid={testId}
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
    )
  })

export const DocumentsPanel: React.FC<DocumentsPanelProps> = React.memo(
  function DocumentsPanel({
    activeRepo,
    canUseInitiatives,
    canUseMvp1 = false,
    canUseMvp2 = false,
    initiativeSummary,
    detail,
    affectedRunningDeliverables = [],
    activeDocName,
    docLoading,
    evalBusyByKey = {},
    gateBusyByKey = {},
    docGateAlertByKey = {},
    onSelectDoc,
    onApproveDoc,
    onOpenSpawnModal,
    onArchiveInitiative,
    onSendFollowup,
    onOpenTicket,
    onRunEval,
    onOpenWaiverModal,
    onApproveGate,
    onOpenRecoveryModal,
    onOpenCreateRevisionModal,
    onOpenCancelRevisionModal,
    onOpenSupersedeModal,
    onOpenIntegrationBranchModal,
  }) {
    const repoKey = activeRepo?.repoKey ?? ''
    const initId = detail?.initiative.id ?? initiativeSummary?.id ?? ''
    const initSlug = detail?.initiative.slug ?? initiativeSummary?.slug ?? ''

    const [subView, setSubView] = useState<DocSubView>('docs')
    const [followupText, setFollowupText] = useState(() =>
      repoKey && initId ? loadInitiativeDraft(repoKey, initId) : '',
    )
    const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({})
    const [evalDrawerOpen, setEvalDrawerOpen] = useState(false)
    const [selectedEvalId, setSelectedEvalId] = useState<string | null>(null)
    const [waiversOpen, setWaiversOpen] = useState(false)
    const [expandedDelivId, setExpandedDelivId] = useState<string | null>(null)
    const [expandedReportId, setExpandedReportId] = useState<string | null>(null)
    const [gateNoteById, setGateNoteById] = useState<Record<string, string>>({})
    const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null)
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
        setSubView('docs')
        setEvalDrawerOpen(false)
        setSelectedEvalId(null)
        setWaiversOpen(false)
        setExpandedDelivId(null)
        setExpandedReportId(null)
        setGateNoteById({})
        setSelectedRevisionId(null)
        isComposingRef.current = false
      }
    }, [repoKey, initId])

    const docs: InitiativeDoc[] = detail?.docs ?? []
    const docTree = useMemo(
      () =>
        detail?.docTree && detail.docTree.length > 0 ? detail.docTree : buildClientDocTree(docs),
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
    const planBundleSha256 =
      detail?.planBundleSha256 ?? planBundle?.sha256 ?? planDoc?.sha256 ?? null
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
    const targetGateDocPath = resolveGateTargetDocPath(activeDoc)
    const canSpawnFromPlan = Boolean(
      !isArchived &&
        isActiveInPlanBundle &&
        planDoc &&
        planBundleStatus === 'valid' &&
        chainValid &&
        (!detail?.planGraph || detail.planGraph.ok),
    )

    // MVP-1 data from frozen contract
    const waivers = detail?.waivers ?? []
    const allEvals = detail?.evals ?? []
    const deliverables = detail?.deliverables ?? []
    const allDeliverables = detail?.allDeliverables ?? deliverables
    const gates = detail?.gates ?? []
    const reports = detail?.reports ?? []
    const planGraph = detail?.planGraph ?? null
    const sdlcSource = detail?.sdlcSource

    // MVP-2 data from frozen contract
    const revisions: InitiativeRevision[] = detail?.revisions ?? []
    const activeRevision =
      detail?.activeRevision ??
      revisions.find((r) => r.status === 'approved') ??
      null
    const draftRevision =
      detail?.draftRevision ??
      revisions.find((r) => r.status === 'draft') ??
      null
    const downstreamFrozen = Boolean(
      detail?.downstreamFrozen || draftRevision || initiativeSummary?.downstreamFrozen,
    )
    const integrationBranch = detail?.integrationBranch ?? (
      initiativeSummary?.integrationBranchMode && initiativeSummary.integrationBranchMode !== 'none'
        ? {
            revisionId: initiativeSummary.activeRevisionId ?? null,
            branch: initiativeSummary.integrationBranch ?? null,
            mode: initiativeSummary.integrationBranchMode,
            createdByHost: initiativeSummary.integrationBranchMode === 'created',
          }
        : null
    )
    const defaultViewedRevisionId =
      draftRevision?.revisionId ??
      activeRevision?.revisionId ??
      revisions[revisions.length - 1]?.revisionId ??
      null
    const viewedRevisionId =
      selectedRevisionId && revisions.some((r) => r.revisionId === selectedRevisionId)
        ? selectedRevisionId
        : defaultViewedRevisionId
    const viewedRevision =
      revisions.find((r) => r.revisionId === viewedRevisionId) ?? null
    const isViewingHistoricalRevision = Boolean(
      viewedRevision &&
        defaultViewedRevisionId &&
        viewedRevision.revisionId !== defaultViewedRevisionId,
    )

    // Detect in-flight tickets affected by a newer approved revision (e.g., ticket on rev-1 while rev-2 is approved)
    const affectedTicketsList = (() => {
      const items: Array<{
        ticketId: string
        title: string
        deliverableId: string | null
        oldRevisionId: string
        targetRevisionId: string
        summary: string
      }> = []
      const seen = new Set<string>()
      const targetRevId = activeRevision?.revisionId ?? null
      if (targetRevId) {
        for (const aff of affectedRunningDeliverables) {
          const lt = linkedTickets.find((t) => t.ticketId === aff.ticketId)
          if (lt?.supersededByTicketId) continue
          if (lt && /^(merged|closed|stopped|dropped|cancelled|completed)$/.test(lt.status)) continue
          seen.add(aff.ticketId)
          items.push({
            ticketId: aff.ticketId,
            title: lt?.title ?? aff.summary,
            deliverableId: aff.deliverableId,
            oldRevisionId: aff.oldRevisionId,
            targetRevisionId: targetRevId,
            summary: aff.summary,
          })
        }
        for (const lt of linkedTickets) {
          if (seen.has(lt.ticketId)) continue
          if (lt.supersededByTicketId) continue
          if (/^(merged|closed|stopped|dropped|cancelled|completed)$/.test(lt.status)) continue
          if (lt.revisionId && lt.revisionId !== targetRevId) {
            seen.add(lt.ticketId)
            items.push({
              ticketId: lt.ticketId,
              title: lt.title,
              deliverableId: lt.deliverableId ?? null,
              oldRevisionId: lt.revisionId,
              targetRevisionId: targetRevId,
              summary: lt.taskTitle || lt.title,
            })
          }
        }
      }
      return items
    })()

    const affectedTicketIdSet = new Set(affectedTicketsList.map((a) => a.ticketId))
    const showMvp2Bar = Boolean(
      canUseMvp2 ||
        revisions.length > 0 ||
        (integrationBranch && integrationBranch.mode !== 'none') ||
        (canUseMvp1 && !canUseMvp2 && stage === 'executing'),
    )

    const docEvals: InitiativeEvalRecord[] = targetGateDocPath
      ? allEvals
          .filter((e) => e.docPath === targetGateDocPath)
          .sort((a, b) => b.createdAt - a.createdAt || b.round - a.round)
      : []

    const latestEval: InitiativeEvalRecord | null = targetGateDocPath
      ? (detail?.latestEvals?.[targetGateDocPath] ?? docEvals[0] ?? null)
      : null

    const activeEvalRecord: InitiativeEvalRecord | null =
      (selectedEvalId && docEvals.find((e) => e.id === selectedEvalId)) || latestEval

    const isEvalFresh = Boolean(
      latestEval && effectiveSha && latestEval.targetSha256 === effectiveSha,
    )

    const matchingStructureWaiver = targetGateDocPath
      ? waivers.find(
          (w) =>
            w.kind === 'structure' &&
            w.target === targetGateDocPath &&
            (!w.targetSha256 || !effectiveSha || w.targetSha256 === effectiveSha),
        ) ?? null
      : null

    const matchingEvalWaiver = targetGateDocPath
      ? waivers.find(
          (w) =>
            w.kind === 'eval' &&
            w.target === targetGateDocPath &&
            (!w.targetSha256 || !effectiveSha || w.targetSha256 === effectiveSha),
        ) ?? null
      : null

    const gateAlertKey = targetGateDocPath ? `${repoKey}::${initId}::${targetGateDocPath}` : ''
    const activeDocGateAlert = gateAlertKey ? docGateAlertByKey[gateAlertKey] : undefined
    const isEvalBusy = gateAlertKey ? Boolean(evalBusyByKey[gateAlertKey]) : false

    const behindBaseDeliverables = deliverables.filter(
      (d) => d.status === 'spawned' && d.behindBase,
    )
    const blockedDeliverables = deliverables.filter(
      (d) => d.status === 'blocked_upstream' || d.status === 'blocked_base_drift',
    )
    const pendingGates = gates.filter((g) => g.status === 'pending')
    const hasDagContent =
      canUseMvp1 ||
      deliverables.length > 0 ||
      gates.length > 0 ||
      (planGraph?.deliverables?.length ?? 0) > 0 ||
      reports.length > 0

    // Compute structural check badge for active gate document
    const structuralBadge = (() => {
      if (!targetGateDocPath) return null
      if (matchingStructureWaiver) {
        return {
          tone: 'amber',
          label: `结构已豁免 (${matchingStructureWaiver.id})`,
          failed: false,
        }
      }
      if (
        activeDocGateAlert &&
        (activeDocGateAlert.code === 'STRUCTURE_CHECK_FAILED' ||
          activeDocGateAlert.code === 'PYTHON_UNAVAILABLE' ||
          activeDocGateAlert.code === 'PLAN_GRAPH_INVALID')
      ) {
        return {
          tone: 'red',
          label:
            activeDocGateAlert.code === 'PYTHON_UNAVAILABLE'
              ? '缺 python3 · fail-closed'
              : `结构校验未通过 (${activeDocGateAlert.code})`,
          failed: true,
        }
      }
      if (targetGateDocPath === PLAN_BUNDLE_DOC_PATH && planGraph) {
        if (planGraph.ok) {
          return {
            tone: 'green',
            label: `结构校验通过 · ${planGraph.deliverables.length}D/${planGraph.gates.length}G`,
            failed: false,
          }
        }
        return {
          tone: 'red',
          label: `结构校验失败 (${planGraph.issues.length})`,
          failed: true,
        }
      }
      if (sdlcSource && !sdlcSource.available) {
        return {
          tone: 'red',
          label: 'SDLC 规范源不可用',
          failed: true,
        }
      }
      if ((isEvalFresh && latestEval?.verdict === 'READY') || effectiveStatus === 'valid') {
        return { tone: 'green', label: '结构校验通过', failed: false }
      }
      if (canUseMvp1) {
        return { tone: '', label: '结构待检', failed: false }
      }
      return null
    })()

    const evalBadge = (() => {
      if (!targetGateDocPath) return null
      if (matchingEvalWaiver) {
        return { tone: 'amber', label: `冷评测已豁免 (${matchingEvalWaiver.id})` }
      }
      if (latestEval) {
        if (!isEvalFresh) {
          return {
            tone: 'amber',
            label: `冷评测已过期 (${latestEval.verdict})`,
          }
        }
        if (latestEval.verdict === 'READY') {
          return {
            tone: 'green',
            label: `冷评测 READY · ${latestEval.score ?? '—'}/100 · R${latestEval.round}/2`,
          }
        }
        if (latestEval.verdict === 'infra_error') {
          return { tone: 'red', label: '冷评测失败 (infra_error)' }
        }
        return {
          tone: 'red',
          label: `冷评测 NOT READY · ${latestEval.score ?? '—'}/100 · R${latestEval.round}/2`,
        }
      }
      if (canUseMvp1) {
        return { tone: '', label: '待冷评测' }
      }
      return null
    })()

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

    const deliverableStatusMap = new Map(deliverables.map((d) => [d.deliverableId, d]))

    const canApproveGateNow = (gate: InitiativeGate): { ready: boolean; unmet: string[] } => {
      if (gate.status === 'approved') return { ready: false, unmet: [] }
      const prereqs = new Set<string>(gate.dependsOn)
      for (const d of deliverables) {
        if (d.gateAfter === gate.gateId) prereqs.add(d.deliverableId)
      }
      const unmet: string[] = []
      for (const dep of prereqs) {
        const d = deliverableStatusMap.get(dep)
        if (!d || d.status !== 'merged') unmet.push(dep)
      }
      return { ready: unmet.length === 0, unmet }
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
          {pendingGates.length > 0 && (
            <span className="count-pill amber" data-testid="stage-pending-gates-pill">
              GATE ×{pendingGates.length}
            </span>
          )}
          {behindBaseDeliverables.length > 0 && (
            <span className="count-pill amber" data-testid="stage-behind-base-pill">
              基线落后 ×{behindBaseDeliverables.length}
            </span>
          )}
          {blockedDeliverables.length > 0 && (
            <span className="count-pill red" data-testid="stage-blocked-pill">
              阻塞 ×{blockedDeliverables.length}
            </span>
          )}
        </div>

        <div className="doc-header-sticky">
          <div className="doc-head-row">
            <div className="doc-title">
              {detail?.initiative.title ?? initiativeSummary?.title}
            </div>
            <span className="mono doc-slug">
              {detail?.initiative.slug ?? initiativeSummary?.slug}
            </span>
          </div>

          {hasDagContent && (
            <div className="doc-subtabs" role="tablist" aria-label="主题视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={subView === 'docs'}
                className={`doc-subtab ${subView === 'docs' ? 'active' : ''}`}
                onClick={() => setSubView('docs')}
                data-testid="doc-subtab-docs"
              >
                文档与评测
                {waivers.length > 0 && (
                  <span className="count-pill amber">{waivers.length}豁免</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subView === 'dag'}
                className={`doc-subtab ${subView === 'dag' ? 'active' : ''}`}
                onClick={() => setSubView('dag')}
                data-testid="doc-subtab-dag"
              >
                交付图谱与 GATE
                {deliverables.length > 0 ? (
                  <span
                    className={`count-pill ${
                      blockedDeliverables.length > 0
                        ? 'red'
                        : pendingGates.length > 0 || behindBaseDeliverables.length > 0
                          ? 'amber'
                          : 'accent'
                    }`}
                  >
                    {deliverables.length}D · {gates.length}G
                  </span>
                ) : planGraph?.ok ? (
                  <span className="count-pill">
                    {planGraph.deliverables.length}D · {planGraph.gates.length}G
                  </span>
                ) : null}
              </button>
            </div>
          )}
        </div>

        <div className="doc-scroll">
          {showMvp2Bar && (
            <div className="mvp2-rev-bar mvp2-top-banner" data-testid="mvp2-revision-bar">
              <div className="mvp2-rev-row">
                <div className="mvp2-rev-pills" role="group" aria-label="不可变修订历史切换">
                  <span className="dim-meta">修订</span>
                  {revisions.length > 0 ? (
                    revisions.map((rev) => {
                      const active = viewedRevisionId === rev.revisionId
                      const statusTag =
                        rev.status === 'draft'
                          ? `draft${rev.draftStage ? `·${rev.draftStage}` : ''}`
                          : rev.status === 'approved'
                            ? '生效'
                            : rev.status === 'superseded'
                              ? '历史'
                              : '取消'
                      return (
                        <button
                          key={rev.id}
                          type="button"
                          className={`file-chip mono ${active ? 'active' : ''}`}
                          style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                          onClick={() => setSelectedRevisionId(rev.revisionId)}
                          data-testid={`revision-chip-${rev.revisionId}`}
                        >
                          <span
                            className={`dot ${
                              rev.status === 'approved'
                                ? 'green'
                                : rev.status === 'draft'
                                  ? 'amber'
                                  : 'dim'
                            }`}
                          />
                          <span>{rev.revisionId}</span>
                          <span className="dim-meta">·{statusTag}</span>
                        </button>
                      )
                    })
                  ) : (
                    <span className="count-pill mono">rev-1</span>
                  )}
                </div>

                <div className="mvp2-rev-actions">
                  {draftRevision ? (
                    <button
                      type="button"
                      className="flat-btn danger compact-btn"
                      disabled={!canUseMvp2 || isArchived}
                      title={!canUseMvp2 ? '当前宿主未启用 MVP-2 (capabilities.mvp2 = false)' : undefined}
                      onClick={() =>
                        onOpenCancelRevisionModal?.({
                          initiativeId: initId,
                          slug: initSlug,
                          draftRevisionId: draftRevision.revisionId,
                          activeRevisionId: activeRevision?.revisionId ?? 'rev-1',
                        })
                      }
                      data-testid="cancel-revision-btn"
                    >
                      放弃草稿还原
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="flat-btn subtle compact-btn"
                      disabled={
                        !canUseMvp2 ||
                        isArchived ||
                        (stage !== 'executing' && !activeRevision)
                      }
                      title={
                        !canUseMvp2
                          ? '当前宿主未启用 MVP-2 (capabilities.mvp2 = false)'
                          : stage !== 'executing' && !activeRevision
                            ? '进入 executing 并产生冻结 rev-1 后可发起新修订'
                            : '创建新修订草稿并冻结旧版下游解锁'
                      }
                      onClick={() =>
                        onOpenCreateRevisionModal?.({
                          initiativeId: initId,
                          slug: initSlug,
                          activeRevisionId: activeRevision?.revisionId ?? 'rev-1',
                        })
                      }
                      data-testid="create-revision-btn"
                    >
                      发起修订
                    </button>
                  )}
                </div>
              </div>

              <div className="mvp2-rev-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                  <span
                    className={`count-pill mono ${
                      integrationBranch && integrationBranch.mode !== 'none' ? 'accent' : ''
                    }`}
                    data-testid="integration-branch-badge"
                  >
                    {integrationBranch && integrationBranch.mode !== 'none' && integrationBranch.branch
                      ? `集成分支: ${integrationBranch.branch} (${
                          integrationBranch.mode === 'created' ? '宿主创建' : '绑定预建'
                        })`
                      : '集成分支: 未启用 (默认分支直提 PR)'}
                  </span>
                  {!canUseMvp2 && (
                    <span className="count-pill" data-testid="doc-mvp2-degraded-pill">
                      需 MVP-2 宿主
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="flat-btn subtle compact-btn"
                  disabled={!canUseMvp2 || isArchived}
                  title={!canUseMvp2 ? '当前宿主未启用 MVP-2 (capabilities.mvp2 = false)' : undefined}
                  onClick={() =>
                    onOpenIntegrationBranchModal?.({
                      initiativeId: initId,
                      slug: initSlug,
                      currentBranch: integrationBranch?.branch ?? null,
                      currentMode: integrationBranch?.mode ?? 'none',
                    })
                  }
                  data-testid="open-integration-branch-btn"
                >
                  {integrationBranch && integrationBranch.mode !== 'none'
                    ? '管理集成分支'
                    : '配置集成分支'}
                </button>
              </div>
            </div>
          )}
          {downstreamFrozen && (
            <div className="doc-banner warn mvp2-top-banner" data-testid="revision-frozen-banner">
              <div className="banner-head-row">
                <strong>
                  ⏸ 修订草稿 {draftRevision?.revisionId ?? 'rev-draft'} 起草中
                  {draftRevision?.draftStage ? ` (${draftRevision.draftStage})` : ''} · 旧版{' '}
                  {activeRevision?.revisionId ?? 'rev-1'} 待解锁下游已冻结
                </strong>
                {draftRevision && canUseMvp2 && !isArchived && (
                  <button
                    type="button"
                    className="doc-banner-chip"
                    onClick={() =>
                      onOpenCancelRevisionModal?.({
                        initiativeId: initId,
                        slug: initSlug,
                        draftRevisionId: draftRevision.revisionId,
                        activeRevisionId: activeRevision?.revisionId ?? 'rev-1',
                      })
                    }
                    data-testid="banner-cancel-revision-btn"
                  >
                    放弃草稿还原 →
                  </button>
                )}
              </div>
              <div>
                草稿修订期间，旧版 <code className="mono">{activeRevision?.revisionId ?? 'rev-1'}</code>{' '}
                的未派发下游交付单元不会自动解锁；所有已派发在途工单仍只读挂载原冻结快照且 Mandate 100% 不可变。
              </div>
            </div>
          )}

          {isViewingHistoricalRevision && viewedRevision && (
            <div className="mvp2-rev-snapshot-card" data-testid="revision-history-card">
              <div className="banner-head-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong className="mono">{viewedRevision.revisionId}</strong>
                  <span className="count-pill">{viewedRevision.status}</span>
                  {viewedRevision.planBundleSha256 && (
                    <span className="mono dim-meta">
                      bundle={viewedRevision.planBundleSha256.slice(0, 10)}
                    </span>
                  )}
                  {viewedRevision.baseCommit && (
                    <span className="mono dim-meta">
                      base={viewedRevision.baseCommit.slice(0, 7)}
                    </span>
                  )}
                </div>
                {defaultViewedRevisionId && (
                  <button
                    type="button"
                    className="flat-btn subtle compact-btn"
                    onClick={() => setSelectedRevisionId(defaultViewedRevisionId)}
                    data-testid="revision-back-latest-btn"
                  >
                    返回 {defaultViewedRevisionId}
                  </button>
                )}
              </div>
              {viewedRevision.reason && (
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                  修订说明：{viewedRevision.reason}
                </div>
              )}
              {viewedRevision.snapshotDir && (
                <div className="mono dim-meta" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                  冻结快照：{viewedRevision.snapshotDir}（只读浏览 · 零模型调用）
                </div>
              )}
              {(() => {
                const revDelivs = allDeliverables.filter(
                  (d) => d.revisionId === viewedRevision.revisionId,
                )
                if (revDelivs.length === 0) return null
                return (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {revDelivs.map((rd) => (
                      <span key={rd.id} className="count-pill mono">
                        {rd.deliverableId} · {rd.status}
                        {rd.ticketId ? ` (${rd.ticketId})` : ''}
                      </span>
                    ))}
                  </div>
                )
              })()}
            </div>
          )}

          {affectedTicketsList.length > 0 && (
            <div className="doc-banner warn mvp2-top-banner" data-testid="affected-tickets-banner">
              <div>
                <strong>
                  受新修订版（{activeRevision?.revisionId}）影响的在途工单 ({affectedTicketsList.length})：
                </strong>
                以下运行中/已暂停工单仍绑定旧版不可变快照（绝不静默改写 Mandate），如需切换至新版请显式替换建新单：
              </div>
              <div className="mvp2-affected-list">
                {affectedTicketsList.map((aff) => (
                  <div
                    key={aff.ticketId}
                    className="mvp2-affected-row"
                    data-testid={`affected-ticket-row-${aff.ticketId}`}
                  >
                    <div className="mvp2-affected-info">
                      {aff.deliverableId && (
                        <span className="count-pill accent mono">{aff.deliverableId}</span>
                      )}
                      <button
                        type="button"
                        className="trace-link-btn mono"
                        onClick={() => onOpenTicket(aff.ticketId)}
                      >
                        {aff.ticketId}
                      </button>
                      <span className="count-pill amber mono">
                        {aff.oldRevisionId} → {aff.targetRevisionId}
                      </span>
                      <span className="dim-meta">{aff.summary}</span>
                    </div>
                    <button
                      type="button"
                      className="flat-btn primary compact-btn"
                      disabled={!canUseMvp2 || isArchived}
                      onClick={() =>
                        onOpenSupersedeModal?.({
                          initiativeId: initId,
                          slug: initSlug,
                          ticketId: aff.ticketId,
                          ticketTitle: aff.title,
                          deliverableId: aff.deliverableId,
                          oldRevisionId: aff.oldRevisionId,
                          targetRevisionId: aff.targetRevisionId,
                        })
                      }
                      data-testid={`supersede-ticket-btn-${aff.ticketId}`}
                    >
                      以 {aff.targetRevisionId} 替换建新单
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {subView === 'docs' ? (
            <>
              <div className="doc-meta">
              {hasNestedDocs ? (
                <div
                  className="doc-tree"
                  role="tree"
                  aria-label="主题文档层级树"
                  data-testid="doc-tree"
                >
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

              {activeDoc && (structuralBadge || evalBadge || canUseMvp1) && targetGateDocPath && (
                <div className="doc-verify-strip" data-testid="doc-verification-strip">
                  <div className="doc-verify-badges">
                    {structuralBadge && (
                      <span
                        className={`count-pill ${structuralBadge.tone}`}
                        data-testid="doc-structure-badge"
                      >
                        {structuralBadge.label}
                      </span>
                    )}
                    {evalBadge && (
                      <span
                        className={`count-pill ${evalBadge.tone}`}
                        data-testid="doc-eval-badge"
                      >
                        {evalBadge.label}
                      </span>
                    )}
                    {latestEval?.needsHumanDecision && isEvalFresh && (
                      <span className="count-pill amber" data-testid="doc-eval-human-decision">
                        需人工裁决
                      </span>
                    )}
                  </div>

                  <div className="doc-verify-actions">
                    {canUseMvp1 && onRunEval && !isArchived && (
                      <button
                        type="button"
                        className="flat-btn subtle compact-btn"
                        disabled={isEvalBusy}
                        onClick={() => void onRunEval(initId, targetGateDocPath)}
                        data-testid="run-eval-btn"
                      >
                        {isEvalBusy ? '冷评测中…' : '运行冷评测'}
                      </button>
                    )}

                    {docEvals.length > 0 && (
                      <button
                        type="button"
                        className={`flat-btn subtle compact-btn ${evalDrawerOpen ? 'active-chip' : ''}`}
                        onClick={() => setEvalDrawerOpen((prev) => !prev)}
                        data-testid="toggle-eval-drawer-btn"
                      >
                        {evalDrawerOpen ? '收起报告' : `评测报告 (${docEvals.length})`}
                      </button>
                    )}

                    {canUseMvp1 && onOpenWaiverModal && !isArchived && (
                      <button
                        type="button"
                        className="flat-btn subtle compact-btn"
                        onClick={() =>
                          onOpenWaiverModal({
                            initiativeId: initId,
                            slug: initSlug,
                            kind:
                              structuralBadge?.failed
                                ? 'structure'
                                : latestEval?.verdict === 'READY' && isEvalFresh
                                  ? 'stage'
                                  : 'eval',
                            target:
                              structuralBadge?.failed
                                ? targetGateDocPath
                                : latestEval?.verdict === 'READY' && isEvalFresh
                                  ? 'intent'
                                  : targetGateDocPath,
                            targetSha256: effectiveSha,
                          })
                        }
                        data-testid="open-waiver-btn"
                      >
                        显式豁免
                      </button>
                    )}

                    {waivers.length > 0 && (
                      <button
                        type="button"
                        className={`flat-btn subtle compact-btn ${waiversOpen ? 'active-chip' : ''}`}
                        onClick={() => setWaiversOpen((prev) => !prev)}
                        data-testid="toggle-waivers-btn"
                      >
                        豁免审计 ({waivers.length})
                      </button>
                    )}
                  </div>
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
                          planGraph && !planGraph.ok
                            ? '交付图谱结构校验未通过，请先修复规划文档'
                            : !chainValid && planBundleStatus === 'valid'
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

              {activeDocGateAlert && (
                <div className="doc-banner danger" data-testid="doc-gate-alert">
                  <div>
                    <strong className="mono">{activeDocGateAlert.code}</strong>：
                    {activeDocGateAlert.message}
                  </div>
                  {canUseMvp1 && !isArchived && (
                    <div className="doc-banner-links">
                      {activeDocGateAlert.code === 'EVAL_REQUIRED' &&
                        onRunEval &&
                        targetGateDocPath && (
                          <button
                            type="button"
                            className="doc-banner-chip"
                            onClick={() => void onRunEval(initId, targetGateDocPath)}
                            data-testid="alert-run-eval-btn"
                          >
                            立即运行冷评测
                          </button>
                        )}
                      {onOpenWaiverModal &&
                        [
                          'UPSTREAM_STAGE_REQUIRED',
                          'EVAL_REQUIRED',
                          'STRUCTURE_CHECK_FAILED',
                          'PYTHON_UNAVAILABLE',
                        ].includes(activeDocGateAlert.code) && (
                          <button
                            type="button"
                            className="doc-banner-chip"
                            onClick={() =>
                              onOpenWaiverModal({
                                initiativeId: initId,
                                slug: initSlug,
                                kind:
                                  activeDocGateAlert.code === 'UPSTREAM_STAGE_REQUIRED'
                                    ? 'stage'
                                    : activeDocGateAlert.code === 'EVAL_REQUIRED'
                                      ? 'eval'
                                      : 'structure',
                                target:
                                  activeDocGateAlert.code === 'UPSTREAM_STAGE_REQUIRED'
                                    ? targetGateDocPath === PLAN_BUNDLE_DOC_PATH
                                      ? 'spec'
                                      : 'intent'
                                    : (targetGateDocPath ?? PLAN_BUNDLE_DOC_PATH),
                                targetSha256: effectiveSha,
                              })
                            }
                            data-testid="alert-open-waiver-btn"
                          >
                            记录显式人工豁免 →
                          </button>
                        )}
                    </div>
                  )}
                </div>
              )}

              {isActiveInPlanBundle && planGraph && !planGraph.ok && planGraph.issues.length > 0 && (
                <div className="doc-banner danger" data-testid="plan-graph-issues-banner">
                  <div>
                    <strong>规划交付图谱校验未通过（不可豁免）：</strong>
                  </div>
                  <ul className="compact-list">
                    {planGraph.issues.slice(0, 5).map((iss, i) => (
                      <li key={`${iss.code}-${i}`} className="mono">
                        [{iss.code}] {iss.file ? `${iss.file}: ` : ''}
                        {iss.message}
                      </li>
                    ))}
                  </ul>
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

              {(behindBaseDeliverables.length > 0 ||
                blockedDeliverables.length > 0 ||
                pendingGates.length > 0) && (
                <div className="doc-mvp1-callout compact" data-testid="doc-dag-callout">
                  {behindBaseDeliverables.length > 0 && (
                    <button
                      type="button"
                      className="callout-pill warn"
                      onClick={() => setSubView('dag')}
                      data-testid="behind-base-alert"
                    >
                      ⚠ {behindBaseDeliverables.map((d) => d.deliverableId).join(', ')} 基线落后 (behindBase) →
                    </button>
                  )}
                  {blockedDeliverables.length > 0 && (
                    <button
                      type="button"
                      className="callout-pill danger"
                      onClick={() => setSubView('dag')}
                      data-testid="blocked-deliverable-alert"
                    >
                      ⛔ {blockedDeliverables.map((d) => `${d.deliverableId} (${d.status})`).join(', ')} 需恢复 →
                    </button>
                  )}
                  {pendingGates.length > 0 && (
                    <button
                      type="button"
                      className="callout-pill accent"
                      onClick={() => setSubView('dag')}
                      data-testid="pending-gate-alert"
                    >
                      待批 GATE: {pendingGates.map((g) => g.gateId).join(', ')} →
                    </button>
                  )}
                </div>
              )}

              {waiversOpen && waivers.length > 0 && (
                <div className="waiver-audit-box" data-testid="waiver-audit-log">
                  <div className="drawer-head">
                    <span>人工豁免审计日志 ({waivers.length})</span>
                    <button
                      type="button"
                      className="flat-btn subtle compact-btn"
                      onClick={() => setWaiversOpen(false)}
                    >
                      收起
                    </button>
                  </div>
                  {waivers.map((w) => (
                    <div key={w.id} className="waiver-row" data-testid={`waiver-item-${w.id}`}>
                      <div className="waiver-row-top">
                        <span className="count-pill amber">{waiverKindLabel(w.kind)}</span>
                        <span className="mono">{w.target}</span>
                        <span className="mono dim-meta">
                          {w.id} · #{w.waiverHash.slice(0, 8)} · by {w.waivedBy}
                        </span>
                      </div>
                      <div className="waiver-reason">{w.reason}</div>
                    </div>
                  ))}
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
                  {linkedTickets.map((t) => {
                    const isAffected = affectedTicketIdSet.has(t.ticketId)
                    return (
                      <span key={t.ticketId} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className={`count-pill mono ${t.behindBase || isAffected ? 'amber' : 'accent'}`}
                          onClick={() => onOpenTicket(t.ticketId)}
                          title={`${t.title} (${t.status}) · approval ${t.approvalId}${t.revisionId ? ` · ${t.revisionId}` : ''}${t.behindBase ? ' · behindBase' : ''}`}
                          data-testid={`jump-ticket-${t.ticketId}`}
                        >
                          {t.deliverableId ? `${t.deliverableId} · ` : ''}
                          {t.ticketId}
                          {t.revisionId ? ` [${t.revisionId}]` : ''}
                          {t.behindBase ? ' ⚠落后' : ''}
                          {isAffected ? ' · 旧版受影响' : ''} →
                        </button>
                        {t.supersededByTicketId && (
                          <button
                            type="button"
                            className="count-pill mono"
                            onClick={() => onOpenTicket(t.supersededByTicketId!)}
                            data-testid={`superseded-by-link-${t.ticketId}`}
                          >
                            已替代→{t.supersededByTicketId}
                          </button>
                        )}
                      </span>
                    )
                  })}
                </div>
              )}
              </div>

              {evalDrawerOpen && activeEvalRecord && (
                <div className="eval-drawer" data-testid="eval-report-drawer">
                  <div className="drawer-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>冷上下文 readiness-eval 报告原文</strong>
                      <span
                        className={`count-pill ${
                          activeEvalRecord.verdict === 'READY'
                            ? 'green'
                            : activeEvalRecord.verdict === 'infra_error'
                              ? 'red'
                              : 'amber'
                        }`}
                      >
                        {activeEvalRecord.verdict}
                        {activeEvalRecord.score !== null ? ` · ${activeEvalRecord.score}/100` : ''}
                      </span>
                      <span className="count-pill mono">Round {activeEvalRecord.round}/2</span>
                      {activeEvalRecord.needsHumanDecision && (
                        <span className="count-pill amber">
                          需人工裁决 ({activeEvalRecord.blockerClass})
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="flat-btn subtle compact-btn"
                      onClick={() => setEvalDrawerOpen(false)}
                      data-testid="close-eval-drawer-btn"
                    >
                      收起
                    </button>
                  </div>

                  {docEvals.length > 1 && (
                    <div className="eval-round-tabs">
                      {docEvals.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          className={`file-chip mono ${activeEvalRecord.id === ev.id ? 'active' : ''}`}
                          onClick={() => setSelectedEvalId(ev.id)}
                          data-testid={`eval-round-tab-${ev.id}`}
                        >
                          R{ev.round} · {ev.verdict}
                          {ev.score !== null ? ` (${ev.score})` : ''}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="eval-meta-grid mono">
                    <span>doc={activeEvalRecord.docPath}</span>
                    <span>sha={activeEvalRecord.targetSha256.slice(0, 12)}</span>
                    {activeEvalRecord.model && <span>model={activeEvalRecord.model}</span>}
                    {activeEvalRecord.threadId && (
                      <span>cold-thread={activeEvalRecord.threadId.slice(0, 12)}</span>
                    )}
                    <span>{formatClockTime(activeEvalRecord.createdAt)}</span>
                  </div>

                  {Object.keys(activeEvalRecord.dimensionScores ?? {}).length > 0 && (
                    <div className="eval-dim-row">
                      {Object.entries(activeEvalRecord.dimensionScores).map(([dim, sc]) => (
                        <span key={dim} className="count-pill mono">
                          {dim}: {sc}
                        </span>
                      ))}
                    </div>
                  )}

                  {activeEvalRecord.findings.length > 0 && (
                    <div className="eval-findings">
                      {activeEvalRecord.findings.map((f, i) => (
                        <div key={i} className="eval-finding-row">
                          <span
                            className={`count-pill ${
                              f.severity === 'BLOCKER'
                                ? 'red'
                                : f.severity === 'IMPORTANT'
                                  ? 'amber'
                                  : ''
                            }`}
                          >
                            {f.severity}
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 500, fontSize: 12.5 }}>{f.summary}</div>
                            {f.recommendation && (
                              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                                建议：{f.recommendation}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeEvalRecord.whatWasNotChecked && (
                    <div className="eval-not-checked">
                      <strong>未检查范围：</strong>
                      {activeEvalRecord.whatWasNotChecked}
                    </div>
                  )}

                  <div className="eval-raw-wrap">
                    <div className="eval-raw-label">完整冷评测报告（已通过 DOMPurify 安全消毒）</div>
                    <SafeDocMarkdown
                      content={activeEvalRecord.report}
                      testId="eval-report-markdown"
                      className="md-view eval-md-view"
                    />
                  </div>
                </div>
              )}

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
            </>
          ) : (
            <div className="dag-view" data-testid="deliverable-dag-view">
              {behindBaseDeliverables.length > 0 && (
                <div className="doc-banner warn" data-testid="dag-behind-base-banner">
                  <div>
                    ⚠ 检测到同批次并行兄弟 PR 已合并，以下进行中交付单元基线落后（
                    <code className="mono">behindBase = true</code>
                    ），建议同步默认分支并重跑测试（宿主绝不静默改写分支）：
                    <strong className="mono">
                      {' '}
                      {behindBaseDeliverables.map((d) => d.deliverableId).join(', ')}
                    </strong>
                  </div>
                </div>
              )}

              <div className="dag-section">
                <div className="dag-sec-head">
                  <span>Deliverable 交付图谱</span>
                  <span className="mono dim-meta">
                    {deliverables.length > 0
                      ? `${deliverables.filter((d) => d.status === 'merged').length}/${deliverables.length} merged`
                      : planGraph?.ok
                        ? `预览 ${planGraph.deliverables.length} 项（待派单）`
                        : '0 项'}
                  </span>
                </div>

                {deliverables.length > 0 ? (
                  <div className="dag-card-list">
                    {deliverables.map((d) => {
                      const isExpanded = expandedDelivId === d.deliverableId
                      const isBlocked =
                        d.status === 'blocked_upstream' || d.status === 'blocked_base_drift'
                      return (
                        <div
                          key={d.id}
                          className={`dag-card ${isBlocked ? 'blocked' : ''} ${d.behindBase ? 'behind-base' : ''}`}
                          data-testid={`deliverable-card-${d.deliverableId}`}
                        >
                          <div className="dag-card-top">
                            <div className="dag-card-title-l">
                              <span className="count-pill accent mono">{d.deliverableId}</span>
                              {d.deliverableId === 'D-RELEASE' && (
                                <span className="count-pill green" data-testid="release-deliverable-badge">
                                  收口发布 PR
                                </span>
                              )}
                              {d.revisionId && (
                                <span className="count-pill mono">{d.revisionId}</span>
                              )}
                              <span
                                className={`count-pill ${deliverableStatusTone(d.status)}`}
                                data-testid={`deliverable-status-${d.deliverableId}`}
                              >
                                {deliverableStatusLabel(d.status)}
                              </span>
                              {d.ticketId && affectedTicketIdSet.has(d.ticketId) && (
                                <span
                                  className="count-pill amber"
                                  data-testid={`deliverable-affected-${d.deliverableId}`}
                                >
                                  旧版受新版影响
                                </span>
                              )}
                              {d.behindBase && (
                                <span
                                  className="count-pill amber"
                                  data-testid={`deliverable-behind-base-${d.deliverableId}`}
                                >
                                  ⚠ 落后 (behindBase)
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              className="flat-btn subtle compact-btn"
                              onClick={() =>
                                setExpandedDelivId((cur) =>
                                  cur === d.deliverableId ? null : d.deliverableId,
                                )
                              }
                            >
                              {isExpanded ? '收起边界' : '边界明细'}
                            </button>
                          </div>

                          <div className="dag-card-summary">{d.summary}</div>

                          <div className="dag-card-meta">
                            {d.tasks.map((t) => (
                              <span key={t} className="count-pill mono">
                                {t}
                              </span>
                            ))}
                            {d.dependsOn.length > 0 && (
                              <span className="mono dim-meta">
                                前置: {d.dependsOn.join(', ')}
                              </span>
                            )}
                            {d.gateAfter && (
                              <span className="count-pill amber mono">门禁 {d.gateAfter}</span>
                            )}
                          </div>

                          {d.humanNarrowing && (
                            <div className="dag-narrowing">
                              收窄说明：{d.humanNarrowing}
                            </div>
                          )}

                          {d.blockedReason && (
                            <div
                              className="dag-blocked-reason"
                              data-testid={`deliverable-blocked-reason-${d.deliverableId}`}
                            >
                              阻塞原因：{d.blockedReason}
                            </div>
                          )}

                          <div className="dag-card-actions">
                            {d.ticketId && (
                              <button
                                type="button"
                                className="flat-btn subtle compact-btn mono"
                                onClick={() => onOpenTicket(d.ticketId!)}
                                data-testid={`deliverable-ticket-${d.deliverableId}`}
                              >
                                打开工单 {d.ticketId} →
                              </button>
                            )}
                            {d.supersededByTicketId && (
                              <button
                                type="button"
                                className="flat-btn subtle compact-btn mono"
                                onClick={() => onOpenTicket(d.supersededByTicketId!)}
                                data-testid={`deliverable-superseded-by-${d.deliverableId}`}
                              >
                                替代新单 {d.supersededByTicketId} →
                              </button>
                            )}
                            {d.ticketId &&
                              affectedTicketIdSet.has(d.ticketId) &&
                              activeRevision &&
                              canUseMvp2 &&
                              !isArchived && (
                                <button
                                  type="button"
                                  className="flat-btn primary compact-btn"
                                  onClick={() =>
                                    onOpenSupersedeModal?.({
                                      initiativeId: initId,
                                      slug: initSlug,
                                      ticketId: d.ticketId!,
                                      ticketTitle: d.summary,
                                      deliverableId: d.deliverableId,
                                      oldRevisionId: d.revisionId,
                                      targetRevisionId: activeRevision.revisionId,
                                    })
                                  }
                                  data-testid={`dag-supersede-btn-${d.deliverableId}`}
                                >
                                  以 {activeRevision.revisionId} 替换建新单
                                </button>
                              )}
                            {isBlocked && canUseMvp1 && onOpenRecoveryModal && !isArchived && (
                              <button
                                type="button"
                                className="flat-btn primary compact-btn"
                                onClick={() =>
                                  onOpenRecoveryModal({
                                    initiativeId: initId,
                                    slug: initSlug,
                                    deliverable: d,
                                    upstreamOptions: d.dependsOn.filter((dep) =>
                                      dep.startsWith('D-'),
                                    ),
                                  })
                                }
                                data-testid={`recover-deliverable-btn-${d.deliverableId}`}
                              >
                                {d.status === 'blocked_base_drift'
                                  ? '处理基线冲突'
                                  : '人工恢复上游阻塞'}
                              </button>
                            )}
                          </div>

                          {isExpanded && (
                            <div className="dag-boundaries">
                              <div>
                                <span className="dim-meta">写边界：</span>
                                <span className="mono">
                                  {d.expectedWriteSet.join(', ') || '—'}
                                </span>
                              </div>
                              <div>
                                <span className="dim-meta">受保护面：</span>
                                <span className="mono">
                                  {d.protectedFiles.join(', ') || '—'}
                                </span>
                              </div>
                              {d.verifyCommands.length > 0 && (
                                <div>
                                  <span className="dim-meta">验证命令：</span>
                                  <span className="mono">{d.verifyCommands.join(' && ')}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : planGraph?.ok && planGraph.deliverables.length > 0 ? (
                  <div className="dag-card-list">
                    {planGraph.deliverables.map((d) => (
                      <div
                        key={d.id}
                        className="dag-card"
                        data-testid={`preview-deliverable-card-${d.id}`}
                      >
                        <div className="dag-card-top">
                          <div className="dag-card-title-l">
                            <span className="count-pill accent mono">{d.id}</span>
                            <span className="count-pill">计划预览（待派单）</span>
                          </div>
                        </div>
                        <div className="dag-card-summary">{d.summary}</div>
                        <div className="dag-card-meta">
                          {d.taskIds.map((t) => (
                            <span key={t} className="count-pill mono">
                              {t}
                            </span>
                          ))}
                          {d.dependsOn.length > 0 && (
                            <span className="mono dim-meta">前置: {d.dependsOn.join(', ')}</span>
                          )}
                          {d.gateAfter && (
                            <span className="count-pill amber mono">门禁 {d.gateAfter}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="dag-empty">
                    尚未解析出 Deliverable 图谱。待 `plan.md`（含标准 `Deliverable Map`）就绪后自动展示。
                  </div>
                )}
              </div>

              <div className="dag-section">
                <div className="dag-sec-head">
                  <span>人工门禁 GATE 审批</span>
                  <span className="mono dim-meta">
                    {gates.length > 0
                      ? `${gates.filter((g) => g.status === 'approved').length}/${gates.length} approved`
                      : `${planGraph?.gates?.length ?? 0} 预览`}
                  </span>
                </div>

                {gates.length > 0 ? (
                  <div className="dag-card-list">
                    {gates.map((g) => {
                      const check = canApproveGateNow(g)
                      const busy = Boolean(gateBusyByKey[`${repoKey}::${initId}::${g.gateId}`])
                      const noteVal = gateNoteById[g.gateId] ?? ''
                      return (
                        <div
                          key={g.id}
                          className={`dag-card gate-card ${g.status === 'approved' ? 'approved' : ''}`}
                          data-testid={`gate-card-${g.gateId}`}
                        >
                          <div className="dag-card-top">
                            <div className="dag-card-title-l">
                              <span className="count-pill amber mono">{g.gateId}</span>
                              <span
                                className={`count-pill ${g.status === 'approved' ? 'green' : 'amber'}`}
                                data-testid={`gate-status-${g.gateId}`}
                              >
                                {g.status === 'approved' ? '✓ 已批准' : '待人工审批'}
                              </span>
                            </div>
                            <span className="mono dim-meta">{g.revisionId}</span>
                          </div>

                          <div className="dag-card-meta">
                            <span className="mono dim-meta">
                              前置合并: {g.dependsOn.join(', ') || 'None'}
                            </span>
                            <span className="mono dim-meta">
                              解锁: {g.unlocks.length > 0 ? g.unlocks.join(', ') : '主题收口完成'}
                            </span>
                          </div>

                          {g.evidence && (
                            <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                              验收证据：{g.evidence}
                            </div>
                          )}

                          {g.status === 'approved' ? (
                            <div className="mono dim-meta" style={{ fontSize: 11.5 }}>
                              批准人: {g.approvedBy ?? '—'}
                              {g.approvedAt ? ` · ${formatClockTime(g.approvedAt)}` : ''}
                              {g.approvalNote ? ` · 备注: ${g.approvalNote}` : ''}
                            </div>
                          ) : (
                            <div className="gate-approve-bar">
                              {!check.ready && (
                                <div
                                  className="gate-unmet-hint"
                                  data-testid={`gate-unmet-${g.gateId}`}
                                >
                                  需前序交付全部合并（merged）后方可批准：未完成{' '}
                                  <code className="mono">{check.unmet.join(', ')}</code>
                                </div>
                              )}
                              <div className="gate-approve-controls">
                                <input
                                  type="text"
                                  value={noteVal}
                                  disabled={busy || !check.ready || isArchived || !canUseMvp1}
                                  placeholder="可选审批备注（留痕）"
                                  aria-label={`${g.gateId} 审批备注`}
                                  data-testid={`gate-note-${g.gateId}`}
                                  onChange={(e) =>
                                    setGateNoteById((prev) => ({
                                      ...prev,
                                      [g.gateId]: e.target.value,
                                    }))
                                  }
                                />
                                <button
                                  type="button"
                                  className="flat-btn primary compact-btn"
                                  disabled={busy || !check.ready || isArchived || !canUseMvp1}
                                  onClick={() =>
                                    onApproveGate &&
                                    void onApproveGate(initId, g.gateId, {
                                      revisionId: g.revisionId,
                                      planBundleSha256: g.planBundleSha256,
                                      note: noteVal,
                                    })
                                  }
                                  data-testid={`approve-gate-btn-${g.gateId}`}
                                >
                                  {busy ? '审批中…' : `批准 ${g.gateId}`}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : planGraph?.ok && planGraph.gates.length > 0 ? (
                  <div className="dag-card-list">
                    {planGraph.gates.map((g) => (
                      <div key={g.id} className="dag-card gate-card">
                        <div className="dag-card-top">
                          <span className="count-pill amber mono">{g.id}</span>
                          <span className="count-pill">计划预览</span>
                        </div>
                        <div className="dag-card-meta">
                          <span className="mono dim-meta">前置: {g.dependsOn.join(', ') || 'None'}</span>
                          <span className="mono dim-meta">
                            解锁: {g.unlocks.length > 0 ? g.unlocks.join(', ') : '完成收口'}
                          </span>
                        </div>
                        {g.evidence && (
                          <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                            验收证据：{g.evidence}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="dag-empty">暂无人工 GATE 记录。</div>
                )}
              </div>

              {reports.length > 0 && (
                <div className="dag-section">
                  <div className="dag-sec-head">
                    <span>上游执行报告 ({reports.length})</span>
                  </div>
                  <div className="dag-card-list">
                    {reports.map((rep) => {
                      const open = expandedReportId === rep.id
                      return (
                        <div key={rep.id} className="dag-card" data-testid={`exec-report-${rep.deliverableId}`}>
                          <div className="dag-card-top">
                            <div className="dag-card-title-l">
                              <span className="count-pill green mono">{rep.deliverableId}</span>
                              <span className="mono dim-meta">{rep.ticketId}</span>
                            </div>
                            <button
                              type="button"
                              className="flat-btn subtle compact-btn"
                              onClick={() =>
                                setExpandedReportId((cur) => (cur === rep.id ? null : rep.id))
                              }
                            >
                              {open ? '收起报告' : '展开报告'}
                            </button>
                          </div>
                          <div style={{ fontSize: 12.5 }}>{rep.summary}</div>
                          {open && (
                            <SafeDocMarkdown
                              content={rep.reportMarkdown}
                              testId={`exec-report-md-${rep.deliverableId}`}
                              className="md-view eval-md-view"
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {waivers.length > 0 && (
                <div className="dag-section">
                  <div className="dag-sec-head">
                    <span>豁免审计记录 ({waivers.length})</span>
                  </div>
                  <div className="dag-card-list">
                    {waivers.map((w) => (
                      <div key={w.id} className="waiver-row">
                        <div className="waiver-row-top">
                          <span className="count-pill amber">{waiverKindLabel(w.kind)}</span>
                          <span className="mono">{w.target}</span>
                          <span className="mono dim-meta">
                            {w.id} · #{w.waiverHash.slice(0, 8)} · by {w.waivedBy}
                          </span>
                        </div>
                        <div className="waiver-reason">{w.reason}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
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
