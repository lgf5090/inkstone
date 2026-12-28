/**
 * Read-only impact preview for trashing or permanently deleting R2 objects.
 *
 * Confirmation dialogs use it to state exactly which library rows a delete touches, so purging a
 * cover never reads like it would remove a song and shared objects are called out before deletion.
 */
import type { MusicDriveR2Impact } from '@shared/music/api'
import type { Env } from '../env'

export async function r2TrashImpact(
  env: Env,
  userId: string,
  keys: readonly string[],
  action: 'trash' | 'purge',
): Promise<MusicDriveR2Impact> {
  const unique = [...new Set(keys.filter((key) => key.length > 0))]
  if (unique.length === 0) {
    return { tracksAffected: 0, playlistsAffected: 0, favoritesAffected: 0, sharedObjectsSkipped: 0 }
  }
  const keysJson = JSON.stringify(unique)
  const { results: tracks } = await env.DB.prepare(
    `SELECT DISTINCT id FROM music_track
      WHERE user_id = ?1 AND r2_key IN (SELECT value FROM json_each(?2))`,
  ).bind(userId, keysJson).all<{ id: string }>()
  const trackIds = tracks.map((row) => row.id)
  const trackIdsJson = JSON.stringify(trackIds)
  let playlistsAffected = 0
  let favoritesAffected = 0
  if (trackIds.length > 0) {
    const counts = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(DISTINCT playlist_id) FROM music_playlist_item
           WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))) AS playlists,
         (SELECT COUNT(*) FROM music_favorite
           WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))) AS favorites`,
    ).bind(userId, trackIdsJson).first<{ playlists: number; favorites: number }>()
    playlistsAffected = counts?.playlists ?? 0
    favoritesAffected = counts?.favorites ?? 0
  }
  let sharedObjectsSkipped = 0
  if (action === 'purge') {
    // Mirrors purgeR2Objects: a key stays when another track or download names it as audio, or
    // when a cover has more than one owning track or playlist.
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS count FROM json_each(?2) AS j
        WHERE EXISTS (
          SELECT 1 FROM music_object o
           WHERE o.user_id = ?1 AND o.r2_key = j.value AND o.deleted_at IS NOT NULL
        )
        AND (
          (SELECT COUNT(*) FROM music_track
            WHERE user_id = ?1 AND r2_key = j.value
              AND id NOT IN (SELECT value FROM json_each(?3))) > 0
          OR (SELECT COUNT(*) FROM music_download
            WHERE user_id = ?1 AND r2_key = j.value
              AND status NOT IN ('queued', 'running', 'paused')) > 0
          OR (
            (SELECT COUNT(*) FROM music_track WHERE user_id = ?1 AND cover_key = j.value)
            + (SELECT COUNT(*) FROM music_playlist WHERE user_id = ?1 AND cover_key = j.value)
          ) > 1
        )`,
    ).bind(userId, keysJson, trackIdsJson).first<{ count: number }>()
    sharedObjectsSkipped = row?.count ?? 0
  }
  return {
    tracksAffected: trackIds.length,
    playlistsAffected,
    favoritesAffected,
    sharedObjectsSkipped,
  }
}