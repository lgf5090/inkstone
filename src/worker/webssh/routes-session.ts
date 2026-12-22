// REST surface for WebSSH sessions: create, mint a one-time ticket, read status, and upgrade.
//
// The Worker side owns authentication, tickets and the Durable Object hand-off; the DO owns the SSH
// socket and the state machine. Every session lookup filters by `user_id`, so another account's id
// answers 404 even when the id exists.

import { Hono, type Context } from 'hono'
import type {
  WebsshSessionCreated,
  WebsshSessionTicket,
  WebsshSessionView,
} from '@shared/webssh/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { readJson, requestClientIp } from '../lib/request'
import { consumeD1MinuteBudget } from '../lib/rate-limit'
import { hashAuditValue, recordAudit } from './audit'
import {
  WEBSSH_API_PREFIX,
  WEBSSH_MAX_ACTIVE_SESSIONS_PER_USER,
  WEBSSH_MAX_SESSION_LIFETIME_MS,
  WEBSSH_PENDING_TTL_MS,
  WEBSSH_RECONNECT_GRACE_MS,
  WEBSSH_SESSION_CREATE_RATE_PER_MINUTE,
  WEBSSH_TICKET_TTL_MS,
  WEBSSH_WS_TICKET_COOKIE,
} from './constants'
import {
  consumeTicket,
  isCanonicalOrigin,
  issueTicket,
  WEBSSH_TICKET_TOKEN_MAX_LENGTH,
} from './session-ticket'
import { normalizeTerminalSize } from './ssh/types'
import { isProxyAllowed, isWebsshRegionHint, parseHostEgress, resolveEgressPlan } from './egress'
import { readWebsshSettings } from './settings'
import { WebsshRepository, type SessionHostRow, type SessionRow } from './repository'

export const websshSessionRoutes = new Hono<AppBindings>()

interface AuditEvent {
  eventType: Parameters<typeof recordAudit>[1]['eventType']
  sessionId?: string
  hostId?: string
  metadata?: Record<string, string | number | boolean | null>
}

function audit(c: Context<AppBindings>, event: AuditEvent): void {
  const userId = c.get('userId')
  if (!userId) return
  void hashAuditValue(requestClientIp(c))
    .then((ipHash) => recordAudit(c.env.DB, { userId, ipHash, ...event }))
    .catch((error) => console.warn('[inkstone] WebSSH audit write failed:', (error as Error).message))
}

async function loadHost(c: Context<AppBindings>, userId: string, hostId: string): Promise<SessionHostRow> {
  const row = await new WebsshRepository(c.env.DB, userId).hostForSession(hostId)
  if (!row) throw ApiError.notFound('That host does not exist')
  return row
}

async function loadSession(
  c: Context<AppBindings>,
  userId: string,
  sessionId: string,
): Promise<SessionRow> {
  const row = await new WebsshRepository(c.env.DB, userId).session(sessionId)
  if (!row) throw ApiError.notFound('That session does not exist')
  return row
}

function readRegion(value: unknown, field: string): string {
  if (value === undefined || value === null || value === '') return ''
  if (value === 'auto') return 'auto'
  if (typeof value !== 'string' || !isWebsshRegionHint(value)) {
    throw ApiError.badRequest(`${field} must be auto or a supported region hint`)
  }
  return value
}

