/** Packet reading, key exchange, and encryption enablement methods. */
import { SSH_MSG_CHANNEL_OPEN, SSH_MSG_DEBUG, SSH_MSG_DISCONNECT, SSH_MSG_EXT_INFO, SSH_MSG_GLOBAL_REQUEST, SSH_MSG_IGNORE, SSH_MSG_KEXINIT, SSH_MSG_KEX_ECDH_REPLY, SSH_MSG_NEWKEYS, SSH_MSG_REQUEST_FAILURE, SSH_MSG_REQUEST_SUCCESS, SSH_MSG_SERVICE_REQUEST, SSH_MSG_UNIMPLEMENTED, type SSHPacket } from './types'
import { isSSH2Identification } from './transport'
import { KEXInitBuilder, filterExtInfo, negotiate, parseKEXInit, parseServerSigAlgs } from './kex'
import { KEX_ALGORITHM_ECDH_NISTP256, getCipherSpec, getMacSpec, isCurve25519KEXAlgorithm } from './algorithms'
import { ECDHKeyExchange } from './kex-ecdh'
import { Curve25519KeyExchange } from './kex-curve25519'
import { KeyDerivation } from './keys'
import { SSHAESCTRCipher, SSHAESGCMCipher, SSHHMAC } from './crypto'
import { classifyHostKey } from './host-key'
import { encodeString, readUint32, toBufferSource } from './utils'
import { SSHSessionError } from './errors'
import { MAX_VERSION_BYTES, DEFAULT_HANDSHAKE_TIMEOUT_MS, HOST_CONFIRM_TIMEOUT_MS } from './ssh-session-support'
import { SSHSessionControl } from './ssh-session-control'
export abstract class SSHSessionKex extends SSHSessionControl {

  async readLoop(): Promise<void> {
    const reader = this.socket.readable.getReader()
    this.reader = reader
    try {
      while (this.phase !== 'closed') {
        const { value, done } = await reader.read()
        // A local close cancels the reader; its resolution must not be reported as a remote close.
        if (this.isClosed()) return
        if (done) {
          this.sink.status('remote_closed', 'The SSH server closed the connection')
          this.finish('remote_closed')
          return
        }
        if (value.length > 0) await this.consume(value)
      }
    } catch (error) {
      this.fail(error)
    } finally {
      if (this.reader === reader) this.reader = null
      try {
        reader.releaseLock()
      } catch {
        // Releasing twice is harmless; the loop is the only holder.
      }
    }
  }

  async consume(data: Uint8Array): Promise<void> {
    if (this.phase === 'version') {
      const merged = new Uint8Array(this.versionBuffer.length + data.length)
      merged.set(this.versionBuffer)
      merged.set(data, this.versionBuffer.length)
      if (merged.length > MAX_VERSION_BYTES) throw new SSHSessionError('version_rejected', 'SSH identification banner is too large')
      this.versionBuffer = merged
      let start = 0
      while (true) {
        const newline = this.versionBuffer.indexOf(0x0a, start)
        if (newline < 0) return
        const bytes = this.versionBuffer.subarray(start, newline + 1)
        start = newline + 1
        const line = this.decoder.decode(bytes).replace(/\r?\n$/, '')
        if (!line.startsWith('SSH-')) continue
        if (!isSSH2Identification(line)) {
          throw new SSHSessionError('version_rejected', 'The server does not support SSH 2.0')
        }
        this.transport.setRemoteVersion(line)
        const remaining = this.versionBuffer.subarray(start)
        this.versionBuffer = new Uint8Array()
        this.phase = 'kex'
        this.sink.status('version_ready', 'Version exchange complete; negotiating keys')
        await this.startKex()
        if (remaining.length > 0) {
          this.parser.feed(remaining)
          await this.processPackets()
        }
        return
      }
    }
    this.parser.feed(data)
    await this.processPackets()
  }

