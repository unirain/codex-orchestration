import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { DiffViewMode } from '../state/useWorkbenchStore.ts'
import type {
  RepoSummary,
  StagedReviewComment,
  TicketChangesResponse,
  WorkbenchTicket,
} from '../types.ts'
import { buildSplitDiffRows, parseUnifiedDiff } from '../utils/diff.ts'
import { formatDurationSec } from '../utils/id.ts'

export interface DiffPanelProps {
  activeRepo: RepoSummary | null
  ticket: WorkbenchTicket | null
  changes: TicketChangesResponse | null
  changesLoading: boolean
  fileLoading: boolean
  diffMode: DiffViewMode
  activeFilePath: string | null
  stagedComments: StagedReviewComment[]
  reviewBusy: { idempotencyId: string; startedAt: number } | undefined
  onToggleDiffMode: () => void
  onSelectFile: (path: string) => void
  onRefreshChanges: () => void
  onAddComment: (comment: Omit<StagedReviewComment, 'id'>) => void
  onUpdateComment: (commentId: string, newText: string) => void
  onDeleteComment: (commentId: string) => void
  onSubmitReview: () => void
}

const BusyStopwatch: React.FC<{ startedAt: number }> = ({ startedAt }) => {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const t = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    }, 1000)
    return () => clearInterval(t)
  }, [startedAt])
  return <span className="mono">{formatDurationSec(elapsed)}</span>
}

interface CommentEditorProps {
  title: string
  initialValue?: string
  submitLabel: string
  onCancel: () => void
  onSave: (text: string) => void
}

const CommentEditor: React.FC<CommentEditorProps> = React.memo(function CommentEditor({
  title,
  initialValue = '',
  submitLabel,
  onCancel,
  onSave,
}) {
  const [value, setValue] = useState(initialValue)
  const taRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    taRef.current?.focus()
  }, [])

  return (
    <div className="cmt-box" data-testid="comment-editor">
      <div style={{ fontSize: 11.5, color: 'var(--accent)' }}>{title}</div>
      <textarea
        ref={taRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="写下具体修改建议…"
        aria-label="行级批注输入框"
        data-testid="comment-editor-input"
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <button
          type="button"
          className="flat-btn subtle"
          style={{ height: 26 }}
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="button"
          className="flat-btn primary"
          style={{ height: 26 }}
          disabled={!value.trim()}
          onClick={() => onSave(value.trim())}
          data-testid="save-comment-btn"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  )
})

interface CommentCardProps {
  comment: StagedReviewComment
  isEditing: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: (text: string) => void
  onDelete: () => void
}

const CommentCard: React.FC<CommentCardProps> = React.memo(function CommentCard({
  comment,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
}) {
  if (isEditing) {
    return (
      <CommentEditor
        title={`编辑批注 · ${comment.path}:L${comment.startLine}`}
        initialValue={comment.comment}
        submitLabel="保存"
        onCancel={onCancelEdit}
        onSave={onSaveEdit}
      />
    )
  }

  return (
    <div className="cmt-box" data-testid={`staged-comment-${comment.id}`}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 11.5,
          color: 'var(--text-3)',
        }}
      >
        <span>
          暂存草稿 · L{comment.startLine}
          {comment.endLine > comment.startLine ? `-${comment.endLine}` : ''}
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 20, padding: '0 5px', fontSize: 11 }}
            onClick={onStartEdit}
          >
            编辑
          </button>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 20, padding: '0 5px', fontSize: 11 }}
            onClick={onDelete}
          >
            删除
          </button>
        </div>
      </div>
      <div style={{ fontSize: 13, color: 'var(--text)', whiteSpace: 'pre-wrap' }}>
        {comment.comment}
      </div>
    </div>
  )
})

