/**
 * Cross-device playback session snapshots (FG-13). One row per (user_id, device_id), version
 * monotonically increasing on every write so readers never apply an older snapshot over a newer one.
 */
import type { MusicTrack } from '@shared/music/model'
import { ApiError } from '../../lib/errors'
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
  takeover_by_instance_id: string
  takeover_at: number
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
  takeoverByInstanceId?: string
  takeoverAt?: number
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
  expectedVersion?: number
}

const MAX_QUEUE_TRACKS = 200
export const PLAYBACK_TRACK_JSON_MAX_BYTES = 64 * 1024
export const PLAYBACK_QUEUE_JSON_MAX_BYTES = 512 * 1024
const textEncoder = new TextEncoder()

function utf8Bytes(value: string): number {
  return textEncoder.encode(value).byteLength
}

/**
 * Pick the largest queue window around the current track whose serialized JSON fits `maxBytes`.
 * Indices are prioritized by distance from the current index so candidate subsets are nested and
 * binary search is strictly monotonic; the JSON string is only ever serialized whole, never sliced.
 */
export function fitPlaybackQueueToBudget(
  queue: readonly MusicTrack[],
  currentTrack: MusicTrack | null,
  maxBytes = PLAYBACK_QUEUE_JSON_MAX_BYTES,
  maxItems = MAX_QUEUE_TRACKS,
): MusicTrack[] {
  const source = currentTrack && !queue.some((item) => item.id === currentTrack.id)
    ? [currentTrack, ...queue]
    : [...queue]
  if (source.length === 0) return []
  const anchor = currentTrack ? Math.max(0, source.findIndex((item) => item.id === currentTrack.id)) : 0
  const priority: number[] = [anchor]
  for (let offset = 1; priority.length < source.length; offset++) {
    if (anchor + offset < source.length) priority.push(anchor + offset)
    if (anchor - offset >= 0) priority.push(anchor - offset)
  }
  const maxCount = Math.max(1, Math.min(source.length, maxItems))
  const windowFor = (count: number): MusicTrack[] => {
    if (count <= 0) return []
    const chosen = new Set(priority.slice(0, count))
    return source.filter((_, index) => chosen.has(index))
  }
  const fits = (count: number): boolean => utf8Bytes(JSON.stringify(windowFor(count))) <= maxBytes

  let low = 0
  let high = maxCount
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(mid)) low = mid
    else high = mid - 1
  }
  return windowFor(low)
}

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
    ...(row.takeover_by_instance_id
      ? { takeoverByInstanceId: row.takeover_by_instance_id, takeoverAt: row.takeover_at }
      : {}),
    updatedAt: row.updated_at,
  }
}

export async function listPlaybackSessions(
  store: MusicStore,
  excludeDeviceId?: string,
  excludeInstanceId?: string,
  limit = 10,
  includeSelf = false,
): Promise<PlaybackSessionView[]> {
  const { results } = await store.db.prepare(
    `SELECT user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version,
            takeover_by_instance_id, takeover_at, updated_at
       FROM music_playback_session
      WHERE user_id = ?1
        AND (?5 = 1 OR (?3 != '' AND instance_id != ?3) OR (?3 = '' AND device_id != ?2))
      ORDER BY updated_at DESC
      LIMIT ?4`,
  ).bind(
    store.userId,
    excludeDeviceId ?? '',
    excludeInstanceId ?? '',
    Math.min(50, Math.max(1, limit)),
    includeSelf ? 1 : 0,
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
  const queue = fitPlaybackQueueToBudget(input.queue, input.track)
  // Never slice serialized JSON strings: truncating mid-token writes unparseable JSON to D1.
  const trackJson = JSON.stringify(input.track ?? queue[0] ?? null)
  const queueJson = JSON.stringify(queue)
  if (utf8Bytes(trackJson) > PLAYBACK_TRACK_JSON_MAX_BYTES || utf8Bytes(queueJson) > PLAYBACK_QUEUE_JSON_MAX_BYTES) {
    throw ApiError.tooLarge('Playback session snapshot exceeds the byte size limit')
  }
  const label = input.deviceLabel.slice(0, 120)
  const now = Date.now()
  const expectedVersion = input.expectedVersion

  if (expectedVersion !== undefined) {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw ApiError.badRequest('expectedVersion must be a positive integer')
    }
    // Single conditional UPDATE: concurrent writers on the same version serialize on the DB lock
    // and only one can increment version, so a stale writer never overwrites a newer snapshot.
    const updated = await store.db.prepare(
      `UPDATE music_playback_session
          SET instance_id = ?3, device_label = ?4, track_json = ?5, queue_json = ?6,
              position_ms = ?7, playing = ?8, version = version + 1,
              takeover_by_instance_id = '', takeover_at = 0, updated_at = ?9
        WHERE user_id = ?1 AND device_id = ?2 AND version = ?10`,
    ).bind(
      store.userId,
      rowKey,
      instanceId,
      label,
      trackJson,
      queueJson,
      positionMs,
      input.playing ? 1 : 0,
      now,
      expectedVersion,
    ).run()
    if (Number(updated.meta?.changes ?? 0) === 0) {
      const current = await store.db.prepare(
        `SELECT user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version,
                takeover_by_instance_id, takeover_at, updated_at
           FROM music_playback_session WHERE user_id = ?1 AND device_id = ?2`,
      ).bind(store.userId, rowKey).first<PlaybackSessionRow>()
      throw ApiError.conflict('Playback session version conflict', {
        reason: 'music_session_version_conflict',
        version: current?.version ?? 0,
        session: current ? toView(current) : null,
      })
    }
  } else {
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
         takeover_by_instance_id = '', takeover_at = 0,
         updated_at = excluded.updated_at`,
    ).bind(
      store.userId,
      rowKey,
      instanceId,
      label,
      trackJson,
      queueJson,
      positionMs,
      input.playing ? 1 : 0,
      now,
    ).run()
  }
  const row = await store.db.prepare(
    `SELECT user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version,
            takeover_by_instance_id, takeover_at, updated_at
       FROM music_playback_session WHERE user_id = ?1 AND device_id = ?2`,
  ).bind(store.userId, rowKey).first<PlaybackSessionRow>()
  if (!row) throw new Error('Playback session could not be read back')
  return toView(row)
}

export async function claimPlaybackTakeover(
  store: MusicStore,
  targetDeviceId: string,
  byInstanceId: string,
  at = Date.now(),
): Promise<PlaybackSessionView | null> {
  const target = targetDeviceId.trim().slice(0, 128)
  const by = byInstanceId.trim().slice(0, 128)
  if (!target || !by) throw new Error('A target and takeover instance id are required')
  const result = await store.db.prepare(
    `UPDATE music_playback_session
        SET takeover_by_instance_id = ?3, takeover_at = ?4
      WHERE user_id = ?1 AND device_id = ?2`,
  ).bind(store.userId, target, by, Math.max(1, Math.round(at))).run()
  if (Number(result.meta?.changes ?? 0) === 0) return null
  const row = await store.db.prepare(
    `SELECT user_id, device_id, instance_id, device_label, track_json, queue_json, position_ms, playing, version,
            takeover_by_instance_id, takeover_at, updated_at
       FROM music_playback_session WHERE user_id = ?1 AND device_id = ?2`,
  ).bind(store.userId, target).first<PlaybackSessionRow>()
  return row ? toView(row) : null
}
