/** Authentication, shell, and auxiliary channel handling methods. */
import { SSH_MSG_CHANNEL_CLOSE, SSH_MSG_CHANNEL_DATA, SSH_MSG_CHANNEL_EOF, SSH_MSG_CHANNEL_EXTENDED_DATA, SSH_MSG_CHANNEL_FAILURE, SSH_MSG_CHANNEL_OPEN_CONFIRMATION, SSH_MSG_CHANNEL_OPEN_FAILURE, SSH_MSG_CHANNEL_REQUEST, SSH_MSG_CHANNEL_SUCCESS, SSH_MSG_CHANNEL_WINDOW_ADJUST, SSH_MSG_SERVICE_ACCEPT, SSH_MSG_USERAUTH_FAILURE, SSH_MSG_USERAUTH_INFO_REQUEST, SSH_MSG_USERAUTH_SUCCESS } from './types'
import { SSHAuth } from './auth'
import { SSHChannel } from './channel'
import { readUint32 } from './utils'
import { SSHSessionError } from './errors'
import type { AuxiliaryEntry } from './ssh-session-support'
import { SSHSessionKex } from './ssh-session-kex'
export abstract class SSHSessionChannel extends SSHSessionKex {

  async handleAuth(type: number, payload: Uint8Array): Promise<void> {
    if (type === SSH_MSG_SERVICE_ACCEPT) {
      const service = this.readString(payload, 1)
      if (service.next !== payload.length || service.value !== 'ssh-userauth') {
        throw new SSHSessionError('auth_failed', 'Invalid SSH user authentication service acceptance')
      }
      if (this.authRequestSent) throw new SSHSessionError('protocol_error', 'Duplicate SSH user authentication service acceptance')
      const request = this.config.authMethod === 'publickey'
        ? await SSHAuth.buildPublicKeyAuthRequest(
          this.config.username,
          this.config.privateKey!,
          this.sessionId!,
          this.serverSigAlgs,
          this.config.privateKeyPassphrase,
        )
        : SSHAuth.buildPasswordAuthRequest(this.config.username, this.config.password!)
      this.authRequestSent = true
      // The private key is cleared as soon as its signature exists.
      if (this.config.authMethod === 'publickey') {
        this.config.privateKey = undefined
        this.config.privateKeyPassphrase = undefined
      }
      await this.sendEncrypted(request)
      return
    }
    if (type === SSH_MSG_USERAUTH_INFO_REQUEST) {
      if (this.config.authMethod !== 'password' || this.passwordAuthMethod !== 'keyboard-interactive' || !this.authRequestSent) {
        throw new SSHSessionError('protocol_error', 'Unexpected SSH keyboard-interactive challenge')
      }
      this.keyboardInteractiveRounds++
      if (this.keyboardInteractiveRounds > 16) throw new SSHSessionError('auth_failed', 'Too many SSH keyboard-interactive challenge rounds')
      const challenge = SSHAuth.parseKeyboardInteractiveChallenge(payload)
      let responses: string[]
      if (challenge.prompts.length === 0) {
        responses = []
      } else if (this.config.password !== undefined
        && SSHAuth.isSupportedPasswordPrompt(challenge, { username: this.config.username, host: this.config.host })) {
        responses = [this.config.password]
      } else if (this.sink.authChallenge) {
        responses = await this.sink.authChallenge(challenge)
        if (!Array.isArray(responses) || responses.length !== challenge.prompts.length
          || responses.some((response) => typeof response !== 'string')) {
          throw new SSHSessionError('auth_failed', 'Invalid SSH keyboard-interactive response')
        }
      } else {
        responses = SSHAuth.passwordResponsesForChallenge(challenge, this.config.password ?? '', {
          username: this.config.username,
          host: this.config.host,
        })
      }
      const response = SSHAuth.buildKeyboardInteractiveResponse(responses)
      if (responses.length > 0) {
        this.config.password = undefined
      }
      await this.sendEncrypted(response)
      return
    }
    if (type === SSH_MSG_USERAUTH_SUCCESS) {
      if (payload.length !== 1) throw new SSHSessionError('auth_failed', 'Malformed SSH authentication success')
      if (!this.authRequestSent) throw new SSHSessionError('auth_failed', 'SSH authentication completed before credentials were sent')
      this.config.password = undefined
      this.config.privateKey = undefined
      this.config.privateKeyPassphrase = undefined
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
      this.sink.status('auth_success', this.config.openShell === false ? 'SSH authentication succeeded; opening tunnel' : 'SSH authentication succeeded; opening terminal')
      this.startKeepalive()
      if (this.config.openShell === false) {
        this.markReady()
        return
      }
      this.phase = 'pty'
      // The shell keeps local channel id 0 so its on-the-wire behaviour is unchanged.
      this.channels.set(0, { kind: 'shell', channel: this.shellChannel })
      await this.sendEncrypted(this.shellChannel.buildOpenSession(0))
      return
    }
    if (type === SSH_MSG_USERAUTH_FAILURE) {
      if (!this.authRequestSent) throw new SSHSessionError('auth_failed', 'SSH authentication failed before credentials were sent')
      const methods = this.validateAuthFailure(payload)
      if (methods.partialSuccess) {
        this.config.password = undefined
        if (this.config.authMethod === 'password' && methods.methods.includes('keyboard-interactive')) {
          this.passwordAuthMethod = 'keyboard-interactive'
          await this.sendEncrypted(SSHAuth.buildKeyboardInteractiveAuthRequest(this.config.username))
          return
        }
        throw new SSHSessionError('auth_failed', 'The remaining SSH authentication factor is not supported')
      }
      if (this.config.authMethod === 'password'
        && this.passwordAuthMethod === 'password'
        && this.config.password !== undefined
        && methods.methods.includes('keyboard-interactive')) {
        this.passwordAuthMethod = 'keyboard-interactive'
        await this.sendEncrypted(SSHAuth.buildKeyboardInteractiveAuthRequest(this.config.username))
        return
      }
      this.config.password = undefined
      throw new SSHSessionError('auth_failed', 'SSH authentication failed')
    }
  }

