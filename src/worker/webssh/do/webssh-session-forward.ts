/** Session port forwarding authorization and management methods. */
import type { WebsshForwardGrant } from '@shared/webssh/types'
import { newId } from '../../lib/id'
import { readDevAllowPrivateHosts } from '../connection'
import { WEBSSH_API_PREFIX, WEBSSH_FORWARD_MAX_ACTIVE_PER_SESSION, WEBSSH_FORWARD_MAX_REQUEST_BYTES, WEBSSH_FORWARD_TTL_MS, WEBSSH_FORWARD_MAX_PENDING_PER_SESSION } from '../constants'
import { ForwardProxyError, forwardHttpRequest, isLoopbackTargetHost, normalizeForwardHost, normalizeForwardPort } from '../forwarding/proxy'
import { sftpJson, sftpJsonError } from './webssh-session-support'
import type { ForwardGrantRow } from './webssh-session-support'
import { WebsshSessionMonitor } from './webssh-session-monitor'
export abstract class WebsshSessionForward extends WebsshSessionMonitor {

  async loadActiveForwardSession(sessionId: string, userId: string): Promise<string | null> {
    const row = await this.env.DB.prepare(
      `SELECT status, host_id FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, userId)
      .first<{ status: string; host_id: string }>()
    if (!row || row.status !== 'active' || this.finalized) return null
    this.sessionId = sessionId
    this.userId = userId
    this.hostId = row.host_id
    this.touch()
    return row.host_id
  }

  pruneForwardGrants(now: number): void {
    for (const [token, grant] of this.forwardGrants) {
      if (grant.expiresAt <= now) this.forwardGrants.delete(token)
    }
  }

  forwardGrantView(grant: ForwardGrantRow): WebsshForwardGrant {
    return {
      token: grant.token,
      sessionId: this.sessionId,
      hostId: this.hostId,
      targetHost: grant.host,
      targetPort: grant.port,
      url: `${WEBSSH_API_PREFIX}/sessions/${this.sessionId}/forward/${grant.token}/`,
      createdAt: grant.createdAt,
      expiresAt: grant.expiresAt,
      requests: grant.requests,
    }
  }

  async handleForwardManagement(request: Request, sessionId: string, userId: string): Promise<Response> {
    if (request.method !== 'POST') return sftpJsonError(405, 'method_not_allowed', 'Forward operations are POST-only')
    if (!await this.loadActiveForwardSession(sessionId, userId)) {
      return sftpJsonError(409, 'session_not_ready', 'The SSH session is not active')
    }
    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body')
      body = parsed as Record<string, unknown>
    } catch {
      return sftpJsonError(400, 'bad_request', 'The forward body must be a JSON object')
    }

    const now = Date.now()
    this.pruneForwardGrants(now)
    const op = body.op
    if (op === 'status') {
      return sftpJson({ grants: [...this.forwardGrants.values()].map((grant) => this.forwardGrantView(grant)) })
    }
    if (op === 'stop') {
      const token = body.token
      if (typeof token !== 'string' || token.length === 0) return sftpJsonError(400, 'bad_request', 'A forward token is required')
      const stopped = this.forwardGrants.delete(token)
      if (stopped) await this.audit('forward_stop', { hostId: this.hostId, metadata: { token, region: this.egressRegion } })
      return sftpJson({ stopped })
    }
    if (op !== 'create') return sftpJsonError(400, 'bad_request', 'Unsupported forward operation')

    const host = normalizeForwardHost(body.host)
    const port = normalizeForwardPort(body.port)
    if (!host || !port) return sftpJsonError(400, 'bad_request', 'The forward target host or port is invalid')
    const allowPrivate = readDevAllowPrivateHosts(this.env.WEBSSH_DEV_ALLOW_PRIVATE_HOSTS)
    if (!isLoopbackTargetHost(host) && !allowPrivate) {
      await this.audit('forward_blocked', { hostId: this.hostId, metadata: { host, port, reason: 'non_loopback', region: this.egressRegion } })
      return sftpJsonError(403, 'forward_blocked', 'Only loopback forward targets are allowed')
    }
    if (this.forwardGrants.size >= WEBSSH_FORWARD_MAX_ACTIVE_PER_SESSION) {
      return sftpJsonError(429, 'too_many_requests', 'Too many active forwards for this session')
    }
    const grant: ForwardGrantRow = {
      token: newId(),
      host,
      port,
      createdAt: now,
      expiresAt: now + WEBSSH_FORWARD_TTL_MS,
      requests: 0,
    }
    this.forwardGrants.set(grant.token, grant)
    await this.audit('forward_create', {
      hostId: this.hostId,
      metadata: { host, port, token: grant.token, expiresAt: grant.expiresAt, region: this.egressRegion },
    })
    return sftpJson({ grant: this.forwardGrantView(grant) }, 201)
  }

  async handleForwardProxy(request: Request, sessionId: string, userId: string): Promise<Response> {
    if (!await this.loadActiveForwardSession(sessionId, userId)) {
      return sftpJsonError(409, 'session_not_ready', 'The SSH session is not active')
    }
    const token = new URL(request.url).searchParams.get('t') ?? ''
    const grant = this.forwardGrants.get(token)
    const now = Date.now()
    if (!grant || grant.expiresAt <= now) {
      if (grant) this.forwardGrants.delete(token)
      return sftpJsonError(410, 'forward_expired', 'That forward link has expired or was stopped')
    }
    const path = request.headers.get('x-webssh-forward-path') ?? ''
    if (!path.startsWith('/') || path.length > 4096 || /[\0\r\n]/.test(path)) {
      return sftpJsonError(400, 'invalid_path', 'The forwarded path is invalid')
    }
    let body: Uint8Array
    try {
      body = new Uint8Array(await request.arrayBuffer())
    } catch {
      return sftpJsonError(400, 'bad_request', 'The forwarded request body could not be read')
    }
    if (body.length > WEBSSH_FORWARD_MAX_REQUEST_BYTES) {
      return sftpJsonError(413, 'payload_too_large', 'The forwarded request body exceeds the size limit')
    }
    const session = this.session
    if (!session) return sftpJsonError(409, 'session_not_ready', 'The SSH session is not connected')

    if (this.forwardPending >= WEBSSH_FORWARD_MAX_PENDING_PER_SESSION) {
      return sftpJsonError(429, 'too_many_requests', 'Too many forwarded requests are queued for this session')
    }
    grant.requests += 1
    this.forwardPending += 1
    this.touch()
    const run = this.forwardChain.then(() => forwardHttpRequest(session, grant.host, grant.port, {
      method: request.method,
      path,
      headers: request.headers,
      body,
    }))
    this.forwardChain = run.catch(() => undefined)
    try {
      const response = await run
      return response
    } catch (error) {
      if (error instanceof ForwardProxyError) {
        if (error.code === 'forward_method_blocked') {
          await this.audit('forward_blocked', { hostId: this.hostId, metadata: { host: grant.host, port: grant.port, reason: error.code, region: this.egressRegion } })
        }
        return sftpJsonError(error.status, error.code, error.message)
      }
      return sftpJsonError(502, 'forward_error', error instanceof Error ? error.message : 'The forward request failed')
    } finally {
      this.forwardPending -= 1
    }
  }
}
