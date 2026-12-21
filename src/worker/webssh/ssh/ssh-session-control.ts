
import { SSHChannel } from './channel'
import { SSHSessionError } from './errors'
import { WEBSSH_MAX_QUEUED_INPUT_BYTES } from '../constants'
import { DEFAULT_HANDSHAKE_TIMEOUT_MS, SUBSYSTEM_OPEN_TIMEOUT_MS } from './ssh-session-support'
import type { SSHSubsystemHandlers, SSHSubsystemChannel, SSHExecHandlers, SSHExecChannel, AuxHandlers, SSHDirectTCPIPHandlers, SSHDirectTCPIPChannel, AuxiliaryEntry } from './ssh-session-support'
import { SSHSessionBase } from './ssh-session-base'
export abstract class SSHSessionControl extends SSHSessionBase {

  async start(): Promise<void> {
    this.handshakeTimer = setTimeout(() => {
      this.fail(new SSHSessionError('connection_timeout', 'The SSH handshake did not complete in time'))
    }, this.config.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS)
    this.sink.status('version_exchange', 'Exchanging SSH protocol versions')
    try {
      await this.writePacket(this.transport.getLocalIdentification())
    } catch (error) {
      this.fail(error)
      return
    }
    this.readTask = this.readLoop()
  }

  /** Queue terminal input; the caller may burst faster than the remote window allows. */
  write(data: Uint8Array): void {
    if (this.phase !== 'ready') throw new SSHSessionError('input_rejected', 'Terminal is not ready')
    if (data.length === 0) return
    if (this.queuedBytes + data.length > WEBSSH_MAX_QUEUED_INPUT_BYTES) {
      throw new SSHSessionError('input_limit', 'Terminal input queue limit exceeded')
    }
    this.inputQueue.push(data)
    this.queuedBytes += data.length
    void this.flushInput().catch((error) => this.fail(error))
  }

  async resize(cols: number, rows: number): Promise<void> {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 10 || cols > 1000 || rows < 5 || rows > 1000) {
      throw new SSHSessionError('protocol_error', 'Invalid terminal size')
    }
    if (this.phase === 'ready') await this.sendEncrypted(this.shellChannel.buildWindowChange(cols, rows))
  }

  /**
   * Opens an RFC 4254 `session` channel and requests a subsystem on it (W5 uses `sftp`). The
   * returned handle owns its own send queue and remote window; the shell channel keeps behaving
   * exactly as it did before the channel table existed.
   */
  async openSubsystem(name: string, handlers: SSHSubsystemHandlers): Promise<SSHSubsystemChannel> {
    if (!/^[A-Za-z0-9@._+-]{1,64}$/.test(name)) throw new SSHSessionError('channel_rejected', 'Invalid SSH subsystem name')
    return this.openAuxiliaryChannel('subsystem', name, handlers, (channel, localId) => channel.buildOpenSession(localId))
  }

  async openForward(host: string, port: number, handlers: SSHDirectTCPIPHandlers): Promise<SSHDirectTCPIPChannel> {
    if (typeof host !== 'string' || host.length === 0 || host.length > 255 || /[\0\r\n]/.test(host)) {
      throw new SSHSessionError('channel_rejected', 'Invalid forward target host')
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new SSHSessionError('channel_rejected', 'Invalid forward target port')
    }
    return this.openAuxiliaryChannel('tcpip', `${host}:${port}`, handlers, (channel, localId) => channel.buildOpenDirectTCPIP(localId, host, port))
  }

  async openAuxiliaryChannel(
    kind: 'subsystem' | 'exec' | 'tcpip',
    name: string,
    handlers: AuxHandlers,
    buildOpen: (channel: SSHChannel, localId: number) => Uint8Array,
    command = '',
  ): Promise<SSHSubsystemChannel> {
    if (this.phase !== 'ready') throw new SSHSessionError('channel_rejected', 'The SSH session is not ready for an auxiliary channel')
    const localId = this.nextSubsystemChannelId++
    if (localId > 0xffffffff) throw new SSHSessionError('protocol_error', 'SSH channel identifiers are exhausted')
    if (this.channels.has(localId)) throw new SSHSessionError('protocol_error', 'SSH channel identifier collision')

    const channel = new SSHChannel()
    const entry: AuxiliaryEntry = {
      kind,
      localId,
      name,
      command,
      channel,
      handlers,
      stage: 'opening',
      openResolve: null,
      openReject: null,
      timer: null,
      queue: [],
      headOffset: 0,
      flushing: false,
      waiters: [],
      exitCode: null,
      exitSignal: null,
      closeNotified: false,
    }
    this.channels.set(localId, entry)
    const opened = Promise.withResolvers<void>()
    entry.openResolve = opened.resolve
    entry.openReject = opened.reject
    entry.timer = setTimeout(() => {
      this.failAuxiliary(entry, new SSHSessionError('channel_rejected', `The SSH server did not open the ${name} channel in time`))
    }, SUBSYSTEM_OPEN_TIMEOUT_MS)

    try {
      await this.sendEncrypted(buildOpen(channel, localId))
      await opened.promise
    } catch (error) {
      this.removeAuxiliary(entry)
      throw error instanceof SSHSessionError
        ? error
        : new SSHSessionError('channel_rejected', error instanceof Error ? error.message : String(error), { cause: error })
    }
    return {
      localId,
      write: (data) => this.writeAuxiliary(entry, data),
      close: () => this.closeAuxiliary(entry),
    }
  }

  /**
   * Opens an RFC 4254 `session` channel and runs one command on it (the connection protocol's `exec`
   * request). Output streams through the handlers; `onExit` reports the channel's exit status. The
   * command is a single line because `buildExecRequest` refuses CR/LF and NUL.
   */
  async openExec(command: string, handlers: SSHExecHandlers): Promise<SSHExecChannel> {
    if (this.phase !== 'ready') throw new SSHSessionError('channel_rejected', 'The SSH session is not ready for an exec channel')
    if (typeof command !== 'string' || command.length === 0 || command.length > 4096 || /[\0\r\n]/.test(command)) {
      throw new SSHSessionError('channel_rejected', 'Invalid SSH exec command')
    }
    return this.openAuxiliaryChannel('exec', 'exec', handlers, (channel, localId) => channel.buildOpenSession(localId), command)
  }

  close(): void {
    if (this.phase === 'closed') return
    this.phase = 'closed'
    this.clearTimers()
    this.failAuxiliaryChannels(new SSHSessionError('channel_rejected', 'The SSH session is closed'))
    this.inputQueue = []
    this.queuedBytes = 0
    this.config.password = undefined
    this.config.privateKey = undefined
    this.config.privateKeyPassphrase = undefined
    try {
      this.reader?.cancel().catch(() => undefined)
    } catch {
      // A cancelled reader is already finished; nothing else to release.
    }
    this.reader = null
    try {
      this.writer?.releaseLock()
    } catch {
      // The writer may already be released by the socket closing underneath it.
    }
    this.writer = null
    try {
      Promise.resolve(this.socket.close()).catch(() => undefined)
    } catch {
      // A socket that is already gone needs no second close.
    }
  }

  /** Resolves once the read loop stops; W2 uses it to release the session row. */
  async waitForReadLoop(): Promise<void> {
    if (this.readTask) await this.readTask
  }

  clearTimers(): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer)
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
    if (this.rekeyTimer) clearTimeout(this.rekeyTimer)
    this.keepaliveTimer = null
    this.handshakeTimer = null
    this.rekeyTimer = null
  }
}
