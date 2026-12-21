import type {
  ChatEventMetrics,
  DebugTraceStatus,
  DebugTraceSummary,
  DebugTraceToolSpan,
  DebugTraceUsage,
} from '../types.ts'

export function statusDot(status: DebugTraceStatus): string {
  if (status === 'completed') return 'green'
  if (status === 'running') return 'accent'
  if (status === 'failed') return 'red'
  if (status === 'queued' || status === 'interrupted') return 'amber'
  return 'dim'
}

export function statusLabel(status: DebugTraceStatus): string {
  if (status === 'completed') return '完成'
  if (status === 'running') return '运行中'
  if (status === 'failed') return '失败'
  if (status === 'queued') return '排队中'
  if (status === 'interrupted') return '已中断'
  return status
}

export function sourceLabel(source: DebugTraceSummary['source']): string {
  if (source === 'initiative_followup') return '主题追问'
  if (source === 'answer') return '定向答复'
  return '对话提问'
}

export function formatMs(ms: number | null | undefined, compact = false): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(compact ? 1 : 2)}s`
  const min = Math.floor(ms / 60_000)
  const sec = ((ms % 60_000) / 1000).toFixed(compact ? 0 : 1)
  return `${min}m ${sec}s`
}

export function formatTokens(n: number | null | undefined, compact = false): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (compact && n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  if (!compact && n >= 10_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toLocaleString()
}

export function computeCacheHitRate(
  inputTokens: number | null | undefined,
  cachedInputTokens: number | null | undefined,
  precomputed?: number | null,
): number | null {
  if (typeof precomputed === 'number' && Number.isFinite(precomputed)) {
    return Math.min(1, Math.max(0, precomputed))
  }
  if (
    typeof inputTokens === 'number' &&
    inputTokens > 0 &&
    typeof cachedInputTokens === 'number' &&
    cachedInputTokens >= 0
  ) {
    return Math.min(1, Math.max(0, cachedInputTokens / inputTokens))
  }
  return null
}

export function formatCachePct(rate: number | null | undefined): string | null {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return null
  return `${Math.round(rate * 100)}%`
}

export function formatUsageBreakdown(usage: DebugTraceUsage | null | undefined): string | null {
  if (!usage) return null
  const parts: string[] = []
  if (usage.inputTokens !== null && usage.inputTokens !== undefined) {
    parts.push(`输入 ${usage.inputTokens.toLocaleString()}`)
  }
  if (usage.cachedInputTokens !== null && usage.cachedInputTokens !== undefined) {
    const pct = formatCachePct(computeCacheHitRate(usage.inputTokens, usage.cachedInputTokens, usage.cacheHitRate))
    parts.push(
      pct
        ? `缓存命中 ${usage.cachedInputTokens.toLocaleString()} (${pct})`
        : `缓存命中 ${usage.cachedInputTokens.toLocaleString()}`,
    )
  }
  if (usage.cacheWriteInputTokens !== null && usage.cacheWriteInputTokens !== undefined && usage.cacheWriteInputTokens > 0) {
    parts.push(`缓存写入 ${usage.cacheWriteInputTokens.toLocaleString()}`)
  }
  if (usage.outputTokens !== null && usage.outputTokens !== undefined) {
    parts.push(`输出 ${usage.outputTokens.toLocaleString()}`)
  }
  if (usage.reasoningOutputTokens !== null && usage.reasoningOutputTokens !== undefined && usage.reasoningOutputTokens > 0) {
    parts.push(`推理 ${usage.reasoningOutputTokens.toLocaleString()}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export function formatReplyMetricsTooltip(
  metrics: ChatEventMetrics,
  clickable: boolean,
): string {
  const parts: string[] = []
  if (typeof metrics.durationMs === 'number') {
    parts.push(`总耗时 ${formatMs(metrics.durationMs)}`)
  }
  if (metrics.totalTokens > 0) {
    const breakdown = formatUsageBreakdown({
      totalTokens: metrics.totalTokens,
      inputTokens: metrics.inputTokens,
      cachedInputTokens: metrics.cachedInputTokens,
      cacheWriteInputTokens: metrics.cacheWriteInputTokens,
      outputTokens: metrics.outputTokens,
      reasoningOutputTokens: metrics.reasoningOutputTokens,
      cacheHitRate: metrics.cacheHitRate,
    })
    parts.push(
      breakdown
        ? `总计 ${metrics.totalTokens.toLocaleString()} tokens（${breakdown}）`
        : `总计 ${metrics.totalTokens.toLocaleString()} tokens`,
    )
  }
  if (metrics.totalToolCalls > 0) {
    parts.push(`${metrics.totalToolCalls} 次工具调用`)
  }
  if (metrics.components.length > 0) {
    parts.push(`组件 ${metrics.components.join(' → ')}`)
  }
  if (metrics.models.length > 0) {
    parts.push(`模型 ${metrics.models.join(', ')}`)
  }
  if (clickable) {
    parts.push('点击在右侧面板查看 Trace')
  }
  return parts.join(' · ')
}

