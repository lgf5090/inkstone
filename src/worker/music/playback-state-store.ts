import type { MusicTrack } from '@shared/music/model'
import { MusicStore } from './store'

export interface MusicPlaybackState {
  track: MusicTrack
  positionMs: number
  durationMs: number
  updatedAt: number
}

interface PlaybackStateRow {
  track_id: string
  position_ms: number
  duration_ms: number
  updated_at: number
}

export class MusicPlaybackStateStore {
  constructor(private readonly db: D1Database, private readonly userId: string) {}

  async get(): Promise<MusicPlaybackState | null> {
    const row = await this.db.prepare(
      `SELECT track_id, position_ms, duration_ms, updated_at FROM music_playback_state WHERE user_id = ?1`,
    ).bind(this.userId).first<PlaybackStateRow>()
    if (!row) return null
    const track = await new MusicStore(this.db, this.userId).getTrack(row.track_id)
    if (!track) return null
    return { track, positionMs: row.position_ms, durationMs: row.duration_ms, updatedAt: row.updated_at }
  }

  async save(trackId: string, positionMs: number, durationMs: number): Promise<void> {
    const updatedAt = Date.now()
    await this.db.prepare(
      `INSERT INTO music_playback_state (user_id, track_id, position_ms, duration_ms, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(user_id) DO UPDATE SET
         track_id = excluded.track_id,
         position_ms = excluded.position_ms,
         duration_ms = excluded.duration_ms,
         updated_at = excluded.updated_at`,
    ).bind(this.userId, trackId, Math.max(0, Math.trunc(positionMs)), Math.max(0, Math.trunc(durationMs)), updatedAt).run()
  }
}
