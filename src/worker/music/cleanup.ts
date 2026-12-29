/**
 * Maintenance for the music module's durable bookkeeping.
 *
 * Three kinds of state can outlive the request that created them: R2 keys whose delete failed, upload
 * jobs the browser abandoned mid-multipart, and download rows that were queued while the queue alarm
 * could not be reached. The hourly sweep owns all three so a transient failure becomes a retry rather
 * than a permanent leak. Expired listening rooms are removed in the same sweep.
 */
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { Env } from '../env'
import { abortMusicUpload } from './upload-store'
import { kickMusicQueue } from './queue'
import { logger } from '../lib/logger'
import { withCoverThumbKeys } from './storage'
import { MusicStore } from './store'

const CLEANUP_BATCH = 200
const DELETE_CHUNK = 50
const STALE_UPLOAD_BATCH = 25
const QUEUE_RECOVERY_BATCH = 50
const SEARCH_INDEX_BACKFILL_BATCH = 200

export interface MusicMaintenanceResult {
  objectsRemoved: number
  objectsFailed: number
  uploadsAborted: number
  queuesNudged: number
  listeningRoomsRemoved: number
  searchIndexBackfilled: number
}

export async function runMusicMaintenance(env: Env, now = Date.now()): Promise<MusicMaintenanceResult> {
  const [objects, uploads, queues, rooms, backfilled] = await Promise.all([
    runMusicObjectCleanup(env),
    runStaleUploadCleanup(env, now),
    runQueuedDownloadRecovery(env),
    runExpiredListeningRoomCleanup(env, now),
    runSearchIndexBackfill(env),
  ])
  return {
    ...objects,
    uploadsAborted: uploads,
    queuesNudged: queues,
    listeningRoomsRemoved: rooms,
    searchIndexBackfilled: backfilled,
  }
}

