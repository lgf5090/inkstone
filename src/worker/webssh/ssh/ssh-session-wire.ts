
import { SSHPacketBuilder, nextSequenceNumber } from './packet'
import { getCipherSpec } from './algorithms'
import { SSHChannel, type ChannelDataChunk } from './channel'
import { readUint32 } from './utils'
import { SSHSessionError } from './errors'
import { SSHSessionRequests } from './ssh-session-requests'
export abstract class SSHSessionWire extends SSHSessionRequests {

  async sendPlain(payload: Uint8Array): Promise<void> {
    await this.serialSend(async () => {
      const packet = await SSHPacketBuilder.build(payload, 8, null, this.sendSequence)
      this.sendSequence = nextSequenceNumber(this.sendSequence)
      await this.writePacket(packet)
    })
  }

  async sendEncrypted(payload: Uint8Array): Promise<void> {
    await this.serialSend(async () => {
      if (!this.encryptor) throw new SSHSessionError('protocol_error', 'SSH encryption is not initialized')
      const spec = getCipherSpec(this.cipherC2S)
      const packet = await SSHPacketBuilder.build(
        payload,
        spec.blockSize,
        (data, sequence, aad) => this.encryptor!.encrypt(data, sequence, aad),
        this.sendSequence,
        spec.aead,
        this.signer ? (data, sequence) => this.signer!.sign(data, sequence) : undefined,
      )
      this.sendSequence = nextSequenceNumber(this.sendSequence)
      await this.writePacket(packet)
    })
  }

  async sendChannelData(channel: SSHChannel, chunk: ChannelDataChunk): Promise<void> {
    await this.serialSend(async () => {
      if (!this.encryptor) throw new SSHSessionError('protocol_error', 'SSH encryption is not initialized')
      const spec = getCipherSpec(this.cipherC2S)
      const packet = await SSHPacketBuilder.buildWithPayloadWriter(
        chunk.payloadLength,
        (target, offset) => channel.writeChannelDataPayload(target, offset, chunk.source, chunk.sourceOffset, chunk.bytesConsumed),
        spec.blockSize,
        (data, sequence, aad) => this.encryptor!.encrypt(data, sequence, aad),
        this.sendSequence,
        spec.aead,
        this.signer ? (data, sequence) => this.signer!.sign(data, sequence) : undefined,
      )
      this.sendSequence = nextSequenceNumber(this.sendSequence)
      await this.writePacket(packet)
    })
  }

  async serialSend(operation: () => Promise<void>): Promise<void> {
    const next = this.sendChain.then(operation)
    this.sendChain = next.catch(() => undefined)
    await next
  }

  async writePacket(data: Uint8Array): Promise<void> {
    const writer = this.writer ?? this.socket.writable.getWriter()
    this.writer = writer
    await writer.write(data)
  }

  readBytes(bytes: Uint8Array, offset: number): { value: Uint8Array; next: number } {
    if (offset + 4 > bytes.length) throw new SSHSessionError('protocol_error', 'Malformed SSH key data')
    const length = readUint32(bytes, offset)
    if (length > bytes.length - offset - 4) throw new SSHSessionError('protocol_error', 'Malformed SSH key data')
    return { value: bytes.subarray(offset + 4, offset + 4 + length), next: offset + 4 + length }
  }

  readString(bytes: Uint8Array, offset: number): { value: string; next: number } {
    const field = this.readBytes(bytes, offset)
    try {
      return { value: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(field.value), next: field.next }
    } catch {
      throw new SSHSessionError('protocol_error', 'Malformed SSH text field')
    }
  }

