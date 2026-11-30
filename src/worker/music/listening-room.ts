import type { MusicListeningRoom, MusicListeningRoomUpdate } from '@shared/music/api'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { notifySyncHub } from '../realtime/sync-hub'

export const MUSIC_LISTENING_ROOM_TTL_MS = 45_000
export const MUSIC_LISTENING_POSITION_MAX_MS = 24 * 60 * 60 * 1000

interface ListeningRoomRow {
  user_id: string
  playlist_id: string
  current_track_id: string | null
  status: string
  position_ms: number
  revision: number
  updated_at: number
  host_seen_at: number
  expires_at: number
}

function toRoom(row: ListeningRoomRow): MusicListeningRoom {
  return {
    playlistId: row.playlist_id,
    currentTrackId: row.current_track_id,
    status: row.status === 'playing' ? 'playing' : 'paused',
    positionMs: row.position_ms,
    revision: row.revision,
    updatedAt: row.updated_at,
    hostSeenAt: row.host_seen_at,
    expiresAt: row.expires_at,
  }
}

export async function getMusicListeningRoom(
  db: D1Database,
  ownerId: string,
  playlistId: string,
  now = Date.now(),
): Promise<MusicListeningRoom | null> {
  await db.prepare('DELETE FROM music_listening_room WHERE user_id = ?1 AND playlist_id = ?2 AND expires_at <= ?3')
    .bind(ownerId, playlistId, now).run()
  const row = await db.prepare(
    `SELECT user_id, playlist_id, current_track_id, status, position_ms, revision,
            updated_at, host_seen_at, expires_at
       FROM music_listening_room WHERE user_id = ?1 AND playlist_id = ?2`,
  ).bind(ownerId, playlistId).first<ListeningRoomRow>()
  return row ? toRoom(row) : null
}

async function trackBelongs(db: D1Database, ownerId: string, playlistId: string, trackId: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS hit FROM music_playlist_item
      WHERE user_id = ?1 AND playlist_id = ?2 AND track_id = ?3 LIMIT 1`,
  ).bind(ownerId, playlistId, trackId).first<{ hit: number }>()
  return Boolean(row)
}

export async function updateMusicListeningRoom(
  db: D1Database,
  ownerId: string,
  playlistId: string,
  input: MusicListeningRoomUpdate,
  now = Date.now(),
): Promise<MusicListeningRoom> {
  const current = await getMusicListeningRoom(db, ownerId, playlistId, now)
  if (current && input.expectedRevision !== current.revision) {
    throw new ApiError(409, 'conflict', 'The listening room changed; reload it before updating')
  }
  if (!current && input.expectedRevision !== 0) {
    throw new ApiError(409, 'conflict', 'The listening room no longer exists')
  }
  const expiresAt = now + MUSIC_LISTENING_ROOM_TTL_MS
  if (input.heartbeat) {
    if (!current) throw new ApiError(409, 'conflict', 'The listening room no longer exists')
    const result = await db.prepare(
      `UPDATE music_listening_room SET host_seen_at = ?3, expires_at = ?4
        WHERE user_id = ?1 AND playlist_id = ?2 AND revision = ?5`,
    ).bind(ownerId, playlistId, now, expiresAt, input.expectedRevision).run()
    if (!(result.meta.changes ?? 0)) throw new ApiError(409, 'conflict', 'The listening room changed')
  } else if (!current) {
    if (input.currentTrackId && !(await trackBelongs(db, ownerId, playlistId, input.currentTrackId))) {
      throw ApiError.notFound('That track is not in this playlist')
    }
    const result = await db.prepare(
      `INSERT INTO music_listening_room
         (user_id, playlist_id, current_track_id, status, position_ms, revision, updated_at, host_seen_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6, ?7)
       ON CONFLICT(user_id, playlist_id) DO NOTHING`,
    ).bind(ownerId, playlistId, input.currentTrackId, input.status, input.positionMs, now, expiresAt).run()
    if (!(result.meta.changes ?? 0)) throw new ApiError(409, 'conflict', 'The listening room changed')
  } else {
    if (input.currentTrackId && !(await trackBelongs(db, ownerId, playlistId, input.currentTrackId))) {
      throw ApiError.notFound('That track is not in this playlist')
    }
    const result = await db.prepare(
      `UPDATE music_listening_room
          SET current_track_id = ?3, status = ?4, position_ms = ?5, revision = revision + 1,
              updated_at = ?6, host_seen_at = ?6, expires_at = ?7
        WHERE user_id = ?1 AND playlist_id = ?2 AND revision = ?8`,
    ).bind(
      ownerId,
      playlistId,
      input.currentTrackId,
      input.status,
      input.positionMs,
      now,
      expiresAt,
      input.expectedRevision,
    ).run()
    if (!(result.meta.changes ?? 0)) throw new ApiError(409, 'conflict', 'The listening room changed')
  }
  const room = await getMusicListeningRoom(db, ownerId, playlistId, now)
  if (!room) throw new Error('music_listening_room_write_failed')
  return room
}

export async function closeMusicListeningRoom(db: D1Database, ownerId: string, playlistId: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM music_listening_room WHERE user_id = ?1 AND playlist_id = ?2')
    .bind(ownerId, playlistId).run()
  return (result.meta.changes ?? 0) > 0
}

export async function notifyMusicListeningRoomUser(
  env: AppBindings['Bindings'],
  userId: string,
  playlistId: string,
  revision: number,
  origin: string | null,
): Promise<void> {
  await notifySyncHub(env.SYNC_HUB, userId, 0, origin, env.DO_AUTH_KEY, undefined, { playlistId, revision })
}

export async function notifyMusicListeningRoom(
  env: AppBindings['Bindings'],
  ownerId: string,
  playlistId: string,
  revision: number,
  origin: string | null,
): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT user_id FROM music_playlist WHERE user_id = ?1 AND id = ?2
     UNION
     SELECT user_id FROM music_playlist_member
      WHERE owner_user_id = ?1 AND playlist_id = ?2 AND status = 'accepted'`,
  ).bind(ownerId, playlistId).all<{ user_id: string }>()
  await Promise.all(results.map((row) => notifySyncHub(
    env.SYNC_HUB,
    row.user_id,
    0,
    origin,
    env.DO_AUTH_KEY,
    undefined,
    { playlistId, revision },
  )))
}
