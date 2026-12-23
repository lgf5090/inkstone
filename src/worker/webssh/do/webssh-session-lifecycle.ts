/** Session finalization, frame handling, heartbeat, and audit methods. */
import type { WebsshServerFrame, WebsshSessionStatus } from '@shared/webssh/types'
import { normalizeTerminalSize } from '../ssh/types'
import { WEBSSH_ACTIVITY_PERSIST_MS, WEBSSH_IDLE_TIMEOUT_MS, WEBSSH_MAX_FRAME_BYTES, WEBSSH_MAX_SESSION_LIFETIME_MS, WEBSSH_RECONNECT_GRACE_MS } from '../constants'
import { recordAudit } from '../audit'
import { AUTH_CHALLENGE_MAX_RESPONSE_LENGTH, failureCode, failureMessage } from './webssh-session-support'
import { WebsshSessionIo } from './webssh-session-io'

/** Persisted between sockets: a detached browser may reattach until `deadline`. */
interface DetachGraceState {
  sessionId: string
  userId: string
  reason: string
  errorCode: string
  deadline: number
}

const DETACH_GRACE_KEY = 'webssh:detach-grace'

export abstract class WebsshSessionLifecycle extends WebsshSessionIo {

  finalize(
    status: WebsshSessionStatus,
    closeReason: string,
    errorCode: string,
    errorMessage: string | undefined,
    closeCode: number,
  ): void {
    if (this.finalized) return
    this.finalized = true
    void this.ctx.storage.delete(DETACH_GRACE_KEY).catch((error) => {
      console.warn('[inkstone] WebSSH detach grace cleanup failed:', failureMessage(error))
    })
    this.settleHostKeyDecision(false)
    this.settleAuthChallenge(null)
    this.settleOutputAck(null)
    this.clearTimers()
    this.disposeSftp(new Error('The WebSSH session ended'))
    this.monitorSnapshot = null
    this.monitorCachedAt = 0
    this.monitorCounters = null
    this.forwardGrants.clear()
    const now = Date.now()
    // Finish the recording before the runtime can be evicted; its own status row is authoritative.
    const recorder = this.recorder
    this.recorder = null
    this.recordingRequested = false
    this.recordingPending = []
    this.recordingPendingBytes = 0
    if (recorder) {
      this.ctx.waitUntil(
        recorder.finish(now).catch((error) => {
          console.warn('[inkstone] WebSSH recording finish failed:', failureMessage(error))
        }),
      )
    }
    const session = this.session
    this.session = null
    try {
      session?.close()
    } catch {
      // The SSH core is idempotent; a second close is a no-op.
    }
    this.ctx.waitUntil(
      this.env.DB.prepare(
        `UPDATE webssh_sessions
            SET status = ?3, ended_at = ?4, last_activity_at = ?4, bytes_in = ?5, bytes_out = ?6,
                close_reason = ?7, error_code = ?8
          WHERE id = ?1 AND user_id = ?2 AND ended_at IS NULL`,
      )
        .bind(this.sessionId, this.userId, status, now, this.bytesIn, this.bytesOut, closeReason, errorCode)
        .run()
        .then(() => {
          if (errorMessage) console.warn('[inkstone] WebSSH session ended:', errorCode, errorMessage)
        })
        .catch((error) => console.warn('[inkstone] WebSSH session finalize failed:', failureMessage(error))),
    )
    try {
      this.ws?.close(closeCode, closeReason)
    } catch {
      // The browser may already be gone; the finalize row above is the authoritative end state.
    }
    this.ws = null
  }

  /**
   * The browser socket went away. The shell is kept for the reconnect grace window instead of being
   * torn down right away: the browser's retry ladder can mint a new ticket and reattach to the same
   * DO and SSH session. An alarm persisted with the deadline finalizes the session if nobody returns.
   */
  onSocketClosed(reason: string, errorCode = ''): void {
    if (this.finalized) return
    this.ws = null
    this.settleOutputAck(null)
    this.settleHostKeyDecision(false)
    this.settleAuthChallenge(null)
    const now = this.touch(true)
    const state: DetachGraceState = {
      sessionId: this.sessionId,
      userId: this.userId,
      reason,
      errorCode,
      deadline: now + WEBSSH_RECONNECT_GRACE_MS,
    }
    void this.ctx.storage.put(DETACH_GRACE_KEY, state)
      .then(() => this.ctx.storage.setAlarm(state.deadline))
      .catch((error) => {
        console.warn('[inkstone] WebSSH detach grace could not be scheduled:', failureMessage(error))
        this.finalize(
          errorCode ? 'error' : 'closed',
          reason,
          errorCode || 'reconnect_timeout',
          undefined,
          errorCode ? 1011 : 1000,
        )
      })
  }

