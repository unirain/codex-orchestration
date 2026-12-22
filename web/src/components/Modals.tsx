import React, { useEffect, useMemo, useState } from 'react'
import type {
  AddProjectModalState,
  ConflictModalState,
  GrantModalState,
  RemoveProjectModalState,
  SpawnModalState,
} from '../state/useWorkbenchStore.ts'
import type { AddRepoPayload, InitiativeSpawnTaskInput, RepoSummary } from '../types.ts'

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
