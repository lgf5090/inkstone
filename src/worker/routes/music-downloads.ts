/**
 * The download queue surface.
 *
 * A download is a server-side copy into the R2 library, not a file on the reader's device, so these
 * routes only ever name a track this account already saved. Every handler is owner-scoped through the
 * session's `user_id`: a foreign or unknown task id is a 404, and a task in another account is never
 * reported as existing. The bytes are moved by `music/queue.ts`; this file validates the request,
 * checks the quota, records the intent and wakes the queue.
 */
import { Hono } from 'hono'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { AppBindings, Env } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { MusicStore, normalizeMusicLimit, normalizeMusicPage } from '../music/store'
import { assertMusicQuota, discardMusicObjects, requireMusicStorage } from '../music/storage'
import {
  MusicDownloadStore,
  normalizeDownloadFormat,
  normalizeDownloadQuality,
  type MusicDownloadTransition,
} from '../music/download-store'
import { kickMusicQueue, requireMusicQueue } from '../music/queue'
import { isMusicSourceId } from '../music/providers/capabilities'
import { logger } from '../lib/logger'

const DOWNLOAD_ACTIONS = ['pause', 'resume', 'retry', 'cancel'] as const
type DownloadAction = (typeof DOWNLOAD_ACTIONS)[number]

export const musicDownloadRoutes = new Hono<AppBindings>()

musicDownloadRoutes.use('*', requireAuth)

musicDownloadRoutes.get('/', async (c) => {
  const userId = c.get('userId')
  const downloads = new MusicDownloadStore(c.env.DB, userId)
  const page = normalizeMusicPage(c.req.query('page'))
  const limit = normalizeMusicLimit(c.req.query('limit'))
  const [listed, usage] = await Promise.all([
    downloads.listPage(page, limit),
    new MusicStore(c.env.DB, userId).quotaUsage(),
  ])
  // The page's storage gauge must describe the whole account, not the rows on this page.
  return c.json({
    ...listed,
    quota: { usedBytes: usage.bytes, quotaBytes: MUSIC_LIMITS.quotaBytes },
  })
})

musicDownloadRoutes.post('/', async (c) => {
  requireMusicStorage(c.env)
  // Checked before the row exists: a deployment that forgot the binding must not queue a task it can
  // never run. The row would otherwise sit at `queued` with nothing to wake it.
  requireMusicQueue(c.env)

  const userId = c.get('userId')
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const trackId = typeof body.trackId === 'string' && isValidId(body.trackId) ? body.trackId : null
  if (!trackId) throw ApiError.badRequest('A track id is required')
  const quality = normalizeDownloadQuality(body.quality)
  const format = normalizeDownloadFormat(body.format)

  const musicStore = new MusicStore(c.env.DB, userId)
  const track = await musicStore.getTrack(trackId)
  if (!track) throw ApiError.notFound('Track not found')
  if (!isMusicSourceId(track.provider)) {
    throw new ApiError(409, 'conflict', 'This track has no downloadable source')
  }

  // The provider's own size is the closest estimate available before the first byte arrives; without
  // it the check still refuses an account that has no room left at all. Completion checks again.
  const expected = track.size && track.size > 0 ? track.size : 1
  await assertMusicQuota(musicStore, expected)

  const downloads = new MusicDownloadStore(c.env.DB, userId)
  const { download, created } = await downloads.enqueue({ trackId, quality, format })
  // Asking again for a task that already failed or was canceled is a fresh intent to save the track,
  // not a no-op: reset the row so the queue runs it again instead of answering with a dead task.
  const current = !created && (download.status === 'failed' || download.status === 'canceled')
    ? (await downloads.requestRetry(download.id)).download ?? download
    : download
  if (current.status === 'queued') await kickMusicQueue(c.env, userId, current.id)
  return c.json({ download: current }, created ? 201 : 200)
})

musicDownloadRoutes.patch('/:id', async (c) => {
  const id = downloadId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const action = downloadAction(body.action)
  const userId = c.get('userId')
  const downloads = new MusicDownloadStore(c.env.DB, userId)

  const result = await applyAction(downloads, id, action)
  if (!result.download) throw ApiError.notFound('Download not found')
  if (!result.changed) {
    throw ApiError.conflict(`The download is ${result.download.status} and cannot ${action} now`)
  }

  if (action === 'resume' || action === 'retry') {
    await kickMusicQueue(c.env, userId, id)
  } else if (action === 'cancel') {
    await nudgeQueue(c.env, userId, id)
  }
  return c.json({ download: result.download })
})

musicDownloadRoutes.delete('/:id', async (c) => {
  const id = downloadId(c.req.param('id'))
  const userId = c.get('userId')
  const downloads = new MusicDownloadStore(c.env.DB, userId)
  const removed = await downloads.remove(id)
  if (!removed.deleted) throw ApiError.notFound('Download not found')

  // The row is gone first. The object stays when a track or another task still names the key; the
  // ledger decides that, and a failed delete is queued for the maintenance sweep rather than hidden.
  if (removed.r2Key) {
    const musicStore = new MusicStore(c.env.DB, userId)
    if (await musicStore.removeObject(removed.r2Key)) {
      if (await discardMusicObjects(c.env, musicStore, [removed.r2Key])) {
        await musicStore.dropCleanup(removed.r2Key).catch((error: unknown) => {
          logger.warn('routes/music-downloads', '[inkstone] Removed download cleanup could not be marked done:', error)
        })
      }
    }
  }
  // A paused task can own a parked R2 multipart session; the row is gone, so wake the queue once to
  // release it instead of waiting for the bucket's lifecycle rule.
  await nudgeQueue(c.env, userId, id)
  return c.json({ ok: true })
})

function downloadId(value: string | undefined): string {
  if (!value || !isValidId(value)) throw ApiError.notFound('Download not found')
  return value
}

function downloadAction(value: unknown): DownloadAction {
  if (typeof value === 'string' && (DOWNLOAD_ACTIONS as readonly string[]).includes(value)) {
    return value as DownloadAction
  }
  throw ApiError.badRequest('The download action is not supported')
}

async function applyAction(
  downloads: MusicDownloadStore,
  id: string,
  action: DownloadAction,
): Promise<MusicDownloadTransition> {
  switch (action) {
    case 'pause':
      return await downloads.requestPause(id)
    case 'resume':
      return await downloads.requestResume(id)
    case 'retry':
      return await downloads.requestRetry(id)
    case 'cancel':
      return await downloads.requestCancel(id)
  }
}

/**
 * Canceling is already done once the row says so. Waking the queue only releases a parked multipart
 * earlier; a queue that cannot be reached leaves that to the alarm already running the task.
 */
async function nudgeQueue(
  env: Env,
  userId: string,
  downloadId: string,
): Promise<void> {
  try {
    await kickMusicQueue(env, userId, downloadId)
  } catch (error) {
    logger.warn('routes/music-downloads', '[inkstone] Music download cancel could not wake the queue:', error)
  }
}
