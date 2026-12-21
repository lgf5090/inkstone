
import { describeError } from '../egress-error'
import { SSHSessionError } from '../ssh/errors'
import type { SSHConnectionConfig } from '../ssh/types'
import { SFTPStatusError } from '../sftp/client'
import { SFTP_STATUS } from '../sftp/types'
import { SftpOperationError } from '../sftp/operations'
import { SftpPathError } from '../sftp/paths'
import { WebsshConnectionError } from '../connection'

export class WebsshSessionFailure extends Error {
  constructor(readonly code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'WebsshSessionFailure'
  }
}

export interface HostRow {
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

export interface HostKeyDecisionPending {
  fingerprint: string
  resolve: (accepted: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

export interface AuthChallengePending {
  promptCount: number
  resolve: (responses: string[]) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface OutputAckPending {
  bytes: number
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface RuntimeConfig {
  config: SSHConnectionConfig
  initialCommand: string
  credentialId: string
  keyId: string
}

export interface ForwardGrantRow {
  token: string
  host: string
  port: number
  createdAt: number
  expiresAt: number
  requests: number
}

export const HANDSHAKE_TIMEOUT_MS = 20_000

export const AUTH_CHALLENGE_TIMEOUT_MS = 60_000

export const AUTH_CHALLENGE_MAX_RESPONSE_LENGTH = 4096

export const OUTPUT_ACK_TIMEOUT_MS = 60_000

export const TERM_PATTERN = /^[A-Za-z0-9._+-]{1,64}$/

export const MONITOR_CACHE_MS = 3_000

export const MONITOR_EXEC_TIMEOUT_MS = 15_000

export const MONITOR_OUTPUT_LIMIT = 512 * 1024

export function failureCode(error: unknown): string {
  if (error instanceof SSHSessionError) return error.code
  if (error instanceof WebsshConnectionError) return error.code
  if (error instanceof WebsshSessionFailure) return error.code
  return 'internal'
}

export function failureMessage(error: unknown): string {
  return describeError(error).message
}

export const EGRESS_FAILURE_CODES = new Set([
  'connection_timeout',
  'socket_error',
  'version_rejected',
  'kex_failed',
  'host_key_changed',
  'host_key_rejected',
  'host_signature_invalid',
  'auth_failed',
])

export function isEgressFailure(code: string): boolean {
  return code === 'connect_failed' || code === 'dns_failed' || code === 'host_invalid'
    || code === 'port_blocked' || code === 'host_blocked' || code === 'no_public_address'
    || code === 'proxy_blocked' || code === 'proxy_auth_failed' || code === 'proxy_rejected'
    || code === 'proxy_protocol_error' || code === 'proxy_timeout' || code === 'jump_failed'
    || EGRESS_FAILURE_CODES.has(code)
}

export const NON_RETRYABLE_EGRESS_CODES = new Set([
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

export function isRetryableEgressCode(code: string, error?: unknown): boolean {
  if (error instanceof WebsshConnectionError) return error.retryable
  return !NON_RETRYABLE_EGRESS_CODES.has(code)
}

export function auditPath(value: string, limit = 1024): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 3)}...`
}

export function sftpJson(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export function sftpJsonError(status: number, code: string, message: string): Response {
  return sftpJson({ error: { code, message } }, status)
}

export function sftpErrorResponse(error: unknown): Response {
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