  sshEcdsaToRaw(signature: Uint8Array, coordinateBytes: number): Uint8Array {
    const rField = this.readBytes(signature, 0)
    const sField = this.readBytes(signature, rField.next)
    if (sField.next !== signature.length) throw new SSHSessionError('host_signature_invalid', 'Malformed ECDSA signature trailing data')
    const trim = (value: Uint8Array): Uint8Array => {
      if (value.length === 0 || (value[0] & 0x80) !== 0) throw new SSHSessionError('host_signature_invalid', 'ECDSA signature integers must be positive')
      if (value.length > 1 && value[0] === 0 && (value[1] & 0x80) === 0) throw new SSHSessionError('host_signature_invalid', 'ECDSA signature integer is not minimally encoded')
      const normalized = value.length > 1 && value[0] === 0 ? value.subarray(1) : value
      if (normalized.every((byte) => byte === 0)) throw new SSHSessionError('host_signature_invalid', 'ECDSA signature integers must be non-zero')
      return normalized
    }
    const r = trim(rField.value)
    const s = trim(sField.value)
    if (r.length > coordinateBytes || s.length > coordinateBytes) throw new SSHSessionError('host_signature_invalid', 'Invalid ECDSA signature')
    const result = new Uint8Array(coordinateBytes * 2)
    result.set(r, coordinateBytes - r.length)
    result.set(s, coordinateBytes * 2 - s.length)
    return result
  }

  base64(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/=+$/, '')
  }

  base64UrlUnsigned(bytes: Uint8Array): string {
    let start = 0
    while (start < bytes.length - 1 && bytes[start] === 0) start++
    return this.base64(bytes.subarray(start)).replace(/\+/g, '-').replace(/\//g, '_')
  }

  validateDisconnect(payload: Uint8Array): void {
    if (payload.length < 13) throw new SSHSessionError('protocol_error', 'Malformed SSH disconnect message')
    let offset = 5
    offset = this.readBytes(payload, offset).next
    offset = this.readBytes(payload, offset).next
    if (offset !== payload.length) throw new SSHSessionError('protocol_error', 'Malformed SSH disconnect message')
  }

  validateDebug(payload: Uint8Array): void {
    if (payload.length < 10 || payload[1] > 1) throw new SSHSessionError('protocol_error', 'Malformed SSH debug message')
    let offset = 2
    offset = this.readBytes(payload, offset).next
    offset = this.readBytes(payload, offset).next
    if (offset !== payload.length) throw new SSHSessionError('protocol_error', 'Malformed SSH debug message')
  }

  validateAuthFailure(payload: Uint8Array): { methods: string[]; partialSuccess: boolean } {
    if (payload.length < 6) throw new SSHSessionError('auth_failed', 'Malformed SSH authentication failure')
    const methodsLength = readUint32(payload, 1)
    if (methodsLength > payload.length - 6 || methodsLength + 6 !== payload.length) {
      throw new SSHSessionError('auth_failed', 'Malformed SSH authentication failure')
    }
    const partialSuccess = payload[payload.length - 1]
    if (partialSuccess > 1) throw new SSHSessionError('auth_failed', 'Malformed SSH authentication partial-success flag')
    let methods: string
    try {
      methods = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(payload.subarray(5, 5 + methodsLength))
    } catch {
      throw new SSHSessionError('auth_failed', 'Malformed SSH authentication methods')
    }
    if (methods && methods.split(',').some((method) => method.length === 0 || !/^[A-Za-z0-9@._+-]+$/.test(method))) {
      throw new SSHSessionError('auth_failed', 'Malformed SSH authentication methods')
    }
    return { methods: methods ? methods.split(',') : [], partialSuccess: partialSuccess === 1 }
  }

  isHostKeyAlgorithmCompatible(negotiated: string | null, keyType: string): boolean {
    if (!negotiated) return false
    if (negotiated === keyType) return true
    return keyType === 'ssh-rsa' && (negotiated === 'rsa-sha2-256' || negotiated === 'rsa-sha2-512')
  }

  finish(reason: string): void {
    if (this.closedReported) return
    this.closedReported = true
    this.sink.exit({ exitCode: this.exitCode, signal: this.exitSignal })
    this.close()
    this.sink.closed(reason)
  }

  fail(error: unknown): void {
    if (this.closedReported) return
    this.closedReported = true
    const normalized = error instanceof SSHSessionError
      ? error
      : new SSHSessionError('socket_error', error instanceof Error ? error.message : String(error), { cause: error })
    this.close()
    this.sink.closed('error', normalized)
  }
}
