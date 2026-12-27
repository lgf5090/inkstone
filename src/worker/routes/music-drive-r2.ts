/**
 * R2 object listing, trash and deletion routes under /api/music/drive.
 */
import { Hono } from 'hono'
import { type MusicDriveBatchResult, type MusicDriveR2Listing } from '@shared/music/api'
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

/** The account's R2 objects, with the track snapshot that names each one when it still exists. */
musicDriveR2Routes.get('/r2', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const objects = await store.listObjects(500, (page - 1) * 500)
  const result: MusicDriveR2Listing = {
    entries: objects.map((object) => ({
      key: object.r2Key,
      trackId: object.trackId,
      title: object.title ?? object.r2Key.split('/').pop() ?? object.r2Key,
      artists: object.artists.map((artist) => artist.name).filter(Boolean),
      format: object.format,
      size: object.size,
      createdAt: object.createdAt,
    })),
    truncated: objects.length >= 500,
    page,
  }
  return c.json(result)
})

musicDriveR2Routes.get('/r2/trash', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const objects = await store.listTrashedObjects(500, (page - 1) * 500)
  const result: MusicDriveR2Listing = {
    entries: objects.map((object) => ({
      key: object.r2Key,
      trackId: object.trackId,
      title: object.title ?? object.r2Key.split('/').pop() ?? object.r2Key,
      artists: object.artists.map((artist) => artist.name).filter(Boolean),
      format: object.format,
      size: object.size,
      createdAt: object.createdAt,
    })),
    truncated: objects.length >= 500,
    page,
  }
  return c.json(result)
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
