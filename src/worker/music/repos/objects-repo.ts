/**
 * R2 object ledger: registration, quota usage, trash/cleanup queue and reference checks.
 *
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'

import { toObjectSummary } from '../store-shared'
import type { MusicObjectInput, MusicCleanupEntry, MusicQuota, MusicObjectSummary, ObjectRow } from '../store-shared'
import type { MusicDriveR2QuotaBreakdown } from '@shared/music/api'
import { MUSIC_LIMITS } from '@shared/music/constants'

export async function registerObject(store: MusicStore, input: MusicObjectInput): Promise<void> {
  await store.db.prepare(
    `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(user_id, r2_key) DO UPDATE SET
       track_id = excluded.track_id,
       format = excluded.format,
       quality = excluded.quality,
       size = excluded.size,
       sha256 = excluded.sha256`,
  ).bind(
    store.userId,
    input.r2Key,
    input.trackId ?? null,
    input.format,
    input.quality,
    input.size,
    input.sha256 ?? '',
    input.createdAt ?? Date.now(),
  ).run()
}

export async function unregisterObject(store: MusicStore, r2Key: string): Promise<void> {
  await store.db.prepare(
    `DELETE FROM music_object WHERE user_id = ?1 AND r2_key = ?2`,
  ).bind(store.userId, r2Key).run()
}

export async function quotaUsage(store: MusicStore): Promise<MusicQuota> {
  const row = await store.db.prepare(
    `SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS count FROM music_object WHERE user_id = ?1`,
  ).bind(store.userId).first<{ bytes: number; count: number }>()
  return { bytes: row?.bytes ?? 0, count: row?.count ?? 0 }
}

/**
 * Split the physical usage into active audio, active covers and trashed objects. The three byte
 * buckets add up to `quotaUsage().bytes`, so the UI can explain why a trashed file still counts.
 */
export async function quotaBreakdown(store: MusicStore): Promise<MusicDriveR2QuotaBreakdown> {
  const row = await store.db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN deleted_at IS NULL AND format <> 'cover' THEN size ELSE 0 END), 0) AS active_audio_bytes,
       COALESCE(SUM(CASE WHEN deleted_at IS NULL AND format = 'cover' THEN size ELSE 0 END), 0) AS cover_bytes,
       COALESCE(SUM(CASE WHEN deleted_at IS NOT NULL THEN size ELSE 0 END), 0) AS trash_bytes,
       COALESCE(SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS object_count,
       COALESCE(SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS trash_object_count
     FROM music_object WHERE user_id = ?1`,
  ).bind(store.userId).first<{
    active_audio_bytes: number
    cover_bytes: number
    trash_bytes: number
    object_count: number
    trash_object_count: number
  }>()
  return {
    activeAudioBytes: row?.active_audio_bytes ?? 0,
    coverBytes: row?.cover_bytes ?? 0,
    trashBytes: row?.trash_bytes ?? 0,
    objectCount: row?.object_count ?? 0,
    trashObjectCount: row?.trash_object_count ?? 0,
    quotaBytes: MUSIC_LIMITS.quotaBytes,
  }
}

export async function objectReferenceCount(store: MusicStore, r2Key: string): Promise<number> {
  const row = await store.db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM music_track WHERE user_id = ?1 AND r2_key = ?2) +
       (SELECT COUNT(*) FROM music_track WHERE user_id = ?1 AND cover_key = ?2) +
       (SELECT COUNT(*) FROM music_playlist WHERE user_id = ?1 AND cover_key = ?2) +
       (SELECT COUNT(*) FROM music_download WHERE user_id = ?1 AND r2_key = ?2) AS count`,
  ).bind(store.userId, r2Key).first<{ count: number }>()
  return row?.count ?? 0
}

export async function isObjectReferenced(store: MusicStore, r2Key: string): Promise<boolean> {
  return (await store.objectReferenceCount(r2Key)) > 0
}

export async function findDownloadByObjectKey(store: MusicStore, r2Key: string): Promise<string | null> {
  const row = await store.db.prepare(
    `SELECT id FROM music_download WHERE user_id = ?1 AND r2_key = ?2 ORDER BY created_at LIMIT 1`,
  ).bind(store.userId, r2Key).first<{ id: string }>()
  return row?.id ?? null
}

