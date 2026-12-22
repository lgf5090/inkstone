/** Channel requests, global requests and window control methods. */
import { SSH_MSG_CHANNEL_FAILURE, SSH_MSG_CHANNEL_OPEN_FAILURE, SSH_MSG_GLOBAL_REQUEST, SSH_MSG_REQUEST_FAILURE, SSH_MSG_UNIMPLEMENTED } from './types'
import { KEXInitBuilder } from './kex'
import { SSHChannel } from './channel'
import { readUint32 } from './utils'
import { SSHSessionError } from './errors'
import { LOCAL_WINDOW_THRESHOLD, DEFAULT_HANDSHAKE_TIMEOUT_MS, KEEPALIVE_INTERVAL_MS, REKEY_INTERVAL_MS, MAX_KEEPALIVE_PENDING, KEEPALIVE_NAME } from './ssh-session-support'
import type { AuxiliaryEntry } from './ssh-session-support'
import { SSHSessionChannel } from './ssh-session-channel'
export abstract class SSHSessionRequests extends SSHSessionChannel {

  async handleChannelRequest(channel: SSHChannel, payload: Uint8Array, entry?: AuxiliaryEntry): Promise<void> {
    const request = this.readString(payload, 5)
    const offset = request.next
    if (offset >= payload.length || payload[offset] > 1) {
      throw new SSHSessionError('protocol_error', 'Malformed channel request')
    }
    if (request.value === 'exit-status') {
      if (payload.length !== offset + 5) throw new SSHSessionError('protocol_error', 'Malformed exit status')
      const exitCode = readUint32(payload, offset + 1)
      if (entry) entry.exitCode = exitCode
      else this.exitCode = exitCode
    } else if (request.value === 'exit-signal') {
      const signal = this.readString(payload, offset + 1).value
      if (entry) entry.exitSignal = signal
      else this.exitSignal = signal
    }
    if (payload[offset]) {
      const reply = new Uint8Array(5)
      reply[0] = SSH_MSG_CHANNEL_FAILURE
      new DataView(reply.buffer).setUint32(1, channel.getRemoteChannelID())
      await this.sendEncrypted(reply)
    }
  }

  markReady(): void {
    if (this.phase === 'ready' || this.phase === 'closed') return
    if (this.phase !== 'shell' && !(this.phase === 'auth' && this.config.openShell === false)) return
    this.pendingChannelRequest = null
    this.phase = 'ready'
    this.sink.ready({
      kex: this.kexName ?? '',
      hostKeyAlgorithm: this.hostKeyAlgorithm ?? '',
      cipherC2S: this.cipherC2S,
      cipherS2C: this.cipherS2C,
      macC2S: this.macC2S,
      macS2C: this.macS2C,
      hostKeyFingerprint: this.hostKeyFingerprint,
      hostKeyType: this.hostKeyType,
    })
    this.sink.status(this.config.openShell === false ? 'tunnel_ready' : 'shell_ready', this.config.openShell === false ? 'SSH tunnel is ready' : 'Shell is ready')
    void this.flushInput().catch((error) => this.fail(error))
  }

  async sendUnimplemented(sequence: number): Promise<void> {
    const payload = new Uint8Array(5)
    payload[0] = SSH_MSG_UNIMPLEMENTED
    new DataView(payload.buffer).setUint32(1, sequence, false)
    if (this.encryptor) await this.sendEncrypted(payload)
    else await this.sendPlain(payload)
  }

  async rejectChannelOpen(payload: Uint8Array): Promise<void> {
    const sender = this.readUint32Field(payload, 1)
    const type = this.readString(payload, sender.next)
    const failure = new Uint8Array(17)
    failure[0] = SSH_MSG_CHANNEL_OPEN_FAILURE
    new DataView(failure.buffer).setUint32(1, sender.value, false)
    new DataView(failure.buffer).setUint32(5, 1, false)
    await this.sendEncrypted(failure)
    this.sink.status('channel_open_rejected', `SSH server requested unsupported channel type ${type.value}`)
  }

