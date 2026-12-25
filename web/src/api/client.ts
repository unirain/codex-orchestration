import type {
  ActivityDetailResponse,
  ActivityListResponse,
  AddRepoPayload,
  AddRepoResponse,
  AuthExchangeResponse,
  ChatEvent,
  DebugTraceDetail,
  DebugTracesListResponse,
  GrantCheckResponse,
  InitiativeApproveResponse,
  InitiativeArchiveResponse,
  InitiativeDeliverableRecoverPayload,
  InitiativeDeliverableRecoverResponse,
  InitiativeDetailResponse,
  InitiativeEvalPayload,
  InitiativeEvalResponse,
  InitiativeGateApprovePayload,
  InitiativeGateApproveResponse,
  InitiativeIntegrationBranchPayload,
  InitiativeIntegrationBranchResponse,
  InitiativeMessageResponse,
  InitiativePlanPreviewResponse,
  InitiativeRevisionCancelPayload,
  InitiativeRevisionCancelResponse,
  InitiativeRevisionCreatePayload,
  InitiativeRevisionCreateResponse,
  InitiativeSpawnDeliverableInput,
  InitiativeSpawnResponse,
  InitiativeSpawnTaskInput,
  InitiativesListResponse,
  InitiativeTicketSupersedePayload,
  InitiativeTicketSupersedeResponse,
  InitiativeWaivePayload,
  InitiativeWaiveResponse,
  PickDirectoryResult,
  ProjectProbeResponse,
  RemoveRepoResponse,
  ReposDiscoveryResponse,
  RepoSummary,
  RetryResponse,
  ReviewCommentPayload,
  ReviewConflict,
  ReviewReceipt,
  ReviewStrategy,
  Role,
  TicketChangesResponse,
  TicketVerifyRunPayload,
  TicketVerifyRunResponse,
  TicketVerifyStatusResponse,
  TicketVerifyWaivePayload,
  TicketVerifyWaiveResponse,
  TraceResponse,
  WorkbenchView,
} from '../types.ts'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly payload: Record<string, unknown>

  constructor(status: number, code: string, message: string, payload: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.payload = payload
  }
}

export function extractLaunchTokenFromLocation(loc: Pick<Location, 'search' | 'hash'> = window.location): string | null {
  if (loc.search) {
    const params = new URLSearchParams(loc.search)
    const qToken = params.get('token')
    if (qToken && qToken.trim()) return qToken.trim()
  }
  if (loc.hash && loc.hash.length > 1) {
    const rawHash = loc.hash.startsWith('#') ? loc.hash.slice(1) : loc.hash
    const hashParams = new URLSearchParams(rawHash)
    const hToken = hashParams.get('token')
    if (hToken && hToken.trim()) return hToken.trim()
  }
  return null
}

export function clearLaunchTokenFromUrl(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  const url = new URL(window.location.href)
  let changed = false
  if (url.searchParams.has('token')) {
    url.searchParams.delete('token')
    changed = true
  }
  if (url.hash && url.hash.includes('token=')) {
    const rawHash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash
    const hashParams = new URLSearchParams(rawHash)
    if (hashParams.has('token')) {
      hashParams.delete('token')
      const remaining = hashParams.toString()
      url.hash = remaining ? `#${remaining}` : ''
      changed = true
    }
  }
  if (changed) {
    const next = `${url.pathname}${url.search}${url.hash}`
    window.history.replaceState(null, '', next)
  }
}

export type FetchLike = typeof fetch

export class WorkbenchApiClient {
  private csrfToken: string | null = null
  private readonly fetchImpl: FetchLike
  private inflightExchange = new Map<string, Promise<AuthExchangeResponse>>()
  private inflightSession: Promise<AuthExchangeResponse | null> | null = null

  constructor(fetchImpl?: FetchLike) {
    this.fetchImpl = fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  }

  getCsrfToken(): string | null {
    return this.csrfToken
  }

  setCsrfToken(token: string | null): void {
    this.csrfToken = token
  }

