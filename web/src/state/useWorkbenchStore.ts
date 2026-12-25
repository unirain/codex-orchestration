import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  clearLaunchTokenFromUrl,
  extractLaunchTokenFromLocation,
  WorkbenchApiClient,
} from '../api/client.ts'
import { type EventSourceFactory, WorkbenchSSEClient } from '../api/sse.ts'
import type { TraceModalState } from '../components/TraceModal.tsx'
import {
  PLAN_BUNDLE_DOC_PATH,
  ALL_ROLES,
  type ActiveInitiativeSummary,
  type ActivityDetailEntry,
  type ActivitySummary,
  type AddRepoPayload,
  type AffectedRunningDeliverable,
  type BaseDriftResult,
  type ChatEvent,
  type ConfigWarning,
  type DebugTraceDetail,
  type DebugTraceSummary,
  type DeliverableRecoveryAction,
  type GrantCheckResponse,
  type InitiativeDeliverable,
  type InitiativeDetailResponse,
  type InitiativeListItem,
  type InitiativePlanPreviewResponse,
  type InitiativeSpawnDeliverableInput,
  type InitiativeSpawnTaskInput,
  type InitiativeWaiverKind,
  type IntegrationBranchMode,
  type OptimisticMessage,
  type PlanDeliverableNode,
  type PlanGateNode,
  type PlanGraphIssue,
  type ProjectDefaults,
  type ProjectProbeResult,
  type ReposDiscoveryResponse,
  type RepoSummary,
  type ReviewConflict,
  type ReviewStrategy,
  type RevisionDraftStage,
  type Role,
  type RoleLatencyMetrics,
  type SSEActivityBatchPayload,
  type SSEChatEventsPayload,
  type SSEInitiativeUpdatePayload,
  type SSEInstanceResetPayload,
  type SSERepoStatePayload,
  type SSEWorkbenchUpdatePayload,
  type StagedReviewComment,
  type StreamConnectionState,
  type TicketChangesResponse,
  type TicketVerifyStatusResponse,
  type TraceResponse,
  type WorkbenchView,
  type WorktreePreflightResult,
} from '../types.ts'
import { createStableId } from '../utils/id.ts'
import {
  loadReviewDrafts,
  loadTheme,
  saveInitiativeDraft,
  saveReviewDrafts,
  saveTheme,
  type ThemeMode,
} from '../utils/storage.ts'

export type InspectorTab = 'doc' | 'diff' | 'ctrl' | 'trace'
export type DiffViewMode = 'unified' | 'split'

export interface DirectedReplyTarget {
  repoKey: string
  ticketId: string
  questionId: string
  questionText: string
  defaultMode: 'continue' | 'save'
}

export interface InitiativeComposerTarget {
  repoKey: string
  initiativeId: string
  slug: string
  title: string
}

export interface ToastItem {
  id: string
  message: string
}

export interface GrantModalState {
  open: boolean
  mode: 'grant' | 'revoke'
  checking: boolean
  submitting: boolean
  repoKey: string
  repository: string
  githubAccount: string | null
  checkResult: GrantCheckResponse | null
  error: string | null
}

export interface ConflictModalState {
  open: boolean
  kind: 'base-tree-conflict' | 'paused-protect'
  repoKey: string
  repository: string
  ticketId: string
  conflict?: ReviewConflict
  pendingComments: StagedReviewComment[]
  requestedBaseTree?: string
}

export interface SpawnDeliverableDraft {
  deliverableId: string
  title: string
  summary: string
  scope: string
  humanNarrowing: string
  selected: boolean
  tasks: string[]
  dependsOn: string[]
  gateAfter: string | null
  expectedWriteSet: string[]
  protectedFiles: string[]
  allowedTestPaths: string[]
  verifyCommands: string[]
  alreadySatisfied?: boolean
  baseDrift?: BaseDriftResult | null
  baseDriftWaived?: boolean
}

export interface SpawnModalState {
  open: boolean
  loadingPreview: boolean
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  initiativeTitle: string
  slug: string
  approvalId: string
  docSha256: string
  idempotencyId: string
  isDeliverableMode: boolean
  deliverables: SpawnDeliverableDraft[]
  gates: PlanGateNode[]
  wave1DeliverableIds: string[]
  worktreePreflight: WorktreePreflightResult | null
  plannedBaseCommit: string | null
  planGraphIssues: PlanGraphIssue[]
  tasks: InitiativeSpawnTaskInput[]
  error: string | null
  errorCode?: string | null
}

export interface WaiverModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  slug: string
  kind: InitiativeWaiverKind
  target: string
  targetSha256: string | null
  idempotencyId: string
  error: string | null
  resultHeader: string | null
  createdWaiverId: string | null
}

export interface RecoveryModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  slug: string
  deliverable: InitiativeDeliverable | null
  baseDrift: BaseDriftResult | null
  upstreamOptions: string[]
  idempotencyId: string
  error: string | null
  preSpawn: boolean
  spawnReturnContext?: {
    initiativeTitle: string
    approvalId: string
    docSha256: string
  } | null
}

export interface DocGateAlert {
  code: string
  message: string
  docPath: string
  sha256: string
}

export interface SpawnSubmissionPayload {
  deliverables?: InitiativeSpawnDeliverableInput[]
  tasks?: InitiativeSpawnTaskInput[]
  skipGates?: string[]
}

export interface AddProjectModalState {
  open: boolean
  loadingDefaults: boolean
  picking: boolean
  probing: boolean
  submitting: boolean
  defaults: ProjectDefaults | null
  probe: ProjectProbeResult | null
  error: string | null
}

export interface RemoveProjectModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  error: string | null
}

export interface RevisionModalState {
  open: boolean
  mode: 'create' | 'cancel'
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  slug: string
  activeRevisionId: string | null
  draftRevisionId: string | null
  defaultDraftStage: RevisionDraftStage
  defaultReason: string
  idempotencyId: string
  error: string | null
}

export interface SupersedeModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  slug: string
  ticketId: string
  ticketTitle: string
  deliverableId: string | null
  oldRevisionId: string | null
  targetRevisionId: string
  idempotencyId: string
  error: string | null
}

export interface IntegrationBranchModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  initiativeId: string
  slug: string
  githubAccount: string | null
  remoteWrites: boolean
  currentBranch: string | null
  currentMode: IntegrationBranchMode
  idempotencyId: string
  error: string | null
}

export interface VerifyWaiverModalState {
  open: boolean
  submitting: boolean
  repoKey: string
  repository: string
  ticketId: string
  commit: string | null
  tree: string | null
  bundleSha256: string | null
  idempotencyId: string
  error: string | null
}

interface RepoRuntimeData {
  workbench: WorkbenchView | null
  chatEvents: ChatEvent[]
  activities: ActivitySummary[]
  activityDetails: Record<number, ActivityDetailEntry>
  optimisticMessages: OptimisticMessage[]
  changesByTicket: Record<string, TicketChangesResponse>
  verifyByTicket: Record<string, TicketVerifyStatusResponse>
  initiatives: InitiativeListItem[]
  initiativeDetails: Record<string, InitiativeDetailResponse>
  planPreviewByInit: Record<string, InitiativePlanPreviewResponse>
  affectedRunningByInit: Record<string, AffectedRunningDeliverable[]>
  traceByKey: Record<string, TraceResponse>
  debugTraces: DebugTraceSummary[]
  debugTraceDetails: Record<string, DebugTraceDetail>
  usageByRole: Partial<Record<Role, number>>
  latencyByRole: Partial<Record<Role, RoleLatencyMetrics>>
  lastChatSeq: number
  lastActivitySeq: number
}

function emptyRepoData(): RepoRuntimeData {
  return {
    workbench: null,
    chatEvents: [],
    activities: [],
    activityDetails: {},
    optimisticMessages: [],
    changesByTicket: {},
    verifyByTicket: {},
    initiatives: [],
    initiativeDetails: {},
    planPreviewByInit: {},
    affectedRunningByInit: {},
    traceByKey: {},
    debugTraces: [],
    debugTraceDetails: {},
    usageByRole: {},
    latencyByRole: {},
    lastChatSeq: 0,
    lastActivitySeq: 0,
  }
}

export function hasInitiativesCapability(
  repo?: RepoSummary | null,
  workbench?: WorkbenchView | null,
): boolean {
  if (!repo) return false
  if (repo.legacy || workbench?.legacy) return false
  if (workbench?.capabilities?.initiatives !== undefined) {
    return Boolean(workbench.capabilities.initiatives)
  }
  return Boolean(repo.capabilities?.initiatives)
}

export function hasMvp1Capability(
  repo?: RepoSummary | null,
  workbench?: WorkbenchView | null,
): boolean {
  if (!hasInitiativesCapability(repo, workbench)) return false
  if (workbench?.capabilities?.mvp1 !== undefined) {
    return Boolean(workbench.capabilities.mvp1)
  }
  if (repo?.capabilities?.mvp1 !== undefined) {
    return Boolean(repo.capabilities.mvp1)
  }
  return Boolean(workbench?.usageByRole && workbench?.sdlcSource)
}

export function hasMvp2Capability(
  repo?: RepoSummary | null,
  workbench?: WorkbenchView | null,
): boolean {
  if (!hasMvp1Capability(repo, workbench)) return false
  if (workbench?.capabilities?.mvp2 !== undefined) {
    return Boolean(workbench.capabilities.mvp2)
  }
  if (repo?.capabilities?.mvp2 !== undefined) {
    return Boolean(repo.capabilities.mvp2)
  }
  return Boolean(
    workbench?.latencyByRole && workbench?.slots?.researcher && workbench?.slots?.verifier,
  )
}

function formatWaiverHeader(
  header: string | { specification: string; specificationVersion: string; lines: string } | null,
): string | null {
  if (!header) return null
  if (typeof header === 'string') return header
  return header.lines || `${header.specification}\n${header.specificationVersion}`
}

function computeTokensDigest(wb: WorkbenchView | null | undefined): string {
  if (!wb) return ''
  const roleParts = ALL_ROLES.map((r) => String(wb.usageByRole?.[r] ?? wb.tokens?.[r] ?? 0)).join(':')
  return `${roleParts}|g:${wb.pendingGateCount ?? 0}|b:${wb.behindBaseCount ?? 0}`
}

export function resolveDeliverableGraphMaps(
  deliverables: ReadonlyArray<{ deliverableId: string; dependsOn: readonly string[]; gateAfter: string | null }>,
  gates: ReadonlyArray<{ id?: string; gateId?: string; dependsOn: readonly string[]; unlocks: readonly string[] }>,
): {
  directUpstreams: Record<string, string[]>
  transitiveUpstreams: Record<string, string[]>
  transitiveDownstreams: Record<string, string[]>
} {
  const delIds = new Set(deliverables.map((d) => d.deliverableId))
  const gateMap = new Map<string, { id: string; dependsOn: readonly string[]; unlocks: readonly string[] }>()
  for (const g of gates) {
    const gid = g.gateId ?? g.id ?? ''
    if (gid) gateMap.set(gid, { id: gid, dependsOn: g.dependsOn, unlocks: g.unlocks })
  }

  const directUpstreams: Record<string, string[]> = {}
  for (const d of deliverables) {
    const ups = new Set<string>()
    const visit = (ref: string, seen: Set<string>) => {
      if (seen.has(ref)) return
      seen.add(ref)
      if (delIds.has(ref)) {
        if (ref !== d.deliverableId) ups.add(ref)
        return
      }
      const gate = gateMap.get(ref)
      if (gate) {
        for (const gDep of gate.dependsOn) visit(gDep, seen)
        for (const cand of deliverables) {
          if (cand.gateAfter === gate.id && cand.deliverableId !== d.deliverableId) {
            ups.add(cand.deliverableId)
          }
        }
      }
    }
    const seen = new Set<string>([d.deliverableId])
    for (const dep of d.dependsOn) visit(dep, seen)
    for (const g of gateMap.values()) {
      if (g.unlocks.includes(d.deliverableId)) visit(g.id, seen)
    }
    directUpstreams[d.deliverableId] = [...ups].sort()
  }

  const transitiveUpstreams: Record<string, string[]> = {}
  const transitiveDownstreams: Record<string, string[]> = {}
  for (const d of deliverables) {
    transitiveDownstreams[d.deliverableId] = []
  }

  for (const d of deliverables) {
    const acc = new Set<string>()
    const walk = (id: string) => {
      for (const up of directUpstreams[id] ?? []) {
        if (!acc.has(up)) {
          acc.add(up)
          walk(up)
        }
      }
    }
    walk(d.deliverableId)
    transitiveUpstreams[d.deliverableId] = [...acc].sort()
    for (const up of acc) {
      if (!transitiveDownstreams[up]) transitiveDownstreams[up] = []
      if (!transitiveDownstreams[up].includes(d.deliverableId)) {
        transitiveDownstreams[up].push(d.deliverableId)
      }
    }
  }
  for (const key of Object.keys(transitiveDownstreams)) {
    transitiveDownstreams[key].sort()
  }

  return { directUpstreams, transitiveUpstreams, transitiveDownstreams }
}

export function validateSpawnSubmissionGuardrails(
  modal: Pick<SpawnModalState, 'isDeliverableMode' | 'deliverables' | 'gates'>,
  submission: SpawnSubmissionPayload,
): { code: string; error: string } | null {
  if (Array.isArray(submission.skipGates) && submission.skipGates.length > 0) {
    return {
      code: 'GATE_SKIP_FORBIDDEN',
      error: `GATE_SKIP_FORBIDDEN: 派单弹层禁止跳过人工门禁（${submission.skipGates.join(', ')}）`,
    }
  }
  if (!modal.isDeliverableMode) return null
  const items = submission.deliverables ?? []
  const byId = new Map(modal.deliverables.map((d) => [d.deliverableId, d]))
  const selectedIds = new Set<string>()

  for (const item of items) {
    const base = byId.get(item.deliverableId)
    if (!base) {
      return {
        code: 'UNKNOWN_DELIVERABLE',
        error: `UNKNOWN_DELIVERABLE: 未知交付单元 ${item.deliverableId}`,
      }
    }
    if (item.skipGate === true || (item.gateAfter !== undefined && item.gateAfter !== base.gateAfter)) {
      return {
        code: 'GATE_SKIP_FORBIDDEN',
        error: `GATE_SKIP_FORBIDDEN: 禁止移除或跳过 ${base.deliverableId} 的人工门禁 ${base.gateAfter ?? 'None'}`,
      }
    }
    if (item.expectedWriteSet !== undefined) {
      const allowedSet = new Set(base.expectedWriteSet)
      const escalated = item.expectedWriteSet.find((p) => !allowedSet.has(p))
      if (escalated) {
        return {
          code: 'WRITE_SET_ESCALATION_FORBIDDEN',
          error: `WRITE_SET_ESCALATION_FORBIDDEN: 禁止在派单弹层为 ${base.deliverableId} 扩增写路径 "${escalated}"`,
        }
      }
    }
    if (item.protectedFiles !== undefined) {
      const providedSet = new Set(item.protectedFiles)
      const removed = base.protectedFiles.find((p) => !providedSet.has(p))
      if (removed) {
        return {
          code: 'PROTECTED_FILES_REMOVAL_FORBIDDEN',
          error: `PROTECTED_FILES_REMOVAL_FORBIDDEN: 禁止在派单弹层移除 ${base.deliverableId} 的受保护面 "${removed}"`,
        }
      }
    }
    if (item.selected !== false) {
      selectedIds.add(base.deliverableId)
    }
  }

  if (selectedIds.size === 0) {
    return {
      code: 'EMPTY_SELECTION',
      error: '请至少勾选 1 项待派生交付单元',
    }
  }

  const satisfied = new Set(
    modal.deliverables.filter((d) => d.alreadySatisfied).map((d) => d.deliverableId),
  )
  const { transitiveUpstreams } = resolveDeliverableGraphMaps(modal.deliverables, modal.gates)
  for (const did of selectedIds) {
    for (const up of transitiveUpstreams[did] ?? []) {
      if (!selectedIds.has(up) && !satisfied.has(up)) {
        return {
          code: 'DEPENDENCY_CLOSURE_VIOLATION',
          error: `DEPENDENCY_CLOSURE_VIOLATION: 无法孤立勾选下游 ${did}，其上游依赖 ${up} 未勾选`,
        }
      }
    }
  }
  return null
}

function hasMatchingBaseDriftWaiver(
  waivers: ReadonlyArray<{ kind: string; target: string }>,
  deliverableId: string,
  actualBaseCommit?: string | null,
): boolean {
  const exactTarget = actualBaseCommit ? `${deliverableId}:${actualBaseCommit}` : null
  return waivers.some(
    (w) =>
      w.kind === 'base_drift' &&
      (w.target === deliverableId || (exactTarget !== null && w.target === exactTarget)),
  )
}