  readUint32Field(bytes: Uint8Array, offset: number): { value: number; next: number } {
    if (offset + 4 > bytes.length) throw new SSHSessionError('protocol_error', 'Malformed SSH channel open message')
    return { value: readUint32(bytes, offset), next: offset + 4 }
  }

  async handleGlobalRequest(payload: Uint8Array): Promise<void> {
    if (payload.length < 6) throw new SSHSessionError('protocol_error', 'Malformed global request')
    const nameLength = readUint32(payload, 1)
    if (5 + nameLength >= payload.length) throw new SSHSessionError('protocol_error', 'Malformed global request')
    try {
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(payload.subarray(5, 5 + nameLength))
    } catch {
      throw new SSHSessionError('protocol_error', 'Malformed global request name')
    }
    if (payload[5 + nameLength] > 1) throw new SSHSessionError('protocol_error', 'Malformed global request reply flag')
    const wantsReply = payload[5 + nameLength] === 1
    if (wantsReply && this.encryptor) await this.sendEncrypted(new Uint8Array([SSH_MSG_REQUEST_FAILURE]))
  }

  async startRekey(): Promise<void> {
    if (this.rekeyActive || this.phase === 'closed' || !this.encryptor) return
    this.rekeyActive = true
    this.ignoreNextKexPacket = false
    this.localKex = KEXInitBuilder.build()
    this.sink.status('rekey_started', 'Renewing SSH transport keys')
    this.rekeyTimer = setTimeout(() => this.fail(new SSHSessionError('kex_failed', 'SSH rekey did not complete in time')), DEFAULT_HANDSHAKE_TIMEOUT_MS)
    await this.sendEncrypted(this.localKex)
  }

  startKeepalive(): void {
    this.keepaliveTimer = setInterval(() => {
      if (this.phase === 'closed') return
      if (!this.rekeyActive && Date.now() - this.lastKexCompletedAt >= REKEY_INTERVAL_MS) {
        void this.startRekey().catch((error) => this.fail(error))
      }
      if (this.keepalivePending >= MAX_KEEPALIVE_PENDING) {
        this.fail(new SSHSessionError('keepalive_timeout', 'SSH keepalive timed out'))
        return
      }
      this.keepalivePending++
      const payload = new Uint8Array(1 + 4 + KEEPALIVE_NAME.length + 1)
      payload[0] = SSH_MSG_GLOBAL_REQUEST
      new DataView(payload.buffer).setUint32(1, KEEPALIVE_NAME.length, false)
      payload.set(KEEPALIVE_NAME, 5)
      payload[payload.length - 1] = 1
      void this.sendEncrypted(payload).catch((error) => this.fail(error))
    }, KEEPALIVE_INTERVAL_MS)
  }

  async flushInput(): Promise<void> {
    if (this.flushingInput || this.phase !== 'ready') return
    this.flushingInput = true
    try {
      while (this.inputQueue.length > 0 && this.phase === 'ready') {
        const first = this.inputQueue[0]
        const chunk = this.shellChannel.takeChannelDataChunk(first, this.queueHeadOffset)
        if (!chunk) return
        await this.sendChannelData(this.shellChannel, chunk)
        this.queueHeadOffset += chunk.bytesConsumed
        this.queuedBytes -= chunk.bytesConsumed
        if (this.queueHeadOffset === first.length) {
          this.inputQueue.shift()
          this.queueHeadOffset = 0
        }
      }
    } finally {
      this.flushingInput = false
    }
  }

  async adjustLocalWindow(channel: SSHChannel): Promise<void> {
    const amount = channel.takeLocalWindowAdjustment(LOCAL_WINDOW_THRESHOLD)
    if (amount !== null) await this.sendEncrypted(channel.buildWindowAdjust(amount))
  }
}
