/**
 * Negative feedback list for tracks and artists, stored locally and synced to the account.
 *
 * Reads and toggle helpers stay synchronous so queue continuation and existing callers can query
 * them inline; server writes are mirrored in the background and pulled/merged on settings open.
 */
import type { MusicTrack } from '@shared/music/model'
import { musicApi } from './api'
import { logger } from './logger'

const STORAGE_KEY = 'inkstone.music.blocklist'

function readList(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch (error) {
    // Corrupt JSON or denied storage reads as an empty blocklist rather than failing playback.
    logger.debug('music/blocklist', '[inkstone] Local blocklist could not be read:', error)
    return []
  }
}

function writeList(list: string[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...new Set(list)]))
  } catch (error) {
    // Storage can be denied or full; the in-memory list is reloaded on the next call.
    logger.debug('music/blocklist', '[inkstone] Local blocklist could not be written:', error)
  }
}

export function trackBlockKey(track: Pick<MusicTrack, 'provider' | 'providerId'>): string {
  return 'track:' + track.provider + ':' + track.providerId
}

export function artistBlockKey(name: string): string {
  return 'artist:' + name.trim().toLocaleLowerCase()
}

export function readBlocklist(): string[] {
  return [...readList()]
}

export function isTrackBlocked(track: Pick<MusicTrack, 'provider' | 'providerId' | 'artists'>): boolean {
  const list = readList()
  if (list.includes(trackBlockKey(track))) return true
  return track.artists.some((artist) => list.includes(artistBlockKey(artist.name)))
}

export function toggleTrackBlocked(track: Pick<MusicTrack, 'provider' | 'providerId'>): boolean {
  const key = trackBlockKey(track)
  const list = readList()
  const present = list.includes(key)
  const next = present ? list.filter((entry) => entry !== key) : [...list, key]
  writeList(next)
  const request = present ? musicApi.removeBlocklistKey(key) : musicApi.addBlocklistKey(key)
  void request.catch((error: unknown) => {
    // Local blocklist already updated; the next hydration merges any unsynced server entries back.
    logger.warn('music/blocklist', '[inkstone] Failed to sync blocklist toggle to server:', error)
  })
  return !present
}

export function blockArtist(name: string): void {
  const key = artistBlockKey(name)
  const list = readList()
  if (!list.includes(key)) {
    writeList([...list, key])
    void musicApi.addBlocklistKey(key).catch((error: unknown) => {
      // Local block applied immediately; server sync failure is non-fatal and retried on merge.
      logger.warn('music/blocklist', '[inkstone] Failed to sync artist block to server:', error)
    })
  }
}

export function removeBlocklistEntry(key: string): void {
  writeList(readList().filter((entry) => entry !== key))
  void musicApi.removeBlocklistKey(key).catch((error: unknown) => {
    // Local removal already took effect; keep the failure visible in logs without breaking settings UI.
    logger.warn('music/blocklist', '[inkstone] Failed to remove blocklist key on server:', error)
  })
}

export function clearBlocklist(): void {
  writeList([])
  void musicApi.clearServerBlocklist().catch((error: unknown) => {
    // Local blocklist cleared; surface server sync failure in scoped logs only.
    logger.warn('music/blocklist', '[inkstone] Failed to clear server blocklist:', error)
  })
}

/** Merge server keys into local storage and push the union back (PUT is additive on the server). */
export async function hydrateBlocklist(): Promise<string[]> {
  const local = readList()
  try {
    const answer = await musicApi.listBlocklist()
    const merged = [...new Set([...local, ...answer.items.map((item) => item.key)])].slice(0, 500)
    writeList(merged)
    const missingOnServer = merged.filter((key) => !answer.items.some((item) => item.key === key))
    if (missingOnServer.length > 0) await musicApi.syncBlocklist(missingOnServer)
    return merged
  } catch (error) {
    // Offline or server failure: keep using the local list unchanged.
    logger.warn('music/blocklist', '[inkstone] Failed to hydrate blocklist from server:', error)
    return local
  }
}
