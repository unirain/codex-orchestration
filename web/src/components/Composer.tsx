import React, { useEffect, useRef, useState } from 'react'
import type { DirectedReplyTarget, InitiativeComposerTarget } from '../state/useWorkbenchStore.ts'
import type { RepoSummary } from '../types.ts'
import {
  loadComposerDraft,
  loadInitiativeDraft,
  saveComposerDraft,
  saveInitiativeDraft,
} from '../utils/storage.ts'

export interface AvailableInitiativeOption {
  id: string
  slug: string
  title: string
  archived: boolean
}

export interface ComposerProps {
  activeRepo: RepoSummary | null
  directedTarget: DirectedReplyTarget | null
  onCancelDirected: () => void
  initiativeTarget?: InitiativeComposerTarget | null
  availableInitiative?: AvailableInitiativeOption | null
  onSelectInitiativeTarget?: (initiativeId: string) => void
  onClearInitiativeTarget?: () => void
  onSend: (text: string, clearInput: () => void, answerMode?: 'continue' | 'save') => Promise<void>
}

export const Composer: React.FC<ComposerProps> = React.memo(function Composer({
  activeRepo,
  directedTarget,
  onCancelDirected,
  initiativeTarget = null,
  availableInitiative = null,
  onSelectInitiativeTarget,
  onClearInitiativeTarget,
  onSend,
}) {
  const repoKey = activeRepo?.repoKey ?? ''
  const isDirectedActive = Boolean(directedTarget && directedTarget.repoKey === repoKey)
  const isInitiativeActive = Boolean(
    !isDirectedActive && initiativeTarget && initiativeTarget.repoKey === repoKey,
  )
  const activeInitId = isInitiativeActive ? initiativeTarget!.initiativeId : ''
  const draftContextKey = isDirectedActive
    ? `directed::${repoKey}::${directedTarget!.ticketId}`
    : isInitiativeActive
      ? `init::${repoKey}::${activeInitId}`
      : `repo::${repoKey}`

  const loadDraftForCurrentContext = () => {
    if (!repoKey || isDirectedActive) return ''
    if (isInitiativeActive && activeInitId) return loadInitiativeDraft(repoKey, activeInitId)
    return loadComposerDraft(repoKey)
  }

  const [text, setText] = useState<string>(() => loadDraftForCurrentContext())
  const [answerMode, setAnswerMode] = useState<'continue' | 'save'>('continue')
  const [sending, setSending] = useState(false)
  const isComposingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const prevContextKeyRef = useRef<string>(draftContextKey)

  useEffect(() => {
    if (prevContextKeyRef.current !== draftContextKey) {
      prevContextKeyRef.current = draftContextKey
      setText(loadDraftForCurrentContext())
      isComposingRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftContextKey])

  useEffect(() => {
    if (directedTarget) {
      setAnswerMode(directedTarget.defaultMode)
      textareaRef.current?.focus()
    }
  }, [directedTarget])

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    setText(val)
    if (!repoKey || isDirectedActive) return
    if (isInitiativeActive && activeInitId) {
      saveInitiativeDraft(repoKey, activeInitId, val)
    } else {
      saveComposerDraft(repoKey, val)
    }
  }

  const triggerSend = () => {
    const trimmed = text.trim()
    if (!trimmed || !activeRepo || sending) return
    setSending(true)
    const clearFn = () => {
      setText('')
      if (!repoKey || isDirectedActive) return
      if (isInitiativeActive && activeInitId) {
        saveInitiativeDraft(repoKey, activeInitId, '')
      } else {
        saveComposerDraft(repoKey, '')
      }
    }
    void onSend(trimmed, clearFn, isDirectedActive ? answerMode : undefined).finally(() => {
      setSending(false)
    })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      if (isDirectedActive) {
        e.preventDefault()
        onCancelDirected()
        return
      }
      if (isInitiativeActive && onClearInitiativeTarget) {
        e.preventDefault()
        onClearInitiativeTarget()
        return
      }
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
    } else if (isInitiativeActive && initiativeTarget) {
      hintText = `主题直发 · ${initiativeTarget.slug}`
    } else {
      hintText = `目标 ${shortTarget}`
    }
  }

  const canRetarget = Boolean(
    activeRepo &&
      !activeRepo.legacy &&
      !isDirectedActive &&
      !isInitiativeActive &&
      availableInitiative &&
      !availableInitiative.archived &&
      onSelectInitiativeTarget,
  )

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

        {isInitiativeActive && initiativeTarget && (
          <div className="directed-strip initiative-strip" data-testid="composer-initiative-strip">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600 }}>
                主题直发 · 「{initiativeTarget.title}」
              </span>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                docs/initiatives/{initiativeTarget.slug}/
              </span>
            </div>
            {onClearInitiativeTarget && (
              <button
                type="button"
                className="flat-btn subtle"
                style={{ height: 24, padding: '0 8px' }}
                onClick={onClearInitiativeTarget}
                data-testid="composer-initiative-exit"
              >
                切回主路由 (Esc)
              </button>
            )}
          </div>
        )}

        <div className="composer">
          <textarea
            ref={textareaRef}
            data-testid="composer-input"
            aria-label={isInitiativeActive ? '主题对话输入框' : '对话输入框'}
            value={text}
            disabled={!activeRepo}
            placeholder={
              isDirectedActive
                ? `输入给 ${directedTarget?.ticketId} 的定向答复…`
                : isInitiativeActive && initiativeTarget
                  ? `在主题「${initiativeTarget.title}」内继续补充需求或回答问题，Enter 发送，Esc 切回主路由…`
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
              <span className="mono" style={{ fontSize: 11.5 }}>
                {hintText}
              </span>
              {canRetarget && availableInitiative && onSelectInitiativeTarget && (
                <button
                  type="button"
                  className="composer-retarget-btn"
                  onClick={() => onSelectInitiativeTarget(availableInitiative.id)}
                  data-testid="composer-initiative-retarget"
                >
                  直发至主题「{availableInitiative.title.slice(0, 18)}」
                </button>
              )}
            </div>
            <button
              type="button"
              className="flat-btn primary"
              style={{ height: 28 }}
              disabled={!activeRepo || !text.trim() || sending}
              onClick={triggerSend}
              data-testid="send-btn"
            >
              {sending ? '发送中…' : isDirectedActive ? '提交答复' : isInitiativeActive ? '发送至主题' : '发送'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})
