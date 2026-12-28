/**
 * R2 object listing, trash and deletion routes under /api/music/drive.
 */
import { Hono } from 'hono'
import type { MusicDriveBatchResult, MusicDriveR2Entry, MusicDriveR2Listing, MusicDriveR2MoveResult } from '@shared/music/api'
import { ApiError } from '../lib/errors'
import { normalizeDisplayName, normalizeFolderPath } from '../music/r2-names'
import type { AppBindings } from '../env'
import { readJson } from '../lib/request'
import { r2TrashImpact } from '../music/r2-impact'
import { purgeR2Objects, restoreR2Objects, trashR2Objects } from '../music/r2-trash'
import { MusicDownloadStore } from '../music/download-store'
import { MusicStore, normalizeMusicPage } from '../music/store'
import { deleteMusicObjects } from '../music/storage'
import { logger } from '../lib/logger'
import { IMPORT_BODY_LIMIT, objectKeys } from './music-drive-shared'

export const musicDriveR2Routes = new Hono<AppBindings>()

function toDriveEntry(object: Awaited<ReturnType<MusicStore['listObjects']>>[number]): MusicDriveR2Entry {
  return {
    key: object.r2Key,
    trackId: object.trackId,
    title: object.title ?? object.r2Key.split('/').pop() ?? object.r2Key,
    displayName: object.displayName ?? '',
    folderPath: object.folderPath ?? '',
    artists: object.artists.map((artist) => artist.name).filter(Boolean),
    format: object.format,
    size: object.size,
    createdAt: object.createdAt,
  }
}

/** The account's R2 objects in one logical directory, with the track snapshot that names each one. */
musicDriveR2Routes.get('/r2', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const dir = normalizeFolderPath(c.req.query('dir') ?? '', true)
  if (dir === null) throw new ApiError(400, 'music_invalid_folder', 'The folder path is invalid.')
  const limitParam = Number(c.req.query('limit') ?? 500)
  const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(500, Math.trunc(limitParam))) : 500
  const sortParam = c.req.query('sort')
  const sort = sortParam === 'name' || sortParam === 'size' ? sortParam : 'created'
  const order = c.req.query('order') === 'asc' ? 'asc' : 'desc'
  const query = (c.req.query('q') ?? '').trim().slice(0, 120)
  const objects = await store.listObjects(limit, (page - 1) * limit, dir, { query, sort, order })
  const result: MusicDriveR2Listing = {
    entries: objects.map(toDriveEntry),
    dir,
    folders: await store.listFolders(),
    truncated: objects.length >= limit,
    page,
  }
  return c.json(result)
})

musicDriveR2Routes.get('/r2/trash', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const query = (c.req.query('q') ?? '').trim().slice(0, 120)
  const objects = await store.listTrashedObjects(500, (page - 1) * 500, { query })
  const result: MusicDriveR2Listing = {
    entries: objects.map(toDriveEntry),
    folders: [],
    truncated: objects.length >= 500,
    page,
  }
  return c.json(result)
})

/** Renames the logical display name of one active object without touching its R2 key. */
musicDriveR2Routes.patch('/r2/objects', async (c) => {
  const body = await readJson<{ key?: unknown; displayName?: unknown }>(c, IMPORT_BODY_LIMIT)
  const key = typeof body.key === 'string' ? body.key : ''
  const displayName = normalizeDisplayName(body.displayName)
  if (!key) throw new ApiError(400, 'music_invalid_key', 'A file key is required.')
  if (!displayName) throw new ApiError(400, 'music_invalid_name', 'Enter a file name without slashes or control characters.')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const updated = await store.renameObject(key, displayName)
  if (!updated) throw new ApiError(404, 'music_object_missing', 'The file no longer exists.')
  return c.json({ ok: true, displayName })
})

