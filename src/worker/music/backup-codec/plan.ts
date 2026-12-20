/**
 * Restore planning: track identity remapping, reference resolution and SQL row serialization.
 *
 * A restore may replace tracks that this account already saved under another id, so every table
 * that references a track is rewritten through the same id map before the SQL layer runs.
 */
import { type MusicFavorite, type MusicHistoryEntry, type MusicPlaylistItem, type MusicSourceOverride, type MusicTrack } from '@shared/music/model'
import { ApiError } from '../../lib/errors'
import type { MusicBackupObject, MusicBackupDocument, ExistingTrackIdentity } from './types'
import { trackIdentity } from './helpers'

// Planning --------------------------------------------------------------------------------------

/**
 * Map every document track id to the id it will have in this account, and list what must be inserted.
 *
 * The provider identity is the second key the table enforces. When this account already saved the same
 * upstream track under a different id, the document's id is remapped to the existing one instead of
 * being inserted and rejected by the unique index, so a playlist item written from the same backup
 * still resolves to a row.
 */
export function planMusicBackupTracks(
  tracks: readonly MusicTrack[],
  existing: readonly ExistingTrackIdentity[],
): { trackInserts: MusicTrack[]; trackIdMap: Map<string, string> } {
  const byId = new Map(existing.map((row) => [row.id, row]))
  const byProvider = new Map(existing.map((row) => [trackIdentity(row.provider, row.provider_id), row.id]))
  const trackIdMap = new Map<string, string>()
  const trackInserts: MusicTrack[] = []

  for (const track of tracks) {
    const sameId = byId.get(track.id)
    if (sameId) {
      if (sameId.provider !== track.provider || sameId.provider_id !== track.providerId) {
        throw ApiError.badRequest(
          `Track ${track.id} already belongs to a different provider identity in this account`,
        )
      }
      trackIdMap.set(track.id, track.id)
      continue
    }
    const existingId = byProvider.get(trackIdentity(track.provider, track.providerId))
    if (existingId) {
      trackIdMap.set(track.id, existingId)
      continue
    }
    trackIdMap.set(track.id, track.id)
    byProvider.set(trackIdentity(track.provider, track.providerId), track.id)
    trackInserts.push(track)
  }
  return { trackInserts, trackIdMap }
}

export interface PlaylistItemInsert {
  playlistId: string
  trackId: string
  position: number
  addedAt: number
}

/** Apply the planned track identities to every table that references a track. */
export function resolveMusicBackupTrackReferences(
  document: MusicBackupDocument,
  trackIdMap: ReadonlyMap<string, string>,
): {
  playlistItems: PlaylistItemInsert[]
  favorites: MusicFavorite[]
  history: MusicHistoryEntry[]
  objects: MusicBackupObject[]
} {
  return {
    playlistItems: resolvePlaylistItems(document.playlistItems, trackIdMap),
    favorites: resolveFavorites(document.favorites, trackIdMap),
    history: resolveHistory(document.history, trackIdMap),
    objects: resolveObjects(document.objects, trackIdMap),
  }
}

export function resolvePlaylistItems(
  items: readonly MusicPlaylistItem[],
  trackIdMap: ReadonlyMap<string, string>,
): PlaylistItemInsert[] {
  const planned: PlaylistItemInsert[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const trackId = mappedTrackId(trackIdMap, item.trackId)
    const key = `${item.playlistId}\u0000${trackId}`
    if (seen.has(key)) continue
    seen.add(key)
    planned.push({
      playlistId: item.playlistId,
      trackId,
      position: item.position,
      addedAt: item.addedAt,
    })
  }
  return planned
}

export function resolveFavorites(
  favorites: readonly MusicFavorite[],
  trackIdMap: ReadonlyMap<string, string>,
): MusicFavorite[] {
  const planned: MusicFavorite[] = []
  const seen = new Set<string>()
  for (const favorite of favorites) {
    const trackId = mappedTrackId(trackIdMap, favorite.trackId)
    if (seen.has(trackId)) continue
    seen.add(trackId)
    planned.push({ trackId, createdAt: favorite.createdAt, pinnedAt: favorite.pinnedAt })
  }
  return planned
}

export function resolveHistory(
  history: readonly MusicHistoryEntry[],
  trackIdMap: ReadonlyMap<string, string>,
): MusicHistoryEntry[] {
  return history.map((entry) => ({
    ...entry,
    trackId: mappedTrackId(trackIdMap, entry.trackId),
  }))
}

export function resolveObjects(
  objects: readonly MusicBackupObject[],
  trackIdMap: ReadonlyMap<string, string>,
): MusicBackupObject[] {
  return objects.map((object) => ({
    ...object,
    trackId: object.trackId === null ? null : mappedTrackId(trackIdMap, object.trackId),
  }))
}

export function mappedTrackId(map: ReadonlyMap<string, string>, id: string): string {
  const mapped = map.get(id)
  if (!mapped) throw ApiError.badRequest(`The music backup references an unknown track: ${id}`)
  return mapped
}

// SQL row serialization -------------------------------------------------------------------------

export function musicBackupTrackJson(row: MusicTrack): Record<string, unknown> {
  return {
    ...row,
    artists: JSON.stringify(row.artists),
    programId: row.programId ?? '',
    description: row.description ?? '',
  }
}

export function musicBackupHistoryJson(row: MusicHistoryEntry): Record<string, unknown> {
  return { ...row, completed: row.completed ? 1 : 0 }
}

export function musicBackupOverrideJson(row: MusicSourceOverride): Record<string, unknown> {
  return { ...row, config: JSON.stringify(row.config) }
}