  async startKex(): Promise<void> {
    this.localKex = KEXInitBuilder.build()
    await this.sendPlain(this.localKex)
  }

  async processPackets(): Promise<void> {
    while (this.phase !== 'closed') {
      // NEWKEYS may enable inbound encryption while this same TCP chunk still contains
      // encrypted packets, so framing is recomputed on every iteration.
      const spec = this.decryptor ? getCipherSpec(this.cipherS2C) : null
      const macLength = this.decryptor && !spec?.aead ? getMacSpec(this.macS2C).length : 0
      const packet = await this.parser.nextPacket(
        spec?.blockSize ?? 8,
        this.decryptor ? (data, sequence, aad, commit) => this.decryptor!.decrypt(data, sequence, aad, commit) : (data) => data,
        Boolean(spec?.aead),
        macLength,
        this.verifier ? (data, mac, sequence) => this.verifier!.verify(data, sequence, mac) : undefined,
      )
      if (!packet) return
      await this.handlePacket(packet)
    }
  }

  async handlePacket(packet: SSHPacket): Promise<void> {
    const type = packet.payload[0]
    if (type === SSH_MSG_DISCONNECT) {
      this.validateDisconnect(packet.payload)
      this.sink.status('remote_closed', 'The SSH server closed the connection')
      this.finish('remote_closed')
      return
    }
    if (type === SSH_MSG_IGNORE) {
      const data = this.readBytes(packet.payload, 1)
      if (data.next !== packet.payload.length) throw new SSHSessionError('protocol_error', 'Malformed SSH ignore message')
      return
    }
    if (type === SSH_MSG_DEBUG) {
      this.validateDebug(packet.payload)
      return
    }
    if (type === SSH_MSG_UNIMPLEMENTED) {
      if (packet.payload.length !== 5) throw new SSHSessionError('protocol_error', 'Malformed SSH unimplemented message')
      return
    }
    if (type === SSH_MSG_EXT_INFO) {
      if (this.authRequestSent && !this.rekeyActive) throw new SSHSessionError('protocol_error', 'Unexpected SSH extension information after authentication started')
      this.serverSigAlgs = parseServerSigAlgs(packet.payload)
      return
    }
    if (this.phase === 'kex' || this.phase === 'host-confirm') {
      if (type === SSH_MSG_KEXINIT || type === SSH_MSG_KEX_ECDH_REPLY || type === SSH_MSG_NEWKEYS) {
        await this.handleKex(type, packet.payload)
        return
      }
      if (type === SSH_MSG_IGNORE || type === SSH_MSG_DEBUG) return
      throw new SSHSessionError('protocol_error', 'Unexpected SSH packet during initial key exchange')
    }
    if (this.rekeyActive && (type === SSH_MSG_KEXINIT || type === SSH_MSG_KEX_ECDH_REPLY || type === SSH_MSG_NEWKEYS)) {
      await this.handleKex(type, packet.payload)
      return
    }
    if (type === SSH_MSG_KEXINIT) {
      this.rekeyActive = true
      this.ignoreNextKexPacket = false
      this.rekeyTimer = setTimeout(() => this.fail(new SSHSessionError('kex_failed', 'SSH rekey did not complete in time')), DEFAULT_HANDSHAKE_TIMEOUT_MS)
      await this.handleKex(type, packet.payload)
      return
    }
    if (type === SSH_MSG_GLOBAL_REQUEST) {
      await this.handleGlobalRequest(packet.payload)
      return
    }
    if (type === SSH_MSG_REQUEST_SUCCESS || type === SSH_MSG_REQUEST_FAILURE) {
      this.keepalivePending = 0
      return
    }
    if (type === SSH_MSG_CHANNEL_OPEN) {
      if (this.phase !== 'ready') throw new SSHSessionError('protocol_error', 'Unexpected SSH channel open request')
      await this.rejectChannelOpen(packet.payload)
      return
    }
    if (this.phase === 'auth') await this.handleAuth(type, packet.payload)
    else if (this.phase === 'pty' || this.phase === 'shell' || this.phase === 'ready') {
      await this.handleChannel(type, packet.payload, packet.sequenceNumber ?? this.parser.getSeqNum())
    } else await this.sendUnimplemented(packet.sequenceNumber ?? this.parser.getSeqNum())
  }

