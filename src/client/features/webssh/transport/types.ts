/**
 * The replaceable transport layer between the terminal UI and a WebSSH session.
 *
 * The terminal never imports a concrete implementation directly — it receives a factory — so the
 * session wiring can change without touching the terminal, tabs or status surface.
 *
 * Wire contract (same-origin WebSocket, text frames, JSON):
 *
 *   GET /api/webssh/sessions/:sessionId/ws   (one-time ticket in an HttpOnly cookie)
 *
 *   Client -> server
 *     { "type": "input",  "data": "<raw terminal bytes>" }
 *     { "type": "resize", "cols": 120, "rows": 32 }
 *     { "type": "ping" }
 *     { "type": "close" }
 *
 *   A socket that drops without a `close` frame is assumed to be a network interruption: the
 *   server keeps the shell for the reconnect grace window so a retry can reattach to the same
 *   session, and ends it when the window elapses. `close` is the deliberate teardown and ends the
 *   shell immediately.
 *
 *   Server -> client
 *     { "type": "ready",  "cols": 120, "rows": 32 }
 *     { "type": "output", "data": "<raw terminal bytes>" }
 *     { "type": "exit",   "reason": "eof" | "idle" | "error", "message": "<optional>" }
 *     { "type": "error",  "code": "<api error code>", "message": "<optional>" }
 *     { "type": "pong" }
 *
 * `input` carries bytes exactly as xterm produced them (including control sequences and `\r`),
 * so the server can write them to the SSH channel unchanged. `output` carries bytes exactly as the
 * SSH channel produced them. No terminal text is ever interpreted on the server.
 *
 * The ticket is minted over REST, consumed once on upgrade, and never reused by this client;
 * `WebSocketTerminalTransport` accepts the finished URL rather than a session id so the UI layer
 * does not need to know how tickets are issued.
 */

export type TerminalTransportKind = 'fake' | 'websocket'

/** What happened to the link, as the UI needs to hear it. */
export type TransportPhase = 'connecting' | 'open' | 'closed' | 'error'

export interface TransportPhaseEvent {
  phase: TransportPhase
  /** Server-provided code or reason, for the status text and diagnostics. */
  reason?: string
  message?: string
  /** The session ended or cannot be retried; only an explicit reader action may reconnect. */
  terminal?: boolean
  /** On `open`: the transport reattached to the previous session instead of creating a new one. */
  resumed?: boolean
}

export interface TerminalHostKeyRequest {
  fingerprint: string
  keyType: string
  trust: 'first-seen' | 'changed'
  expectedFingerprint?: string
}

export interface TerminalAuthChallenge {
  name: string
  instruction: string
  prompts: Array<{ text: string; echo: boolean }>
}

export interface TerminalTransportHandlers {
  onPhase: (event: TransportPhaseEvent) => void
  /** Raw bytes from the shell. They are written to xterm untouched. */
  onOutput: (data: string, ack: () => void) => void
  /** The session the server created for this transport, once it exists. */
  onSession?: (sessionId: string) => void
  onHostKey?: (request: TerminalHostKeyRequest) => Promise<boolean> | boolean
  onAuthChallenge?: (challenge: TerminalAuthChallenge) => Promise<string[]> | string[]
  /** Fired when the transport spends the single region fallback allowed per reconnect ladder. */
  onRegionRetry?: () => void
}

export interface TransportConnectOptions {
  cols: number
  rows: number
}

export interface TerminalTransport {
  readonly kind: TerminalTransportKind
  connect: (options: TransportConnectOptions) => void
  send: (data: string) => void
  resize: (cols: number, rows: number) => void
  /** Deliberate close: no reconnect should follow it. */
  close: () => void
  dispose: () => void
  /**
   * Demo transports only: drop the link as if the server went away, so the reconnect path can be
   * exercised before W2 exists. A real transport omits it and the UI hides the control.
   */
  simulateDrop?: () => void
}

export interface TerminalTransportContext {
  /** The session the previous transport created, when this attempt should reattach to it. */
  resumeSessionId?: string
  /** A region fallback was already spent earlier in the same retry ladder. */
  regionRetryUsed?: boolean
}

export type TerminalTransportFactory = (
  handlers: TerminalTransportHandlers,
  context: TerminalTransportContext,
) => TerminalTransport