function buildSpawnDrafts(opts: {
  detail?: InitiativeDetailResponse | null
  preview?: InitiativePlanPreviewResponse | null
  proposedDeliverables?: PlanDeliverableNode[] | null
  proposedGates?: PlanGateNode[] | null
  proposedTickets?: InitiativeDetailResponse['proposedTickets']
}): {
  isDeliverableMode: boolean
  deliverables: SpawnDeliverableDraft[]
  gates: PlanGateNode[]
  wave1DeliverableIds: string[]
  worktreePreflight: WorktreePreflightResult | null
  plannedBaseCommit: string | null
  planGraphIssues: PlanGraphIssue[]
  tasks: InitiativeSpawnTaskInput[]
} {
  const { detail, preview, proposedDeliverables, proposedGates, proposedTickets } = opts
  const existingDeliverables = detail?.deliverables ?? []
  const satisfiedIds = new Set(
    existingDeliverables
      .filter((d) => d.status === 'spawned' || d.status === 'merged')
      .map((d) => d.deliverableId),
  )
  const driftMap = preview?.preflight?.baseDriftByDeliverable ?? {}
  const allWaivers = [...(preview?.waivers ?? []), ...(detail?.waivers ?? [])]

  const graphDeliverables =
    preview?.graph?.deliverables ??
    (detail?.planGraph?.ok ? detail.planGraph.deliverables : null) ??
    (proposedDeliverables && proposedDeliverables.length > 0 ? proposedDeliverables : null)

  const gates: PlanGateNode[] =
    preview?.graph?.gates ??
    (detail?.planGraph?.ok ? detail.planGraph.gates : null) ??
    (proposedGates && proposedGates.length > 0 ? proposedGates : [])

  const planGraphIssues: PlanGraphIssue[] =
    preview?.issues && preview.issues.length > 0
      ? preview.issues
      : detail?.planGraph && !detail.planGraph.ok
        ? detail.planGraph.issues
        : []

  if (graphDeliverables && graphDeliverables.length > 0) {
    const drafts: SpawnDeliverableDraft[] = graphDeliverables.map((d) => ({
      deliverableId: d.id,
      title: `${d.id}: ${d.summary}`,
      summary: d.summary,
      scope: d.summary,
      humanNarrowing: '',
      selected: true,
      tasks: d.taskIds ?? [],
      dependsOn: d.dependsOn ?? [],
      gateAfter: d.gateAfter ?? null,
      expectedWriteSet: d.expectedWriteSet ?? [],
      protectedFiles: d.protectedFiles ?? [],
      allowedTestPaths: d.allowedTestPaths ?? [],
      verifyCommands: d.verifyCommands ?? [],
      alreadySatisfied: satisfiedIds.has(d.id),
      baseDrift: driftMap[d.id] ?? null,
      baseDriftWaived:
        driftMap[d.id]?.state === 'conflicting_drift'
          ? hasMatchingBaseDriftWaiver(allWaivers, d.id, driftMap[d.id]?.actualBaseCommit)
          : false,
    }))
    const wave1 =
      preview?.wave1DeliverableIds && preview.wave1DeliverableIds.length > 0
        ? preview.wave1DeliverableIds
        : drafts
            .filter((d) => d.dependsOn.length === 0)
            .map((d) => d.deliverableId)
    return {
      isDeliverableMode: true,
      deliverables: drafts,
      gates,
      wave1DeliverableIds: wave1,
      worktreePreflight: preview?.preflight?.worktree ?? null,
      plannedBaseCommit: preview?.preflight?.plannedBaseCommit ?? null,
      planGraphIssues,
      tasks: drafts.map((d) => ({
        deliverableId: d.deliverableId,
        title: d.title,
        scope: d.scope,
        selected: d.selected,
      })),
    }
  }

  const ticketsSource = proposedTickets ?? detail?.proposedTickets ?? []
  const hasDeliverableIds = ticketsSource.some((t) => Boolean(t.deliverableId))
  if (hasDeliverableIds) {
    const drafts: SpawnDeliverableDraft[] = ticketsSource.map((t, idx) => {
      const did = t.deliverableId ?? `D-${String(idx + 1).padStart(3, '0')}`
      return {
        deliverableId: did,
        title: t.title,
        summary: t.scope,
        scope: t.scope,
        humanNarrowing: '',
        selected: t.selected,
        tasks: t.tasks ?? [],
        dependsOn: t.dependsOn ?? [],
        gateAfter: t.gateAfter ?? null,
        expectedWriteSet: t.expectedWriteSet ?? [],
        protectedFiles: t.protectedFiles ?? [],
        allowedTestPaths: t.allowedTestPaths ?? [],
        verifyCommands: t.verifyCommands ?? [],
        alreadySatisfied: satisfiedIds.has(did),
        baseDrift: driftMap[did] ?? null,
        baseDriftWaived:
          driftMap[did]?.state === 'conflicting_drift'
            ? hasMatchingBaseDriftWaiver(allWaivers, did, driftMap[did]?.actualBaseCommit)
            : false,
      }
    })
    return {
      isDeliverableMode: true,
      deliverables: drafts,
      gates,
      wave1DeliverableIds:
        preview?.wave1DeliverableIds ??
        drafts.filter((d) => d.dependsOn.length === 0).map((d) => d.deliverableId),
      worktreePreflight: preview?.preflight?.worktree ?? null,
      plannedBaseCommit: preview?.preflight?.plannedBaseCommit ?? null,
      planGraphIssues,
      tasks: drafts.map((d) => ({
        deliverableId: d.deliverableId,
        title: d.title,
        scope: d.scope,
        selected: d.selected,
      })),
    }
  }

  return {
    isDeliverableMode: false,
    deliverables: [],
    gates,
    wave1DeliverableIds: [],
    worktreePreflight: preview?.preflight?.worktree ?? null,
    plannedBaseCommit: preview?.preflight?.plannedBaseCommit ?? null,
    planGraphIssues,
    tasks: ticketsSource.map((p) => ({
      title: p.title,
      scope: p.scope,
      selected: p.selected,
    })),
  }
}

function activeSummariesToListItems(
  incoming: ActiveInitiativeSummary[],
  existing: InitiativeListItem[],
): InitiativeListItem[] {
  const existingMap = new Map(existing.map((it) => [it.id, it]))
  return incoming.map((a) => {
    const prev = existingMap.get(a.id)
    return {
      id: a.id,
      title: a.title,
      slug: a.slug,
      stage: a.stage,
      model: prev?.model ?? null,
      requestedModel: prev?.requestedModel ?? null,
      createdAt: prev?.createdAt ?? a.updatedAt,
      updatedAt: a.updatedAt,
      archivedAt: a.stage === 'archived' ? (prev?.archivedAt ?? a.updatedAt) : null,
      docCount: a.docCount ?? prev?.docCount ?? 0,
      running: a.running ?? prev?.running ?? false,
      pendingApproval: a.pendingApproval,
      pendingGateCount: a.pendingGateCount ?? prev?.pendingGateCount ?? 0,
      behindBaseCount: a.behindBaseCount ?? prev?.behindBaseCount ?? 0,
      blockedDeliverableCount: a.blockedDeliverableCount ?? prev?.blockedDeliverableCount ?? 0,
      activeRevisionId: a.activeRevisionId ?? prev?.activeRevisionId ?? null,
      draftRevisionId: a.draftRevisionId ?? prev?.draftRevisionId ?? null,
      draftStage: a.draftStage ?? prev?.draftStage ?? null,
      downstreamFrozen: a.downstreamFrozen ?? prev?.downstreamFrozen ?? false,
      integrationBranch: a.integrationBranch ?? prev?.integrationBranch ?? null,
      integrationBranchMode: a.integrationBranchMode ?? prev?.integrationBranchMode ?? 'none',
      ticketCount: a.ticketIds.length,
      ticketIds: a.ticketIds,
    }
  })
}

function mergeChatEvents(existing: ChatEvent[], incoming: ChatEvent[]): { items: ChatEvent[]; maxSeq: number } {
  if (incoming.length === 0) {
    return { items: existing, maxSeq: existing.at(-1)?.seq ?? 0 }
  }
  const bySeq = new Map<number, ChatEvent>()
  for (const ev of existing) bySeq.set(ev.seq, ev)
  for (const ev of incoming) bySeq.set(ev.seq, ev)
  const sorted = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
  return { items: sorted, maxSeq: sorted.at(-1)?.seq ?? 0 }
}

function mergeActivities(existing: ActivitySummary[], incoming: ActivitySummary[]): { items: ActivitySummary[]; maxSeq: number } {
  if (incoming.length === 0) {
    return { items: existing, maxSeq: existing.at(-1)?.seq ?? 0 }
  }
  const bySeq = new Map<number, ActivitySummary>()
  for (const item of existing) bySeq.set(item.seq, item)
  for (const item of incoming) {
    if (typeof item.replacesSeq === 'number') {
      bySeq.delete(item.replacesSeq)
    }
    bySeq.set(item.seq, item)
  }
  const allSorted = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)

  const perOwner = new Map<string, ActivitySummary[]>()
  for (const item of allSorted) {
    const list = perOwner.get(item.owner) ?? []
    list.push(item)
    if (list.length > 50) list.shift()
    perOwner.set(item.owner, list)
  }
  const bounded = Array.from(perOwner.values())
    .flat()
    .sort((a, b) => a.seq - b.seq)

  return { items: bounded, maxSeq: allSorted.at(-1)?.seq ?? 0 }
}

export interface UseWorkbenchStoreOptions {
  apiClient?: WorkbenchApiClient
  eventSourceFactory?: EventSourceFactory
  batchWindowMs?: number
}

