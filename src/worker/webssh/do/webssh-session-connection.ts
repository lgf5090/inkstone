/** Session connection setup, egress detection, and runtime config methods. */
import type { WebsshEgressTestPhase, WebsshEgressTestResult, WebsshEgressTestStep, WebsshRegionHint } from '@shared/webssh/types'
import { decryptWebsshSecret } from '../../lib/crypto'
import { isValidId } from '../../lib/id'
import { isProxyAllowed, parseHostEgress, resolveEgressPlan, isWebsshRegionHint } from '../egress'
import { SSHSession } from '../ssh/session'
import { SSHSessionError } from '../ssh/errors'
import type { SSHConnectionConfig, SSHHostKeyInfo, SSHReadyInfo, SSHSessionSink } from '../ssh/types'
import { normalizeTerminalSize } from '../ssh/types'
import { openWebsshConnection, readDevAllowPrivateHosts, WebsshConnectionError, type WebsshOpenedConnection } from '../connection'
import { credentialStore } from '../credentials'
import { WEBSSH_AUTH_FAILURE_COOLDOWN_MS, WEBSSH_AUTH_FAILURE_THRESHOLD, WEBSSH_AUTH_FAILURE_WINDOW_MS, WEBSSH_RECONNECT_GRACE_MS } from '../constants'
import { readWebsshSettings } from '../settings'
import { WebsshHostKeysStore } from '../host-keys'
import { WebsshSessionFailure, HANDSHAKE_TIMEOUT_MS, TERM_PATTERN, failureCode, failureMessage, sftpJson, sftpJsonError } from './webssh-session-support'
import type { HostRow, RuntimeConfig } from './webssh-session-support'
import { WebsshSessionBase } from './webssh-session-base'
export abstract class WebsshSessionConnection extends WebsshSessionBase {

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
      if (row.status !== 'pending' && !resuming) return
      if (row.ended_at !== null) return
      // A detached session may only be reclaimed inside its grace window; the socket teardown
      // persisted `last_activity_at` when the browser went away.
      if (resuming && row.last_activity_at < now - WEBSSH_RECONNECT_GRACE_MS) return
      this.egressRegion = row.region || ''
      const nextStatus = row.status === 'pending' ? 'connecting' : row.status
      const claimed = await this.env.DB.prepare(
        `UPDATE webssh_sessions
            SET status = ?5, last_activity_at = ?3
          WHERE id = ?1 AND user_id = ?2 AND status = ?4 AND ended_at IS NULL
          RETURNING id`,
      )
        .bind(sessionId, userId, now, row.status, nextStatus)
        .first<{ id: string }>()
      if (!claimed) return
      this.sessionId = sessionId
      this.userId = userId
      this.hostId = row.host_id
      this.sessionStartedAt = Number(row.started_at)
      this.lastPersistedAt = now
      await this.cancelDetachGrace()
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
    // Listeners ignore events from a socket that has already been replaced by a resume attach.
    server.addEventListener('message', (event) => { if (this.ws === server) this.onMessage(event) })
    server.addEventListener('close', () => { if (this.ws === server) this.onSocketClosed('client_closed') })
    server.addEventListener('error', () => { if (this.ws === server) this.onSocketClosed('socket_error', 'socket_error') })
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

  async handleEgressProbe(request: Request, userId: string, url: URL): Promise<Response> {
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
  async probeEgress(region: WebsshRegionHint): Promise<WebsshEgressTestResult> {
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

  async runConnection(): Promise<void> {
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
  async loadInitialSize(): Promise<void> {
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

  async assertAuthCircuit(): Promise<void> {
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

  async loadRuntimeConfig(hostId = this.hostId, openShell = true): Promise<RuntimeConfig> {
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

  async openRuntimeConnection(runtime: RuntimeConfig): Promise<WebsshOpenedConnection> {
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

  createSink(): SSHSessionSink {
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
}
