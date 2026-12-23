/**
 * The real terminal transport: create a WebSSH session over REST, mint a one-time ticket, then
 * exchange JSON text frames on the same-origin socket. `open` is only reported after the server's
 * `ready` frame, so the status surface never claims a connection that has not finished its handshake.
 */
import type { WebsshServerFrame } from '@shared/webssh/types'
import { ApiError } from '../../../lib/api'
import { t } from '../../../lib/i18n'
import { formatEgressFailure } from '../egress-error'
import { websshApi } from '../api'
import { regionRetryTarget } from './region-retry'
import type { TerminalTransport, TerminalTransportHandlers } from './types'

export interface WebSocketTransportOptions {
  hostId: string
  cols: number
  rows: number
  /** Existing session to reattach to first; only a session the server no longer keeps is replaced. */
  resumeSessionId?: string
  /** A region fallback was already spent by an earlier transport in this retry ladder. */
  regionRetryUsed?: boolean
}

const PING_INTERVAL_MS = 30_000
export const PONG_TIMEOUT_MS = 10_000

const TERMINAL_ERROR_CODES = new Set([
  'auth_failed',
  'bad_frame',
  'forbidden',
  'host_key_changed',
  'host_key_rejected',
  'host_invalid',
  'host_blocked',
  'host_signature_invalid',
  'input_limit',
  'input_rejected',
  'jump_failed',
  'no_public_address',
  'not_found',
  'port_blocked',
  'protocol_error',
  'proxy_auth_failed',
  'proxy_blocked',
  'pty_rejected',
  'session_expired',
  'ticket_expired',
  'unauthenticated',
])

function isTerminalErrorCode(code: string): boolean {
  return TERMINAL_ERROR_CODES.has(code)
}

function isTerminalCreateError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
}