export async function listObjects(store: MusicStore, limit = 100, offset = 0): Promise<MusicObjectSummary[]> {
  const capped = Math.max(1, Math.min(500, Math.trunc(limit)))
  const start = Math.max(0, Math.trunc(offset))
  const { results } = await store.db.prepare(
    `SELECT o.r2_key, o.track_id, o.size, o.format, o.created_at,
            COALESCE(t.title, c.title) AS title,
            COALESCE(t.artists, c.artists) AS artists,
            COALESCE(t.duration_ms, c.duration_ms) AS duration_ms
       FROM music_object o
       LEFT JOIN music_track t ON t.user_id = o.user_id AND t.id = o.track_id
       LEFT JOIN music_track c ON c.id = (
         SELECT t2.id FROM music_track t2
          WHERE t2.user_id = o.user_id AND t2.cover_key = o.r2_key
          ORDER BY (t2.deleted_at IS NOT NULL), t2.created_at DESC LIMIT 1
       )
      WHERE o.user_id = ?1 AND o.deleted_at IS NULL ORDER BY o.created_at DESC, o.r2_key DESC LIMIT ?2 OFFSET ?3`,
  ).bind(store.userId, capped, start).all<ObjectRow>()
  return results.map(toObjectSummary)
}

export async function getObject(store: MusicStore, r2Key: string, includeDeleted = false): Promise<MusicObjectSummary | null> {
  const row = await store.db.prepare(
    `SELECT o.r2_key, o.track_id, o.size, o.format, o.created_at,
            COALESCE(t.title, c.title) AS title,
            COALESCE(t.artists, c.artists) AS artists,
            COALESCE(t.duration_ms, c.duration_ms) AS duration_ms
       FROM music_object o
       LEFT JOIN music_track t ON t.user_id = o.user_id AND t.id = o.track_id
       LEFT JOIN music_track c ON c.id = (
         SELECT t2.id FROM music_track t2
          WHERE t2.user_id = o.user_id AND t2.cover_key = o.r2_key
          ORDER BY (t2.deleted_at IS NOT NULL), t2.created_at DESC LIMIT 1
       )
      WHERE o.user_id = ?1 AND o.r2_key = ?2${includeDeleted ? '' : ' AND o.deleted_at IS NULL'}`,
  ).bind(store.userId, r2Key).first<ObjectRow>()
  return row ? toObjectSummary(row) : null
}

export async function listTrashedObjects(store: MusicStore, limit = 100, offset = 0): Promise<MusicObjectSummary[]> {
  const capped = Math.max(1, Math.min(500, Math.trunc(limit)))
  const start = Math.max(0, Math.trunc(offset))
  const { results } = await store.db.prepare(
    `SELECT o.r2_key, o.track_id, o.size, o.format, o.created_at,
            COALESCE(t.title, c.title) AS title,
            COALESCE(t.artists, c.artists) AS artists,
            COALESCE(t.duration_ms, c.duration_ms) AS duration_ms
       FROM music_object o
       LEFT JOIN music_track t ON t.user_id = o.user_id AND t.id = o.track_id
       LEFT JOIN music_track c ON c.id = (
         SELECT t2.id FROM music_track t2
          WHERE t2.user_id = o.user_id AND t2.cover_key = o.r2_key
          ORDER BY (t2.deleted_at IS NOT NULL), t2.created_at DESC LIMIT 1
       )
      WHERE o.user_id = ?1 AND o.deleted_at IS NOT NULL
      ORDER BY o.created_at DESC, o.r2_key DESC LIMIT ?2 OFFSET ?3`,
  ).bind(store.userId, capped, start).all<ObjectRow>()
  return results.map(toObjectSummary)
}

export async function queueCleanup(store: MusicStore, objectKeys: string | readonly string[], now = Date.now()): Promise<number> {
  const keys = (typeof objectKeys === 'string' ? [objectKeys] : [...objectKeys])
    .filter((key) => key.length > 0)
  const unique = [...new Set(keys)]
  if (!unique.length) return 0
  const statements = unique.map((key) => store.db.prepare(
    `INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)`,
  ).bind(key, store.userId, now))
  return store.runStatements(statements)
}

export async function listCleanup(store: MusicStore, limit = 200): Promise<MusicCleanupEntry[]> {
  const capped = Math.max(1, Math.min(500, Math.trunc(limit)))
  const { results } = await store.db.prepare(
    `SELECT object_key, user_id, created_at FROM music_cleanup
      WHERE user_id = ?1 ORDER BY created_at, object_key LIMIT ?2`,
  ).bind(store.userId, capped).all<{ object_key: string; user_id: string; created_at: number }>()
  return results.map((row) => ({ objectKey: row.object_key, userId: row.user_id, createdAt: row.created_at }))
}

export async function dropCleanup(store: MusicStore, objectKey: string): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_cleanup WHERE object_key = ?1 AND user_id = ?2`,
  ).bind(objectKey, store.userId).run()
  return (result.meta.changes ?? 0) > 0
}

export async function removeObject(store: MusicStore, r2Key: string): Promise<boolean> {
  if (await store.isObjectReferenced(r2Key)) return false
  await store.db.batch([
    store.db.prepare(`DELETE FROM music_object WHERE user_id = ?1 AND r2_key = ?2`)
      .bind(store.userId, r2Key),
    store.db.prepare(
      `INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)`,
    ).bind(r2Key, store.userId, Date.now()),
  ])
  return true
}
