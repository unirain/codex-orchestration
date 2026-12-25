import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  resolveDeliverableGraphMaps,
  type AddProjectModalState,
  type ConflictModalState,
  type GrantModalState,
  type IntegrationBranchModalState,
  type RecoveryModalState,
  type RemoveProjectModalState,
  type RevisionModalState,
  type SpawnDeliverableDraft,
  type SpawnModalState,
  type SpawnSubmissionPayload,
  type SupersedeModalState,
  type VerifyWaiverModalState,
  type WaiverModalState,
} from '../state/useWorkbenchStore.ts'
import {
  PLAN_BUNDLE_DOC_PATH,
  type AddRepoPayload,
  type BaseDriftResult,
  type DeliverableRecoveryAction,
  type InitiativeDeliverable,
  type InitiativeSpawnTaskInput,
  type InitiativeWaiverKind,
  type RepoSummary,
  type RevisionDraftStage,
} from '../types.ts'

export interface GrantModalProps {
  modal: GrantModalState
  onClose: () => void
  onConfirm: () => void
}

export const GrantModal: React.FC<GrantModalProps> = ({ modal, onClose, onConfirm }) => {
  if (!modal.open) return null

  const canConfirmGrant =
    modal.mode === 'grant' &&
    !modal.checking &&
    !modal.submitting &&
    Boolean(modal.checkResult?.verified && modal.checkResult?.canPush)

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="grant-modal-title"
      data-testid="grant-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal">
        <div className="m-head">
          <span id="grant-modal-title">
            {modal.mode === 'revoke' ? '撤销远端写入授权' : '远端写入授权 · 二次确认'}
          </span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭弹窗">
            ✕
          </button>
        </div>

        <div className="m-body">
          {modal.mode === 'revoke' ? (
            <p style={{ margin: 0 }}>
              确定撤销 <strong className="mono">{modal.repository}</strong> 的远端推送与 PR 授权？仅影响当前仓库，取消则保持现状。
            </p>
          ) : modal.checking ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: 12,
                borderRadius: 7,
                background: 'var(--bg-side)',
              }}
              data-testid="grant-checking"
            >
              <span className="spin" />
              <span>
                正在调用 <code className="mono">grant-check</code> 核验专用 GitHub 账号与推送权限…
              </span>
            </div>
          ) : modal.error ? (
            <div
              style={{
                padding: 12,
                borderRadius: 7,
                background: 'var(--red-bg)',
                color: 'var(--red)',
                fontSize: 13,
              }}
              data-testid="grant-check-error"
            >
              {modal.error}
            </div>
          ) : (
            <>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 7,
                  background: 'var(--green-bg)',
                  color: 'var(--green)',
                  fontSize: 12.5,
                }}
                data-testid="grant-check-verified"
              >
                ✓ 专用账号身份与仓库推送权限核验通过
              </div>
              <div className="kv">
                <div className="kv-k">目标仓库</div>
                <div className="mono" data-testid="grant-confirm-repo">
                  <strong>{modal.repository}</strong>
                </div>
                <div className="kv-k">专用账号</div>
                <div className="mono" data-testid="grant-confirm-account">
                  <strong>{modal.githubAccount || '未配置'}</strong>
                </div>
                <div className="kv-k">安全边界</div>
                <div>凭据仅保留在单库宿主进程，绝不进入容器或浏览器</div>
              </div>
            </>
          )}
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            onClick={onClose}
            data-testid="grant-cancel-btn"
          >
            取消
          </button>
          {modal.mode === 'revoke' ? (
            <button
              type="button"
              className="flat-btn danger"
              disabled={modal.submitting}
              onClick={onConfirm}
              data-testid="revoke-confirm-btn"
            >
              {modal.submitting ? '撤销中…' : '确认撤销'}
            </button>
          ) : (
            <button
              type="button"
              className="flat-btn primary"
              disabled={!canConfirmGrant}
              onClick={onConfirm}
              data-testid="grant-confirm-btn"
            >
              {modal.checking
                ? '等待核验…'
                : modal.submitting
                  ? '授权中…'
                  : '确认授权当前仓库'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export interface ConflictModalProps {
  modal: ConflictModalState
  onClose: () => void
  onRefresh: () => void
  onForceSubmit: () => void
  onConfirmPausedSave: () => void
}

export const ConflictModal: React.FC<ConflictModalProps> = ({
  modal,
  onClose,
  onRefresh,
  onForceSubmit,
  onConfirmPausedSave,
}) => {
  if (!modal.open) return null

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-modal-title"
      data-testid="conflict-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal">
        <div className="m-head">
          <span id="conflict-modal-title">
            {modal.kind === 'paused-protect'
              ? '人工暂停优先权（BR-004）'
              : '工作区代码已更新（baseTree 冲突）'}
          </span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭弹窗">
            ✕
          </button>
        </div>

        <div className="m-body">
          {modal.kind === 'paused-protect' ? (
            <p style={{ margin: 0 }}>
              工单 <strong className="mono">{modal.ticketId}</strong> 当前处于人工暂停态。批量提交不会隐式解除暂停，仅允许先保存这{' '}
              <strong>{modal.pendingComments.length}</strong> 条批注待你手动恢复执行。
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ margin: 0 }}>
                审阅期间 <strong className="mono">{modal.ticketId}</strong> 工作区树指纹已从{' '}
                <code className="mono">{modal.conflict?.requestedBaseTree ?? modal.requestedBaseTree}</code> 变更为{' '}
                <code className="mono">{modal.conflict?.currentBaseTree ?? 'unavailable'}</code>
                （状态：<span className="mono">{modal.conflict?.workspaceState ?? 'unknown'}</span>）。
              </p>
              <p style={{ margin: 0, color: 'var(--text-2)', fontSize: 12.5 }}>
                你的 <strong>{modal.pendingComments.length}</strong> 条批注草稿已完整保留，请选择下一步：
              </p>
            </div>
          )}
        </div>

        <div className="m-foot">
          {modal.kind === 'paused-protect' ? (
            <>
              <button
                type="button"
                className="flat-btn"
                onClick={onClose}
                data-testid="paused-cancel-btn"
              >
                取消（保留本地草稿）
              </button>
              <button
                type="button"
                className="flat-btn primary"
                onClick={onConfirmPausedSave}
                data-testid="paused-save-btn"
              >
                仅保存批注（维持暂停）
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="flat-btn"
                onClick={onRefresh}
                data-testid="conflict-refresh-btn"
              >
                刷新核对最新 Diff（保留草稿）
              </button>
              <button
                type="button"
                className="flat-btn primary"
                onClick={onForceSubmit}
                data-testid="conflict-force-btn"
              >
                附带原基准上下文提交
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export interface SpawnTicketsModalProps {
  modal: SpawnModalState
  onClose: () => void
  onConfirm: (submission: SpawnSubmissionPayload) => void
  onRefreshPreview?: () => void
  onResolveBaseDrift?: (deliverable: InitiativeDeliverable, baseDrift: BaseDriftResult | null) => void
}

const SpawnTicketsModalBody: React.FC<SpawnTicketsModalProps> = ({
  modal,
  onClose,
  onConfirm,
  onRefreshPreview,
  onResolveBaseDrift,
}) => {
  const [draftTasks, setDraftTasks] = useState<InitiativeSpawnTaskInput[]>(() =>
    modal.tasks.map((t) => ({ ...t })),
  )
  const [draftDeliverables, setDraftDeliverables] = useState<SpawnDeliverableDraft[]>(() =>
    modal.deliverables.map((d) => ({ ...d })),
  )

  // Synchronously overlay live plan-preview metadata (baseDrift, boundaries, graph) onto user edits
  const effectiveDeliverables = useMemo<SpawnDeliverableDraft[]>(() => {
    if (!modal.isDeliverableMode) return []
    if (modal.deliverables.length === 0) return draftDeliverables
    const draftById = new Map(draftDeliverables.map((d) => [d.deliverableId, d]))
    return modal.deliverables.map((incoming) => {
      const cur = draftById.get(incoming.deliverableId)
      if (!cur) return incoming
      return {
        ...incoming,
        selected: cur.selected,
        title: cur.title,
        scope: cur.scope,
        humanNarrowing: cur.humanNarrowing,
      }
    })
  }, [draftDeliverables, modal.deliverables, modal.isDeliverableMode])

  const graphMaps = useMemo(
    () => resolveDeliverableGraphMaps(effectiveDeliverables, modal.gates),
    [effectiveDeliverables, modal.gates],
  )

  const selectedDeliverableSet = useMemo(
    () => new Set(effectiveDeliverables.filter((d) => d.selected).map((d) => d.deliverableId)),
    [effectiveDeliverables],
  )
  const satisfiedDeliverableSet = useMemo(
    () =>
      new Set(effectiveDeliverables.filter((d) => d.alreadySatisfied).map((d) => d.deliverableId)),
    [effectiveDeliverables],
  )

  const missingUpstreamsById = useMemo(() => {
    const map: Record<string, string[]> = {}
    for (const d of effectiveDeliverables) {
      const ups = graphMaps.transitiveUpstreams[d.deliverableId] ?? []
      map[d.deliverableId] = ups.filter(
        (u) => !selectedDeliverableSet.has(u) && !satisfiedDeliverableSet.has(u),
      )
    }
    return map
  }, [
    effectiveDeliverables,
    graphMaps.transitiveUpstreams,
    satisfiedDeliverableSet,
    selectedDeliverableSet,
  ])

  const handleToggleDeliverable = (deliverableId: string, nextChecked: boolean) => {
    if (nextChecked) {
      const missing = missingUpstreamsById[deliverableId] ?? []
      if (missing.length > 0) return
      setDraftDeliverables((prev) => {
        const base = prev.length > 0 ? prev : modal.deliverables.map((d) => ({ ...d }))
        return base.map((d) => (d.deliverableId === deliverableId ? { ...d, selected: true } : d))
      })
      return
    }
    // Unchecking an upstream Deliverable automatically cascades & unchecks all dependent downstreams
    const downstreams = new Set(graphMaps.transitiveDownstreams[deliverableId] ?? [])
    setDraftDeliverables((prev) => {
      const base = prev.length > 0 ? prev : modal.deliverables.map((d) => ({ ...d }))
      return base.map((d) =>
        d.deliverableId === deliverableId || downstreams.has(d.deliverableId)
          ? { ...d, selected: false }
          : d,
      )
    })
  }

  const selectedCount = modal.isDeliverableMode
    ? effectiveDeliverables.filter((d) => d.selected).length
    : draftTasks.filter((t) => t.selected).length

  const wave1Set = useMemo(() => new Set(modal.wave1DeliverableIds), [modal.wave1DeliverableIds])
  const selectedWave1Count = modal.isDeliverableMode
    ? effectiveDeliverables.filter((d) => d.selected && wave1Set.has(d.deliverableId)).length
    : selectedCount

  const conflictingDeliverables = useMemo(
    () =>
      effectiveDeliverables.filter(
        (d) => d.selected && d.baseDrift?.state === 'conflicting_drift' && !d.baseDriftWaived,
      ),
    [effectiveDeliverables],
  )

  const waivedConflictDrifts = useMemo(
    () =>
      effectiveDeliverables.filter(
        (d) => d.selected && d.baseDrift?.state === 'conflicting_drift' && d.baseDriftWaived,
      ),
    [effectiveDeliverables],
  )

  const nonConflictingDrifts = useMemo(
    () =>
      effectiveDeliverables.filter(
        (d) => d.selected && d.baseDrift?.state === 'non_conflicting_drift',
      ),
    [effectiveDeliverables],
  )

  const hasPlanGraphBlocker = modal.planGraphIssues.length > 0

  const handleConfirm = () => {
    if (modal.isDeliverableMode) {
      onConfirm({
        deliverables: effectiveDeliverables.map((d) => ({
          deliverableId: d.deliverableId,
          selected: d.selected,
          title: d.title.trim() || `${d.deliverableId}: ${d.summary}`,
          scope: d.scope.trim() || d.summary,
          ...(d.humanNarrowing.trim() ? { humanNarrowing: d.humanNarrowing.trim() } : {}),
        })),
      })
    } else {
      onConfirm({ tasks: draftTasks })
    }
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="spawn-modal-title"
      data-testid="spawn-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <div className="modal spawn-modal-wide">
        <div className="m-head">
          <span id="spawn-modal-title">
            {modal.isDeliverableMode
              ? '确认交付图谱与派单范围收敛（Deliverable / GATE）'
              : '批准 Plan 并派生编码工单'}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          <div className="spawn-meta-bar">
            <div>
              主题 <strong>{modal.initiativeTitle}</strong>（<code className="mono">{modal.slug}</code>）·
              审批 <code className="mono">{modal.approvalId}</code> · Bundle{' '}
              <code className="mono">{modal.docSha256.slice(0, 12)}</code>
              {modal.plannedBaseCommit && (
                <>
                  {' '}
                  · 基线 <code className="mono">{modal.plannedBaseCommit.slice(0, 7)}</code>
                </>
              )}
            </div>
            {modal.isDeliverableMode && (
              <div className="spawn-meta-sub">
                仅允许子集裁剪与收窄范围（写入 <code className="mono">humanNarrowing</code>）；写边界、受保护面与人工 <code className="mono">GATE</code> 强制只读锁定。
              </div>
            )}
          </div>

          {modal.loadingPreview && (
            <div className="spawn-info-strip" data-testid="spawn-preview-loading">
              <span className="spin" />
              <span>正在拉取计划预检（工作区干净度与远端基线漂移）…</span>
            </div>
          )}

          {hasPlanGraphBlocker && (
            <div className="doc-banner danger" data-testid="spawn-plan-graph-issues">
              <div>
                <strong>结构化交付图谱校验失败（不可豁免，已阻断派单）：</strong>
              </div>
              <ul className="compact-list">
                {modal.planGraphIssues.map((iss, i) => (
                  <li key={`${iss.code}-${i}`} className="mono">
                    [{iss.code}] {iss.file ? `${iss.file}: ` : ''}
                    {iss.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {modal.worktreePreflight && !modal.worktreePreflight.clean && (
            <div className="doc-banner danger" data-testid="spawn-worktree-alert">
              <div className="banner-head-row">
                <strong>
                  本地仓库预检阻断（{modal.worktreePreflight.code}）
                </strong>
                {onRefreshPreview && (
                  <button
                    type="button"
                    className="doc-banner-chip"
                    disabled={modal.loadingPreview}
                    onClick={onRefreshPreview}
                    data-testid="spawn-refresh-preview-btn"
                  >
                    刷新预检
                  </button>
                )}
              </div>
              <div>
                {modal.worktreePreflight.message ||
                  (modal.worktreePreflight.code === 'UNPUSHED_COMMITS'
                    ? `存在 ${modal.worktreePreflight.unpushedCommits} 个未推送提交，请先 push 后再派单。`
                    : '工作区存在 docs/initiatives/** 之外的未提交源码改动，请先提交或清理。')}
              </div>
              {modal.worktreePreflight.dirtyFiles.length > 0 && (
                <div className="mono" style={{ fontSize: 11.5 }}>
                  脏文件：{modal.worktreePreflight.dirtyFiles.join(', ')}
                </div>
              )}
              {modal.worktreePreflight.ignoredInitiativeFiles.length > 0 && (
                <div style={{ fontSize: 11.5, opacity: 0.85 }}>
                  已豁免同仓主题文档：{modal.worktreePreflight.ignoredInitiativeFiles.length} 个文件（BR-004）
                </div>
              )}
            </div>
          )}

          {conflictingDeliverables.length > 0 && (
            <div className="doc-banner danger" data-testid="spawn-base-drift-alert">
              <div className="banner-head-row">
                <strong>远端基线冲突（BASE_DRIFT_CONFLICT）</strong>
                {onRefreshPreview && (
                  <button
                    type="button"
                    className="doc-banner-chip"
                    disabled={modal.loadingPreview}
                    onClick={onRefreshPreview}
                  >
                    重新检测
                  </button>
                )}
              </div>
              {conflictingDeliverables.map((d) => (
                <div key={d.deliverableId} className="drift-conflict-row">
                  <div>
                    <code className="mono">{d.deliverableId}</code> 命中冲突文件：
                    <span className="mono">
                      {' '}
                      {d.baseDrift?.conflictingFiles.join(', ') || d.baseDrift?.summary}
                    </span>
                  </div>
                  {onResolveBaseDrift && (
                    <button
                      type="button"
                      className="doc-banner-chip"
                      onClick={() =>
                        onResolveBaseDrift(
                          {
                            id: d.deliverableId,
                            initiativeId: modal.initiativeId,
                            deliverableId: d.deliverableId,
                            revisionId: 'rev-1',
                            planBundleSha256: modal.docSha256,
                            summary: d.summary,
                            tasks: d.tasks,
                            dependsOn: d.dependsOn,
                            gateAfter: d.gateAfter,
                            expectedWriteSet: d.expectedWriteSet,
                            protectedFiles: d.protectedFiles,
                            allowedTestPaths: d.allowedTestPaths,
                            verifyCommands: d.verifyCommands,
                            status: 'blocked_base_drift',
                            ticketId: null,
                            behindBase: false,
                            humanNarrowing: d.humanNarrowing || null,
                            supersededByTicketId: null,
                            blockedReason: d.baseDrift?.summary ?? '远端基线与本交付单元写集/保护面冲突',
                            createdAt: Date.now(),
                            updatedAt: Date.now(),
                          },
                          d.baseDrift ?? null,
                        )
                      }
                      data-testid={`spawn-resolve-drift-${d.deliverableId}`}
                    >
                      裁决基线冲突 →
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {waivedConflictDrifts.length > 0 && (
            <div
              className="doc-banner"
              style={{ background: 'var(--green-bg)', color: 'var(--green)' }}
              data-testid="spawn-base-drift-waived-info"
            >
              <div>
                ✓ 已记录人工基线冲突豁免（<code className="mono">base_drift</code>），可继续派生工单：
                {waivedConflictDrifts
                  .map(
                    (d) =>
                      `${d.deliverableId}${d.baseDrift?.actualBaseCommit ? ` @ ${d.baseDrift.actualBaseCommit.slice(0, 7)}` : ''}`,
                  )
                  .join('、')}
              </div>
            </div>
          )}

          {conflictingDeliverables.length === 0 && nonConflictingDrifts.length > 0 && (
            <div className="doc-banner warn" data-testid="spawn-base-drift-info">
              <div>
                远端基线发生非冲突前进（将记录至 <code className="mono">baseDriftSummary</code> 后放行）：
                {nonConflictingDrifts
                  .map((d) => `${d.deliverableId}: ${d.baseDrift?.summary ?? '已前进'}`)
                  .join('；')}
              </div>
            </div>
          )}

          {modal.error && (
            <div
              className="doc-banner danger"
              data-testid="spawn-modal-error"
            >
              <div>{modal.error}</div>
              {modal.errorCode === 'BASE_DRIFT_CONFLICT' &&
                effectiveDeliverables[0] &&
                onResolveBaseDrift && (
                  <div className="doc-banner-links">
                    <button
                      type="button"
                      className="doc-banner-chip"
                      onClick={() => {
                        const target =
                          conflictingDeliverables[0] ??
                          effectiveDeliverables.find((d) => d.selected) ??
                          effectiveDeliverables[0]
                        onResolveBaseDrift(
                          {
                            id: target.deliverableId,
                            initiativeId: modal.initiativeId,
                            deliverableId: target.deliverableId,
                            revisionId: 'rev-1',
                            planBundleSha256: modal.docSha256,
                            summary: target.summary,
                            tasks: target.tasks,
                            dependsOn: target.dependsOn,
                            gateAfter: target.gateAfter,
                            expectedWriteSet: target.expectedWriteSet,
                            protectedFiles: target.protectedFiles,
                            allowedTestPaths: target.allowedTestPaths,
                            verifyCommands: target.verifyCommands,
                            status: 'blocked_base_drift',
                            ticketId: null,
                            behindBase: false,
                            humanNarrowing: target.humanNarrowing || null,
                            supersededByTicketId: null,
                            blockedReason: modal.error,
                            createdAt: Date.now(),
                            updatedAt: Date.now(),
                          },
                          target.baseDrift ?? null,
                        )
                      }}
                      data-testid="spawn-error-resolve-drift-btn"
                    >
                      打开基线冲突裁决弹窗 →
                    </button>
                  </div>
                )}
            </div>
          )}

          {modal.isDeliverableMode ? (
            <>
              <div className="spawn-deliv-list" data-testid="spawn-deliverable-list">
                {effectiveDeliverables.map((d, idx) => {
                  const missingUps = missingUpstreamsById[d.deliverableId] ?? []
                  const cascadeDisabled = !d.selected && missingUps.length > 0
                  const isWave1 = wave1Set.has(d.deliverableId)
                  return (
                    <div
                      key={d.deliverableId}
                      className={`spawn-row spawn-deliv-card ${!d.selected ? 'dimmed' : ''} ${cascadeDisabled ? 'cascade-disabled' : ''}`}
                      data-testid={`spawn-deliverable-${d.deliverableId}`}
                    >
                      <input
                        type="checkbox"
                        checked={d.selected}
                        disabled={modal.submitting || cascadeDisabled}
                        aria-label={`选择交付单元 ${d.deliverableId}`}
                        data-testid={`spawn-check-${d.deliverableId}`}
                        onChange={(e) => handleToggleDeliverable(d.deliverableId, e.target.checked)}
                        style={{ marginTop: 4 }}
                      />
                      <div className="spawn-deliv-body">
                        <div className="spawn-deliv-head">
                          <span className="count-pill accent mono">{d.deliverableId}</span>
                          {isWave1 ? (
                            <span className="count-pill green">Wave-1 立即派单</span>
                          ) : (
                            <span className="count-pill">按依赖自动解锁</span>
                          )}
                          {d.tasks.map((tid) => (
                            <span key={tid} className="count-pill mono">
                              {tid}
                            </span>
                          ))}
                          {d.dependsOn.length > 0 && (
                            <span className="mono spawn-dep-tag">
                              依赖: {d.dependsOn.join(', ')}
                            </span>
                          )}
                          {d.gateAfter && (
                            <span
                              className="count-pill amber mono"
                              title="人工门禁强制锁定，派单弹层不可跳过"
                              data-testid={`spawn-gate-tag-${d.deliverableId}`}
                            >
                              🔒 门禁 {d.gateAfter}
                            </span>
                          )}
                        </div>

                        {cascadeDisabled && (
                          <div
                            className="spawn-cascade-hint"
                            data-testid={`spawn-cascade-hint-${d.deliverableId}`}
                          >
                            上游 {missingUps.join(', ')} 未勾选，已级联禁用（禁止孤立勾选下游）
                          </div>
                        )}

                        <input
                          type="text"
                          value={d.title}
                          disabled={modal.submitting || !d.selected}
                          aria-label={`交付单元标题 ${d.deliverableId}`}
                          data-testid={`spawn-title-${idx}`}
                          onChange={(e) =>
                            setDraftDeliverables((prev) => {
                              const base =
                                prev.length > 0 ? prev : modal.deliverables.map((x) => ({ ...x }))
                              return base.map((item) =>
                                item.deliverableId === d.deliverableId
                                  ? { ...item, title: e.target.value }
                                  : item,
                              )
                            })
                          }
                        />

                        <textarea
                          value={d.humanNarrowing}
                          disabled={modal.submitting || !d.selected}
                          placeholder={`范围收敛说明（可选 · 写入 humanNarrowing；默认范围：${d.summary}）`}
                          aria-label={`范围收敛说明 ${d.deliverableId}`}
                          data-testid={`spawn-narrowing-${d.deliverableId}`}
                          onChange={(e) =>
                            setDraftDeliverables((prev) => {
                              const base =
                                prev.length > 0 ? prev : modal.deliverables.map((x) => ({ ...x }))
                              return base.map((item) =>
                                item.deliverableId === d.deliverableId
                                  ? { ...item, humanNarrowing: e.target.value }
                                  : item,
                              )
                            })
                          }
                          style={{ minHeight: 40 }}
                        />

                        <div
                          className="spawn-readonly-grid"
                          data-testid={`spawn-boundaries-${d.deliverableId}`}
                        >
                          <div className="spawn-ro-group">
                            <span className="spawn-ro-label">
                              🔒 写边界（只读 · 不可扩权）
                            </span>
                            <div
                              className="spawn-ro-chips"
                              data-testid={`spawn-writeset-${d.deliverableId}`}
                            >
                              {d.expectedWriteSet.length > 0 ? (
                                d.expectedWriteSet.map((p) => (
                                  <span key={p} className="ro-path-chip mono">
                                    {p}
                                  </span>
                                ))
                              ) : (
                                <span className="ro-empty">未声明写路径</span>
                              )}
                            </div>
                          </div>

                          <div className="spawn-ro-group">
                            <span className="spawn-ro-label">
                              🔒 受保护面（只读 · 不可移除）
                            </span>
                            <div
                              className="spawn-ro-chips"
                              data-testid={`spawn-protected-${d.deliverableId}`}
                            >
                              {d.protectedFiles.length > 0 ? (
                                d.protectedFiles.map((p) => (
                                  <span key={p} className="ro-path-chip protected mono">
                                    {p}
                                  </span>
                                ))
                              ) : (
                                <span className="ro-empty">无额外受保护文件</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              {modal.gates.length > 0 && (
                <div className="spawn-gates-box" data-testid="spawn-gates-readonly">
                  <div className="spawn-ro-label">
                    🔒 人工门禁 GATE（强制只读 · 派单弹层不可移除或跳过）
                  </div>
                  <div className="spawn-gate-items">
                    {modal.gates.map((g) => (
                      <div key={g.id} className="spawn-gate-item">
                        <span className="count-pill amber mono">{g.id}</span>
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                          等待: {g.dependsOn.join(', ') || 'None'} → 解锁:{' '}
                          {g.unlocks.length > 0 ? g.unlocks.join(', ') : '完成收口'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            draftTasks.map((task, idx) => (
              <div key={idx} className="spawn-row" data-testid={`spawn-row-${idx}`}>
                <input
                  type="checkbox"
                  checked={task.selected}
                  disabled={modal.submitting}
                  aria-label={`选择工单 ${task.title}`}
                  data-testid={`spawn-check-${idx}`}
                  onChange={(e) =>
                    setDraftTasks((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, selected: e.target.checked } : item,
                      ),
                    )
                  }
                  style={{ marginTop: 6 }}
                />
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <input
                    type="text"
                    value={task.title}
                    disabled={modal.submitting}
                    aria-label={`工单标题 ${idx + 1}`}
                    data-testid={`spawn-title-${idx}`}
                    onChange={(e) =>
                      setDraftTasks((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, title: e.target.value } : item,
                        ),
                      )
                    }
                  />
                  <textarea
                    value={task.scope}
                    disabled={modal.submitting}
                    aria-label={`Mandate 范围 ${idx + 1}`}
                    data-testid={`spawn-scope-${idx}`}
                    onChange={(e) =>
                      setDraftTasks((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, scope: e.target.value } : item,
                        ),
                      )
                    }
                    style={{ minHeight: 44 }}
                  />
                </div>
              </div>
            ))
          )}
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="spawn-cancel-btn"
          >
            取消
          </button>
          <button
            type="button"
            className="flat-btn primary"
            disabled={modal.submitting || selectedCount === 0 || hasPlanGraphBlocker}
            onClick={handleConfirm}
            data-testid="spawn-confirm-btn"
          >
            {modal.submitting
              ? '提交 Engine 事务中…'
              : modal.isDeliverableMode
                ? `确认派生工单 (Wave-1: ${selectedWave1Count} / 共 ${selectedCount})`
                : `确认派生工单 (${selectedCount})`}
          </button>
        </div>
      </div>
    </div>
  )
}

export const SpawnTicketsModal: React.FC<SpawnTicketsModalProps> = (props) => {
  if (!props.modal.open) return null
  return (
    <SpawnTicketsModalBody
      key={`${props.modal.approvalId}:${props.modal.idempotencyId}`}
      {...props}
    />
  )
}

export interface WaiverModalProps {
  modal: WaiverModalState
  onClose: () => void
  onSubmit: (input: {
    kind: InitiativeWaiverKind
    target: string
    targetSha256?: string | null
    reason: string
  }) => void
}

const WaiverModalBody: React.FC<WaiverModalProps> = ({ modal, onClose, onSubmit }) => {
  const [kind, setKind] = useState<InitiativeWaiverKind>(modal.kind)
  const [target, setTarget] = useState<string>(modal.target)
  const [reason, setReason] = useState('')
  const [copied, setCopied] = useState(false)
  const isComposingRef = useRef(false)

  const targetOptions = useMemo(() => {
    if (kind === 'stage') {
      return [
        { value: 'intent', label: '跳过前置 Intent 阶段 (intent)' },
        { value: 'spec', label: '跳过前置 Spec 阶段 (spec)' },
      ]
    }
    return [
      { value: 'intent.md', label: 'intent.md' },
      { value: 'spec.md', label: 'spec.md' },
      { value: PLAN_BUNDLE_DOC_PATH, label: '规划包 (__plan_bundle__)' },
    ]
  }, [kind])

  const handleKindChange = (nextKind: InitiativeWaiverKind) => {
    setKind(nextKind)
    if (nextKind === 'stage') {
      setTarget((cur) => (cur === 'intent' || cur === 'spec' ? cur : 'intent'))
    } else {
      setTarget((cur) =>
        ['intent.md', 'spec.md', PLAN_BUNDLE_DOC_PATH].includes(cur) ? cur : PLAN_BUNDLE_DOC_PATH,
      )
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!reason.trim() || modal.submitting) return
    onSubmit({
      kind,
      target,
      targetSha256: kind === 'stage' ? null : modal.targetSha256,
      reason: reason.trim(),
    })
  }

  const copyHeader = () => {
    if (!modal.resultHeader) return
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(modal.resultHeader).then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      })
    }
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="waiver-modal-title"
      data-testid="waiver-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 480 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="waiver-modal-title">人工显式豁免 · 审计签核</span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          {modal.resultHeader ? (
            <>
              <div className="doc-banner" style={{ background: 'var(--green-bg)', color: 'var(--green)' }}>
                ✓ 已持久化记录前置阶段豁免（ID: <code className="mono">{modal.createdWaiverId}</code>）。请将以下确定性豁免头写入目标文档顶部以原生兼容上游校验脚本：
              </div>
              <pre className="detail-pre mono" data-testid="waiver-header-output">
                {modal.resultHeader}
              </pre>
              <div>
                <button
                  type="button"
                  className="flat-btn"
                  onClick={copyHeader}
                  data-testid="waiver-copy-header-btn"
                >
                  {copied ? '已复制豁免头' : '复制确定性豁免头'}
                </button>
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--text-2)' }}>
                主题 <code className="mono">{modal.slug}</code> · 所有豁免记录均永久写入宿主 SQLite{' '}
                <code className="mono">host_initiative_waivers</code>，绝不允许模型自行豁免或伪造豁免头。
              </div>

              {modal.error && (
                <div className="doc-banner danger" data-testid="waiver-modal-error">
                  {modal.error}
                </div>
              )}

              <div className="form-row-2">
                <div className="form-field">
                  <label htmlFor="waiver-kind-select">豁免类型</label>
                  <select
                    id="waiver-kind-select"
                    value={kind}
                    disabled={modal.submitting}
                    data-testid="waiver-kind-select"
                    onChange={(e) => handleKindChange(e.target.value as InitiativeWaiverKind)}
                  >
                    <option value="stage">前置阶段豁免 (stage)</option>
                    <option value="structure">结构校验豁免 (structure)</option>
                    <option value="eval">冷上下文评测豁免 (eval)</option>
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="waiver-target-select">豁免目标</label>
                  <select
                    id="waiver-target-select"
                    value={target}
                    disabled={modal.submitting}
                    data-testid="waiver-target-select"
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    {targetOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {kind !== 'stage' && modal.targetSha256 && (
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                  绑定文档摘要 SHA-256: {modal.targetSha256.slice(0, 16)}…（文档变更后豁免自动失效）
                </div>
              )}

              <div className="form-field">
                <label htmlFor="waiver-reason-input">人工豁免理由（必填，记录审计日志）*</label>
                <textarea
                  id="waiver-reason-input"
                  value={reason}
                  disabled={modal.submitting}
                  placeholder="例如：紧急修复已知边界 bug，发起人确认跳过前置阶段 / 缺 python3 环境已人工核对文档结构…"
                  data-testid="waiver-reason-input"
                  onChange={(e) => setReason(e.target.value)}
                  onCompositionStart={() => {
                    isComposingRef.current = true
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      const nativeComposing = Boolean((e.nativeEvent as KeyboardEvent).isComposing)
                      if (isComposingRef.current || nativeComposing || e.keyCode === 229) return
                      e.preventDefault()
                      if (reason.trim()) {
                        onSubmit({
                          kind,
                          target,
                          targetSha256: kind === 'stage' ? null : modal.targetSha256,
                          reason: reason.trim(),
                        })
                      }
                    }
                  }}
                  style={{
                    minHeight: 74,
                    border: '1px solid var(--line-strong)',
                    borderRadius: 6,
                    background: 'var(--bg)',
                    padding: '7px 9px',
                    fontSize: 12.5,
                    resize: 'vertical',
                  }}
                />
              </div>
            </>
          )}
        </div>

        <div className="m-foot">
          {modal.resultHeader ? (
            <button
              type="button"
              className="flat-btn primary"
              onClick={onClose}
              data-testid="waiver-done-btn"
            >
              完成
            </button>
          ) : (
            <>
              <button
                type="button"
                className="flat-btn"
                disabled={modal.submitting}
                onClick={onClose}
                data-testid="waiver-cancel-btn"
              >
                取消
              </button>
              <button
                type="submit"
                className="flat-btn primary"
                disabled={modal.submitting || !reason.trim()}
                data-testid="waiver-confirm-btn"
              >
                {modal.submitting ? '写入审计记录中…' : '确认记录显式豁免'}
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  )
}

export const WaiverModal: React.FC<WaiverModalProps> = (props) => {
  if (!props.modal.open) return null
  return <WaiverModalBody key={props.modal.idempotencyId} {...props} />
}

export interface DeliverableRecoveryModalProps {
  modal: RecoveryModalState
  onClose: () => void
  onSubmit: (input: {
    action: DeliverableRecoveryAction
    upstreamDeliverableId?: string
    reason?: string
  }) => void
}

const DeliverableRecoveryModalBody: React.FC<DeliverableRecoveryModalProps> = ({
  modal,
  onClose,
  onSubmit,
}) => {
  const deliverable = modal.deliverable
  const isBaseDrift =
    deliverable?.status === 'blocked_base_drift' ||
    modal.baseDrift?.state === 'conflicting_drift'

  const [action, setAction] = useState<DeliverableRecoveryAction>(
    isBaseDrift ? 'waive_base_drift' : 'retry_upstream',
  )
  const [upstreamId, setUpstreamId] = useState<string>(modal.upstreamOptions[0] ?? '')
  const [reason, setReason] = useState('')
  const isComposingRef = useRef(false)

  if (!deliverable) return null

  const needsReason = action === 'waive_base_drift' || action === 'waive_dependency'
  const canConfirm = !modal.submitting && (!needsReason || Boolean(reason.trim()))

  const actionOptions: Array<{
    value: DeliverableRecoveryAction
    label: string
    desc: string
  }> = isBaseDrift
    ? [
        {
          value: 'waive_base_drift',
          label: '显式确认带基线冲突风险继续启动',
          desc: modal.preSpawn
            ? '写入 base_drift 审计豁免并刷新派单预检，随后可继续确认派生 Wave-1 工单。'
            : '写入 base_drift 审计豁免并按当前最新远端基线解锁启动该交付单元。',
        },
        {
          value: 'reopen_design',
          label: '回退 Design 重新评估基线',
          desc: modal.preSpawn
            ? '暂不派单，关闭弹窗并聚焦主题 Design 输入框以重新对齐最新基线变更。'
            : '暂不启动编码工单，回到探索设计阶段对齐最新基线变更。',
        },
        {
          value: 'retry_unlock',
          label: modal.preSpawn ? '重新预检并检测基线冲突' : '重新校验并尝试解锁',
          desc: modal.preSpawn
            ? '当你已手动同步远端基线或调整分支后，重新执行计划预检确认冲突状态。'
            : '当你已手动同步或解决基线冲突后，重新执行前置校验并解锁。',
        },
      ]
    : [
        {
          value: 'retry_upstream',
          label: '重试 / 替换异常终止的上游交付单元',
          desc: '为未合并即关闭/停止的上游重新派生替代工单，合并后自动解锁本交付单元。',
        },
        {
          value: 'waive_dependency',
          label: '显式解除上游依赖并继续',
          desc: '记录 dependency 人工豁免，不再等待该上游合并并立即尝试解锁本交付单元。',
        },
        {
          value: 'retry_unlock',
          label: '重新检查依赖状态并解锁',
          desc: '上游已手动处理完成时重新执行确定性解锁对账。',
        },
        {
          value: 'reopen_design',
          label: '回退 Design 重新调整计划',
          desc: '暂停当前下游解锁并交由 Design 重构依赖关系。',
        },
      ]

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canConfirm) return
    onSubmit({
      action,
      ...(upstreamId && (action === 'retry_upstream' || action === 'waive_dependency')
        ? { upstreamDeliverableId: upstreamId }
        : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recovery-modal-title"
      data-testid="recovery-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 500 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="recovery-modal-title">
            {isBaseDrift
              ? `基线冲突裁决 · ${deliverable.deliverableId}`
              : `上游阻塞恢复 · ${deliverable.deliverableId}`}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          <div className="kv">
            <div className="kv-k">交付单元</div>
            <div className="mono">
              <strong>{deliverable.deliverableId}</strong> · {deliverable.summary}
            </div>
            <div className="kv-k">当前状态</div>
            <div>
              <span className="count-pill red mono">{deliverable.status}</span>
            </div>
            {deliverable.blockedReason && (
              <>
                <div className="kv-k">阻塞原因</div>
                <div style={{ color: 'var(--red)', fontSize: 12.5 }}>{deliverable.blockedReason}</div>
              </>
            )}
            {modal.baseDrift && (
              <>
                <div className="kv-k">基线变化</div>
                <div className="mono" style={{ fontSize: 12 }}>
                  {modal.baseDrift.plannedBaseCommit?.slice(0, 7) ?? '—'} →{' '}
                  {modal.baseDrift.actualBaseCommit?.slice(0, 7) ?? '—'}
                  {modal.baseDrift.baseBranch ? ` (${modal.baseDrift.baseBranch})` : ''}
                </div>
                {modal.baseDrift.conflictingFiles.length > 0 && (
                  <>
                    <div className="kv-k">冲突文件</div>
                    <div className="mono" style={{ fontSize: 12, color: 'var(--red)' }}>
                      {modal.baseDrift.conflictingFiles.join(', ')}
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          {modal.error && (
            <div className="doc-banner danger" data-testid="recovery-modal-error">
              {modal.error}
            </div>
          )}

          <div className="recovery-options">
            {actionOptions.map((opt) => (
              <label
                key={opt.value}
                className={`recovery-opt ${action === opt.value ? 'selected' : ''}`}
                data-testid={`recovery-option-${opt.value}`}
              >
                <input
                  type="radio"
                  name="recovery-action"
                  value={opt.value}
                  checked={action === opt.value}
                  disabled={modal.submitting}
                  onChange={() => setAction(opt.value)}
                />
                <div className="recovery-opt-text">
                  <div style={{ fontWeight: 500, fontSize: 13 }}>{opt.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{opt.desc}</div>
                </div>
              </label>
            ))}
          </div>

          {!isBaseDrift &&
            modal.upstreamOptions.length > 0 &&
            (action === 'retry_upstream' || action === 'waive_dependency') && (
              <div className="form-field">
                <label htmlFor="recovery-upstream-select">目标上游交付单元</label>
                <select
                  id="recovery-upstream-select"
                  value={upstreamId}
                  disabled={modal.submitting}
                  data-testid="recovery-upstream-select"
                  onChange={(e) => setUpstreamId(e.target.value)}
                >
                  {modal.upstreamOptions.map((up) => (
                    <option key={up} value={up}>
                      {up}
                    </option>
                  ))}
                </select>
              </div>
            )}

          {needsReason && (
            <div className="form-field">
              <label htmlFor="recovery-reason-input">人工裁决理由（必填，记录审计）*</label>
              <textarea
                id="recovery-reason-input"
                value={reason}
                disabled={modal.submitting}
                placeholder="请说明确认承担冲突/跳过上游依赖的依据…"
                data-testid="recovery-reason-input"
                onChange={(e) => setReason(e.target.value)}
                onCompositionStart={() => {
                  isComposingRef.current = true
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false
                }}
                style={{
                  minHeight: 68,
                  border: '1px solid var(--line-strong)',
                  borderRadius: 6,
                  background: 'var(--bg)',
                  padding: '7px 9px',
                  fontSize: 12.5,
                  resize: 'vertical',
                }}
              />
            </div>
          )}
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="recovery-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className="flat-btn primary"
            disabled={!canConfirm}
            data-testid="recovery-confirm-btn"
          >
            {modal.submitting ? '提交裁决中…' : '确认执行恢复裁决'}
          </button>
        </div>
      </form>
    </div>
  )
}

export const DeliverableRecoveryModal: React.FC<DeliverableRecoveryModalProps> = (props) => {
  if (!props.modal.open || !props.modal.deliverable) return null
  return <DeliverableRecoveryModalBody key={props.modal.idempotencyId} {...props} />
}

// ================= MVP-2 MODALS =================

export interface RevisionActionModalProps {
  modal: RevisionModalState
  onClose: () => void
  onSubmit: (input: { draftStage?: RevisionDraftStage; reason?: string }) => void
}

const RevisionActionModalBody: React.FC<RevisionActionModalProps> = ({
  modal,
  onClose,
  onSubmit,
}) => {
  const [draftStage, setDraftStage] = useState<RevisionDraftStage>(modal.defaultDraftStage)
  const [reason, setReason] = useState<string>(modal.defaultReason)
  const isComposingRef = useRef(false)

  const isCreate = modal.mode === 'create'

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (modal.submitting) return
    onSubmit({
      ...(isCreate ? { draftStage } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="revision-modal-title"
      data-testid="revision-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 480 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="revision-modal-title">
            {isCreate
              ? `发起新设计修订草稿（基于 ${modal.activeRevisionId ?? 'rev-1'}）`
              : `取消修订草稿并原子还原（${modal.draftRevisionId ?? 'draft'}）`}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          {isCreate ? (
            <>
              <div className="doc-banner warn" data-testid="revision-create-notice">
                <div>
                  发起新修订草稿后，宿主将<strong>立即冻结</strong>旧版{' '}
                  <code className="mono">{modal.activeRevisionId ?? 'rev-1'}</code>{' '}
                  尚未派发下游交付单元的自动解锁（<code className="mono">downstreamFrozen = true</code>）。
                  所有已派发且在途（运行中/已暂停）的工单仍保持旧版快照与 Mandate 100% 不可变。
                </div>
              </div>

              {modal.error && (
                <div className="doc-banner danger" data-testid="revision-modal-error">
                  {modal.error}
                </div>
              )}

              <div className="form-field">
                <label htmlFor="revision-draft-stage-select">起草起始阶段 (draftStage)</label>
                <select
                  id="revision-draft-stage-select"
                  value={draftStage}
                  disabled={modal.submitting}
                  data-testid="revision-draft-stage-select"
                  onChange={(e) => setDraftStage(e.target.value as RevisionDraftStage)}
                >
                  <option value="spec">spec（修改技术规格与接口设计）</option>
                  <option value="plan">plan（调整实施拆解与交付图谱）</option>
                  <option value="intent">intent（调整核心意图与边界）</option>
                  <option value="awaiting_approval">awaiting_approval（仅待重审重批）</option>
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="revision-reason-input">修订说明（可选，记录修订审计链）</label>
                <textarea
                  id="revision-reason-input"
                  value={reason}
                  disabled={modal.submitting}
                  placeholder="例如：根据 Verifier 漂移核查结论，将受保护面接口调整纳入 rev-2 规格…"
                  data-testid="revision-reason-input"
                  onChange={(e) => setReason(e.target.value)}
                  onCompositionStart={() => {
                    isComposingRef.current = true
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      const nativeComposing = Boolean((e.nativeEvent as KeyboardEvent).isComposing)
                      if (isComposingRef.current || nativeComposing || e.keyCode === 229) return
                      e.preventDefault()
                      onSubmit({
                        draftStage,
                        ...(reason.trim() ? { reason: reason.trim() } : {}),
                      })
                    }
                  }}
                  className="modal-textarea"
                />
              </div>
            </>
          ) : (
            <>
              <div className="doc-banner danger" data-testid="revision-cancel-notice">
                <div>
                  确认放弃未批准草稿 <strong className="mono">{modal.draftRevisionId}</strong>？
                  宿主将从冻结的 <code className="mono">{modal.activeRevisionId ?? 'rev-1'}</code>{' '}
                  快照<strong>按字节原子还原</strong> <code className="mono">docs/initiatives/{modal.slug}/</code>{' '}
                  下的全部文档（删除仅属草稿的新增文件），并立即解除下游解锁冻结。
                </div>
              </div>

              {modal.error && (
                <div className="doc-banner danger" data-testid="revision-modal-error">
                  {modal.error}
                </div>
              )}

              <div className="form-field">
                <label htmlFor="revision-cancel-reason-input">放弃原因（可选）</label>
                <textarea
                  id="revision-cancel-reason-input"
                  value={reason}
                  disabled={modal.submitting}
                  placeholder="例如：暂维持 rev-1 原方案完成当前里程碑…"
                  data-testid="revision-reason-input"
                  onChange={(e) => setReason(e.target.value)}
                  onCompositionStart={() => {
                    isComposingRef.current = true
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false
                  }}
                  className="modal-textarea"
                />
              </div>
            </>
          )}
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="revision-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className={`flat-btn ${isCreate ? 'primary' : 'danger'}`}
            disabled={modal.submitting}
            data-testid="revision-confirm-btn"
          >
            {modal.submitting
              ? isCreate
                ? '创建修订草稿中…'
                : '原子还原中…'
              : isCreate
                ? '确认发起新修订草稿'
                : '确认放弃草稿并原子还原'}
          </button>
        </div>
      </form>
    </div>
  )
}

export const RevisionActionModal: React.FC<RevisionActionModalProps> = (props) => {
  if (!props.modal.open) return null
  return <RevisionActionModalBody key={props.modal.idempotencyId} {...props} />
}

export interface SupersedeTicketModalProps {
  modal: SupersedeModalState
  onClose: () => void
  onConfirm: (input: { reason: string; includePriorPatch: boolean }) => void
}

const SupersedeTicketModalBody: React.FC<SupersedeTicketModalProps> = ({
  modal,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState('')
  const [includePriorPatch, setIncludePriorPatch] = useState(true)
  const isComposingRef = useRef(false)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!reason.trim() || modal.submitting) return
    onConfirm({ reason: reason.trim(), includePriorPatch })
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="supersede-modal-title"
      data-testid="supersede-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 500 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="supersede-modal-title">显式替换旧单建新单 · 二次确认</span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          <div className="doc-banner warn" data-testid="supersede-pr-notice">
            <div>
              <strong>重要安全承诺（BR-005 / SEC-005）：</strong>
              旧工单 <code className="mono">{modal.ticketId}</code> 将严格按{' '}
              <code className="mono">stop</code> 语义终止并记录 <code className="mono">supersededBy</code>{' '}
              替代链；<strong>既有远端 GitHub PR 与远端分支绝不会自动关闭或删除</strong>，保留由你在 GitHub 自行核对关闭。
            </div>
          </div>

          <div className="kv">
            <div className="kv-k">旧工单</div>
            <div className="mono">
              <strong>{modal.ticketId}</strong> · {modal.ticketTitle}
            </div>
            {modal.deliverableId && (
              <>
                <div className="kv-k">交付单元</div>
                <div className="mono">{modal.deliverableId}</div>
              </>
            )}
            <div className="kv-k">修订切换</div>
            <div className="mono">
              {modal.oldRevisionId ?? 'rev-1'} → <strong>{modal.targetRevisionId}</strong>
            </div>
          </div>

          {modal.error && (
            <div className="doc-banner danger" data-testid="supersede-modal-error">
              {modal.error}
            </div>
          )}

          <label className="mvp2-check-row" data-testid="supersede-prior-patch-label">
            <input
              type="checkbox"
              checked={includePriorPatch}
              disabled={modal.submitting}
              data-testid="supersede-include-patch-checkbox"
              onChange={(e) => setIncludePriorPatch(e.target.checked)}
            />
            <div>
              <div style={{ fontWeight: 500, fontSize: 12.5 }}>
                附带旧单脱敏只读改动参考（<code className="mono">/handoff/prior-attempt/patch.diff</code>）
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                导出旧工作区脱敏 diff（上限 256 KiB、权限 0600）以只读方式挂入新单供参考，绝不修改旧单分支。
              </div>
            </div>
          </label>

          <div className="form-field">
            <label htmlFor="supersede-reason-input">替换理由（必填，记录替代审计链）*</label>
            <textarea
              id="supersede-reason-input"
              value={reason}
              disabled={modal.submitting}
              placeholder={`例如：采用 ${modal.targetRevisionId} 新接口契约重新实施，旧 PR 保留人工关闭`}
              data-testid="supersede-reason-input"
              onChange={(e) => setReason(e.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  const nativeComposing = Boolean((e.nativeEvent as KeyboardEvent).isComposing)
                  if (isComposingRef.current || nativeComposing || e.keyCode === 229) return
                  e.preventDefault()
                  if (reason.trim()) {
                    onConfirm({ reason: reason.trim(), includePriorPatch })
                  }
                }
              }}
              className="modal-textarea"
            />
          </div>
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="supersede-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className="flat-btn primary"
            disabled={modal.submitting || !reason.trim()}
            data-testid="supersede-confirm-btn"
          >
            {modal.submitting ? '终止旧单并建新单中…' : `确认终止旧单并按 ${modal.targetRevisionId} 建新单`}
          </button>
        </div>
      </form>
    </div>
  )
}

export const SupersedeTicketModal: React.FC<SupersedeTicketModalProps> = (props) => {
  if (!props.modal.open) return null
  return <SupersedeTicketModalBody key={props.modal.idempotencyId} {...props} />
}

export interface IntegrationBranchModalProps {
  modal: IntegrationBranchModalState
  onClose: () => void
  onConfirm: (input: {
    action: 'create' | 'attach' | 'disable'
    branch?: string
    baseCommit?: string
  }) => void
}

const IntegrationBranchModalBody: React.FC<IntegrationBranchModalProps> = ({
  modal,
  onClose,
  onConfirm,
}) => {
  const defaultBranch = modal.currentBranch || `initiative/${modal.slug}`
  const [action, setAction] = useState<'create' | 'attach' | 'disable'>(
    modal.currentMode !== 'none' ? 'attach' : 'create',
  )
  const [branch, setBranch] = useState(defaultBranch)
  const [baseCommit, setBaseCommit] = useState('')
  const [confirmedTriple, setConfirmedTriple] = useState(false)

  const trimmedBranch = branch.trim()
  const missingGrantForCreate = action === 'create' && !modal.remoteWrites
  const missingAccount = action !== 'disable' && !modal.githubAccount
  const canConfirm =
    !modal.submitting &&
    (action === 'disable'
      ? true
      : !missingGrantForCreate &&
        !missingAccount &&
        Boolean(trimmedBranch) &&
        confirmedTriple)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canConfirm) return
    onConfirm({
      action,
      ...(action !== 'disable' ? { branch: trimmedBranch } : {}),
      ...(action === 'create' && baseCommit.trim() ? { baseCommit: baseCommit.trim() } : {}),
    })
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ib-modal-title"
      data-testid="integration-branch-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 520 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="ib-modal-title">远端集成分支模式 · 二次确认</span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          <div style={{ fontSize: 12.5, color: 'var(--text-2)' }}>
            开启后，子交付单元向集成分支提独立 PR；全部合入且通过门禁后，宿主自动解锁收口发布工单{' '}
            <code className="mono">D-RELEASE</code> 向默认分支提最终发布 PR。
          </div>

          <div className="ib-mode-tabs" role="radiogroup" aria-label="集成分支操作模式">
            <button
              type="button"
              className={`file-chip ${action === 'create' ? 'active' : ''}`}
              disabled={modal.submitting}
              onClick={() => {
                setAction('create')
                setConfirmedTriple(false)
              }}
              data-testid="ib-mode-create"
            >
              创建远端集成分支
            </button>
            <button
              type="button"
              className={`file-chip ${action === 'attach' ? 'active' : ''}`}
              disabled={modal.submitting}
              onClick={() => {
                setAction('attach')
                setConfirmedTriple(false)
              }}
              data-testid="ib-mode-attach"
            >
              绑定预建远端分支
            </button>
            {modal.currentMode !== 'none' && (
              <button
                type="button"
                className={`file-chip ${action === 'disable' ? 'active' : ''}`}
                disabled={modal.submitting}
                onClick={() => setAction('disable')}
                data-testid="ib-mode-disable"
              >
                停用集成分支
              </button>
            )}
          </div>

          {missingGrantForCreate && (
            <div className="doc-banner danger" data-testid="ib-no-grant-warning">
              <div>
                <strong>未开启有效远端写入授权（grant）：</strong>
                当前仓库 <code className="mono">{modal.repository}</code> 的{' '}
                <code className="mono">remoteWrites = false</code>，已禁用宿主创建远端集成分支（保证零远端写操作）。
                请先在顶部栏完成 <code className="mono">grant</code> 核验授权，或切换为「绑定预建远端分支」。
              </div>
            </div>
          )}

          {missingAccount && (
            <div className="doc-banner danger" data-testid="ib-no-account-warning">
              <div>
                <strong>未配置专用 GitHub 账号：</strong>
                当前仓库缺少专用 <code className="mono">gh</code> 账号配置（<code className="mono">GITHUB_NOT_CONFIGURED</code>），无法执行远端集成分支确认。
              </div>
            </div>
          )}

          {modal.error && (
            <div className="doc-banner danger" data-testid="ib-modal-error">
              {modal.error}
            </div>
          )}

          {action === 'disable' ? (
            <div className="doc-banner warn">
              <div>
                确认停用当前集成分支 <code className="mono">{modal.currentBranch}</code>？
                停用仅解除宿主配置（<strong>不会删除远端分支</strong>），后续未派发子工单将直接向默认分支提 PR。
              </div>
            </div>
          ) : (
            <>
              <div className="form-field">
                <label htmlFor="ib-branch-input">目标集成分支名称 *</label>
                <input
                  id="ib-branch-input"
                  type="text"
                  value={branch}
                  disabled={modal.submitting}
                  placeholder={`initiative/${modal.slug}`}
                  data-testid="ib-branch-input"
                  onChange={(e) => {
                    setBranch(e.target.value)
                    setConfirmedTriple(false)
                  }}
                />
              </div>

              {action === 'create' && (
                <div className="form-field">
                  <label htmlFor="ib-base-commit-input">基准提交 SHA（可选，40 位十六进制；留空取远端默认分支 HEAD）</label>
                  <input
                    id="ib-base-commit-input"
                    type="text"
                    value={baseCommit}
                    disabled={modal.submitting}
                    placeholder="可选 40-char commit SHA"
                    data-testid="ib-base-commit-input"
                    onChange={(e) => setBaseCommit(e.target.value)}
                  />
                </div>
              )}

              <div className="ib-confirm-box" data-testid="ib-confirm-summary">
                <div className="ib-confirm-title">
                  {action === 'create'
                    ? '远端写操作二次确认载荷（BR-008 / SEC-005）'
                    : '远端分支绑定确认载荷'}
                </div>
                <div className="kv">
                  <div className="kv-k">完整仓库名</div>
                  <div className="mono" data-testid="ib-confirm-repo">
                    <strong>{modal.repository}</strong>
                  </div>
                  <div className="kv-k">专用账号</div>
                  <div className="mono" data-testid="ib-confirm-account">
                    <strong>{modal.githubAccount || '未配置'}</strong>
                  </div>
                  <div className="kv-k">目标分支</div>
                  <div className="mono" data-testid="ib-confirm-branch">
                    <strong>{trimmedBranch || '（请填写分支名）'}</strong>
                  </div>
                  <div className="kv-k">写入授权</div>
                  <div>
                    <span className={`count-pill ${modal.remoteWrites ? 'green' : 'red'}`}>
                      {modal.remoteWrites ? 'grant 已开启' : 'grant 未开启'}
                    </span>
                  </div>
                </div>
              </div>

              <label className="mvp2-check-row">
                <input
                  type="checkbox"
                  checked={confirmedTriple}
                  disabled={modal.submitting || missingGrantForCreate || missingAccount || !trimmedBranch}
                  data-testid="ib-double-confirm-checkbox"
                  onChange={(e) => setConfirmedTriple(e.target.checked)}
                />
                <span style={{ fontSize: 12.5 }}>
                  我已核对完整仓库名 <code className="mono">{modal.repository}</code>、专用账号{' '}
                  <code className="mono">{modal.githubAccount || '—'}</code> 与目标分支{' '}
                  <code className="mono">{trimmedBranch || '—'}</code>，确认
                  {action === 'create' ? '由宿主创建远端集成分支' : '绑定该预建远端分支'}。
                </span>
              </label>
            </>
          )}
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="ib-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className={`flat-btn ${action === 'disable' ? 'danger' : 'primary'}`}
            disabled={!canConfirm}
            data-testid="ib-confirm-btn"
          >
            {modal.submitting
              ? '执行中…'
              : action === 'create'
                ? '确认创建远端集成分支'
                : action === 'attach'
                  ? '确认绑定预建分支'
                  : '确认停用集成分支'}
          </button>
        </div>
      </form>
    </div>
  )
}

export const IntegrationBranchModal: React.FC<IntegrationBranchModalProps> = (props) => {
  if (!props.modal.open) return null
  return <IntegrationBranchModalBody key={props.modal.idempotencyId} {...props} />
}

export interface VerifyWaiverModalProps {
  modal: VerifyWaiverModalState
  onClose: () => void
  onConfirm: (reason: string) => void
}

const VerifyWaiverModalBody: React.FC<VerifyWaiverModalProps> = ({
  modal,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState('')
  const isComposingRef = useRef(false)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!reason.trim() || modal.submitting) return
    onConfirm(reason.trim())
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="verify-waiver-title"
      data-testid="verify-waiver-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 480 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="verify-waiver-title">显式豁免两段式独立验证 · 审计签核</span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          <div className="doc-banner warn">
            <div>
              豁免仅绑定当前提交指纹（<code className="mono">commit / tree / bundleSha256</code>），
              任何新提交均会自动使豁免失效；豁免记录永久写入 SQLite 审计表，模型绝不可自行豁免。
            </div>
          </div>

          <div className="kv">
            <div className="kv-k">目标工单</div>
            <div className="mono">
              <strong>{modal.ticketId}</strong>
            </div>
            {modal.commit && (
              <>
                <div className="kv-k">Commit</div>
                <div className="mono">{modal.commit.slice(0, 12)}</div>
              </>
            )}
            {modal.tree && (
              <>
                <div className="kv-k">Tree</div>
                <div className="mono">{modal.tree.slice(0, 12)}</div>
              </>
            )}
            {modal.bundleSha256 && (
              <>
                <div className="kv-k">Plan Bundle</div>
                <div className="mono">{modal.bundleSha256.slice(0, 12)}</div>
              </>
            )}
          </div>

          {modal.error && (
            <div className="doc-banner danger" data-testid="verify-waiver-error">
              {modal.error}
            </div>
          )}

          <div className="form-field">
            <label htmlFor="verify-waiver-reason-input">人工豁免理由（必填，记录审计）*</label>
            <textarea
              id="verify-waiver-reason-input"
              value={reason}
              disabled={modal.submitting}
              placeholder="例如：本机 Docker 暂不可用，发起人已在本地人工复核 diff 与测试结果，确认放行…"
              data-testid="verify-waiver-reason-input"
              onChange={(e) => setReason(e.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  const nativeComposing = Boolean((e.nativeEvent as KeyboardEvent).isComposing)
                  if (isComposingRef.current || nativeComposing || e.keyCode === 229) return
                  e.preventDefault()
                  if (reason.trim()) onConfirm(reason.trim())
                }
              }}
              className="modal-textarea"
            />
          </div>
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="verify-waiver-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className="flat-btn primary"
            disabled={modal.submitting || !reason.trim()}
            data-testid="verify-waiver-confirm-btn"
          >
            {modal.submitting ? '写入豁免记录中…' : '确认显式豁免验证'}
          </button>
        </div>
      </form>
    </div>
  )
}

export const VerifyWaiverModal: React.FC<VerifyWaiverModalProps> = (props) => {
  if (!props.modal.open) return null
  return <VerifyWaiverModalBody key={props.modal.idempotencyId} {...props} />
}

export interface AddProjectModalProps {
  modal: AddProjectModalState
  onClose: () => void
  onPickDir: () => Promise<string | null>
  onProbeDir: (dir: string) => Promise<unknown>
  onSubmit: (payload: AddRepoPayload, activateNow: boolean) => void
}

export const AddProjectModal: React.FC<AddProjectModalProps> = ({
  modal,
  onClose,
  onPickDir,
  onProbeDir,
  onSubmit,
}) => {
  const [repoDir, setRepoDir] = useState('')
  const [repository, setRepository] = useState('')
  const [repoTouched, setRepoTouched] = useState(false)
  const [actor, setActor] = useState('')
  const [codex, setCodex] = useState('')
  const [image, setImage] = useState('')
  const [provider, setProvider] = useState<'openai' | 'deepseek'>('openai')
  const [modelKeyEnv, setModelKeyEnv] = useState('OPENAI_API_KEY')
  const [prepareKind, setPrepareKind] = useState<'git' | 'empty' | 'command'>('git')
  const [baseBranch, setBaseBranch] = useState('')
  const [prepareCmd, setPrepareCmd] = useState('')
  const [allowText, setAllowText] = useState('')
  const [mainModel, setMainModel] = useState('')
  const [workerModel, setWorkerModel] = useState('')
  const [designModel, setDesignModel] = useState('')
  const [ghAccount, setGhAccount] = useState('')
  const [ghBin, setGhBin] = useState('')
  const [ghConfigDir, setGhConfigDir] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [activateNow, setActivateNow] = useState(true)
  const [initialized, setInitialized] = useState(false)

  useEffect(() => {
    if (!modal.open) {
      setRepoDir('')
      setRepository('')
      setRepoTouched(false)
      setActor('')
      setCodex('')
      setImage('')
      setProvider('openai')
      setModelKeyEnv('OPENAI_API_KEY')
      setPrepareKind('git')
      setBaseBranch('')
      setPrepareCmd('')
      setAllowText('')
      setMainModel('')
      setWorkerModel('')
      setDesignModel('')
      setGhAccount('')
      setGhBin('')
      setGhConfigDir('')
      setAdvancedOpen(false)
      setActivateNow(true)
      setInitialized(false)
      return
    }
    if (modal.defaults && !initialized) {
      setActor(modal.defaults.actor)
      setCodex(modal.defaults.codex)
      setImage(modal.defaults.image)
      setProvider(modal.defaults.provider)
      setModelKeyEnv(modal.defaults.modelKeyEnv)
      setGhBin(modal.defaults.gh)
      setInitialized(true)
    }
  }, [modal.open, modal.defaults, initialized])

  useEffect(() => {
    if (!modal.open || !modal.probe?.valid) return
    if (modal.probe.repoDir) setRepoDir(modal.probe.repoDir)
    if (modal.probe.suggestedRepository && !repoTouched) {
      setRepository(modal.probe.suggestedRepository)
    }
    if (modal.probe.suggestedPrepareKind) {
      setPrepareKind(modal.probe.suggestedPrepareKind)
    }
  }, [modal.open, modal.probe, repoTouched])

  if (!modal.open) return null

  const readonlyBlocked = modal.defaults ? !modal.defaults.canManageBindings : false
  const canSubmit =
    !readonlyBlocked &&
    !modal.loadingDefaults &&
    !modal.submitting &&
    Boolean(repoDir.trim()) &&
    Boolean(repository.trim()) &&
    Boolean(actor.trim()) &&
    Boolean(codex.trim()) &&
    Boolean(image.trim()) &&
    Boolean(modelKeyEnv.trim()) &&
    !modal.probe?.alreadyBound

  const handlePick = async () => {
    const picked = await onPickDir()
    if (picked) {
      setRepoDir(picked)
      setRepoTouched(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    const allow = allowText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean)

    const payload: AddRepoPayload = {
      repository: repository.trim(),
      repoDir: repoDir.trim(),
      actor: actor.trim(),
      image: image.trim(),
      codex: codex.trim(),
      provider,
      modelKeyEnv: modelKeyEnv.trim(),
      prepare:
        prepareKind === 'git'
          ? baseBranch.trim()
            ? { kind: 'git', baseBranch: baseBranch.trim() }
            : { kind: 'git' }
          : prepareKind === 'empty'
            ? { kind: 'empty' }
            : { kind: 'command', command: prepareCmd.trim() },
      ...(allow.length > 0 ? { allow } : {}),
      ...(mainModel.trim() ? { mainModel: mainModel.trim() } : {}),
      ...(workerModel.trim() ? { workerModel: workerModel.trim() } : {}),
      ...(designModel.trim() ? { designModel: designModel.trim() } : {}),
      ...(ghAccount.trim() || ghConfigDir.trim()
        ? {
            github: {
              repo: repository.trim(),
              account: ghAccount.trim(),
              gh: ghBin.trim(),
              configDir: ghConfigDir.trim(),
            },
          }
        : {}),
    }
    onSubmit(payload, activateNow)
  }

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-project-modal-title"
      data-testid="add-project-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <form className="modal" style={{ maxWidth: 560 }} onSubmit={handleSubmit}>
        <div className="m-head">
          <span id="add-project-modal-title">添加本地项目</span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="m-body">
          {modal.loadingDefaults ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-2)', padding: '8px 0' }}>
              <span className="spin" />
              <span>正在探测本机环境与受信任配置目录…</span>
            </div>
          ) : (
            <>
              {modal.defaults?.writableDir && modal.defaults.canManageBindings && (
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  将以 <code className="mono">0600</code> 权限保存至{' '}
                  <code className="mono">{modal.defaults.writableDir}</code>，仅写入绑定配置，不改动代码目录。
                </div>
              )}

              {modal.error && (
                <div
                  style={{
                    padding: '9px 11px',
                    borderRadius: 6,
                    background: 'var(--red-bg)',
                    color: 'var(--red)',
                    fontSize: 12.5,
                  }}
                  data-testid="add-project-error"
                >
                  {modal.error}
                </div>
              )}

              <div className="form-field">
                <label htmlFor="add-repo-dir">本地项目目录 *</label>
                <div className="form-inline">
                  <input
                    id="add-repo-dir"
                    type="text"
                    className="mono"
                    value={repoDir}
                    disabled={modal.submitting || readonlyBlocked}
                    placeholder="/Users/you/workspace/my-project"
                    data-testid="add-repo-dir-input"
                    onChange={(e) => setRepoDir(e.target.value)}
                    onBlur={() => {
                      if (repoDir.trim()) void onProbeDir(repoDir)
                    }}
                  />
                  {modal.defaults?.pickerSupported !== false && (
                    <button
                      type="button"
                      className="flat-btn"
                      disabled={modal.picking || modal.submitting || readonlyBlocked}
                      onClick={() => void handlePick()}
                      data-testid="pick-dir-btn"
                    >
                      {modal.picking ? '选择中…' : '选择文件夹…'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="flat-btn subtle"
                    disabled={modal.probing || !repoDir.trim() || modal.submitting}
                    onClick={() => void onProbeDir(repoDir)}
                    data-testid="probe-dir-btn"
                  >
                    {modal.probing ? '探测中…' : '探测'}
                  </button>
                </div>

                {modal.probe?.valid && (
                  <div
                    className={`probe-badge ${modal.probe.alreadyBound ? 'warn' : 'ok'}`}
                    data-testid="probe-result-badge"
                  >
                    {modal.probe.alreadyBound
                      ? '⚠ 该目录或仓库标识已存在绑定，请勿重复添加'
                      : modal.probe.isGitRepo
                        ? `✓ Git 仓库${modal.probe.currentBranch ? `（当前分支 ${modal.probe.currentBranch}）` : ''}`
                        : '✓ 普通本地目录（默认使用 empty 准备模式）'}
                  </div>
                )}
              </div>

              <div className="form-row-2">
                <div className="form-field">
                  <label htmlFor="add-repo-name">仓库标识 (owner/name) *</label>
                  <input
                    id="add-repo-name"
                    type="text"
                    className="mono"
                    value={repository}
                    disabled={modal.submitting || readonlyBlocked}
                    placeholder="org/my-project"
                    data-testid="add-repo-name-input"
                    onChange={(e) => {
                      setRepoTouched(true)
                      setRepository(e.target.value)
                    }}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="add-repo-actor">操作者标识 (actor) *</label>
                  <input
                    id="add-repo-actor"
                    type="text"
                    value={actor}
                    disabled={modal.submitting || readonlyBlocked}
                    placeholder="local-owner"
                    data-testid="add-repo-actor-input"
                    onChange={(e) => setActor(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-row-2">
                <div className="form-field">
                  <label htmlFor="add-repo-provider">模型提供方 *</label>
                  <select
                    id="add-repo-provider"
                    value={provider}
                    disabled={modal.submitting || readonlyBlocked}
                    data-testid="add-repo-provider-select"
                    onChange={(e) => {
                      const next = e.target.value as 'openai' | 'deepseek'
                      setProvider(next)
                      if (modelKeyEnv === 'OPENAI_API_KEY' || modelKeyEnv === 'DEEPSEEK_API_KEY') {
                        setModelKeyEnv(next === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'OPENAI_API_KEY')
                      }
                    }}
                  >
                    <option value="openai">openai</option>
                    <option value="deepseek">deepseek</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="add-repo-key-env">凭据环境变量名 *</label>
                  <input
                    id="add-repo-key-env"
                    type="text"
                    className="mono"
                    value={modelKeyEnv}
                    disabled={modal.submitting || readonlyBlocked}
                    placeholder="OPENAI_API_KEY"
                    data-testid="add-repo-key-env-input"
                    onChange={(e) => setModelKeyEnv(e.target.value)}
                  />
                </div>
              </div>

              {modal.defaults && modal.defaults.envHints.length > 0 && (
                <div className="env-chips" data-testid="env-hints">
                  {modal.defaults.envHints.map((hint) => (
                    <button
                      type="button"
                      key={hint.name}
                      className={`env-chip ${hint.configured ? 'ok' : ''} ${modelKeyEnv === hint.name ? 'active' : ''}`}
                      onClick={() => {
                        setProvider(hint.provider)
                        setModelKeyEnv(hint.name)
                      }}
                    >
                      <span className="mono">{hint.name}</span>
                      <span>{hint.configured ? '✓ 已设置' : '未检测到'}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="form-field">
                <label htmlFor="add-repo-codex">Codex 可执行文件路径 *</label>
                <input
                  id="add-repo-codex"
                  type="text"
                  className="mono"
                  value={codex}
                  disabled={modal.submitting || readonlyBlocked}
                  placeholder="/opt/homebrew/bin/codex"
                  data-testid="add-repo-codex-input"
                  onChange={(e) => setCodex(e.target.value)}
                />
              </div>

              <button
                type="button"
                className="flat-btn subtle"
                style={{ alignSelf: 'flex-start', paddingLeft: 2, fontSize: 12.5 }}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                data-testid="add-project-advanced-toggle"
              >
                {advancedOpen ? '▾ 收起高级与 GitHub 可选配置' : '▸ 展开高级与 GitHub 可选配置（镜像、准备模式、远端 PR）'}
              </button>

              {advancedOpen && (
                <div className="advanced-box" data-testid="add-project-advanced-box">
                  <div className="form-field">
                    <label htmlFor="add-repo-image">编码容器镜像 (image) *</label>
                    <input
                      id="add-repo-image"
                      type="text"
                      className="mono"
                      value={image}
                      disabled={modal.submitting || readonlyBlocked}
                      onChange={(e) => setImage(e.target.value)}
                    />
                  </div>

                  <div className="form-row-2">
                    <div className="form-field">
                      <label htmlFor="add-repo-prepare">工作区准备模式</label>
                      <select
                        id="add-repo-prepare"
                        value={prepareKind}
                        disabled={modal.submitting || readonlyBlocked}
                        onChange={(e) => setPrepareKind(e.target.value as 'git' | 'empty' | 'command')}
                      >
                        <option value="git">git（克隆/worktree）</option>
                        <option value="empty">empty（空工作区）</option>
                        <option value="command">command（自定义命令）</option>
                      </select>
                    </div>
                    {prepareKind === 'git' && (
                      <div className="form-field">
                        <label htmlFor="add-repo-branch">默认基线分支（可选）</label>
                        <input
                          id="add-repo-branch"
                          type="text"
                          className="mono"
                          value={baseBranch}
                          placeholder="留空自动使用远端默认分支"
                          disabled={modal.submitting || readonlyBlocked}
                          onChange={(e) => setBaseBranch(e.target.value)}
                        />
                      </div>
                    )}
                    {prepareKind === 'command' && (
                      <div className="form-field">
                        <label htmlFor="add-repo-prepare-cmd">准备命令 *</label>
                        <input
                          id="add-repo-prepare-cmd"
                          type="text"
                          className="mono"
                          value={prepareCmd}
                          disabled={modal.submitting || readonlyBlocked}
                          onChange={(e) => setPrepareCmd(e.target.value)}
                        />
                      </div>
                    )}
                  </div>

                  <div className="form-field">
                    <label htmlFor="add-repo-allow">容器出网白名单（可选，逗号或换行分隔）</label>
                    <input
                      id="add-repo-allow"
                      type="text"
                      className="mono"
                      value={allowText}
                      placeholder="registry.npmjs.org:443"
                      disabled={modal.submitting || readonlyBlocked}
                      onChange={(e) => setAllowText(e.target.value)}
                    />
                  </div>

                  <div className="form-row-3">
                    <div className="form-field">
                      <label htmlFor="add-main-model">Main 模型</label>
                      <input
                        id="add-main-model"
                        type="text"
                        className="mono"
                        value={mainModel}
                        placeholder="默认"
                        disabled={modal.submitting || readonlyBlocked}
                        onChange={(e) => setMainModel(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="add-worker-model">Worker 模型</label>
                      <input
                        id="add-worker-model"
                        type="text"
                        className="mono"
                        value={workerModel}
                        placeholder="默认"
                        disabled={modal.submitting || readonlyBlocked}
                        onChange={(e) => setWorkerModel(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="add-design-model">Design 模型</label>
                      <input
                        id="add-design-model"
                        type="text"
                        className="mono"
                        value={designModel}
                        placeholder="同 Main"
                        disabled={modal.submitting || readonlyBlocked}
                        onChange={(e) => setDesignModel(e.target.value)}
                      />
                    </div>
                  </div>

                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                    可选 · 远端 GitHub PR 写入配置（不填也能进行本地讨论、探索与编码）：
                  </div>
                  <div className="form-row-2">
                    <div className="form-field">
                      <label htmlFor="add-gh-account">专用 GitHub 账号</label>
                      <input
                        id="add-gh-account"
                        type="text"
                        className="mono"
                        value={ghAccount}
                        placeholder="bot-account"
                        disabled={modal.submitting || readonlyBlocked}
                        onChange={(e) => setGhAccount(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="add-gh-bin">gh 路径</label>
                      <input
                        id="add-gh-bin"
                        type="text"
                        className="mono"
                        value={ghBin}
                        placeholder="/opt/homebrew/bin/gh"
                        disabled={modal.submitting || readonlyBlocked}
                        onChange={(e) => setGhBin(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label htmlFor="add-gh-config">专用 GH_CONFIG_DIR 目录</label>
                    <input
                      id="add-gh-config"
                      type="text"
                      className="mono"
                      value={ghConfigDir}
                      placeholder="/Users/you/.config/gh-agent"
                      disabled={modal.submitting || readonlyBlocked}
                      onChange={(e) => setGhConfigDir(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12.5,
                  color: 'var(--text-2)',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={activateNow}
                  disabled={modal.submitting || readonlyBlocked}
                  onChange={(e) => setActivateNow(e.target.checked)}
                />
                <span>保存后立即连接 / 拉起该项目后台</span>
              </label>
            </>
          )}
        </div>

        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="add-project-cancel-btn"
          >
            取消
          </button>
          <button
            type="submit"
            className="flat-btn primary"
            disabled={!canSubmit}
            data-testid="add-project-submit-btn"
          >
            {modal.submitting ? '保存中…' : '保存并添加项目'}
          </button>
        </div>
      </form>
    </div>
  )
}

export interface RemoveProjectModalProps {
  modal: RemoveProjectModalState
  onClose: () => void
  onConfirm: () => void
}

export const RemoveProjectModal: React.FC<RemoveProjectModalProps> = ({
  modal,
  onClose,
  onConfirm,
}) => {
  if (!modal.open) return null

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="remove-project-modal-title"
      data-testid="remove-project-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !modal.submitting) onClose()
      }}
    >
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="m-head">
          <span id="remove-project-modal-title">移除项目绑定</span>
          <button
            type="button"
            className="icon-btn"
            disabled={modal.submitting}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>
        <div className="m-body">
          <p style={{ margin: 0 }}>
            确认从工作台移除 <strong className="mono">{modal.repository}</strong> 的项目绑定？
          </p>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)' }}>
            此操作<strong>仅删除对应的本地绑定配置文件</strong>，绝不会删除你的代码仓库文件或本地历史数据库。
          </p>
          {modal.error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                background: 'var(--red-bg)',
                color: 'var(--red)',
                fontSize: 12.5,
              }}
            >
              {modal.error}
            </div>
          )}
        </div>
        <div className="m-foot">
          <button
            type="button"
            className="flat-btn"
            disabled={modal.submitting}
            onClick={onClose}
            data-testid="remove-project-cancel-btn"
          >
            取消
          </button>
          <button
            type="button"
            className="flat-btn danger"
            disabled={modal.submitting}
            onClick={onConfirm}
            data-testid="remove-project-confirm-btn"
          >
            {modal.submitting ? '移除中…' : '确认移除绑定'}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface CommandPaletteProps {
  open: boolean
  repos: RepoSummary[]
  activeRepoKey?: string | null
  canManageBindings?: boolean
  canUseInitiatives?: boolean
  onClose: () => void
  onSelectRepo: (repoKey: string) => void
  onAddProject: () => void
  onRemoveProject?: (repoKey: string) => void
  onSwitchTab: (tab: 'doc' | 'diff' | 'ctrl' | 'trace') => void
  onOpenTrace?: () => void
  onRestartActiveRepo?: () => void
  onStopActiveRepo?: () => void
  onToggleTheme: () => void
  onOpenGrant: () => void
}

export const CommandPaletteModal: React.FC<CommandPaletteProps> = ({
  open,
  repos,
  activeRepoKey = null,
  canManageBindings = true,
  canUseInitiatives = false,
  onClose,
  onSelectRepo,
  onAddProject,
  onRemoveProject,
  onSwitchTab,
  onOpenTrace,
  onRestartActiveRepo,
  onStopActiveRepo,
  onToggleTheme,
  onOpenGrant,
}) => {
  const [query, setQuery] = useState('')

  const items = useMemo(() => {
    const all = [
      ...(canManageBindings
        ? [
            {
              id: 'repo:add',
              label: '添加项目 / 绑定本地仓库',
              tag: 'New',
              run: onAddProject,
            },
          ]
        : []),
      ...repos.map((r) => ({
        id: `repo:${r.repoKey}`,
        label: `切换仓库 · ${r.repository}`,
        tag: 'Repo',
        run: () => onSelectRepo(r.repoKey),
      })),
      ...(canManageBindings && activeRepoKey && onRemoveProject
        ? [
            {
              id: 'repo:remove-active',
              label: '移除当前项目绑定（不删代码）',
              tag: 'Repo',
              run: () => onRemoveProject(activeRepoKey),
            },
          ]
        : []),
      ...(canUseInitiatives
        ? [
            {
              id: 'tab:doc',
              label: '右侧面板 · 文档与审批',
              tag: 'Doc',
              run: () => onSwitchTab('doc'),
            },
          ]
        : []),
      {
        id: 'tab:diff',
        label: '右侧面板 · Diff 审阅',
        tag: 'Diff',
        run: () => onSwitchTab('diff'),
      },
      {
        id: 'tab:ctrl',
        label: '右侧面板 · 过程与控制',
        tag: 'Ctrl',
        run: () => onSwitchTab('ctrl'),
      },
      ...(onOpenTrace
        ? [
            {
              id: 'debug:trace',
              label: '右侧面板 · Trace 调试观测（组件 / 模型 / 工具 / 参数）',
              tag: 'Trace',
              run: onOpenTrace,
            },
          ]
        : []),
      ...(onRestartActiveRepo
        ? [
            {
              id: 'daemon:restart',
              label: '重启当前仓库后台（加载最新代码）',
              tag: 'Daemon',
              run: onRestartActiveRepo,
            },
          ]
        : []),
      ...(onStopActiveRepo
        ? [
            {
              id: 'daemon:stop',
              label: '停止当前仓库后台（释放本机进程）',
              tag: 'Daemon',
              run: onStopActiveRepo,
            },
          ]
        : []),
      {
        id: 'grant',
        label: '管理远端写入授权 (grant / revoke)',
        tag: 'SEC',
        run: onOpenGrant,
      },
      {
        id: 'theme',
        label: '切换明暗纯平主题',
        tag: 'Theme',
        run: onToggleTheme,
      },
    ]
    const q = query.trim().toLowerCase()
    return q ? all.filter((x) => x.label.toLowerCase().includes(q)) : all
  }, [
    activeRepoKey,
    canManageBindings,
    canUseInitiatives,
    onAddProject,
    onOpenGrant,
    onOpenTrace,
    onRestartActiveRepo,
    onRemoveProject,
    onSelectRepo,
    onStopActiveRepo,
    onSwitchTab,
    onToggleTheme,
    query,
    repos,
  ])

  if (!open) return null

  return (
    <div
      className="backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="命令面板"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal" style={{ maxWidth: 440 }}>
        <input
          className="cmd-in"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="切换仓库、面板或执行操作…"
        />
        <div className="cmd-list">
          {items.map((item) => (
            <button
              type="button"
              key={item.id}
              className="cmd-row"
              onClick={() => {
                onClose()
                setQuery('')
                item.run()
              }}
            >
              <span>{item.label}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                {item.tag}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
