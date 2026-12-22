import type { NavBootstrap } from '@shared/nav/model'
import { ApiError } from '../../lib/api'

export const MAX_OFFLINE_QUEUE = 500

export type OfflineMutation =
  | { kind: 'create'; body: Record<string, unknown>; attempts: number; lastError?: string; createdAt: number; nextAttemptAt?: number }
  | { kind: 'update'; id: string; body: Record<string, unknown>; attempts: number; lastError?: string; createdAt: number; nextAttemptAt?: number }
  | { kind: 'delete'; id: string; attempts: number; lastError?: string; createdAt: number; nextAttemptAt?: number }

export type OfflineMutationInput =
  | { kind: 'create'; body: Record<string, unknown> }
  | { kind: 'update'; id: string; body: Record<string, unknown> }
  | { kind: 'delete'; id: string }

export function queueEntry(input: OfflineMutationInput): OfflineMutation {
  return { ...input, attempts: 0, createdAt: Date.now() }
}

function cacheKey(userId: string): string {
  return `inkstone.nav.offline.${userId}`
}

function queueKey(userId: string): string {
  return `inkstone.nav.offlineQueue.${userId}`
}

function readJson(key: string): unknown {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) as unknown : null
  } catch (error) {
    console.warn('[inkstone] Navigation offline data could not be read:', error)
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    console.warn('[inkstone] Navigation offline data could not be written:', error)
  }
}

export function readOfflineCache(userId: string): NavBootstrap | null {
  const value = readJson(cacheKey(userId))
  if (!value || typeof value !== 'object') return null
  const data = value as Partial<NavBootstrap>
  if (!Array.isArray(data.categories) || !Array.isArray(data.links) || !data.settings || !data.counts) return null
  return data as NavBootstrap
}

export function writeOfflineCache(userId: string, data: NavBootstrap): void {
  writeJson(cacheKey(userId), data)
}

export function clearOfflineCache(userId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(cacheKey(userId))
  } catch (error) {
    console.warn('[inkstone] Navigation offline cache could not be cleared:', error)
  }
}

export function readOfflineQueue(userId: string): OfflineMutation[] {
  const value = readJson(queueKey(userId))
  if (!Array.isArray(value)) return []
  const now = Date.now()
  return value
    .filter((entry): entry is OfflineMutation => Boolean(entry && typeof entry === 'object' && 'kind' in entry))
    .slice(-MAX_OFFLINE_QUEUE)
    .map((entry) => ({
      ...entry,
      attempts: typeof entry.attempts === 'number' && entry.attempts >= 0 ? entry.attempts : 0,
      createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : now,
    }))
}

export function writeOfflineQueue(userId: string, queue: OfflineMutation[]): void {
  writeJson(queueKey(userId), queue.slice(-MAX_OFFLINE_QUEUE))
}

export function isOfflineFailure(error: unknown): boolean {
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || error instanceof TypeError
}

export function isRetryableOfflineError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  if (error instanceof ApiError) return error.status === 429 || error.status >= 500
  return typeof navigator !== 'undefined' && navigator.onLine === false
}
