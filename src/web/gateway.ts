import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sanitizeSummary } from '../host/activity.ts'
import type { Config } from '../host/config.ts'
import type { LaunchOptions } from '../host/launch.ts'
import { isSameOriginRequest, isValidLoopbackHost, WebAuth } from './auth.ts'
import {
  DEFAULT_INTEGRATION_BRANCH_TIMEOUT_MS,
  DEFAULT_LONG_ACTION_TIMEOUT_MS,
  DEFAULT_VERIFY_WAIT_TIMEOUT_MS,
  GatewayError,
  RepoPool,
  type SseClientState,
} from './pool.ts'
import { pickLocalDirectory, probeProjectSetup, type PickDirectoryResult } from './project.ts'

export interface WebGatewayOptions {
  configPath?: string
  port?: number
  distDir?: string
  autoStartDefault?: boolean
  keepDaemons?: boolean
  autoRestartStale?: boolean
  codeStamp?: () => string
  activePollMs?: number
  idlePollMs?: number
  heartbeatMs?: number
  tokenTtlMs?: number
  sessionTtlMs?: number
  launchOptions?: LaunchOptions
  commandTimeouts?: Record<string, number>
  evalTimeoutMs?: number
  integrationBranchTimeoutMs?: number
  verifyWaitTimeoutMs?: number
  pickDirectory?: () => Promise<PickDirectoryResult>
}

export interface WebGateway {
  readonly port: number
  readonly url: string
  readonly launchToken: string
  readonly launchUrl: string
  readonly pool: RepoPool
  close(): Promise<void>
}

export const CSP_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

const DEFAULT_DIST_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url))
const MAX_JSON_BODY_BYTES = 256 * 1024

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

function securityHeaders(): Record<string, string> {
  return {
    'content-security-policy': CSP_POLICY,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
  extraHeaders: Record<string, string> = {},
) {
  res.writeHead(status, {
    ...securityHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(data))
}

function sendError(res: ServerResponse, status: number, code: string, error: string, extra?: Record<string, unknown>) {
  sendJson(res, status, { error, code, ...extra })
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_JSON_BODY_BYTES) {
      throw new GatewayError(413, 'BAD_REQUEST', 'Request body exceeds 256 KiB limit')
    }
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new GatewayError(400, 'BAD_REQUEST', 'Malformed JSON request body')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GatewayError(400, 'BAD_REQUEST', 'Expected a JSON object body')
  }
  return parsed as Record<string, unknown>
}

function unbuiltPlaceholderHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Local Web Workbench</title>
</head>
<body>
  <main>
    <h1>Local Web Workbench Gateway</h1>
    <p>Static UI bundle (<code>web/dist/</code>) is not built yet. Run <code>npm --prefix web run build</code> to serve the SPA.</p>
  </main>
</body>
</html>`
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new GatewayError(400, 'BAD_REQUEST', 'Invalid path encoding')
  }
}

function isSameOriginReferer(req: IncomingMessage, boundPort: number): boolean {
  const referer = req.headers.referer
  if (typeof referer !== 'string' || !referer.trim()) return true
  try {
    const parsed = new URL(referer.trim())
    const origin = parsed.origin.toLowerCase()
    return origin === `http://127.0.0.1:${boundPort}` || origin === `http://localhost:${boundPort}`
  } catch {
    return false
  }
}

