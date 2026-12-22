import React from 'react'
import type { RepoSummary, StreamConnectionState } from '../types.ts'

export interface TopbarProps {
  activeRepo: RepoSummary | null
  streamState: StreamConnectionState
  reconnectAttempt: number
  sidebarOpen: boolean
  inspectorOpen: boolean
  theme: 'light' | 'dark'
  onToggleSidebar: () => void
  onToggleInspector: () => void
  onToggleTheme: () => void
  onOpenCmd: () => void
  onOpenGrant: () => void
  onRestartRepo?: (repoKey: string) => void
  repoActionBusy?: boolean
}

function repoDotClass(repo: RepoSummary | null): string {
  if (!repo) return 'dim'
  if (repo.state === 'connected') return 'green'
  if (repo.state === 'starting') return 'amber'
  if (repo.state === 'legacy') return 'amber'
  if (repo.state === 'error') return 'red'
  return 'dim'
}

export const Topbar: React.FC<TopbarProps> = React.memo(function Topbar({
  activeRepo,
  streamState,
  reconnectAttempt,
  sidebarOpen,
  inspectorOpen,
  theme,
  onToggleSidebar,
  onToggleInspector,
  onToggleTheme,
  onOpenCmd,
  onOpenGrant,
  onRestartRepo,
  repoActionBusy = false,
}) {
  const grantDisabled =
    !activeRepo ||
    (activeRepo.state !== 'connected' && activeRepo.state !== 'legacy')

  let grantLabel = '远端写入未授权'
  let grantClass = 'grant-tag off'
  if (!activeRepo) {
    grantLabel = '未选择仓库'
  } else if (activeRepo.state === 'starting') {
    grantLabel = '正在启动后台…'
  } else if (activeRepo.state === 'stopped') {
    grantLabel = '未启动'
  } else if (activeRepo.state === 'error') {
    grantLabel = '后台异常'
  } else if (activeRepo.remoteWrites) {
    grantLabel = activeRepo.githubAccount
      ? `已授权推送 · ${activeRepo.githubAccount}`
      : '已授权远端写入'
    grantClass = 'grant-tag on'
  } else if (activeRepo.legacy) {
    grantLabel = '远端写入未授权 (legacy)'
  }

  return (
    <>
      <header className="topbar">
        <div className="top-l">
          <button
            type="button"
            className={`icon-btn ${sidebarOpen ? 'active' : ''}`}
            onClick={onToggleSidebar}
            title="切换侧栏"
            aria-label="切换侧栏"
          >
            ☰
          </button>
          <div className="repo-title" data-testid="topbar-repo">
            <span className={`dot ${repoDotClass(activeRepo)}`} />
            <span className="repo-title-name mono">
              {activeRepo ? activeRepo.repository : '暂无受信任仓库'}
            </span>
            {activeRepo?.legacy && (
              <span className="count-pill amber" data-testid="legacy-badge">
                兼容模式 (legacy)
              </span>
            )}
            {activeRepo?.staleCode && onRestartRepo && (
              <button
                type="button"
                className="count-pill amber"
                disabled={repoActionBusy}
                onClick={() => onRestartRepo(activeRepo.repoKey)}
                title="检测到后端源码已变更，点击平滑重启该仓库后台以加载最新代码"
                data-testid="topbar-restart-stale-btn"
              >
                {repoActionBusy ? '重启中…' : '代码已更新 · 重启'}
              </button>
            )}
          </div>
          <span className="sep" />
          <button
            type="button"
            className={grantClass}
            disabled={grantDisabled}
            onClick={onOpenGrant}
            data-testid="grant-btn"
          >
            {grantLabel}
          </button>
        </div>

        <div className="top-r">
          <button
            type="button"
            className="icon-btn mono"
            onClick={onOpenCmd}
            title="命令面板 (⌘K)"
            aria-label="命令面板"
          >
            ⌘K
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
            aria-label="切换明暗主题"
          >
            {theme === 'light' ? '深色' : '浅色'}
          </button>
          <button
            type="button"
            className={`icon-btn ${inspectorOpen ? 'active' : ''}`}
            onClick={onToggleInspector}
            aria-label="切换右侧面板"
          >
            面板
          </button>
        </div>
      </header>

      {streamState === 'reconnecting' && (
        <div className="net-bar" role="status" data-testid="sse-reconnect-bar">
          <span className="spin" />
          <span>
            SSE 实时流已断开 · 正在自动重连 ({reconnectAttempt})，将按 afterSeq 补齐遗漏事件（本地草稿与后台任务不受影响）
          </span>
        </div>
      )}

      {(streamState === 'unauthorized' || streamState === 'error') && (
        <div className="net-bar error" role="alert">
          <span>
            {streamState === 'unauthorized'
              ? '会话未授权或已过期，请从终端重新打开工作台。'
              : '实时连接异常，请稍后刷新或检查本机网关。'}
          </span>
        </div>
      )}
    </>
  )
})
