import { createHash } from 'node:crypto'
import { key } from '../core/ids.ts'
import { latestAssignment, runningAssignment, waitsForPerson } from '../core/model.ts'
import { terminalTrigger, type Domain } from '../domain.ts'
import type { Workspace } from '../executor/workspace.ts'
import type { ActivityInput } from './activity.ts'
import type { ChangesInspector, WorkspaceChangesState } from './changes.ts'
import type { Config } from './config.ts'
import type { Supervision } from './supervision.ts'

export type ReviewStrategy = 'strict' | 'force-with-context'

export interface ReviewCommentInput {
  path: string
  startLine: number
  endLine?: number
  excerpt?: string
  comment: string
}

export interface ReviewReceipt {
  ok: true
  id: string
  ticket: string
  baseTree: string
  currentBaseTree?: string | null
  strategy: ReviewStrategy
  status: 'queued' | 'paused'
  count: number
  triggerId: string
}

export interface ReviewConflict {
  ok: false
  conflict: true
  code: 'BASE_TREE_CONFLICT'
  error: string
  ticket: string
  requestedBaseTree: string
  currentBaseTree: string | null
  workspaceState: WorkspaceChangesState
}

export type ReviewSubmitResult = ReviewReceipt | ReviewConflict

interface NormalizedComment {
  path: string
  startLine: number
  endLine: number
  excerpt?: string
  comment: string
}

function normalizeComments(raw: unknown): NormalizedComment[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Review requires a non-empty comments array')
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Invalid review comment at index ${idx}`)
    }
    const c = item as Record<string, unknown>
    if (typeof c.path !== 'string' || !c.path.trim()) {
      throw new Error(`Missing comment path at index ${idx}`)
    }
    if (typeof c.startLine !== 'number' || !Number.isSafeInteger(c.startLine) || c.startLine < 1) {
      throw new Error(`Invalid startLine at index ${idx}`)
    }
    let endLine = c.startLine
    if (c.endLine !== undefined) {
      if (typeof c.endLine !== 'number' || !Number.isSafeInteger(c.endLine) || c.endLine < c.startLine) {
        throw new Error(`Invalid endLine at index ${idx}`)
      }
      endLine = c.endLine
    }
    if (c.excerpt !== undefined && typeof c.excerpt !== 'string') {
      throw new Error(`Invalid excerpt at index ${idx}`)
    }
    if (typeof c.comment !== 'string' || !c.comment.trim()) {
      throw new Error(`Missing comment text at index ${idx}`)
    }
    return {
      path: c.path.trim(),
      startLine: c.startLine,
      endLine,
      ...(typeof c.excerpt === 'string' && c.excerpt.length > 0 ? { excerpt: c.excerpt } : {}),
      comment: c.comment.trim(),
    }
  })
}

function formatReviewText(
  ticket: string,
  baseTree: string,
  currentBaseTree: string | null,
  strategy: ReviewStrategy,
  comments: NormalizedComment[],
): string {
  const headerParts = [
    `Diff review for ${ticket} (${comments.length} comment${comments.length === 1 ? '' : 's'})`,
    `reviewedBaseTree=${baseTree}`,
  ]
  if (strategy === 'force-with-context' && currentBaseTree && currentBaseTree !== baseTree) {
    headerParts.push(`currentBaseTree=${currentBaseTree}`)
    headerParts.push('strategy=force-with-context')
  }
  const lines = [headerParts.join(' | ')]
  for (const c of comments) {
    const span = c.endLine > c.startLine ? `${c.startLine}-${c.endLine}` : `${c.startLine}`
    lines.push(`- ${c.path}:${span} — ${c.comment}`)
    if (c.excerpt) {
      lines.push('  ```')
      for (const excerptLine of c.excerpt.split(/\r?\n/)) {
        lines.push('  ' + excerptLine)
      }
      lines.push('  ```')
    }
  }
  return lines.join('\n')
}

export class ReviewHost {
  private readonly domain: Domain
  private readonly supervision: Supervision
  private readonly config: Config
  private readonly changes: ChangesInspector
  private readonly onActivity?: (input: ActivityInput) => void

  constructor(
    domain: Domain,
    supervision: Supervision,
    config: Config,
    changes: ChangesInspector,
    onActivity?: (input: ActivityInput) => void,
  ) {
    this.domain = domain
    this.supervision = supervision
    this.config = config
    this.changes = changes
    this.onActivity = onActivity
    domain.store.atomic(() => {
      domain.db.exec(`CREATE TABLE IF NOT EXISTS review_submissions(
        id TEXT PRIMARY KEY,
        ticket TEXT NOT NULL,
        payloadHash TEXT NOT NULL,
        receipt TEXT NOT NULL
      );`)
    })
  }

