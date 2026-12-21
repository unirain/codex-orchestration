import { randomUUID } from 'node:crypto'
import { redact, tailBytes } from './supervision.ts'

export type ActivityKind =
  | 'lifecycle'
  | 'command'
  | 'file'
  | 'diff'
  | 'plan'
  | 'reasoning'
  | 'tool'
  | 'message'
  | 'error'

export type ActivityStatus = 'started' | 'running' | 'completed' | 'failed' | 'info'

export interface ActivityInput {
  owner: string
  kind: ActivityKind
  status: ActivityStatus
  summary: string
  summaryMode?: 'replace' | 'keep-existing'
  stepKey?: string
  detail?: string
  detailMode?: 'replace' | 'append'
  timestamp?: number
}

export interface ActivitySummary {
  seq: number
  replacesSeq?: number
  instanceId: string
  owner: string
  kind: ActivityKind
  status: ActivityStatus
  summary: string
  startedAt: number
  endedAt?: number
  durationMs?: number
  hasDetail: boolean
  truncated: boolean
}

export interface ActivityEntry extends ActivitySummary {
  detail?: string
}

export interface ActivityListOptions {
  afterSeq?: number
  owner?: string
  limit?: number
}

export interface ReadOnlyActivityFeed {
  readonly instanceId: string
  latestSeq(): number
  list(options?: ActivityListOptions): ActivitySummary[]
  detail(seq: number): ActivityEntry | undefined
}

export interface ActivityFeedOptions {
  instanceId?: string
  maxPerOwner?: number
  maxDetailBytes?: number
  secrets?: () => readonly string[]
  now?: () => number
}

const MAX_SUMMARY_CHARS = 280
const ANSI_ESCAPE_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g
const SUMMARY_CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/g
const DETAIL_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g

export function sanitizeSummary(text: string, secrets: readonly string[] = []): string {
  const strippedAnsi = text.replace(ANSI_ESCAPE_RE, '')
  const redacted = redact(strippedAnsi, secrets)
  const singleLine = redacted
    .replace(/[\r\n\t]+/g, ' ')
    .replace(SUMMARY_CONTROL_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!singleLine) return 'Activity'
  if (singleLine.length <= MAX_SUMMARY_CHARS) return singleLine
  return singleLine.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd() + '...'
}

export function sanitizeDetail(text: string, secrets: readonly string[] = []): string {
  const strippedAnsi = text
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(DETAIL_CONTROL_RE, '')
  return redact(strippedAnsi, secrets)
}

function toSummary(entry: ActivityEntry): ActivitySummary {
  return {
    seq: entry.seq,
    ...(entry.replacesSeq !== undefined ? { replacesSeq: entry.replacesSeq } : {}),
    instanceId: entry.instanceId,
    owner: entry.owner,
    kind: entry.kind,
    status: entry.status,
    summary: entry.summary,
    startedAt: entry.startedAt,
    ...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    hasDetail: entry.hasDetail,
    truncated: entry.truncated,
  }
}

function toEntry(entry: ActivityEntry): ActivityEntry {
  return {
    ...toSummary(entry),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
  }
}

export class ActivityFeed implements ReadOnlyActivityFeed {
  readonly instanceId: string
  private readonly maxPerOwner: number
  private readonly maxDetailBytes: number
  private readonly secrets: () => readonly string[]
  private readonly now: () => number
  private readonly entriesByOwner = new Map<string, ActivityEntry[]>()
  private readonly seqIndex = new Map<number, ActivityEntry>()
  private readonly stepIndex = new Map<string, ActivityEntry>()
  private readonly entryStepKey = new WeakMap<ActivityEntry, string>()
  private nextSeq = 0

  constructor(options: ActivityFeedOptions = {}) {
    this.instanceId = options.instanceId ?? randomUUID()
    this.maxPerOwner = options.maxPerOwner ?? 50
    this.maxDetailBytes = options.maxDetailBytes ?? 4096
    this.secrets = options.secrets ?? (() => [])
    this.now = options.now ?? (() => Date.now())
    if (!Number.isSafeInteger(this.maxPerOwner) || this.maxPerOwner <= 0) {
      throw new TypeError('Invalid per-owner activity limit')
    }
    if (!Number.isSafeInteger(this.maxDetailBytes) || this.maxDetailBytes <= 0) {
      throw new TypeError('Invalid activity detail byte limit')
    }
  }

  latestSeq(): number {
    return this.nextSeq
  }

  private unbindStep(entry: ActivityEntry) {
    const compositeKey = this.entryStepKey.get(entry)
    if (compositeKey !== undefined) {
      if (this.stepIndex.get(compositeKey) === entry) {
        this.stepIndex.delete(compositeKey)
      }
      this.entryStepKey.delete(entry)
    }
  }

