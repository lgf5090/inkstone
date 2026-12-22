/** Session input/output, close and error handling methods. */
import type { WebsshEgressFailure } from '@shared/webssh/types'
import { toEgressFailure } from '../egress-error'
import { nextRegionCandidate, parseHostEgress, resolveEgressPlan } from '../egress'
import { rememberRegionFailure } from '../egress-memory'
import { WEBSSH_PRE_READY_OUTPUT_LIMIT, WEBSSH_RECORDING_MAX_BUFFER_BYTES } from '../constants'
import { readWebsshSettings } from '../settings'
import { WebsshSessionFailure, OUTPUT_ACK_TIMEOUT_MS, failureCode, failureMessage, isEgressFailure, isRetryableEgressCode } from './webssh-session-support'
import { WebsshSessionForward } from './webssh-session-forward'
export abstract class WebsshSessionIo extends WebsshSessionForward {

  async onOutput(data: Uint8Array): Promise<void> {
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

  async writeOutput(data: Uint8Array): Promise<void> {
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

  settleOutputAck(bytes: number | null): void {
    const pending = this.outputAckPending
    if (!pending) return
    if (bytes !== null && bytes !== pending.bytes) return
    this.outputAckPending = null
    clearTimeout(pending.timer)
    pending.resolve()
  }

  writeInput(text: string): void {
    if (!text) return
    try {
      this.session?.write(new TextEncoder().encode(text))
      this.bytesIn += new TextEncoder().encode(text).length
      this.armIdle()
    } catch (error) {
      this.sendFrame({ type: 'error', code: failureCode(error), message: failureMessage(error) })
    }
  }

  async onClosed(reason: string, error?: Error): Promise<void> {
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

  async fail(error: unknown): Promise<void> {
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

  describeEgressFailure(error: unknown): WebsshEgressFailure {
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
  async withRetryHint(failure: WebsshEgressFailure, code: string, error?: unknown): Promise<WebsshEgressFailure> {
    const retryable = isRetryableEgressCode(code, error)
    const retryRegion = retryable ? await this.regionRetryHint() : null
    return {
      ...failure,
      retryable,
      ...(retryRegion ? { retryRegion } : {}),
    }
  }

  async regionRetryHint(): Promise<string | null> {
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
  egressAuditFields(failure: WebsshEgressFailure): Record<string, string | number | boolean | null> {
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

  recordConnectError(error: unknown, failure?: WebsshEgressFailure): void {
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
}