websshSessionRoutes.post('/sessions', async (c) => {
  const userId = c.get('userId')
  const body = await readJson<{
    hostId?: unknown
    cols?: unknown
    rows?: unknown
    region?: unknown
    retryFromRegion?: unknown
  }>(c, 4096)
  if (typeof body.hostId !== 'string' || !isValidId(body.hostId)) throw ApiError.badRequest('Invalid host id')
  const size = normalizeTerminalSize(body.cols ?? 120, body.rows ?? 40)
  if (!size) throw ApiError.badRequest('Invalid terminal size')
  if (!c.env.WEBSSH_SESSION) throw new ApiError(503, 'storage_unavailable', 'The WebSSH session runtime is not bound')
  await consumeD1MinuteBudget(
    c.env.DB,
    'session-create',
    userId,
    WEBSSH_SESSION_CREATE_RATE_PER_MINUTE,
    'Too many WebSSH session creation attempts; try again shortly',
  )

  const host = await loadHost(c, userId, body.hostId)
  const settings = await readWebsshSettings(c.env.DB, userId)
  const requestedRegion = readRegion(body.region, 'region')
  const retryFromRegion = readRegion(body.retryFromRegion, 'retryFromRegion')
  const plan = resolveEgressPlan(parseHostEgress(host.egress), settings.egress, {
    regionOverride: requestedRegion && requestedRegion !== 'auto' ? requestedRegion : undefined,
    retryFrom: retryFromRegion || undefined,
  })
  if ((plan.mode === 'socks5' || plan.mode === 'http-connect')
    && !isProxyAllowed(plan.proxy, settings.egress.proxyAllowlist)) {
    throw ApiError.forbidden('This proxy host and port are not in the account allowlist')
  }
  const region = plan.regionHint

  const repository = new WebsshRepository(c.env.DB, userId)
  const now = Date.now()
  // Pending upgrades get a ticket-plus-reconnect grace period. Live rows are never swept merely
  // because output is quiet; the DO owns their input-idle and maximum-lifetime timers.
  await repository.closeStaleSessions(now, WEBSSH_PENDING_TTL_MS, WEBSSH_MAX_SESSION_LIFETIME_MS)

  const sessionId = newId()
  const ipHash = await hashAuditValue(requestClientIp(c))
  const userAgentHash = await hashAuditValue(c.req.header('User-Agent') ?? '')
  // The slot check and insert share one SQL statement so concurrent requests cannot both take the
  // final slot. The generated id is returned only when the guarded insert actually happened.
  const insertedId = await repository.insertPendingSession({
    id: sessionId,
    hostId: body.hostId,
    ipHash,
    userAgentHash,
    now,
    region,
    maxActive: WEBSSH_MAX_ACTIVE_SESSIONS_PER_USER,
  })
  if (!insertedId) {
    throw new ApiError(
      429,
      'too_many_attempts',
      `At most ${WEBSSH_MAX_ACTIVE_SESSIONS_PER_USER} WebSSH sessions may be open at once`,
    )
  }
  audit(c, {
    eventType: 'session_create',
    sessionId,
    hostId: body.hostId,
    metadata: {
      cols: size.cols,
      rows: size.rows,
      region,
      regionSource: plan.regionSource,
      mode: plan.mode,
      via: plan.mode === 'jump' ? plan.jumpHostId : plan.mode === 'direct' ? '' : `${plan.proxy.host}:${plan.proxy.port}`,
    },
  })
  if (retryFromRegion && retryFromRegion !== region) {
    await recordAudit(c.env.DB, {
      userId,
      sessionId,
      hostId: body.hostId,
      ipHash,
      eventType: 'egress_fallback',
      metadata: { reason: 'region', from: retryFromRegion, to: region },
    }).catch((error) => console.warn('[inkstone] WebSSH region switch audit failed:', error instanceof Error ? error.message : String(error)))
  }
  return c.json<WebsshSessionCreated>({ sessionId, status: 'pending', region }, 201)
})

websshSessionRoutes.post('/sessions/:id/ticket', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('id')
  if (!isValidId(sessionId)) throw ApiError.badRequest('Invalid session id')
  const origin = c.req.header('Origin')
  if (!isCanonicalOrigin(origin) || origin !== new URL(c.req.url).origin) {
    throw ApiError.forbidden('The WebSocket origin is not trusted')
  }
  const row = await loadSession(c, userId, sessionId)
  const resumable = row.status === 'connecting' || row.status === 'active'
  if (row.ended_at !== null || (row.status !== 'pending' && !resumable)) {
    throw ApiError.conflict('This session has already ended')
  }
  if (resumable && Number(row.last_activity_at) < Date.now() - WEBSSH_RECONNECT_GRACE_MS) {
    throw ApiError.conflict('The reconnect window for this session has expired')
  }

  const ticket = await issueTicket(c.env.DB, { userId, sessionId, origin })
  audit(c, { eventType: 'ticket_issue', sessionId, metadata: { expiresAt: ticket.expiresAt, resume: resumable } })
  const wsPath = `${WEBSSH_API_PREFIX}/sessions/${sessionId}/ws`
  const response = c.json<WebsshSessionTicket>({
    ticket: ticket.token,
    url: wsPath,
    expiresAt: ticket.expiresAt,
  })
  // Keeping the ticket out of the URL keeps it out of access logs and browser history; the cookie
  // is scoped to this one upgrade path and expires with the ticket itself.
  response.headers.append(
    'Set-Cookie',
    `${WEBSSH_WS_TICKET_COOKIE}=${encodeURIComponent(ticket.token)}; Path=${wsPath}; Max-Age=${Math.ceil(WEBSSH_TICKET_TTL_MS / 1000)}; HttpOnly; Secure; SameSite=Strict`,
  )
  return response
})

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() !== name) continue
    const raw = part.slice(separator + 1).trim()
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }
  return null
}

