import { NotificationPushFanout } from '../assistant/push-fanout'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { MusicDownloadStore } from './download-store'
import { PodcastWatchStore } from './podcast-watch-store'
import { musicProviderFor } from './providers/account'
import { kickMusicQueue } from './queue'
import { MusicStore } from './store'
import { logger } from '../lib/logger'

const CHECK_INTERVAL_MS = 30 * 60_000
const RETRY_INTERVAL_MS = 5 * 60_000
const AUTH_RETRY_INTERVAL_MS = 6 * 60 * 60_000
const DUE_LIMIT = 20
const EPISODE_LIMIT = 5

export interface PodcastUpdateResult {
  checked: number
  episodes: number
  notifications: number
  cached: number
  failed: number
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function notificationId(userId: string, programId: string, episodeId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${userId}:${programId}:${episodeId}`))
  return `podcast-${bytesToHex(new Uint8Array(digest))}`
}

function authFailure(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 401 || error.status === 403 || error.status === 409
  const code = (error as { code?: unknown } | null)?.code
  return code === 'auth_required' || code === 'unauthenticated'
}

export async function cancelPodcastAutoCache(env: Env, userId: string, programId: string): Promise<void> {
  const trackIds = new Set(await new PodcastWatchStore(env.DB, userId).episodeTrackIds(programId))
  if (trackIds.size === 0) return
  const downloads = new MusicDownloadStore(env.DB, userId)
  const tasks = await downloads.list(500)
  for (const task of tasks) {
    if (!trackIds.has(task.trackId) || !['queued', 'running', 'paused'].includes(task.status)) continue
    try {
      await downloads.requestCancel(task.id)
      await kickMusicQueue(env, userId, task.id)
    } catch {
      logger.warn('music/podcast-updates', '[inkstone] Podcast auto-cache cancel could not wake the queue: queue_unavailable')
    }
  }
}

export async function runPodcastUpdateSweep(env: Env, now = Date.now()): Promise<PodcastUpdateResult & { push: Awaited<ReturnType<NotificationPushFanout['flush']>> }> {
  const due = await new PodcastWatchStore(env.DB, '').listDue(now, DUE_LIMIT)
  const pushes = new NotificationPushFanout(env)
  const result: PodcastUpdateResult = { checked: 0, episodes: 0, notifications: 0, cached: 0, failed: 0 }

  for (const watch of due) {
    const store = new MusicStore(env.DB, watch.userId)
    const watches = new PodcastWatchStore(env.DB, watch.userId)
    try {
      const provider = await musicProviderFor(env, watch.userId)
      const detail = await provider.radio(watch.programId, { limit: EPISODE_LIMIT, offset: 0 })
      const baseline = watch.lastCheckedAt === null
      for (const episode of detail.programs.slice(0, EPISODE_LIMIT)) {
        const episodeId = episode.providerId || episode.id
        if (!episodeId || await watches.hasEpisode(watch.programId, episodeId)) continue
        const track = await store.upsertTrack({
          provider: 'netease',
          providerId: episodeId,
          kind: 'podcast',
          title: episode.title,
          artists: episode.artists,
          album: episode.album,
          albumId: episode.albumId,
          coverUrl: episode.coverUrl,
          durationMs: episode.durationMs,
          format: episode.format || 'mp3',
          source: 'netease',
          programId: watch.programId,
        })
        if (baseline) {
          await watches.recordEpisode({
            programId: watch.programId,
            episodeId,
            trackId: track.id,
            notifiedAt: null,
            cacheState: 'skipped',
          })
          continue
        }

        const noticeId = await notificationId(watch.userId, watch.programId, episodeId)
        const statements = [
          env.DB.prepare(
            `INSERT OR IGNORE INTO music_podcast_episode
               (user_id, program_id, episode_id, track_id, notified_at, cache_state, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
          ).bind(
            watch.userId, watch.programId, episodeId, track.id,
            watch.notifyEnabled ? now : null,
            watch.autoCache ? 'pending' : 'skipped',
            now,
          ),
        ]
        if (watch.notifyEnabled) {
          statements.push(env.DB.prepare(
            `INSERT OR IGNORE INTO chat_notifications
               (user_id, id, title, body, link, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
          ).bind(
            watch.userId, noticeId, watch.name.slice(0, 500), episode.title.slice(0, 2_000),
            `podcast:${watch.programId}`, now,
          ))
        }
        const inserted = await env.DB.batch(statements)
        if (!(inserted[0]?.meta.changes ?? 0)) continue
        result.episodes += 1
        if (watch.notifyEnabled) {
          if ((inserted[1]?.meta.changes ?? 0) > 0) {
            pushes.track(watch.userId, noticeId)
            result.notifications += 1
          }
        }
        if (watch.autoCache) {
          try {
            const settings = await store.getSettings()
            const downloads = new MusicDownloadStore(env.DB, watch.userId)
            await downloads.enqueue({ trackId: track.id, quality: settings?.downloadQuality ?? 'exhigh', format: 'auto' })
            await watches.markCacheState(watch.programId, episodeId, 'queued')
            await kickMusicQueue(env, watch.userId)
            result.cached += 1
          } catch {
            await watches.markCacheState(watch.programId, episodeId, 'failed')
            result.failed += 1
            logger.warn('music/podcast-updates', '[inkstone] Podcast auto-cache could not be queued: cache_queue_failed')
          }
        }
      }
      await watches.markChecked(watch.subscriptionId, now + CHECK_INTERVAL_MS)
      result.checked += 1
    } catch (error) {
      const retry = authFailure(error) ? AUTH_RETRY_INTERVAL_MS : RETRY_INTERVAL_MS
      await watches.markChecked(watch.subscriptionId, now + retry, authFailure(error) ? 'auth_required' : 'upstream_failed')
      result.failed += 1
      logger.warn('music/podcast-updates', '[inkstone] Podcast update check failed:', authFailure(error) ? 'auth_required' : 'upstream_failed')
    }
  }

  const push = await pushes.flush()
  return { ...result, push }
}
