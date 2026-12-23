/**
 * The music download queue Durable Object: one object per account, one alarm scheduling slices.
 *
 * Storage and alarms live here; the slice engine lives in `download-engine`. The object keeps each
 * task's multipart cursor in its own storage and rotates parallel slots by least recently advanced.
 */
import { STALE_RUNNING_MS, NEXT_SLICE_DELAY_MS, RETRY_DELAY_MS, CURSOR_TTL_MS, USER_ID_KEY, ACTIVE_KEY, CURSORS_KEY, runMusicDownloadSlice, abortMultipart } from './download-engine'
import type { MusicDownloadCursor, MusicSliceOutcome, MusicSliceResult } from './download-engine'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { evaluateInternalGuard } from '../lib/internal-auth'
import { MusicDownloadStore } from './download-store'
import { MusicStore } from './store'
import { musicProviderFor } from './providers/account'
import { requireMusicBucket } from './storage'
import { logger } from '../lib/logger'

export {
  MUSIC_DOWNLOAD_SLICE_BYTES,
  resolveDownloadFormat,
  runMusicDownloadSlice,
  type MusicDownloadCursor,
  type MusicSliceOutcome,
  type MusicSliceInput,
  type MusicSliceResult,
} from './download-engine'

function musicQueueNamespace(env: Env): DurableObjectNamespace | null {
  return env.MUSIC_QUEUE ?? null
}

/** A deployment without the queue cannot download, and says so instead of queueing a task forever. */
export function requireMusicQueue(env: Env): DurableObjectNamespace {
  const namespace = musicQueueNamespace(env)
  if (!namespace) {
    throw new ApiError(
      503,
      'music_storage_unavailable',
      'Music downloads require the MUSIC_QUEUE Durable Object binding.',
    )
  }
  return namespace
}

/**
 * Wake the account's queue. `downloadId` names the task a resume, retry or cancel is about; without
 * it the queue simply continues with whatever it was doing, or takes the next queued task.
 */
export async function kickMusicQueue(env: Env, userId: string, downloadId?: string): Promise<void> {
  const namespace = requireMusicQueue(env)
  let response: Response
  try {
    const stub = namespace.get(namespace.idFromName(userId))
    response = await stub.fetch('https://music-queue.internal/kick', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.DO_AUTH_KEY ? { 'X-Inkstone-Internal': env.DO_AUTH_KEY } : {}),
      },
      body: JSON.stringify({ action: 'kick', userId, ...(downloadId ? { downloadId } : {}) }),
    })
  } catch (error) {
    logger.warn('music/queue', '[inkstone] Music queue could not be notified:', error)
    throw new ApiError(502, 'music_storage_unavailable', 'The download queue could not be notified')
  }
  if (!response.ok) {
    logger.warn('music/queue', '[inkstone] Music queue refused a kick:', response.status)
    throw new ApiError(502, 'music_storage_unavailable', 'The download queue could not be notified')
  }
}

/**
 * The account's download queue. The object id is the account id, so one reader's slices are serial and
 * two readers cannot observe each other's queue; every row it touches is still scoped by `user_id`.
 */
export class MusicQueue implements DurableObject {
  constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const guard = evaluateInternalGuard(this.env, request)
    if (guard === 'denied') return new Response('Unauthorized', { status: 401 })
    if (guard === 'misconfigured') return new Response('DO_AUTH_KEY is set but empty', { status: 500 })

    const url = new URL(request.url)
    if (request.method !== 'POST' || url.pathname !== '/kick') {
      return new Response('Unknown path', { status: 404 })
    }

    let body: { action?: unknown; userId?: unknown; downloadId?: unknown }
    try {
      body = await request.json() as typeof body
    } catch {
      return new Response('Invalid kick body', { status: 400 })
    }
    if (body.action !== 'kick' || !isValidId(body.userId)) {
      return new Response('Invalid kick body', { status: 400 })
    }
    const userId = body.userId
    const known = await this.state.storage.get<string>(USER_ID_KEY)
    if (known && known !== userId) return new Response('Queue id mismatch', { status: 409 })