  async handleChannel(type: number, payload: Uint8Array, sequence: number): Promise<void> {
    if (payload.length < 5) throw new SSHSessionError('protocol_error', 'Malformed SSH channel message')
    const channelID = readUint32(payload, 1)
    const entry = this.channels.get(channelID)
    if (!entry) throw new SSHSessionError('protocol_error', 'SSH channel message has an unknown recipient')
    if (entry.kind === 'shell') {
      await this.handleShellChannel(type, payload, entry.channel, sequence)
      return
    }
    await this.handleAuxiliaryChannel(type, payload, entry, sequence)
  }

  async handleShellChannel(type: number, payload: Uint8Array, channel: SSHChannel, sequence: number): Promise<void> {
    if (type === SSH_MSG_CHANNEL_OPEN_CONFIRMATION) {
      channel.handleOpenConfirmation(payload)
      if (this.phase !== 'pty') throw new SSHSessionError('protocol_error', 'Unexpected shell channel open confirmation')
      this.pendingChannelRequest = 'pty'
      await this.sendEncrypted(channel.buildPTYRequest(this.config.cols, this.config.rows, this.config.term))
      return
    }
    if (type === SSH_MSG_CHANNEL_OPEN_FAILURE) {
      channel.handleOpenFailure(payload)
      throw new SSHSessionError('channel_rejected', 'SSH server rejected the session channel')
    }
    if (type === SSH_MSG_CHANNEL_SUCCESS || type === SSH_MSG_CHANNEL_FAILURE) {
      channel.handleRequestResult(payload)
      const pending = this.pendingChannelRequest
      if (!pending) {
        // A server may stream MOTD data before it answers the shell request; the fallback timer
        // has already marked the session ready, so a late request result is harmless.
        if (this.phase === 'ready') return
        throw new SSHSessionError('protocol_error', 'Unexpected SSH channel request result')
      }
      if (pending !== this.phase) throw new SSHSessionError('protocol_error', 'Unexpected SSH channel request result')
      this.pendingChannelRequest = null
      if (type === SSH_MSG_CHANNEL_FAILURE) {
        throw new SSHSessionError(pending === 'pty' ? 'pty_rejected' : 'channel_rejected', `SSH server rejected the ${pending === 'pty' ? 'PTY' : pending} request`)
      }
      if (pending === 'pty') {
        this.phase = 'shell'
        this.pendingChannelRequest = 'shell'
        await this.sendEncrypted(channel.buildShellRequest())
      } else {
        this.markReady()
      }
      return
    }
    if (type === SSH_MSG_CHANNEL_DATA) {
      const output = channel.handleChannelData(payload)
      await this.sink.output(output)
      await this.adjustLocalWindow(channel)
      return
    }
    if (type === SSH_MSG_CHANNEL_EXTENDED_DATA) {
      const output = channel.handleExtendedData(payload)
      // stderr and stdout reach the terminal in arrival order, exactly as a real tty does.
      await this.sink.output(output)
      await this.adjustLocalWindow(channel)
      return
    }
    if (type === SSH_MSG_CHANNEL_REQUEST) {
      await this.handleChannelRequest(channel, payload)
      return
    }
    if (type === SSH_MSG_CHANNEL_WINDOW_ADJUST) {
      channel.handleWindowAdjust(payload)
      void this.flushInput().catch((error) => this.fail(error))
      return
    }
    if (type === SSH_MSG_CHANNEL_EOF) {
      channel.handleEof(payload)
      this.sink.status('remote_eof', 'SSH server finished sending output')
      return
    }
    if (type === SSH_MSG_CHANNEL_CLOSE) {
      channel.handleClose(payload)
      if (!channel.hasSentClose()) {
        // The peer may drop the TCP socket in the same breath as CLOSE; the session still ends.
        await this.sendEncrypted(channel.buildClose()).catch(() => undefined)
      }
      this.finish('session_ended')
      return
    }
    await this.sendUnimplemented(sequence)
  }