export function useWorkbenchStore(options: UseWorkbenchStoreOptions = {}) {
  const api = useMemo(() => options.apiClient ?? new WorkbenchApiClient(), [options.apiClient])
  const batchWindowMs = options.batchWindowMs ?? 32

  const [booting, setBooting] = useState(true)
  const [authError, setAuthError] = useState<string | null>(null)
  const [theme, setThemeState] = useState<ThemeMode>(() => loadTheme())
  const [repos, setRepos] = useState<RepoSummary[]>([])
  const [configWarnings, setConfigWarnings] = useState<ConfigWarning[]>([])
  const [canManageBindings, setCanManageBindings] = useState(true)
  const [manageDisabledReason, setManageDisabledReason] = useState<string | null>(null)
  const [activeRepoKey, setActiveRepoKey] = useState<string | null>(null)
  const [selectedTicketByRepo, setSelectedTicketByRepo] = useState<Record<string, string | null>>({})
  const [selectedInitiativeByRepo, setSelectedInitiativeByRepo] = useState<Record<string, string | null>>({})
  const [repoData, setRepoData] = useState<Record<string, RepoRuntimeData>>({})
  const [activeTab, setActiveTab] = useState<InspectorTab>('diff')
  const [activeDocName, setActiveDocName] = useState<string>('plan.md')
  const [docLoading, setDocLoading] = useState(false)
  const [diffMode, setDiffMode] = useState<DiffViewMode>('unified')
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [changesLoading, setChangesLoading] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 1060 : true,
  )
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 1060 : true,
  )
  const [streamState, setStreamState] = useState<StreamConnectionState>('connecting')
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [activatingRepoKey, setActivatingRepoKey] = useState<string | null>(null)
  const [repoLifecycleBusyKey, setRepoLifecycleBusyKey] = useState<string | null>(null)
  const [activationSteps, setActivationSteps] = useState<string[]>([])
  const [directedTarget, setDirectedTarget] = useState<DirectedReplyTarget | null>(null)
  const [initiativeTarget, setInitiativeTarget] = useState<InitiativeComposerTarget | null>(null)
  const [reviewDraftsByKey, setReviewDraftsByKey] = useState<Record<string, StagedReviewComment[]>>({})
  const [reviewBusyByKey, setReviewBusyByKey] = useState<Record<string, { idempotencyId: string; startedAt: number }>>({})
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [grantModal, setGrantModal] = useState<GrantModalState>({
    open: false,
    mode: 'grant',
    checking: false,
    submitting: false,
    repoKey: '',
    repository: '',
    githubAccount: null,
    checkResult: null,
    error: null,
  })
  const [conflictModal, setConflictModal] = useState<ConflictModalState>({
    open: false,
    kind: 'base-tree-conflict',
    repoKey: '',
    repository: '',
    ticketId: '',
    pendingComments: [],
  })
  const [spawnModal, setSpawnModal] = useState<SpawnModalState>({
    open: false,
    loadingPreview: false,
    submitting: false,
    repoKey: '',
    repository: '',
    initiativeId: '',
    initiativeTitle: '',
    slug: '',
    approvalId: '',
    docSha256: '',
    idempotencyId: '',
    isDeliverableMode: false,
    deliverables: [],
    gates: [],
    wave1DeliverableIds: [],
    worktreePreflight: null,
    plannedBaseCommit: null,
    planGraphIssues: [],
    tasks: [],
    error: null,
    errorCode: null,
  })
  const [waiverModal, setWaiverModal] = useState<WaiverModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    initiativeId: '',
    slug: '',
    kind: 'eval',
    target: 'intent.md',
    targetSha256: null,
    idempotencyId: '',
    error: null,
    resultHeader: null,
    createdWaiverId: null,
  })
  const [recoveryModal, setRecoveryModal] = useState<RecoveryModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    initiativeId: '',
    slug: '',
    deliverable: null,
    baseDrift: null,
    upstreamOptions: [],
    idempotencyId: '',
    error: null,
    preSpawn: false,
    spawnReturnContext: null,
  })
  const [evalBusyByKey, setEvalBusyByKey] = useState<Record<string, boolean>>({})
  const [gateBusyByKey, setGateBusyByKey] = useState<Record<string, boolean>>({})
  const [docGateAlertByKey, setDocGateAlertByKey] = useState<Record<string, DocGateAlert>>({})
  const [verifyLoading, setVerifyLoading] = useState(false)
  const [verifyBusyByTicket, setVerifyBusyByTicket] = useState<Record<string, boolean>>({})
  const [revisionModal, setRevisionModal] = useState<RevisionModalState>({
    open: false,
    mode: 'create',
    submitting: false,
    repoKey: '',
    repository: '',
    initiativeId: '',
    slug: '',
    activeRevisionId: null,
    draftRevisionId: null,
    defaultDraftStage: 'spec',
    defaultReason: '',
    idempotencyId: '',
    error: null,
  })
  const [supersedeModal, setSupersedeModal] = useState<SupersedeModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    initiativeId: '',
    slug: '',
    ticketId: '',
    ticketTitle: '',
    deliverableId: null,
    oldRevisionId: null,
    targetRevisionId: '',
    idempotencyId: '',
    error: null,
  })
  const [integrationBranchModal, setIntegrationBranchModal] =
    useState<IntegrationBranchModalState>({
      open: false,
      submitting: false,
      repoKey: '',
      repository: '',
      initiativeId: '',
      slug: '',
      githubAccount: null,
      remoteWrites: false,
      currentBranch: null,
      currentMode: 'none',
      idempotencyId: '',
      error: null,
    })
  const [verifyWaiverModal, setVerifyWaiverModal] = useState<VerifyWaiverModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    ticketId: '',
    commit: null,
    tree: null,
    bundleSha256: null,
    idempotencyId: '',
    error: null,
  })
  const [addProjectModal, setAddProjectModal] = useState<AddProjectModalState>({
    open: false,
    loadingDefaults: false,
    picking: false,
    probing: false,
    submitting: false,
    defaults: null,
    probe: null,
    error: null,
  })
  const [removeProjectModal, setRemoveProjectModal] = useState<RemoveProjectModalState>({
    open: false,
    submitting: false,
    repoKey: '',
    repository: '',
    error: null,
  })
  const [selectedTraceByRepo, setSelectedTraceByRepo] = useState<Record<string, string | null>>({})
  const [traceViewMode, setTraceViewMode] = useState<'list' | 'detail'>('list')
  const [traceListLoading, setTraceListLoading] = useState(false)
  const [traceDetailLoading, setTraceDetailLoading] = useState(false)
  const [traceError, setTraceError] = useState<string | null>(null)
  const [traceFullscreenOpen, setTraceFullscreenOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [configWarningsOpen, setConfigWarningsOpen] = useState(false)

  const sseRef = useRef<WorkbenchSSEClient | null>(null)
  const activeRepoKeyRef = useRef<string | null>(null)
  activeRepoKeyRef.current = activeRepoKey
  const reposRef = useRef<RepoSummary[]>([])
  reposRef.current = repos
  const repoDataRef = useRef<Record<string, RepoRuntimeData>>(repoData)
  repoDataRef.current = repoData
  const activeTabRef = useRef<InspectorTab>(activeTab)
  activeTabRef.current = activeTab
  const inspectorOpenRef = useRef<boolean>(inspectorOpen)
  inspectorOpenRef.current = inspectorOpen
  const selectedInitiativeByRepoRef = useRef<Record<string, string | null>>(selectedInitiativeByRepo)
  selectedInitiativeByRepoRef.current = selectedInitiativeByRepo
  const traceFullscreenOpenRef = useRef<boolean>(traceFullscreenOpen)
  traceFullscreenOpenRef.current = traceFullscreenOpen
  const selectedTraceByRepoRef = useRef<Record<string, string | null>>(selectedTraceByRepo)
  selectedTraceByRepoRef.current = selectedTraceByRepo
  const traceRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const initiativeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTokensDigestRef = useRef<Record<string, string>>({})
  const lastInitiativeDigestRef = useRef<Record<string, string>>({})

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme
    }
  }, [theme])

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === 'light' ? 'dark' : 'light'
      saveTheme(next)
      return next
    })
  }, [])

  const pushToast = useCallback((message: string) => {
    const id = createStableId('toast')
    setToasts((prev) => [...prev.slice(-3), { id, message }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3200)
  }, [])

  const sseBufferRef = useRef<{
    reposSnapshot?: ReposDiscoveryResponse
    repoStates: SSERepoStatePayload[]
    workbenchUpdates: SSEWorkbenchUpdatePayload[]
    chatEvents: SSEChatEventsPayload[]
    activityBatches: SSEActivityBatchPayload[]
    initiativeUpdates: SSEInitiativeUpdatePayload[]
    instanceResets: SSEInstanceResetPayload[]
  }>({
    repoStates: [],
    workbenchUpdates: [],
    chatEvents: [],
    activityBatches: [],
    initiativeUpdates: [],
    instanceResets: [],
  })
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const loadRepoData = useCallback(
    async (repoSummary: RepoSummary, forceReload = false) => {
      if (repoSummary.state !== 'connected' && repoSummary.state !== 'legacy') {
        return
      }
      const key = repoSummary.repoKey
      try {
        const wb = await api.getWorkbench(key)
        const isLegacy = Boolean(wb.legacy || repoSummary.legacy || repoSummary.state === 'legacy')
        const canInitiatives = hasInitiativesCapability(repoSummary, wb)

        const [events, actRes, initRes, tracesRes] = await Promise.all([
          api.getChatEvents(key, 0).catch(() => [] as ChatEvent[]),
          !isLegacy && wb.capabilities?.activity !== false
            ? api.getActivity(key, { afterSeq: 0, limit: 200 }).catch(() => null)
            : Promise.resolve(null),
          canInitiatives ? api.listInitiatives(key).catch(() => null) : Promise.resolve(null),
          !isLegacy ? api.listDebugTraces(key, 50).catch(() => null) : Promise.resolve(null),
        ])

        const initiativesList: InitiativeListItem[] = initRes
          ? initRes.initiatives
          : Array.isArray(wb.activeInitiatives) && wb.activeInitiatives.length > 0
            ? activeSummariesToListItems(wb.activeInitiatives, [])
            : []

        setRepoData((prev) => {
          const cur = prev[key] ?? emptyRepoData()
          const mergedEvents = forceReload ? mergeChatEvents([], events) : mergeChatEvents(cur.chatEvents, events)
          const mergedActs = actRes
            ? forceReload
              ? mergeActivities([], actRes.items)
              : mergeActivities(cur.activities, actRes.items)
            : { items: cur.activities, maxSeq: cur.lastActivitySeq }

          const confirmedIds = new Set(mergedEvents.items.map((e) => e.id))
          const remainingOptimistic = cur.optimisticMessages.filter(
            (om) => !confirmedIds.has(om.clientId),
          )

          return {
            ...prev,
            [key]: {
              ...cur,
              workbench: wb,
              chatEvents: mergedEvents.items,
              lastChatSeq: Math.max(mergedEvents.maxSeq, wb.latestChatSeq ?? wb.latest ?? 0),
              activities: mergedActs.items,
              lastActivitySeq: Math.max(mergedActs.maxSeq, wb.latestActivitySeq ?? 0, actRes?.latestSeq ?? 0),
              optimisticMessages: remainingOptimistic,
              initiatives: canInitiatives
                ? initiativesList.length > 0 || initRes
                  ? initiativesList
                  : cur.initiatives
                : [],
              debugTraces: tracesRes ? (tracesRes.traces ?? []) : cur.debugTraces,
              usageByRole: {
                ...cur.usageByRole,
                ...(wb.tokens ?? {}),
                ...(wb.usageByRole ?? {}),
                ...(tracesRes?.usageByRole ?? {}),
              },
              latencyByRole: {
                ...cur.latencyByRole,
                ...(wb.latencyByRole ?? {}),
                ...(tracesRes?.latencyByRole ?? {}),
              },
            },
          }
        })

        lastTokensDigestRef.current[key] = computeTokensDigest(wb)

        if (wb.tickets.length > 0) {
          setReviewDraftsByKey((prev) => {
            const next = { ...prev }
            for (const t of wb.tickets) {
              const dk = `${key}::${t.id}`
              if (!(dk in next)) {
                const loaded = loadReviewDrafts(key, t.id)
                if (loaded.length > 0) next[dk] = loaded
              }
            }
            return next
          })
        }

        setSelectedTicketByRepo((prev) => {
          if (prev[key] && wb.tickets.some((t) => t.id === prev[key])) return prev
          return { ...prev, [key]: wb.tickets[0]?.id ?? null }
        })

        if (canInitiatives) {
          setSelectedInitiativeByRepo((prev) => {
            if (prev[key] && initiativesList.some((i) => i.id === prev[key] || i.slug === prev[key])) {
              return prev
            }
            return { ...prev, [key]: initiativesList[0]?.id ?? null }
          })
        }

        sseRef.current?.updateCursors({
          afterSeq: Math.max(wb.latestActivitySeq ?? 0, actRes?.latestSeq ?? 0),
          afterChat: wb.latestChatSeq ?? wb.latest ?? 0,
        })
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setStreamState('unauthorized')
          setAuthError('会话已过期或未授权，请从命令行重新打开工作台。')
        }
      }
    },
    [api],
  )

  const flushSSEBuffer = useCallback(() => {
    flushTimerRef.current = null
    const buf = sseBufferRef.current
    const snapshot = buf.reposSnapshot
    const repoStates = buf.repoStates.splice(0)
    const wbUpdates = buf.workbenchUpdates.splice(0)
    const chatBatches = buf.chatEvents.splice(0)
    const actBatches = buf.activityBatches.splice(0)
    const initUpdates = buf.initiativeUpdates.splice(0)
    const resets = buf.instanceResets.splice(0)
    buf.reposSnapshot = undefined

    if (snapshot) {
      setRepos(snapshot.repos)
      reposRef.current = snapshot.repos
      setConfigWarnings(snapshot.configWarnings ?? [])
      if (snapshot.canManageBindings !== undefined) {
        setCanManageBindings(Boolean(snapshot.canManageBindings))
      }
      setManageDisabledReason(snapshot.manageDisabledReason ?? null)
      const currentKey = activeRepoKeyRef.current
      if (currentKey && !snapshot.repos.some((r) => r.repoKey === currentKey)) {
        const fallback = snapshot.repos[0]?.repoKey ?? null
        setActiveRepoKey(fallback)
      } else if (!currentKey && snapshot.repos.length > 0) {
        const first = snapshot.repos.find((r) => r.defaultSelected) ?? snapshot.repos[0]
        setActiveRepoKey(first.repoKey)
      }
    }

    if (repoStates.length > 0) {
      setRepos((prev) => {
        const next = [...prev]
        for (const rs of repoStates) {
          const idx = next.findIndex((r) => r.repoKey === rs.repoKey)
          if (idx >= 0) {
            next[idx] = {
              ...next[idx],
              state: rs.state,
              legacy: rs.legacy,
              legacyReason: rs.legacyReason,
              error: rs.error,
              lastError: rs.lastError,
              capabilities: rs.capabilities,
              instanceId: rs.instanceId,
              staleCode: Boolean(rs.staleCode),
            }
          }
        }
        return next
      })
    }

    const staleInitiativeIdsByRepo = new Map<string, Set<string>>()
    const markInitiativeStale = (rk: string, id: string) => {
      let s = staleInitiativeIdsByRepo.get(rk)
      if (!s) {
        s = new Set<string>()
        staleInitiativeIdsByRepo.set(rk, s)
      }
      s.add(id)
    }
    const summaryDigest = (i: ActiveInitiativeSummary): string =>
      [
        i.stage,
        i.docCount,
        i.running ? 1 : 0,
        i.pendingApproval ? 1 : 0,
        i.pendingGateCount ?? 0,
        i.behindBaseCount ?? 0,
        i.blockedDeliverableCount ?? 0,
        i.ticketIds?.length ?? 0,
        i.activeRevisionId ?? '',
        i.draftRevisionId ?? '',
        i.downstreamFrozen ? 1 : 0,
        i.integrationBranch ?? '',
      ].join('|')
    const trackSummaries = (rk: string, list: ActiveInitiativeSummary[]) => {
      const existingData = repoDataRef.current[rk]
      for (const s of list) {
        const key = `${rk}::${s.id}`
        const dig = summaryDigest(s)
        const prevDig = lastInitiativeDigestRef.current[key]
        const cached = existingData?.initiativeDetails[s.id] ?? existingData?.initiativeDetails[s.slug]
        const cachedMismatch = Boolean(
          cached &&
            (cached.initiative.stage !== s.stage ||
              cached.docs.length !== s.docCount ||
              (s.activeRevisionId !== undefined &&
                (cached.activeRevision?.revisionId ?? null) !== (s.activeRevisionId ?? null)) ||
              (s.draftRevisionId !== undefined &&
                (cached.draftRevision?.revisionId ?? null) !== (s.draftRevisionId ?? null)) ||
              (s.downstreamFrozen !== undefined &&
                Boolean(cached.downstreamFrozen) !== Boolean(s.downstreamFrozen))),
        )
        if ((prevDig !== undefined && prevDig !== dig) || cachedMismatch) {
          markInitiativeStale(rk, s.id)
        }
        lastInitiativeDigestRef.current[key] = dig
      }
    }
    for (const u of wbUpdates) {
      if (Array.isArray(u.view.activeInitiatives)) {
        trackSummaries(u.repoKey, u.view.activeInitiatives)
      }
    }
    for (const iu of initUpdates) {
      trackSummaries(iu.repoKey, iu.initiatives)
    }
    for (const cb of chatBatches) {
      for (const ev of cb.items) {
        if (ev.initiative) markInitiativeStale(cb.repoKey, ev.initiative)
      }
    }
    for (const ab of actBatches) {
      for (const it of ab.items) {
        if (it.owner.startsWith('initiative:')) {
          markInitiativeStale(ab.repoKey, it.owner.slice('initiative:'.length))
        }
      }
    }

    if (
      wbUpdates.length > 0 ||
      chatBatches.length > 0 ||
      actBatches.length > 0 ||
      initUpdates.length > 0 ||
      resets.length > 0
    ) {
      setRepoData((prev) => {
        const next = { ...prev }
        const ensure = (rk: string) => {
          if (!next[rk]) next[rk] = emptyRepoData()
          else next[rk] = { ...next[rk] }
          return next[rk]
        }

        for (const reset of resets) {
          const d = ensure(reset.repoKey)
          d.activities = []
          d.activityDetails = {}
          d.lastActivitySeq = 0
        }

        for (const u of wbUpdates) {
          const d = ensure(u.repoKey)
          d.workbench = u.view
          if (u.view.usageByRole || u.view.tokens) {
            d.usageByRole = {
              ...d.usageByRole,
              ...(u.view.tokens ?? {}),
              ...(u.view.usageByRole ?? {}),
            }
          }
          if (u.view.latencyByRole) {
            d.latencyByRole = {
              ...d.latencyByRole,
              ...u.view.latencyByRole,
            }
          }
          if (typeof u.view.latestActivitySeq === 'number' && u.view.latestActivitySeq > d.lastActivitySeq) {
            d.lastActivitySeq = u.view.latestActivitySeq
          }
          const chatSeq = u.view.latestChatSeq ?? u.view.latest
          if (typeof chatSeq === 'number' && chatSeq > d.lastChatSeq) {
            d.lastChatSeq = chatSeq
          }
          if (Array.isArray(u.view.activeInitiatives) && u.view.activeInitiatives.length > 0) {
            d.initiatives = activeSummariesToListItems(u.view.activeInitiatives, d.initiatives)
          }
        }

        for (const iu of initUpdates) {
          const d = ensure(iu.repoKey)
          d.initiatives = activeSummariesToListItems(iu.initiatives, d.initiatives)
          if (d.workbench) {
            d.workbench = { ...d.workbench, activeInitiatives: iu.initiatives }
          }
        }

        // Drop stale cached details for background (non-selected) initiatives so clicking them always reloads fresh
        for (const [rk, staleIds] of staleInitiativeIdsByRepo.entries()) {
          const d = next[rk]
          if (!d) continue
          const selectedId = selectedInitiativeByRepoRef.current[rk]
          let mutated = false
          const nextDetails = { ...d.initiativeDetails }
          for (const staleId of staleIds) {
            if (rk === activeRepoKeyRef.current && staleId === selectedId) continue
            const found = d.initiatives.find((i) => i.id === staleId || i.slug === staleId)
            if (staleId in nextDetails) {
              delete nextDetails[staleId]
              mutated = true
            }
            if (found && found.slug in nextDetails) {
              delete nextDetails[found.slug]
              mutated = true
            }
          }
          if (mutated) {
            next[rk] = { ...d, initiativeDetails: nextDetails }
          }
        }

        for (const cb of chatBatches) {
          const d = ensure(cb.repoKey)
          const merged = mergeChatEvents(d.chatEvents, cb.items)
          d.chatEvents = merged.items
          d.lastChatSeq = Math.max(d.lastChatSeq, cb.latest, merged.maxSeq)
          const confirmedIds = new Set(merged.items.map((e) => e.id))
          if (d.optimisticMessages.length > 0) {
            d.optimisticMessages = d.optimisticMessages.filter((om) => !confirmedIds.has(om.clientId))
          }
        }

        for (const ab of actBatches) {
          const d = ensure(ab.repoKey)
          const merged = mergeActivities(d.activities, ab.items)
          d.activities = merged.items
          d.lastActivitySeq = Math.max(d.lastActivitySeq, ab.latestSeq, merged.maxSeq)
        }

        return next
      })
    }

    if (wbUpdates.length > 0 || initUpdates.length > 0) {
      setRepos((prev) =>
        prev.map((r) => {
          let upd: SSEWorkbenchUpdatePayload | undefined
          for (let i = wbUpdates.length - 1; i >= 0; i--) {
            if (wbUpdates[i].repoKey === r.repoKey) {
              upd = wbUpdates[i]
              break
            }
          }
          let initUpd: SSEInitiativeUpdatePayload | undefined
          for (let i = initUpdates.length - 1; i >= 0; i--) {
            if (initUpdates[i].repoKey === r.repoKey) {
              initUpd = initUpdates[i]
              break
            }
          }
          if (!upd && !initUpd) return r
          const v = upd?.view
          return {
            ...r,
            ...(v
              ? {
                  remoteWrites: v.remoteWrites,
                  githubAccount: v.githubAccount,
                  legacy: v.legacy,
                  legacyReason: v.legacyReason ?? r.legacyReason,
                  capabilities: v.capabilities ?? r.capabilities,
                  instanceId: v.instanceId,
                  runningTickets: v.tickets.filter((t) => t.status === 'running').length,
                  attentionCount: v.tickets.filter((t) => Boolean(t.question || t.attention)).length,
                  faultCount: v.faults.length,
                  pendingGateCount: v.pendingGateCount ?? r.pendingGateCount ?? 0,
                  behindBaseCount: v.behindBaseCount ?? r.behindBaseCount ?? 0,
                }
              : {}),
            ...(initUpd
              ? {
                  activeInitiatives: initUpd.initiatives.filter((i) => i.stage !== 'archived').length,
                }
              : v && Array.isArray(v.activeInitiatives)
                ? { activeInitiatives: v.activeInitiatives.length }
                : {}),
          }
        }),
      )
    }

    for (const reset of resets) {
      const target = reposRef.current.find((r) => r.repoKey === reset.repoKey)
      if (target && reset.repoKey === activeRepoKeyRef.current) {
        void loadRepoData({ ...target, instanceId: reset.instanceId }, true)
      }
    }

    // Refresh debug traces & active initiative detail in background when updates arrive
    const curKey = activeRepoKeyRef.current
    if (curKey) {
      const curRepo = reposRef.current.find((r) => r.repoKey === curKey)
      if (curRepo && !curRepo.legacy && curRepo.state === 'connected') {
        const staleCur = staleInitiativeIdsByRepo.get(curKey)
        const curInitData = repoDataRef.current[curKey]
        const selectedInitId =
          selectedInitiativeByRepoRef.current[curKey] ?? curInitData?.initiatives[0]?.id ?? null
        const selectedInitObj = selectedInitId
          ? curInitData?.initiatives.find(
              (i) => i.id === selectedInitId || i.slug === selectedInitId,
            )
          : null
        const activeTargetId = selectedInitObj?.id ?? selectedInitId
        const activeTargetSlug = selectedInitObj?.slug ?? selectedInitId
        const activeInitIsStale = Boolean(
          activeTargetId &&
            staleCur &&
            (staleCur.has(activeTargetId) || (activeTargetSlug && staleCur.has(activeTargetSlug))),
        )
        if (
          activeInitIsStale &&
          activeTargetId &&
          hasInitiativesCapability(curRepo, curInitData?.workbench)
        ) {
          const refreshId = activeTargetId
          if (initiativeRefreshTimerRef.current !== null) {
            clearTimeout(initiativeRefreshTimerRef.current)
          }
          initiativeRefreshTimerRef.current = setTimeout(() => {
            initiativeRefreshTimerRef.current = null
            if (activeRepoKeyRef.current !== curKey) return
            void api
              .getInitiative(curKey, refreshId)
              .then((detail) => {
                setRepoData((prev) => {
                  const cur = prev[curKey] ?? emptyRepoData()
                  return {
                    ...prev,
                    [curKey]: {
                      ...cur,
                      initiativeDetails: {
                        ...cur.initiativeDetails,
                        [detail.initiative.id]: detail,
                        [detail.initiative.slug]: detail,
                      },
                    },
                  }
                })
                if (detail.docs.length > 0) {
                  setActiveDocName((prevDoc) => {
                    if (detail.docs.some((d) => d.filename === prevDoc)) return prevDoc
                    const plan = detail.docs.find((d) => d.filename === 'plan.md')
                    return plan ? plan.filename : detail.docs[0].filename
                  })
                }
              })
              .catch(() => {
                /* ignore background initiative detail refresh error */
              })
          }, 120)
        }
        const hasNewChat = chatBatches.some((cb) => cb.repoKey === curKey && cb.items.length > 0)
        const hasTurnActivity = actBatches.some(
          (ab) =>
            ab.repoKey === curKey &&
            ab.items.some(
              (it) =>
                it.kind === 'lifecycle' &&
                (it.status === 'completed' || it.status === 'failed' || it.status === 'info'),
            ),
        )
        let tokensChanged = false
        for (const u of wbUpdates) {
          if (u.repoKey === curKey && (u.view.tokens || u.view.usageByRole)) {
            const dig = computeTokensDigest(u.view)
            if (lastTokensDigestRef.current[curKey] !== dig) {
              lastTokensDigestRef.current[curKey] = dig
              tokensChanged = true
            }
          }
        }
        if (hasNewChat || hasTurnActivity || tokensChanged) {
          if (traceRefreshTimerRef.current !== null) clearTimeout(traceRefreshTimerRef.current)
          traceRefreshTimerRef.current = setTimeout(() => {
            traceRefreshTimerRef.current = null
            if (activeRepoKeyRef.current !== curKey) return
            void api
              .listDebugTraces(curKey, 50)
              .then((listRes) => {
                const traces = listRes.traces ?? []
                setRepoData((prev) => {
                  const cur = prev[curKey] ?? emptyRepoData()
                  return {
                    ...prev,
                    [curKey]: {
                      ...cur,
                      debugTraces: traces,
                      usageByRole: listRes.usageByRole
                        ? { ...cur.usageByRole, ...listRes.usageByRole }
                        : cur.usageByRole,
                    },
                  }
                })
                const selectedId = selectedTraceByRepoRef.current[curKey]
                if (
                  selectedId &&
                  (activeTabRef.current === 'trace' || traceFullscreenOpenRef.current)
                ) {
                  void api
                    .getDebugTrace(curKey, selectedId)
                    .then((detail) => {
                      setRepoData((prev) => {
                        const cur = prev[curKey] ?? emptyRepoData()
                        return {
                          ...prev,
                          [curKey]: {
                            ...cur,
                            debugTraceDetails: {
                              ...cur.debugTraceDetails,
                              [detail.summary.id]: detail,
                              [selectedId]: detail,
                            },
                          },
                        }
                      })
                    })
                    .catch(() => {
                      /* ignore background detail refresh error */
                    })
                }
              })
              .catch(() => {
                /* ignore background trace list refresh error */
              })
          }, 300)
        }
      }
    }
  }, [api, loadRepoData])

  const scheduleSSEFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = setTimeout(flushSSEBuffer, batchWindowMs)
  }, [batchWindowMs, flushSSEBuffer])

  useEffect(() => {
    let cancelled = false

    const sse = new WorkbenchSSEClient(
      {
        onOpen: () => {
          if (cancelled) return
          setStreamState('connected')
          setReconnectAttempt(0)
        },
        onReconnecting: (attempt) => {
          if (cancelled) return
          setStreamState('reconnecting')
          setReconnectAttempt(attempt)
        },
        onReposSnapshot: (payload) => {
          sseBufferRef.current.reposSnapshot = payload
          scheduleSSEFlush()
        },
        onRepoState: (payload) => {
          sseBufferRef.current.repoStates.push(payload)
          scheduleSSEFlush()
        },
        onWorkbenchUpdate: (payload) => {
          sseBufferRef.current.workbenchUpdates.push(payload)
          scheduleSSEFlush()
        },
        onChatEvents: (payload) => {
          sseBufferRef.current.chatEvents.push(payload)
          scheduleSSEFlush()
        },
        onActivityBatch: (payload) => {
          sseBufferRef.current.activityBatches.push(payload)
          scheduleSSEFlush()
        },
        onInitiativeUpdate: (payload) => {
          sseBufferRef.current.initiativeUpdates.push(payload)
          scheduleSSEFlush()
        },
        onInstanceReset: (payload) => {
          sseBufferRef.current.instanceResets.push(payload)
          scheduleSSEFlush()
        },
      },
      options.eventSourceFactory,
    )
    sseRef.current = sse

    async function bootstrap() {
      try {
        const launchToken = extractLaunchTokenFromLocation()
        if (launchToken) {
          await api.exchangeToken(launchToken)
          clearLaunchTokenFromUrl()
        } else if (!api.getCsrfToken()) {
          await api.fetchSession()
        }

        const discovery = await api.listRepos()
        if (cancelled) return
        setRepos(discovery.repos)
        reposRef.current = discovery.repos
        setConfigWarnings(discovery.configWarnings ?? [])
        if (discovery.canManageBindings !== undefined) {
          setCanManageBindings(Boolean(discovery.canManageBindings))
        }
        setManageDisabledReason(discovery.manageDisabledReason ?? null)

        const initial =
          discovery.repos.find((r) => r.defaultSelected) ?? discovery.repos[0] ?? null
        const initialKey = initial?.repoKey ?? null
        setActiveRepoKey(initialKey)

        if (initial && (initial.state === 'connected' || initial.state === 'legacy')) {
          await loadRepoData(initial)
        }

        if (!cancelled) {
          sse.connect({ repoKey: initialKey, afterSeq: 0, afterChat: 0 })
        }
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && err.status === 401) {
          setStreamState('unauthorized')
          setAuthError(
            err.code === 'INVALID_TOKEN'
              ? '一次性启动令牌无效或已过期，请从终端重新启动工作台。'
              : '未登录或会话已过期，请使用终端启动链接打开工作台。',
          )
        } else {
          setAuthError(err instanceof Error ? err.message : '工作台初始化失败')
        }
      } finally {
        if (!cancelled) setBooting(false)
      }
    }

    void bootstrap()

    return () => {
      cancelled = true
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      if (traceRefreshTimerRef.current !== null) {
        clearTimeout(traceRefreshTimerRef.current)
        traceRefreshTimerRef.current = null
      }
      sse.close()
    }
  }, [api, loadRepoData, options.eventSourceFactory, scheduleSSEFlush])

  const activeRepo = useMemo(
    () => repos.find((r) => r.repoKey === activeRepoKey) ?? null,
    [repos, activeRepoKey],
  )

  const activeData = useMemo(
    () => (activeRepoKey ? repoData[activeRepoKey] ?? emptyRepoData() : emptyRepoData()),
    [activeRepoKey, repoData],
  )

  const canUseInitiatives = useMemo(
    () => hasInitiativesCapability(activeRepo, activeData.workbench),
    [activeRepo, activeData.workbench],
  )

  const canUseMvp1 = useMemo(
    () => hasMvp1Capability(activeRepo, activeData.workbench),
    [activeRepo, activeData.workbench],
  )

  const canUseMvp2 = useMemo(
    () => hasMvp2Capability(activeRepo, activeData.workbench),
    [activeRepo, activeData.workbench],
  )

  const selectedTicketId = activeRepoKey ? selectedTicketByRepo[activeRepoKey] ?? null : null
  const selectedInitiativeId = activeRepoKey ? selectedInitiativeByRepo[activeRepoKey] ?? null : null

  const activeTicket = useMemo(() => {
    const list = activeData.workbench?.tickets ?? []
    if (list.length === 0) return null
    return list.find((t) => t.id === selectedTicketId) ?? list[0]
  }, [activeData.workbench, selectedTicketId])

  const activeInitiativeSummary = useMemo(() => {
    const list = activeData.initiatives ?? []
    if (list.length === 0) return null
    return (
      list.find((i) => i.id === selectedInitiativeId || i.slug === selectedInitiativeId) ?? list[0]
    )
  }, [activeData.initiatives, selectedInitiativeId])

  const activeInitiativeDetail: InitiativeDetailResponse | null = useMemo(() => {
    if (!activeInitiativeSummary) return null
    return (
      activeData.initiativeDetails[activeInitiativeSummary.id] ??
      activeData.initiativeDetails[activeInitiativeSummary.slug] ??
      null
    )
  }, [activeData.initiativeDetails, activeInitiativeSummary])

  const activeChanges: TicketChangesResponse | null = useMemo(() => {
    if (!activeTicket) return null
    return activeData.changesByTicket[activeTicket.id] ?? null
  }, [activeData.changesByTicket, activeTicket])

  const activeTicketVerify: TicketVerifyStatusResponse | null = useMemo(() => {
    if (!activeTicket) return null
    return activeData.verifyByTicket[activeTicket.id] ?? null
  }, [activeData.verifyByTicket, activeTicket])

  const fetchInitiativeDetail = useCallback(
    async (repoKey: string, initiativeIdOrSlug: string, showSkeleton = false) => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!hasInitiativesCapability(targetRepo, repoDataRef.current[repoKey]?.workbench)) return null
      if (showSkeleton) setDocLoading(true)
      try {
        const detail = await api.getInitiative(repoKey, initiativeIdOrSlug)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              initiativeDetails: {
                ...cur.initiativeDetails,
                [detail.initiative.id]: detail,
                [detail.initiative.slug]: detail,
              },
            },
          }
        })
        if (detail.docs.length > 0) {
          setActiveDocName((prevDoc) => {
            if (detail.docs.some((d) => d.filename === prevDoc)) return prevDoc
            const plan = detail.docs.find((d) => d.filename === 'plan.md')
            return plan ? plan.filename : detail.docs[0].filename
          })
        }
        setInitiativeTarget((prev) => {
          if (!prev || prev.repoKey !== repoKey || prev.initiativeId !== detail.initiative.id) {
            return prev
          }
          if (detail.initiative.stage === 'archived') return null
          return {
            ...prev,
            slug: detail.initiative.slug,
            title: detail.initiative.title,
          }
        })
        return detail
      } catch (err) {
        if (err instanceof ApiError && err.code !== 'LEGACY_HOST') {
          pushToast(`读取主题文档失败：${err.message}`)
        }
        return null
      } finally {
        setDocLoading(false)
      }
    },
    [api, pushToast],
  )

  useEffect(() => {
    if (
      activeTab === 'doc' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      canUseInitiatives &&
      activeInitiativeSummary &&
      !activeData.initiativeDetails[activeInitiativeSummary.id]
    ) {
      void fetchInitiativeDetail(activeRepo.repoKey, activeInitiativeSummary.id, true)
    }
  }, [
    activeTab,
    activeRepo,
    canUseInitiatives,
    activeInitiativeSummary,
    activeData.initiativeDetails,
    fetchInitiativeDetail,
  ])

  const fetchTicketChanges = useCallback(
    async (repoKey: string, ticketId: string, path?: string, showFileSkeleton = false) => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!targetRepo || targetRepo.legacy || targetRepo.capabilities?.changes === false) return
      if (showFileSkeleton) setFileLoading(true)
      else setChangesLoading(true)
      try {
        const res = await api.getTicketChanges(repoKey, ticketId, path)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          const existing = cur.changesByTicket[ticketId]
          let mergedDiffs = res.diffs
          if (path && existing) {
            const others = existing.diffs.filter((d) => d.path !== path)
            mergedDiffs = [...others, ...res.diffs]
          }
          const nextChanges: TicketChangesResponse = {
            ...res,
            diffs: mergedDiffs,
          }
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              changesByTicket: {
                ...cur.changesByTicket,
                [ticketId]: nextChanges,
              },
            },
          }
        })
        if (!path && res.files.length > 0) {
          setActiveFilePath((prevPath) =>
            prevPath && res.files.some((f) => f.path === prevPath) ? prevPath : res.files[0].path,
          )
        }
      } catch (err) {
        if (err instanceof ApiError) {
          pushToast(`加载 Diff 失败：${err.message}`)
        }
      } finally {
        setFileLoading(false)
        setChangesLoading(false)
      }
    },
    [api, pushToast],
  )

  useEffect(() => {
    if (
      activeTab === 'diff' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      !activeRepo.legacy &&
      activeRepo.capabilities.changes &&
      activeTicket &&
      !activeData.changesByTicket[activeTicket.id]
    ) {
      void fetchTicketChanges(activeRepo.repoKey, activeTicket.id)
    }
  }, [activeTab, activeRepo, activeTicket, activeData.changesByTicket, fetchTicketChanges])

  const fetchTicketVerifyStatus = useCallback(
    async (repoKey: string, ticketId: string): Promise<TicketVerifyStatusResponse | null> => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!hasMvp2Capability(targetRepo, repoData[repoKey]?.workbench)) return null
      setVerifyLoading(true)
      try {
        const res = await api.getTicketVerifyStatus(repoKey, ticketId)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              verifyByTicket: {
                ...cur.verifyByTicket,
                [ticketId]: res,
              },
            },
          }
        })
        return res
      } catch (err) {
        if (err instanceof ApiError && err.code !== 'LEGACY_HOST' && err.status !== 404) {
          pushToast(`加载 Verifier 状态失败：${err.message}`)
        }
        return null
      } finally {
        setVerifyLoading(false)
      }
    },
    [api, pushToast, repoData],
  )

  useEffect(() => {
    if (
      activeTab === 'diff' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      canUseMvp2 &&
      activeTicket &&
      !activeData.verifyByTicket[activeTicket.id]
    ) {
      void fetchTicketVerifyStatus(activeRepo.repoKey, activeTicket.id)
    }
  }, [
    activeTab,
    activeRepo,
    canUseMvp2,
    activeTicket,
    activeData.verifyByTicket,
    fetchTicketVerifyStatus,
  ])

  const selectRepo = useCallback(
    async (repoKey: string) => {
      setActiveRepoKey(repoKey)
      setDirectedTarget(null)
      setInitiativeTarget(null)
      setActiveFilePath(null)
      setTraceFullscreenOpen(false)
      setTraceError(null)
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      const existingData = repoData[repoKey]
      if (target && !hasInitiativesCapability(target, existingData?.workbench) && activeTab === 'doc') {
        setActiveTab(target.legacy ? 'ctrl' : 'diff')
      } else if (target && (target.legacy || target.state === 'stopped') && activeTab === 'trace') {
        setActiveTab(target.legacy ? 'ctrl' : 'diff')
      }
      sseRef.current?.connect({
        repoKey,
        afterSeq: existingData?.lastActivitySeq ?? 0,
        afterChat: existingData?.lastChatSeq ?? 0,
      })
      if (target && (target.state === 'connected' || target.state === 'legacy')) {
        await loadRepoData(target)
      }
    },
    [activeTab, loadRepoData, repoData],
  )

  const selectTicket = useCallback(
    (ticketId: string, openDiffTab = true) => {
      if (!activeRepoKey) return
      setSelectedTicketByRepo((prev) => ({ ...prev, [activeRepoKey]: ticketId }))
      setActiveFilePath(null)
      if (openDiffTab) {
        setActiveTab(activeRepo?.legacy ? 'ctrl' : 'diff')
      }
      setInspectorOpen(true)
      if (activeRepo && !activeRepo.legacy && activeRepo.capabilities.changes) {
        void fetchTicketChanges(activeRepo.repoKey, ticketId)
      }
    },
    [activeRepo, activeRepoKey, fetchTicketChanges],
  )

  const selectInitiative = useCallback(
    (initiativeIdOrSlug: string, openDocTab = true, preferredDoc?: string) => {
      if (!activeRepoKey) return
      if (!canUseInitiatives) {
        pushToast('当前仓库处于兼容模式，不支持主题文档面板')
        return
      }
      const list = activeData.initiatives ?? []
      const found = list.find((i) => i.id === initiativeIdOrSlug || i.slug === initiativeIdOrSlug)
      const targetId = found?.id ?? initiativeIdOrSlug
      setSelectedInitiativeByRepo((prev) => ({ ...prev, [activeRepoKey]: targetId }))
      if (preferredDoc) setActiveDocName(preferredDoc)
      if (openDocTab) setActiveTab('doc')
      setInspectorOpen(true)
      if (found?.stage !== 'archived') {
        setDirectedTarget(null)
        setInitiativeTarget({
          repoKey: activeRepoKey,
          initiativeId: targetId,
          slug: found?.slug ?? targetId,
          title: found?.title ?? targetId,
        })
      } else {
        setInitiativeTarget(null)
      }
      const cached = activeData.initiativeDetails[targetId]
      // Always refresh from host (with skeleton only on cold cache) so docs written during a Design turn never stay stale
      void fetchInitiativeDetail(activeRepoKey, targetId, !cached)
    },
    [activeData.initiativeDetails, activeData.initiatives, activeRepoKey, canUseInitiatives, fetchInitiativeDetail, pushToast],
  )

  const targetInitiativeInComposer = useCallback(
    (initiativeIdOrSlug: string) => {
      if (!activeRepoKey || !canUseInitiatives) return
      const list = activeData.initiatives ?? []
      const found = list.find((i) => i.id === initiativeIdOrSlug || i.slug === initiativeIdOrSlug)
      if (found?.stage === 'archived') return
      const detail =
        (found ? activeData.initiativeDetails[found.id] : null) ??
        activeData.initiativeDetails[initiativeIdOrSlug] ??
        null
      if (detail?.initiative.stage === 'archived') return
      setDirectedTarget(null)
      setInitiativeTarget({
        repoKey: activeRepoKey,
        initiativeId: found?.id ?? detail?.initiative.id ?? initiativeIdOrSlug,
        slug: found?.slug ?? detail?.initiative.slug ?? initiativeIdOrSlug,
        title: found?.title ?? detail?.initiative.title ?? initiativeIdOrSlug,
      })
    },
    [activeData.initiativeDetails, activeData.initiatives, activeRepoKey, canUseInitiatives],
  )

  const clearInitiativeTarget = useCallback(() => {
    setInitiativeTarget(null)
  }, [])

  const selectInitiativeDoc = useCallback((filename: string) => {
    setActiveDocName(filename)
    setDocLoading(true)
    setTimeout(() => setDocLoading(false), 100)
  }, [])

  const selectDiffFile = useCallback(
    (filePath: string) => {
      setActiveFilePath(filePath)
      if (!activeRepo || !activeTicket || activeRepo.legacy || !activeRepo.capabilities.changes) return
      const existing = activeData.changesByTicket[activeTicket.id]
      const alreadyHasPatch = existing?.diffs.some((d) => d.path === filePath)
      if (!alreadyHasPatch) {
        void fetchTicketChanges(activeRepo.repoKey, activeTicket.id, filePath, true)
      } else {
        setFileLoading(true)
        setTimeout(() => setFileLoading(false), 120)
      }
    },
    [activeData.changesByTicket, activeRepo, activeTicket, fetchTicketChanges],
  )

  const activateRepo = useCallback(
    async (repoKey: string): Promise<RepoSummary | null> => {
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!target) return null
      setActivatingRepoKey(repoKey)
      setActivationSteps([
        '校验受信任配置绑定与文件权限',
        '按需拉起单库宿主后台并取得实例锁',
        '建立同源 /api/v1/stream 实时订阅',
      ])
      try {
        const res = await api.activateRepo(repoKey, target.repository)
        const activated = res.repo
        setRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? activated : r)))
        if (activated.state === 'connected' || activated.state === 'legacy') {
          await loadRepoData(activated, true)
          sseRef.current?.connect({
            repoKey,
            afterSeq: 0,
            afterChat: 0,
          })
        }
        pushToast(`${activated.repository} 后台已就绪`)
        return activated
      } catch (err) {
        const msg = err instanceof Error ? err.message : '拉起仓库后台失败'
        pushToast(msg)
        return null
      } finally {
        setActivatingRepoKey(null)
        setActivationSteps([])
      }
    },
    [api, loadRepoData, pushToast],
  )

  const stopRepo = useCallback(
    async (repoKey: string): Promise<RepoSummary | null> => {
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!target) return null
      setRepoLifecycleBusyKey(repoKey)
      try {
        const res = await api.stopRepo(repoKey, target.repository)
        const stopped = res.repo
        setRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? stopped : r)))
        setRepoData((prev) => {
          const cur = prev[repoKey]
          if (!cur) return prev
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              activities: [],
              activityDetails: {},
              lastActivitySeq: 0,
            },
          }
        })
        pushToast(`已停止 ${stopped.repository} 后台`)
        return stopped
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '停止仓库后台失败')
        return null
      } finally {
        setRepoLifecycleBusyKey((cur) => (cur === repoKey ? null : cur))
      }
    },
    [api, pushToast],
  )

  const restartRepo = useCallback(
    async (repoKey: string): Promise<RepoSummary | null> => {
      const target = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!target) return null
      setRepoLifecycleBusyKey(repoKey)
      try {
        const res = await api.restartRepo(repoKey, target.repository)
        const restarted = res.repo
        setRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? restarted : r)))
        if (restarted.state === 'connected' || restarted.state === 'legacy') {
          await loadRepoData(restarted, true)
          sseRef.current?.connect({
            repoKey,
            afterSeq: 0,
            afterChat: 0,
          })
        }
        pushToast(`${restarted.repository} 后台已重启`)
        return restarted
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '重启仓库后台失败')
        return null
      } finally {
        setRepoLifecycleBusyKey((cur) => (cur === repoKey ? null : cur))
      }
    },
    [api, loadRepoData, pushToast],
  )

  const sendMessage = useCallback(
    async (rawText: string, clearInput: () => void, modeOverride?: 'continue' | 'save') => {
      const text = rawText.trim()
      if (!text || !activeRepo) return

      let currentRepo = activeRepo
      if (currentRepo.state === 'stopped' || currentRepo.state === 'error') {
        const activated = await activateRepo(currentRepo.repoKey)
        if (!activated) return
        currentRepo = activated
      }

      const rk = currentRepo.repoKey
      const clientId = createStableId('msg')
      const isDirected = directedTarget && directedTarget.repoKey === rk
      const isInitiativeDirect =
        !isDirected &&
        Boolean(initiativeTarget && initiativeTarget.repoKey === rk && canUseInitiatives)

      if (isInitiativeDirect && initiativeTarget) {
        const initTarget = initiativeTarget
        const idempotencyId = createStableId('imsg')
        clearInput()
        saveInitiativeDraft(rk, initTarget.initiativeId, '')
        const optimisticInit: OptimisticMessage = {
          clientId: idempotencyId,
          text,
          kind: 'user',
          status: 'sending',
          createdAt: Date.now(),
        }
        setRepoData((prev) => {
          const cur = prev[rk] ?? emptyRepoData()
          return {
            ...prev,
            [rk]: {
              ...cur,
              optimisticMessages: [...cur.optimisticMessages, optimisticInit],
            },
          }
        })
        try {
          await api.sendInitiativeMessage(rk, initTarget.initiativeId, {
            repository: currentRepo.repository,
            id: idempotencyId,
            text,
          })
          pushToast(`已发送至主题「${initTarget.title}」`)
          await fetchInitiativeDetail(rk, initTarget.initiativeId, false)
          const curAfterSeq = repoDataRef.current[rk]?.lastChatSeq ?? 0
          const latestEvents = await api.getChatEvents(rk, curAfterSeq).catch(() => [])
          if (latestEvents.length > 0) {
            setRepoData((prev) => {
              const cur = prev[rk] ?? emptyRepoData()
              const merged = mergeChatEvents(cur.chatEvents, latestEvents)
              const confirmedIds = new Set(merged.items.map((e) => e.id))
              return {
                ...prev,
                [rk]: {
                  ...cur,
                  chatEvents: merged.items,
                  lastChatSeq: Math.max(cur.lastChatSeq, merged.maxSeq),
                  optimisticMessages: cur.optimisticMessages.filter(
                    (om) => !confirmedIds.has(om.clientId) && om.clientId !== idempotencyId,
                  ),
                },
              }
            })
          } else {
            await loadRepoData(currentRepo)
            setRepoData((prev) => {
              const cur = prev[rk] ?? emptyRepoData()
              return {
                ...prev,
                [rk]: {
                  ...cur,
                  optimisticMessages: cur.optimisticMessages.filter(
                    (om) => om.clientId !== idempotencyId,
                  ),
                },
              }
            })
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '发送主题消息失败'
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            return {
              ...prev,
              [rk]: {
                ...cur,
                optimisticMessages: cur.optimisticMessages.map((om) =>
                  om.clientId === idempotencyId ? { ...om, status: 'error', error: msg } : om,
                ),
              },
            }
          })
          pushToast(msg)
        }
        return
      }

      clearInput()

      const optimistic: OptimisticMessage = {
        clientId,
        text: isDirected ? `【定向答复 ${directedTarget.ticketId}】${text}` : text,
        kind: isDirected ? 'answer' : 'user',
        ticketId: isDirected ? directedTarget.ticketId : undefined,
        status: 'sending',
        createdAt: Date.now(),
      }

      setRepoData((prev) => {
        const cur = prev[rk] ?? emptyRepoData()
        return {
          ...prev,
          [rk]: {
            ...cur,
            optimisticMessages: [...cur.optimisticMessages, optimistic],
          },
        }
      })

      try {
        if (isDirected) {
          const target = directedTarget
          setDirectedTarget(null)
          await api.answer(rk, {
            repository: currentRepo.repository,
            id: clientId,
            ticket: target.ticketId,
            question: target.questionId,
            text,
            mode: modeOverride ?? target.defaultMode,
          })
          pushToast(`已提交定向答复至 ${target.ticketId}`)
        } else {
          await api.say(rk, currentRepo.repository, clientId, text)
        }

        const curAfterSeq = repoData[rk]?.lastChatSeq ?? 0
        const latestEvents = await api.getChatEvents(rk, curAfterSeq).catch(() => [])
        if (latestEvents.length > 0) {
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            const merged = mergeChatEvents(cur.chatEvents, latestEvents)
            const confirmedIds = new Set(merged.items.map((e) => e.id))
            return {
              ...prev,
              [rk]: {
                ...cur,
                chatEvents: merged.items,
                lastChatSeq: Math.max(cur.lastChatSeq, merged.maxSeq),
                optimisticMessages: cur.optimisticMessages.filter((om) => !confirmedIds.has(om.clientId)),
              },
            }
          })
        } else {
          await loadRepoData(currentRepo)
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            return {
              ...prev,
              [rk]: {
                ...cur,
                optimisticMessages: cur.optimisticMessages.filter((om) => om.clientId !== clientId),
              },
            }
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '消息投递失败'
        setRepoData((prev) => {
          const cur = prev[rk] ?? emptyRepoData()
          return {
            ...prev,
            [rk]: {
              ...cur,
              optimisticMessages: cur.optimisticMessages.map((om) =>
                om.clientId === clientId ? { ...om, status: 'error', error: msg } : om,
              ),
            },
          }
        })
        pushToast(msg)
      }
    },
    [
      activateRepo,
      activeRepo,
      api,
      canUseInitiatives,
      directedTarget,
      fetchInitiativeDetail,
      initiativeTarget,
      loadRepoData,
      pushToast,
      repoData,
    ],
  )

  const sendInitiativeFollowup = useCallback(
    async (initiativeId: string, rawText: string, clearInput: () => void) => {
      const text = rawText.trim()
      if (!text || !activeRepo || !canUseInitiatives) return
      const rk = activeRepo.repoKey
      const idempotencyId = createStableId('imsg')
      try {
        await api.sendInitiativeMessage(rk, initiativeId, {
          repository: activeRepo.repository,
          id: idempotencyId,
          text,
        })
        clearInput()
        saveInitiativeDraft(rk, initiativeId, '')
        pushToast('已发送至主题探索会话')
        await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '发送主题消息失败')
      }
    },
    [activeRepo, api, canUseInitiatives, fetchInitiativeDetail, loadRepoData, pushToast],
  )

  const previewInitiativePlan = useCallback(
    async (repoKey: string, initiativeId: string): Promise<InitiativePlanPreviewResponse | null> => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!hasMvp1Capability(targetRepo, repoData[repoKey]?.workbench)) return null
      try {
        const preview = await api.getInitiativePlanPreview(repoKey, initiativeId)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              planPreviewByInit: {
                ...cur.planPreviewByInit,
                [initiativeId]: preview,
                [preview.initiativeId]: preview,
                [preview.slug]: preview,
              },
            },
          }
        })
        return preview
      } catch (err) {
        if (err instanceof ApiError && err.code !== 'LEGACY_HOST') {
          pushToast(`加载计划预检失败：${err.message}`)
        }
        return null
      }
    },
    [api, pushToast, repoData],
  )

  const hydrateSpawnModalWithPreview = useCallback(
    async (repoKey: string, initiativeId: string, detail?: InitiativeDetailResponse | null) => {
      const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
      if (!hasMvp1Capability(targetRepo, repoData[repoKey]?.workbench)) return
      setSpawnModal((prev) =>
        prev.open && prev.initiativeId === initiativeId ? { ...prev, loadingPreview: true } : prev,
      )
      const preview = await previewInitiativePlan(repoKey, initiativeId)
      setSpawnModal((prev) => {
        if (!prev.open || prev.initiativeId !== initiativeId) return prev
        if (!preview) return { ...prev, loadingPreview: false }
        const built = buildSpawnDrafts({ detail, preview })
        return {
          ...prev,
          loadingPreview: false,
          isDeliverableMode: built.isDeliverableMode,
          deliverables: built.deliverables,
          gates: built.gates,
          wave1DeliverableIds: built.wave1DeliverableIds,
          worktreePreflight: built.worktreePreflight,
          plannedBaseCommit: built.plannedBaseCommit,
          planGraphIssues: built.planGraphIssues,
          tasks: built.tasks,
        }
      })
    },
    [previewInitiativePlan, repoData],
  )

  const refreshSpawnPreview = useCallback(async () => {
    if (!spawnModal.open) return
    const detail = repoData[spawnModal.repoKey]?.initiativeDetails[spawnModal.initiativeId] ?? null
    await hydrateSpawnModalWithPreview(spawnModal.repoKey, spawnModal.initiativeId, detail)
  }, [hydrateSpawnModalWithPreview, repoData, spawnModal.initiativeId, spawnModal.open, spawnModal.repoKey])

  const approveInitiativeDoc = useCallback(
    async (initiativeId: string, docPath: string, sha256: string) => {
      if (!activeRepo || !canUseInitiatives) return
      const rk = activeRepo.repoKey
      const alertKey = `${rk}::${initiativeId}::${docPath}`
      try {
        const res = await api.approveInitiativeDoc(rk, initiativeId, {
          repository: activeRepo.repository,
          docPath,
          sha256,
        })
        setDocGateAlertByKey((prev) => {
          if (!(alertKey in prev)) return prev
          const next = { ...prev }
          delete next[alertKey]
          return next
        })
        const updatedDetail = await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
        const isPlanBundle = docPath === PLAN_BUNDLE_DOC_PATH
        if (res.revisionApproval) {
          const affected = res.revisionApproval.affectedRunningDeliverables ?? []
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            return {
              ...prev,
              [rk]: {
                ...cur,
                affectedRunningByInit: {
                  ...cur.affectedRunningByInit,
                  [initiativeId]: affected,
                },
              },
            }
          })
          pushToast(
            affected.length > 0
              ? `已批准修订版 ${res.revisionApproval.approvedRevision.revisionId} · ${affected.length} 张在途工单保持旧版不可变，可手动选择替换`
              : `已批准修订版 ${res.revisionApproval.approvedRevision.revisionId} 并自动重排未派发交付单元`,
          )
          return
        }
        pushToast(isPlanBundle ? '已批准规划包 (__plan_bundle__)' : `已批准 ${docPath}`)

        if (isPlanBundle) {
          const chainBlocked = updatedDetail ? updatedDetail.chainValid === false : false
          if (chainBlocked) {
            const upstream = [
              ...(updatedDetail?.staleDocs ?? []),
              ...(updatedDetail?.unapprovedDocs ?? []),
            ].filter((d) => d !== PLAN_BUNDLE_DOC_PATH)
            pushToast(
              upstream.length > 0
                ? `规划包已批准，但上游文档尚未就绪（${upstream.join(', ')}），暂不可派单`
                : '规划包已批准，但上游审批链未就绪，暂不可派单',
            )
            return
          }
          const built = buildSpawnDrafts({
            detail: updatedDetail,
            proposedDeliverables: res.proposedDeliverables,
            proposedGates: res.proposedGates,
            proposedTickets: res.proposedTickets,
          })
          if (built.deliverables.length > 0 || built.tasks.length > 0) {
            setSpawnModal({
              open: true,
              loadingPreview: canUseMvp1,
              submitting: false,
              repoKey: rk,
              repository: activeRepo.repository,
              initiativeId,
              initiativeTitle: updatedDetail?.initiative.title ?? res.slug,
              slug: res.slug,
              approvalId: res.approval.id,
              docSha256: res.approval.sha256,
              idempotencyId: createStableId('spawn'),
              isDeliverableMode: built.isDeliverableMode,
              deliverables: built.deliverables,
              gates: built.gates,
              wave1DeliverableIds: built.wave1DeliverableIds,
              worktreePreflight: built.worktreePreflight,
              plannedBaseCommit: built.plannedBaseCommit,
              planGraphIssues: built.planGraphIssues,
              tasks: built.tasks,
              error: null,
              errorCode: null,
            })
            if (canUseMvp1) {
              void hydrateSpawnModalWithPreview(rk, initiativeId, updatedDetail)
            }
          }
        }
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === 'DOC_HASH_MISMATCH') {
            pushToast('文档已发生变更，请刷新核对最新内容后再批准')
            await fetchInitiativeDetail(rk, initiativeId)
            return
          }
          if (err.code === 'INVALID_PLAN_APPROVAL_TARGET') {
            pushToast('规划文档必须按聚合规划包 (__plan_bundle__) 统一批准')
            await fetchInitiativeDetail(rk, initiativeId)
            return
          }
          if (
            [
              'UPSTREAM_STAGE_REQUIRED',
              'EVAL_REQUIRED',
              'STRUCTURE_CHECK_FAILED',
              'PYTHON_UNAVAILABLE',
              'PLAN_GRAPH_INVALID',
              'WAIVER_FORGED_OR_UNKNOWN',
              'WAIVER_HASH_MISMATCH',
              'WAIVER_HEADER_MALFORMED',
            ].includes(err.code)
          ) {
            setDocGateAlertByKey((prev) => ({
              ...prev,
              [alertKey]: {
                code: err.code,
                message: err.message,
                docPath,
                sha256,
              },
            }))
            pushToast(`${err.code}: ${err.message}`)
            await fetchInitiativeDetail(rk, initiativeId)
            return
          }
        }
        pushToast(err instanceof Error ? err.message : '批准文档失败')
      }
    },
    [
      activeRepo,
      api,
      canUseInitiatives,
      canUseMvp1,
      fetchInitiativeDetail,
      hydrateSpawnModalWithPreview,
      loadRepoData,
      pushToast,
    ],
  )

  const openSpawnModalFromPlan = useCallback(() => {
    if (!activeRepo || !activeInitiativeDetail) return
    const planDoc = activeInitiativeDetail.docs.find((d) => d.filename === 'plan.md')
    const bundle = activeInitiativeDetail.planBundle
    const bundleStatus = bundle?.approvalStatus ?? planDoc?.approvalStatus
    const bundleApproval =
      bundle?.latestApproval ??
      (planDoc?.latestApproval?.docPath === PLAN_BUNDLE_DOC_PATH ? planDoc.latestApproval : null)

    if (bundle?.requiresReapproval) {
      pushToast('检测到旧版单文件 plan.md 审批，请先按规划包 (__plan_bundle__) 一次性重新批准')
      return
    }
    if (!planDoc || bundleStatus !== 'valid' || !bundleApproval) {
      pushToast('规划包尚未批准或已过期，请先重新审阅并批准')
      return
    }
    if (activeInitiativeDetail.chainValid === false) {
      const blockers = [
        ...(activeInitiativeDetail.staleDocs ?? []),
        ...(activeInitiativeDetail.unapprovedDocs ?? []),
      ]
      pushToast(
        blockers.length > 0
          ? `上游审批链未就绪（${blockers.join(', ')}），请先批准或重批上游文档`
          : '上游审批链未就绪，请先检查所有上游文档审批状态',
      )
      return
    }
    const cachedPreview = activeData.planPreviewByInit[activeInitiativeDetail.initiative.id] ?? null
    const built = buildSpawnDrafts({
      detail: activeInitiativeDetail,
      preview: cachedPreview,
    })
    setSpawnModal({
      open: true,
      loadingPreview: canUseMvp1,
      submitting: false,
      repoKey: activeRepo.repoKey,
      repository: activeRepo.repository,
      initiativeId: activeInitiativeDetail.initiative.id,
      initiativeTitle: activeInitiativeDetail.initiative.title,
      slug: activeInitiativeDetail.initiative.slug,
      approvalId: bundleApproval.id,
      docSha256: bundleApproval.sha256,
      idempotencyId: createStableId('spawn'),
      isDeliverableMode: built.isDeliverableMode,
      deliverables: built.deliverables,
      gates: built.gates,
      wave1DeliverableIds: built.wave1DeliverableIds,
      worktreePreflight: built.worktreePreflight,
      plannedBaseCommit: built.plannedBaseCommit,
      planGraphIssues: built.planGraphIssues,
      tasks: built.tasks,
      error: null,
      errorCode: null,
    })
    if (canUseMvp1) {
      void hydrateSpawnModalWithPreview(
        activeRepo.repoKey,
        activeInitiativeDetail.initiative.id,
        activeInitiativeDetail,
      )
    }
  }, [
    activeData.planPreviewByInit,
    activeInitiativeDetail,
    activeRepo,
    canUseMvp1,
    hydrateSpawnModalWithPreview,
    pushToast,
  ])

  const closeSpawnModal = useCallback(() => {
    setSpawnModal((prev) => ({
      ...prev,
      open: false,
      loadingPreview: false,
      submitting: false,
      error: null,
      errorCode: null,
    }))
  }, [])

  const confirmSpawnTickets = useCallback(
    async (submission: SpawnSubmissionPayload | InitiativeSpawnTaskInput[]) => {
      if (!spawnModal.open || spawnModal.submitting) return
      const normalized: SpawnSubmissionPayload = Array.isArray(submission)
        ? { tasks: submission }
        : submission

      const guardrailFailure = validateSpawnSubmissionGuardrails(spawnModal, normalized)
      if (guardrailFailure) {
        setSpawnModal((prev) => ({
          ...prev,
          error: guardrailFailure.error,
          errorCode: guardrailFailure.code,
        }))
        return
      }

      if (!spawnModal.isDeliverableMode) {
        const selectedCount = (normalized.tasks ?? []).filter((t) => t.selected).length
        if (selectedCount === 0) {
          setSpawnModal((prev) => ({ ...prev, error: '请至少勾选 1 项待派生工单', errorCode: 'EMPTY_SELECTION' }))
          return
        }
      }

      setSpawnModal((prev) => ({ ...prev, submitting: true, error: null, errorCode: null }))
      try {
        const payload = spawnModal.isDeliverableMode
          ? {
              repository: spawnModal.repository,
              id: spawnModal.idempotencyId,
              approvalId: spawnModal.approvalId,
              deliverables: normalized.deliverables,
              ...(normalized.skipGates && normalized.skipGates.length > 0
                ? { skipGates: normalized.skipGates }
                : {}),
            }
          : {
              repository: spawnModal.repository,
              id: spawnModal.idempotencyId,
              approvalId: spawnModal.approvalId,
              tasks: normalized.tasks ?? [],
            }
        const res = await api.spawnInitiativeTickets(
          spawnModal.repoKey,
          spawnModal.initiativeId,
          payload,
        )
        setSpawnModal((prev) => ({
          ...prev,
          open: false,
          loadingPreview: false,
          submitting: false,
          error: null,
          errorCode: null,
        }))
        const skippedNote =
          res.skippedDeliverables && res.skippedDeliverables.length > 0
            ? `（已排除 ${res.skippedDeliverables.length} 项）`
            : ''
        pushToast(`已派生 ${res.tickets.length} 张 Wave-1 编码工单${skippedNote}`)
        await fetchInitiativeDetail(spawnModal.repoKey, spawnModal.initiativeId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === spawnModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const code = err instanceof ApiError ? err.code : null
        const msg =
          err instanceof ApiError && (err.code === 'APPROVAL_STALE' || err.code === 'APPROVAL_REQUIRED')
            ? `审批链未就绪或已失效（${err.code}）：${err.message}`
            : err instanceof ApiError
              ? `${err.code}: ${err.message}`
              : err instanceof Error
                ? err.message
                : '派生工单失败'
        setSpawnModal((prev) => ({ ...prev, submitting: false, error: msg, errorCode: code }))
        if (
          err instanceof ApiError &&
          ['APPROVAL_STALE', 'APPROVAL_REQUIRED', 'BASE_DRIFT_CONFLICT', 'PLAN_GRAPH_INVALID'].includes(err.code)
        ) {
          await fetchInitiativeDetail(spawnModal.repoKey, spawnModal.initiativeId)
        }
      }
    },
    [api, fetchInitiativeDetail, loadRepoData, pushToast, spawnModal],
  )

  const openWaiverModal = useCallback(
    (opts: {
      initiativeId: string
      slug: string
      kind: InitiativeWaiverKind
      target: string
      targetSha256?: string | null
    }) => {
      if (!activeRepo || !canUseMvp1) {
        pushToast('当前宿主不支持 MVP-1 显式豁免命令')
        return
      }
      setWaiverModal({
        open: true,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        initiativeId: opts.initiativeId,
        slug: opts.slug,
        kind: opts.kind,
        target: opts.target,
        targetSha256: opts.targetSha256 ?? null,
        idempotencyId: createStableId('waive'),
        error: null,
        resultHeader: null,
        createdWaiverId: null,
      })
    },
    [activeRepo, canUseMvp1, pushToast],
  )

  const closeWaiverModal = useCallback(() => {
    setWaiverModal((prev) =>
      prev.submitting
        ? prev
        : { ...prev, open: false, error: null, resultHeader: null, createdWaiverId: null },
    )
  }, [])

  const submitWaiver = useCallback(
    async (input: {
      kind: InitiativeWaiverKind
      target: string
      targetSha256?: string | null
      reason: string
    }) => {
      if (!waiverModal.open || waiverModal.submitting) return
      const trimmedReason = input.reason.trim()
      if (!trimmedReason) {
        setWaiverModal((prev) => ({ ...prev, error: '请填写显式豁免理由（用于审计留痕）' }))
        return
      }
      setWaiverModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.waiveInitiative(waiverModal.repoKey, waiverModal.initiativeId, {
          repository: waiverModal.repository,
          id: waiverModal.idempotencyId,
          kind: input.kind,
          target: input.target,
          ...(input.targetSha256 ? { targetSha256: input.targetSha256 } : {}),
          reason: trimmedReason,
        })
        const headerText = formatWaiverHeader(res.header)
        setDocGateAlertByKey((prev) => {
          const next = { ...prev }
          for (const k of Object.keys(next)) {
            if (k.startsWith(`${waiverModal.repoKey}::${waiverModal.initiativeId}::`)) {
              delete next[k]
            }
          }
          return next
        })
        pushToast(`已记录人工豁免 (${res.waiver.kind}: ${res.waiver.target})`)
        await fetchInitiativeDetail(waiverModal.repoKey, waiverModal.initiativeId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === waiverModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
        if (headerText) {
          setWaiverModal((prev) => ({
            ...prev,
            submitting: false,
            error: null,
            resultHeader: headerText,
            createdWaiverId: res.waiver.id,
          }))
        } else {
          setWaiverModal((prev) => ({
            ...prev,
            open: false,
            submitting: false,
            error: null,
            resultHeader: null,
            createdWaiverId: null,
          }))
        }
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '记录豁免失败'
        setWaiverModal((prev) => ({ ...prev, submitting: false, error: msg }))
      }
    },
    [api, fetchInitiativeDetail, loadRepoData, pushToast, waiverModal],
  )

  const runInitiativeEval = useCallback(
    async (
      initiativeId: string,
      docPath: 'intent.md' | 'spec.md' | '__plan_bundle__',
      opts: { autoRevise?: boolean } = {},
    ) => {
      if (!activeRepo || !canUseMvp1) {
        pushToast('当前宿主不支持 MVP-1 冷上下文评测')
        return
      }
      const rk = activeRepo.repoKey
      const busyKey = `${rk}::${initiativeId}::${docPath}`
      if (evalBusyByKey[busyKey]) return
      setEvalBusyByKey((prev) => ({ ...prev, [busyKey]: true }))
      try {
        const res = await api.runInitiativeEval(rk, initiativeId, {
          repository: activeRepo.repository,
          id: createStableId('eval'),
          docPath,
          autoRevise: opts.autoRevise ?? true,
        })
        setDocGateAlertByKey((prev) => {
          if (!(busyKey in prev)) return prev
          const next = { ...prev }
          delete next[busyKey]
          return next
        })
        if (res.status === 'ready') {
          pushToast(
            `冷评测通过 READY (${res.eval.score ?? '—'}/100 · R${res.roundsUsed}/${res.maxRounds})`,
          )
        } else if (res.status === 'needs_human_decision') {
          pushToast(`冷评测停机等待人工裁决 (${res.eval.blockerClass})`)
        } else if (res.status === 'infra_error') {
          pushToast(`冷评测基础设施异常 (infra_error)，未计入返修轮次`)
        } else {
          pushToast(
            `冷评测结论 ${res.eval.verdict} (${res.eval.score ?? '—'}/100 · R${res.roundsUsed}/${res.maxRounds})`,
          )
        }
        await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
      } catch (err) {
        if (
          err instanceof ApiError &&
          ['STRUCTURE_CHECK_FAILED', 'PYTHON_UNAVAILABLE', 'PLAN_GRAPH_INVALID'].includes(err.code)
        ) {
          setDocGateAlertByKey((prev) => ({
            ...prev,
            [busyKey]: {
              code: err.code,
              message: err.message,
              docPath,
              sha256: '',
            },
          }))
        }
        pushToast(
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '运行冷评测失败',
        )
      } finally {
        setEvalBusyByKey((prev) => {
          const next = { ...prev }
          delete next[busyKey]
          return next
        })
      }
    },
    [activeRepo, api, canUseMvp1, evalBusyByKey, fetchInitiativeDetail, loadRepoData, pushToast],
  )

  const approveInitiativeGate = useCallback(
    async (
      initiativeId: string,
      gateId: string,
      opts: { revisionId?: string; planBundleSha256?: string; note?: string } = {},
    ) => {
      if (!activeRepo || !canUseMvp1) {
        pushToast('当前宿主不支持 MVP-1 GATE 审批')
        return
      }
      const rk = activeRepo.repoKey
      const busyKey = `${rk}::${initiativeId}::${gateId}`
      if (gateBusyByKey[busyKey]) return
      setGateBusyByKey((prev) => ({ ...prev, [busyKey]: true }))
      try {
        const res = await api.approveInitiativeGate(rk, initiativeId, {
          repository: activeRepo.repository,
          id: createStableId('gate'),
          gateId,
          ...(opts.revisionId ? { revisionId: opts.revisionId } : {}),
          ...(opts.planBundleSha256 ? { planBundleSha256: opts.planBundleSha256 } : {}),
          ...(opts.note?.trim() ? { note: opts.note.trim() } : {}),
        })
        if (res.completed) {
          pushToast(`已批准 ${gateId} · 全部交付单元已完成，主题自动推进至 completed`)
        } else if (res.unlockedDeliverables.length > 0) {
          const unlocked = res.unlockedDeliverables.map((u) => u.deliverableId).join(', ')
          pushToast(`已批准 ${gateId} · 自动解锁下游 ${unlocked}`)
        } else {
          pushToast(`已批准 ${gateId}`)
        }
        await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : `批准 ${gateId} 失败`,
        )
      } finally {
        setGateBusyByKey((prev) => {
          const next = { ...prev }
          delete next[busyKey]
          return next
        })
      }
    },
    [activeRepo, api, canUseMvp1, fetchInitiativeDetail, gateBusyByKey, loadRepoData, pushToast],
  )

  const openRecoveryModal = useCallback(
    (opts: {
      initiativeId: string
      slug: string
      deliverable: InitiativeDeliverable
      baseDrift?: BaseDriftResult | null
      upstreamOptions?: string[]
      preSpawn?: boolean
      spawnReturnContext?: {
        initiativeTitle: string
        approvalId: string
        docSha256: string
      } | null
    }) => {
      if (!activeRepo || !canUseMvp1) {
        pushToast('当前宿主不支持 MVP-1 交付恢复命令')
        return
      }
      const detail = repoData[activeRepo.repoKey]?.initiativeDetails[opts.initiativeId]
      const isPersisted = Boolean(
        detail?.deliverables?.some(
          (d) =>
            d.deliverableId === opts.deliverable.deliverableId &&
            (!opts.deliverable.revisionId || d.revisionId === opts.deliverable.revisionId) &&
            (!opts.deliverable.planBundleSha256 ||
              d.planBundleSha256 === opts.deliverable.planBundleSha256),
        ),
      )
      const isPreSpawn = opts.preSpawn !== undefined ? opts.preSpawn && !isPersisted : !isPersisted
      setRecoveryModal({
        open: true,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        initiativeId: opts.initiativeId,
        slug: opts.slug,
        deliverable: opts.deliverable,
        baseDrift: opts.baseDrift ?? null,
        upstreamOptions: opts.upstreamOptions ?? opts.deliverable.dependsOn ?? [],
        idempotencyId: createStableId(isPreSpawn ? 'waive' : 'rec'),
        error: null,
        preSpawn: isPreSpawn,
        spawnReturnContext: isPreSpawn ? (opts.spawnReturnContext ?? null) : null,
      })
    },
    [activeRepo, canUseMvp1, pushToast, repoData],
  )

  const closeRecoveryModal = useCallback(() => {
    setRecoveryModal((prev) => (prev.submitting ? prev : { ...prev, open: false, error: null }))
  }, [])

  const submitDeliverableRecovery = useCallback(
    async (input: {
      action: DeliverableRecoveryAction
      upstreamDeliverableId?: string
      reason?: string
    }) => {
      if (!recoveryModal.open || recoveryModal.submitting || !recoveryModal.deliverable) return
      const needsReason = input.action === 'waive_dependency' || input.action === 'waive_base_drift'
      const trimmedReason = input.reason?.trim() ?? ''
      if (needsReason && !trimmedReason) {
        setRecoveryModal((prev) => ({
          ...prev,
          error: '该恢复操作须填写明确人工裁决理由以便审计留痕',
        }))
        return
      }

      const reopenSpawnAfterPreSpawn = (
        detail: InitiativeDetailResponse | null,
        preview: InitiativePlanPreviewResponse | null,
      ) => {
        const ctx = recoveryModal.spawnReturnContext
        if (!ctx) return
        const built = buildSpawnDrafts({ detail, preview })
        setSpawnModal({
          open: true,
          loadingPreview: false,
          submitting: false,
          repoKey: recoveryModal.repoKey,
          repository: recoveryModal.repository,
          initiativeId: recoveryModal.initiativeId,
          initiativeTitle: ctx.initiativeTitle,
          slug: recoveryModal.slug,
          approvalId: ctx.approvalId,
          docSha256: ctx.docSha256,
          idempotencyId: createStableId('spawn'),
          isDeliverableMode: built.isDeliverableMode,
          deliverables: built.deliverables,
          gates: built.gates,
          wave1DeliverableIds: built.wave1DeliverableIds,
          worktreePreflight: built.worktreePreflight,
          plannedBaseCommit: built.plannedBaseCommit,
          planGraphIssues: built.planGraphIssues,
          tasks: built.tasks,
          error: null,
          errorCode: null,
        })
      }

      // Pre-spawn preview conflict (not yet persisted in host_initiative_deliverables):
      // never call /deliverable-recover on a synthetic deliverable!
      if (recoveryModal.preSpawn) {
        const delId = recoveryModal.deliverable.deliverableId
        if (input.action === 'reopen_design') {
          setRecoveryModal((prev) => ({
            ...prev,
            open: false,
            submitting: false,
            error: null,
            preSpawn: false,
            spawnReturnContext: null,
          }))
          setActiveTab('doc')
          setInspectorOpen(true)
          targetInitiativeInComposer(recoveryModal.initiativeId)
          if (typeof window !== 'undefined') {
            window.setTimeout(() => {
              const el = document.querySelector<HTMLTextAreaElement>(
                '[data-testid="composer-input"]',
              )
              el?.focus()
            }, 0)
          }
          pushToast(
            `已切换主输入框直发至主题，请说明基线变更交由 Design 重新评估 (${delId})`,
          )
          return
        }

        if (input.action === 'retry_unlock') {
          setRecoveryModal((prev) => ({ ...prev, submitting: true, error: null }))
          try {
            const [updatedDetail, refreshedPreview] = await Promise.all([
              fetchInitiativeDetail(recoveryModal.repoKey, recoveryModal.initiativeId),
              previewInitiativePlan(recoveryModal.repoKey, recoveryModal.initiativeId),
            ])
            setRecoveryModal((prev) => ({
              ...prev,
              open: false,
              submitting: false,
              error: null,
              preSpawn: false,
              spawnReturnContext: null,
            }))
            reopenSpawnAfterPreSpawn(updatedDetail, refreshedPreview)
            pushToast(`已重新执行计划预检与远端基线检测 (${delId})`)
          } catch (err) {
            const msg =
              err instanceof ApiError
                ? `${err.code}: ${err.message}`
                : err instanceof Error
                  ? err.message
                  : '重新预检失败'
            setRecoveryModal((prev) => ({ ...prev, submitting: false, error: msg }))
          }
          return
        }

        if (input.action === 'waive_base_drift') {
          setRecoveryModal((prev) => ({ ...prev, submitting: true, error: null }))
          try {
            const actualBaseCommit = recoveryModal.baseDrift?.actualBaseCommit?.trim() || ''
            const waiverTarget = actualBaseCommit ? `${delId}:${actualBaseCommit}` : delId
            await api.waiveInitiative(recoveryModal.repoKey, recoveryModal.initiativeId, {
              repository: recoveryModal.repository,
              id: recoveryModal.idempotencyId,
              kind: 'base_drift',
              target: waiverTarget,
              reason: trimmedReason,
            })
            const [updatedDetail, refreshedPreview] = await Promise.all([
              fetchInitiativeDetail(recoveryModal.repoKey, recoveryModal.initiativeId),
              previewInitiativePlan(recoveryModal.repoKey, recoveryModal.initiativeId),
            ])
            const targetRepo = reposRef.current.find((r) => r.repoKey === recoveryModal.repoKey)
            if (targetRepo) await loadRepoData(targetRepo)
            setRecoveryModal((prev) => ({
              ...prev,
              open: false,
              submitting: false,
              error: null,
              preSpawn: false,
              spawnReturnContext: null,
            }))
            reopenSpawnAfterPreSpawn(updatedDetail, refreshedPreview)
            pushToast(`已记录基线冲突豁免 (${waiverTarget})，已刷新预检，可继续派单`)
          } catch (err) {
            const msg =
              err instanceof ApiError
                ? `${err.code}: ${err.message}`
                : err instanceof Error
                  ? err.message
                  : '记录基线冲突豁免失败'
            setRecoveryModal((prev) => ({ ...prev, submitting: false, error: msg }))
          }
          return
        }

        setRecoveryModal((prev) => ({
          ...prev,
          error: `首次派单前不支持 ${input.action} 恢复动作，请先完成基线豁免、重新预检或回退 Design。`,
        }))
        return
      }

      setRecoveryModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.recoverDeliverable(
          recoveryModal.repoKey,
          recoveryModal.initiativeId,
          {
            repository: recoveryModal.repository,
            id: recoveryModal.idempotencyId,
            deliverableId: recoveryModal.deliverable.deliverableId,
            action: input.action,
            ...(input.upstreamDeliverableId
              ? { upstreamDeliverableId: input.upstreamDeliverableId }
              : {}),
            ...(trimmedReason ? { reason: trimmedReason } : {}),
            ...(recoveryModal.deliverable.revisionId
              ? { revisionId: recoveryModal.deliverable.revisionId }
              : {}),
          },
        )
        setRecoveryModal((prev) => ({
          ...prev,
          open: false,
          submitting: false,
          error: null,
          preSpawn: false,
          spawnReturnContext: null,
        }))
        pushToast(
          res.note ||
            `已执行恢复操作 ${input.action} (${recoveryModal.deliverable.deliverableId})`,
        )
        await fetchInitiativeDetail(recoveryModal.repoKey, recoveryModal.initiativeId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === recoveryModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '执行恢复操作失败'
        setRecoveryModal((prev) => ({ ...prev, submitting: false, error: msg }))
      }
    },
    [api, fetchInitiativeDetail, loadRepoData, previewInitiativePlan, pushToast, recoveryModal],
  )

  const archiveInitiative = useCallback(
    async (initiativeId: string) => {
      if (!activeRepo || !canUseInitiatives) return
      const rk = activeRepo.repoKey
      try {
        await api.archiveInitiative(rk, initiativeId, activeRepo.repository)
        setInitiativeTarget((prev) =>
          prev && prev.repoKey === rk && prev.initiativeId === initiativeId ? null : prev,
        )
        pushToast('已归档主题（运行中的编码工单不受影响）')
        await fetchInitiativeDetail(rk, initiativeId)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '归档主题失败')
      }
    },
    [activeRepo, api, canUseInitiatives, fetchInitiativeDetail, loadRepoData, pushToast],
  )

  // ================= MVP-2 REVISION, SUPERSEDE, INTEGRATION BRANCH & VERIFIER =================

  const openCreateRevisionModal = useCallback(
    (opts: {
      initiativeId: string
      slug: string
      activeRevisionId?: string | null
      defaultDraftStage?: RevisionDraftStage
      defaultReason?: string
    }) => {
      if (!activeRepo || !canUseMvp2) {
        pushToast('当前宿主不支持 MVP-2 设计修订命令 (capabilities.mvp2 = false)')
        return
      }
      setRevisionModal({
        open: true,
        mode: 'create',
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        initiativeId: opts.initiativeId,
        slug: opts.slug,
        activeRevisionId: opts.activeRevisionId ?? 'rev-1',
        draftRevisionId: null,
        defaultDraftStage: opts.defaultDraftStage ?? 'spec',
        defaultReason: opts.defaultReason ?? '',
        idempotencyId: createStableId('rev-create'),
        error: null,
      })
    },
    [activeRepo, canUseMvp2, pushToast],
  )

  const openCancelRevisionModal = useCallback(
    (opts: {
      initiativeId: string
      slug: string
      draftRevisionId: string
      activeRevisionId?: string | null
    }) => {
      if (!activeRepo || !canUseMvp2) {
        pushToast('当前宿主不支持 MVP-2 取消修订命令 (capabilities.mvp2 = false)')
        return
      }
      setRevisionModal({
        open: true,
        mode: 'cancel',
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        initiativeId: opts.initiativeId,
        slug: opts.slug,
        activeRevisionId: opts.activeRevisionId ?? 'rev-1',
        draftRevisionId: opts.draftRevisionId,
        defaultDraftStage: 'spec',
        defaultReason: '',
        idempotencyId: createStableId('rev-cancel'),
        error: null,
      })
    },
    [activeRepo, canUseMvp2, pushToast],
  )

  const closeRevisionModal = useCallback(() => {
    setRevisionModal((prev) => (prev.submitting ? prev : { ...prev, open: false, error: null }))
  }, [])

  const submitRevisionAction = useCallback(
    async (input: { draftStage?: RevisionDraftStage; reason?: string }) => {
      if (!revisionModal.open || revisionModal.submitting) return
      setRevisionModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        if (revisionModal.mode === 'create') {
          const res = await api.createInitiativeRevision(
            revisionModal.repoKey,
            revisionModal.initiativeId,
            {
              repository: revisionModal.repository,
              id: revisionModal.idempotencyId,
              draftStage: input.draftStage ?? revisionModal.defaultDraftStage,
              ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
            },
          )
          setRevisionModal((prev) => ({ ...prev, open: false, submitting: false, error: null }))
          pushToast(
            `已发起修订草稿 ${res.revision.revisionId}（旧版 ${res.frozenRevision.revisionId} 待解锁项已冻结）`,
          )
          await fetchInitiativeDetail(revisionModal.repoKey, revisionModal.initiativeId)
          const targetRepo = reposRef.current.find((r) => r.repoKey === revisionModal.repoKey)
          if (targetRepo) await loadRepoData(targetRepo)
        } else {
          const res = await api.cancelInitiativeRevision(
            revisionModal.repoKey,
            revisionModal.initiativeId,
            {
              repository: revisionModal.repository,
              id: revisionModal.idempotencyId,
              ...(revisionModal.draftRevisionId
                ? { revisionId: revisionModal.draftRevisionId }
                : {}),
              ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
            },
          )
          setRevisionModal((prev) => ({ ...prev, open: false, submitting: false, error: null }))
          const unlockedMsg =
            res.unlockedDeliverables.length > 0
              ? ` · 已解锁 ${res.unlockedDeliverables.map((u) => u.deliverableId).join(', ')}`
              : ''
          pushToast(
            `已取消草稿 ${res.cancelledRevision.revisionId} 并原子还原 ${res.restoredRevision.revisionId}（还原 ${res.restoredFiles.length} 文件 / 清理 ${res.removedFiles.length} 文件）${unlockedMsg}`,
          )
          await fetchInitiativeDetail(revisionModal.repoKey, revisionModal.initiativeId)
          const targetRepo = reposRef.current.find((r) => r.repoKey === revisionModal.repoKey)
          if (targetRepo) await loadRepoData(targetRepo)
        }
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '修订操作失败'
        setRevisionModal((prev) => ({ ...prev, submitting: false, error: msg }))
      }
    },
    [api, fetchInitiativeDetail, loadRepoData, pushToast, revisionModal],
  )

  const openSupersedeModal = useCallback(
    (opts: {
      initiativeId: string
      slug: string
      ticketId: string
      ticketTitle?: string
      deliverableId?: string | null
      oldRevisionId?: string | null
      targetRevisionId: string
    }) => {
      if (!activeRepo || !canUseMvp2) {
        pushToast('当前宿主不支持 MVP-2 显式替换旧单命令 (capabilities.mvp2 = false)')
        return
      }
      setSupersedeModal({
        open: true,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        initiativeId: opts.initiativeId,
        slug: opts.slug,
        ticketId: opts.ticketId,
        ticketTitle: opts.ticketTitle ?? opts.ticketId,
        deliverableId: opts.deliverableId ?? null,
        oldRevisionId: opts.oldRevisionId ?? null,
        targetRevisionId: opts.targetRevisionId,
        idempotencyId: createStableId('sup'),
        error: null,
      })
    },
    [activeRepo, canUseMvp2, pushToast],
  )

  const closeSupersedeModal = useCallback(() => {
    setSupersedeModal((prev) => (prev.submitting ? prev : { ...prev, open: false, error: null }))
  }, [])

  const confirmSupersedeTicket = useCallback(
    async (input: { reason: string; includePriorPatch: boolean }) => {
      if (!supersedeModal.open || supersedeModal.submitting) return
      const trimmedReason = input.reason.trim()
      if (!trimmedReason) {
        setSupersedeModal((prev) => ({ ...prev, error: '请填写明确的替换理由（必填，用于审计留痕）' }))
        return
      }
      setSupersedeModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.supersedeInitiativeTicket(
          supersedeModal.repoKey,
          supersedeModal.initiativeId,
          supersedeModal.ticketId,
          {
            repository: supersedeModal.repository,
            id: supersedeModal.idempotencyId,
            reason: trimmedReason,
            targetRevisionId: supersedeModal.targetRevisionId,
            includePriorPatch: input.includePriorPatch,
          },
        )
        setSupersedeModal((prev) => ({ ...prev, open: false, submitting: false, error: null }))
        pushToast(
          `已按 stop 语义终止 ${res.oldTicketId} 并创建新单 ${res.newTicketId} (${res.targetRevisionId}) · 远端 PR 已保留待人工关闭`,
        )
        await fetchInitiativeDetail(supersedeModal.repoKey, supersedeModal.initiativeId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === supersedeModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '替换工单失败'
        setSupersedeModal((prev) => ({ ...prev, submitting: false, error: msg }))
      }
    },
    [api, fetchInitiativeDetail, loadRepoData, pushToast, supersedeModal],
  )

  const openIntegrationBranchModal = useCallback(
    (opts: {
      initiativeId: string
      slug: string
      currentBranch?: string | null
      currentMode?: IntegrationBranchMode
    }) => {
      if (!activeRepo || !canUseMvp2) {
        pushToast('当前宿主不支持 MVP-2 远端集成分支命令 (capabilities.mvp2 = false)')
        return
      }
      const remoteWrites = Boolean(activeData.workbench?.remoteWrites ?? activeRepo.remoteWrites)
      const githubAccount = activeData.workbench?.githubAccount ?? activeRepo.githubAccount ?? null
      setIntegrationBranchModal({
        open: true,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        initiativeId: opts.initiativeId,
        slug: opts.slug,
        githubAccount,
        remoteWrites,
        currentBranch: opts.currentBranch ?? null,
        currentMode: opts.currentMode ?? 'none',
        idempotencyId: createStableId('ib'),
        error: null,
      })
    },
    [activeData.workbench?.githubAccount, activeData.workbench?.remoteWrites, activeRepo, canUseMvp2, pushToast],
  )

  const closeIntegrationBranchModal = useCallback(() => {
    setIntegrationBranchModal((prev) =>
      prev.submitting ? prev : { ...prev, open: false, error: null },
    )
  }, [])

  const confirmIntegrationBranch = useCallback(
    async (input: {
      action: 'create' | 'attach' | 'disable'
      branch?: string
      baseCommit?: string
    }) => {
      if (!integrationBranchModal.open || integrationBranchModal.submitting) return
      if (input.action === 'create' && !integrationBranchModal.remoteWrites) {
        setIntegrationBranchModal((prev) => ({
          ...prev,
          error: 'GRANT_REQUIRED: 当前仓库未开启有效远端写入授权 (grant)，禁止创建远端集成分支',
        }))
        return
      }
      const branchName = input.branch?.trim() || ''
      if ((input.action === 'create' || input.action === 'attach') && !branchName) {
        setIntegrationBranchModal((prev) => ({ ...prev, error: '请填写目标集成分支名称' }))
        return
      }
      if (
        (input.action === 'create' || input.action === 'attach') &&
        !integrationBranchModal.githubAccount
      ) {
        setIntegrationBranchModal((prev) => ({
          ...prev,
          error: 'GITHUB_NOT_CONFIGURED: 当前仓库尚未配置专用 GitHub 账号，无法执行远端集成分支确认',
        }))
        return
      }

      setIntegrationBranchModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.configureIntegrationBranch(
          integrationBranchModal.repoKey,
          integrationBranchModal.initiativeId,
          {
            repository: integrationBranchModal.repository,
            id: integrationBranchModal.idempotencyId,
            action: input.action,
            ...(input.action !== 'disable' ? { branch: branchName } : {}),
            ...(input.action === 'create' && input.baseCommit?.trim()
              ? { baseCommit: input.baseCommit.trim() }
              : {}),
            ...(input.action !== 'disable'
              ? {
                  confirm: {
                    repository: integrationBranchModal.repository,
                    account: integrationBranchModal.githubAccount!,
                    branch: branchName,
                  },
                }
              : {}),
          },
        )
        setIntegrationBranchModal((prev) => ({
          ...prev,
          open: false,
          submitting: false,
          error: null,
        }))
        if (res.action === 'disable') {
          pushToast('已停用远端集成分支模式（后续子工单将直接向默认分支提 PR）')
        } else {
          pushToast(
            `${res.action === 'create' ? '已创建远端集成分支' : '已绑定远端集成分支'} ${res.integrationBranch} (${res.repository} · ${res.account ?? '—'})`,
          )
        }
        await fetchInitiativeDetail(integrationBranchModal.repoKey, integrationBranchModal.initiativeId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === integrationBranchModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '配置集成分支失败'
        setIntegrationBranchModal((prev) => ({ ...prev, submitting: false, error: msg }))
      }
    },
    [api, fetchInitiativeDetail, integrationBranchModal, loadRepoData, pushToast],
  )

  const triggerTicketVerify = useCallback(
    async (ticketId: string) => {
      if (!activeRepo || !canUseMvp2) {
        pushToast('当前宿主不支持 MVP-2 两段式 Verifier (capabilities.mvp2 = false)')
        return
      }
      const rk = activeRepo.repoKey
      if (verifyBusyByTicket[ticketId]) return
      setVerifyBusyByTicket((prev) => ({ ...prev, [ticketId]: true }))
      try {
        const res = await api.runTicketVerify(rk, ticketId, {
          repository: activeRepo.repository,
          id: createStableId('vfy'),
          action: 'run',
        })
        pushToast(`已入队两段式独立验证 ${ticketId} (runId: ${res.runId} · ${res.status})`)
        await fetchTicketVerifyStatus(rk, ticketId)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '触发独立验证失败',
        )
      } finally {
        setVerifyBusyByTicket((prev) => {
          const next = { ...prev }
          delete next[ticketId]
          return next
        })
      }
    },
    [activeRepo, api, canUseMvp2, fetchTicketVerifyStatus, loadRepoData, pushToast, verifyBusyByTicket],
  )

  const openVerifyWaiverModal = useCallback(
    (opts: {
      ticketId: string
      commit?: string | null
      tree?: string | null
      bundleSha256?: string | null
    }) => {
      if (!activeRepo || !canUseMvp2) {
        pushToast('当前宿主不支持 MVP-2 豁免验证命令 (capabilities.mvp2 = false)')
        return
      }
      setVerifyWaiverModal({
        open: true,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        ticketId: opts.ticketId,
        commit: opts.commit ?? null,
        tree: opts.tree ?? null,
        bundleSha256: opts.bundleSha256 ?? null,
        idempotencyId: createStableId('vwaive'),
        error: null,
      })
    },
    [activeRepo, canUseMvp2, pushToast],
  )

  const closeVerifyWaiverModal = useCallback(() => {
    setVerifyWaiverModal((prev) => (prev.submitting ? prev : { ...prev, open: false, error: null }))
  }, [])

  const confirmWaiveTicketVerify = useCallback(
    async (reason: string) => {
      if (!verifyWaiverModal.open || verifyWaiverModal.submitting) return
      const trimmed = reason.trim()
      if (!trimmed) {
        setVerifyWaiverModal((prev) => ({ ...prev, error: '请填写人工豁免验证理由（必填，用于审计留痕）' }))
        return
      }
      setVerifyWaiverModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.waiveTicketVerify(
          verifyWaiverModal.repoKey,
          verifyWaiverModal.ticketId,
          {
            repository: verifyWaiverModal.repository,
            id: verifyWaiverModal.idempotencyId,
            action: 'waive',
            reason: trimmed,
            ...(verifyWaiverModal.commit ? { commit: verifyWaiverModal.commit } : {}),
            ...(verifyWaiverModal.tree ? { tree: verifyWaiverModal.tree } : {}),
            ...(verifyWaiverModal.bundleSha256
              ? { bundleSha256: verifyWaiverModal.bundleSha256 }
              : {}),
          },
        )
        setVerifyWaiverModal((prev) => ({ ...prev, open: false, submitting: false, error: null }))
        pushToast(`已显式豁免 ${res.ticketId} 两段式验证 (waiver: ${res.waiverId})`)
        await fetchTicketVerifyStatus(verifyWaiverModal.repoKey, verifyWaiverModal.ticketId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === verifyWaiverModal.repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : '豁免验证失败'
        setVerifyWaiverModal((prev) => ({ ...prev, submitting: false, error: msg }))
      }
    },
    [api, fetchTicketVerifyStatus, loadRepoData, pushToast, verifyWaiverModal],
  )

  const loadTrace = useCallback(
    async (query: { trigger?: string; ticket?: string; initiative?: string }): Promise<TraceResponse | null> => {
      if (!activeRepo) return null
      const rk = activeRepo.repoKey
      const cacheKey = query.ticket
        ? `ticket:${query.ticket}`
        : query.initiative
          ? `init:${query.initiative}`
          : `trig:${query.trigger ?? ''}`
      try {
        const res = await api.trace(rk, query)
        setRepoData((prev) => {
          const cur = prev[rk] ?? emptyRepoData()
          return {
            ...prev,
            [rk]: {
              ...cur,
              traceByKey: {
                ...cur.traceByKey,
                [cacheKey]: res,
              },
            },
          }
        })
        return res
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '读取追溯信息失败')
        return null
      }
    },
    [activeRepo, api, pushToast],
  )

  const getStagedComments = useCallback(
    (repoKey: string, ticketId: string): StagedReviewComment[] => {
      const dk = `${repoKey}::${ticketId}`
      return reviewDraftsByKey[dk] ?? loadReviewDrafts(repoKey, ticketId)
    },
    [reviewDraftsByKey],
  )

  const addStagedComment = useCallback(
    (repoKey: string, ticketId: string, comment: Omit<StagedReviewComment, 'id'>) => {
      const dk = `${repoKey}::${ticketId}`
      setReviewDraftsByKey((prev) => {
        const existing = prev[dk] ?? loadReviewDrafts(repoKey, ticketId)
        const nextList: StagedReviewComment[] = [
          ...existing,
          { ...comment, id: createStableId('cmt') },
        ]
        saveReviewDrafts(repoKey, ticketId, nextList)
        return { ...prev, [dk]: nextList }
      })
      pushToast('批注已暂存（零模型调用）')
    },
    [pushToast],
  )

  const updateStagedComment = useCallback(
    (repoKey: string, ticketId: string, commentId: string, newText: string) => {
      const dk = `${repoKey}::${ticketId}`
      setReviewDraftsByKey((prev) => {
        const existing = prev[dk] ?? loadReviewDrafts(repoKey, ticketId)
        const nextList = existing.map((c) =>
          c.id === commentId ? { ...c, comment: newText } : c,
        )
        saveReviewDrafts(repoKey, ticketId, nextList)
        return { ...prev, [dk]: nextList }
      })
      pushToast('批注草稿已更新（零写请求）')
    },
    [pushToast],
  )

  const deleteStagedComment = useCallback(
    (repoKey: string, ticketId: string, commentId: string) => {
      const dk = `${repoKey}::${ticketId}`
      setReviewDraftsByKey((prev) => {
        const existing = prev[dk] ?? loadReviewDrafts(repoKey, ticketId)
        const nextList = existing.filter((c) => c.id !== commentId)
        saveReviewDrafts(repoKey, ticketId, nextList)
        return { ...prev, [dk]: nextList }
      })
    },
    [],
  )

  const executeReviewSubmit = useCallback(
    async (
      repoKey: string,
      repository: string,
      ticketId: string,
      comments: StagedReviewComment[],
      baseTree: string,
      strategy: ReviewStrategy,
      stableId?: string,
    ) => {
      const dk = `${repoKey}::${ticketId}`
      const idempotencyId = stableId ?? createStableId('rev')
      setReviewBusyByKey((prev) => ({
        ...prev,
        [dk]: { idempotencyId, startedAt: Date.now() },
      }))

      try {
        const res = await api.submitReview(repoKey, ticketId, {
          repository,
          id: idempotencyId,
          baseTree,
          strategy,
          comments: comments.map((c) => ({
            path: c.path,
            startLine: c.startLine,
            endLine: c.endLine,
            ...(c.excerpt ? { excerpt: c.excerpt } : {}),
            comment: c.comment,
          })),
        })

        if (res.kind === 'conflict') {
          setConflictModal({
            open: true,
            kind: 'base-tree-conflict',
            repoKey,
            repository,
            ticketId,
            conflict: res.conflict,
            pendingComments: comments,
            requestedBaseTree: baseTree,
          })
          return
        }

        saveReviewDrafts(repoKey, ticketId, [])
        setReviewDraftsByKey((prev) => ({ ...prev, [dk]: [] }))
        setConflictModal((prev) => (prev.open ? { ...prev, open: false } : prev))

        if (res.receipt.status === 'paused') {
          pushToast(`已保存 ${res.receipt.count} 条批注，工单 ${ticketId} 维持暂停状态`)
        } else {
          pushToast(`已提交 ${res.receipt.count} 条批注，Worker 已接收修改`)
        }

        await fetchTicketChanges(repoKey, ticketId)
        const targetRepo = reposRef.current.find((r) => r.repoKey === repoKey)
        if (targetRepo) await loadRepoData(targetRepo)
      } catch (err) {
        const msg = err instanceof Error ? err.message : '提交批注失败'
        pushToast(msg)
      } finally {
        setReviewBusyByKey((prev) => {
          const next = { ...prev }
          delete next[dk]
          return next
        })
      }
    },
    [api, fetchTicketChanges, loadRepoData, pushToast],
  )

  const submitStagedReview = useCallback(async () => {
    if (!activeRepo || !activeTicket || !activeChanges) return
    if (activeRepo.legacy || !activeRepo.capabilities.review) {
      pushToast('当前仓库处于兼容模式，不支持批量 Diff 审阅')
      return
    }
    const comments = getStagedComments(activeRepo.repoKey, activeTicket.id)
    if (comments.length === 0) return

    const baseTree = activeChanges.baseTree
    if (!baseTree) {
      pushToast('当前工作区无有效 baseTree，无法提交审阅')
      return
    }

    const isManuallyPaused =
      activeTicket.status === 'paused' ||
      (Boolean(activeTicket.pauseCause) && activeTicket.pauseCause !== 'attention')

    if (isManuallyPaused) {
      setConflictModal({
        open: true,
        kind: 'paused-protect',
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        ticketId: activeTicket.id,
        pendingComments: comments,
        requestedBaseTree: baseTree,
      })
      return
    }

    await executeReviewSubmit(
      activeRepo.repoKey,
      activeRepo.repository,
      activeTicket.id,
      comments,
      baseTree,
      'strict',
    )
  }, [activeChanges, activeRepo, activeTicket, executeReviewSubmit, getStagedComments, pushToast])

  const confirmPausedReviewSubmit = useCallback(async () => {
    if (!conflictModal.open || conflictModal.kind !== 'paused-protect') return
    const { repoKey, repository, ticketId, pendingComments, requestedBaseTree } = conflictModal
    if (!requestedBaseTree) return
    await executeReviewSubmit(
      repoKey,
      repository,
      ticketId,
      pendingComments,
      requestedBaseTree,
      'strict',
    )
  }, [conflictModal, executeReviewSubmit])

  const refreshAfterConflict = useCallback(async () => {
    if (!conflictModal.open) return
    const { repoKey, ticketId } = conflictModal
    setConflictModal((prev) => ({ ...prev, open: false }))
    await fetchTicketChanges(repoKey, ticketId)
    pushToast('已刷新最新 Diff，批注草稿已保留')
  }, [conflictModal, fetchTicketChanges, pushToast])

  const forceSubmitAfterConflict = useCallback(async () => {
    if (!conflictModal.open || conflictModal.kind !== 'base-tree-conflict') return
    const { repoKey, repository, ticketId, pendingComments, requestedBaseTree } = conflictModal
    const baseTree = requestedBaseTree ?? conflictModal.conflict?.requestedBaseTree
    if (!baseTree) return
    await executeReviewSubmit(
      repoKey,
      repository,
      ticketId,
      pendingComments,
      baseTree,
      'force-with-context',
    )
  }, [conflictModal, executeReviewSubmit])

  const closeConflictModal = useCallback(() => {
    setConflictModal((prev) => ({ ...prev, open: false }))
  }, [])

  const openGrantFlow = useCallback(async () => {
    if (!activeRepo) return
    if (activeRepo.state !== 'connected' && activeRepo.state !== 'legacy') return

    if (activeRepo.remoteWrites) {
      setGrantModal({
        open: true,
        mode: 'revoke',
        checking: false,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        githubAccount: activeRepo.githubAccount,
        checkResult: null,
        error: null,
      })
      return
    }

    if (activeRepo.legacy || !activeRepo.capabilities.grantCheck) {
      setGrantModal({
        open: true,
        mode: 'grant',
        checking: false,
        submitting: false,
        repoKey: activeRepo.repoKey,
        repository: activeRepo.repository,
        githubAccount: activeRepo.githubAccount,
        checkResult: null,
        error: '当前仓库处于兼容模式 (legacy)，不支持 grant-check 前置核验，无法在此开启授权。',
      })
      return
    }

    setGrantModal({
      open: true,
      mode: 'grant',
      checking: true,
      submitting: false,
      repoKey: activeRepo.repoKey,
      repository: activeRepo.repository,
      githubAccount: activeRepo.githubAccount,
      checkResult: null,
      error: null,
    })

    try {
      const check = await api.grantCheck(activeRepo.repoKey, activeRepo.repository)
      setGrantModal((prev) =>
        prev.open && prev.repoKey === activeRepo.repoKey
          ? {
              ...prev,
              checking: false,
              githubAccount: check.githubAccount ?? prev.githubAccount,
              checkResult: check,
              error:
                check.verified && check.canPush
                  ? null
                  : check.reason || '专用 GitHub 账号身份或推送权限核验未通过',
            }
          : prev,
      )
    } catch (err) {
      setGrantModal((prev) =>
        prev.open && prev.repoKey === activeRepo.repoKey
          ? {
              ...prev,
              checking: false,
              error: err instanceof Error ? err.message : 'grant-check 核验失败',
            }
          : prev,
      )
    }
  }, [activeRepo, api])

  const closeGrantModal = useCallback(() => {
    setGrantModal((prev) => ({ ...prev, open: false }))
  }, [])

  const confirmGrantAction = useCallback(async () => {
    if (!grantModal.open) return
    if (grantModal.mode === 'grant') {
      if (grantModal.checking || !grantModal.checkResult?.verified || !grantModal.checkResult?.canPush) {
        return
      }
      setGrantModal((prev) => ({ ...prev, submitting: true }))
      try {
        await api.grant(grantModal.repoKey, grantModal.repository, grantModal.repository)
        setRepos((prev) =>
          prev.map((r) => (r.repoKey === grantModal.repoKey ? { ...r, remoteWrites: true } : r)),
        )
        setGrantModal((prev) => ({ ...prev, open: false, submitting: false }))
        pushToast(`已开启 ${grantModal.repository} 远端写入授权`)
        const target = reposRef.current.find((r) => r.repoKey === grantModal.repoKey)
        if (target) await loadRepoData(target)
      } catch (err) {
        setGrantModal((prev) => ({
          ...prev,
          submitting: false,
          error: err instanceof Error ? err.message : '授权失败',
        }))
      }
    } else {
      setGrantModal((prev) => ({ ...prev, submitting: true }))
      try {
        await api.revoke(grantModal.repoKey, grantModal.repository)
        setRepos((prev) =>
          prev.map((r) => (r.repoKey === grantModal.repoKey ? { ...r, remoteWrites: false } : r)),
        )
        setGrantModal((prev) => ({ ...prev, open: false, submitting: false }))
        pushToast(`已撤销 ${grantModal.repository} 远端写入授权`)
        const target = reposRef.current.find((r) => r.repoKey === grantModal.repoKey)
        if (target) await loadRepoData(target)
      } catch (err) {
        setGrantModal((prev) => ({
          ...prev,
          submitting: false,
          error: err instanceof Error ? err.message : '撤销失败',
        }))
      }
    }
  }, [api, grantModal, loadRepoData, pushToast])

  const pauseTicket = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      try {
        await api.pauseTicket(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast(`已暂停 ${ticketId}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '暂停失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const resumeTicket = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      try {
        await api.resumeTicket(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast(`已恢复 ${ticketId}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '恢复失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const retryTicket = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      if (activeRepo.legacy || !activeRepo.capabilities.retry) {
        pushToast('当前仓库处于兼容模式，不支持重试')
        return
      }
      try {
        await api.retryTicket(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast(`已触发 ${ticketId} 重试`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '重试失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const clearExcerpts = useCallback(
    async (ticketId: string) => {
      if (!activeRepo) return
      try {
        await api.clearExcerpts(activeRepo.repoKey, ticketId, activeRepo.repository)
        pushToast('已清理失败测试片段')
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '清理失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const trackPr = useCallback(
    async (ticketId: string, prNumber: number) => {
      if (!activeRepo) return
      try {
        await api.trackPr(activeRepo.repoKey, ticketId, activeRepo.repository, prNumber)
        pushToast(`已关联 PR #${prNumber}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '关联 PR 失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const setRoleModel = useCallback(
    async (role: Role, model: string) => {
      if (!activeRepo) return
      try {
        const res = await api.setRoleModel(activeRepo.repoKey, activeRepo.repository, role, model)
        pushToast(`后续新建 ${role} 会话将使用 ${res.newSessionModel}`)
        await loadRepoData(activeRepo)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '切换模型失败')
      }
    },
    [activeRepo, api, loadRepoData, pushToast],
  )

  const loadActivityDetail = useCallback(
    async (seq: number): Promise<ActivityDetailEntry | null> => {
      if (!activeRepo || activeRepo.legacy || !activeRepo.capabilities.activity) return null
      const rk = activeRepo.repoKey
      const cached = repoData[rk]?.activityDetails[seq]
      if (cached) return cached
      try {
        const res = await api.getActivityDetail(rk, seq)
        if (res.entry) {
          setRepoData((prev) => {
            const cur = prev[rk] ?? emptyRepoData()
            return {
              ...prev,
              [rk]: {
                ...cur,
                activityDetails: {
                  ...cur.activityDetails,
                  [seq]: res.entry!,
                },
              },
            }
          })
        }
        return res.entry
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '读取活动明细失败')
        return null
      }
    },
    [activeRepo, api, pushToast, repoData],
  )

  const startDirectedReply = useCallback(
    (ticketId: string) => {
      if (!activeRepo || !activeData.workbench) return
      const ticket = activeData.workbench.tickets.find((t) => t.id === ticketId)
      if (!ticket) return
      const qId = ticket.question?.id ?? `q-${ticket.id}`
      const qText = ticket.question?.text ?? ticket.attention ?? ''
      const mode = ticket.question?.mode ?? 'continue'
      if (!qText) return
      setInitiativeTarget(null)
      setDirectedTarget({
        repoKey: activeRepo.repoKey,
        ticketId: ticket.id,
        questionId: qId,
        questionText: qText,
        defaultMode: mode,
      })
    },
    [activeData.workbench, activeRepo],
  )

  const cancelDirectedReply = useCallback(() => {
    setDirectedTarget(null)
  }, [])

  const openAddProjectModal = useCallback(async () => {
    setAddProjectModal({
      open: true,
      loadingDefaults: true,
      picking: false,
      probing: false,
      submitting: false,
      defaults: null,
      probe: null,
      error: null,
    })
    try {
      const res = await api.probeProject()
      setAddProjectModal((prev) => ({
        ...prev,
        loadingDefaults: false,
        defaults: res.defaults,
        error: res.defaults.canManageBindings
          ? null
          : (res.defaults.manageDisabledReason ?? '当前配置模式不可写'),
      }))
    } catch (err) {
      setAddProjectModal((prev) => ({
        ...prev,
        loadingDefaults: false,
        error: err instanceof Error ? err.message : '读取默认配置失败',
      }))
    }
  }, [api])

  const closeAddProjectModal = useCallback(() => {
    setAddProjectModal((prev) => (prev.submitting ? prev : { ...prev, open: false }))
  }, [])

  const probeProjectDir = useCallback(
    async (repoDir: string) => {
      const trimmed = repoDir.trim()
      if (!trimmed) {
        setAddProjectModal((prev) => ({ ...prev, probe: null, error: null }))
        return null
      }
      setAddProjectModal((prev) => ({ ...prev, probing: true, error: null }))
      try {
        const res = await api.probeProject(trimmed)
        setAddProjectModal((prev) => ({
          ...prev,
          probing: false,
          defaults: res.defaults,
          probe: res.probe ?? null,
          error: res.probe && !res.probe.valid ? (res.probe.error ?? '目录校验失败') : null,
        }))
        return res
      } catch (err) {
        setAddProjectModal((prev) => ({
          ...prev,
          probing: false,
          error: err instanceof Error ? err.message : '目录探测失败',
        }))
        return null
      }
    },
    [api],
  )

  const pickProjectDirectory = useCallback(async (): Promise<string | null> => {
    setAddProjectModal((prev) => ({ ...prev, picking: true, error: null }))
    try {
      const res = await api.pickDirectory()
      setAddProjectModal((prev) => ({
        ...prev,
        picking: false,
        error: res.error ?? null,
      }))
      if (res.path) {
        await probeProjectDir(res.path)
        return res.path
      }
      return null
    } catch (err) {
      setAddProjectModal((prev) => ({
        ...prev,
        picking: false,
        error: err instanceof Error ? err.message : '打开系统文件夹选择器失败',
      }))
      return null
    }
  }, [api, probeProjectDir])

  const submitAddProject = useCallback(
    async (payload: AddRepoPayload, activateNow: boolean) => {
      setAddProjectModal((prev) => ({ ...prev, submitting: true, error: null }))
      try {
        const res = await api.addRepo(payload)
        setRepos(res.repos)
        reposRef.current = res.repos
        setConfigWarnings(res.configWarnings ?? [])
        setAddProjectModal({
          open: false,
          loadingDefaults: false,
          picking: false,
          probing: false,
          submitting: false,
          defaults: null,
          probe: null,
          error: null,
        })
        setActiveRepoKey(res.repo.repoKey)
        activeRepoKeyRef.current = res.repo.repoKey
        setDirectedTarget(null)
        setActiveFilePath(null)
        sseRef.current?.connect({
          repoKey: res.repo.repoKey,
          afterSeq: 0,
          afterChat: 0,
        })
        pushToast(`已添加项目 ${res.repo.repository}`)
        if (res.repo.state === 'connected' || res.repo.state === 'legacy') {
          await loadRepoData(res.repo, true)
        } else if (activateNow) {
          void activateRepo(res.repo.repoKey)
        }
      } catch (err) {
        setAddProjectModal((prev) => ({
          ...prev,
          submitting: false,
          error: err instanceof Error ? err.message : '保存项目绑定失败',
        }))
      }
    },
    [activateRepo, api, loadRepoData, pushToast],
  )

  const openRemoveProjectModal = useCallback((repoKey: string) => {
    const target = reposRef.current.find((r) => r.repoKey === repoKey)
    if (!target) return
    setRemoveProjectModal({
      open: true,
      submitting: false,
      repoKey: target.repoKey,
      repository: target.repository,
      error: null,
    })
  }, [])

  const closeRemoveProjectModal = useCallback(() => {
    setRemoveProjectModal((prev) => (prev.submitting ? prev : { ...prev, open: false }))
  }, [])

  const confirmRemoveProject = useCallback(async () => {
    const { repoKey, repository } = removeProjectModal
    if (!repoKey || !repository) return
    setRemoveProjectModal((prev) => ({ ...prev, submitting: true, error: null }))
    try {
      const res = await api.removeRepo(repoKey, repository, repository)
      setRepos(res.repos)
      reposRef.current = res.repos
      setConfigWarnings(res.configWarnings ?? [])
      setRemoveProjectModal({
        open: false,
        submitting: false,
        repoKey: '',
        repository: '',
        error: null,
      })
      if (activeRepoKeyRef.current === repoKey) {
        const nextRepo = res.repos[0] ?? null
        setActiveRepoKey(nextRepo?.repoKey ?? null)
        activeRepoKeyRef.current = nextRepo?.repoKey ?? null
        setDirectedTarget(null)
        setActiveFilePath(null)
        if (nextRepo) {
          sseRef.current?.connect({
            repoKey: nextRepo.repoKey,
            afterSeq: 0,
            afterChat: 0,
          })
          if (nextRepo.state === 'connected' || nextRepo.state === 'legacy') {
            void loadRepoData(nextRepo)
          }
        }
      }
      pushToast(`已移除绑定 ${res.removed}（代码目录未删除）`)
    } catch (err) {
      setRemoveProjectModal((prev) => ({
        ...prev,
        submitting: false,
        error: err instanceof Error ? err.message : '移除绑定失败',
      }))
    }
  }, [api, loadRepoData, pushToast, removeProjectModal])

  const clearFault = useCallback(
    async (owner: string) => {
      if (!activeRepo) return
      const rk = activeRepo.repoKey
      try {
        await api.clearFault(rk, activeRepo.repository, owner)
        setRepoData((prev) => {
          const cur = prev[rk]
          if (!cur?.workbench) return prev
          const nextFaults = cur.workbench.faults.filter((f) => f.owner !== owner)
          return {
            ...prev,
            [rk]: {
              ...cur,
              workbench: {
                ...cur.workbench,
                faults: nextFaults,
              },
            },
          }
        })
        setRepos((prev) =>
          prev.map((r) =>
            r.repoKey === rk ? { ...r, faultCount: Math.max(0, r.faultCount - 1) } : r,
          ),
        )
        pushToast(`已消除 ${owner} 异常提醒`)
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '消除异常提醒失败')
      }
    },
    [activeRepo, api, pushToast],
  )

  const loadTraceDetailForRepo = useCallback(
    async (repoKey: string, traceId: string) => {
      setSelectedTraceByRepo((prev) => ({ ...prev, [repoKey]: traceId }))
      setTraceDetailLoading(true)
      setTraceError(null)
      try {
        const detail = await api.getDebugTrace(repoKey, traceId)
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          const exists = cur.debugTraces.some(
            (t) => t.id === detail.summary.id || t.chatMessageId === traceId,
          )
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              debugTraces: exists
                ? cur.debugTraces.map((t) => (t.id === detail.summary.id ? detail.summary : t))
                : [detail.summary, ...cur.debugTraces],
              debugTraceDetails: {
                ...cur.debugTraceDetails,
                [detail.summary.id]: detail,
                [traceId]: detail,
              },
            },
          }
        })
        setSelectedTraceByRepo((prev) => ({ ...prev, [repoKey]: detail.summary.id }))
      } catch (err) {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceError(err instanceof Error ? err.message : '读取 Trace 详情失败')
        }
      } finally {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceDetailLoading(false)
        }
      }
    },
    [api],
  )

  const loadTracesForRepo = useCallback(
    async (repoKey: string, focusTraceId?: string, autoLoadFirstDetail = false) => {
      setTraceListLoading(true)
      setTraceError(null)
      try {
        const listRes = await api.listDebugTraces(repoKey, 50)
        const traces = listRes.traces ?? []
        setRepoData((prev) => {
          const cur = prev[repoKey] ?? emptyRepoData()
          return {
            ...prev,
            [repoKey]: {
              ...cur,
              debugTraces: traces,
              usageByRole: listRes.usageByRole
                ? { ...cur.usageByRole, ...listRes.usageByRole }
                : cur.usageByRole,
              latencyByRole: listRes.latencyByRole
                ? { ...cur.latencyByRole, ...listRes.latencyByRole }
                : cur.latencyByRole,
            },
          }
        })
        const matched = focusTraceId
          ? traces.find(
              (t) =>
                t.id === focusTraceId ||
                t.chatMessageId === focusTraceId ||
                (Array.isArray(t.outputMessageIds) && t.outputMessageIds.includes(focusTraceId)),
            )
          : undefined
        const existingSelected = selectedTraceByRepoRef.current[repoKey]
        const keepExisting =
          existingSelected && traces.some((t) => t.id === existingSelected)
            ? existingSelected
            : null
        const targetId =
          matched?.id ?? focusTraceId ?? (autoLoadFirstDetail ? (keepExisting ?? traces[0]?.id ?? null) : keepExisting)
        if (targetId && (focusTraceId || autoLoadFirstDetail)) {
          await loadTraceDetailForRepo(repoKey, targetId)
        }
      } catch (err) {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceError(err instanceof Error ? err.message : '读取 Trace 列表失败')
        }
      } finally {
        if (activeRepoKeyRef.current === repoKey) {
          setTraceListLoading(false)
        }
      }
    },
    [api, loadTraceDetailForRepo],
  )

  const openTraceInPanel = useCallback(
    async (focusTraceId?: string) => {
      if (!activeRepo || activeRepo.legacy) return
      const rk = activeRepo.repoKey
      setActiveTab('trace')
      setInspectorOpen(true)
      if (focusTraceId) {
        setTraceViewMode('detail')
        setSelectedTraceByRepo((prev) => ({ ...prev, [rk]: focusTraceId }))
        await loadTracesForRepo(rk, focusTraceId, true)
      } else {
        setTraceViewMode('list')
        await loadTracesForRepo(rk, undefined, false)
      }
    },
    [activeRepo, loadTracesForRepo],
  )

  const openTraceFullscreen = useCallback(
    async (focusTraceId?: string) => {
      if (!activeRepo || activeRepo.legacy) return
      const rk = activeRepo.repoKey
      setTraceFullscreenOpen(true)
      await loadTracesForRepo(rk, focusTraceId, true)
    },
    [activeRepo, loadTracesForRepo],
  )

  const closeTraceFullscreen = useCallback(() => {
    setTraceFullscreenOpen(false)
  }, [])

  const selectTrace = useCallback(
    (traceId: string) => {
      if (!activeRepoKey) return
      void loadTraceDetailForRepo(activeRepoKey, traceId)
    },
    [activeRepoKey, loadTraceDetailForRepo],
  )

  const refreshTraces = useCallback(() => {
    if (!activeRepo || activeRepo.legacy) return
    const rk = activeRepo.repoKey
    const selectedId = selectedTraceByRepoRef.current[rk] ?? undefined
    void loadTracesForRepo(rk, selectedId, Boolean(selectedId || traceFullscreenOpenRef.current))
  }, [activeRepo, loadTracesForRepo])

  useEffect(() => {
    if (
      activeTab === 'trace' &&
      activeRepo &&
      activeRepo.state === 'connected' &&
      !activeRepo.legacy &&
      activeData.debugTraces.length === 0 &&
      !traceListLoading
    ) {
      void loadTracesForRepo(activeRepo.repoKey, undefined, false)
    }
  }, [activeTab, activeRepo, activeData.debugTraces.length, traceListLoading, loadTracesForRepo])

  const activeTraceId = activeRepoKey ? (selectedTraceByRepo[activeRepoKey] ?? null) : null
  const activeTraceDetail = useMemo(() => {
    if (!activeTraceId) return null
    return activeData.debugTraceDetails[activeTraceId] ?? null
  }, [activeData.debugTraceDetails, activeTraceId])

  const traceModal: TraceModalState = useMemo(
    () => ({
      open: traceFullscreenOpen,
      repoKey: activeRepo?.repoKey ?? '',
      repository: activeRepo?.repository ?? '',
      loadingList: traceListLoading,
      loadingDetail: traceDetailLoading,
      traces: activeData.debugTraces,
      selectedId: activeTraceId,
      detail: activeTraceDetail,
      error: traceError,
    }),
    [
      activeData.debugTraces,
      activeRepo?.repoKey,
      activeRepo?.repository,
      activeTraceDetail,
      activeTraceId,
      traceDetailLoading,
      traceError,
      traceFullscreenOpen,
      traceListLoading,
    ],
  )

  return {
    booting,
    authError,
    theme,
    toggleTheme,
    repos,
    configWarnings,
    canManageBindings,
    manageDisabledReason,
    configWarningsOpen,
    setConfigWarningsOpen,
    activeRepoKey,
    activeRepo,
    activeData,
    canUseInitiatives,
    canUseMvp1,
    canUseMvp2,
    activeTicket,
    activeTicketVerify,
    activeInitiativeSummary,
    activeInitiativeDetail,
    activeChanges,
    verifyLoading,
    verifyBusyByTicket,
    fetchTicketVerifyStatus,
    revisionModal,
    openCreateRevisionModal,
    openCancelRevisionModal,
    closeRevisionModal,
    submitRevisionAction,
    supersedeModal,
    openSupersedeModal,
    closeSupersedeModal,
    confirmSupersedeTicket,
    integrationBranchModal,
    openIntegrationBranchModal,
    closeIntegrationBranchModal,
    confirmIntegrationBranch,
    triggerTicketVerify,
    verifyWaiverModal,
    openVerifyWaiverModal,
    closeVerifyWaiverModal,
    confirmWaiveTicketVerify,
    activeTab,
    setActiveTab,
    activeDocName,
    docLoading,
    selectInitiativeDoc,
    diffMode,
    setDiffMode,
    activeFilePath,
    selectDiffFile,
    fileLoading,
    changesLoading,
    fetchTicketChanges,
    fetchInitiativeDetail,
    previewInitiativePlan,
    sidebarOpen,
    setSidebarOpen,
    inspectorOpen,
    setInspectorOpen,
    streamState,
    reconnectAttempt,
    activatingRepoKey,
    repoLifecycleBusyKey,
    activationSteps,
    directedTarget,
    startDirectedReply,
    cancelDirectedReply,
    initiativeTarget,
    targetInitiativeInComposer,
    clearInitiativeTarget,
    selectRepo,
    selectTicket,
    selectInitiative,
    activateRepo,
    stopRepo,
    restartRepo,
    sendMessage,
    sendInitiativeFollowup,
    approveInitiativeDoc,
    openSpawnModalFromPlan,
    refreshSpawnPreview,
    spawnModal,
    closeSpawnModal,
    confirmSpawnTickets,
    waiverModal,
    openWaiverModal,
    closeWaiverModal,
    submitWaiver,
    recoveryModal,
    openRecoveryModal,
    closeRecoveryModal,
    submitDeliverableRecovery,
    runInitiativeEval,
    approveInitiativeGate,
    evalBusyByKey,
    gateBusyByKey,
    docGateAlertByKey,
    archiveInitiative,
    loadTrace,
    getStagedComments,
    addStagedComment,
    updateStagedComment,
    deleteStagedComment,
    reviewBusyByKey,
    submitStagedReview,
    grantModal,
    openGrantFlow,
    closeGrantModal,
    confirmGrantAction,
    conflictModal,
    confirmPausedReviewSubmit,
    refreshAfterConflict,
    forceSubmitAfterConflict,
    closeConflictModal,
    pauseTicket,
    resumeTicket,
    retryTicket,
    clearExcerpts,
    clearFault,
    trackPr,
    setRoleModel,
    loadActivityDetail,
    addProjectModal,
    openAddProjectModal,
    closeAddProjectModal,
    pickProjectDirectory,
    probeProjectDir,
    submitAddProject,
    removeProjectModal,
    openRemoveProjectModal,
    closeRemoveProjectModal,
    confirmRemoveProject,
    traceModal,
    traceViewMode,
    setTraceViewMode,
    activeTraceId,
    activeTraceDetail,
    traceListLoading,
    traceDetailLoading,
    traceError,
    openTraceInPanel,
    openTraceModal: openTraceFullscreen,
    openTraceFullscreen,
    closeTraceModal: closeTraceFullscreen,
    closeTraceFullscreen,
    selectTrace,
    refreshTraces,
    cmdOpen,
    setCmdOpen,
    toasts,
    pushToast,
  }
}
