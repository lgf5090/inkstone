import type {
  MusicPodcastLaterItem,
  MusicPodcastProgressItem,
  MusicPodcastStats,
} from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'

export const MUSIC_PODCAST_PROGRESS_MAX_MS = 7 * 24 * 60 * 60 * 1_000
const PODCAST_FINISHED_TOLERANCE_MS = 1_000
const PODCAST_LIST_LIMIT_MAX = 200
const PODCAST_RECENT_LIMIT = 12

export interface MusicPodcastProgress {
  programId: string
  positionMs: number
  durationMs: number
  listened: boolean
  updatedAt: number
  track?: MusicTrack
}

interface ProgressRow {
  program_id: string
  position_ms: number
  duration_ms: number
  track_snapshot: string
  updated_at: number
}

interface LaterRow {
  program_id: string
  track_snapshot: string
  added_at: number
}

function parseTrackSnapshot(raw: string): MusicTrack | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const track = parsed as Partial<MusicTrack>
    if (
      typeof track.id !== 'string'
      || typeof track.provider !== 'string'
      || typeof track.providerId !== 'string'
      || typeof track.title !== 'string'
      || !Array.isArray(track.artists)
    ) return null
    return track as MusicTrack
  } catch {
    // A corrupt JSON snapshot cannot be played; the caller skips that row rather than failing the list.
    return null
  }
}

function listened(positionMs: number, durationMs: number): boolean {
  return durationMs > 0 && positionMs >= durationMs - PODCAST_FINISHED_TOLERANCE_MS
}

function progressItem(row: ProgressRow): MusicPodcastProgressItem | null {
  const track = parseTrackSnapshot(row.track_snapshot)
  if (!track) return null
  return {
    programId: row.program_id,
    positionMs: row.position_ms,
    durationMs: row.duration_ms,
    listened: listened(row.position_ms, row.duration_ms),
    updatedAt: row.updated_at,
    track,
  }
}

function progressOfRow(row: ProgressRow): MusicPodcastProgress {
  const track = parseTrackSnapshot(row.track_snapshot)
  return {
    programId: row.program_id,
    positionMs: row.position_ms,
    durationMs: row.duration_ms,
    listened: listened(row.position_ms, row.duration_ms),
    updatedAt: row.updated_at,
    ...(track ? { track } : {}),
  }
}

export class MusicPodcastProgressStore {
  constructor(private readonly db: D1Database, private readonly userId: string) {}

  async get(programId: string): Promise<MusicPodcastProgress | null> {
    const row = await this.db.prepare(
      `SELECT program_id, position_ms, duration_ms, track_snapshot, updated_at
         FROM music_podcast_progress WHERE user_id = ?1 AND program_id = ?2`,
    ).bind(this.userId, programId).first<ProgressRow>()
    return row ? progressOfRow(row) : null
  }

  async save(
    programId: string,
    positionMs: number,
    durationMs: number,
    track?: MusicTrack | null,
  ): Promise<MusicPodcastProgress> {
    const position = Math.max(0, Math.trunc(positionMs))
    const duration = Math.max(0, Math.trunc(durationMs))
    const updatedAt = Date.now()
    const snapshot = track ? JSON.stringify(track) : ''
    await this.db.prepare(
      `INSERT INTO music_podcast_progress (user_id, program_id, position_ms, duration_ms, track_snapshot, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(user_id, program_id) DO UPDATE SET
         position_ms = excluded.position_ms,
         duration_ms = excluded.duration_ms,
         track_snapshot = CASE WHEN excluded.track_snapshot <> '' THEN excluded.track_snapshot ELSE music_podcast_progress.track_snapshot END,
         updated_at = excluded.updated_at`,
    ).bind(this.userId, programId, position, duration, snapshot, updatedAt).run()
    return {
      programId,
      positionMs: position,
      durationMs: duration,
      listened: listened(position, duration),
      updatedAt,
      ...(track ? { track } : {}),
    }
  }

