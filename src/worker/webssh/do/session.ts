// The per-session Durable Object: one SSH terminal, one WebSocket, one state row.
//
// The Worker route has already authenticated the owner and consumed the one-time ticket. This object
// re-reads the session row, refuses anything that is not pending, attaches the browser socket, and only
// then resolves/opens the SSH connection. Frames are the frozen W4 text protocol; terminal bytes are
// never interpreted here.

import type {
  WebsshEgressFailure,
  WebsshEgressMode,
  WebsshEgressPhase,
  WebsshEgressTestPhase,
  WebsshEgressTestResult,
  WebsshEgressTestStep,
  WebsshForwardGrant,
  WebsshMonitorKillResult,
  WebsshMonitorSnapshot,
  WebsshRegionHint,
  WebsshServerFrame,
  WebsshSessionStatus,
} from '@shared/webssh/types'
import type { Env } from '../../env'
import { decryptWebsshSecret } from '../../lib/crypto'
import { isValidId, newId } from '../../lib/id'
import { describeError, toEgressFailure } from '../egress-error'
import { isProxyAllowed, nextRegionCandidate, parseHostEgress, resolveEgressPlan, isWebsshRegionHint } from '../egress'
import { rememberRegionFailure, rememberRegionSuccess } from '../egress-memory'
import { SSHSession, type SSHExecChannel, type SSHSubsystemChannel } from '../ssh/session'
import { SSHSessionError } from '../ssh/errors'
import type {
  SSHConnectionConfig,
  SSHHostKeyInfo,
  SSHReadyInfo,
  SSHSessionSink,
  TerminalSize,
} from '../ssh/types'
import { normalizeTerminalSize } from '../ssh/types'
import { SFTPClient, SFTPStatusError } from '../sftp/client'
import { SFTP_STATUS } from '../sftp/types'
import { listDirectory, readFileRange, statEntry, writeFileChunks, SftpOperationError } from '../sftp/operations'
import { SftpPathError, normalizeSftpPath } from '../sftp/paths'
import { WEBSSH_SFTP_MAX_FILE_BYTES, WEBSSH_SFTP_MAX_UPLOAD_PARTS } from '../sftp/limits'
import {
  openWebsshConnection,
  readDevAllowPrivateHosts,
  WebsshConnectionError,
  type WebsshOpenedConnection,
} from '../connection'
import { credentialStore } from '../credentials'
import {
  WEBSSH_ACTIVITY_PERSIST_MS,
  WEBSSH_API_PREFIX,
  WEBSSH_FORWARD_MAX_ACTIVE_PER_SESSION,
  WEBSSH_FORWARD_MAX_REQUEST_BYTES,
  WEBSSH_FORWARD_TTL_MS,
  WEBSSH_IDLE_TIMEOUT_MS,
  WEBSSH_MAX_FRAME_BYTES,
  WEBSSH_MAX_INITIAL_COMMAND_LENGTH,
  WEBSSH_PRE_READY_OUTPUT_LIMIT,
  WEBSSH_RECORDING_MAX_BUFFER_BYTES,
  WEBSSH_AUTH_FAILURE_COOLDOWN_MS,
  WEBSSH_AUTH_FAILURE_THRESHOLD,
  WEBSSH_AUTH_FAILURE_WINDOW_MS,
  WEBSSH_FORWARD_MAX_PENDING_PER_SESSION,
  WEBSSH_MAX_SESSION_LIFETIME_MS,
  WEBSSH_RECONNECT_GRACE_MS,
} from '../constants'
import { ForwardProxyError, forwardHttpRequest, isLoopbackTargetHost, normalizeForwardHost, normalizeForwardPort } from '../forwarding/proxy'
import { recordAudit } from '../audit'
import { WebsshSessionRecorder } from '../recording/recorder'
import { isWebsshAutoTrustFirst, isWebsshRecordingEnabled, readWebsshSettings } from '../settings'
import {
  parseMonitorOutput,
  WEBSSH_MONITOR_COMMAND,
  type MonitorCounters,
} from '../monitor/snapshot'
import { WebsshHostKeysStore } from '../host-keys'

/** A failure that belongs to this runtime rather than to the SSH protocol core. */
class WebsshSessionFailure extends Error {
  constructor(readonly code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'WebsshSessionFailure'
  }
}

interface HostRow {
  id: string
  host: string
  port: number
  username: string
  auth_method: string
  credential_id: string
  key_id: string
  encoding: string
  term_type: string
  initial_command: string
}

