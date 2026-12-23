import { DISCOVER_CACHE_TTL_MS } from '@shared/development/github/limits'
import type { GithubDiscoverItem, GithubDiscoverQuery, GithubDiscoverResult } from '@shared/development/github/types'
import type { GithubDiscoverIdentity } from './discover-query'

export const MAX_CACHE_ENTRIES = 24
export const MAX_RESULT_CACHE_BYTES = 4 * 1024 * 1024
export const MAX_VERIFY_PER_REQUEST = 45

export interface QualifiedPool {
  items: GithubDiscoverItem[]
  nextPage: number
  exhausted: boolean
  verifyBudget: number
  checked: number
  failed: number
  scanned: number
  total: number
  incomplete: boolean
  expiresAt: number
}

interface CachedResult {
  value: GithubDiscoverResult
  bytes: number
  expiresAt: number
}

const resultCache = new Map<string, CachedResult>()
const poolCache = new Map<string, QualifiedPool>()
const resultInflight = new Map<string, Promise<GithubDiscoverResult>>()
const poolInflight = new Map<string, Promise<QualifiedPool>>()

export function cacheKey(
  query: GithubDiscoverQuery,
  token: string | null,
  trackedSignature: string,
  identity: GithubDiscoverIdentity,
): string {
  return JSON.stringify([
    'discover',
    query.chart,
    query.platform,
    query.topic,
    query.category,
    query.query,
    query.language,
    query.updated,
    query.tracked,
    query.installerOnly,
    query.updateStatus,
    query.sort,
    query.order,
    Boolean(token),
    identity.userId,
    identity.accountId,
    identity.accountUpdatedAt,
    trackedSignature,
  ])
}

function readCache(key: string): GithubDiscoverResult | null {
  const entry = resultCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    resultCache.delete(key)
    return null
  }
  return entry.value
}

function cacheBytes(value: GithubDiscoverResult): number {
  return JSON.stringify(value).length * 2
}

export function writeCache(key: string, value: GithubDiscoverResult): void {
  resultCache.delete(key)
  resultCache.set(key, { value, bytes: cacheBytes(value), expiresAt: Date.now() + DISCOVER_CACHE_TTL_MS })
  while (resultCache.size > MAX_CACHE_ENTRIES) {
    const oldest = resultCache.keys().next().value
    if (oldest === undefined) break
    resultCache.delete(oldest)
  }
  let total = 0
  for (const entry of resultCache.values()) total += entry.bytes
  while (total > MAX_RESULT_CACHE_BYTES && resultCache.size > 1) {
    const oldest = resultCache.keys().next().value
    if (oldest === undefined) break
    const entry = resultCache.get(oldest)
    resultCache.delete(oldest)
    total -= entry?.bytes ?? 0
  }
}

export function cachedResult(key: string, load: () => Promise<GithubDiscoverResult>): Promise<GithubDiscoverResult> {
  const cached = readCache(key)
  if (cached) return Promise.resolve(cached)
  const pending = resultInflight.get(key)
  if (pending) return pending
  const next = load().finally(() => {
    if (resultInflight.get(key) === next) resultInflight.delete(key)
  })
  resultInflight.set(key, next)
  return next
}

export function createPool(): QualifiedPool {
  return {
    items: [],
    nextPage: 1,
    exhausted: false,
    verifyBudget: MAX_VERIFY_PER_REQUEST,
    checked: 0,
    failed: 0,
    scanned: 0,
    total: 0,
    incomplete: false,
    expiresAt: Date.now() + DISCOVER_CACHE_TTL_MS,
  }
}

export function readPool(key: string): QualifiedPool | null {
  const pool = poolCache.get(key)
  if (!pool) return null
  if (pool.expiresAt <= Date.now()) {
    poolCache.delete(key)
    return null
  }
  return pool
}

export function writePool(key: string, pool: QualifiedPool): void {
  poolCache.delete(key)
  poolCache.set(key, pool)
  while (poolCache.size > MAX_CACHE_ENTRIES) {
    const oldest = poolCache.keys().next().value
    if (oldest === undefined) break
    poolCache.delete(oldest)
  }
}

export function cachedPool(key: string, load: () => Promise<QualifiedPool>): Promise<QualifiedPool> {
  const cached = readPool(key)
  if (cached) return Promise.resolve(cached)
  const pending = poolInflight.get(key)
  if (pending) return pending
  const next = load().finally(() => {
    if (poolInflight.get(key) === next) poolInflight.delete(key)
  })
  poolInflight.set(key, next)
  return next
}