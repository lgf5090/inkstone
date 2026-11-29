import { ApiError } from '../lib/errors'

export function resolveMemoTimeZone(value: string | undefined): string {
  if (!value) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0)
    return value
  } catch {
    throw ApiError.badRequest('Invalid IANA time zone')
  }
}
