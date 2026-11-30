import type { MusicPodcastWatch } from '@shared/music/model'

export interface PodcastWatchDue {
  userId: string
  subscriptionId: string
  programId: string
  name: string
  notifyEnabled: boolean
  autoCache: boolean
  lastCheckedAt: number | null
}

interface WatchRow {
  subscription_id: string
  program_id: string
  name: string
  cover_url: string
  notify_enabled: number
  auto_cache: number
  next_check_at: number
  last_checked_at: number | null
  last_error: string
}

export class PodcastWatchStore {
  constructor(private readonly db: D1Database, private readonly userId: string) {}

  async list(): Promise<MusicPodcastWatch[]> {
    const { results } = await this.db.prepare(
      `SELECT s.id AS subscription_id, s.provider_id AS program_id, s.name, s.cover_url,
              COALESCE(w.notify_enabled, 0) AS notify_enabled,
              COALESCE(w.auto_cache, 0) AS auto_cache,
              COALESCE(w.next_check_at, 0) AS next_check_at,
              w.last_checked_at, COALESCE(w.last_error, '') AS last_error
         FROM music_subscription s
         LEFT JOIN music_podcast_watch w
           ON w.user_id = s.user_id AND w.subscription_id = s.id
        WHERE s.user_id = ?1 AND s.kind = 'radio'
        ORDER BY s.created_at DESC, s.id DESC`,
    ).bind(this.userId).all<WatchRow>()
    return results.map((row) => ({
      subscriptionId: row.subscription_id,
      programId: row.program_id,
      name: row.name,
      coverUrl: row.cover_url,
      notifyEnabled: row.notify_enabled === 1,
      autoCache: row.auto_cache === 1,
      nextCheckAt: row.next_check_at,
      lastCheckedAt: row.last_checked_at,
      lastError: row.last_error,
    }))
  }

  async update(subscriptionId: string, patch: { notifyEnabled?: boolean; autoCache?: boolean }): Promise<MusicPodcastWatch | null> {
    const subscription = await this.db.prepare(
      `SELECT id FROM music_subscription WHERE user_id = ?1 AND id = ?2 AND kind = 'radio'`,
    ).bind(this.userId, subscriptionId).first<{ id: string }>()
    if (!subscription) return null
    const now = Date.now()
    await this.db.prepare(
      `INSERT INTO music_podcast_watch
         (user_id, subscription_id, notify_enabled, auto_cache, next_check_at, updated_at)
       VALUES (?1, ?2, COALESCE(?3, 0), COALESCE(?4, 0), 0, ?5)
       ON CONFLICT(user_id, subscription_id) DO UPDATE SET
         notify_enabled = COALESCE(?3, music_podcast_watch.notify_enabled),
         auto_cache = COALESCE(?4, music_podcast_watch.auto_cache),
         next_check_at = 0,
         updated_at = ?5`,
    ).bind(
      this.userId,
      subscriptionId,
      patch.notifyEnabled === undefined ? null : patch.notifyEnabled ? 1 : 0,
      patch.autoCache === undefined ? null : patch.autoCache ? 1 : 0,
      now,
    ).run()
    return (await this.list()).find((entry) => entry.subscriptionId === subscriptionId) ?? null
  }

  async delete(subscriptionId: string): Promise<void> {
    await this.db.prepare('DELETE FROM music_podcast_watch WHERE user_id = ?1 AND subscription_id = ?2')
      .bind(this.userId, subscriptionId).run()
  }

  async listDue(now: number, limit: number): Promise<PodcastWatchDue[]> {
    const { results } = await this.db.prepare(
      `SELECT w.user_id, w.subscription_id, s.provider_id, s.name,
              w.notify_enabled, w.auto_cache, w.last_checked_at
         FROM music_podcast_watch w
         JOIN music_subscription s
           ON s.user_id = w.user_id AND s.id = w.subscription_id AND s.kind = 'radio'
        WHERE w.next_check_at <= ?1
        ORDER BY w.next_check_at, w.user_id, w.subscription_id
        LIMIT ?2`,
    ).bind(now, Math.max(1, Math.min(100, Math.trunc(limit)))).all<{
      user_id: string
      subscription_id: string
      provider_id: string
      name: string
      notify_enabled: number
      auto_cache: number
      last_checked_at: number | null
    }>()
    return results.map((row) => ({
      userId: row.user_id,
      subscriptionId: row.subscription_id,
      programId: row.provider_id,
      name: row.name,
      notifyEnabled: row.notify_enabled === 1,
      autoCache: row.auto_cache === 1,
      lastCheckedAt: row.last_checked_at,
    }))
  }

  async markChecked(subscriptionId: string, nextCheckAt: number, lastError = ''): Promise<void> {
    const now = Date.now()
    await this.db.prepare(
      `UPDATE music_podcast_watch
          SET next_check_at = ?3, last_checked_at = ?4, last_error = ?5, updated_at = ?4
        WHERE user_id = ?1 AND subscription_id = ?2`,
    ).bind(this.userId, subscriptionId, nextCheckAt, now, lastError).run()
  }

  async episodeTrackIds(programId: string): Promise<string[]> {
    const { results } = await this.db.prepare(
      'SELECT track_id FROM music_podcast_episode WHERE user_id = ?1 AND program_id = ?2',
    ).bind(this.userId, programId).all<{ track_id: string }>()
    return results.map((row) => row.track_id)
  }

  async hasEpisode(programId: string, episodeId: string): Promise<boolean> {
    const row = await this.db.prepare(
      'SELECT 1 AS hit FROM music_podcast_episode WHERE user_id = ?1 AND program_id = ?2 AND episode_id = ?3',
    ).bind(this.userId, programId, episodeId).first<{ hit: number }>()
    return Boolean(row)
  }

  async recordEpisode(input: {
    programId: string
    episodeId: string
    trackId: string
    notifiedAt: number | null
    cacheState: 'skipped' | 'pending' | 'queued' | 'cached' | 'failed'
  }): Promise<boolean> {
    const now = Date.now()
    const result = await this.db.prepare(
      `INSERT OR IGNORE INTO music_podcast_episode
         (user_id, program_id, episode_id, track_id, notified_at, cache_state, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
    ).bind(
      this.userId, input.programId, input.episodeId, input.trackId,
      input.notifiedAt, input.cacheState, now,
    ).run()
    return (result.meta.changes ?? 0) > 0
  }

  async markCacheState(programId: string, episodeId: string, state: 'pending' | 'queued' | 'cached' | 'failed'): Promise<void> {
    await this.db.prepare(
      `UPDATE music_podcast_episode SET cache_state = ?3, updated_at = ?4
        WHERE user_id = ?1 AND program_id = ?2 AND episode_id = ?5`,
    ).bind(this.userId, programId, state, Date.now(), episodeId).run()
  }
}