  record(input: ActivityInput): ActivityEntry {
    const owner = typeof input.owner === 'string' && input.owner.trim() ? input.owner.trim() : 'main'
    const secrets = this.secrets()
    const ts = input.timestamp ?? this.now()
    const summary = sanitizeSummary(input.summary, secrets)
    const rawDetail =
      typeof input.detail === 'string' && input.detail.length > 0
        ? input.detail.replace(ANSI_ESCAPE_RE, '').replace(/\r\n?/g, '\n').replace(DETAIL_CONTROL_RE, '')
        : undefined
    const stepCompositeKey =
      typeof input.stepKey === 'string' && input.stepKey.length > 0 ? `${owner}\0${input.stepKey}` : undefined

    let list = this.entriesByOwner.get(owner)
    if (!list) {
      list = []
      this.entriesByOwner.set(owner, list)
    }

    const candidate = stepCompositeKey ? this.stepIndex.get(stepCompositeKey) : undefined
    const canMerge =
      candidate !== undefined &&
      (candidate.status === 'started' || candidate.status === 'running') &&
      input.status !== 'started'

    if (canMerge) {
      const previousSeq = candidate.seq
      this.seqIndex.delete(previousSeq)
      const seq = ++this.nextSeq
      candidate.seq = seq
      candidate.replacesSeq = previousSeq
      candidate.kind = input.kind
      candidate.status = input.status
      if (input.summaryMode !== 'keep-existing') {
        candidate.summary = summary
      }
      if (input.status === 'completed' || input.status === 'failed' || input.status === 'info') {
        const endedAt = Math.max(candidate.startedAt, ts)
        candidate.endedAt = endedAt
        candidate.durationMs = endedAt - candidate.startedAt
        this.unbindStep(candidate)
      }
      if (rawDetail !== undefined) {
        const combined =
          input.detailMode === 'append' && candidate.detail !== undefined
            ? candidate.detail + rawDetail
            : rawDetail
        const redacted = redact(combined, secrets)
        const tailed = tailBytes(redacted, this.maxDetailBytes)
        candidate.detail = tailed.text
        candidate.truncated =
          input.detailMode === 'append' ? candidate.truncated || tailed.truncated : tailed.truncated
        candidate.hasDetail = candidate.detail.length > 0
      }

      const idx = list.indexOf(candidate)
      if (idx >= 0 && idx !== list.length - 1) {
        list.splice(idx, 1)
        list.push(candidate)
      }
      this.seqIndex.set(seq, candidate)
      return toEntry(candidate)
    }

    const seq = ++this.nextSeq
    let detail: string | undefined
    let truncated = false
    if (rawDetail !== undefined) {
      const redacted = redact(rawDetail, secrets)
      const tailed = tailBytes(redacted, this.maxDetailBytes)
      if (tailed.text.length > 0 || tailed.truncated) {
        detail = tailed.text
        truncated = tailed.truncated
      }
    }
    const terminal = input.status === 'completed' || input.status === 'failed' || input.status === 'info'
    const entry: ActivityEntry = {
      seq,
      instanceId: this.instanceId,
      owner,
      kind: input.kind,
      status: input.status,
      summary,
      startedAt: ts,
      ...(terminal ? { endedAt: ts, durationMs: 0 } : {}),
      hasDetail: typeof detail === 'string' && detail.length > 0,
      truncated,
      ...(detail !== undefined ? { detail } : {}),
    }

    if (stepCompositeKey && !terminal) {
      const prior = this.stepIndex.get(stepCompositeKey)
      if (prior) this.unbindStep(prior)
      this.stepIndex.set(stepCompositeKey, entry)
      this.entryStepKey.set(entry, stepCompositeKey)
    }

    list.push(entry)
    while (list.length > this.maxPerOwner) {
      const evicted = list.shift()!
      this.seqIndex.delete(evicted.seq)
      this.unbindStep(evicted)
    }
    this.seqIndex.set(seq, entry)
    return toEntry(entry)
  }

  list(options: ActivityListOptions = {}): ActivitySummary[] {
    const afterSeq =
      typeof options.afterSeq === 'number' && Number.isSafeInteger(options.afterSeq) && options.afterSeq > 0
        ? options.afterSeq
        : 0
    const limit =
      typeof options.limit === 'number' && Number.isSafeInteger(options.limit) && options.limit > 0
        ? Math.min(options.limit, 200)
        : 200

    let entries: ActivityEntry[]
    if (options.owner !== undefined) {
      entries = (this.entriesByOwner.get(options.owner) ?? []).filter((entry) => entry.seq > afterSeq)
    } else {
      entries = []
      for (const ownerList of this.entriesByOwner.values()) {
        for (const entry of ownerList) {
          if (entry.seq > afterSeq) entries.push(entry)
        }
      }
      entries.sort((a, b) => a.seq - b.seq)
    }
    return entries.slice(0, limit).map(toSummary)
  }

  detail(seq: number): ActivityEntry | undefined {
    if (!Number.isSafeInteger(seq) || seq <= 0) return undefined
    const entry = this.seqIndex.get(seq)
    return entry ? toEntry(entry) : undefined
  }
}
