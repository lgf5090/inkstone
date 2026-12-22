/**
 * Recently played containers: touch and list for playlists, albums, radio and artists.
 *
 * Each function takes the owning `MusicStoreContext` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicRecentEntry } from '@shared/music/model'
import { newId } from '../../lib/id'
import { MUSIC_RECENT_LIMIT, toRecent } from '../store-shared'
import type { MusicRecentInput, RecentRow } from '../store-shared'

export async function touchRecent(store: MusicStoreContext, input: MusicRecentInput): Promise<MusicRecentEntry> {
  const lastPlayedAt = input.lastPlayedAt ?? Date.now()
  const id = newId()
  await store.db.batch([
    store.db.prepare(
      `INSERT INTO music_recent
         (user_id, id, kind, provider_id, name, cover_url, last_played_at, play_count)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1)
       ON CONFLICT(user_id, kind, provider_id) DO UPDATE SET
         name = excluded.name,
         cover_url = excluded.cover_url,
         last_played_at = excluded.last_played_at,
         play_count = music_recent.play_count + 1`,
    ).bind(
      store.userId,
      id,
      input.kind,
      input.providerId,
      input.name,
      input.coverUrl ?? '',
      lastPlayedAt,
    ),
    store.trimRecentStatement(),
  ])
  const row = await store.db.prepare(
    `SELECT user_id, id, kind, provider_id, name, cover_url, last_played_at, play_count
       FROM music_recent WHERE user_id = ?1 AND kind = ?2 AND provider_id = ?3`,
  ).bind(store.userId, input.kind, input.providerId).first<RecentRow>()
  if (!row) throw new Error('music_recent_upsert_failed')
  return toRecent(row)
}

export async function listRecent(store: MusicStoreContext, limit: number = MUSIC_RECENT_LIMIT): Promise<MusicRecentEntry[]> {
  const capped = Math.max(1, Math.min(MUSIC_RECENT_LIMIT, Math.trunc(limit)))
  const { results } = await store.db.prepare(
    `SELECT user_id, id, kind, provider_id, name, cover_url, last_played_at, play_count
       FROM music_recent WHERE user_id = ?1
      ORDER BY last_played_at DESC, id DESC LIMIT ?2`,
  ).bind(store.userId, capped).all<RecentRow>()
  return results.map(toRecent)
}
