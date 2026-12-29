/**
 * The music cloud: R2 usage, the WebDAV folder the account backs up, and the writes that turn a
 * remote file into a library reference.
 *
 * An import registers metadata only — the audio stays on the reader's WebDAV server, `r2_key` is
 * null and nothing is copied — so it costs no R2 quota and a later deletion of the remote file is a
 * separate, explicit action. Uploads go the other way: one file, at most 64 MB, into the folder the
 * reader is looking at. Every path is normalised relative to the configured music folder; a caller
 * can name a child of it, never an address or a parent segment.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { MusicStore } from '../music/store'
import { musicDriveAlistRoutes } from './music-drive-alist'
import { musicDriveR2Routes } from './music-drive-r2'
import { musicDriveSubsonicRoutes } from './music-drive-subsonic'
import { musicDriveTransferRoutes } from './music-drive-transfer'
import { musicDriveWebdavRoutes } from './music-drive-webdav'

export const musicDriveRoutes = new Hono<AppBindings>()

musicDriveRoutes.get('/', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const [quota, breakdown, mounts] = await Promise.all([
    store.quotaUsage(),
    store.quotaBreakdown(),
    store.listMounts(),
  ])
  const settings = await store.getSettings()
  return c.json({
    r2: { bytes: quota.bytes, objects: quota.count, breakdown },
    webdav: { configured: Boolean(settings?.cloudWebdavTargetId) },
    mounts: mounts.length,
  })
})

musicDriveRoutes.route('/', musicDriveR2Routes)
musicDriveRoutes.route('/', musicDriveWebdavRoutes)
musicDriveRoutes.route('/', musicDriveTransferRoutes)
musicDriveRoutes.route('/', musicDriveAlistRoutes)
musicDriveRoutes.route('/subsonic', musicDriveSubsonicRoutes)
