import React from 'react'
import type {
  ConfigWarning,
  InitiativeListItem,
  RepoSummary,
  WorkbenchFault,
  WorkbenchTicket,
} from '../types.ts'

export interface SidebarProps {
  open: boolean
  repos: RepoSummary[]
  activeRepoKey: string | null
  canUseInitiatives: boolean
  initiatives: InitiativeListItem[]
  activeInitiativeId: string | null
  tickets: WorkbenchTicket[]
  activeTicketId: string | null
  activeTab: 'doc' | 'diff' | 'ctrl' | 'trace'
  faults: WorkbenchFault[]
  configWarnings: ConfigWarning[]
  configWarningsOpen: boolean
  canManageBindings?: boolean
  manageDisabledReason?: string | null
  reviewDraftCounts: Record<string, number>
  onSelectRepo: (repoKey: string) => void
  onAddProject: () => void
  onRemoveProject: (repoKey: string) => void
  onSelectInitiative: (initiativeId: string) => void
  onSelectTicket: (ticketId: string) => void
  onClearFault?: (owner: string) => void
  canClearFaults?: boolean
  onToggleConfigWarnings: () => void
  onCloseMobile?: () => void
}

function repoDot(repo: RepoSummary): string {
  if (repo.state === 'connected') return 'green'
  if (repo.state === 'starting' || repo.state === 'legacy') return 'amber'
  if (repo.state === 'error') return 'red'
  return 'dim'
}

function ticketDot(t: WorkbenchTicket): string {
  if (t.pauseCause || t.status === 'paused') return 'amber'
  if (t.status === 'running') return 'accent'
  if (t.status === 'ready' || t.status === 'completed') return 'green'
  if (t.status === 'failed' || t.status === 'blocked') return 'red'
  return 'dim'
}

function initiativeDot(init: InitiativeListItem): string {
  if (init.stage === 'archived') return 'dim'
  if (init.stage === 'executing' || init.stage === 'completed') return 'green'
  if (init.pendingApproval || init.stage === 'awaiting_approval') return 'amber'
  return 'accent'
}