  async cancelDetachGrace(): Promise<void> {
    try {
      await this.ctx.storage.delete(DETACH_GRACE_KEY)
      await this.ctx.storage.deleteAlarm()
    } catch (error) {
      console.warn('[inkstone] WebSSH detach grace could not be cleared:', failureMessage(error))
    }
  }

  /** The reconnect window elapsed without an attach: close the shell and settle the row. */
  async alarm(): Promise<void> {
    const state = await this.ctx.storage.get<DetachGraceState>(DETACH_GRACE_KEY)
    if (!state) return
    await this.ctx.storage.delete(DETACH_GRACE_KEY)
    if (this.finalized) return
    if (this.ws && this.sessionId === state.sessionId) return
    if (this.sessionId === state.sessionId) {
      this.finalize(
        state.errorCode ? 'error' : 'closed',
        state.reason,
        state.errorCode || 'reconnect_timeout',
        'The browser did not reconnect in time',
        state.errorCode ? 1011 : 1000,
      )
      return
    }
    // The object was evicted while detached; the D1 row is the only state left to settle.
    await this.env.DB.prepare(
      `UPDATE webssh_sessions
          SET status = 'closed', ended_at = ?3, last_activity_at = ?3,
              close_reason = ?4, error_code = 'reconnect_timeout'
        WHERE id = ?1 AND user_id = ?2 AND ended_at IS NULL`,
    )
      .bind(state.sessionId, state.userId, Date.now(), state.reason)
      .run()
      .catch((error) => console.warn('[inkstone] WebSSH detach grace finalize failed:', failureMessage(error)))
  }

