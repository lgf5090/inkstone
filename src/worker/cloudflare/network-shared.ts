import { ApiError } from '../lib/errors'

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/
export const POOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
export const LOAD_BALANCER_NAME = /^[A-Za-z0-9._-]{1,64}$/
export const SNIPPET_NAME = /^[A-Za-z0-9_-]{1,32}$/
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function networkAccountPath(cfAccountId: string, rest: string): string {
  if (!ACCOUNT_ID.test(cfAccountId)) throw ApiError.badRequest('Invalid account id')
  return `/accounts/${encodeURIComponent(cfAccountId)}/${rest}`
}

export function networkZonePath(zoneId: string, rest: string): string {
  if (!ACCOUNT_ID.test(zoneId)) throw ApiError.badRequest('Invalid zone id')
  return `/zones/${encodeURIComponent(zoneId)}/${rest}`
}

export function requiredText(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim()) throw ApiError.badRequest(`${label} is required`)
  const text = value.trim()
  if (text.length > max) throw ApiError.badRequest(`${label} is too long`)
  return text
}

export function wholeNumber(value: unknown, label: string, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw ApiError.badRequest(`${label} must be a whole number between ${min} and ${max}`)
  }
  return number
}