export function summaryToMetrics(summary: DebugTraceSummary): ChatEventMetrics {
  const models: string[] = []
  for (const m of summary.models) {
    if (m.model && !models.includes(m.model)) models.push(m.model)
  }
  const usage = summary.usage ?? null
  return {
    durationMs: summary.durationMs,
    totalTokens: summary.totalTokens,
    inputTokens: usage?.inputTokens ?? null,
    cachedInputTokens: usage?.cachedInputTokens ?? null,
    cacheWriteInputTokens: usage?.cacheWriteInputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    reasoningOutputTokens: usage?.reasoningOutputTokens ?? null,
    cacheHitRate: computeCacheHitRate(usage?.inputTokens, usage?.cachedInputTokens, usage?.cacheHitRate),
    totalToolCalls: summary.totalToolCalls,
    components: summary.components,
    models,
    status: summary.status,
  }
}

export function formatJson(value: unknown): string {
  if (value === null || value === undefined) return '（无数据）'
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export function summarizeToolArgs(tool: DebugTraceToolSpan): string {
  const req = tool.request
  if (req && typeof req === 'object' && !Array.isArray(req)) {
    const o = req as Record<string, unknown>
    if (typeof o.path === 'string') {
      const range =
        typeof o.startLine === 'number' || typeof o.endLine === 'number'
          ? `:${o.startLine ?? 1}-${o.endLine ?? ''}`
          : ''
      return `${o.path}${range}`
    }
    if (typeof o.query === 'string') return `"${o.query}"`
    if (typeof o.kind === 'string') {
      const extra = [o.mode, o.slug, o.title, o.ticketId].filter((v) => typeof v === 'string' && v).join(' · ')
      return extra ? `${o.kind} (${extra})` : o.kind
    }
    if (typeof o.command === 'string') return o.command
    if (typeof o.stage === 'string') return `stage=${o.stage}`
    if (typeof o.dir === 'string') return o.dir
    if (typeof o.prefix === 'string') return o.prefix
    const keys = Object.keys(o)
    if (keys.length > 0) {
      return keys
        .slice(0, 3)
        .map((k) => `${k}=${typeof o[k] === 'string' ? String(o[k]).slice(0, 32) : JSON.stringify(o[k])}`)
        .join(', ')
    }
  }
  const resp = tool.response
  if (resp && typeof resp === 'object' && !Array.isArray(resp)) {
    const r = resp as Record<string, unknown>
    if (typeof r.path === 'string') return r.path
    if (Array.isArray(r.files)) return `${r.files.length} files`
    if (typeof r.query === 'string' && Array.isArray(r.matches)) return `"${r.query}" → ${r.matches.length} hits`
  }
  return ''
}