  async exchangeToken(token: string): Promise<AuthExchangeResponse> {
    const existing = this.inflightExchange.get(token)
    if (existing) return existing
    const promise = (async () => {
      const res = await this.fetchImpl('/auth/exchange', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      const data = await this.parseJson(res)
      if (!res.ok) {
        throw this.toApiError(res.status, data)
      }
      const payload = data as unknown as AuthExchangeResponse
      this.csrfToken = payload.csrfToken
      return payload
    })()
    this.inflightExchange.set(token, promise)
    try {
      return await promise
    } finally {
      this.inflightExchange.delete(token)
    }
  }

  async fetchSession(): Promise<AuthExchangeResponse | null> {
    if (this.inflightSession) return this.inflightSession
    const promise = (async () => {
      const res = await this.fetchImpl('/api/v1/session', {
        method: 'GET',
        credentials: 'same-origin',
      })
      const data = await this.parseJson(res)
      if (res.status === 404) {
        return null
      }
      if (!res.ok) {
        throw this.toApiError(res.status, data)
      }
      const payload = data as unknown as AuthExchangeResponse
      if (payload.csrfToken) {
        this.csrfToken = payload.csrfToken
      }
      return payload
    })()
    this.inflightSession = promise
    try {
      return await promise
    } finally {
      this.inflightSession = null
    }
  }

  private async ensureCsrfToken(): Promise<void> {
    if (this.csrfToken) return
    try {
      await this.fetchSession()
    } catch {
      /* let the upcoming POST surface the exact server error */
    }
  }

  async listRepos(): Promise<ReposDiscoveryResponse> {
    return this.get<ReposDiscoveryResponse>('/api/v1/repos')
  }

  async pickDirectory(): Promise<PickDirectoryResult> {
    return this.post<PickDirectoryResult>('/api/v1/system/pick-directory', {})
  }

  async probeProject(repoDir?: string): Promise<ProjectProbeResponse> {
    return this.post<ProjectProbeResponse>('/api/v1/repos/probe', repoDir ? { repoDir } : {})
  }

  async addRepo(payload: AddRepoPayload): Promise<AddRepoResponse> {
    return this.post<AddRepoResponse>('/api/v1/repos', payload as unknown as Record<string, unknown>)
  }

  async removeRepo(
    repoKey: string,
    repository: string,
    confirmRepository: string,
  ): Promise<RemoveRepoResponse> {
    return this.post<RemoveRepoResponse>(`/api/v1/repos/${encodeURIComponent(repoKey)}/remove`, {
      repository,
      confirmRepository,
    })
  }

  async activateRepo(repoKey: string, repository: string): Promise<{ repo: RepoSummary }> {
    return this.post<{ repo: RepoSummary }>(`/api/v1/repos/${encodeURIComponent(repoKey)}/activate`, {
      repository,
    })
  }

  async stopRepo(repoKey: string, repository: string): Promise<{ repo: RepoSummary }> {
    return this.post<{ repo: RepoSummary }>(`/api/v1/repos/${encodeURIComponent(repoKey)}/stop`, {
      repository,
    })
  }

  async restartRepo(repoKey: string, repository: string): Promise<{ repo: RepoSummary }> {
    return this.post<{ repo: RepoSummary }>(`/api/v1/repos/${encodeURIComponent(repoKey)}/restart`, {
      repository,
    })
  }

  async getWorkbench(repoKey: string): Promise<WorkbenchView> {
    return this.get<WorkbenchView>(`/api/v1/repos/${encodeURIComponent(repoKey)}/workbench`)
  }

  async getChatEvents(repoKey: string, after = 0): Promise<ChatEvent[]> {
    const data = await this.get<ChatEvent[] | { items: ChatEvent[] }>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/events?after=${encodeURIComponent(String(after))}`,
    )
    return Array.isArray(data) ? data : (data.items ?? [])
  }

  async getActivity(
    repoKey: string,
    opts: { afterSeq?: number; owner?: string; limit?: number } = {},
  ): Promise<ActivityListResponse> {
    const params = new URLSearchParams()
    if (opts.afterSeq !== undefined) params.set('afterSeq', String(opts.afterSeq))
    if (opts.owner) params.set('owner', opts.owner)
    if (opts.limit !== undefined) params.set('limit', String(opts.limit))
    const qs = params.toString()
    return this.get<ActivityListResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/activity${qs ? `?${qs}` : ''}`,
    )
  }

