import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { deleteMusicObjects } from './storage'
import { MusicStore } from './store'

export interface MusicR2TrashResult {
  removed: string[]
  skipped: Array<{ key: string, reason: 'missing' | 'not_trashed' | 'failed' }>
}

export async function trashR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const store = new MusicStore(env.DB, userId)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  const now = Date.now()
  for (const key of keys) {
    const object = await store.getObject(key)
    if (!object) {
      skipped.push({ key, reason: 'missing' })
      continue
    }
    const track = object.trackId ? await store.getTrack(object.trackId, true) : null
    await env.DB.batch([
      env.DB.prepare('UPDATE music_object SET deleted_at = ?2 WHERE user_id = ?1 AND r2_key = ?3 AND deleted_at IS NULL')
        .bind(userId, now, key),
      ...(track?.r2Key === key
        ? [env.DB.prepare('UPDATE music_track SET deleted_at = ?2 WHERE user_id = ?1 AND id = ?3 AND deleted_at IS NULL')
          .bind(userId, now, track.id)]
        : []),
    ])
    removed.push(key)
  }
  return { removed, skipped }
}

export async function restoreR2Objects(env: Env, userId: string, keys: readonly string[]): Promise<MusicR2TrashResult> {
  const store = new MusicStore(env.DB, userId)
  const removed: string[] = []
  const skipped: MusicR2TrashResult['skipped'] = []
  for (const key of keys) {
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
    await env.DB.batch([
      env.DB.prepare('UPDATE music_object SET deleted_at = NULL WHERE user_id = ?1 AND r2_key = ?2')
        .bind(userId, key),
      ...(object.trackId
        ? [env.DB.prepare('UPDATE music_track SET deleted_at = NULL WHERE user_id = ?1 AND id = ?2')
          .bind(userId, object.trackId)]
        : []),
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
  for (const key of keys) {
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
    if (object.trackId) {
      const track = await store.getTrack(object.trackId, true)
      if (track) {
        await env.DB.prepare('UPDATE music_track SET deleted_at = NULL WHERE user_id = ?1 AND id = ?2')
          .bind(userId, track.id).run()
        const deleted = await store.deleteTrack(track.id)
        if (!deleted.deleted) throw new Error('music_trash_purge_track_failed')
        for (const queuedKey of deleted.queuedObjects) queued.add(queuedKey)
        continue
      }
    }
    if (!(await store.removeObject(key))) throw new Error('music_trash_purge_referenced')
    queued.add(key)
  }
  try {
    await deleteMusicObjects(env, store, [...queued])
    for (const key of queued) await store.dropCleanup(key)
    removed.push(...queued)
  } catch {
    for (const key of queued) skipped.push({ key, reason: 'failed' })
    throw new ApiError(502, 'music_storage_unavailable', 'Some trashed files could not be deleted. They will be retried by maintenance.')
  }
  return { removed, skipped }
}