  async handleAuxiliaryChannel(type: number, payload: Uint8Array, entry: AuxiliaryEntry, sequence: number): Promise<void> {
    if (entry.stage === 'closed') {
      if (type === SSH_MSG_CHANNEL_CLOSE) {
        try {
          entry.channel.handleClose(payload)
        } catch {
          // A repeated CLOSE after our own close is harmless.
        }
        this.removeAuxiliary(entry)
        this.notifyAuxiliaryClosed(entry)
      }
      return
    }
    if (type === SSH_MSG_CHANNEL_OPEN_CONFIRMATION) {
      entry.channel.handleOpenConfirmation(payload)
      if (entry.stage !== 'opening') throw new SSHSessionError('protocol_error', 'Unexpected auxiliary channel open confirmation')
      if (entry.kind === 'tcpip') {
        this.markAuxiliaryReady(entry)
        return
      }
      entry.stage = 'requesting'
      await this.sendEncrypted(entry.kind === 'exec'
        ? entry.channel.buildExecRequest(entry.command)
        : entry.channel.buildSubsystemRequest(entry.name))
      return
    }
    if (type === SSH_MSG_CHANNEL_OPEN_FAILURE) {
      entry.channel.handleOpenFailure(payload)
      this.failAuxiliary(entry, new SSHSessionError('channel_rejected', `SSH server rejected the ${entry.name} channel`))
      return
    }
    if (type === SSH_MSG_CHANNEL_SUCCESS || type === SSH_MSG_CHANNEL_FAILURE) {
      entry.channel.handleRequestResult(payload)
      if (entry.kind === 'tcpip' || entry.stage !== 'requesting') {
        throw new SSHSessionError('protocol_error', 'Unexpected auxiliary channel request result')
      }
      if (type === SSH_MSG_CHANNEL_FAILURE) {
        const label = entry.kind === 'exec' ? 'exec' : `${entry.name} subsystem`
        this.failAuxiliary(entry, new SSHSessionError('channel_rejected', `SSH server rejected the ${label} request`))
        return
      }
      this.markAuxiliaryReady(entry)
      return
    }
    if (type === SSH_MSG_CHANNEL_DATA || type === SSH_MSG_CHANNEL_EXTENDED_DATA) {
      const output = type === SSH_MSG_CHANNEL_DATA
        ? entry.channel.handleChannelData(payload)
        : entry.channel.handleExtendedData(payload)
      try {
        if (type === SSH_MSG_CHANNEL_EXTENDED_DATA && entry.handlers.onExtendedData) {
          entry.handlers.onExtendedData(output)
        } else {
          entry.handlers.onData(output)
        }
      } catch (error) {
        this.failAuxiliary(entry, error)
        return
      }
      await this.adjustLocalWindow(entry.channel)
      return
    }
    if (type === SSH_MSG_CHANNEL_REQUEST) {
      await this.handleChannelRequest(entry.channel, payload, entry)
      return
    }
    if (type === SSH_MSG_CHANNEL_WINDOW_ADJUST) {
      entry.channel.handleWindowAdjust(payload)
      void this.drainAuxiliary(entry)
      return
    }
    if (type === SSH_MSG_CHANNEL_EOF) {
      entry.channel.handleEof(payload)
      entry.handlers.onEof?.()
      return
    }
    if (type === SSH_MSG_CHANNEL_CLOSE) {
      entry.channel.handleClose(payload)
      if (!entry.channel.hasSentClose()) {
        await this.sendEncrypted(entry.channel.buildClose()).catch(() => undefined)
      }
      this.removeAuxiliary(entry)
      this.notifyAuxiliaryClosed(entry)
      return
    }
    await this.sendUnimplemented(sequence)
  }