export const Sidebar: React.FC<SidebarProps> = React.memo(function Sidebar({
  open,
  repos,
  activeRepoKey,
  canUseInitiatives,
  initiatives,
  activeInitiativeId,
  tickets,
  activeTicketId,
  activeTab,
  faults,
  configWarnings,
  configWarningsOpen,
  canManageBindings = true,
  manageDisabledReason = null,
  reviewDraftCounts,
  onSelectRepo,
  onAddProject,
  onRemoveProject,
  onSelectInitiative,
  onSelectTicket,
  onClearFault,
  canClearFaults = true,
  onToggleConfigWarnings,
}) {
  const showRepoSwitcher = repos.length > 1

  return (
    <aside className={`sidebar ${open ? '' : 'collapsed'}`} aria-label="侧栏导航">
      <div className="side-scroll">
        {showRepoSwitcher && (
          <div data-testid="repo-switcher">
            <div className="sec-title">
              <span>仓库</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{repos.length}</span>
                {canManageBindings && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20, fontSize: 13 }}
                    onClick={onAddProject}
                    title="添加本地项目"
                    aria-label="添加本地项目"
                  >
                    +
                  </button>
                )}
              </span>
            </div>
            {repos.map((repo) => {
              const active = repo.repoKey === activeRepoKey
              const shortName = repo.repository.includes('/')
                ? repo.repository.split('/').slice(1).join('/')
                : repo.repository
              return (
                <div key={repo.repoKey} className={`nav-row-wrap ${active ? 'active' : ''}`}>
                  <button
                    type="button"
                    className={`nav-row ${active ? 'active' : ''}`}
                    onClick={() => onSelectRepo(repo.repoKey)}
                    title={repo.repository}
                    data-testid={`repo-nav-${repo.repoKey}`}
                  >
                    <span className="nav-label">
                      <span className={`dot ${repoDot(repo)}`} />
                      <span>{shortName}</span>
                    </span>
                    <span className="nav-meta">
                      {repo.faultCount > 0 && (
                        <span className="count-pill red">!{repo.faultCount}</span>
                      )}
                      {repo.attentionCount > 0 && (
                        <span className="count-pill amber">?{repo.attentionCount}</span>
                      )}
                      {repo.faultCount === 0 &&
                        repo.attentionCount === 0 &&
                        repo.runningTickets > 0 && (
                          <span className="count-pill accent">{repo.runningTickets}</span>
                        )}
                      {repo.state === 'stopped' && (
                        <span style={{ fontSize: 11 }}>休眠</span>
                      )}
                      {repo.legacy && (
                        <span className="count-pill amber">legacy</span>
                      )}
                      {repo.state === 'error' && (
                        <span className="count-pill red">异常</span>
                      )}
                    </span>
                  </button>
                  {canManageBindings && (
                    <button
                      type="button"
                      className="nav-remove"
                      onClick={(e) => {
                        e.stopPropagation()
                        onRemoveProject(repo.repoKey)
                      }}
                      title={`移除 ${repo.repository} 绑定`}
                      aria-label={`移除 ${repo.repository} 绑定`}
                      data-testid={`repo-remove-${repo.repoKey}`}
                    >
                      ✕
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {canUseInitiatives && (
          <div data-testid="initiative-list">
            <div className="sec-title">
              <span>主题</span>
              <span>{initiatives.length}</span>
            </div>
            {initiatives.length === 0 ? (
              <div style={{ padding: '4px 10px', fontSize: 12, color: 'var(--text-3)' }}>
                暂无活跃主题
              </div>
            ) : (
              initiatives.map((init) => {
                const active = activeTab === 'doc' && init.id === activeInitiativeId
                const isRunning = Boolean(init.running)
                return (
                  <button
                    type="button"
                    key={init.id}
                    className={`nav-row ${active ? 'active' : ''}`}
                    onClick={() => onSelectInitiative(init.id)}
                    title={`${init.title} (${init.slug} · ${init.stage})`}
                    data-testid={`initiative-nav-${init.id}`}
                  >
                    <span className="nav-label">
                      {isRunning ? (
                        <span className="spin" />
                      ) : (
                        <span className={`dot ${initiativeDot(init)}`} />
                      )}
                      <span>{init.title}</span>
                    </span>
                    <span className="nav-meta">
                      {init.stage === 'archived' ? (
                        <span className="count-pill">归档</span>
                      ) : init.pendingApproval || init.stage === 'awaiting_approval' ? (
                        <span className="count-pill accent">待批</span>
                      ) : init.ticketCount > 0 ? (
                        <span className="mono">{init.ticketCount}单</span>
                      ) : init.docCount > 0 ? (
                        <span className="mono">{init.docCount}文档</span>
                      ) : (
                        <span className="mono">{init.stage}</span>
                      )}
                    </span>
                  </button>
                )
              })
            )}
          </div>
        )}

        <div data-testid="ticket-list">
          <div className="sec-title">
            <span>工单</span>
            <span>{tickets.length}</span>
          </div>
          {tickets.length === 0 ? (
            <div style={{ padding: '4px 10px', fontSize: 12, color: 'var(--text-3)' }}>
              暂无工单
            </div>
          ) : (
            tickets.map((t) => {
              const active = activeTab !== 'doc' && t.id === activeTicketId
              const cmtCount = reviewDraftCounts[t.id] ?? 0
              const isRunning = t.status === 'running' && !t.pauseCause
              return (
                <button
                  type="button"
                  key={t.id}
                  className={`nav-row ${active ? 'active' : ''}`}
                  onClick={() => onSelectTicket(t.id)}
                  title={`${t.id} · ${t.title}`}
                  data-testid={`ticket-nav-${t.id}`}
                >
                  <span className="nav-label">
                    {isRunning ? (
                      <span className="spin" />
                    ) : (
                      <span className={`dot ${ticketDot(t)}`} />
                    )}
                    <span>{t.title}</span>
                  </span>
                  <span className="nav-meta">
                    {cmtCount > 0 ? (
                      <span className="count-pill accent">{cmtCount}评</span>
                    ) : t.question || t.attention ? (
                      <span className="count-pill amber">待答</span>
                    ) : (
                      <span className="mono">{t.id}</span>
                    )}
                  </span>
                </button>
              )
            })
          )}
        </div>

        {faults.length > 0 && (
          <div data-testid="faults-section">
            <div className="sec-title">
              <span style={{ color: 'var(--red)' }}>异常提醒</span>
              <span className="count-pill red">{faults.length}</span>
            </div>
            {faults.map((f, idx) => (
              <div key={`${f.owner}-${idx}`} className="fault-card">
                <div className="fault-card-body">
                  <strong>{f.owner}</strong> · {f.message}
                </div>
                {onClearFault && canClearFaults && (
                  <button
                    type="button"
                    className="fault-dismiss"
                    onClick={() => onClearFault(f.owner)}
                    title={`消除 ${f.owner} 异常提醒`}
                    aria-label={`消除 ${f.owner} 异常提醒`}
                    data-testid={`fault-dismiss-${f.owner}`}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {configWarningsOpen && configWarnings.length > 0 && (
        <div className="warn-popover" data-testid="config-warnings-list">
          {configWarnings.map((w, idx) => (
            <div key={`${w.path}-${idx}`}>
              <div className="mono" style={{ fontWeight: 600, wordBreak: 'break-all' }}>
                {w.path}
              </div>
              <div>{w.reason}</div>
            </div>
          ))}
        </div>
      )}

      <div className="side-actions">
        <button
          type="button"
          className="flat-btn"
          style={{ flex: 1, justifyContent: 'center', height: 29, fontSize: 12 }}
          disabled={!canManageBindings}
          title={canManageBindings ? '绑定新的本地项目目录' : (manageDisabledReason ?? '当前单文件配置模式不可添加')}
          onClick={onAddProject}
          data-testid="sidebar-add-project-btn"
        >
          + 添加项目
        </button>
        {canManageBindings && repos.length === 1 && activeRepoKey && (
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 29, padding: '0 8px', fontSize: 11.5 }}
            onClick={() => onRemoveProject(activeRepoKey)}
            title="仅移除绑定配置，不删除代码"
            data-testid="sidebar-remove-active-repo-btn"
          >
            移除
          </button>
        )}
      </div>

      <div className="side-foot">
        {configWarnings.length > 0 ? (
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 24, padding: '0 4px', fontSize: 11.5, color: 'var(--amber)' }}
            onClick={onToggleConfigWarnings}
            data-testid="config-warnings-btn"
          >
            ⚠ {configWarnings.length} 条配置告警
          </button>
        ) : (
          <span style={{ fontSize: 11.5 }}>受信任本地配置</span>
        )}
        <span className="mono" style={{ fontSize: 11 }}>
          127.0.0.1
        </span>
      </div>
    </aside>
  )
})
