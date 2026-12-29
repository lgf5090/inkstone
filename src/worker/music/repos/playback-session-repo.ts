/**
 * Cross-device playback session snapshots (FG-13). One row per (user_id, device_id), version
 * monotonically increasing on every write so readers never apply an older snapshot over a newer one.
 */
import type { MusicTrack } from '@shared/music/model'
import type { MusicStoreContract as MusicStore } from '../store-contract'

export interface PlaybackSessionRow {
  user_id: string
  device_id: string
  instance_id: string
  device_label: string
  track_json: string
  queue_json: string
  position_ms: number
  playing: number
  version: number
  updated_at: number
}

export interface PlaybackSessionView {
  deviceId: string
  instanceId?: string
  deviceLabel: string
  track: MusicTrack | null
  queue: MusicTrack[]
  positionMs: number
  playing: boolean
  version: number
  updatedAt: number
}

export interface PlaybackSessionUpsert {
  deviceId: string
  instanceId?: string
  deviceLabel: string
  track: MusicTrack | null
  queue: MusicTrack[]
  positionMs: number
  playing: boolean
}

const MAX_QUEUE_TRACKS = 200

function toView(row: PlaybackSessionRow): PlaybackSessionView {
  let track: MusicTrack | null = null
  let queue: MusicTrack[] = []
  try {
    const parsed = JSON.parse(row.track_json) as MusicTrack | null
    if (parsed && typeof parsed.id === 'string' && typeof parsed.title === 'string') track = parsed
  } catch {
    track = null
  }
  try {
    const parsed = JSON.parse(row.queue_json) as unknown
    if (Array.isArray(parsed)) {
      queue = parsed.filter((item): item is MusicTrack => Boolean(item && typeof item === 'object' && typeof (item as MusicTrack).id === 'string')).slice(0, MAX_QUEUE_TRACKS)
    }
  } catch {
    queue = []
  }
  return {
    deviceId: row.device_id,
    instanceId: row.instance_id || undefined,
    deviceLabel: row.device_label,
    track,
    queue,
    positionMs: row.position_ms,
    playing: row.playing === 1,
    version: row.version,
    updatedAt: row.updated_at,
  }
}

export async function listPlaybackSessions(
  store: MusicStore,
  excludeDeviceId?: string,
  excludeInstanceId?: string,
  limit = 10,
): Promise<PlaybackSessionView[]> {
  const { results } = await store.db.prepare(
    `SELECT user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version, updated_at
       FROM music_playback_session
      WHERE user_id = ?1
        AND ((?3 != '' AND instance_id != ?3) OR (?3 = '' AND device_id != ?2))
      ORDER BY updated_at DESC
      LIMIT ?4`,
  ).bind(
    store.userId,
    excludeDeviceId ?? '',
    excludeInstanceId ?? '',
    Math.min(50, Math.max(1, limit)),
  ).all<PlaybackSessionRow>()
  return (results ?? []).map(toView)
}

export async function upsertPlaybackSession(store: MusicStore, input: PlaybackSessionUpsert): Promise<PlaybackSessionView> {
  const deviceId = input.deviceId.trim().slice(0, 128)
  const instanceId = (input.instanceId ?? '').trim().slice(0, 128) || deviceId
  if (!instanceId) throw new Error('A device id is required')
  // Row key is per-tab instanceId so sibling tabs on one physical device never overwrite each other.
  const rowKey = instanceId
  const positionMs = Math.max(0, Math.min(86_400_000, Math.round(Number.isFinite(input.positionMs) ? input.positionMs : 0)))
  const queue = input.queue.slice(0, MAX_QUEUE_TRACKS)
  const trackJson = JSON.stringify(input.track ?? queue[0] ?? null).slice(0, 65536)
  const queueJson = JSON.stringify(queue)
  if (trackJson.length > 65536 || queueJson.length > 524288) throw new Error('Session payload is too large')
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_playback_session
       (user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9)
     ON CONFLICT(user_id, device_id) DO UPDATE SET
       instance_id = excluded.instance_id,
       device_label = excluded.device_label,
       track_json = excluded.track_json,
       queue_json = excluded.queue_json,
       position_ms = excluded.position_ms,
       playing = excluded.playing,
       version = music_playback_session.version + 1,
       updated_at = excluded.updated_at`,
  ).bind(
    store.userId,
    rowKey,
    instanceId,
    input.deviceLabel.slice(0, 120),
    trackJson,
    queueJson,
    positionMs,
    input.playing ? 1 : 0,
    now,
  ).run()
  const row = await store.db.prepare(
    `SELECT user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version, updated_at
       FROM music_playback_session WHERE user_id = ?1 AND device_id = ?2`,
  ).bind(store.userId, rowKey).first<PlaybackSessionRow>()
  if (!row) throw new Error('Playback session could not be read back')
  return toView(row)
}