    await this.state.storage.put(USER_ID_KEY, userId)
    if (typeof body.downloadId === 'string' && isValidId(body.downloadId)) {
      await this.state.storage.put(ACTIVE_KEY, body.downloadId)
    }
    await this.ensureAlarm()
    return new Response(null, { status: 204 })
  }

  async alarm(): Promise<void> {
    const userId = await this.state.storage.get<string>(USER_ID_KEY)
    if (!userId || !isValidId(userId)) return

    const activeId = (await this.state.storage.get<string>(ACTIVE_KEY)) ?? null
    const cursors = (await this.state.storage.get<Record<string, MusicDownloadCursor>>(CURSORS_KEY)) ?? {}
    const downloads = new MusicDownloadStore(this.env.DB, userId)
    const musicStore = new MusicStore(this.env.DB, userId)

    let results: MusicSliceResult[]
    try {
      await downloads.requeueStale(STALE_RUNNING_MS)
      const settings = await musicStore.getSettings()
      const concurrency = Math.max(1, Math.min(5, settings?.downloadConcurrency ?? 1))
      // Rotate by the least recently advanced cursor. Keeping the active task first would let a long
      // download hold every slot while later tasks waited forever.
      const cursorIds = Object.keys(cursors)
        .filter((id) => Boolean(cursors[id]))
        .sort((left, right) => (cursors[left]!.updatedAt - cursors[right]!.updatedAt) || left.localeCompare(right))
      const cursorStatuses = await Promise.all(cursorIds.map(async (id) => ({
        id,
        status: (await downloads.get(id))?.status,
      })))
      const paused = new Set(cursorStatuses.filter((entry) => entry.status === 'paused').map((entry) => entry.id))
      const runnableCursorIds = cursorIds.filter((id) => !paused.has(id)).slice(0, concurrency)
      if (runnableCursorIds.length === 0 && !(await downloads.hasQueued())) {
        await this.remember([], cursors)
        return
      }
      const resolveProvider = async (track: { provider: string }): Promise<Awaited<ReturnType<typeof musicProviderFor>>> => {
        const source = track.provider
        if (!['netease', 'qq', 'kugou', 'bilibili', 'subsonic'].includes(source)) {
          throw new Error('This track has no downloadable source')
        }
        return await musicProviderFor(this.env, userId, { source: source as 'netease' | 'qq' | 'kugou' | 'bilibili' | 'subsonic' })
      }
      const jobs = runnableCursorIds.map((id) => runMusicDownloadSlice({
        env: this.env,
        userId,
        resolveProvider,
        downloads,
        musicStore,
        cursor: cursors[id]!,
        preferredId: null,
        settings,
      }))
      for (let slot = runnableCursorIds.length; slot < concurrency; slot += 1) {
        jobs.push(runMusicDownloadSlice({
          env: this.env,
          userId,
          resolveProvider,
          downloads,
          musicStore,
          cursor: null,
          preferredId: slot === runnableCursorIds.length ? activeId : null,
          settings,
        }))
      }
      const settled = await Promise.allSettled(jobs)
      results = settled.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : [])
      const rejected = settled.some((entry) => entry.status === 'rejected')
      if (rejected) {
        logger.warn('music/queue', '[inkstone] One music download slice failed before it could record an outcome')
      }
      await this.remember(results, cursors)
      if (rejected) {
        await this.state.storage.setAlarm(Date.now() + RETRY_DELAY_MS)
        return
      }
    } catch (error) {
      // Nothing task-level reached a row: D1, R2 or the vault failed before the slices could decide.
      // The cursors are kept as they were, and the queue tries again after the retry delay.
      logger.warn('music/queue', '[inkstone] Music download queue could not run a slice:', error)
      await this.state.storage.setAlarm(Date.now() + RETRY_DELAY_MS)
      return
    }

    if (results.some((result) => result.outcome === 'idle') && await downloads.hasQueued()) {
      // A queued head can lose the claim race to a pause/cancel between select and update. Retry
      // soon instead of treating the whole queue as empty.
      await this.state.storage.setAlarm(Date.now() + RETRY_DELAY_MS)
      return
    }
    const delays = results
      .map((result) => nextSliceDelay(result.outcome))
      .filter((delay): delay is number => delay !== null)
    if (delays.length === 0) return
    await this.state.storage.setAlarm(Date.now() + Math.min(...delays))
  }

  /** Keep or release every task's cursor after a parallel alarm. */
  private async remember(
    results: readonly MusicSliceResult[],
    cursors: Record<string, MusicDownloadCursor>,
  ): Promise<void> {
    const now = Date.now()
    for (const [id, cursor] of Object.entries(cursors)) {
      if (now - cursor.updatedAt <= CURSOR_TTL_MS) continue
      await abortMultipart(requireMusicBucket(this.env), cursor)
      delete cursors[id]
    }
    let active: string | null = null
    for (const result of results) {
      if (!result.downloadId) continue
      if (result.cursor) {
        cursors[result.downloadId] = { ...result.cursor, updatedAt: Date.now() }
        if (result.outcome === 'progress' && !active) active = result.downloadId
      } else {
        delete cursors[result.downloadId]
        if (result.outcome === 'progress' && !active) active = result.downloadId
      }
    }
    await this.state.storage.put(CURSORS_KEY, cursors)
    if (active) await this.state.storage.put(ACTIVE_KEY, active)
    else await this.state.storage.delete(ACTIVE_KEY)
  }

  private async ensureAlarm(): Promise<void> {
    if ((await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(Date.now() + NEXT_SLICE_DELAY_MS)
    }
  }
}

/** How soon the next alarm should run, or null when the queue has nothing left to do. */
function nextSliceDelay(outcome: MusicSliceOutcome): number | null {
  switch (outcome) {
    case 'idle':
      return null
    case 'failed':
      return RETRY_DELAY_MS
    case 'progress':
    case 'completed':
    case 'paused':
    case 'canceled':
      return NEXT_SLICE_DELAY_MS
  }
}