  onMessage(event: MessageEvent): void {
    if (this.finalized) return
    const data: unknown = event.data
    if (typeof data !== 'string') {
      this.sendFrame({ type: 'error', code: 'bad_request', message: 'Binary frames are not supported' })
      this.finalize('error', 'frame_rejected', 'bad_request', undefined, 1003)
      return
    }
    // UTF-8 bytes are never fewer than UTF-16 code units, so an oversized string is rejected before
// the encoder allocates a copy of it.
    if (data.length > WEBSSH_MAX_FRAME_BYTES || new TextEncoder().encode(data).byteLength > WEBSSH_MAX_FRAME_BYTES) {
      this.sendFrame({ type: 'error', code: 'payload_too_large', message: 'The frame exceeds 64 KiB' })
      this.finalize('error', 'frame_rejected', 'payload_too_large', undefined, 1009)
      return
    }
    let frame: unknown
    try {
      frame = JSON.parse(data)
    } catch {
      this.sendFrame({ type: 'error', code: 'bad_request', message: 'Invalid JSON frame' })
      this.finalize('error', 'frame_rejected', 'bad_request', undefined, 1008)
      return
    }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || typeof (frame as { type?: unknown }).type !== 'string') {
      this.sendFrame({ type: 'error', code: 'bad_request', message: 'Invalid frame' })
      return
    }
    this.touch()
    const run = this.queue.then(() => this.handleFrame(frame as Record<string, unknown>))
    this.queue = run.catch((error) => {
      this.sendFrame({ type: 'error', code: failureCode(error), message: failureMessage(error) })
    })
    void run
  }

  async handleFrame(frame: Record<string, unknown>): Promise<void> {
    if (this.finalized) return
    if (frame.type === 'ping') {
      this.sendFrame({ type: 'pong' })
      return
    }
    if (frame.type === 'close') {
      // Deliberate teardown: the browser is leaving for good, so the shell ends now rather than
      // waiting out the reconnect grace a dropped socket gets.
      this.finalize('closed', 'client_closed', '', undefined, 1000)
      return
    }
    if (frame.type === 'host-key-result') {
      if (typeof frame.fingerprint !== 'string' || typeof frame.accepted !== 'boolean') {
        this.sendFrame({ type: 'error', code: 'bad_request', message: 'Invalid host-key decision' })
        return
      }
      if (this.hostKeyPending?.fingerprint === frame.fingerprint) this.settleHostKeyDecision(frame.accepted)
      return
    }
    if (frame.type === 'output-ack') {
      if (!Number.isSafeInteger(frame.bytes) || (frame.bytes as number) < 0) {
        this.sendFrame({ type: 'error', code: 'bad_request', message: 'Invalid output acknowledgement' })
        return
      }
      this.settleOutputAck(frame.bytes as number)
      return
    }
    if (frame.type === 'auth-challenge-result') {
      if (!Array.isArray(frame.responses) || frame.responses.length > 16
        || frame.responses.some((response) => typeof response !== 'string' || response.length > AUTH_CHALLENGE_MAX_RESPONSE_LENGTH)) {
        this.sendFrame({ type: 'error', code: 'bad_request', message: 'Invalid authentication challenge response' })
        return
      }
      this.settleAuthChallenge(frame.responses)
      return
    }
    if (frame.type === 'resize') {
      const size = normalizeTerminalSize(frame.cols, frame.rows)
      if (!size) {
        this.sendFrame({ type: 'error', code: 'bad_request', message: 'Invalid terminal size' })
        return
      }
      this.cols = size.cols
      this.rows = size.rows
      this.recorder?.resize(size.cols, size.rows)
      if (!this.readySent) {
        this.pendingResize = size
        return
      }
      try {
        await this.session?.resize(size.cols, size.rows)
      } catch (error) {
        this.sendFrame({ type: 'error', code: failureCode(error), message: failureMessage(error) })
      }
      return
    }
    if (frame.type === 'input') {
      if (typeof frame.data !== 'string') {
        this.sendFrame({ type: 'error', code: 'bad_request', message: 'Terminal input must be a string' })
        return
      }
      if (!this.readySent) {
        this.sendFrame({ type: 'error', code: 'input_rejected', message: 'The shell is not ready yet' })
        return
      }
      if (frame.data.length > WEBSSH_MAX_FRAME_BYTES) {
        this.sendFrame({ type: 'error', code: 'payload_too_large', message: 'Input exceeds 64 KiB' })
        return
      }
      const bytes = new TextEncoder().encode(frame.data)
      if (bytes.byteLength > WEBSSH_MAX_FRAME_BYTES) {
        this.sendFrame({ type: 'error', code: 'payload_too_large', message: 'Input exceeds 64 KiB' })
        return
      }
      try {
        this.session?.write(bytes)
        this.bytesIn += bytes.byteLength
        this.armIdle()
      } catch (error) {
        this.sendFrame({ type: 'error', code: failureCode(error), message: failureMessage(error) })
      }
      return
    }
    this.sendFrame({ type: 'error', code: 'bad_request', message: 'Unsupported frame type' })
  }

  sendFrame(frame: WebsshServerFrame): void {
    const ws = this.ws
    if (!ws) return
    try {
      ws.send(JSON.stringify(frame))
    } catch {
      this.onSocketClosed('send_failed', 'socket_error')
    }
  }

  touch(persist = false, now = Date.now()): number {
    if (persist || now - this.lastPersistedAt >= WEBSSH_ACTIVITY_PERSIST_MS) {
      this.lastPersistedAt = now
      this.ctx.waitUntil(
        this.env.DB.prepare(
          `UPDATE webssh_sessions SET last_activity_at = ?3
            WHERE id = ?1 AND user_id = ?2 AND ended_at IS NULL`,
        )
          .bind(this.sessionId, this.userId, now)
          .run()
          .catch((error) => console.warn('[inkstone] WebSSH activity write failed:', failureMessage(error))),
      )
    }
    return now
  }

  armIdle(): void {
    this.clearIdle()
    this.idleTimer = setTimeout(() => {
      if (this.finalized) return
      this.sendFrame({ type: 'exit', reason: 'idle', message: 'The session was idle for twenty minutes' })
      this.finalize('closed', 'idle', 'idle_timeout', 'idle timeout', 1000)
    }, WEBSSH_IDLE_TIMEOUT_MS)
  }

  armLifetime(): void {
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer)
    const remaining = Math.max(0, this.sessionStartedAt + WEBSSH_MAX_SESSION_LIFETIME_MS - Date.now())
    this.lifetimeTimer = setTimeout(() => {
      if (this.finalized) return
      this.sendFrame({ type: 'exit', reason: 'max_lifetime', message: 'The session reached its maximum lifetime' })
      this.finalize('closed', 'max_lifetime', 'max_lifetime', 'maximum session lifetime reached', 1000)
    }, remaining)
  }

  clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  clearTimers(): void {
    this.clearIdle()
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer)
    this.lifetimeTimer = null
  }

  async audit(
    eventType: Parameters<typeof recordAudit>[1]['eventType'],
    input: { hostId?: string; metadata?: Record<string, string | number | boolean | null> },
  ): Promise<void> {
    await recordAudit(this.env.DB, {
      userId: this.userId,
      sessionId: this.sessionId,
      hostId: input.hostId,
      eventType,
      metadata: input.metadata,
    }).catch((error) => console.warn('[inkstone] WebSSH audit write failed:', failureMessage(error)))
  }
}
