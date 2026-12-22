import type { ProjectBoardBundle } from '@shared/project/model'

const PUBLIC_SHARE_CACHE_TTL_MS = 30_000
const PUBLIC_SHARE_CACHE_MAX_ENTRIES = 50

interface PublicShareCacheEntry {
  expiresAt: number
  bundle: ProjectBoardBundle
}

const entries = new Map<string, PublicShareCacheEntry>()

export function readCachedPublicShareBundle(boardId: string, now: number): ProjectBoardBundle | null {
  const entry = entries.get(boardId)
  if (!entry) return null
  if (entry.expiresAt <= now) {
    entries.delete(boardId)
    return null
  }
  return entry.bundle
}

export function writeCachedPublicShareBundle(boardId: string, bundle: ProjectBoardBundle, now: number): void {
  if (entries.size >= PUBLIC_SHARE_CACHE_MAX_ENTRIES) {
    const oldest = entries.keys().next().value
    if (oldest !== undefined) entries.delete(oldest)
  }
  entries.set(boardId, { expiresAt: now + PUBLIC_SHARE_CACHE_TTL_MS, bundle })
}

export function invalidatePublicShareBundle(boardId: string): void {
  entries.delete(boardId)
}