  async handleKex(type: number, payload: Uint8Array): Promise<void> {
    // RFC 4253 section 7.1: when the server guesses `first_kex_packet_follows` and its first
    // choice is not what negotiation selected, the guessed packet must be discarded.
    if (this.ignoreNextKexPacket) {
      this.ignoreNextKexPacket = false
      return
    }
    if (type === SSH_MSG_KEXINIT) {
      this.rekeyActive = true
      this.remoteKex = payload
      const client = parseKEXInit(this.localKex!)
      const server = parseKEXInit(payload)
      this.kexName = negotiate(filterExtInfo(client.kexAlgorithms), filterExtInfo(server.kexAlgorithms), 'key exchange algorithm')
      this.hostKeyAlgorithm = negotiate(client.hostKeyAlgorithms, server.hostKeyAlgorithms, 'host key algorithm')
      this.ignoreNextKexPacket = server.firstKexPacketFollows
        && (filterExtInfo(server.kexAlgorithms)[0] !== this.kexName || server.hostKeyAlgorithms[0] !== this.hostKeyAlgorithm)
      this.cipherC2S = negotiate(client.encryptionC2S, server.encryptionC2S, 'client cipher')
      this.cipherS2C = negotiate(client.encryptionS2C, server.encryptionS2C, 'server cipher')
      // RFC 4253 negotiates MAC lists even when the chosen AEAD cipher does not use the result.
      const negotiatedMacC2S = negotiate(client.macC2S, server.macC2S, 'client MAC')
      const negotiatedMacS2C = negotiate(client.macS2C, server.macS2C, 'server MAC')
      this.macC2S = getCipherSpec(this.cipherC2S).aead ? 'none' : negotiatedMacC2S
      this.macS2C = getCipherSpec(this.cipherS2C).aead ? 'none' : negotiatedMacS2C
      if (negotiate(client.compressionC2S, server.compressionC2S, 'client compression') !== 'none'
        || negotiate(client.compressionS2C, server.compressionS2C, 'server compression') !== 'none') {
        throw new SSHSessionError('kex_failed', 'SSH compression is not supported')
      }
      await this.sendEcdhInit()
      return
    }
    if (type === SSH_MSG_KEX_ECDH_REPLY) {
      await this.handleEcdhReply(payload)
      return
    }
    if (type === SSH_MSG_NEWKEYS) {
      if (!this.keys || !this.encryptor) throw new SSHSessionError('kex_failed', 'Received NEWKEYS before completing key exchange')
      // The server's new keys apply only to subsequent inbound packets.
      await this.enableInboundEncryption()
      this.rekeyActive = false
      this.lastKexCompletedAt = Date.now()
      if (this.rekeyTimer) clearTimeout(this.rekeyTimer)
      this.rekeyTimer = null
      if (!this.authRequestSent) {
        this.phase = 'auth'
        this.sink.status('authenticating', 'Encrypted transport established; authenticating')
        await this.sendEncrypted(new Uint8Array([SSH_MSG_SERVICE_REQUEST, ...encodeString('ssh-userauth')]))
      } else {
        this.sink.status('rekey_complete', 'SSH transport keys renewed')
      }
    }
  }