export const DiffPanel: React.FC<DiffPanelProps> = React.memo(function DiffPanel({
  activeRepo,
  ticket,
  changes,
  changesLoading,
  fileLoading,
  diffMode,
  activeFilePath,
  stagedComments,
  reviewBusy,
  onToggleDiffMode,
  onSelectFile,
  onRefreshChanges,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
  onSubmitReview,
}) {
  const [addingTarget, setAddingTarget] = useState<{
    path: string
    line: number
    snippet: string
  } | null>(null)
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)

  useEffect(() => {
    setAddingTarget(null)
    setEditingCommentId(null)
  }, [ticket?.id, activeRepo?.repoKey])

  const selectedFileSummary = useMemo(() => {
    if (!changes?.files.length) return null
    if (activeFilePath) {
      return changes.files.find((f) => f.path === activeFilePath) ?? changes.files[0]
    }
    return changes.files[0]
  }, [changes, activeFilePath])

  const activeFileDiff = useMemo(() => {
    if (!changes || !selectedFileSummary) return null
    return changes.diffs.find((d) => d.path === selectedFileSummary.path) ?? null
  }, [changes, selectedFileSummary])

  const parsedLines = useMemo(
    () => (activeFileDiff && !activeFileDiff.binary ? parseUnifiedDiff(activeFileDiff.patch) : []),
    [activeFileDiff],
  )

  const splitRows = useMemo(
    () => (diffMode === 'split' ? buildSplitDiffRows(parsedLines) : []),
    [diffMode, parsedLines],
  )

  if (!activeRepo) {
    return (
      <div style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center' }}>
        暂无仓库
      </div>
    )
  }

  if (activeRepo.legacy || !activeRepo.capabilities.changes) {
    return (
      <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="diff-legacy-disabled">
        <div style={{ fontWeight: 600, color: 'var(--amber)' }}>
          兼容模式 (legacy) · Diff 审阅不可用
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
          {activeRepo.legacyReason || '当前单库宿主不支持 ticket-changes 与 review-submit 扩展命令，请升级单库后台或切换至「过程」面板查看基础状态。'}
        </div>
      </div>
    )
  }

  if (!ticket) {
    return (
      <div style={{ padding: 32, color: 'var(--text-3)', textAlign: 'center' }}>
        暂无工单 Diff
      </div>
    )
  }

  if (changesLoading && !changes) {
    return (
      <div className="skel-wrap" data-testid="diff-skeleton">
        <div className="skel" style={{ width: '45%' }} />
        <div className="skel" style={{ width: '92%', height: 18 }} />
        <div className="skel" style={{ width: '78%' }} />
        <div className="skel" style={{ width: '86%' }} />
      </div>
    )
  }

  if (changes && changes.state !== 'ok') {
    return (
      <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="diff-unavailable">
        <div style={{ fontWeight: 600 }}>
          {changes.state === 'missing' ? '工作区目录暂不存在' : '非 Git Worktree 模式'}
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
          {changes.state === 'missing'
            ? `工单 ${ticket.id} 尚未准备本地 worktree 或目录已清理。`
            : `工单 ${ticket.id} 工作区缺少 Git 元数据（state: no-git），无法计算 baseTree 与 Diff。`}
        </div>
        <div>
          <button type="button" className="flat-btn" onClick={onRefreshChanges}>
            重新检查
          </button>
        </div>
      </div>
    )
  }

  const files = changes?.files ?? []
  const totalAdd = files.reduce((sum, f) => sum + f.additions, 0)
  const totalDel = files.reduce((sum, f) => sum + f.deletions, 0)
  const isEnded =
    ticket.stage?.stage === 'ended' ||
    /^(completed|failed|cancelled|merged|closed|dropped|stopped)$/.test(ticket.status)
  const canReview = activeRepo.capabilities.review && !isEnded
  const isBusy = Boolean(reviewBusy)

  return (
    <div data-testid="diff-panel">
      <div className="sticky-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
          <strong className="mono">{ticket.id}</strong>
          <span className="mono" style={{ color: 'var(--green)' }}>
            +{totalAdd}
          </span>
          <span className="mono" style={{ color: 'var(--red)' }}>
            -{totalDel}
          </span>
          {changes?.baseTree && (
            <span className="mono" style={{ color: 'var(--text-3)', fontSize: 11.5 }} title={changes.baseTree}>
              {changes.baseTree.slice(0, 7)}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            onClick={onToggleDiffMode}
            data-testid="diff-mode-btn"
          >
            {diffMode === 'unified' ? 'Split' : 'Unified'}
          </button>
          <button
            type="button"
            className="flat-btn subtle"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            onClick={onRefreshChanges}
            data-testid="refresh-diff-btn"
          >
            刷新
          </button>
          <button
            type="button"
            className="flat-btn primary"
            style={{ height: 26, fontSize: 12 }}
            disabled={!canReview || stagedComments.length === 0 || isBusy || !changes?.baseTree}
            onClick={onSubmitReview}
            data-testid="submit-review-btn"
          >
            {isBusy ? '提交中…' : `提交修改意见 (${stagedComments.length})`}
          </button>
        </div>
      </div>

      {isBusy && reviewBusy && (
        <div className="diff-busy" data-testid="review-busy-bar">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="spin" />
            正在投递 {stagedComments.length} 条批注至 {ticket.id}…
          </span>
          <BusyStopwatch startedAt={reviewBusy.startedAt} />
        </div>
      )}

      {changes?.truncated && (
        <div
          style={{
            padding: '6px 14px',
            fontSize: 12,
            background: 'var(--amber-bg)',
            color: 'var(--amber)',
            borderBottom: '1px solid var(--line)',
          }}
        >
          多文件聚合预览已达 256 KiB 上限，点击具体文件芯片可按需加载单文件完整 Diff（上限 64 KiB）。
        </div>
      )}

      {files.length > 0 ? (
        <div className="file-bar">
          {files.map((f) => {
            const count = stagedComments.filter((c) => c.path === f.path).length
            const isActive = selectedFileSummary?.path === f.path
            return (
              <button
                type="button"
                key={f.path}
                className={`file-chip mono ${isActive ? 'active' : ''}`}
                onClick={() => {
                  setAddingTarget(null)
                  onSelectFile(f.path)
                }}
                data-testid={`file-chip-${f.path}`}
              >
                {f.path} {count > 0 ? `(${count})` : ''}
              </button>
            )
          })}
        </div>
      ) : (
        <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
          当前工作区暂无未提交变更
        </div>
      )}

      {fileLoading ? (
        <div className="skel-wrap" data-testid="diff-file-skeleton">
          <div className="skel" style={{ width: '50%' }} />
          <div className="skel" style={{ width: '88%' }} />
          <div className="skel" style={{ width: '72%' }} />
          <div className="skel" style={{ width: '80%' }} />
        </div>
      ) : selectedFileSummary && activeFileDiff?.binary ? (
        <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>
          二进制文件（{selectedFileSummary.path}），不支持行级 Diff 展示。
        </div>
      ) : selectedFileSummary && !activeFileDiff ? (
        <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>
          未获取到 {selectedFileSummary.path} 的 Diff 内容，请点击「刷新」重试。
        </div>
      ) : selectedFileSummary && activeFileDiff ? (
        <>
          {activeFileDiff.truncated && (
            <div
              style={{
                padding: '6px 14px',
                fontSize: 12,
                background: 'var(--amber-bg)',
                color: 'var(--amber)',
                borderBottom: '1px solid var(--line)',
              }}
            >
              单文件 Diff 已达 64 KiB 上限，以下为截断视图。
            </div>
          )}

          {diffMode === 'unified' ? (
            <table className="diff-tbl mono" data-testid="diff-unified-table">
              <tbody>
                {parsedLines.map((ln) => {
                  if (ln.type === 'hunk') {
                    return (
                      <tr key={ln.key} className="hunk">
                        <td colSpan={3}>{ln.text}</td>
                      </tr>
                    )
                  }
                  const lineNum = ln.anchorLine ?? 1
                  const lineComments = stagedComments.filter(
                    (c) => c.path === selectedFileSummary.path && c.startLine === lineNum,
                  )
                  const isAddingHere =
                    addingTarget &&
                    addingTarget.path === selectedFileSummary.path &&
                    addingTarget.line === lineNum
                  const prefix = ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '

                  return (
                    <React.Fragment key={ln.key}>
                      <tr className={ln.type}>
                        <td className="ln">{ln.oldLine ?? ''}</td>
                        <td className="ln">{ln.newLine ?? ''}</td>
                        <td className="code">
                          <button
                            type="button"
                            className={`plus-btn ${lineComments.length > 0 ? 'has' : ''}`}
                            aria-label={`批注第 ${lineNum} 行`}
                            data-testid={`add-comment-${lineNum}`}
                            onClick={() =>
                              setAddingTarget({
                                path: selectedFileSummary.path,
                                line: lineNum,
                                snippet: ln.text,
                              })
                            }
                          >
                            +
                          </button>
                          {prefix} {ln.text}
                        </td>
                      </tr>

                      {lineComments.map((c) => (
                        <tr key={c.id}>
                          <td colSpan={3} style={{ padding: 0 }}>
                            <CommentCard
                              comment={c}
                              isEditing={editingCommentId === c.id}
                              onStartEdit={() => setEditingCommentId(c.id)}
                              onCancelEdit={() => setEditingCommentId(null)}
                              onSaveEdit={(newText) => {
                                onUpdateComment(c.id, newText)
                                setEditingCommentId(null)
                              }}
                              onDelete={() => onDeleteComment(c.id)}
                            />
                          </td>
                        </tr>
                      ))}

                      {isAddingHere && (
                        <tr>
                          <td colSpan={3} style={{ padding: 0 }}>
                            <CommentEditor
                              title={`${selectedFileSummary.path}:L${lineNum} · 暂存行级批注`}
                              submitLabel="暂存"
                              onCancel={() => setAddingTarget(null)}
                              onSave={(commentText) => {
                                onAddComment({
                                  path: addingTarget.path,
                                  startLine: addingTarget.line,
                                  endLine: addingTarget.line,
                                  excerpt: addingTarget.snippet,
                                  comment: commentText,
                                })
                                setAddingTarget(null)
                              }}
                            />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <div className="mono" data-testid="diff-split-view">
              {splitRows.map((row) => {
                if (row.hunkText !== undefined) {
                  return (
                    <div
                      key={row.key}
                      style={{
                        padding: '5px 12px',
                        background: 'var(--bg-side)',
                        color: 'var(--text-3)',
                        fontSize: 11.5,
                        borderBottom: '1px solid var(--line)',
                      }}
                    >
                      {row.hunkText}
                    </div>
                  )
                }

                const lineNum = row.anchorLine ?? 1
                const lineComments = stagedComments.filter(
                  (c) => c.path === selectedFileSummary.path && c.startLine === lineNum,
                )
                const isAddingHere =
                  addingTarget &&
                  addingTarget.path === selectedFileSummary.path &&
                  addingTarget.line === lineNum

                return (
                  <React.Fragment key={row.key}>
                    <div className="split-row">
                      <div className={`split-col ${row.left.type === 'del' ? 'del' : ''}`}>
                        <div className="split-ln">{row.left.line ?? ''}</div>
                        <div className="split-code">{row.left.text}</div>
                      </div>
                      <div className={`split-col ${row.right.type === 'add' ? 'add' : ''}`}>
                        <div className="split-ln">{row.right.line ?? ''}</div>
                        <div className="split-code">
                          {row.anchorLine !== null && (
                            <button
                              type="button"
                              className={`plus-btn ${lineComments.length > 0 ? 'has' : ''}`}
                              aria-label={`批注第 ${lineNum} 行`}
                              onClick={() =>
                                setAddingTarget({
                                  path: selectedFileSummary.path,
                                  line: lineNum,
                                  snippet: row.anchorSnippet,
                                })
                              }
                            >
                              +
                            </button>
                          )}
                          {row.right.text}
                        </div>
                      </div>
                    </div>

                    {lineComments.map((c) => (
                      <CommentCard
                        key={c.id}
                        comment={c}
                        isEditing={editingCommentId === c.id}
                        onStartEdit={() => setEditingCommentId(c.id)}
                        onCancelEdit={() => setEditingCommentId(null)}
                        onSaveEdit={(newText) => {
                          onUpdateComment(c.id, newText)
                          setEditingCommentId(null)
                        }}
                        onDelete={() => onDeleteComment(c.id)}
                      />
                    ))}

                    {isAddingHere && (
                      <CommentEditor
                        title={`${selectedFileSummary.path}:L${lineNum} · 暂存行级批注`}
                        submitLabel="暂存"
                        onCancel={() => setAddingTarget(null)}
                        onSave={(commentText) => {
                          onAddComment({
                            path: addingTarget.path,
                            startLine: addingTarget.line,
                            endLine: addingTarget.line,
                            excerpt: addingTarget.snippet,
                            comment: commentText,
                          })
                          setAddingTarget(null)
                        }}
                      />
                    )}
                  </React.Fragment>
                )
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
})