  async getActivityDetail(repoKey: string, seq: number): Promise<ActivityDetailResponse> {
    return this.get<ActivityDetailResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/activity/${encodeURIComponent(String(seq))}`,
    )
  }

  async getTicketChanges(
    repoKey: string,
    ticketId: string,
    path?: string,
  ): Promise<TicketChangesResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : ''
    return this.get<TicketChangesResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/changes${qs}`,
    )
  }

  async submitReview(
    repoKey: string,
    ticketId: string,
    payload: {
      repository: string
      id: string
      baseTree: string
      strategy: ReviewStrategy
      comments: ReviewCommentPayload[]
    },
  ): Promise<{ kind: 'receipt'; receipt: ReviewReceipt } | { kind: 'conflict'; conflict: ReviewConflict }> {
    const attempt = async () => {
      await this.ensureCsrfToken()
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (this.csrfToken) {
        headers['X-CSRF-Token'] = this.csrfToken
      }
      const res = await this.fetchImpl(
        `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/review`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify(payload),
        },
      )
      const data = await this.parseJson(res)
      return { res, data }
    }

    let { res, data } = await attempt()
    if (res.status === 403 && data.code === 'INVALID_CSRF') {
      this.csrfToken = null
      const refreshed = await this.fetchSession().catch(() => null)
      if (refreshed?.csrfToken) {
        ;({ res, data } = await attempt())
      }
    }
    if (res.status === 409 && data.code === 'BASE_TREE_CONFLICT') {
      return {
        kind: 'conflict',
        conflict: data as unknown as ReviewConflict,
      }
    }
    if (!res.ok) {
      throw this.toApiError(res.status, data)
    }
    return {
      kind: 'receipt',
      receipt: data as unknown as ReviewReceipt,
    }
  }

  async say(repoKey: string, repository: string, id: string, text: string): Promise<{ trigger: string; thread: string }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/say`, {
      repository,
      id,
      text,
    })
  }

  async answer(
    repoKey: string,
    payload: {
      repository: string
      id: string
      ticket: string
      question: string
      text: string
      mode: 'continue' | 'save'
    },
  ): Promise<{ id: string; ticket: string; question: string; status: string }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/answer`, payload)
  }

  async checkSubmission(repoKey: string, repository: string, id: string): Promise<unknown> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/submission`, {
      repository,
      id,
    })
  }

  async pauseTicket(repoKey: string, ticketId: string, repository: string): Promise<{ paused: string }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/pause`, {
      repository,
    })
  }

  async resumeTicket(repoKey: string, ticketId: string, repository: string): Promise<{ resumed: string }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/resume`, {
      repository,
    })
  }

  async retryTicket(repoKey: string, ticketId: string, repository: string): Promise<RetryResponse> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/retry`, {
      repository,
    })
  }

  async clearExcerpts(repoKey: string, ticketId: string, repository: string): Promise<{ cleared: string }> {
    return this.post(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/clear-excerpts`,
      { repository },
    )
  }

  async trackPr(repoKey: string, ticketId: string, repository: string, pr: number): Promise<{ ticket: string; tracked: number }> {
    return this.post(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/track-pr`,
      { repository, pr },
    )
  }

  async setRoleModel(
    repoKey: string,
    repository: string,
    role: Role,
    model: string,
  ): Promise<{ role: Role; newSessionModel: string }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/role-model`, {
      repository,
      role,
      model,
    })
  }

  async grantCheck(repoKey: string, repository: string): Promise<GrantCheckResponse> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/grant-check`, {
      repository,
    })
  }

  async grant(repoKey: string, repository: string, confirmRepository: string): Promise<{ repository: string; remoteWrites: boolean }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/grant`, {
      repository,
      confirmRepository,
    })
  }

  async revoke(repoKey: string, repository: string): Promise<{ repository: string; remoteWrites: boolean }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/revoke`, {
      repository,
    })
  }

  async clearFault(
    repoKey: string,
    repository: string,
    owner: string,
  ): Promise<{ ok: boolean; owner: string; cleared: boolean }> {
    return this.post(`/api/v1/repos/${encodeURIComponent(repoKey)}/faults/clear`, {
      repository,
      owner,
    })
  }

  async getTicketDetail(repoKey: string, ticketId: string): Promise<Record<string, unknown>> {
    return this.get(`/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}`)
  }

  async getTrace(repoKey: string, triggerId: string): Promise<TraceResponse> {
    return this.trace(repoKey, { trigger: triggerId })
  }

  async trace(
    repoKey: string,
    query: { trigger?: string; ticket?: string; initiative?: string },
  ): Promise<TraceResponse> {
    const params = new URLSearchParams()
    if (query.trigger) params.set('trigger', query.trigger)
    else if (query.ticket) params.set('ticket', query.ticket)
    else if (query.initiative) params.set('initiative', query.initiative)
    return this.get<TraceResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/trace?${params.toString()}`,
    )
  }

  async listDebugTraces(repoKey: string, limit = 50): Promise<DebugTracesListResponse> {
    return this.get<DebugTracesListResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/traces?limit=${encodeURIComponent(String(limit))}`,
    )
  }

  async getDebugTrace(repoKey: string, traceId: string): Promise<DebugTraceDetail> {
    return this.get<DebugTraceDetail>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/traces/${encodeURIComponent(traceId)}`,
    )
  }

  async listInitiatives(repoKey: string): Promise<InitiativesListResponse> {
    return this.get<InitiativesListResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives`,
    )
  }

  async getInitiative(repoKey: string, initiativeId: string): Promise<InitiativeDetailResponse> {
    return this.get<InitiativeDetailResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}`,
    )
  }

  async getInitiativePlanPreview(
    repoKey: string,
    initiativeId: string,
  ): Promise<InitiativePlanPreviewResponse> {
    return this.get<InitiativePlanPreviewResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/plan-preview`,
    )
  }

  async waiveInitiative(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeWaivePayload,
  ): Promise<InitiativeWaiveResponse> {
    return this.post<InitiativeWaiveResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/waive`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async runInitiativeEval(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeEvalPayload,
  ): Promise<InitiativeEvalResponse> {
    return this.post<InitiativeEvalResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/eval`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async approveInitiativeGate(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeGateApprovePayload,
  ): Promise<InitiativeGateApproveResponse> {
    return this.post<InitiativeGateApproveResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/gate-approve`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async recoverDeliverable(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeDeliverableRecoverPayload,
  ): Promise<InitiativeDeliverableRecoverResponse> {
    return this.post<InitiativeDeliverableRecoverResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/deliverable-recover`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async sendInitiativeMessage(
    repoKey: string,
    initiativeId: string,
    payload: { repository: string; id: string; text: string },
  ): Promise<InitiativeMessageResponse> {
    return this.post<InitiativeMessageResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/message`,
      payload,
    )
  }

  async approveInitiativeDoc(
    repoKey: string,
    initiativeId: string,
    payload: { repository: string; docPath: string; sha256: string; approver?: string },
  ): Promise<InitiativeApproveResponse> {
    return this.post<InitiativeApproveResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/approve`,
      payload,
    )
  }

  async spawnInitiativeTickets(
    repoKey: string,
    initiativeId: string,
    payload: {
      repository: string
      id: string
      approvalId: string
      deliverables?: InitiativeSpawnDeliverableInput[]
      tasks?: InitiativeSpawnTaskInput[]
      skipGates?: string[]
    },
  ): Promise<InitiativeSpawnResponse> {
    return this.post<InitiativeSpawnResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/spawn`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async archiveInitiative(
    repoKey: string,
    initiativeId: string,
    repository: string,
  ): Promise<InitiativeArchiveResponse> {
    return this.post<InitiativeArchiveResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/archive`,
      { repository },
    )
  }

  // ================= MVP-2 FROZEN CONTRACT METHODS =================

  async createInitiativeRevision(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeRevisionCreatePayload,
  ): Promise<InitiativeRevisionCreateResponse> {
    return this.post<InitiativeRevisionCreateResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/revisions`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async cancelInitiativeRevision(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeRevisionCancelPayload,
  ): Promise<InitiativeRevisionCancelResponse> {
    return this.post<InitiativeRevisionCancelResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/revisions/cancel`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async supersedeInitiativeTicket(
    repoKey: string,
    initiativeId: string,
    ticketId: string,
    payload: InitiativeTicketSupersedePayload,
  ): Promise<InitiativeTicketSupersedeResponse> {
    return this.post<InitiativeTicketSupersedeResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/tickets/${encodeURIComponent(ticketId)}/supersede`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async configureIntegrationBranch(
    repoKey: string,
    initiativeId: string,
    payload: InitiativeIntegrationBranchPayload,
  ): Promise<InitiativeIntegrationBranchResponse> {
    return this.post<InitiativeIntegrationBranchResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/initiatives/${encodeURIComponent(initiativeId)}/integration-branch`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async getTicketVerifyStatus(
    repoKey: string,
    ticketId: string,
  ): Promise<TicketVerifyStatusResponse> {
    return this.get<TicketVerifyStatusResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/verify`,
    )
  }

  async runTicketVerify(
    repoKey: string,
    ticketId: string,
    payload: TicketVerifyRunPayload,
  ): Promise<TicketVerifyRunResponse> {
    return this.post<TicketVerifyRunResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/verify`,
      payload as unknown as Record<string, unknown>,
    )
  }

  async waiveTicketVerify(
    repoKey: string,
    ticketId: string,
    payload: TicketVerifyWaivePayload,
  ): Promise<TicketVerifyWaiveResponse> {
    return this.post<TicketVerifyWaiveResponse>(
      `/api/v1/repos/${encodeURIComponent(repoKey)}/tickets/${encodeURIComponent(ticketId)}/verify`,
      payload as unknown as Record<string, unknown>,
    )
  }

  private async get<T>(url: string): Promise<T> {
    const res = await this.fetchImpl(url, {
      method: 'GET',
      credentials: 'same-origin',
    })
    const headerCsrf = res.headers?.get?.('x-csrf-token')
    if (headerCsrf && !this.csrfToken) {
      this.csrfToken = headerCsrf
    }
    const data = await this.parseJson(res)
    if (!res.ok) {
      throw this.toApiError(res.status, data)
    }
    return data as unknown as T
  }

  private async post<T>(url: string, body: Record<string, unknown>): Promise<T> {
    const attempt = async () => {
      await this.ensureCsrfToken()
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (this.csrfToken) {
        headers['X-CSRF-Token'] = this.csrfToken
      }
      const res = await this.fetchImpl(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(body),
      })
      const data = await this.parseJson(res)
      return { res, data }
    }

    let { res, data } = await attempt()
    if (res.status === 403 && data.code === 'INVALID_CSRF') {
      this.csrfToken = null
      const refreshed = await this.fetchSession().catch(() => null)
      if (refreshed?.csrfToken) {
        ;({ res, data } = await attempt())
      }
    }
    if (!res.ok) {
      throw this.toApiError(res.status, data)
    }
    return data as unknown as T
  }

  private async parseJson(res: Response): Promise<Record<string, unknown>> {
    try {
      const text = await res.text()
      if (!text) return {}
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  private toApiError(status: number, data: Record<string, unknown>): ApiError {
    const code = typeof data.code === 'string' && data.code ? data.code : `HTTP_${status}`
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `请求失败 (${status} ${code})`
    return new ApiError(status, code, msg, data)
  }
}
