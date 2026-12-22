import type { WebsshEgressMode } from './types-egress'
export interface WebsshHealth {
  ok: true
  module: 'webssh'
}

export type WebsshSessionStatus = 'pending' | 'connecting' | 'active' | 'closed' | 'error'

export interface WebsshSessionView {
  id: string
  hostId: string
  status: WebsshSessionStatus
  /** The Durable Object location hint this session asked for; empty means no hint. */
  region: string
  startedAt: number
  connectedAt: number | null
  endedAt: number | null
  lastActivityAt: number
  closeReason: string
  errorCode: string
  /** Empty when this session was not recorded (recording is off by default). */
  recordingId: string
}

export interface WebsshSessionCreated {
  sessionId: string
  status: WebsshSessionStatus
  /** The concrete location hint the Worker will pass to the first `get()`; empty means none. */
  region: string
}

export interface WebsshSessionTicket {
  ticket: string
  /** The finished same-origin WebSocket URL; the ticket travels in an HttpOnly cookie, not the URL. */
  url: string
  expiresAt: number
}

export type WebsshCloseReason = 'eof' | 'idle' | 'max_lifetime' | 'error'

export interface WebsshSessionEgressInfo {
  mode: WebsshEgressMode
  region: string
  fallbackUsed: boolean
  elapsedMs: number
}
