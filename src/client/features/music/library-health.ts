import { musicArtistNames } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'

export interface MusicDuplicateGroup {
  key: string
  tracks: MusicTrack[]
}

export interface MusicHealthIssue {
  trackId: string
  title: string
  reason: 'missing_audio' | 'missing_duration'
}

export interface MusicLibraryHealth {
  duplicates: MusicDuplicateGroup[]
  issues: MusicHealthIssue[]
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase()
}

export function scanMusicLibrary(tracks: readonly MusicTrack[]): MusicLibraryHealth {
  const groups = new Map<string, MusicTrack[]>()
  for (const track of tracks) {
    const artists = normalized(track.artists.map((artist) => artist.name).join('/'))
    const title = normalized(track.title)
    const key = track.sha256
      ? `sha256:${track.sha256}`
      : track.r2Key && track.size !== null && track.durationMs > 0
        ? `file:${title}:${artists}:${track.durationMs}:${track.size}`
        : ''
    if (!key) continue
    const group = groups.get(key) ?? []
    group.push(track)
    groups.set(key, group)
  }
  const duplicates = [...groups.entries()]
    .filter(([, entries]) => entries.length > 1)
    .map(([key, entries]) => ({ key, tracks: entries }))
  const issues: MusicHealthIssue[] = []
  for (const track of tracks) {
    if ((track.source === 'upload' || track.source === 'download') && !track.r2Key) {
      issues.push({ trackId: track.id, title: track.title, reason: 'missing_audio' })
    } else if (track.durationMs <= 0) {
      issues.push({ trackId: track.id, title: track.title, reason: 'missing_duration' })
    }
  }
  return { duplicates, issues }
}

export function musicTrackDisplayTitle(track: MusicTrack): string {
  const artists = musicArtistNames(track)
  return artists ? `${track.title} — ${artists}` : track.title
}
