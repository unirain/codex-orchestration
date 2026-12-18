import React from 'react'
import type { ConfigWarning, RepoSummary, WorkbenchFault, WorkbenchTicket } from '../types.ts'

export interface SidebarProps {
  open: boolean
  repos: RepoSummary[]
  activeRepoKey: string | null
  tickets: WorkbenchTicket[]
  activeTicketId: string | null
  faults: WorkbenchFault[]
  configWarnings: ConfigWarning[]
  configWarningsOpen: boolean
  reviewDraftCounts: Record<string, number>
  onSelectRepo: (repoKey: string) => void
  onSelectTicket: (ticketId: string) => void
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

export const Sidebar: React.FC<SidebarProps> = React.memo(function Sidebar({
  open,
  repos,
  activeRepoKey,
  tickets,
  activeTicketId,
  faults,
  configWarnings,
  configWarningsOpen,
  reviewDraftCounts,
  onSelectRepo,
  onSelectTicket,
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
              <span>{repos.length}</span>
            </div>
            {repos.map((repo) => {
              const active = repo.repoKey === activeRepoKey
              const shortName = repo.repository.includes('/')
                ? repo.repository.split('/').slice(1).join('/')
                : repo.repository
              return (
                <button
                  type="button"
                  key={repo.repoKey}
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
              )
            })}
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
              const active = t.id === activeTicketId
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
              <div
                key={`${f.owner}-${idx}`}
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'var(--red-bg)',
                  color: 'var(--red)',
                  fontSize: 12,
                  lineHeight: 1.5,
                  marginTop: 4,
                  wordBreak: 'break-word',
                }}
              >
                <strong>{f.owner}</strong> · {f.message}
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
