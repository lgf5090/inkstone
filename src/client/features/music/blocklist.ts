/**
 * Device-local negative feedback list for tracks and artists.
 *
 * Stored on this device only; automatic queue continuation skips blocked tracks while an explicit
 * tap still plays them, matching how listeners expect a block to behave.
 */
import type { MusicTrack } from '@shared/music/model'

const STORAGE_KEY = 'inkstone.music.blocklist'

function readList(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

function writeList(list: string[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    // Storage can be denied or full; the in-memory list is reloaded on the next call.
  }
}

export function trackBlockKey(track: Pick<MusicTrack, 'provider' | 'providerId'>): string {
  return `track:${track.provider}:${track.providerId}`
}

export function artistBlockKey(name: string): string {
  return `artist:${name.trim().toLocaleLowerCase()}`
}

export function isTrackBlocked(track: Pick<MusicTrack, 'provider' | 'providerId' | 'artists'>): boolean {
  const list = readList()
  if (list.includes(trackBlockKey(track))) return true
  return track.artists.some((artist) => list.includes(artistBlockKey(artist.name)))
}

export function toggleTrackBlocked(track: Pick<MusicTrack, 'provider' | 'providerId'>): boolean {
  const key = trackBlockKey(track)
  const list = readList()
  const next = list.includes(key) ? list.filter((entry) => entry !== key) : [...list, key]
  writeList(next)
  return next.includes(key)
}

export function blockArtist(name: string): void {
  const key = artistBlockKey(name)
  const list = readList()
  if (!list.includes(key)) writeList([...list, key])
}

export function clearBlocklist(): void {
  writeList([])
}