async function runSearchIndexBackfill(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT user_id FROM music_track
      WHERE deleted_at IS NULL AND (search_pinyin = '' OR search_initials = '')
      LIMIT ?1`,
  ).bind(SEARCH_INDEX_BACKFILL_BATCH).all<{ user_id: string }>()
  let backfilled = 0
  for (const row of results) {
    backfilled += await new MusicStore(env.DB, row.user_id).backfillTrackSearchIndex(SEARCH_INDEX_BACKFILL_BATCH)
  }
  return backfilled
}

async function runExpiredListeningRoomCleanup(env: Env, now: number): Promise<number> {
  const result = await env.DB.prepare('DELETE FROM music_listening_room WHERE expires_at <= ?1').bind(now).run()
  return result.meta.changes ?? 0
}

async function findReferencedCleanupKeys(env: Env, userId: string, keys: readonly string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set()
  const { results } = await env.DB.prepare(
    `SELECT j.value AS key FROM json_each(?2) AS j
      WHERE EXISTS (SELECT 1 FROM music_track WHERE user_id = ?1 AND (r2_key = j.value OR cover_key = j.value))
         OR EXISTS (SELECT 1 FROM music_playlist WHERE user_id = ?1 AND cover_key = j.value)
         OR EXISTS (SELECT 1 FROM music_upload WHERE user_id = ?1 AND cover_key = j.value)
         OR EXISTS (SELECT 1 FROM music_download WHERE user_id = ?1 AND r2_key = j.value)`,
  ).bind(userId, JSON.stringify(keys)).all<{ key: string }>()
  return new Set(results.map((row) => row.key))
}

async function runMusicObjectCleanup(env: Env): Promise<{ objectsRemoved: number; objectsFailed: number }> {
  if (!env.FILES) return { objectsRemoved: 0, objectsFailed: 0 }
  const [{ results }, summary] = await Promise.all([
    env.DB.prepare(
      `SELECT object_key, user_id, created_at FROM music_cleanup ORDER BY created_at, object_key LIMIT ?1`,
    ).bind(CLEANUP_BATCH).all<{ object_key: string; user_id: string; created_at: number }>(),
    env.DB.prepare(
      'SELECT COUNT(*) AS queued, MIN(created_at) AS oldest FROM music_cleanup',
    ).first<{ queued: number; oldest: number | null }>(),
  ])
  if (results.length === 0) return { objectsRemoved: 0, objectsFailed: 0 }

  const keysByUser = new Map<string, string[]>()
  for (const row of results) {
    const list = keysByUser.get(row.user_id) ?? []
    list.push(row.object_key)
    keysByUser.set(row.user_id, list)
  }

  const bucket = env.FILES
  let removed = 0
  let failed = 0
  let skippedReferenced = 0
  for (const [userId, userKeys] of keysByUser) {
    for (let start = 0; start < userKeys.length; start += DELETE_CHUNK) {
      const keys = userKeys.slice(start, start + DELETE_CHUNK)
      // Live reference check before touching R2: a key queued by an older owner must never delete
      // bytes a newer track, playlist or upload task points at.
      const referenced = await findReferencedCleanupKeys(env, userId, keys)
      const candidates = keys.filter((key) => !referenced.has(key))
      const protectedKeys = keys.filter((key) => referenced.has(key))

      if (protectedKeys.length > 0) {
        skippedReferenced += protectedKeys.length
        const marks = protectedKeys.map((_, index) => `?${index + 1}`).join(', ')
        await env.DB.prepare(`DELETE FROM music_cleanup WHERE object_key IN (${marks})`).bind(...protectedKeys).run()
      }

      failed += candidates.length
      const removedKeys: string[] = []
      if (candidates.length > 0) {
        try {
          await bucket.delete(withCoverThumbKeys(candidates))
          removedKeys.push(...candidates)
        } catch (error) {
          // One bad key must not keep the rest queued forever: retry each key so the successful ones
          // can leave the queue and only the genuine failures come back next hour.
          logger.warn('music/cleanup', '[inkstone] Music cleanup batch failed; retrying keys one by one:', error)
          for (const key of candidates) {
            try {
              await bucket.delete(withCoverThumbKeys([key]))
              removedKeys.push(key)
            } catch (failure) {
              logger.warn('music/cleanup', '[inkstone] Music object cleanup failed:', key, failure)
            }
          }
        }
      }
      failed -= removedKeys.length
      removed += removedKeys.length

      if (removedKeys.length > 0) {
        const marks = removedKeys.map((_, index) => `?${index + 1}`).join(', ')
        const scopedMarks = removedKeys.map((_, index) => `?${index + 2}`).join(', ')
        await env.DB.batch([
          env.DB.prepare(`DELETE FROM music_cleanup WHERE object_key IN (${marks})`).bind(...removedKeys),
          // Ledger deletes carry user_id as well as r2_key so another account's ledger row is never
          // removed even if the r2_key string were shared.
          env.DB.prepare(`DELETE FROM music_object WHERE user_id = ?1 AND r2_key IN (${scopedMarks})`).bind(userId, ...removedKeys),
        ])
      }
    }
  }
  logger.info('music/cleanup', 'music.cleanup.sweep', {
    queued: summary?.queued ?? results.length,
    batch: results.length,
    removed,
    skippedReferenced,
    failed,
    oldestAgeMs: typeof summary?.oldest === 'number' ? Math.max(0, Date.now() - summary.oldest) : 0,
  })
  return { objectsRemoved: removed, objectsFailed: failed }
}

async function runStaleUploadCleanup(env: Env, now: number): Promise<number> {
  const cutoff = now - MUSIC_LIMITS.uploadStaleMs
  const { results } = await env.DB.prepare(
    `SELECT user_id, id FROM music_upload
      WHERE status = 'uploading' AND updated_at < ?1
      ORDER BY updated_at, id LIMIT ?2`,
  ).bind(cutoff, STALE_UPLOAD_BATCH).all<{ user_id: string; id: string }>()
  let aborted = 0
  for (const row of results) {
    try {
      await abortMusicUpload(env, row.user_id, row.id)
      aborted += 1
    } catch (error) {
      // A completion that won the race is fine; the next sweep will see its terminal status.
      logger.warn('music/cleanup', '[inkstone] Stale music upload could not be aborted:', row.id, error)
    }
  }
  return aborted
}

async function runQueuedDownloadRecovery(env: Env): Promise<number> {
  if (!env.MUSIC_QUEUE) return 0
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT user_id FROM music_download WHERE status = 'queued' LIMIT ?1`,
  ).bind(QUEUE_RECOVERY_BATCH).all<{ user_id: string }>()
  let nudged = 0
  for (const row of results) {
    try {
      await kickMusicQueue(env, row.user_id)
      nudged += 1
    } catch (error) {
      logger.warn('music/cleanup', '[inkstone] Queued music downloads could not be re-woken:', row.user_id, error)
    }
  }
  return nudged
}