function serveStatic(distDir: string, pathname: string, rawPath: string, res: ServerResponse) {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    sendError(res, 400, 'BAD_REQUEST', 'Invalid path encoding')
    return
  }
  if (
    decoded.includes('\0') ||
    /(?:^|\/)\.\.(?:\/|$)/.test(rawPath.split('?')[0]) ||
    /(?:^|\/)\.\.(?:\/|$)/.test(decoded)
  ) {
    sendError(res, 403, 'BAD_REQUEST', 'Forbidden path')
    return
  }
  const root = resolve(distDir)
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const candidate = resolve(root, rel)
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    sendError(res, 403, 'BAD_REQUEST', 'Forbidden path')
    return
  }

  const serveFile = (filePath: string) => {
    const realRoot = realpathSync(root)
    const realTarget = realpathSync(filePath)
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      sendError(res, 403, 'BAD_REQUEST', 'Forbidden path')
      return
    }
    const ext = extname(realTarget).toLowerCase()
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream'
    const body = readFileSync(realTarget)
    res.writeHead(200, {
      ...securityHeaders(),
      'content-type': contentType,
      'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=300',
    })
    res.end(body)
  }

  try {
    if (existsSync(candidate)) {
      const st = lstatSync(candidate)
      if (st.isSymbolicLink()) {
        sendError(res, 403, 'BAD_REQUEST', 'Forbidden path')
        return
      }
      if (st.isFile()) {
        serveFile(candidate)
        return
      }
    }
  } catch {
    /* fall through to SPA index fallback */
  }

  const hasExt = extname(rel).length > 0
  if (!hasExt) {
    const indexPath = join(root, 'index.html')
    try {
      if (existsSync(indexPath) && lstatSync(indexPath).isFile()) {
        serveFile(indexPath)
        return
      }
    } catch {
      /* render unbuilt placeholder */
    }
    res.writeHead(200, {
      ...securityHeaders(),
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(unbuiltPlaceholderHtml())
    return
  }

  res.writeHead(404, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' })
  res.end('Not Found')
}

function parseLastEventId(raw: string | string[] | undefined): { repoKey?: string; seq: number } | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (!value) return undefined
  const idx = value.lastIndexOf(':')
  if (idx > 0) {
    const seq = Number(value.slice(idx + 1))
    if (Number.isSafeInteger(seq) && seq >= 0) {
      return { repoKey: value.slice(0, idx), seq }
    }
  }
  const seq = Number(value)
  if (Number.isSafeInteger(seq) && seq >= 0) return { seq }
  return undefined
}

export async function createWebGateway(options: WebGatewayOptions = {}): Promise<WebGateway> {
  if (options.port !== undefined && (!Number.isSafeInteger(options.port) || options.port < 0 || options.port > 65535)) {
    throw new Error('Invalid gateway port')
  }

  const auth = new WebAuth({
    tokenTtlMs: options.tokenTtlMs,
    sessionTtlMs: options.sessionTtlMs,
  })
  const pool = new RepoPool({
    configPath: options.configPath,
    autoStartDefault: options.autoStartDefault,
    keepDaemons: options.keepDaemons,
    autoRestartStale: options.autoRestartStale,
    codeStamp: options.codeStamp,
    activePollMs: options.activePollMs,
    idlePollMs: options.idlePollMs,
    launchOptions: options.launchOptions,
    commandTimeouts: options.commandTimeouts,
  })
  const distDir = options.distDir ?? DEFAULT_DIST_DIR
  const activeSseResponses = new Set<ServerResponse>()
  let boundPort = options.port ?? 0
  let closed = false

  const server: Server = createServer(async (req, res) => {
    try {
      if (closed) {
        sendError(res, 503, 'HOST_UNAVAILABLE', 'Gateway is shutting down')
        return
      }
      if (!isValidLoopbackHost(req.headers.host, boundPort)) {
        sendError(res, 403, 'INVALID_HOST', 'Host header must match loopback gateway listener')
        return
      }

      const urlObj = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`)
      const pathname = urlObj.pathname

      if (req.method === 'POST' || pathname === '/api/v1/stream' || pathname === '/api/v1/session') {
        if (!isSameOriginRequest(req, boundPort) || !isSameOriginReferer(req, boundPort)) {
          sendError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin request rejected')
          return
        }
      }

      if (req.method === 'POST' && pathname === '/auth/exchange') {
        const body = await readJsonBody(req)
        const session = auth.exchange(body.token)
        if (!session) {
          sendError(res, 401, 'INVALID_TOKEN', 'Launch token is invalid, expired, or already used')
          return
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            csrfToken: session.csrfToken,
            expiresAt: new Date(session.expiresAt).toISOString(),
          },
          { 'set-cookie': auth.sessionCookieHeader(session) },
        )
        return
      }

      if (pathname.startsWith('/api/v1')) {
        const session = auth.authenticate(req)
        if (!session) {
          sendError(res, 401, 'UNAUTHORIZED', 'Authentication session required')
          return
        }
        if (req.method === 'POST' && !auth.verifyCsrf(req, session)) {
          sendError(res, 403, 'INVALID_CSRF', 'Missing or invalid X-CSRF-Token')
          return
        }

        if (req.method === 'GET' && pathname === '/api/v1/session') {
          sendJson(res, 200, {
            ok: true,
            csrfToken: session.csrfToken,
            expiresAt: new Date(session.expiresAt).toISOString(),
          })
          return
        }

        if (req.method === 'GET' && pathname === '/api/v1/repos') {
          const extra = isSameOriginRequest(req, boundPort)
            ? { 'x-csrf-token': session.csrfToken }
            : {}
          sendJson(res, 200, pool.listRepos(), extra)
          return
        }

        if (req.method === 'POST' && pathname === '/api/v1/system/pick-directory') {
          req.setTimeout(65_000)
          const picker = options.pickDirectory ?? pickLocalDirectory
          const result = await picker()
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'POST' && pathname === '/api/v1/repos/probe') {
          const body = await readJsonBody(req)
          const repoDir = typeof body.repoDir === 'string' ? body.repoDir : undefined
          const result = await probeProjectSetup({
            repoDir,
            configPath: pool.getConfigPath(),
            existingConfigs: pool.getExistingConfigs(),
          })
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'POST' && pathname === '/api/v1/repos') {
          const body = await readJsonBody(req)
          const created = await pool.addRepo(body as unknown as Config)
          sendJson(res, 201, created)
          return
        }

        if (req.method === 'GET' && pathname === '/api/v1/stream') {
          res.writeHead(200, {
            ...securityHeaders(),
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-store',
            connection: 'keep-alive',
          })
          res.flushHeaders?.()
          activeSseResponses.add(res)

          const focusRepoKey = urlObj.searchParams.get('repo') || undefined
          const afterSeq = new Map<string, number>()
          const afterChat = new Map<string, number>()

          const querySeqRaw = urlObj.searchParams.get('afterSeq')
          const queryChatRaw = urlObj.searchParams.get('afterChat')
          const lastEvent = parseLastEventId(req.headers['last-event-id'])
          if (focusRepoKey && querySeqRaw !== null) {
            const parsed = Number(querySeqRaw)
            if (Number.isSafeInteger(parsed) && parsed >= 0) afterSeq.set(focusRepoKey, parsed)
          } else if (lastEvent) {
            const targetKey = lastEvent.repoKey ?? focusRepoKey
            if (targetKey) afterSeq.set(targetKey, lastEvent.seq)
          }
          if (focusRepoKey && queryChatRaw !== null) {
            const parsed = Number(queryChatRaw)
            if (Number.isSafeInteger(parsed) && parsed >= 0) afterChat.set(focusRepoKey, parsed)
          }

          const sendSse = (event: string, data: unknown, id?: string) => {
            if (closed || res.writableEnded) return
            let frame = ''
            if (id) frame += `id: ${id}\n`
            frame += `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
            res.write(frame)
          }

          const clientState: SseClientState = {
            id: randomUUID(),
            focusRepoKey,
            afterSeq,
            afterChat,
            lastViewDigest: new Map(),
            lastInitiativesDigest: new Map(),
            send: sendSse,
          }

          const unsubscribe = pool.subscribe(clientState)
          const heartbeatMs = options.heartbeatMs ?? 15_000
          const heartbeat = setInterval(() => {
            sendSse('heartbeat', { ts: new Date().toISOString() })
          }, heartbeatMs)

          const cleanup = () => {
            clearInterval(heartbeat)
            unsubscribe()
            activeSseResponses.delete(res)
          }
          req.on('close', cleanup)
          res.on('close', cleanup)
          return
        }

        const repoMatch = /^\/api\/v1\/repos\/([^/]+)(?:\/(.*))?$/.exec(pathname)
        if (!repoMatch) {
          sendError(res, 404, 'BAD_REQUEST', 'Unknown API endpoint')
          return
        }
        const repoKey = safeDecode(repoMatch[1])
        const rest = repoMatch[2] ?? ''

        if (req.method === 'POST' && rest === 'activate') {
          const body = await readJsonBody(req)
          pool.assertRepositoryMatch(repoKey, body.repository)
          const repo = await pool.activate(repoKey)
          sendJson(res, 200, { repo })
          return
        }

        if (req.method === 'POST' && rest === 'stop') {
          const body = await readJsonBody(req)
          pool.assertRepositoryMatch(repoKey, body.repository)
          const repo = await pool.stopRepo(repoKey)
          sendJson(res, 200, { repo })
          return
        }

        if (req.method === 'POST' && rest === 'restart') {
          const body = await readJsonBody(req)
          pool.assertRepositoryMatch(repoKey, body.repository)
          const repo = await pool.restartRepo(repoKey)
          sendJson(res, 200, { repo })
          return
        }

        if (req.method === 'POST' && rest === 'remove') {
          const body = await readJsonBody(req)
          pool.assertRepositoryMatch(repoKey, body.repository)
          const result = await pool.removeRepo(
            repoKey,
            typeof body.confirmRepository === 'string' ? body.confirmRepository : '',
          )
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'GET' && rest === 'workbench') {
          const view = await pool.command(repoKey, 'workbench-view', {})
          sendJson(res, 200, view)
          return
        }

        if (req.method === 'GET' && rest === 'events') {
          const afterRaw = urlObj.searchParams.get('after') ?? '0'
          const after = Number(afterRaw)
          if (!Number.isSafeInteger(after) || after < 0) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Invalid after cursor')
          }
          const [view, items] = await Promise.all([
            pool.command(repoKey, 'chat-view', {}),
            pool.command(repoKey, 'chat-events', { after }),
          ])
          sendJson(res, 200, {
            stream: view.stream,
            latest: view.latest,
            items,
          })
          return
        }

        if (req.method === 'GET' && rest === 'activity') {
          const afterRaw = urlObj.searchParams.get('afterSeq') ?? '0'
          const afterSeq = Number(afterRaw)
          if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Invalid afterSeq cursor')
          }
          const owner = urlObj.searchParams.get('owner') || undefined
          const limitRaw = urlObj.searchParams.get('limit')
          const limit = limitRaw === null ? 200 : Number(limitRaw)
          if (!Number.isSafeInteger(limit) || limit <= 0) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Invalid activity limit')
          }
          const result = await pool.command(repoKey, 'workbench-activity', {
            afterSeq,
            ...(owner ? { owner } : {}),
            limit,
          })
          sendJson(res, 200, result)
          return
        }

        const actSeqMatch = /^activity\/(\d+)$/.exec(rest)
        if (req.method === 'GET' && actSeqMatch) {
          const seq = Number(actSeqMatch[1])
          if (!Number.isSafeInteger(seq) || seq <= 0) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Invalid activity sequence')
          }
          const result = await pool.command(repoKey, 'workbench-activity', { seq })
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'GET' && rest === 'traces') {
          const limitRaw = urlObj.searchParams.get('limit')
          const limit = limitRaw === null ? 50 : Number(limitRaw)
          if (!Number.isSafeInteger(limit) || limit <= 0) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Invalid trace limit')
          }
          const result = await pool.command(repoKey, 'debug-traces', { limit })
          sendJson(res, 200, result)
          return
        }

        const traceShowMatch = /^traces\/([^/]+)$/.exec(rest)
        if (req.method === 'GET' && traceShowMatch) {
          const traceId = safeDecode(traceShowMatch[1])
          const result = await pool.command(repoKey, 'debug-trace', { id: traceId })
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'GET' && rest === 'trace') {
          const keys = (['trigger', 'ticket', 'initiative'] as const).filter((k) => urlObj.searchParams.has(k))
          if (keys.length === 0) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Missing trigger, ticket, or initiative query parameter')
          }
          if (keys.length > 1) {
            throw new GatewayError(400, 'BAD_REQUEST', 'Specify only one of trigger, ticket, or initiative')
          }
          const paramKey = keys[0]
          const paramVal = urlObj.searchParams.get(paramKey)?.trim() ?? ''
          if (!paramVal) {
            throw new GatewayError(400, 'BAD_REQUEST', `Missing ${paramKey} query parameter`)
          }
          const result = await pool.command(repoKey, 'trace', { [paramKey]: paramVal })
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'GET' && rest === 'initiatives') {
          const result = await pool.command(repoKey, 'initiatives-list', {})
          sendJson(res, 200, result)
          return
        }

        const initPlanPreviewMatch = /^initiatives\/([^/]+)\/plan-preview$/.exec(rest)
        if (req.method === 'GET' && initPlanPreviewMatch) {
          const initiative = safeDecode(initPlanPreviewMatch[1])
          const entry = pool.requireEntry(repoKey)
          const result = await pool.command(repoKey, 'initiative-plan-preview', {
            repo: entry.repository,
            initiative,
          })
          sendJson(res, 200, result)
          return
        }

        const initEvalReadMatch = /^initiatives\/([^/]+)\/eval$/.exec(rest)
        if (req.method === 'GET' && initEvalReadMatch) {
          const initiative = safeDecode(initEvalReadMatch[1])
          const entry = pool.requireEntry(repoKey)
          const docPath = urlObj.searchParams.get('docPath')?.trim() || undefined
          const result = await pool.command(repoKey, 'initiative-eval', {
            repo: entry.repository,
            initiative,
            ...(docPath ? { docPath } : {}),
            mode: 'read',
          })
          sendJson(res, 200, result)
          return
        }

        const initShowMatch = /^initiatives\/([^/]+)$/.exec(rest)
        if (req.method === 'GET' && initShowMatch) {
          const initiative = safeDecode(initShowMatch[1])
          const result = await pool.command(repoKey, 'initiative-show', { initiative })
          sendJson(res, 200, result)
          return
        }

        const ticketChangesMatch = /^tickets\/([^/]+)\/changes$/.exec(rest)
        if (req.method === 'GET' && ticketChangesMatch) {
          const ticket = safeDecode(ticketChangesMatch[1])
          const path = urlObj.searchParams.get('path') ?? undefined
          const result = await pool.command(repoKey, 'ticket-changes', {
            ticket,
            ...(path !== undefined ? { path } : {}),
          })
          sendJson(res, 200, result)
          return
        }

        const ticketVerifyReadMatch = /^tickets\/([^/]+)\/verify$/.exec(rest)
        if (req.method === 'GET' && ticketVerifyReadMatch) {
          const ticket = safeDecode(ticketVerifyReadMatch[1])
          const entry = pool.requireEntry(repoKey)
          const result = await pool.command(repoKey, 'ticket-verify', {
            repo: entry.repository,
            ticket,
            action: 'status',
          })
          sendJson(res, 200, result)
          return
        }

        const ticketShowMatch = /^tickets\/([^/]+)$/.exec(rest)
        if (req.method === 'GET' && ticketShowMatch) {
          const ticket = safeDecode(ticketShowMatch[1])
          const result = await pool.command(repoKey, 'show', { ticket })
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          const entry = pool.assertRepositoryMatch(repoKey, body.repository)

          if (rest === 'say') {
            const result = await pool.command(
              repoKey,
              'say',
              { id: body.id, text: body.text },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
          if (rest === 'answer') {
            const result = await pool.command(
              repoKey,
              'answer',
              {
                id: body.id,
                repo: entry.repository,
                ticket: body.ticket,
                question: body.question,
                text: body.text,
                mode: body.mode,
              },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
          if (rest === 'submission') {
            const result = await pool.command(repoKey, 'submission', { id: body.id })
            sendJson(res, 200, result)
            return
          }
          if (rest === 'role-model') {
            const result = await pool.command(
              repoKey,
              'role-model',
              { role: body.role, model: body.model },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
          if (rest === 'grant-check') {
            const result = await pool.command(
              repoKey,
              'grant-check',
              { repo: entry.repository },
              { autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
          if (rest === 'grant') {
            if (body.confirmRepository !== entry.repository) {
              throw new GatewayError(
                400,
                'BAD_REQUEST',
                'Grant confirmation must explicitly match the target repository',
              )
            }
            const result = await pool.command(
              repoKey,
              'grant',
              {},
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
          if (rest === 'revoke') {
            const result = await pool.command(
              repoKey,
              'revoke',
              {},
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
          if (rest === 'faults/clear') {
            const owner = typeof body.owner === 'string' ? body.owner.trim() : ''
            if (!owner) {
              throw new GatewayError(400, 'BAD_REQUEST', 'Fault owner is required')
            }
            const result = await pool.command(
              repoKey,
              'clear-fault',
              { repo: entry.repository, owner },
              { notifyAfter: true, autoStart: false },
            )
            sendJson(res, 200, result)
            return
          }

          const initActionMatch =
            /^initiatives\/([^/]+)\/(message|approve|spawn|archive|waive|eval|gate-approve|deliverable-recover)$/.exec(
              rest,
            )
          if (initActionMatch) {
            const initiative = safeDecode(initActionMatch[1])
            const op = initActionMatch[2]
            if (op === 'message') {
              const result = await pool.command(
                repoKey,
                'initiative-message',
                {
                  repo: entry.repository,
                  id: body.id,
                  initiative,
                  text: body.text,
                },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            if (op === 'waive') {
              const result = await pool.command(
                repoKey,
                'initiative-waive',
                {
                  repo: entry.repository,
                  id: body.id,
                  initiative,
                  kind: body.kind,
                  target: body.target,
                  ...(body.targetSha256 !== undefined ? { targetSha256: body.targetSha256 } : {}),
                  reason: body.reason,
                  ...(body.waivedBy !== undefined ? { waivedBy: body.waivedBy } : {}),
                  ...(body.waiverId !== undefined ? { waiverId: body.waiverId } : {}),
                },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            if (op === 'eval') {
              const evalTimeoutMs =
                options.evalTimeoutMs ??
                options.commandTimeouts?.['initiative-eval'] ??
                DEFAULT_LONG_ACTION_TIMEOUT_MS
              const socketTimeoutMs = evalTimeoutMs + 10_000
              req.setTimeout(socketTimeoutMs)
              res.setTimeout(socketTimeoutMs)
              const result = await pool.command(
                repoKey,
                'initiative-eval',
                {
                  repo: entry.repository,
                  id: body.id,
                  initiative,
                  docPath: body.docPath,
                  ...(body.workType !== undefined ? { workType: body.workType } : {}),
                  ...(body.autoRevise !== undefined ? { autoRevise: body.autoRevise } : {}),
                  mode: 'run',
                },
                { notifyAfter: true, autoStart: true, timeoutMs: evalTimeoutMs },
              )
              sendJson(res, 200, result)
              return
            }
            if (op === 'gate-approve') {
              const result = await pool.command(
                repoKey,
                'initiative-gate-approve',
                {
                  repo: entry.repository,
                  id: body.id,
                  initiative,
                  gateId: body.gateId,
                  ...(body.revisionId !== undefined ? { revisionId: body.revisionId } : {}),
                  ...(body.planBundleSha256 !== undefined ? { planBundleSha256: body.planBundleSha256 } : {}),
                  ...(body.note !== undefined ? { note: body.note } : {}),
                  ...(body.approver !== undefined ? { approver: body.approver } : {}),
                },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            if (op === 'deliverable-recover') {
              const result = await pool.command(
                repoKey,
                'initiative-deliverable-recover',
                {
                  repo: entry.repository,
                  id: body.id,
                  initiative,
                  deliverableId: body.deliverableId,
                  action: body.action,
                  ...(body.upstreamDeliverableId !== undefined
                    ? { upstreamDeliverableId: body.upstreamDeliverableId }
                    : {}),
                  ...(body.reason !== undefined ? { reason: body.reason } : {}),
                  ...(body.actor !== undefined ? { actor: body.actor } : {}),
                  ...(body.revisionId !== undefined ? { revisionId: body.revisionId } : {}),
                },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            if (op === 'approve') {
              const result = await pool.command(
                repoKey,
                'initiative-approve',
                {
                  repo: entry.repository,
                  initiative,
                  docPath: body.docPath,
                  sha256: body.sha256,
                  ...(body.approver !== undefined ? { approver: body.approver } : {}),
                },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            if (op === 'spawn') {
              const result = await pool.command(
                repoKey,
                'initiative-spawn',
                {
                  repo: entry.repository,
                  id: body.id,
                  initiative,
                  approvalId: body.approvalId,
                  ...(body.deliverables !== undefined ? { deliverables: body.deliverables } : {}),
                  ...(body.tasks !== undefined ? { tasks: body.tasks } : {}),
                  ...(body.skipGates !== undefined ? { skipGates: body.skipGates } : {}),
                },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            const result = await pool.command(
              repoKey,
              'initiative-archive',
              {
                repo: entry.repository,
                initiative,
              },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }

          const initRevisionCreateMatch = /^initiatives\/([^/]+)\/revisions$/.exec(rest)
          if (initRevisionCreateMatch) {
            const initiative = safeDecode(initRevisionCreateMatch[1])
            const result = await pool.command(
              repoKey,
              'initiative-revision-create',
              {
                repo: entry.repository,
                id: body.id,
                initiative,
                ...(body.draftStage !== undefined ? { draftStage: body.draftStage } : {}),
                ...(body.reason !== undefined ? { reason: body.reason } : {}),
                ...(body.actor !== undefined ? { actor: body.actor } : {}),
                ...(body.baseCommit !== undefined ? { baseCommit: body.baseCommit } : {}),
              },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }

          const initRevisionCancelMatch = /^initiatives\/([^/]+)\/revisions\/cancel$/.exec(rest)
          if (initRevisionCancelMatch) {
            const initiative = safeDecode(initRevisionCancelMatch[1])
            const result = await pool.command(
              repoKey,
              'initiative-revision-cancel',
              {
                repo: entry.repository,
                id: body.id,
                initiative,
                ...(body.revisionId !== undefined ? { revisionId: body.revisionId } : {}),
                ...(body.reason !== undefined ? { reason: body.reason } : {}),
                ...(body.actor !== undefined ? { actor: body.actor } : {}),
              },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }

          const initTicketSupersedeMatch = /^initiatives\/([^/]+)\/tickets\/([^/]+)\/supersede$/.exec(rest)
          if (initTicketSupersedeMatch) {
            const initiative = safeDecode(initTicketSupersedeMatch[1])
            const ticketId = safeDecode(initTicketSupersedeMatch[2])
            const result = await pool.command(
              repoKey,
              'initiative-ticket-supersede',
              {
                repo: entry.repository,
                id: body.id,
                initiative,
                ticketId,
                reason: body.reason,
                ...(body.actor !== undefined ? { actor: body.actor } : {}),
                ...(body.targetRevisionId !== undefined ? { targetRevisionId: body.targetRevisionId } : {}),
                ...(body.includePriorPatch !== undefined ? { includePriorPatch: body.includePriorPatch } : {}),
              },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }

          const initIntegrationBranchMatch = /^initiatives\/([^/]+)\/integration-branch$/.exec(rest)
          if (initIntegrationBranchMatch) {
            const initiative = safeDecode(initIntegrationBranchMatch[1])
            const integrationBranchTimeoutMs =
              options.integrationBranchTimeoutMs ??
              options.commandTimeouts?.['initiative-integration-branch'] ??
              DEFAULT_INTEGRATION_BRANCH_TIMEOUT_MS
            const socketTimeoutMs = integrationBranchTimeoutMs + 10_000
            req.setTimeout(socketTimeoutMs)
            res.setTimeout(socketTimeoutMs)
            const result = await pool.command(
              repoKey,
              'initiative-integration-branch',
              {
                repo: entry.repository,
                id: body.id,
                initiative,
                action: body.action,
                ...(body.branch !== undefined ? { branch: body.branch } : {}),
                ...(body.baseCommit !== undefined ? { baseCommit: body.baseCommit } : {}),
                ...(body.confirm !== undefined ? { confirm: body.confirm } : {}),
              },
              { notifyAfter: true, autoStart: true, timeoutMs: integrationBranchTimeoutMs },
            )
            sendJson(res, 200, result)
            return
          }

          const ticketVerifyPostMatch = /^tickets\/([^/]+)\/verify$/.exec(rest)
          if (ticketVerifyPostMatch) {
            const ticket = safeDecode(ticketVerifyPostMatch[1])
            let verifyTimeoutMs: number | undefined
            if (body.action === 'run' && body.wait === true) {
              verifyTimeoutMs =
                options.verifyWaitTimeoutMs ??
                options.commandTimeouts?.['ticket-verify'] ??
                DEFAULT_VERIFY_WAIT_TIMEOUT_MS
              const socketTimeoutMs = verifyTimeoutMs + 10_000
              req.setTimeout(socketTimeoutMs)
              res.setTimeout(socketTimeoutMs)
            }
            const payload: Record<string, unknown> =
              body.action === 'run'
                ? {
                    repo: entry.repository,
                    id: body.id,
                    ticket,
                    action: 'run',
                    ...(body.summary !== undefined ? { summary: body.summary } : {}),
                    ...(body.wait !== undefined ? { wait: body.wait } : {}),
                  }
                : body.action === 'waive'
                  ? {
                      repo: entry.repository,
                      id: body.id,
                      ticket,
                      action: 'waive',
                      reason: body.reason,
                      ...(body.actor !== undefined ? { actor: body.actor } : {}),
                      ...(body.waiverId !== undefined ? { waiverId: body.waiverId } : {}),
                      ...(body.commit !== undefined ? { commit: body.commit } : {}),
                      ...(body.tree !== undefined ? { tree: body.tree } : {}),
                      ...(body.bundleSha256 !== undefined ? { bundleSha256: body.bundleSha256 } : {}),
                    }
                  : {
                      repo: entry.repository,
                      id: body.id,
                      ticket,
                      action: body.action,
                    }
            const result = await pool.command(repoKey, 'ticket-verify', payload, {
              notifyAfter: true,
              autoStart: true,
              mutating: true,
              ...(verifyTimeoutMs !== undefined ? { timeoutMs: verifyTimeoutMs } : {}),
            })
            sendJson(res, 200, result)
            return
          }

          const ticketActionMatch = /^tickets\/([^/]+)\/(review|pause|resume|retry|clear-excerpts|track-pr)$/.exec(
            rest,
          )
          if (ticketActionMatch) {
            const ticket = safeDecode(ticketActionMatch[1])
            const op = ticketActionMatch[2]
            if (op === 'review') {
              const result = await pool.command(
                repoKey,
                'review-submit',
                {
                  repo: entry.repository,
                  id: body.id,
                  ticket,
                  baseTree: body.baseTree,
                  ...(body.strategy !== undefined ? { strategy: body.strategy } : {}),
                  comments: body.comments,
                },
                { notifyAfter: true, autoStart: true },
              )
              if (result.conflict === true) {
                sendJson(res, 409, result)
                return
              }
              sendJson(res, 200, result)
              return
            }
            if (op === 'track-pr') {
              const result = await pool.command(
                repoKey,
                'track-pr',
                { ticket, pr: body.pr },
                { notifyAfter: true, autoStart: true },
              )
              sendJson(res, 200, result)
              return
            }
            const result = await pool.command(
              repoKey,
              op,
              op === 'retry' ? { repo: entry.repository, ticket } : { ticket },
              { notifyAfter: true, autoStart: true },
            )
            sendJson(res, 200, result)
            return
          }
        }

        sendError(res, 404, 'BAD_REQUEST', 'Unknown API route')
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'BAD_REQUEST', 'Method not allowed')
        return
      }

      serveStatic(distDir, pathname, req.url ?? '/', res)
    } catch (err) {
      if (err instanceof GatewayError) {
        sendError(res, err.status, err.code, err.message, err.details)
        return
      }
      const message = sanitizeSummary(err instanceof Error ? err.message : String(err))
      sendError(res, 500, 'INTERNAL_ERROR', message)
    }
  })

  server.requestTimeout = 30_000

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(boundPort, '127.0.0.1', () => resolveListen())
  })
  boundPort = (server.address() as AddressInfo).port

  try {
    await pool.initialize()
  } catch (err) {
    await pool.close()
    await new Promise<void>((r) => server.close(() => r()))
    throw err
  }

  const url = `http://127.0.0.1:${boundPort}`
  const launchUrl = `${url}/?token=${auth.launchToken}`

  return {
    port: boundPort,
    url,
    launchToken: auth.launchToken,
    launchUrl,
    pool,
    async close() {
      if (closed) return
      closed = true
      await pool.close()
      for (const sseRes of activeSseResponses) {
        try {
          sseRes.end()
        } catch {
          /* ignore already closed stream */
        }
      }
      activeSseResponses.clear()
      server.closeAllConnections?.()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