  async listUnfinished(limit = 100): Promise<MusicPodcastProgressItem[]> {
    const capped = Math.min(PODCAST_LIST_LIMIT_MAX, Math.max(1, Math.trunc(limit)))
    const { results } = await this.db.prepare(
      `SELECT program_id, position_ms, duration_ms, track_snapshot, updated_at
         FROM music_podcast_progress
        WHERE user_id = ?1 AND position_ms > 0 AND track_snapshot <> ''
          AND NOT (duration_ms > 0 AND position_ms >= duration_ms - ?2)
        ORDER BY updated_at DESC, program_id
        LIMIT ?3`,
    ).bind(this.userId, PODCAST_FINISHED_TOLERANCE_MS, capped).all<ProgressRow>()
    return results.flatMap((row) => {
      const item = progressItem(row)
      return item ? [item] : []
    })
  }

  private async recentProgress(limit: number): Promise<MusicPodcastProgressItem[]> {
    const { results } = await this.db.prepare(
      `SELECT program_id, position_ms, duration_ms, track_snapshot, updated_at
         FROM music_podcast_progress
        WHERE user_id = ?1 AND position_ms > 0 AND track_snapshot <> ''
        ORDER BY updated_at DESC, program_id
        LIMIT ?2`,
    ).bind(this.userId, Math.min(PODCAST_LIST_LIMIT_MAX, limit)).all<ProgressRow>()
    return results.flatMap((row) => {
      const item = progressItem(row)
      return item ? [item] : []
    })
  }

  async stats(): Promise<MusicPodcastStats> {
    const [aggregate, laterCount, recent] = await Promise.all([
      this.db.prepare(
        `SELECT COUNT(*) AS tracked,
                COALESCE(SUM(CASE WHEN duration_ms > 0 AND position_ms >= duration_ms - ?2 THEN 1 ELSE 0 END), 0) AS finished,
                COALESCE(SUM(CASE WHEN duration_ms > 0 AND position_ms >= duration_ms - ?2 THEN 0 ELSE 1 END), 0) AS in_progress,
                COALESCE(SUM(CASE WHEN duration_ms > 0 AND position_ms > duration_ms THEN duration_ms ELSE position_ms END), 0) AS listened_ms
           FROM music_podcast_progress
          WHERE user_id = ?1 AND position_ms > 0`,
      ).bind(this.userId, PODCAST_FINISHED_TOLERANCE_MS).first<{
        tracked: number
        finished: number
        in_progress: number
        listened_ms: number
      }>(),
      this.db.prepare(
        `SELECT COUNT(*) AS count FROM music_podcast_later WHERE user_id = ?1`,
      ).bind(this.userId).first<{ count: number }>(),
      this.recentProgress(PODCAST_RECENT_LIMIT),
    ])
    const tracked = aggregate?.tracked ?? 0
    const finished = aggregate?.finished ?? 0
    return {
      tracked,
      finished,
      inProgress: aggregate?.in_progress ?? 0,
      totalListenedMs: aggregate?.listened_ms ?? 0,
      completionRate: tracked > 0 ? finished / tracked : 0,
      laterCount: laterCount?.count ?? 0,
      recent,
    }
  }

  async listLater(limit = PODCAST_LIST_LIMIT_MAX): Promise<MusicPodcastLaterItem[]> {
    const capped = Math.min(PODCAST_LIST_LIMIT_MAX, Math.max(1, Math.trunc(limit)))
    const { results } = await this.db.prepare(
      `SELECT program_id, track_snapshot, added_at
         FROM music_podcast_later
        WHERE user_id = ?1
        ORDER BY added_at DESC, program_id
        LIMIT ?2`,
    ).bind(this.userId, capped).all<LaterRow>()
    return results.flatMap((row) => {
      const track = parseTrackSnapshot(row.track_snapshot)
      return track
        ? [{ programId: row.program_id, addedAt: row.added_at, track }]
        : []
    })
  }

  async addLater(programId: string, track: MusicTrack, now = Date.now()): Promise<MusicPodcastLaterItem> {
    await this.db.prepare(
      `INSERT INTO music_podcast_later (user_id, program_id, track_snapshot, added_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id, program_id) DO UPDATE SET
         track_snapshot = excluded.track_snapshot,
         added_at = excluded.added_at`,
    ).bind(this.userId, programId, JSON.stringify(track), now).run()
    return { programId, addedAt: now, track }
  }

  async removeLater(programId: string): Promise<boolean> {
    const result = await this.db.prepare(
      `DELETE FROM music_podcast_later WHERE user_id = ?1 AND program_id = ?2`,
    ).bind(this.userId, programId).run()
    return (result.meta.changes ?? 0) > 0
  }
}