  notifyAuxiliaryClosed(entry: AuxiliaryEntry): void {
    if (entry.closeNotified) return
    entry.closeNotified = true
    entry.handlers.onExit?.(entry.exitCode, entry.exitSignal)
    entry.handlers.onClose?.()
  }

  markAuxiliaryReady(entry: AuxiliaryEntry): void {
    entry.stage = 'ready'
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
    const resolve = entry.openResolve
    entry.openResolve = null
    entry.openReject = null
    resolve?.()
  }

  /** Writes a subsystem packet, waiting for the remote window when it is full. */
  writeAuxiliary(entry: AuxiliaryEntry, data: Uint8Array): Promise<void> {
    if (entry.stage !== 'ready' || this.phase === 'closed') {
      return Promise.reject(new SSHSessionError('channel_rejected', 'The auxiliary channel is not ready'))
    }
    if (data.length === 0) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      entry.waiters.push({ resolve, reject })
      entry.queue.push(new Uint8Array(data))
      void this.drainAuxiliary(entry)
    })
  }

  async drainAuxiliary(entry: AuxiliaryEntry): Promise<void> {
    if (entry.flushing || entry.stage === 'closed' || this.phase === 'closed') return
    entry.flushing = true
    try {
      while (entry.queue.length > 0) {
        const first = entry.queue[0]
        const chunk = entry.channel.takeChannelDataChunk(first, entry.headOffset)
        if (!chunk) break
        await this.sendChannelData(entry.channel, chunk)
        entry.headOffset += chunk.bytesConsumed
        if (entry.headOffset === first.length) {
          entry.queue.shift()
          entry.headOffset = 0
        }
      }
    } catch (error) {
      this.failAuxiliary(entry, error)
      return
    } finally {
      entry.flushing = false
    }
    if (entry.queue.length === 0) this.resolveAuxiliaryWaiters(entry)
  }

  resolveAuxiliaryWaiters(entry: AuxiliaryEntry): void {
    const waiters = entry.waiters
    entry.waiters = []
    for (const waiter of waiters) waiter.resolve()
  }

  rejectAuxiliaryWaiters(entry: AuxiliaryEntry, error: unknown): void {
    const waiters = entry.waiters
    entry.waiters = []
    for (const waiter of waiters) waiter.reject(error)
  }

  async closeAuxiliary(entry: AuxiliaryEntry): Promise<void> {
    if (entry.stage === 'closed') return
    entry.stage = 'closed'
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
    try {
      if (entry.channel.isOpen() && !entry.channel.hasSentClose()) {
        await this.sendEncrypted(entry.channel.buildClose())
      }
    } catch {
      // The socket may already be gone; the session-level close reports it.
    }
    this.rejectAuxiliaryWaiters(entry, new SSHSessionError('channel_rejected', 'The auxiliary channel was closed'))
    entry.timer = setTimeout(() => this.removeAuxiliary(entry), 5_000)
  }

  failAuxiliary(entry: AuxiliaryEntry, error: unknown): void {
    const normalized = error instanceof SSHSessionError
      ? error
      : new SSHSessionError('protocol_error', error instanceof Error ? error.message : String(error), { cause: error })
    this.removeAuxiliary(entry)
    const reject = entry.openReject
    entry.openResolve = null
    entry.openReject = null
    reject?.(normalized)
    this.rejectAuxiliaryWaiters(entry, normalized)
    this.notifyAuxiliaryClosed(entry)
  }

  removeAuxiliary(entry: AuxiliaryEntry): void {
    entry.stage = 'closed'
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
    this.channels.delete(entry.localId)
  }

  failAuxiliaryChannels(error: Error): void {
    for (const entry of this.channels.values()) {
      if (entry.kind === 'shell') continue
      entry.openReject?.(error)
      entry.openResolve = null
      entry.openReject = null
      this.rejectAuxiliaryWaiters(entry, error)
      this.notifyAuxiliaryClosed(entry)
    }
    this.channels.clear()
  }
}
