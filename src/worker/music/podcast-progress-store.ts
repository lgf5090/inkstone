export const MUSIC_PODCAST_PROGRESS_MAX_MS = 7 * 24 * 60 * 60 * 1_000

export interface MusicPodcastProgress {
  programId: string
  positionMs: number
  durationMs: number
  listened: boolean
  updatedAt: number
}

interface ProgressRow {
  program_id: string
  position_ms: number
  duration_ms: number
  updated_at: number
}

export class MusicPodcastProgressStore {
  constructor(private readonly db: D1Database, private readonly userId: string) {}

  async get(programId: string): Promise<MusicPodcastProgress | null> {
    const row = await this.db.prepare(
      `SELECT program_id, position_ms, duration_ms, updated_at FROM music_podcast_progress WHERE user_id = ?1 AND program_id = ?2`,
    ).bind(this.userId, programId).first<ProgressRow>()
    return row ? {
      programId: row.program_id,
      positionMs: row.position_ms,
      durationMs: row.duration_ms,
      listened: row.duration_ms > 0 && row.position_ms >= row.duration_ms - 1_000,
      updatedAt: row.updated_at,
    } : null
  }

  async save(programId: string, positionMs: number, durationMs: number): Promise<MusicPodcastProgress> {
    const position = Math.max(0, Math.trunc(positionMs))
    const duration = Math.max(0, Math.trunc(durationMs))
    const updatedAt = Date.now()
    await this.db.prepare(
      `INSERT INTO music_podcast_progress (user_id, program_id, position_ms, duration_ms, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(user_id, program_id) DO UPDATE SET
         position_ms = excluded.position_ms,
         duration_ms = excluded.duration_ms,
         updated_at = excluded.updated_at`,
    ).bind(this.userId, programId, position, duration, updatedAt).run()
    return { programId, positionMs: position, durationMs: duration, listened: duration > 0 && position >= duration - 1_000, updatedAt }
  }
}