interface HostKeyDecisionPending {
  fingerprint: string
  resolve: (accepted: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

interface AuthChallengePending {
  promptCount: number
  resolve: (responses: string[]) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface OutputAckPending {
  bytes: number
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface RuntimeConfig {
  config: SSHConnectionConfig
  initialCommand: string
  credentialId: string
  keyId: string
}

interface ForwardGrantRow {
  token: string
  host: string
  port: number
  createdAt: number
  expiresAt: number
  requests: number
}

const HANDSHAKE_TIMEOUT_MS = 20_000
const AUTH_CHALLENGE_TIMEOUT_MS = 60_000
const AUTH_CHALLENGE_MAX_RESPONSE_LENGTH = 4096
const OUTPUT_ACK_TIMEOUT_MS = 60_000
const TERM_PATTERN = /^[A-Za-z0-9._+-]{1,64}$/
const MONITOR_CACHE_MS = 3_000
const MONITOR_EXEC_TIMEOUT_MS = 15_000
const MONITOR_OUTPUT_LIMIT = 512 * 1024

function failureCode(error: unknown): string {
  if (error instanceof SSHSessionError) return error.code
  if (error instanceof WebsshConnectionError) return error.code
  if (error instanceof WebsshSessionFailure) return error.code
  return 'internal'
}

function failureMessage(error: unknown): string {
  return describeError(error).message
}

/**
 * Codes that describe the outbound attempt rather than the terminal after it is ready. Only these
 * produce a structured `connect_error` row, so a database or monitor failure cannot masquerade as a
 * network diagnosis.
 */
const EGRESS_FAILURE_CODES = new Set([
  'connection_timeout',
  'socket_error',
  'version_rejected',
  'kex_failed',
  'host_key_changed',
  'host_key_rejected',
  'host_signature_invalid',
  'auth_failed',
])

function isEgressFailure(code: string): boolean {
  return code === 'connect_failed' || code === 'dns_failed' || code === 'host_invalid'
    || code === 'port_blocked' || code === 'host_blocked' || code === 'no_public_address'
    || code === 'proxy_blocked' || code === 'proxy_auth_failed' || code === 'proxy_rejected'
    || code === 'proxy_protocol_error' || code === 'proxy_timeout' || code === 'jump_failed'
    || EGRESS_FAILURE_CODES.has(code)
}

/** A credential or host-key rejection cannot be fixed by moving the Durable Object. */
const NON_RETRYABLE_EGRESS_CODES = new Set([
  'auth_failed',
  'host_blocked',
  'no_public_address',
  'proxy_blocked',
  'proxy_auth_failed',
  'proxy_rejected',
  'proxy_protocol_error',
  'host_key_changed',
  'host_key_rejected',
  'host_signature_invalid',
  'pty_rejected',
  'protocol_error',
  'input_rejected',
  'input_limit',
])

function isRetryableEgressCode(code: string, error?: unknown): boolean {
  if (error instanceof WebsshConnectionError) return error.retryable
  return !NON_RETRYABLE_EGRESS_CODES.has(code)
}

export class WebsshSession implements DurableObject {
  private readonly ctx: DurableObjectState
  private readonly env: Env

  private ws: WebSocket | null = null
  private session: SSHSession | null = null
  private sessionId = ''
  private userId = ''
  private hostId = ''

  private cols = 120
  private rows = 40
  private pendingResize: TerminalSize | null = null
  private readySent = false
  private preReadyOutput: Uint8Array[] = []
  private preReadyBytes = 0
  private readonly outputDecoder = new TextDecoder()

  private bytesIn = 0
  private bytesOut = 0
  private exitInfo: { exitCode: number | null; signal: string | null } | null = null
  private lastPersistedAt = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private lifetimeTimer: ReturnType<typeof setTimeout> | null = null
  private sessionStartedAt = 0
  private readyInfo: SSHReadyInfo | null = null
  private hostKeyPending: HostKeyDecisionPending | null = null
  private authChallengePending: AuthChallengePending | null = null
  private outputAckPending: OutputAckPending | null = null
  private queue: Promise<void> = Promise.resolve()
  private finalized = false
  private initialCommand = ''
  private credentialId = ''
  private keyId = ''
  private sftpClient: SFTPClient | null = null
  private sftpChannel: SSHSubsystemChannel | null = null
  private sftpChain: Promise<unknown> = Promise.resolve()
  private readonly forwardGrants = new Map<string, ForwardGrantRow>()
  private forwardChain: Promise<unknown> = Promise.resolve()
  private forwardPending = 0
  private recorder: WebsshSessionRecorder | null = null
  private recordingRequested = false
  private recordingStartPromise: Promise<void> | null = null
  private recordingPending: Uint8Array[] = []
  private recordingPendingBytes = 0
  private terminalType = 'xterm-256color'
  private monitorCounters: MonitorCounters | null = null
  private monitorSnapshot: WebsshMonitorSnapshot | null = null
  private monitorCachedAt = 0
  private monitorPending: Promise<WebsshMonitorSnapshot> | null = null

  private egressStartedAt = 0
  private egressPhase: WebsshEgressPhase = 'connect'
  private egressAddress = ''
  private egressPort = 0
  private egressMode: WebsshEgressMode = 'direct'
  private egressRegion = ''
  private egressVia = ''
  private egressFailureRecorded = false

  constructor(state: DurableObjectState, env: Env) {
    this.ctx = state
    this.env = env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const userId = url.searchParams.get('u') ?? ''
    // A probe has no session row: it is a short-lived Durable Object created only to measure one
    // region, so it must be routed before the session-id check below.
    if (url.pathname === '/internal/egress-probe') {
      return this.handleEgressProbe(request, userId, url)
    }
    const sessionId = url.searchParams.get('s') ?? ''
    if (!isValidId(sessionId) || !isValidId(userId)) {
      return new Response('Invalid WebSSH session request', { status: 400 })
    }
    if (url.pathname === '/internal/sftp') {
      return this.handleSftpRequest(request, sessionId, userId)
    }
    if (url.pathname === '/internal/monitor') {
      return this.handleMonitorRequest(request, sessionId, userId)
    }
    if (url.pathname === '/internal/forward') {
      return this.handleForwardManagement(request, sessionId, userId)
    }
    if (url.pathname === '/internal/forward/proxy') {
      return this.handleForwardProxy(request, sessionId, userId)
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('This session runtime accepts only WebSocket upgrades', { status: 426 })
    }

    let attached = false
    let resuming = false
    let status = 409
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.ws) return
      const row = await this.env.DB.prepare(
        `SELECT status, host_id, region, started_at, last_activity_at, ended_at
           FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
      )
        .bind(sessionId, userId)
        .first<{ status: string; host_id: string; region: string; started_at: number; last_activity_at: number; ended_at: number | null }>()
      if (!row) {
        status = 404
        return
      }
      const now = Date.now()
      resuming = row.status === 'connecting' || row.status === 'active'
      if (row.ended_at !== null || (resuming && row.last_activity_at < now - WEBSSH_RECONNECT_GRACE_MS)) return
      this.egressRegion = row.region || ''
      const claimed = await this.env.DB.prepare(
        `UPDATE webssh_sessions
            SET status = 'connecting', last_activity_at = ?3
          WHERE id = ?1 AND user_id = ?2 AND status = ?4 AND ended_at IS NULL
          RETURNING id`,
      )
        .bind(sessionId, userId, now, row.status)
        .first<{ id: string }>()
      if (!claimed) return
      this.sessionId = sessionId
      this.userId = userId
      this.hostId = row.host_id
      this.sessionStartedAt = Number(row.started_at)
      this.lastPersistedAt = now
      attached = true
    })
    if (!attached) {
      return new Response(status === 404 ? 'That WebSSH session does not exist' : 'That WebSSH session is already attached', { status })
    }

    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    server.accept()
    this.ws = server
    server.addEventListener('message', (event) => this.onMessage(event))
    server.addEventListener('close', () => { this.onSocketClosed('client_closed') })
    server.addEventListener('error', () => { this.onSocketClosed('socket_error', 'WebSocket error') })
    this.touch()
    this.armIdle()
    this.armLifetime()
    if (resuming && this.session) {
      this.readySent = false
      if (this.readyInfo) this.emitReady()
    }
    if (!this.session) this.ctx.waitUntil(this.runConnection())
    return new Response(null, { status: 101, webSocket: client })
  }

  private async handleEgressProbe(request: Request, userId: string, url: URL): Promise<Response> {
    if (request.method !== 'POST') {
      return sftpJsonError(405, 'method_not_allowed', 'Egress probes are POST-only')
    }
    const hostId = url.searchParams.get('h') ?? ''
    const region = url.searchParams.get('r') ?? ''
    if (!isValidId(userId) || !isValidId(hostId) || !isWebsshRegionHint(region)) {
      return sftpJsonError(400, 'bad_request', 'Invalid egress probe scope')
    }
    this.userId = userId
    this.hostId = hostId
    this.sessionId = ''
    this.egressRegion = region
    try {
      const result = await this.probeEgress(region)
      return sftpJson(result)
    } finally {
      this.session = null
      await this.ctx.storage.deleteAll().catch(() => undefined)
    }
  }

  /**
   * One region probe: resolve, TCP open, SSH handshake, authentication/shell and optionally the
   * first saved forward rule. The probe is deliberately its own Durable Object because only the
   * first `get()` respects a location hint, so the measurement must happen where it was created.
   */
  private async probeEgress(region: WebsshRegionHint): Promise<WebsshEgressTestResult> {
    const steps: WebsshEgressTestStep[] = []
    let phase: WebsshEgressTestPhase = 'connect'
    let phaseStartedAt = Date.now()
    let lastHostKey: { algorithm: string; fingerprint: string; trust: 'trusted' | 'first-seen' | 'changed' } | undefined
    const finishPhase = (ok: boolean, detail?: string) => {
      steps.push({
        phase,
        ok,
        elapsedMs: Math.max(0, Date.now() - phaseStartedAt),
        ...(detail ? { detail } : {}),
      })
    }
    const enterPhase = (next: WebsshEgressTestPhase) => {
      if (next === phase) return
      finishPhase(true)
      phase = next
      phaseStartedAt = Date.now()
      this.egressPhase = next === 'shell' || next === 'forward' ? 'auth' : next
    }
    this.egressStartedAt = Date.now()
    this.egressMode = 'direct'
    this.egressAddress = ''
    this.egressPort = 0
    this.egressPhase = 'connect'

    let session: SSHSession | null = null
    const holder: { session: SSHSession | null } = { session: null }
    try {
      const runtime = await this.loadRuntimeConfig()
      await this.assertAuthCircuit()
      this.egressAddress = runtime.config.host
      this.egressPort = runtime.config.port
      phase = 'dns'
      phaseStartedAt = Date.now()
      this.egressPhase = 'dns'
      enterPhase('connect')
      const opened = await this.openRuntimeConnection(runtime)
      this.egressAddress = opened.target?.address ?? runtime.config.host
      this.egressPort = opened.target?.port ?? runtime.config.port
      enterPhase('handshake')
      this.egressPhase = 'handshake'

      let settled = false
      const ready = new Promise<SSHReadyInfo>((resolve, reject) => {
        const sink: SSHSessionSink = {
          status: (event) => {
            if (event === 'authenticating') {
              enterPhase('auth')
              this.egressPhase = 'auth'
            } else if (event === 'auth_success') {
              enterPhase('shell')
            }
          },
          output: () => undefined,
          hostKey: (info) => {
            lastHostKey = { algorithm: info.keyType, fingerprint: info.fingerprint, trust: info.trust }
            return this.onHostKey(info)
          },
          ready: (info) => {
            settled = true
            resolve(info)
          },
          exit: () => undefined,
          closed: (reason, error) => {
            if (settled) return
            settled = true
            reject(error ?? new SSHSessionError('socket_error', reason))
          },
        }
        session = new SSHSession(opened.socket, runtime.config, sink)
        holder.session = session
        this.session = session
        void session.start().catch((error) => {
          if (!settled) {
            settled = true
            reject(error)
          }
        })
      })
      await ready
      enterPhase('shell')
      this.egressPhase = 'auth'

      const rule = await this.env.DB.prepare(
        `SELECT target_host, target_port FROM webssh_forward_rules
          WHERE user_id = ?1 AND host_id = ?2 ORDER BY created_at ASC LIMIT 1`,
      )
        .bind(this.userId, this.hostId)
        .first<{ target_host: string; target_port: number }>()
      enterPhase('forward')
      if (!rule) {
        finishPhase(true, 'no_forward_rule')
      } else {
        try {
          const activeSession = holder.session
          if (!activeSession) throw new SSHSessionError('channel_rejected', 'The probe session did not open')
          const channel = await activeSession.openForward(rule.target_host, Number(rule.target_port), {
            onData: () => undefined,
            onEof: () => undefined,
            onClose: () => undefined,
          })
          const head = `HEAD / HTTP/1.1\r\nHost: ${rule.target_host}:${rule.target_port}\r\nConnection: close\r\n\r\n`
          await channel.write(new TextEncoder().encode(head))
          await new Promise((resolve) => setTimeout(resolve, 1_000))
          await channel.close().catch(() => undefined)
          finishPhase(true)
        } catch (error) {
          finishPhase(false, failureMessage(error))
        }
      }

      return {
        region,
        ok: true,
        steps,
        ...(lastHostKey ? { hostKey: lastHostKey } : {}),
      }
    } catch (error) {
      finishPhase(false, failureMessage(error))
      return {
        region,
        ok: false,
        steps,
        failure: this.describeEgressFailure(error),
        ...(lastHostKey ? { hostKey: lastHostKey } : {}),
      }
    } finally {
      try {
        holder.session?.close()
      } catch {
        // The probe owns no browser socket; a closed session needs no second teardown.
      }
    }
  }

  private async runConnection(): Promise<void> {
    try {
      await this.loadInitialSize()
      await this.assertAuthCircuit()
      const runtime = await this.loadRuntimeConfig()
      this.egressStartedAt = Date.now()
      this.egressPhase = 'dns'
      this.egressAddress = runtime.config.host
      this.egressPort = runtime.config.port
      let opened: WebsshOpenedConnection
      try {
        opened = await this.openRuntimeConnection(runtime)
      } catch (error) {
        const code = failureCode(error)
        const failure = this.describeEgressFailure(error)
        await this.audit('connect_blocked', {
          hostId: this.hostId,
          metadata: {
            code,
            name: failure.name,
            message: failure.message,
            ...this.egressAuditFields(failure),
          },
        })
        this.recordConnectError(error, failure)
        throw error
      }
      if (opened.target) {
        this.egressAddress = opened.target.address
        this.egressPort = opened.target.port
      }
      this.egressPhase = 'connect'
      await this.audit('connect', {
        hostId: this.hostId,
        metadata: {
          port: runtime.config.port,
          address: this.egressAddress,
          family: opened.target?.family ?? null,
          devOverride: opened.target?.devOverride ?? false,
          mode: this.egressMode,
          via: this.egressVia,
          region: this.egressRegion,
        },
      })
      if (this.finalized) {
        await opened.socket.close()
        return
      }
      this.terminalType = runtime.config.term
      const session = new SSHSession(opened.socket, runtime.config, this.createSink())
      this.session = session
      this.initialCommand = runtime.initialCommand
      this.credentialId = runtime.credentialId
      this.keyId = runtime.keyId
      await session.start()
    } catch (error) {
      await this.fail(error)
    }
  }

  /**
   * Recording is opt-in and off unless the account's explicit setting says otherwise. With it off
   * this method only reads one settings row: no recording row, no object, no extra write.
   */
  private async loadInitialSize(): Promise<void> {
    if (this.pendingResize || this.readySent) return
    const row = await this.env.DB.prepare(
      `SELECT metadata FROM webssh_audit_events
        WHERE session_id = ?1 AND event_type = 'session_create' ORDER BY created_at DESC LIMIT 1`,
    )
      .bind(this.sessionId)
      .first<{ metadata: string }>()
    if (!row) return
    try {
      const metadata = JSON.parse(row.metadata) as { cols?: unknown; rows?: unknown }
      const size = normalizeTerminalSize(metadata.cols, metadata.rows)
      if (size) {
        this.cols = size.cols
        this.rows = size.rows
      }
    } catch (error) {
      console.warn('[inkstone] WebSSH initial size metadata invalid:', failureMessage(error))
    }
  }

  private async assertAuthCircuit(): Promise<void> {
    const now = Date.now()
    const row = await this.env.DB.prepare(
      `SELECT COUNT(*) AS count, MAX(created_at) AS latest FROM webssh_audit_events
        WHERE user_id = ?1 AND host_id = ?2 AND event_type = 'auth_fail' AND created_at >= ?3`,
    )
      .bind(this.userId, this.hostId, now - WEBSSH_AUTH_FAILURE_WINDOW_MS)
      .first<{ count: number; latest: number | null }>()
    if (Number(row?.count ?? 0) >= WEBSSH_AUTH_FAILURE_THRESHOLD
      && Number(row?.latest ?? 0) + WEBSSH_AUTH_FAILURE_COOLDOWN_MS > now) {
      throw new WebsshSessionFailure('auth_circuit_open', 'Too many authentication failures for this host; try again shortly')
    }
  }

  private requestRecording(): void {
    if (this.recordingRequested || this.recordingStartPromise) return
    this.recordingRequested = true
    this.recordingStartPromise = this.startRecording(this.terminalType).finally(() => {
      this.recordingStartPromise = null
    })
  }

  private async startRecording(term: string): Promise<void> {
    const bucket = this.env.FILES
    if (!bucket) return
    try {
      if (!(await isWebsshRecordingEnabled(this.env.DB, this.userId))) {
        this.recordingRequested = false
        this.recordingPending = []
        this.recordingPendingBytes = 0
        return
      }
      const recorder = await WebsshSessionRecorder.start({
        db: this.env.DB,
        bucket,
        userId: this.userId,
        sessionId: this.sessionId,
        hostId: this.hostId,
        cols: this.cols,
        rows: this.rows,
        term,
        onFailure: (message) => {
          this.recordingRequested = false
          this.recorder = null
          this.recordingPending = []
          this.recordingPendingBytes = 0
          this.sendFrame({ type: 'error', code: 'recording_failed', message })
        },
      })
      if (!recorder) throw new Error('The recording row could not be created')
      this.recorder = recorder
      if (this.finalized) {
        this.recorder = null
        await recorder.finish()
        return
      }
      const pending = this.recordingPending
      this.recordingPending = []
      this.recordingPendingBytes = 0
      for (const chunk of pending) recorder.tapOutput(chunk)
    } catch (error) {
      this.recordingRequested = false
      this.recorder = null
      this.recordingPending = []
      this.recordingPendingBytes = 0
      const message = failureMessage(error)
      console.warn('[inkstone] WebSSH recording unavailable:', message)
      this.sendFrame({ type: 'error', code: 'recording_failed', message })
    }
  }

  private async loadRuntimeConfig(hostId = this.hostId, openShell = true): Promise<RuntimeConfig> {
    const host = await this.env.DB.prepare(
      `SELECT id, host, port, username, auth_method, credential_id, key_id, encoding, term_type, initial_command
         FROM webssh_hosts
        WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
    )
      .bind(this.userId, hostId)
      .first<HostRow>()
    if (!host) throw new WebsshSessionFailure('host_unavailable', 'The host behind this session no longer exists')
    if (host.encoding !== 'utf-8') {
      throw new WebsshSessionFailure('unsupported_encoding', 'Only UTF-8 terminals are supported in this batch')
    }
    if (host.auth_method !== 'password' && host.auth_method !== 'publickey') {
      throw new WebsshSessionFailure('invalid_auth_method', 'The host names an unsupported authentication method')
    }

    let password: string | undefined
    let privateKey: string | undefined
    let privateKeyPassphrase: string | undefined
    let credentialId = ''
    let keyId = ''
    if (host.auth_method === 'password') {
      if (!isValidId(host.credential_id)) throw new WebsshSessionFailure('credential_missing', 'The host has no password credential')
      credentialId = host.credential_id
      const row = await this.env.DB.prepare(
        `SELECT password_ciphertext FROM webssh_credentials
          WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      )
        .bind(this.userId, credentialId)
        .first<{ password_ciphertext: string }>()
      if (!row) throw new WebsshSessionFailure('credential_missing', 'The host password credential no longer exists')
      const secret = await decryptWebsshSecret(this.env, credentialId, row.password_ciphertext).catch(() => null)
      if (!secret?.password) throw new WebsshSessionFailure('credential_unreadable', 'The stored host password could not be opened')
      password = secret.password
    } else {
      if (!isValidId(host.key_id)) throw new WebsshSessionFailure('key_missing', 'The host has no private key')
      keyId = host.key_id
      const row = await this.env.DB.prepare(
        `SELECT private_key_ciphertext, passphrase_ciphertext FROM webssh_keys
          WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      )
        .bind(this.userId, keyId)
        .first<{ private_key_ciphertext: string; passphrase_ciphertext: string }>()
      if (!row) throw new WebsshSessionFailure('key_missing', 'The host private key no longer exists')
      const secret = await decryptWebsshSecret(this.env, keyId, row.private_key_ciphertext).catch(() => null)
      if (!secret?.privateKey) throw new WebsshSessionFailure('key_unreadable', 'The stored private key could not be opened')
      if (row.passphrase_ciphertext) {
        const opened = await decryptWebsshSecret(this.env, keyId, row.passphrase_ciphertext).catch(() => null)
        if (!opened?.passphrase) {
          throw new WebsshSessionFailure('key_unreadable', 'The stored key passphrase could not be opened')
        }
        privateKeyPassphrase = opened.passphrase
      }
      privateKey = secret.privateKey
    }

    const expectedFingerprint = await new WebsshHostKeysStore(this.env.DB, this.userId).anyTrusted(hostId)
    const term = TERM_PATTERN.test(host.term_type) ? host.term_type : 'xterm-256color'
    const config: SSHConnectionConfig = {
      host: host.host,
      port: host.port,
      username: host.username,
      authMethod: host.auth_method,
      ...(password ? { password } : {}),
      ...(privateKey ? { privateKey } : {}),
      ...(privateKeyPassphrase ? { privateKeyPassphrase } : {}),
      cols: this.cols,
      rows: this.rows,
      term,
      ...(expectedFingerprint ? { expectedFingerprint } : {}),
      handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
      openShell,
    }
    return { config, initialCommand: host.initial_command, credentialId, keyId }
  }

  private async openRuntimeConnection(runtime: RuntimeConfig): Promise<WebsshOpenedConnection> {
    const row = await this.env.DB.prepare(
      'SELECT egress FROM webssh_hosts WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL',
    )
      .bind(this.userId, this.hostId)
      .first<{ egress: string }>()
    if (!row) throw new WebsshSessionFailure('host_unavailable', 'The host behind this session no longer exists')
    const settings = await readWebsshSettings(this.env.DB, this.userId)
    const plan = resolveEgressPlan(parseHostEgress(row.egress), settings.egress)
    this.egressMode = plan.mode
    this.egressVia = plan.mode === 'jump'
      ? plan.jumpHostId
      : plan.mode === 'direct' ? '' : `${plan.proxy.host}:${plan.proxy.port}`
    if ((plan.mode === 'socks5' || plan.mode === 'http-connect')
      && !isProxyAllowed(plan.proxy, settings.egress.proxyAllowlist)) {
      throw new WebsshConnectionError('proxy_blocked', 'This proxy host and port are not in the account allowlist', {
        phase: 'proxy', via: this.egressVia,
      })
    }

    let proxyPassword: string | undefined
    if ((plan.mode === 'socks5' || plan.mode === 'http-connect') && plan.proxy.auth === 'password') {
      if (!plan.proxy.credentialId) throw new WebsshConnectionError('proxy_auth_failed', 'The proxy has no password credential', { phase: 'proxy', via: this.egressVia })
      try {
        proxyPassword = await credentialStore(this.env.DB, this.userId).openSecret(this.env, plan.proxy.credentialId)
      } catch (error) {
        throw new WebsshConnectionError('proxy_auth_failed', 'The stored proxy password could not be opened', {
          cause: error,
          phase: 'proxy',
          via: this.egressVia,
        })
      }
    }

    let jump: { config: SSHConnectionConfig; onHostKey: (info: SSHHostKeyInfo) => Promise<boolean> } | undefined
    if (plan.mode === 'jump') {
      if (!plan.jumpHostId || plan.jumpHostId === this.hostId) {
        throw new WebsshConnectionError('jump_failed', 'ProxyJump requires a different jump host', { phase: 'jump', via: this.egressVia })
      }
      const jumpRuntime = await this.loadRuntimeConfig(plan.jumpHostId, false)
      jump = {
        config: jumpRuntime.config,
        onHostKey: (info) => this.onHostKey(info, plan.jumpHostId),
      }
    }

    try {
      return await openWebsshConnection(runtime.config.host, runtime.config.port, {
        mode: plan.mode,
        proxy: plan.proxy,
        proxyAllowlist: settings.egress.proxyAllowlist,
        proxyPassword,
        jump,
        allowPrivateHosts: readDevAllowPrivateHosts(this.env.WEBSSH_DEV_ALLOW_PRIVATE_HOSTS),
        dohUrl: this.env.WEBSSH_DOH_URL,
      })
    } catch (error) {
      if (error instanceof WebsshConnectionError) {
        this.egressPhase = error.phase
        if (error.via) this.egressVia = error.via
      }
      throw error
    }
  }

  private createSink(): SSHSessionSink {
    return {
      status: (event) => {
        if (event === 'version_exchange' || event === 'version_ready'
          || event === 'host_key_verified' || event === 'host_key_confirmation') {
          this.egressPhase = 'handshake'
        } else if (event === 'authenticating' || event === 'auth_success') {
          this.egressPhase = 'auth'
        }
        if (event === 'auth_success') this.requestRecording()
        this.touch()
      },
      output: (data) => this.onOutput(data),
      hostKey: (info) => this.onHostKey(info),
      authChallenge: (challenge) => this.confirmAuthChallenge(challenge),
      ready: (info) => { void this.onReady(info).catch((error) => { void this.fail(error) }) },
      exit: (info) => {
        this.exitInfo = info
      },
      closed: (reason, error) => {
        void this.onClosed(reason, error).catch((failure) => {
          console.warn('[inkstone] WebSSH close handler failed:', failureMessage(failure))
        })
      },
    }
  }

  private async onHostKey(info: SSHHostKeyInfo, hostId = this.hostId): Promise<boolean> {
    await this.audit(info.trust === 'changed' ? 'host_key_changed' : 'host_key_new', {
      hostId,
      metadata: { algorithm: info.keyType, fingerprint: info.fingerprint, trust: info.trust },
    })
    try {
      const hostKeys = new WebsshHostKeysStore(this.env.DB, this.userId)
      await hostKeys.recordSighting(hostId, info.keyType, info.fingerprint)
      const decision = await hostKeys.check(hostId, info.keyType, info.fingerprint)
      if (decision.state === 'revoked') {
        await this.audit('host_key_changed', {
          hostId,
          metadata: { algorithm: info.keyType, fingerprint: info.fingerprint, state: decision.state },
        })
        return false
      }
      if (decision.state === 'changed') return false
      if (decision.state === 'trusted') return true
      // Credentials remain unsent while the browser confirms a first-seen key. The protocol core
      // also applies its own deadline around this callback.
      if (!(await isWebsshAutoTrustFirst(this.env.DB, this.userId))) {
        const accepted = await this.confirmFirstSeenHostKey(info)
        if (!accepted) return false
        await hostKeys.trust(hostId, info.keyType, info.fingerprint, Date.now())
        await this.audit('host_key_trusted', {
          hostId,
          metadata: { algorithm: info.keyType, fingerprint: info.fingerprint, mode: 'manual', reason: 'first_seen' },
        })
        return true
      }
      const now = Date.now()
      await hostKeys.trust(hostId, info.keyType, info.fingerprint, now)
      await this.audit('host_key_trusted', {
        hostId,
        metadata: {
          algorithm: info.keyType,
          fingerprint: info.fingerprint,
          mode: 'auto',
          reason: 'first_seen',
        },
      })
      return true
    } catch (error) {
      console.warn('[inkstone] WebSSH host key record failed:', failureMessage(error))
      return false
    }
  }

  private confirmFirstSeenHostKey(info: SSHHostKeyInfo): Promise<boolean> {
    if (this.hostKeyPending || this.finalized || !this.ws) return Promise.resolve(false)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.hostKeyPending?.fingerprint !== info.fingerprint) return
        this.hostKeyPending = null
        resolve(false)
      }, 30_000)
      this.hostKeyPending = { fingerprint: info.fingerprint, resolve, timer }
      this.sendFrame({
        type: 'host-key',
        fingerprint: info.fingerprint,
        keyType: info.keyType,
        trust: 'first-seen',
      })
    })
  }

  private settleHostKeyDecision(accepted: boolean): void {
    const pending = this.hostKeyPending
    if (!pending) return
    this.hostKeyPending = null
    clearTimeout(pending.timer)
    pending.resolve(accepted)
  }

  private confirmAuthChallenge(challenge: {
    name: string
    instruction: string
    prompts: Array<{ text: string; echo: boolean }>
  }): Promise<string[]> {
    if (this.authChallengePending || this.finalized || !this.ws) {
      return Promise.reject(new SSHSessionError('auth_failed', 'SSH authentication challenge is unavailable'))
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.authChallengePending?.timer !== timer) return
        this.authChallengePending = null
        reject(new SSHSessionError('auth_failed', 'SSH authentication challenge timed out'))
      }, AUTH_CHALLENGE_TIMEOUT_MS)
      this.authChallengePending = { promptCount: challenge.prompts.length, resolve, reject, timer }
      this.sendFrame({
        type: 'auth-challenge',
        name: challenge.name,
        instruction: challenge.instruction,
        prompts: challenge.prompts,
      })
    })
  }

  private settleAuthChallenge(responses: string[] | null): void {
    const pending = this.authChallengePending
    if (!pending) return
    this.authChallengePending = null
    clearTimeout(pending.timer)
    if (responses === null) {
      pending.reject(new SSHSessionError('auth_failed', 'SSH authentication challenge was cancelled'))
      return
    }
    if (responses.length !== pending.promptCount || responses.some((response) => typeof response !== 'string')) {
      pending.reject(new SSHSessionError('auth_failed', 'Invalid SSH authentication challenge response'))
      return
    }
    pending.resolve(responses)
  }

  private async onReady(info: SSHReadyInfo): Promise<void> {
    if (this.finalized) return
    const now = Date.now()
    this.touch(false, now)
    await this.env.DB.prepare(
      `UPDATE webssh_sessions
          SET status = 'active', connected_at = COALESCE(connected_at, ?3), last_activity_at = ?3
        WHERE id = ?1 AND user_id = ?2 AND ended_at IS NULL`,
    )
      .bind(this.sessionId, this.userId, now)
      .run()
    await new WebsshHostKeysStore(this.env.DB, this.userId)
      .recordSighting(this.hostId, info.hostKeyType, info.hostKeyFingerprint, now)
      .catch((error) => console.warn('[inkstone] WebSSH host key sighting failed:', failureMessage(error)))
    await this.env.DB.prepare(
      `UPDATE webssh_hosts SET last_connected_at = ?3
        WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
    )
      .bind(this.userId, this.hostId, now)
      .run()
      .catch((error) => console.warn('[inkstone] WebSSH host connected marker failed:', failureMessage(error)))
    void rememberRegionSuccess(this.env.DB, this.userId, this.hostId, this.egressRegion, now)
      .catch((error) => console.warn('[inkstone] WebSSH region memory failed:', failureMessage(error)))
    await this.markCredentialUsed(now)
    await this.audit('session_ready', {
      hostId: this.hostId,
      metadata: {
        kex: info.kex,
        cipherC2S: info.cipherC2S,
        cipherS2C: info.cipherS2C,
        hostKeyType: info.hostKeyType,
        fingerprint: info.hostKeyFingerprint,
      },
    })

    this.readyInfo = info
    if (this.ws) {
      this.emitReady()
      if (this.pendingResize) {
        const size = this.pendingResize
        this.pendingResize = null
        void this.session?.resize(size.cols, size.rows).catch(() => undefined)
      }
      if (this.initialCommand && this.initialCommand.length <= WEBSSH_MAX_INITIAL_COMMAND_LENGTH) {
        const command = this.initialCommand.endsWith('\n') ? this.initialCommand : `${this.initialCommand}\r`
        this.writeInput(command)
      }
    }
  }

  private emitReady(): void {
    const now = Date.now()
    this.sendFrame({
      type: 'ready',
      cols: this.cols,
      rows: this.rows,
      egress: {
        mode: this.egressMode,
        region: this.egressRegion,
        fallbackUsed: false,
        elapsedMs: this.egressStartedAt ? Math.max(0, now - this.egressStartedAt) : 0,
      },
    })
    this.readySent = true
    for (const chunk of this.preReadyOutput) {
      const text = this.outputDecoder.decode(chunk, { stream: true })
      if (text) this.sendFrame({ type: 'output', data: text, bytes: chunk.length })
    }
    this.preReadyOutput = []
    this.preReadyBytes = 0
  }

  private async markCredentialUsed(now: number): Promise<void> {
    if (this.credentialId) {
      await this.env.DB.prepare(
        `UPDATE webssh_credentials SET last_used_at = ?3
          WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      )
        .bind(this.userId, this.credentialId, now)
        .run()
        .catch(() => undefined)
    }
    if (this.keyId) {
      await this.env.DB.prepare(
        `UPDATE webssh_keys SET last_used_at = ?3
          WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      )
        .bind(this.userId, this.keyId, now)
        .run()
        .catch(() => undefined)
    }
  }

  // ---- SFTP side channel (W5) ---------------------------------------------------------------

  /**
   * The SFTP REST surface reaches this object through the Worker's binding, never through a public
   * URL. Every request re-reads the session row so a closed or foreign session answers 404/409
   * before any SSH work happens.
   */
  private async handleSftpRequest(request: Request, sessionId: string, userId: string): Promise<Response> {
    if (request.method !== 'POST') return sftpJsonError(405, 'method_not_allowed', 'SFTP operations are POST-only')
    const row = await this.env.DB.prepare(
      `SELECT status, host_id FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, userId)
      .first<{ status: string; host_id: string }>()
    if (!row) return sftpJsonError(404, 'not_found', 'That session does not exist')
    if (row.status !== 'active' || this.finalized) {
      return sftpJsonError(409, 'session_not_ready', 'The SSH session is not active')
    }
    this.sessionId = sessionId
    this.userId = userId
    this.hostId = row.host_id
    this.touch()

    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body')
      body = parsed as Record<string, unknown>
    } catch {
      return sftpJsonError(400, 'bad_request', 'The SFTP operation body must be a JSON object')
    }
    try {
      return await this.runSftp(() => this.executeSftpOperation(body))
    } catch (error) {
      return sftpErrorResponse(error)
    }
  }

  private runSftp<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.sftpChain.then(operation, operation)
    this.sftpChain = run.catch(() => undefined)
    return run
  }

  private async executeSftpOperation(body: Record<string, unknown>): Promise<Response> {
    const op = body.op
    if (op === 'list') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const listing = await listDirectory(client, path)
      await this.audit('file_list', {
        hostId: this.hostId,
        metadata: { path: auditPath(listing.path), count: listing.entries.length },
      })
      return sftpJson({ path: listing.path, entries: listing.entries })
    }
    if (op === 'download') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const offset = body.offset === undefined ? 0 : Number(body.offset)
      const length = body.length === undefined ? undefined : Number(body.length)
      const range = await readFileRange(client, path, offset, length)
      await this.audit('file_download', {
        hostId: this.hostId,
        metadata: { path: auditPath(path), offset: range.offset, bytes: range.data.length },
      })
      return new Response(range.data, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(range.data.length),
          'x-webssh-file-size': String(range.size),
          'x-webssh-range-offset': String(range.offset),
        },
      })
    }
    if (op === 'stat') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const entry = await statEntry(client, path)
      return sftpJson({ entry })
    }
    if (op === 'mkdir') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      await client.mkdir(path)
      await this.audit('dir_create', { hostId: this.hostId, metadata: { path: auditPath(path) } })
      return sftpJson({ ok: true })
    }
    if (op === 'remove') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const kind = body.kind === 'directory' ? 'directory' : 'file'
      if (kind === 'directory') await client.rmdir(path)
      else await client.removeFile(path)
      await this.audit('file_delete', { hostId: this.hostId, metadata: { path: auditPath(path), kind } })
      return sftpJson({ ok: true })
    }
    if (op === 'rename') {
      const client = await this.ensureSftpClient()
      const from = normalizeSftpPath(body.from)
      const to = normalizeSftpPath(body.to)
      const overwrite = body.overwrite === true
      await client.rename(from, to, overwrite)
      await this.audit('file_rename', {
        hostId: this.hostId,
        metadata: { from: auditPath(from, 512), to: auditPath(to, 512), overwrite },
      })
      return sftpJson({ ok: true })
    }
    if (op === 'upload') {
      return this.executeSftpUpload(body)
    }
    return sftpJsonError(400, 'bad_request', 'Unsupported SFTP operation')
  }

  /**
   * Writes a staged upload (R2 `webssh/documents/uploads/<user>/<transfer>/parts/...`) into the
   * remote host. The Worker has already verified chunk offsets; this object re-checks size and
   * that the transfer prefix belongs to the session's owner.
   */
  private async executeSftpUpload(body: Record<string, unknown>): Promise<Response> {
    const client = await this.ensureSftpClient()
    const path = normalizeSftpPath(body.path)
    const size = Number(body.size)
    if (!Number.isSafeInteger(size) || size < 0 || size > WEBSSH_SFTP_MAX_FILE_BYTES) {
      throw new SftpOperationError('file_too_large', 'The upload size is invalid or exceeds 2 GiB')
    }
    const transferId = body.transferId
    if (typeof transferId !== 'string' || !isValidId(transferId)) {
      throw new SftpOperationError('bad_request', 'Invalid upload transfer id')
    }
    const r2 = this.env.FILES
    if (!r2) throw new SftpOperationError('storage_unavailable', 'R2 staging is not bound')
    const prefix = `webssh/documents/uploads/${this.userId}/${transferId}/`
    const parts: R2Object[] = []
    let cursor: string | undefined
    do {
      const listed = await r2.list({ prefix: `${prefix}parts/`, cursor })
      parts.push(...listed.objects)
      if (parts.length > WEBSSH_SFTP_MAX_UPLOAD_PARTS) {
        throw new SftpOperationError('too_many_entries', 'The staged upload has too many parts')
      }
      cursor = listed.truncated ? listed.cursor : undefined
    } while (cursor)
    parts.sort((left, right) => left.key.localeCompare(right.key))
    if (parts.length === 0 && size > 0) throw new SftpOperationError('size_mismatch', 'The staged upload has no parts')

    async function* readParts(): AsyncGenerator<Uint8Array> {
      for (const part of parts) {
        const object = await r2!.get(part.key)
        if (!object) throw new SftpOperationError('size_mismatch', 'A staged upload part disappeared')
        const reader = object.body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value.length > 0) yield value
          }
        } finally {
          reader.releaseLock()
        }
      }
    }

    await writeFileChunks(client, path, size, readParts())
    await this.audit('file_upload', {
      hostId: this.hostId,
      metadata: { path: auditPath(path), bytes: size, transferId, parts: parts.length },
    })
    return sftpJson({ ok: true })
  }

  private async ensureSftpClient(): Promise<SFTPClient> {
    if (this.sftpClient) return this.sftpClient
    const session = this.session
    if (!session) throw new SftpOperationError('session_not_ready', 'The SSH session is not connected')
    let client: SFTPClient | null = null
    const buffered: Uint8Array[] = []
    const channel = await session.openSubsystem('sftp', {
      onData: (data) => {
        if (!client) {
          buffered.push(data)
          return
        }
        try {
          client.feed(data)
        } catch (error) {
          this.disposeSftp(error instanceof Error ? error : new Error(String(error)))
        }
      },
      onEof: () => this.disposeSftp(new Error('The SFTP subsystem ended')),
      onClose: () => this.disposeSftp(new Error('The SFTP subsystem channel closed')),
    })
    client = new SFTPClient((packet) => channel.write(packet), { requestTimeoutMs: 30_000 })
    this.sftpClient = client
    this.sftpChannel = channel
    const initialized = client.initialize()
    for (const chunk of buffered) client.feed(chunk)
    try {
      await initialized
    } catch (error) {
      this.disposeSftp(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
    return client
  }

  private disposeSftp(reason: Error): void {
    const client = this.sftpClient
    const channel = this.sftpChannel
    this.sftpClient = null
    this.sftpChannel = null
    client?.dispose(reason)
    if (channel) void channel.close().catch(() => undefined)
  }

  // ---- Monitor side channel ---------------------------------------------------------------

  /**
   * The monitor REST surface reaches this object through the Worker binding. Each request re-reads
   * the session row so a closed or foreign session answers 404/409 before any exec channel opens.
   */
  private async handleMonitorRequest(request: Request, sessionId: string, userId: string): Promise<Response> {
    if (request.method !== 'POST') return sftpJsonError(405, 'method_not_allowed', 'Monitor operations are POST-only')
    const row = await this.env.DB.prepare(
      `SELECT status, host_id FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, userId)
      .first<{ status: string; host_id: string }>()
    if (!row) return sftpJsonError(404, 'not_found', 'That session does not exist')
    if (row.status !== 'active' || this.finalized || !this.session) {
      return sftpJsonError(409, 'session_not_ready', 'The SSH session is not active')
    }
    this.sessionId = sessionId
    this.userId = userId
    this.hostId = row.host_id
    this.touch()

    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body')
      body = parsed as Record<string, unknown>
    } catch {
      return sftpJsonError(400, 'bad_request', 'The monitor operation body must be a JSON object')
    }

    try {
      if (body.op === 'snapshot') return sftpJson(await this.monitorSnapshotThrottled())
      if (body.op === 'kill') return await this.executeProcessKill(body)
      return sftpJsonError(400, 'bad_request', 'Unsupported monitor operation')
    } catch (error) {
      const status = error instanceof SSHSessionError ? 409 : 502
      return sftpJsonError(status, error instanceof SSHSessionError ? error.code : 'monitor_unavailable', failureMessage(error))
    }
  }

  private async executeProcessKill(body: Record<string, unknown>): Promise<Response> {
    const pid = Number(body.pid)
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 2147483647) {
      return sftpJsonError(400, 'invalid_pid', 'The process id must be an integer above 1')
    }
    const result = await this.runMonitorExec(`kill -TERM ${pid}`, 5_000)
    await this.audit('process_kill', {
      hostId: this.hostId,
      metadata: {
        pid,
        exitCode: result.exitCode,
        stderr: result.stderr.slice(0, 480),
      },
    })
    this.monitorSnapshot = null
    this.monitorCachedAt = 0
    const payload: WebsshMonitorKillResult = {
      ok: true,
      pid,
      exitCode: result.exitCode,
      stderr: result.stderr.trim().slice(0, 480),
    }
    return sftpJson(payload)
  }

  /** At most one exec channel per three seconds per session; concurrent callers share the sample. */
  private async monitorSnapshotThrottled(): Promise<WebsshMonitorSnapshot> {
    const now = Date.now()
    if (this.monitorSnapshot && now - this.monitorCachedAt < MONITOR_CACHE_MS) return this.monitorSnapshot
    if (this.monitorPending) return this.monitorPending
    const pending = this.collectMonitor()
      .then((snapshot) => {
        this.monitorSnapshot = snapshot
        this.monitorCachedAt = Date.now()
        return snapshot
      })
      .finally(() => {
        this.monitorPending = null
      })
    this.monitorPending = pending
    return pending
  }

  private async collectMonitor(): Promise<WebsshMonitorSnapshot> {
    const result = await this.runMonitorExec(WEBSSH_MONITOR_COMMAND, MONITOR_EXEC_TIMEOUT_MS)
    const now = Date.now()
    const parsed = parseMonitorOutput(result.stdout, now, this.monitorCounters)
    this.monitorCounters = parsed.counters
    if (result.truncated) parsed.processes.truncated = true
    return {
      sampledAt: now,
      resources: parsed.resources,
      network: parsed.network,
      processes: parsed.processes,
      containers: parsed.containers,
    }
  }

  /**
   * Runs one command on a fresh exec channel and collects its stdout/stderr up to a byte cap. The
   * channel is closed when the cap or timeout is reached, so a slow `docker stats` cannot pin it.
   */
  private runMonitorExec(
    command: string,
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null; truncated: boolean }> {
    const session = this.session
    if (!session) return Promise.reject(new SSHSessionError('channel_rejected', 'The SSH session is not connected'))
    return new Promise((resolve, reject) => {
      let channel: SSHExecChannel | null = null
      let settled = false
      let stdout = ''
      let stderr = ''
      let bytes = 0
      let exitCode: number | null = null
      let truncated = false
      const decoder = new TextDecoder()
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (hardTimer) clearTimeout(hardTimer)
        if (error) reject(error)
        else resolve({ stdout: `${stdout}${decoder.decode()}`, stderr, exitCode, truncated })
      }
      let hardTimer: ReturnType<typeof setTimeout> | null = null
      const timer = setTimeout(() => {
        truncated = true
        void channel?.close().catch(() => undefined)
        hardTimer = setTimeout(() => finish(), 1_500)
      }, timeoutMs)
      const append = (text: string, target: 'stdout' | 'stderr') => {
        bytes += text.length
        if (bytes > MONITOR_OUTPUT_LIMIT) {
          truncated = true
          void channel?.close().catch(() => undefined)
          return
        }
        if (target === 'stdout') stdout += text
        else stderr += text
      }
      void session.openExec(command, {
        onData: (data) => append(decoder.decode(data, { stream: true }), 'stdout'),
        onExtendedData: (data) => append(new TextDecoder().decode(data), 'stderr'),
        onExit: (code) => {
          exitCode = code
        },
        onClose: () => finish(),
      }).then((opened) => {
        if (settled) {
          void opened.close().catch(() => undefined)
          return
        }
        channel = opened
      }).catch((error) => finish(error))
    })
  }

  private async loadActiveForwardSession(sessionId: string, userId: string): Promise<string | null> {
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

  private pruneForwardGrants(now: number): void {
    for (const [token, grant] of this.forwardGrants) {
      if (grant.expiresAt <= now) this.forwardGrants.delete(token)
    }
  }

  private forwardGrantView(grant: ForwardGrantRow): WebsshForwardGrant {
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

  private async handleForwardManagement(request: Request, sessionId: string, userId: string): Promise<Response> {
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

  private async handleForwardProxy(request: Request, sessionId: string, userId: string): Promise<Response> {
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


  private async onOutput(data: Uint8Array): Promise<void> {
    this.bytesOut += data.length
    if (this.recorder) this.recorder.tapOutput(data)
    else if (this.recordingRequested) {
      if (this.recordingPendingBytes + data.length <= WEBSSH_RECORDING_MAX_BUFFER_BYTES) {
        this.recordingPending.push(data)
        this.recordingPendingBytes += data.length
      } else {
        this.recordingRequested = false
        this.recordingPending = []
        this.recordingPendingBytes = 0
        this.sendFrame({ type: 'error', code: 'recording_failed', message: 'Recording output queue limit exceeded' })
      }
    }
    this.touch()
    if (this.readySent) {
      await this.writeOutput(data)
      return
    }
    if (this.preReadyBytes + data.length > WEBSSH_PRE_READY_OUTPUT_LIMIT) {
      void this.fail(new WebsshSessionFailure('protocol_error', 'Terminal output arrived before the shell was ready'))
      return
    }
    this.preReadyOutput.push(data)
    this.preReadyBytes += data.length
  }

  private async writeOutput(data: Uint8Array): Promise<void> {
    const text = this.outputDecoder.decode(data, { stream: true })
    if (!text || !this.ws || this.outputAckPending) return
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.outputAckPending?.timer !== timer) return
        this.outputAckPending = null
        reject(new WebsshSessionFailure('output_backpressure', 'The browser did not acknowledge terminal output'))
      }, OUTPUT_ACK_TIMEOUT_MS)
      this.outputAckPending = { bytes: data.length, resolve, reject, timer }
      this.sendFrame({ type: 'output', data: text, bytes: data.length })
    })
  }

  private settleOutputAck(bytes: number | null): void {
    const pending = this.outputAckPending
    if (!pending) return
    if (bytes !== null && bytes !== pending.bytes) return
    this.outputAckPending = null
    clearTimeout(pending.timer)
    pending.resolve()
  }

  private writeInput(text: string): void {
    if (!text) return
    try {
      this.session?.write(new TextEncoder().encode(text))
      this.bytesIn += new TextEncoder().encode(text).length
      this.armIdle()
    } catch (error) {
      this.sendFrame({ type: 'error', code: failureCode(error), message: failureMessage(error) })
    }
  }

  private async onClosed(reason: string, error?: Error): Promise<void> {
    if (this.finalized) return
    const tail = this.outputDecoder.decode()
    if (tail && this.readySent) this.sendFrame({ type: 'output', data: tail, bytes: 0 })

    if (error) {
      const code = failureCode(error)
      const message = failureMessage(error)
      const failure = !this.readySent && isEgressFailure(code)
        ? await this.withRetryHint(this.describeEgressFailure(error), code, error)
        : undefined
      this.sendFrame({ type: 'error', code, message, ...(failure ? { egress: failure } : {}) })
      if (failure) this.recordConnectError(error, failure)
      await this.audit(code === 'auth_failed' ? 'auth_fail' : 'session_error', {
        hostId: this.hostId,
        metadata: {
          code,
          message,
          ...(failure ? this.egressAuditFields(failure) : {}),
        },
      })
      this.finalize('error', 'error', code, message, 1011)
      return
    }

    const exitReason = 'eof'
    this.sendFrame({
      type: 'exit',
      reason: exitReason,
      ...(this.exitInfo ? { exitCode: this.exitInfo.exitCode, signal: this.exitInfo.signal } : {}),
    })
    await this.audit('disconnect', {
      hostId: this.hostId,
      metadata: { reason, exitCode: this.exitInfo?.exitCode ?? null, bytesIn: this.bytesIn, bytesOut: this.bytesOut },
    })
    this.finalize('closed', reason, '', undefined, 1000)
  }

  private async fail(error: unknown): Promise<void> {
    if (this.finalized) return
    const code = failureCode(error)
    const message = failureMessage(error)
    const failure = this.egressStartedAt > 0 && isEgressFailure(code)
      ? await this.withRetryHint(this.describeEgressFailure(error), code, error)
      : undefined
    this.sendFrame({ type: 'error', code, message, ...(failure ? { egress: failure } : {}) })
    if (failure) this.recordConnectError(error, failure)
    void this.audit(code === 'auth_failed' ? 'auth_fail' : 'session_error', {
      hostId: this.hostId,
      metadata: {
        code,
        message,
        ...(failure ? this.egressAuditFields(failure) : {}),
      },
    })
    this.finalize('error', 'error', code, message, 1011)
  }

  private describeEgressFailure(error: unknown): WebsshEgressFailure {
    return toEgressFailure(error, {
      phase: this.egressPhase,
      address: this.egressAddress,
      port: this.egressPort,
      startedAt: this.egressStartedAt || Date.now(),
      mode: this.egressMode,
      region: this.egressRegion,
      ...(this.egressVia ? { via: this.egressVia } : {}),
    })
  }

  /**
   * A failure carries the next region only when the account asked for automatic placement. The
   * client creates a new session for that region because a Durable Object cannot move once created.
   */
  private async withRetryHint(failure: WebsshEgressFailure, code: string, error?: unknown): Promise<WebsshEgressFailure> {
    const retryable = isRetryableEgressCode(code, error)
    const retryRegion = retryable ? await this.regionRetryHint() : null
    return {
      ...failure,
      retryable,
      ...(retryRegion ? { retryRegion } : {}),
    }
  }

  private async regionRetryHint(): Promise<string | null> {
    if (!this.egressRegion) return null
    try {
      // The Worker writes `egress_fallback` before issuing the ticket, so its presence means this
      // session is already the single region retry and must not propose another move.
      const retried = await this.env.DB.prepare(
        `SELECT 1 AS found FROM webssh_audit_events
          WHERE session_id = ?1 AND event_type = 'egress_fallback' LIMIT 1`,
      )
        .bind(this.sessionId)
        .first<{ found: number }>()
      if (retried) return null
      const row = await this.env.DB.prepare(
        `SELECT egress FROM webssh_hosts WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      )
        .bind(this.userId, this.hostId)
        .first<{ egress: string }>()
      if (!row) return null
      const settings = await readWebsshSettings(this.env.DB, this.userId)
      const plan = resolveEgressPlan(parseHostEgress(row.egress), settings.egress)
      return nextRegionCandidate(plan, this.egressRegion)
    } catch (error) {
      console.warn('[inkstone] WebSSH region retry plan failed:', failureMessage(error))
      return null
    }
  }

  /** Audit metadata only holds primitives, so the structured failure is flattened here. */
  private egressAuditFields(failure: WebsshEgressFailure): Record<string, string | number | boolean | null> {
    return {
      phase: failure.phase,
      address: failure.address,
      port: failure.port,
      elapsedMs: failure.elapsedMs,
      mode: failure.mode,
      region: failure.region,
      ...(failure.via ? { via: failure.via } : {}),
      ...(failure.retryable !== undefined ? { retryable: failure.retryable } : {}),
      ...(failure.retryRegion ? { retryRegion: failure.retryRegion } : {}),
    }
  }

  private recordConnectError(error: unknown, failure?: WebsshEgressFailure): void {
    if (!this.egressStartedAt || this.egressFailureRecorded) return
    this.egressFailureRecorded = true
    const detail = failure ?? this.describeEgressFailure(error)
    void this.audit('connect_error', {
      hostId: this.hostId,
      metadata: {
        name: detail.name,
        message: detail.message,
        ...this.egressAuditFields(detail),
      },
    })
    if (detail.retryable !== false) {
      void rememberRegionFailure(this.env.DB, this.userId, this.hostId, this.egressRegion)
        .catch((memoryError) => console.warn('[inkstone] WebSSH region failure memory failed:', failureMessage(memoryError)))
    }
  }

  private finalize(
    status: WebsshSessionStatus,
    closeReason: string,
    errorCode: string,
    errorMessage: string | undefined,
    closeCode: number,
  ): void {
    if (this.finalized) return
    this.finalized = true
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

  private onSocketClosed(reason: string, errorCode = ''): void {
    if (this.finalized) return
    const session = this.session
    this.session = null
    try {
      session?.close()
    } catch {
      // Same idempotent close as finalize.
    }
    if (errorCode) {
      this.finalize('error', reason, errorCode, undefined, 1011)
      return
    }
    this.finalize('closed', reason, '', undefined, 1000)
  }

  private onMessage(event: MessageEvent): void {
    if (this.finalized) return
    const data: unknown = event.data
    if (typeof data !== 'string') {
      this.sendFrame({ type: 'error', code: 'bad_request', message: 'Binary frames are not supported' })
      this.finalize('error', 'frame_rejected', 'bad_request', undefined, 1003)
      return
    }
    if (new TextEncoder().encode(data).byteLength > WEBSSH_MAX_FRAME_BYTES) {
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

  private async handleFrame(frame: Record<string, unknown>): Promise<void> {
    if (this.finalized) return
    if (frame.type === 'ping') {
      this.sendFrame({ type: 'pong' })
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

  private sendFrame(frame: WebsshServerFrame): void {
    const ws = this.ws
    if (!ws) return
    try {
      ws.send(JSON.stringify(frame))
    } catch {
      this.onSocketClosed('send_failed', 'socket_error')
    }
  }

  private touch(persist = false, now = Date.now()): number {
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

  private armIdle(): void {
    this.clearIdle()
    this.idleTimer = setTimeout(() => {
      if (this.finalized) return
      this.sendFrame({ type: 'exit', reason: 'idle', message: 'The session was idle for twenty minutes' })
      this.finalize('closed', 'idle', 'idle_timeout', 'idle timeout', 1000)
    }, WEBSSH_IDLE_TIMEOUT_MS)
  }

  private armLifetime(): void {
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer)
    const remaining = Math.max(0, this.sessionStartedAt + WEBSSH_MAX_SESSION_LIFETIME_MS - Date.now())
    this.lifetimeTimer = setTimeout(() => {
      if (this.finalized) return
      this.sendFrame({ type: 'exit', reason: 'max_lifetime', message: 'The session reached its maximum lifetime' })
      this.finalize('closed', 'max_lifetime', 'max_lifetime', 'maximum session lifetime reached', 1000)
    }, remaining)
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private clearTimers(): void {
    this.clearIdle()
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer)
    this.lifetimeTimer = null
  }

  private async audit(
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

/** Audit metadata is capped at 2 KiB, so long remote paths are shortened before they are stored. */
function auditPath(value: string, limit = 1024): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 3)}...`
}

function sftpJson(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function sftpJsonError(status: number, code: string, message: string): Response {
  return sftpJson({ error: { code, message } }, status)
}

/** Maps SFTP protocol/validation failures onto the REST status codes the Worker route forwards. */
function sftpErrorResponse(error: unknown): Response {
  if (error instanceof SftpPathError) {
    return sftpJsonError(400, error.code, error.message)
  }
  if (error instanceof SftpOperationError) {
    const status = error.code === 'file_too_large' || error.code === 'block_too_large' || error.code === 'too_many_entries'
      ? 413
      : error.code === 'session_not_ready' || error.code === 'size_mismatch' || error.code === 'is_directory'
        ? 409
        : error.code === 'storage_unavailable'
          ? 503
          : 400
    return sftpJsonError(status, error.code, error.message)
  }
  if (error instanceof SFTPStatusError) {
    const status = error.code === SFTP_STATUS.NO_SUCH_FILE
      ? 404
      : error.code === SFTP_STATUS.PERMISSION_DENIED
        ? 403
        : 409
    const code = status === 404 ? 'not_found' : status === 403 ? 'forbidden' : 'sftp_error'
    return sftpJsonError(status, code, error.description || error.message)
  }
  if (error instanceof SSHSessionError) {
    return sftpJsonError(409, error.code, error.message)
  }
  const message = failureMessage(error)
  return sftpJsonError(502, 'sftp_error', message)
}
