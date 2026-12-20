/**
 * Per-reader scoping for the Cloudflare app's browser-local conveniences.
 *
 * Pins, favourites and query history are device storage, not server records, so nothing on the
 * server separates one reader's entries from another's. A shared browser can switch accounts
 * without clearing storage, so the reader's id goes into the key: the next reader starts empty
 * instead of inheriting the previous one's account ids and templates. Signed-out (demo) sessions
 * share one fixed scope.
 */
import { useSession } from '../../../store/session'

const ANONYMOUS_SCOPE = 'anonymous'

export function storageScope(userId: string | null | undefined): string {
  const trimmed = userId?.trim()
  return trimmed ? trimmed : ANONYMOUS_SCOPE
}

/** The signed-in reader's scope, read live so callers outside React see the current session. */
export function currentStorageScope(): string {
  return storageScope(useSession.getState().user?.id)
}

/** `base` keyed for one reader; without `userId`, the currently signed-in reader. */
export function scopedStorageKey(base: string, userId?: string | null): string {
  return `${base}:${userId === undefined ? currentStorageScope() : storageScope(userId)}`
}