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

interface ObjectStateRow {
  r2_key: string
  deleted_at: number | null
}

async function loadObjectStates(db: D1Database, userId: string, keys: readonly string[]): Promise<Map<string, ObjectStateRow>> {
  if (!keys.length) return new Map()
  const { results } = await db.prepare(
    `SELECT r2_key, deleted_at FROM music_object
      WHERE user_id = ?1 AND r2_key IN (SELECT value FROM json_each(?2))`,
  ).bind(userId, JSON.stringify(keys)).all<ObjectStateRow>()
  return new Map((results ?? []).map((row) => [row.r2_key, row]))
}

export async function trashR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const unique = uniqueKeys(keys)
  const states = await loadObjectStates(env.DB, userId, unique)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  const now = Date.now()
  for (const key of unique) {
    const row = states.get(key)
    if (!row || row.deleted_at) skipped.push({ key, reason: 'missing' })
    else removed.push(key)
  }
  if (removed.length) {
    const payload = JSON.stringify(removed)
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE music_object SET deleted_at = ?2
          WHERE user_id = ?1 AND deleted_at IS NULL AND r2_key IN (SELECT value FROM json_each(?3))`,
      ).bind(userId, now, payload),
      env.DB.prepare(
        `UPDATE music_track SET deleted_at = ?2
          WHERE user_id = ?1 AND deleted_at IS NULL AND r2_key IN (SELECT value FROM json_each(?3))`,
      ).bind(userId, now, payload),
    ])
  }
  return { removed, skipped }
}

export async function restoreR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const unique = uniqueKeys(keys)
  const states = await loadObjectStates(env.DB, userId, unique)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  for (const key of unique) {
    const row = states.get(key)
    if (!row) skipped.push({ key, reason: 'missing' })
    else if (!row.deleted_at) skipped.push({ key, reason: 'not_trashed' })
    else removed.push(key)
  }
  if (removed.length) {
    // Only restoring the track's own audio key makes the track playable again; restoring a cover
    // leaves the track in the trash until its audio returns.
    const payload = JSON.stringify(removed)
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE music_object SET deleted_at = NULL
          WHERE user_id = ?1 AND r2_key IN (SELECT value FROM json_each(?2))`,
      ).bind(userId, payload),
      env.DB.prepare(
        `UPDATE music_track SET deleted_at = NULL
          WHERE user_id = ?1 AND r2_key IN (SELECT value FROM json_each(?2))`,
      ).bind(userId, payload),
    ])
  }
  return { removed, skipped }
}

async function primaryTrackIdsByKey(db: D1Database, userId: string, keys: readonly string[]): Promise<Map<string, string[]>> {
  const grouped = new Map<string, string[]>()
  if (!keys.length) return grouped
  const { results } = await db.prepare(
    `SELECT r2_key, id FROM music_track
      WHERE user_id = ?1 AND r2_key IN (SELECT value FROM json_each(?2))
      ORDER BY (deleted_at IS NOT NULL), created_at DESC`,
  ).bind(userId, JSON.stringify(keys)).all<{ r2_key: string; id: string }>()
  for (const row of results ?? []) {
    const list = grouped.get(row.r2_key) ?? []
    list.push(row.id)
    grouped.set(row.r2_key, list)
  }
  return grouped
}

export async function purgeR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const unique = uniqueKeys(keys)
  const states = await loadObjectStates(env.DB, userId, unique)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  const queued = new Set<string>()
  const trashed = unique.filter((key) => {
    const row = states.get(key)
    if (!row) {
      skipped.push({ key, reason: 'missing' })
      return false
    }
    if (!row.deleted_at) {
      skipped.push({ key, reason: 'not_trashed' })
      return false
    }
    return true
  })
  const trackIdsByKey = await primaryTrackIdsByKey(env.DB, userId, trashed)
  const coverCandidates = trashed.filter((key) => !(trackIdsByKey.get(key)?.length))
  const coverRefs = new Map<string, { track_covers: number; playlist_covers: number; downloads: number }>()
  if (coverCandidates.length) {
    const { results } = await env.DB.prepare(
      `SELECT k.value AS r2_key,
              (SELECT COUNT(*) FROM music_track WHERE user_id = ?1 AND cover_key = k.value) AS track_covers,
              (SELECT COUNT(*) FROM music_playlist WHERE user_id = ?1 AND cover_key = k.value) AS playlist_covers,
              (SELECT COUNT(*) FROM music_download WHERE user_id = ?1 AND r2_key = k.value) AS downloads
         FROM json_each(?2) k`,
    ).bind(userId, JSON.stringify(coverCandidates)).all<{
      r2_key: string
      track_covers: number
      playlist_covers: number
      downloads: number
    }>()
    for (const row of results ?? []) coverRefs.set(row.r2_key, row)
  }
  try {
    for (const key of trashed) {
      // An earlier track purge already scheduled this key for physical deletion.
      if (queued.has(key)) continue
      const trackIds = trackIdsByKey.get(key) ?? []
      if (trackIds.length > 0) {
        // Purging a track's audio removes the track rows that own it; shared objects (covers in
        // particular) stay until their last reference is gone.
        const deleted = await new MusicStore(env.DB, userId).deleteTracks(trackIds)
        if (deleted.removed.length === 0) throw new Error('music_trash_purge_track_failed')
        for (const queuedKey of deleted.queuedObjects) queued.add(queuedKey)
        if (!queued.has(key)) skipped.push({ key, reason: 'referenced' })
        continue
      }
      // Covers and other derived objects are removed on their own; they never touch a track row.
      // A cover referenced by more than one owner is shared, so purging one copy must not break the others.
      const refs = coverRefs.get(key)
      const trackCovers = refs?.track_covers ?? 0
      const playlistCovers = refs?.playlist_covers ?? 0
      const downloads = refs?.downloads ?? 0
      if (downloads > 0 || trackCovers + playlistCovers > 1) {
        skipped.push({ key, reason: 'referenced' })
        continue
      }
      const statements: D1PreparedStatement[] = []
      // The removed cover leaves its single owner's metadata so no track points at a deleted object.
      if (trackCovers === 1) {
        statements.push(env.DB.prepare(`UPDATE music_track SET cover_key = '' WHERE user_id = ?1 AND cover_key = ?2`)
          .bind(userId, key))
      }
      if (playlistCovers === 1) {
        statements.push(env.DB.prepare(`UPDATE music_playlist SET cover_key = '' WHERE user_id = ?1 AND cover_key = ?2`)
          .bind(userId, key))
      }
      statements.push(
        env.DB.prepare('DELETE FROM music_object WHERE user_id = ?1 AND r2_key = ?2').bind(userId, key),
        env.DB.prepare('INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)')
          .bind(key, userId, Date.now()),
      )
      await env.DB.batch(statements)
      queued.add(key)
    }
  } catch (error) {
    logger.warn('music/r2-trash', '[inkstone] Trashed music object purge failed:', error)
    throw new ApiError(502, 'music_storage_unavailable', 'Some trashed files could not be deleted. They will be retried by maintenance.')
  }

  const pending = [...queued]
  if (pending.length > 0) {
    try {
      await deleteMusicObjects(env, new MusicStore(env.DB, userId), pending)
      for (const key of pending) await new MusicStore(env.DB, userId).dropCleanup(key)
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