  async sendEcdhInit(): Promise<void> {
    if (this.kexName && isCurve25519KEXAlgorithm(this.kexName)) {
      this.curvePair = await Curve25519KeyExchange.generateKeyPair()
      this.clientPublic = await Curve25519KeyExchange.exportRawPublicKey(this.curvePair)
      const init = Curve25519KeyExchange.buildInit(this.clientPublic)
      if (this.authRequestSent) await this.sendEncrypted(init)
      else await this.sendPlain(init)
      return
    }
    if (this.kexName === KEX_ALGORITHM_ECDH_NISTP256) {
      this.ecdhPair = await ECDHKeyExchange.generateKeyPair()
      this.clientPublic = await ECDHKeyExchange.exportRawPublicKey(this.ecdhPair)
      const init = ECDHKeyExchange.buildInit(this.clientPublic)
      if (this.authRequestSent) await this.sendEncrypted(init)
      else await this.sendPlain(init)
      return
    }
    throw new SSHSessionError('kex_failed', `Unsupported key exchange algorithm: ${this.kexName ?? 'none'}`)
  }

  async handleEcdhReply(payload: Uint8Array): Promise<void> {
    if (!this.kexName || !this.clientPublic || !this.localKex || !this.remoteKex) {
      throw new SSHSessionError('kex_failed', 'Unexpected key exchange reply')
    }
    const { hostKey, serverRawPublicKey, signature } = ECDHKeyExchange.parseReply(payload)
    let sharedSecret: Uint8Array
    let hash: Uint8Array
    if (isCurve25519KEXAlgorithm(this.kexName)) {
      if (!this.curvePair) throw new SSHSessionError('kex_failed', 'Missing Curve25519 key')
      sharedSecret = await Curve25519KeyExchange.computeSharedSecret(this.curvePair.privateKey, serverRawPublicKey)
      hash = await Curve25519KeyExchange.computeExchangeHash(
        this.transport.getLocalVersion(),
        this.transport.getRemoteVersion(),
        this.localKex,
        this.remoteKex,
        hostKey,
        this.clientPublic,
        serverRawPublicKey,
        sharedSecret,
      )
    } else {
      if (!this.ecdhPair) throw new SSHSessionError('kex_failed', 'Missing ECDH key')
      sharedSecret = await ECDHKeyExchange.computeSharedSecret(this.ecdhPair.privateKey, serverRawPublicKey)
      hash = await ECDHKeyExchange.computeExchangeHash(
        this.transport.getLocalVersion(),
        this.transport.getRemoteVersion(),
        this.localKex,
        this.remoteKex,
        hostKey,
        this.clientPublic,
        serverRawPublicKey,
        sharedSecret,
      )
    }
    const keyTypeLength = readUint32(hostKey, 0)
    if (keyTypeLength > 128 || keyTypeLength + 4 > hostKey.length) throw new SSHSessionError('kex_failed', 'Malformed SSH host key')
    this.hostKeyType = this.decoder.decode(hostKey.subarray(4, 4 + keyTypeLength))
    if (!this.isHostKeyAlgorithmCompatible(this.hostKeyAlgorithm, this.hostKeyType)) {
      throw new SSHSessionError('host_signature_invalid', `Server used ${this.hostKeyType}, but negotiated ${this.hostKeyAlgorithm ?? 'no host key algorithm'}`)
    }
    const fingerprint = `SHA256:${this.base64(new Uint8Array(await crypto.subtle.digest('SHA-256', toBufferSource(hostKey))))}`
    if (!await this.verifyHostSignature(hostKey, signature, hash)) {
      throw new SSHSessionError('host_signature_invalid', 'SSH host key signature verification failed')
    }
    const trust = classifyHostKey(this.config.expectedFingerprint, fingerprint)
    if (trust === 'trusted') {
      this.sink.status('host_key_verified', `Host key verified (${this.hostKeyType})`)
    } else if (!await this.confirmHostKey(fingerprint, trust === 'changed' ? this.config.expectedFingerprint : undefined)) {
      throw new SSHSessionError(
        trust === 'changed' ? 'host_key_changed' : 'host_key_rejected',
        trust === 'changed' ? 'The host key changed and the new fingerprint was not accepted' : 'The host key was not accepted',
      )
    }
    this.hostKeyFingerprint = fingerprint

    this.sessionId ??= hash
    const c2s = getCipherSpec(this.cipherC2S)
    const s2c = getCipherSpec(this.cipherS2C)
    this.keys = await KeyDerivation.deriveKeys(
      sharedSecret,
      hash,
      this.sessionId,
      c2s.ivLength,
      s2c.ivLength,
      getMacSpec(this.macC2S).keyLength,
      getMacSpec(this.macS2C).keyLength,
      c2s.keyLength,
      s2c.keyLength,
    )
    // Each direction switches independently at its NEWKEYS boundary. Sending ours now also
    // works with servers that wait before sending their NEWKEYS.
    const newKeys = new Uint8Array([SSH_MSG_NEWKEYS])
    if (this.authRequestSent) await this.sendEncrypted(newKeys)
    else await this.sendPlain(newKeys)
    await this.enableOutboundEncryption()
    this.sendSequence = 0
  }