function socketUrl(path: string): string {
  const url = new URL(path, window.location.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export class WebSocketTerminalTransport implements TerminalTransport {
  readonly kind = 'websocket' as const

  private ws: WebSocket | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private pongTimer: ReturnType<typeof setTimeout> | null = null
  private deliberate = false
  private disposed = false
  private ready = false
  private reported = false
  private sizes: { cols: number; rows: number }
  private region: string | undefined
  private currentRegion: string | undefined
  private retryFrom: string | undefined
  private regionRetryUsed: boolean
  private sessionId: string | null
  private resumed = false

  constructor(
    private readonly handlers: TerminalTransportHandlers,
    private readonly options: WebSocketTransportOptions,
  ) {
    this.sizes = { cols: options.cols, rows: options.rows }
    this.sessionId = options.resumeSessionId ?? null
    this.regionRetryUsed = options.regionRetryUsed ?? false
  }

  connect(options: { cols: number; rows: number }): void {
    if (this.ws) return
    this.sizes = { cols: options.cols, rows: options.rows }
    this.handlers.onPhase({ phase: 'connecting' })
    void this.open()
  }

  private async open(): Promise<void> {
    try {
      if (this.sessionId) {
        try {
          const ticket = await websshApi.issueTicket(this.sessionId)
          if (this.disposed) return
          this.resumed = true
          this.attach(ticket.url)
          return
        } catch (error) {
          if (this.disposed) return
          // A 4xx means the server no longer offers that session (ended or grace elapsed); a
          // transient failure must keep the retry ladder instead of silently opening a new shell.
          if (!isTerminalCreateError(error)) throw error
          this.sessionId = null
        }
      }
      const created = await websshApi.createSession(this.options.hostId, this.sizes.cols, this.sizes.rows, {
        ...(this.region ? { region: this.region } : {}),
        ...(this.retryFrom ? { retryFromRegion: this.retryFrom } : {}),
      })
      if (this.disposed) return
      this.currentRegion = created.region
      this.retryFrom = undefined
      this.sessionId = created.sessionId
      this.resumed = false
      this.handlers.onSession?.(created.sessionId)
      const ticket = await websshApi.issueTicket(created.sessionId)
      if (this.disposed) return
      this.attach(ticket.url)
    } catch (error) {
      if (this.disposed) return
      const message = error instanceof ApiError ? error.message : 'The session could not be created'
      this.handlers.onPhase({ phase: 'error', reason: 'session_create_failed', message, terminal: isTerminalCreateError(error) })
    }
  }

  private attach(url: string): void {
    const socket = new WebSocket(socketUrl(url))
    this.ws = socket

    socket.onopen = () => {
      if (this.ws !== socket) return
      if (!this.ready) this.handlers.onPhase({ phase: 'connecting' })
      this.sendFrame({ type: 'resize', cols: this.sizes.cols, rows: this.sizes.rows })
    }

    socket.onmessage = (event) => {
      if (this.ws !== socket) return
      let frame: WebsshServerFrame
      try {
        frame = JSON.parse(String(event.data)) as WebsshServerFrame
      } catch {
        this.handlers.onPhase({ phase: 'error', reason: 'bad_frame', message: 'The server sent an invalid frame', terminal: true })
        return
      }
      if (frame.type === 'ready') {
        this.ready = true
        this.sizes = { cols: frame.cols, rows: frame.rows }
        this.handlers.onPhase({ phase: 'open', resumed: this.resumed })
        this.sendFrame({ type: 'resize', cols: this.sizes.cols, rows: this.sizes.rows })
        this.startPing()
        return
      }
      if (frame.type === 'pong') {
        this.clearPongTimer()
        return
      }
      if (frame.type === 'host-key') {
        void Promise.resolve(this.handlers.onHostKey?.(frame) ?? false)
          .then((accepted) => this.sendFrame({ type: 'host-key-result', fingerprint: frame.fingerprint, accepted }))
          .catch(() => this.sendFrame({ type: 'host-key-result', fingerprint: frame.fingerprint, accepted: false }))
        return
      }
      if (frame.type === 'auth-challenge') {
        void Promise.resolve(this.handlers.onAuthChallenge?.(frame) ?? [])
          .then((responses) => this.sendFrame({ type: 'auth-challenge-result', responses }))
          .catch(() => this.sendFrame({ type: 'auth-challenge-result', responses: [] }))
        return
      }
      if (frame.type === 'output') {
        this.handlers.onOutput(frame.data, () => this.sendFrame({ type: 'output-ack', bytes: frame.bytes }))
        return
      }
      if (frame.type === 'exit') {
        this.reported = true
        this.stopPing()
        this.handlers.onPhase({ phase: 'closed', reason: frame.reason, message: frame.message, terminal: true })
        return
      }
      if (frame.type === 'error') {
        const retryRegion = isTerminalErrorCode(frame.code) ? null : regionRetryTarget(frame.egress, this.regionRetryUsed)
        if (retryRegion) {
          this.regionRetryUsed = true
          this.handlers.onRegionRetry?.()
          this.retryFrom = this.currentRegion
          this.region = retryRegion
          this.sessionId = null
          this.resumed = false
          this.ready = false
          this.reported = false
          this.stopPing()
          this.ws = null
          try {
            socket.close()
          } catch {
            // The old socket is already going away; the new session is the next attempt.
          }
          this.handlers.onPhase({ phase: 'connecting' })
          this.handlers.onOutput(`\r\n\x1b[33m${t('webssh.egress.region.retry_note', { region: retryRegion })}\x1b[0m\r\n`, () => {})
          void this.open()
          return
        }
        this.reported = true
        this.stopPing()
        const message = frame.egress ? formatEgressFailure(frame.egress, frame.message) : frame.message
        this.handlers.onPhase({ phase: 'error', reason: frame.code, message, terminal: isTerminalErrorCode(frame.code) })
      }
    }

    socket.onerror = () => {
      if (this.ws !== socket) return
      if (!this.deliberate && !this.reported) this.handlers.onPhase({ phase: 'error', reason: 'socket_error' })
    }

    socket.onclose = (event) => {
      if (this.ws !== socket) return
      this.stopPing()
      if (this.deliberate || this.reported) return
      this.reported = true
      this.handlers.onPhase({
        phase: 'closed',
        reason: this.ready ? 'socket_closed' : 'socket_error',
        message: event.reason || undefined,
      })
    }
  }

  send(data: string): void {
    this.sendFrame({ type: 'input', data })
  }

  resize(cols: number, rows: number): void {
    this.sizes = { cols, rows }
    if (this.ready) this.sendFrame({ type: 'resize', cols, rows })
  }

  /**
   * Deliberate close: tell the server this socket is leaving for good so it ends the shell now
   * instead of holding it for the reconnect grace a dropped socket is given.
   */
  close(): void {
    this.deliberate = true
    this.stopPing()
    if (this.ws?.readyState === WebSocket.OPEN && !this.reported) {
      try {
        this.ws.send(JSON.stringify({ type: 'close' }))
      } catch {
        // The socket is already going away; closing it below is all that is left to do.
      }
    }
    this.ws?.close()
    this.ws = null
  }

  /** Local teardown only: the server treats the resulting socket drop as a possible reconnect. */
  dispose(): void {
    this.disposed = true
    this.stopPing()
    this.ws?.close()
    this.ws = null
  }

  private sendFrame(frame: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame))
  }

  private startPing(): void {
    this.stopPing()
    this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS)
  }

  private ping(): void {
    if (this.disposed || this.reported || this.ws?.readyState !== WebSocket.OPEN) return
    this.clearPongTimer()
    this.sendFrame({ type: 'ping' })
    this.pongTimer = setTimeout(() => {
      if (this.disposed || this.reported) return
      this.reported = true
      this.stopPing()
      this.handlers.onPhase({ phase: 'error', reason: 'pong_timeout', message: 'The server stopped answering pings' })
      this.ws?.close()
      this.ws = null
    }, PONG_TIMEOUT_MS)
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer)
      this.pongTimer = null
    }
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    this.clearPongTimer()
  }
}
