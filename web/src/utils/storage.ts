import type { StagedReviewComment } from '../types.ts'

const THEME_KEY = 'orch.web.theme.v1'
const DRAFT_PREFIX = 'orch.web.draft.v1:'
const INIT_DRAFT_PREFIX = 'orch.web.init-draft.v1:'
const REVIEW_PREFIX = 'orch.web.review.v1:'

export type ThemeMode = 'light' | 'dark'

function safeLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

export function loadTheme(): ThemeMode {
  const storage = safeLocalStorage()
  const raw = storage?.getItem(THEME_KEY)
  return raw === 'dark' ? 'dark' : 'light'
}

export function saveTheme(theme: ThemeMode): void {
  const storage = safeLocalStorage()
  try {
    storage?.setItem(THEME_KEY, theme)
  } catch {
    // ignore quota errors
  }
}

export function loadComposerDraft(repoKey: string): string {
  if (!repoKey) return ''
  const storage = safeLocalStorage()
  try {
    return storage?.getItem(DRAFT_PREFIX + repoKey) ?? ''
  } catch {
    return ''
  }
}

export function saveComposerDraft(repoKey: string, text: string): void {
  if (!repoKey) return
  const storage = safeLocalStorage()
  try {
    if (!text) {
      storage?.removeItem(DRAFT_PREFIX + repoKey)
    } else {
      storage?.setItem(DRAFT_PREFIX + repoKey, text)
    }
  } catch {
    // ignore quota errors
  }
}

export function initiativeDraftStorageKey(repoKey: string, initiativeId: string): string {
  return `${INIT_DRAFT_PREFIX}${repoKey}::${initiativeId}`
}

export function loadInitiativeDraft(repoKey: string, initiativeId: string): string {
  if (!repoKey || !initiativeId) return ''
  const storage = safeLocalStorage()
  try {
    return storage?.getItem(initiativeDraftStorageKey(repoKey, initiativeId)) ?? ''
  } catch {
    return ''
  }
}

export function saveInitiativeDraft(repoKey: string, initiativeId: string, text: string): void {
  if (!repoKey || !initiativeId) return
  const storage = safeLocalStorage()
  const key = initiativeDraftStorageKey(repoKey, initiativeId)
  try {
    if (!text) {
      storage?.removeItem(key)
    } else {
      storage?.setItem(key, text)
    }
  } catch {
    // ignore quota errors
  }
}

export function reviewDraftStorageKey(repoKey: string, ticketId: string): string {
  return `${REVIEW_PREFIX}${repoKey}::${ticketId}`
}

export function loadReviewDrafts(repoKey: string, ticketId: string): StagedReviewComment[] {
  if (!repoKey || !ticketId) return []
  const storage = safeLocalStorage()
  try {
    const raw = storage?.getItem(reviewDraftStorageKey(repoKey, ticketId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is StagedReviewComment =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.path === 'string' &&
        typeof item.startLine === 'number' &&
        typeof item.endLine === 'number' &&
        typeof item.comment === 'string',
    )
  } catch {
    return []
  }
}

export function saveReviewDrafts(
  repoKey: string,
  ticketId: string,
  comments: StagedReviewComment[],
): void {
  if (!repoKey || !ticketId) return
  const storage = safeLocalStorage()
  const key = reviewDraftStorageKey(repoKey, ticketId)
  try {
    if (comments.length === 0) {
      storage?.removeItem(key)
    } else {
      storage?.setItem(key, JSON.stringify(comments))
    }
  } catch {
    // ignore quota errors
  }
}

export function loadAllRepoReviewDraftCounts(
  repoKey: string,
  ticketIds: string[],
): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const tid of ticketIds) {
    const list = loadReviewDrafts(repoKey, tid)
    if (list.length > 0) counts[tid] = list.length
  }
  return counts
}