  async submit(
    body: Record<string, unknown>,
    options: { liveWorkspace?: Workspace } = {},
  ): Promise<ReviewSubmitResult> {
    const { id, repo, ticket, baseTree } = body
    const strategyRaw = body.strategy === undefined ? 'strict' : body.strategy
    if (repo !== this.config.repository) {
      throw new Error('Review request repository does not match bound host')
    }
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('Review requires a stable idempotency ID')
    }
    if (typeof ticket !== 'string' || !ticket.trim()) {
      throw new Error('Review requires a valid ticket ID')
    }
    if (typeof baseTree !== 'string' || !baseTree.trim()) {
      throw new Error('Review requires a non-empty baseTree')
    }
    if (strategyRaw !== 'strict' && strategyRaw !== 'force-with-context') {
      throw new Error('Invalid review strategy')
    }
    const strategy: ReviewStrategy = strategyRaw
    const comments = normalizeComments(body.comments)

    const existingTicket = this.domain.store.tickets.get(ticket)
    if (!existingTicket) throw new Error('Unknown Ticket')
    if (existingTicket.ended) throw new Error('Ticket ended')

    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ repo, ticket, baseTree, strategy, comments }))
      .digest('hex')

    const existingRow = this.domain.db
      .prepare('SELECT payloadHash, receipt FROM review_submissions WHERE id=?')
      .get(id) as { payloadHash: string; receipt: string } | undefined
    if (existingRow) {
      if (existingRow.payloadHash !== payloadHash) {
        throw new Error('Idempotency key conflict: review payload differs')
      }
      return JSON.parse(existingRow.receipt) as ReviewReceipt
    }

    const current = await this.changes.inspect(ticket, { liveWorkspace: options.liveWorkspace })
    if (strategy === 'strict' && (current.state !== 'ok' || !current.baseTree || current.baseTree !== baseTree)) {
      return {
        ok: false,
        conflict: true,
        code: 'BASE_TREE_CONFLICT',
        error:
          current.state === 'ok'
            ? 'Workspace baseTree changed since review started'
            : `Workspace is unavailable for strict review (${current.state})`,
        ticket,
        requestedBaseTree: baseTree,
        currentBaseTree: current.baseTree,
        workspaceState: current.state,
      }
    }

    const at = new Date().toISOString()
    const triggerText = formatReviewText(ticket, baseTree, current.baseTree, strategy, comments)

    const result = this.domain.store.atomic((): { receipt: ReviewReceipt; inserted: boolean } => {
      const { db, store, effects } = this.domain
      const raceRow = db
        .prepare('SELECT payloadHash, receipt FROM review_submissions WHERE id=?')
        .get(id) as { payloadHash: string; receipt: string } | undefined
      if (raceRow) {
        if (raceRow.payloadHash !== payloadHash) {
          throw new Error('Idempotency key conflict: review payload differs')
        }
        return { receipt: JSON.parse(raceRow.receipt) as ReviewReceipt, inserted: false }
      }

      const t = store.tickets.get(ticket)
      if (!t) throw new Error('Unknown Ticket')
      if (t.ended) throw new Error('Ticket ended')

      const triggerId = key('review', id)
      if (store.triggers.get(triggerId)) {
        throw new Error('Review trigger identifier already in use')
      }

      const replyCursor = Number(db.prepare('SELECT coalesce(max(rowid),0) n FROM host_messages').get()!.n)
      const trigger = terminalTrigger(triggerId, triggerText, this.config.actor, at)
      trigger.meta = {
        ticketId: ticket,
        reviewId: id,
        baseTree,
        ...(current.baseTree ? { currentBaseTree: current.baseTree } : {}),
        strategy,
        commentCount: comments.length,
        comments,
        replyCursor,
      }

      store.triggers.save(trigger)
      store.triggers.saveDisposition(trigger.id, { fanout: [ticket], at })

      const inputId = key('input', ticket, 'trigger', trigger.id)
      t.inputs.push({
        id: inputId,
        kind: 'trigger',
        human: true,
        triggerId: trigger.id,
        at,
        note: 'Batch diff review comments submitted under the existing mandate.',
      })
      t.undelivered.push(inputId)
      t.updatedAt = at
      store.tickets.save(t)

      const paused = this.supervision.isPaused(ticket)
      if (!paused) {
        const running = runningAssignment(t)
        const latest = latestAssignment(t)
        if (running) {
          effects.add({
            kind: 'deliver',
            id: key('deliver', t.id, running.id, ...t.undelivered),
            ticketId: t.id,
            assignmentId: running.id,
          })
        } else if (latest?.state === 'pending' && !waitsForPerson(t)) {
          effects.add({
            kind: 'start',
            id: key('start', t.id, latest.id),
            ticketId: t.id,
            assignmentId: latest.id,
          })
        }
      }

      const receipt: ReviewReceipt = {
        ok: true,
        id,
        ticket,
        baseTree,
        ...(current.baseTree ? { currentBaseTree: current.baseTree } : {}),
        strategy,
        status: paused ? 'paused' : 'queued',
        count: comments.length,
        triggerId: trigger.id,
      }
      db.prepare('INSERT INTO review_submissions VALUES(?,?,?,?)').run(
        id,
        ticket,
        payloadHash,
        JSON.stringify(receipt),
      )
      return { receipt, inserted: true }
    })

    if (result.inserted) {
      this.onActivity?.({
        owner: ticket,
        kind: 'diff',
        status: 'info',
        summary: `Submitted ${comments.length} diff review comment${comments.length === 1 ? '' : 's'} (${result.receipt.status})`,
        detail: triggerText,
      })
    }

    return result.receipt
  }
}