websshSessionRoutes.get('/sessions/:id', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('id')
  if (!isValidId(sessionId)) throw ApiError.badRequest('Invalid session id')
  const row = await loadSession(c, userId, sessionId)
  return c.json<WebsshSessionView>({
    id: sessionId,
    hostId: String(row.host_id ?? ''),
    status: row.status as WebsshSessionView['status'],
    region: String(row.region ?? ''),
    startedAt: Number(row.started_at),
    connectedAt: row.connected_at === null ? null : Number(row.connected_at),
    endedAt: row.ended_at === null ? null : Number(row.ended_at),
    lastActivityAt: Number(row.last_activity_at),
    closeReason: String(row.close_reason ?? ''),
    errorCode: String(row.error_code ?? ''),
    recordingId: String(row.recording_id ?? ''),
  })
})

/**
 * Precondition failures on the upgrade route answer as ordinary HTTP before any socket exists.
 * Throwing here would be correct for JSON routes but leaves a WebSocket client with a closed
 * transport instead of the reason, which is the one place a caller cannot read a body from.
 */
function upgradeError(
  c: Context<AppBindings>,
  status: 400 | 403 | 404 | 409 | 503,
  code: 'bad_request' | 'forbidden' | 'not_found' | 'conflict' | 'storage_unavailable',
  message: string,
): Response {
  return c.json({ error: { code, message } }, status)
}

/** The upgrade route. The ticket is consumed here, then the request is handed to the session DO. */
websshSessionRoutes.get('/sessions/:id/ws', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return upgradeError(c, 400, 'bad_request', 'This endpoint accepts only WebSocket upgrade requests')
  }
  const origin = c.req.header('Origin')
  if (!isCanonicalOrigin(origin) || origin !== new URL(c.req.url).origin) {
    return upgradeError(c, 403, 'forbidden', 'The WebSocket origin is not trusted')
  }
  const userId = c.get('userId')
  const sessionId = c.req.param('id')
  if (!isValidId(sessionId)) return upgradeError(c, 400, 'bad_request', 'Invalid session id')
  const ticket = readCookie(c.req.header('cookie'), WEBSSH_WS_TICKET_COOKIE)
  if (typeof ticket !== 'string' || ticket.length === 0 || ticket.length > WEBSSH_TICKET_TOKEN_MAX_LENGTH) {
    return upgradeError(c, 400, 'bad_request', 'A WebSocket ticket is required')
  }
  if (!c.env.WEBSSH_SESSION) {
    return upgradeError(c, 503, 'storage_unavailable', 'The WebSSH session runtime is not bound')
  }

  const row = await new WebsshRepository(c.env.DB, userId).pendingSession(sessionId)
  if (!row) return upgradeError(c, 404, 'not_found', 'That session does not exist')
  const resumable = row.status === 'connecting' || row.status === 'active'
  if (row.ended_at !== null || (row.status !== 'pending' && !resumable)) {
    return upgradeError(c, 409, 'conflict', 'This session has already ended')
  }
  if (resumable && Number(row.last_activity_at) < Date.now() - WEBSSH_RECONNECT_GRACE_MS) {
    return upgradeError(c, 409, 'conflict', 'The reconnect window for this session has expired')
  }

  const consumed = await consumeTicket(c.env.DB, { userId, sessionId, token: ticket, origin })
  if (consumed !== 'ok') {
    audit(c, { eventType: 'ticket_rejected', sessionId, metadata: { reason: consumed } })
    if (consumed === 'origin_mismatch') {
      return upgradeError(c, 403, 'forbidden', 'The WebSocket origin does not match the ticket')
    }
    return upgradeError(c, 404, 'not_found', 'This WebSocket ticket is not valid')
  }
  audit(c, { eventType: 'ticket_consumed', sessionId })

  // The session id is both the Durable Object name's second half and the D1 row key, so one
  // browser session always lands on one DO instance. Only the first `get()` respects the hint,
  // which is why the region chosen when the row was created is persisted and replayed here.
  const objectId = c.env.WEBSSH_SESSION.idFromName(`${userId}:${sessionId}`)
  const stub = isWebsshRegionHint(row.region)
    ? c.env.WEBSSH_SESSION.get(objectId, { locationHint: row.region })
    : c.env.WEBSSH_SESSION.get(objectId)
  const forwardedUrl = new URL(c.req.url)
  forwardedUrl.searchParams.set('u', userId)
  forwardedUrl.searchParams.set('s', sessionId)
  forwardedUrl.searchParams.delete('ticket')
  return stub.fetch(new Request(forwardedUrl.toString(), c.req.raw))
})
