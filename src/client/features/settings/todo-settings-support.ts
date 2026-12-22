

import { translateApiError } from '../../lib/i18n'
import { ApiError } from '../../lib/api'

export const DEFAULT_DIGEST_TIME = '09:00'
/** `HH:MM`, 24h — the wall clock a `daily` automation carries. */
export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/

/** What a failed read or write says to the reader: the code the server named when it has one. */
export function describeError(cause: unknown): string {
  if (cause instanceof ApiError) return translateApiError(cause.code, cause.message)
  return cause instanceof Error ? cause.message : String(cause)
}
