import { type MusicDriveR2Entry, type MusicDriveR2Impact } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { musicApi } from './api'
import { r2TrashApi } from './r2-trash-api'
import { musicText } from './components/labels'
import { useMusicPlayer } from './store/player'

const IMPACT_BATCH = 100

/** Read-only impact preview summed across batches; callers still confirm without it on failure. */
export async function readR2Impact(keys: readonly string[], action: 'trash' | 'purge'): Promise<MusicDriveR2Impact | null> {
  if (keys.length === 0) return null
  try {
    const total: MusicDriveR2Impact = { tracksAffected: 0, playlistsAffected: 0, favoritesAffected: 0, sharedObjectsSkipped: 0 }
    for (let start = 0; start < keys.length; start += IMPACT_BATCH) {
      const part = await r2TrashApi.impact(keys.slice(start, start + IMPACT_BATCH), action)
      total.tracksAffected += part.tracksAffected
      total.playlistsAffected += part.playlistsAffected
      total.favoritesAffected += part.favoritesAffected
      total.sharedObjectsSkipped += part.sharedObjectsSkipped
    }
    return total
  } catch {
    // Confirmation still works without the summary; the delete route re-checks every reference.
    return null
  }
}

export function trashConfirmBody(count: number, impact: MusicDriveR2Impact | null): string {
  if (impact && impact.tracksAffected > 0) {
    return musicText('music.cloud.trash_confirm_impact', {
      tracks: impact.tracksAffected,
      playlists: impact.playlistsAffected,
      favorites: impact.favoritesAffected,
    })
  }
  return musicText('music.cloud.trash_confirm_body', { count })
}

export function purgeConfirmBody(count: number, impact: MusicDriveR2Impact | null): string {
  const base = impact && impact.tracksAffected > 0
    ? musicText('music.cloud.purge_confirm_impact', {
        count,
        tracks: impact.tracksAffected,
        playlists: impact.playlistsAffected,
        favorites: impact.favoritesAffected,
      })
    : musicText('music.cloud.purge_confirm_body', { count })
  if (impact && impact.sharedObjectsSkipped > 0) {
    return `${base} ${musicText('music.cloud.purge_confirm_shared', { shared: impact.sharedObjectsSkipped })}`
  }
  return base
}

export async function loadTracksByIds(trackIds: readonly string[]): Promise<MusicTrack[]> {
  const tracks: MusicTrack[] = []
  for (const id of trackIds) {
    try {
      const { track } = await musicApi.track(id)
      tracks.push(track)
    } catch {
      // An object whose backing track was deleted is skipped; the caller reports the played count.
    }
  }
  return tracks
}

export async function playR2EntryOrThrow(entry: MusicDriveR2Entry): Promise<void> {
  if (!entry.trackId || entry.format === 'cover') return
  const { track } = await musicApi.track(entry.trackId)
  useMusicPlayer.getState().setQueue([track], { startIndex: 0, autoplay: true })
}

export async function playR2EntryBatch(entries: readonly MusicDriveR2Entry[]): Promise<number> {
  const ids = [...new Set(entries.filter((entry) => entry.trackId && entry.format !== 'cover').map((entry) => entry.trackId as string))]
  const tracks = await loadTracksByIds(ids)
  if (tracks.length > 0) useMusicPlayer.getState().setQueue(tracks, { startIndex: 0, autoplay: true })
  return tracks.length
}

export function downloadR2EntryBatch(entries: readonly MusicDriveR2Entry[]): number {
  const playable = entries.filter((entry) => entry.trackId && entry.format !== 'cover')
  playable.forEach((entry, index) => {
    const trackId = entry.trackId
    if (!trackId) return
    window.setTimeout(() => {
      const anchor = document.createElement('a')
      anchor.href = `/api/music/stream/${encodeURIComponent(trackId)}?download=1`
      anchor.download = entry.displayName || entry.title || ''
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    }, index * 350)
  })
  return playable.length
}
