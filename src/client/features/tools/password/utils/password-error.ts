import { t, type MessageKey } from '../../../../lib/i18n'
import { PasswordApiError } from '../api'

const CODE_KEYS: Record<string, MessageKey> = {
  conflict: 'tools.password.error.conflict',
  not_found: 'tools.password.error.not_found',
  bad_request: 'tools.password.error.bad_request',
  payload_too_large: 'tools.password.error.too_large',
  too_many_attempts: 'tools.password.error.too_many',
  forbidden: 'tools.password.error.forbidden',
  unauthenticated: 'tools.password.error.unauthenticated',
  reauth_required: 'tools.password.error.reauth_required',
  storage_unavailable: 'tools.password.error.storage_unavailable',
  vault_version_conflict: 'tools.password.error.vault_version_conflict',
}

/**
 * Maps the API's stable error code to a localised sentence. Server messages are English and were
 * leaking straight into toasts; unknown codes fall back to a generic localised message instead.
 */
export function passwordErrorMessage(
  error: unknown,
  fallbackKey: MessageKey = 'tools.password.error.request_failed',
): string {
  const mapped = error instanceof PasswordApiError && error.code ? CODE_KEYS[error.code] : undefined
  return t(mapped ?? fallbackKey)
}