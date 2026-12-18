import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export const SESSION_COOKIE = 'orch_session'

export interface SessionRecord {
  id: string
  csrfToken: string
  expiresAt: number
}

export interface AuthOptions {
  tokenTtlMs?: number
  sessionTtlMs?: number
  now?: () => number
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function isValidLoopbackHost(hostHeader: string | undefined, boundPort: number): boolean {
  if (!hostHeader) return false
  const normalized = hostHeader.trim().toLowerCase()
  return normalized === `127.0.0.1:${boundPort}` || normalized === `localhost:${boundPort}`
}

export function isSameOriginRequest(req: IncomingMessage, boundPort: number): boolean {
  const fetchSite = req.headers['sec-fetch-site']
  if (typeof fetchSite === 'string' && fetchSite.trim()) {
    const val = fetchSite.trim().toLowerCase()
    if (val !== 'same-origin' && val !== 'none') return false
  }
  const origin = req.headers.origin
  if (typeof origin === 'string') {
    const normalized = origin.trim().toLowerCase()
    if (normalized !== `http://127.0.0.1:${boundPort}` && normalized !== `http://localhost:${boundPort}`) {
      return false
    }
  }
  return true
}

export function parseCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    if (key === name) {
      return part.slice(idx + 1).trim()
    }
  }
  return undefined
}

export class WebAuth {
  readonly launchToken: string
  private readonly launchExpiresAt: number
  private launchConsumed = false
  private readonly sessionTtlMs: number
  private readonly now: () => number
  private readonly sessions = new Map<string, SessionRecord>()

  constructor(options: AuthOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    const tokenTtlMs = options.tokenTtlMs ?? 5 * 60_000
    this.sessionTtlMs = options.sessionTtlMs ?? 24 * 60 * 60_000
    this.launchToken = randomBytes(32).toString('hex')
    this.launchExpiresAt = this.now() + tokenTtlMs
  }

  exchange(token: unknown): SessionRecord | null {
    if (typeof token !== 'string' || !token) return null
    if (this.launchConsumed || this.now() > this.launchExpiresAt) return null
    if (!constantTimeEqual(token, this.launchToken)) return null
    this.launchConsumed = true
    const session: SessionRecord = {
      id: randomBytes(32).toString('hex'),
      csrfToken: randomBytes(32).toString('hex'),
      expiresAt: this.now() + this.sessionTtlMs,
    }
    this.sessions.set(session.id, session)
    return session
  }

  authenticate(req: IncomingMessage): SessionRecord | null {
    const sid = parseCookie(req.headers.cookie, SESSION_COOKIE)
    if (!sid) return null
    const session = this.sessions.get(sid)
    if (!session) return null
    if (this.now() > session.expiresAt) {
      this.sessions.delete(sid)
      return null
    }
    return session
  }

  verifyCsrf(req: IncomingMessage, session: SessionRecord): boolean {
    const raw = req.headers['x-csrf-token']
    if (typeof raw !== 'string' || !raw) return false
    return constantTimeEqual(raw.trim(), session.csrfToken)
  }

  sessionCookieHeader(session: SessionRecord): string {
    return `${SESSION_COOKIE}=${session.id}; HttpOnly; SameSite=Strict; Path=/`
  }
}