  async confirmHostKey(fingerprint: string, expectedFingerprint?: string): Promise<boolean> {
    this.phase = 'host-confirm'
    this.sink.status('host_key_confirmation', 'Confirm this host key before credentials are sent')
    const decision = Promise.resolve()
      .then(() => this.sink.hostKey({
        fingerprint,
        keyType: this.hostKeyType,
        trust: expectedFingerprint ? 'changed' : 'first-seen',
        expectedFingerprint,
      }))
      .catch(() => false)
    let timeout: ReturnType<typeof setTimeout> | null = null
    const bounded = new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), HOST_CONFIRM_TIMEOUT_MS)
    })
    const accepted = await Promise.race([decision, bounded])
    if (timeout) clearTimeout(timeout)
    if (accepted && !this.isClosed()) this.phase = 'kex'
    return accepted && !this.isClosed()
  }

  isClosed(): boolean {
    return this.phase === 'closed'
  }

  async verifyHostSignature(hostKey: Uint8Array, signature: Uint8Array, hash: Uint8Array): Promise<boolean> {
    let offset = 0
    const keyType = this.readString(hostKey, offset)
    offset = keyType.next
    let sigOffset = 0
    const signatureType = this.readString(signature, sigOffset)
    sigOffset = signatureType.next
    const signatureField = this.readBytes(signature, sigOffset)
    if (signatureField.next !== signature.length) throw new SSHSessionError('host_signature_invalid', 'Malformed SSH host signature')
    const rawSignature = signatureField.value
    if (keyType.value === 'ssh-ed25519') {
      if (this.hostKeyAlgorithm !== 'ssh-ed25519' || signatureType.value !== 'ssh-ed25519') {
        throw new SSHSessionError('host_signature_invalid', 'Ed25519 host key or signature does not match the negotiated algorithm')
      }
      const keyField = this.readBytes(hostKey, offset)
      if (keyField.next !== hostKey.length || keyField.value.length !== 32 || rawSignature.length !== 64) {
        throw new SSHSessionError('host_signature_invalid', 'Malformed Ed25519 host key or signature')
      }
      const key = await crypto.subtle.importKey('raw', toBufferSource(keyField.value), { name: 'Ed25519' }, false, ['verify'])
      return crypto.subtle.verify('Ed25519', key, toBufferSource(rawSignature), toBufferSource(hash))
    }
    if (keyType.value.startsWith('ecdsa-sha2-nistp')) {
      if (this.hostKeyAlgorithm !== keyType.value || signatureType.value !== keyType.value) {
        throw new SSHSessionError('host_signature_invalid', 'ECDSA host key or signature does not match the negotiated algorithm')
      }
      const curveName = this.readString(hostKey, offset)
      offset = curveName.next
      const keyField = this.readBytes(hostKey, offset)
      if (keyField.next !== hostKey.length) throw new SSHSessionError('host_signature_invalid', 'Malformed ECDSA host key')
      const curve = keyType.value.endsWith('256') ? 'P-256' : keyType.value.endsWith('384') ? 'P-384' : 'P-521'
      if (curveName.value !== keyType.value.replace('ecdsa-sha2-', '')) {
        throw new SSHSessionError('host_signature_invalid', 'ECDSA curve name does not match the host key type')
      }
      const digest = curve === 'P-256' ? 'SHA-256' : curve === 'P-384' ? 'SHA-384' : 'SHA-512'
      const coordinateBytes = curve === 'P-256' ? 32 : curve === 'P-384' ? 48 : 66
      const key = await crypto.subtle.importKey('raw', toBufferSource(keyField.value), { name: 'ECDSA', namedCurve: curve }, false, ['verify'])
      return crypto.subtle.verify({ name: 'ECDSA', hash: digest }, key, toBufferSource(this.sshEcdsaToRaw(rawSignature, coordinateBytes)), toBufferSource(hash))
    }
    if (keyType.value === 'ssh-rsa') {
      if (signatureType.value !== 'rsa-sha2-256' && signatureType.value !== 'rsa-sha2-512') {
        throw new SSHSessionError('host_signature_invalid', `Unsupported RSA host signature type: ${signatureType.value}`)
      }
      if (signatureType.value !== this.hostKeyAlgorithm) {
        throw new SSHSessionError('host_signature_invalid', `RSA signature ${signatureType.value} does not match negotiated ${this.hostKeyAlgorithm}`)
      }
      const exponent = this.readBytes(hostKey, offset)
      offset = exponent.next
      const modulusField = this.readBytes(hostKey, offset)
      if (modulusField.next !== hostKey.length || exponent.value.length === 0 || modulusField.value.length === 0) {
        throw new SSHSessionError('host_signature_invalid', 'Malformed RSA host key')
      }
      const digest = signatureType.value === 'rsa-sha2-512' ? 'SHA-512' : 'SHA-256'
      const key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'RSA', e: this.base64UrlUnsigned(exponent.value), n: this.base64UrlUnsigned(modulusField.value), ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: digest },
        false,
        ['verify'],
      )
      return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, toBufferSource(rawSignature), toBufferSource(hash))
    }
    throw new SSHSessionError('host_signature_invalid', `Unsupported host key type: ${keyType.value}`)
  }

  async enableOutboundEncryption(): Promise<void> {
    if (!this.keys) throw new SSHSessionError('kex_failed', 'Session keys are not available')
    const c2s = getCipherSpec(this.cipherC2S)
    this.encryptor = c2s.mode === 'gcm'
      ? new SSHAESGCMCipher(this.keys.encKeyClientToServer.subarray(0, c2s.keyLength), this.keys.ivClientToServer)
      : new SSHAESCTRCipher(this.keys.encKeyClientToServer.subarray(0, c2s.keyLength), this.keys.ivClientToServer)
    await this.encryptor.init()
    if (!c2s.aead) {
      this.signer = new SSHHMAC(this.macC2S, this.keys.integrityKeyC2S)
      await this.signer.init()
    }
  }

  async enableInboundEncryption(): Promise<void> {
    if (!this.keys) throw new SSHSessionError('kex_failed', 'Session keys are not available')
    const s2c = getCipherSpec(this.cipherS2C)
    this.decryptor = s2c.mode === 'gcm'
      ? new SSHAESGCMCipher(this.keys.encKeyServerToClient.subarray(0, s2c.keyLength), this.keys.ivServerToClient)
      : new SSHAESCTRCipher(this.keys.encKeyServerToClient.subarray(0, s2c.keyLength), this.keys.ivServerToClient)
    await this.decryptor.init()
    this.parser.resetSequenceNumber()
    if (!s2c.aead) {
      this.verifier = new SSHHMAC(this.macS2C, this.keys.integrityKeyS2C)
      await this.verifier.init()
    }
  }
}
