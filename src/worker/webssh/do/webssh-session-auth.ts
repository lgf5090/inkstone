
import { rememberRegionSuccess } from '../egress-memory'
import { SSHSessionError } from '../ssh/errors'
import type { SSHHostKeyInfo, SSHReadyInfo } from '../ssh/types'
import { WEBSSH_MAX_INITIAL_COMMAND_LENGTH } from '../constants'
import { WebsshSessionRecorder } from '../recording/recorder'
import { isWebsshAutoTrustFirst, isWebsshRecordingEnabled } from '../settings'
import { WebsshHostKeysStore } from '../host-keys'
import { AUTH_CHALLENGE_TIMEOUT_MS, failureMessage } from './webssh-session-support'
import { WebsshSessionConnection } from './webssh-session-connection'
export abstract class WebsshSessionAuth extends WebsshSessionConnection {

  requestRecording(): void {
    if (this.recordingRequested || this.recordingStartPromise) return
    this.recordingRequested = true
    this.recordingStartPromise = this.startRecording(this.terminalType).finally(() => {
      this.recordingStartPromise = null
    })
  }

  async startRecording(term: string): Promise<void> {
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

  async onHostKey(info: SSHHostKeyInfo, hostId = this.hostId): Promise<boolean> {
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

  confirmFirstSeenHostKey(info: SSHHostKeyInfo): Promise<boolean> {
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

  settleHostKeyDecision(accepted: boolean): void {
    const pending = this.hostKeyPending
    if (!pending) return
    this.hostKeyPending = null
    clearTimeout(pending.timer)
    pending.resolve(accepted)
  }

  confirmAuthChallenge(challenge: {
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

  settleAuthChallenge(responses: string[] | null): void {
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

  async onReady(info: SSHReadyInfo): Promise<void> {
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

  emitReady(): void {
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

  async markCredentialUsed(now: number): Promise<void> {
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
}