/** Moves active objects into a logical folder; the physical R2 key stays unchanged. */
musicDriveR2Routes.post('/r2/move', async (c) => {
  const body = await readJson<{ keys?: unknown; targetDir?: unknown }>(c, IMPORT_BODY_LIMIT)
  const targetDir = normalizeFolderPath(body.targetDir ?? '', true)
  if (targetDir === null) throw new ApiError(400, 'music_invalid_folder', 'The folder path is invalid.')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const keys = Array.isArray(body.keys)
    ? body.keys.filter((key): key is string => typeof key === 'string' && key.length > 0)
    : []
  const result: MusicDriveR2MoveResult = await store.moveObjects(keys, targetDir)
  return c.json(result)
})

/** Creates an empty logical folder visible in the cloud drive listing. */
musicDriveR2Routes.post('/r2/folders', async (c) => {
  const body = await readJson<{ path?: unknown }>(c, IMPORT_BODY_LIMIT)
  const path = normalizeFolderPath(body.path)
  if (!path) throw new ApiError(400, 'music_invalid_folder', 'Enter a folder name without empty segments or "..".')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  await store.createFolder(path)
  return c.json({ ok: true, path })
})

/** Deletes an empty logical folder; folders that still contain files are rejected. */
musicDriveR2Routes.delete('/r2/folders', async (c) => {
  const body = await readJson<{ path?: unknown }>(c, IMPORT_BODY_LIMIT)
  const path = normalizeFolderPath(body.path)
  if (!path) throw new ApiError(400, 'music_invalid_folder', 'Enter a folder name without empty segments or "..".')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const deleted = await store.deleteFolder(path)
  if (!deleted) throw new ApiError(409, 'conflict', 'Only empty folders can be deleted.')
  return c.json({ ok: true })
})

musicDriveR2Routes.post('/r2/trash', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  return c.json(await trashR2Objects(c.env, c.get('userId'), objectKeys(body.keys)))
})

musicDriveR2Routes.post('/r2/restore', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  return c.json(await restoreR2Objects(c.env, c.get('userId'), objectKeys(body.keys)))
})

musicDriveR2Routes.post('/r2/purge', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  return c.json(await purgeR2Objects(c.env, c.get('userId'), objectKeys(body.keys)))
})

/** Read-only preview of what trashing or purging the selected keys would touch. */
musicDriveR2Routes.post('/r2/impact', async (c) => {
  const body = await readJson<{ keys?: unknown; action?: unknown }>(c, IMPORT_BODY_LIMIT)
  const action = body.action === 'trash' ? 'trash' : 'purge'
  return c.json(await r2TrashImpact(c.env, c.get('userId'), objectKeys(body.keys), action))
})

/** Delete objects, and the library tracks that name them, when nothing else still references them. */
musicDriveR2Routes.post('/r2/delete', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  const keys = objectKeys(body.keys)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const result: MusicDriveBatchResult = { removed: [], skipped: [] }
  for (const key of keys) {
    try {
      const object = await store.getObject(key)
      if (!object) {
        result.skipped.push({ path: key, reason: 'missing' })
        continue
      }
      const track = object.trackId ? await store.getTrack(object.trackId) : null
      if (track && track.r2Key === key) {
        const deleted = await store.deleteTrack(track.id)
        if (!deleted.deleted) {
          result.skipped.push({ path: key, reason: 'failed' })
          continue
        }
        if (!deleted.queuedObjects.includes(key)) {
          result.skipped.push({ path: key, reason: 'referenced' })
          continue
        }
        await deleteMusicObjects(c.env, store, deleted.queuedObjects)
        for (const queued of deleted.queuedObjects) await store.dropCleanup(queued)
        result.removed.push(key)
        continue
      }
      // A cache object (a download) leaves its track snapshot alone; only the file and its task go.
      const downloadId = await store.findDownloadByObjectKey(key)
      if (downloadId) await new MusicDownloadStore(c.env.DB, c.get('userId')).remove(downloadId)
      if (!(await store.removeObject(key))) {
        result.skipped.push({ path: key, reason: 'referenced' })
        continue
      }
      await deleteMusicObjects(c.env, store, [key])
      await store.dropCleanup(key)
      result.removed.push(key)
    } catch (error) {
      logger.warn('routes/music-drive', '[inkstone] R2 object could not be deleted:', error)
      result.skipped.push({ path: key, reason: 'failed' })
    }
  }
  return c.json(result)
})
