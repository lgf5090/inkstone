import type { MusicDriveR2Entry } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import type { MusicCloudEntry } from '../api'

function matchesFilter(values: readonly (string | null | undefined)[], filter: string): boolean {
  if (!filter) return true
  return values.some((value) => (value ?? '').toLowerCase().includes(filter))
}

export function filterCloudTracks(tracks: readonly MusicTrack[], filter: string): MusicTrack[] {
  return tracks.filter((track) => matchesFilter(
    [track.title, track.album, ...track.artists.map((artist) => artist.name)],
    filter,
  ))
}

export function filterR2Entries(entries: readonly MusicDriveR2Entry[], filter: string): MusicDriveR2Entry[] {
  return entries.filter((entry) => matchesFilter([entry.title, entry.displayName, entry.key, ...entry.artists], filter))
}

export function filterCloudEntries(entries: readonly MusicCloudEntry[], filter: string): MusicCloudEntry[] {
  return entries.filter((entry) => matchesFilter([entry.name, entry.path], filter))
}

export function toggle<T>(current: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(current)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

export function toggleAll<T>(values: readonly T[], current: ReadonlySet<T>): ReadonlySet<T> {
  if (values.length > 0 && values.every((value) => current.has(value))) return new Set()
  return new Set(values)
}
