/**
 * Favourite rows: pin state, insertion and the paged favourite track listing.
 *
 * Each function takes the owning `MusicStoreContext` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicFavorite, MusicFavoriteTrack } from '@shared/music/model'
import type { MusicPage } from '@shared/music/api'
import { TRACK_COLUMNS_T, normalizeMusicPage, normalizeMusicLimit, musicPageOffset, pageOf, toTrack, toFavorite } from '../store-shared'
import type { MusicListOptions, FavoriteTrackRow, FavoriteRow } from '../store-shared'

export async function isFavorite(store: MusicStoreContext, trackId: string): Promise<boolean> {
  const row = await store.db.prepare(
    `SELECT 1 AS hit FROM music_favorite WHERE user_id = ?1 AND track_id = ?2`,
  ).bind(store.userId, trackId).first<{ hit: number }>()
  return Boolean(row)
}

export async function addFavorite(store: MusicStoreContext, trackId: string): Promise<boolean> {
  const result = await store.db.prepare(
    `INSERT INTO music_favorite (user_id, track_id, created_at)
     SELECT ?1, ?2, ?3 WHERE EXISTS (
       SELECT 1 FROM music_track WHERE user_id = ?1 AND id = ?2
     )
     ON CONFLICT DO NOTHING`,
  ).bind(store.userId, trackId, Date.now()).run()
  if ((result.meta.changes ?? 0) > 0) return true
  return store.isFavorite(trackId)
}

export async function removeFavorite(store: MusicStoreContext, trackId: string): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_favorite WHERE user_id = ?1 AND track_id = ?2`,
  ).bind(store.userId, trackId).run()
  return (result.meta.changes ?? 0) > 0
}

export async function listFavorites(store: MusicStoreContext, options: MusicListOptions = {}): Promise<MusicPage<MusicFavoriteTrack>> {
  const page = normalizeMusicPage(options.page)
  const limit = normalizeMusicLimit(options.limit)
  const offset = musicPageOffset(page, limit)
  const totalRow = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_favorite f
      JOIN music_track t ON t.user_id = f.user_id AND t.id = f.track_id AND t.deleted_at IS NULL
     WHERE f.user_id = ?1`,
  ).bind(store.userId).first<{ count: number }>()
  const total = totalRow?.count ?? 0
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS_T}, f.pinned_at FROM music_favorite f
      JOIN music_track t ON t.user_id = f.user_id AND t.id = f.track_id AND t.deleted_at IS NULL
     WHERE f.user_id = ?1
     ORDER BY (f.pinned_at IS NULL), f.pinned_at DESC, f.created_at DESC, f.rowid DESC
     LIMIT ?2 OFFSET ?3`,
  ).bind(store.userId, limit, offset).all<FavoriteTrackRow & { pinned_at: number | null }>()
  return pageOf(results.map((row) => ({ ...toTrack(row), pinnedAt: row.pinned_at })), total, offset)
}

export async function setFavoritePinned(store: MusicStoreContext, trackId: string, pinned: boolean): Promise<MusicFavorite | null> {
  const result = await store.db.prepare(
    `UPDATE music_favorite SET pinned_at = CASE WHEN ?3 = 1 THEN COALESCE(pinned_at, ?4) ELSE NULL END
      WHERE user_id = ?1 AND track_id = ?2`,
  ).bind(store.userId, trackId, pinned ? 1 : 0, Date.now()).run()
  if (!(result.meta.changes ?? 0)) return null
  const row = await store.db.prepare(
    `SELECT track_id, created_at, pinned_at FROM music_favorite WHERE user_id = ?1 AND track_id = ?2`,
  ).bind(store.userId, trackId).first<FavoriteRow>()
  return row ? toFavorite(row) : null
}
