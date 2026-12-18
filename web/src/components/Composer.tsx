import React, { useEffect, useRef, useState } from 'react'
import type { DirectedReplyTarget } from '../state/useWorkbenchStore.ts'
import type { RepoSummary } from '../types.ts'
import { loadComposerDraft, saveComposerDraft } from '../utils/storage.ts'

export interface ComposerProps {
  activeRepo: RepoSummary | null
  directedTarget: DirectedReplyTarget | null
  onCancelDirected: () => void
  onSend: (text: string, clearInput: () => void, answerMode?: 'continue' | 'save') => Promise<void>
}

export const Composer: React.FC<ComposerProps> = React.memo(function Composer({
  activeRepo,
  directedTarget,
  onCancelDirected,
  onSend,
}) {
  const repoKey = activeRepo?.repoKey ?? ''
  const [text, setText] = useState<string>(() => (repoKey ? loadComposerDraft(repoKey) : ''))
  const [answerMode, setAnswerMode] = useState<'continue' | 'save'>('continue')
  const [sending, setSending] = useState(false)
  const isComposingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const prevRepoKeyRef = useRef<string>(repoKey)

  useEffect(() => {
    if (prevRepoKeyRef.current !== repoKey) {
      prevRepoKeyRef.current = repoKey
      setText(repoKey ? loadComposerDraft(repoKey) : '')
      isComposingRef.current = false
    }
  }, [repoKey])

  useEffect(() => {
    if (directedTarget) {
      setAnswerMode(directedTarget.defaultMode)
      textareaRef.current?.focus()
    }
  }, [directedTarget])

  const isDirectedActive = Boolean(directedTarget && directedTarget.repoKey === repoKey)

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    setText(val)
    if (repoKey && !isDirectedActive) {
      saveComposerDraft(repoKey, val)
    }
  }

  const triggerSend = () => {
    const trimmed = text.trim()
    if (!trimmed || !activeRepo || sending) return
    setSending(true)
    const clearFn = () => {
      setText('')
      if (repoKey && !isDirectedActive) {
        saveComposerDraft(repoKey, '')
      }
    }
    void onSend(trimmed, clearFn, isDirectedActive ? answerMode : undefined).finally(() => {
      setSending(false)
    })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && isDirectedActive) {
      e.preventDefault()
      onCancelDirected()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const nativeComposing = Boolean((e.nativeEvent as KeyboardEvent).isComposing)
      if (isComposingRef.current || nativeComposing || e.keyCode === 229) {
        return
      }
      e.preventDefault()
      triggerSend()
    }
  }

  const shortTarget = activeRepo
    ? activeRepo.repository.includes('/')
      ? activeRepo.repository.split('/').slice(1).join('/')
      : activeRepo.repository
    : ''

  let hintText = '未选择仓库'
  if (activeRepo) {
    if (activeRepo.state === 'stopped' || activeRepo.state === 'error') {
      hintText = `发送将按需拉起 ${shortTarget} 后台`
    } else if (activeRepo.legacy) {
      hintText = `兼容模式 · 目标 ${shortTarget}`
    } else {
      hintText = `目标 ${shortTarget}`
    }
  }

  return (
    <div className="composer-area">
      <div className="composer-wrap">
        {isDirectedActive && directedTarget && (
          <div className="directed-strip" data-testid="directed-strip">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontWeight: 600 }}>
                定向答复 {directedTarget.ticketId} ({directedTarget.questionId}) · 仅答复不扩大 Mandate
              </span>
              <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                {directedTarget.questionText}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <select
                aria-label="定向答复动作"
                value={answerMode}
                onChange={(e) => setAnswerMode(e.target.value as 'continue' | 'save')}
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--line-strong)',
                  borderRadius: 5,
                  padding: '2px 6px',
                  fontSize: 12,
                  color: 'var(--text)',
                }}
              >
                <option value="continue">回复并继续</option>
                <option value="save">仅保存答复</option>
              </select>
              <button
                type="button"
                className="flat-btn subtle"
                style={{ height: 24, padding: '0 8px' }}
                onClick={onCancelDirected}
              >
                退出 (Esc)
              </button>
            </div>
          </div>
        )}

        <div className="composer">
          <textarea
            ref={textareaRef}
            data-testid="composer-input"
            aria-label="对话输入框"
            value={text}
            disabled={!activeRepo}
            placeholder={
              isDirectedActive
                ? `输入给 ${directedTarget?.ticketId} 的定向答复…`
                : '输入任务指令或问题，Enter 发送，Shift+Enter 换行…'
            }
            onChange={handleChange}
            onCompositionStart={() => {
              isComposingRef.current = true
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false
            }}
            onKeyDown={handleKeyDown}
          />
          <div className="composer-bar">
            <span className="mono" style={{ fontSize: 11.5 }}>
              {hintText}
            </span>
            <button
              type="button"
              className="flat-btn primary"
              style={{ height: 28 }}
              disabled={!activeRepo || !text.trim() || sending}
              onClick={triggerSend}
              data-testid="send-btn"
            >
              {sending ? '发送中…' : isDirectedActive ? '提交答复' : '发送'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})
