import React, { useMemo, useState } from 'react'
import type {
  ConflictModalState,
  GrantModalState,
  SpawnModalState,
} from '../state/useWorkbenchStore.ts'
import type { InitiativeSpawnTaskInput, RepoSummary } from '../types.ts'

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
  onConfirm: (tasks: InitiativeSpawnTaskInput[]) => void
}

const SpawnTicketsModalBody: React.FC<SpawnTicketsModalProps> = ({
  modal,
  onClose,
  onConfirm,
}) => {
  const [draftTasks, setDraftTasks] = useState<InitiativeSpawnTaskInput[]>(() =>
    modal.tasks.map((t) => ({ ...t })),
  )

  const selectedCount = draftTasks.filter((t) => t.selected).length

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
      <div className="modal">
        <div className="m-head">
          <span id="spawn-modal-title">批准 Plan 并派生编码工单</span>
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
            主题 <strong>{modal.initiativeTitle}</strong>（<code className="mono">{modal.slug}</code>）·{' '}
            审批 <code className="mono">{modal.approvalId}</code> · SHA-256{' '}
            <code className="mono">{modal.docSha256.slice(0, 12)}</code>
            <br />
            勾选并可微调待经 Engine 按 <code className="mono">explicit</code> 强度派生的编码工单：
          </div>

          {modal.error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                background: 'var(--red-bg)',
                color: 'var(--red)',
                fontSize: 12.5,
              }}
              data-testid="spawn-modal-error"
            >
              {modal.error}
            </div>
          )}

          {draftTasks.map((task, idx) => (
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
          ))}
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
            disabled={modal.submitting || selectedCount === 0}
            onClick={() => onConfirm(draftTasks)}
            data-testid="spawn-confirm-btn"
          >
            {modal.submitting ? '提交 Engine 事务中…' : `确认派生工单 (${selectedCount})`}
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

export interface CommandPaletteProps {
  open: boolean
  repos: RepoSummary[]
  canUseInitiatives?: boolean
  onClose: () => void
  onSelectRepo: (repoKey: string) => void
  onSwitchTab: (tab: 'doc' | 'diff' | 'ctrl') => void
  onToggleTheme: () => void
  onOpenGrant: () => void
}

export const CommandPaletteModal: React.FC<CommandPaletteProps> = ({
  open,
  repos,
  canUseInitiatives = false,
  onClose,
  onSelectRepo,
  onSwitchTab,
  onToggleTheme,
  onOpenGrant,
}) => {
  const [query, setQuery] = useState('')

  const items = useMemo(() => {
    const all = [
      ...repos.map((r) => ({
        id: `repo:${r.repoKey}`,
        label: `切换仓库 · ${r.repository}`,
        tag: 'Repo',
        run: () => onSelectRepo(r.repoKey),
      })),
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
  }, [onOpenGrant, onSelectRepo, onSwitchTab, onToggleTheme, query, repos])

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
