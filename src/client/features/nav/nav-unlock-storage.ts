import { NAV_LIMITS } from '@shared/nav/model'

/** A persisted unlock, with the expiry the server answered with so a stale entry can be dropped on read. */
export interface StoredUnlock {
  token: string
  expiresAt: number
}

function unlockKey(userId: string): string {
  return `inkstone.nav.unlocks.${userId}`
}

/**
 * The unlocks to keep, newest first and no more than the server will accept.
 *
 * `parseUnlockTokens` answers a longer list by taking the first `NAV_LIMITS.unlockTokens` entries, so a
 * client that stores more silently loses the ones it just granted — the folder reads as unlocked, shows no
 * lock, and then lists nothing. Trimming here keeps the store and the server agreeing on which twenty.
 */
export function trimUnlocks(entries: Record<string, StoredUnlock>): Record<string, StoredUnlock> {
  const sorted = Object.entries(entries).sort((left, right) => right[1].expiresAt - left[1].expiresAt)
  return Object.fromEntries(sorted.slice(0, NAV_LIMITS.unlockTokens))
}

export function readUnlocks(userId: string): Record<string, StoredUnlock> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.sessionStorage.getItem(unlockKey(userId))
    const parsed = raw ? JSON.parse(raw) as unknown : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const now = Date.now()
    const out: Record<string, StoredUnlock> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      // A token the server has already expired still reads as unlocked on this client, which is how a
      // protected folder ends up looking empty rather than locked.
      if (!value || typeof value !== 'object') continue
      const entry = value as { token?: unknown; expiresAt?: unknown }
      if (typeof entry.token !== 'string' || typeof entry.expiresAt !== 'number') continue
      if (entry.expiresAt <= now) continue
      out[key] = { token: entry.token, expiresAt: entry.expiresAt }
    }
    return trimUnlocks(out)
  } catch (error) {
    console.warn('[inkstone] Navigation unlocks could not be read:', error)
    return {}
  }
}

export function writeUnlocks(userId: string, unlocks: Record<string, StoredUnlock>): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(unlockKey(userId), JSON.stringify(unlocks))
  } catch (error) {
    console.warn('[inkstone] Navigation unlocks could not be persisted:', error)
  }
}

/** The header value: at most the newest `NAV_LIMITS.unlockTokens` tokens, matching what is in the store. */
export function requestTokens(unlocks: Record<string, StoredUnlock>): string[] {
  return Object.values(unlocks)
    .sort((left, right) => right.expiresAt - left.expiresAt)
    .slice(0, NAV_LIMITS.unlockTokens)
    .map((entry) => entry.token)
}

/** Live unlocks for this account from memory plus anything persisted by an earlier tab session. */
export function mergeUserUnlocks(
  userId: string,
  activeUserId: string | null,
  current: Record<string, StoredUnlock>,
): Record<string, StoredUnlock> {
  const now = Date.now()
  const live = activeUserId === userId
    ? Object.fromEntries(Object.entries(current).filter(([, entry]) => entry.expiresAt > now))
    : {}
  return { ...live, ...readUnlocks(userId) }
}