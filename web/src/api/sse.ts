import type {
  ReposDiscoveryResponse,
  SSEActivityBatchPayload,
  SSEChatEventsPayload,
  SSEInitiativeUpdatePayload,
  SSEInstanceResetPayload,
  SSERepoStatePayload,
  SSEWorkbenchUpdatePayload,
} from '../types.ts'

export interface EventSourceLike {
  onopen: ((ev: Event) => unknown) | null
  onerror: ((ev: Event) => unknown) | null
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void
  close(): void
}

export type EventSourceFactory = (url: string) => EventSourceLike

export interface SSEHandlers {
  onOpen?: () => void
  onReconnecting?: (attempt: number) => void
  onReposSnapshot?: (payload: ReposDiscoveryResponse) => void
  onRepoState?: (payload: SSERepoStatePayload) => void
  onWorkbenchUpdate?: (payload: SSEWorkbenchUpdatePayload) => void
  onChatEvents?: (payload: SSEChatEventsPayload) => void
  onActivityBatch?: (payload: SSEActivityBatchPayload) => void
  onInitiativeUpdate?: (payload: SSEInitiativeUpdatePayload) => void
  onInstanceReset?: (payload: SSEInstanceResetPayload) => void
  onHeartbeat?: (payload: { ts: string }) => void
}

export class WorkbenchSSEClient {
  private source: EventSourceLike | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private attempt = 0
  private repoKey: string | null = null
  private afterSeq = 0
  private afterChat = 0
  private readonly factory: EventSourceFactory
  private readonly handlers: SSEHandlers

  constructor(handlers: SSEHandlers, factory?: EventSourceFactory) {
    this.handlers = handlers
    this.factory =
      factory ??
      ((url: string) => {
        return new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike
      })
  }

  connect(opts: { repoKey: string | null; afterSeq?: number; afterChat?: number }): void {
    this.closed = false
    this.repoKey = opts.repoKey
    this.afterSeq = opts.afterSeq ?? 0
    this.afterChat = opts.afterChat ?? 0
    this.attempt = 0
    this.openSocket()
  }

  updateCursors(opts: { afterSeq?: number; afterChat?: number }): void {
    if (opts.afterSeq !== undefined && opts.afterSeq > this.afterSeq) {
      this.afterSeq = opts.afterSeq
    }
    if (opts.afterChat !== undefined && opts.afterChat > this.afterChat) {
      this.afterChat = opts.afterChat
    }
  }

  resetActivityCursor(): void {
    this.afterSeq = 0
  }

  close(): void {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.source) {
      this.source.close()
      this.source = null
    }
  }

  private buildUrl(): string {
    const params = new URLSearchParams()
    if (this.repoKey) {
      params.set('repo', this.repoKey)
      params.set('afterSeq', String(this.afterSeq))
      params.set('afterChat', String(this.afterChat))
    }
    const qs = params.toString()
    return `/api/v1/stream${qs ? `?${qs}` : ''}`
  }

  private openSocket(): void {
    if (this.closed) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.source) {
      this.source.close()
      this.source = null
    }

    const es = this.factory(this.buildUrl())
    this.source = es

    es.onopen = () => {
      if (this.closed || this.source !== es) return
      this.attempt = 0
      this.handlers.onOpen?.()
    }

    es.onerror = () => {
      if (this.closed || this.source !== es) return
      es.close()
      this.source = null
      this.attempt += 1
      this.handlers.onReconnecting?.(this.attempt)
      const delayMs = Math.min(8000, 600 * Math.pow(2, Math.min(this.attempt - 1, 4)))
      this.reconnectTimer = setTimeout(() => {
        this.openSocket()
      }, delayMs)
    }

    this.bindJsonEvent<ReposDiscoveryResponse>(es, 'repos.snapshot', (p) => {
      this.handlers.onReposSnapshot?.(p)
    })
    this.bindJsonEvent<SSERepoStatePayload>(es, 'repo.state', (p) => {
      this.handlers.onRepoState?.(p)
    })
    this.bindJsonEvent<SSEWorkbenchUpdatePayload>(es, 'workbench.update', (p) => {
      if (p.repoKey === this.repoKey && p.view) {
        if (typeof p.view.latestActivitySeq === 'number') {
          this.updateCursors({ afterSeq: p.view.latestActivitySeq })
        }
        const chatSeq = p.view.latestChatSeq ?? p.view.latest
        if (typeof chatSeq === 'number') {
          this.updateCursors({ afterChat: chatSeq })
        }
      }
      this.handlers.onWorkbenchUpdate?.(p)
    })
    this.bindJsonEvent<SSEChatEventsPayload>(es, 'chat.events', (p) => {
      if (p.repoKey === this.repoKey && typeof p.latest === 'number') {
        this.updateCursors({ afterChat: p.latest })
      }
      this.handlers.onChatEvents?.(p)
    })
    this.bindJsonEvent<SSEActivityBatchPayload>(es, 'activity.batch', (p) => {
      if (p.repoKey === this.repoKey && typeof p.latestSeq === 'number') {
        this.updateCursors({ afterSeq: p.latestSeq })
      }
      this.handlers.onActivityBatch?.(p)
    })
    this.bindJsonEvent<SSEInitiativeUpdatePayload>(es, 'initiative.update', (p) => {
      this.handlers.onInitiativeUpdate?.(p)
    })
    this.bindJsonEvent<SSEInstanceResetPayload>(es, 'instance.reset', (p) => {
      if (p.repoKey === this.repoKey) {
        this.afterSeq = 0
      }
      this.handlers.onInstanceReset?.(p)
    })
    this.bindJsonEvent<{ ts: string }>(es, 'heartbeat', (p) => {
      this.handlers.onHeartbeat?.(p)
    })
  }

  private bindJsonEvent<T>(es: EventSourceLike, eventName: string, handler: (payload: T) => void): void {
    es.addEventListener(eventName, (ev: MessageEvent) => {
      if (this.closed || this.source !== es) return
      try {
        const parsed = JSON.parse(String(ev.data)) as T
        handler(parsed)
      } catch {
        // ignore malformed SSE JSON payload safely
      }
    })
  }
}
