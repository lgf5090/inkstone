import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { logger } from '../lib/logger'
import { deleteMusicObjects } from './storage'
import { MusicStore } from './store'

export interface MusicR2TrashResult {
  removed: string[]
  skipped: Array<{ key: string, reason: 'missing' | 'not_trashed' | 'referenced' | 'failed' }>
}

function uniqueKeys(keys: readonly string[]): string[] {
  return [...new Set(keys.filter((key) => key.length > 0))]
}

/** Tracks whose own audio key is `key`; a cover or other derived object never names a track here. */
async function primaryTrackIds(env: Env, userId: string, key: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM music_track WHERE user_id = ?1 AND r2_key = ?2
      ORDER BY (deleted_at IS NOT NULL), created_at DESC`,
  ).bind(userId, key).all<{ id: string }>()
  return results.map((row) => row.id)
}

export async function trashR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const store = new MusicStore(env.DB, userId)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  const now = Date.now()
  for (const key of uniqueKeys(keys)) {
    const object = await store.getObject(key)
    if (!object) {
      skipped.push({ key, reason: 'missing' })
      continue
    }
    const trackIds = await primaryTrackIds(env, userId, key)
    await env.DB.batch([
      env.DB.prepare('UPDATE music_object SET deleted_at = ?2 WHERE user_id = ?1 AND r2_key = ?3 AND deleted_at IS NULL')
        .bind(userId, now, key),
      ...trackIds.map((trackId) => env.DB.prepare(
        'UPDATE music_track SET deleted_at = ?2 WHERE user_id = ?1 AND id = ?3 AND deleted_at IS NULL',
      ).bind(userId, now, trackId)),
    ])
    removed.push(key)
  }
  return { removed, skipped }
}

export async function restoreR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const store = new MusicStore(env.DB, userId)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  for (const key of uniqueKeys(keys)) {
    const object = await store.getObject(key, true)
    if (!object) {
      skipped.push({ key, reason: 'missing' })
      continue
    }
    const row = await env.DB.prepare('SELECT deleted_at FROM music_object WHERE user_id = ?1 AND r2_key = ?2')
      .bind(userId, key).first<{ deleted_at: number | null }>()
    if (!row?.deleted_at) {
      skipped.push({ key, reason: 'not_trashed' })
      continue
    }
    // Only restoring the track's own audio key makes the track playable again; restoring a cover
    // leaves the track in the trash until its audio returns.
    const trackIds = await primaryTrackIds(env, userId, key)
    await env.DB.batch([
      env.DB.prepare('UPDATE music_object SET deleted_at = NULL WHERE user_id = ?1 AND r2_key = ?2')
        .bind(userId, key),
      ...trackIds.map((trackId) => env.DB.prepare(
        'UPDATE music_track SET deleted_at = NULL WHERE user_id = ?1 AND id = ?2',
      ).bind(userId, trackId)),
    ])
    removed.push(key)
  }
  return { removed, skipped }
}

export async function purgeR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const store = new MusicStore(env.DB, userId)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  const queued = new Set<string>()
  try {
    for (const key of uniqueKeys(keys)) {
      // An earlier track purge already scheduled this key for physical deletion.
      if (queued.has(key)) continue
      const object = await store.getObject(key, true)
      if (!object) {
        skipped.push({ key, reason: 'missing' })
        continue
      }
      const row = await env.DB.prepare('SELECT deleted_at FROM music_object WHERE user_id = ?1 AND r2_key = ?2')
        .bind(userId, key).first<{ deleted_at: number | null }>()
      if (!row?.deleted_at) {
        skipped.push({ key, reason: 'not_trashed' })
        continue
      }
      const trackIds = await primaryTrackIds(env, userId, key)
      if (trackIds.length > 0) {
        // Purging a track's audio removes the track rows that own it; shared objects (covers in
        // particular) stay until their last reference is gone.
        const deleted = await store.deleteTracks(trackIds)
        if (deleted.removed.length === 0) throw new Error('music_trash_purge_track_failed')
        for (const queuedKey of deleted.queuedObjects) queued.add(queuedKey)
        if (!queued.has(key)) skipped.push({ key, reason: 'referenced' })
        continue
      }
      // Covers and other derived objects are removed on their own; they never touch a track row.
      // A cover referenced by more than one owner is shared, so purging one copy must not break the others.
      const refs = await env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM music_track WHERE user_id = ?1 AND cover_key = ?2) AS track_covers,
           (SELECT COUNT(*) FROM music_playlist WHERE user_id = ?1 AND cover_key = ?2) AS playlist_covers,
           (SELECT COUNT(*) FROM music_download WHERE user_id = ?1 AND r2_key = ?2) AS downloads`,
      ).bind(userId, key).first<{ track_covers: number; playlist_covers: number; downloads: number }>()
      const trackCovers = refs?.track_covers ?? 0
      const playlistCovers = refs?.playlist_covers ?? 0
      const downloads = refs?.downloads ?? 0
      if (downloads > 0 || trackCovers + playlistCovers > 1) {
        skipped.push({ key, reason: 'referenced' })
        continue
      }
      // The removed cover leaves its single owner's metadata so no track points at a deleted object.
      if (trackCovers === 1) {
        await env.DB.prepare(`UPDATE music_track SET cover_key = '' WHERE user_id = ?1 AND cover_key = ?2`)
          .bind(userId, key).run()
      }
      if (playlistCovers === 1) {
        await env.DB.prepare(`UPDATE music_playlist SET cover_key = '' WHERE user_id = ?1 AND cover_key = ?2`)
          .bind(userId, key).run()
      }
      if (!(await store.removeObject(key))) {
        skipped.push({ key, reason: 'referenced' })
        continue
      }
      queued.add(key)
    }
  } catch (error) {
    logger.warn('music/r2-trash', '[inkstone] Trashed music object purge failed:', error)
    throw new ApiError(502, 'music_storage_unavailable', 'Some trashed files could not be deleted. They will be retried by maintenance.')
  }

  const pending = [...queued]
  if (pending.length > 0) {
    try {
      await deleteMusicObjects(env, store, pending)
      for (const key of pending) await store.dropCleanup(key)
    } catch (error) {
      logger.warn('music/r2-trash', '[inkstone] Trashed music objects could not be deleted:', error)
      throw new ApiError(502, 'music_storage_unavailable', 'Some trashed files could not be deleted. They will be retried by maintenance.')
    }
  }
  removed.push(...pending)
  // Keys scheduled by a track purge are reported once, as removed, never also as skipped.
  const skippedFinal = skipped.filter((entry) => !queued.has(entry.key))
  return { removed, skipped: skippedFinal }
}