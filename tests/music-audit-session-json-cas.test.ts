// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { musicSyncRoutes } from '../src/worker/routes/music-sync'
import { ApiError as ClientApiError } from '../src/client/lib/api'
import { musicApi } from '../src/client/features/music/api'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import * as sessionSyncModule from '../src/client/features/music/player/session-sync'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'c'.repeat(26)
const TRACK_JSON_MAX_BYTES = 64 * 1024
const QUEUE_JSON_MAX_BYTES = 512 * 1024

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('/api/music/*', async (c, next) => {
  c.set('userId', OWNER)
  await next()
})
app.route('/api/music', musicSyncRoutes)

let sqlite: DatabaseSync
let env: Env

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function track(index: number, overrides: Record<string, unknown> = {}): MusicTrack {
  return {
    id: `netease:${index}`, provider: 'netease', providerId: String(index), kind: 'song', title: `Song ${index}`,
    artists: [{ id: 'a', name: 'Artist' }], album: 'A', albumId: 'al', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 128_000, size: 100, sha256: '', r2Key: '',
    source: 'netease', sourceQuality: 'exhigh', fee: 0, createdAt: 1, updatedAt: 1,
    ...overrides,
  } as MusicTrack
}

function putSession(pathId: string, body: Record<string, unknown>): Promise<Response> {
  return Promise.resolve(app.request(`/api/music/playback-sessions/${pathId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, env))
}

function rawRows(): Array<{ device_id: string; track_json: string; queue_json: string; position_ms: number; version: number }> {
  return sqlite.prepare(
    'SELECT device_id, track_json, queue_json, position_ms, version FROM music_playback_session ORDER BY device_id',
  ).all() as Array<{ device_id: string; track_json: string; queue_json: string; position_ms: number; version: number }>
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  sqlite.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('P2-09 playback session JSON byte limits and strict validation', () => {
  it('rejects an oversized track JSON with 413 and never stores a truncated invalid JSON string', async () => {
    const hugeTrack = track(1, { title: '长'.repeat(30_000) })
    expect(utf8Bytes(JSON.stringify(hugeTrack))).toBeGreaterThan(TRACK_JSON_MAX_BYTES)

    const response = await putSession('session-a', {
      deviceLabel: 'Laptop', track: hugeTrack, queue: [track(1)], positionMs: 1_000, playing: true,
    })
    expect(response.status).toBe(413)
    expect(rawRows()).toHaveLength(0)
  })

  it('client binary-trims huge queues to UTF-8 budget keeping current track and server persists parseable JSON', async () => {
    const hugeQueue = Array.from({ length: 500 }, (_, i) => track(i + 1, { title: `曲目${i}-` + '字'.repeat(380) }))
    const current = hugeQueue[450]!
    expect(utf8Bytes(JSON.stringify(hugeQueue))).toBeGreaterThan(QUEUE_JSON_MAX_BYTES)

    const fit = (sessionSyncModule as Record<string, unknown>).fitSessionQueueToBudget as
      ((queue: readonly MusicTrack[], currentTrack: MusicTrack | null) => MusicTrack[]) | undefined
    expect(typeof fit).toBe('function')
    if (typeof fit !== 'function') return

    const trimmed = fit(hugeQueue, current)
    expect(trimmed.length).toBeLessThan(hugeQueue.length)
    expect(trimmed.some((item) => item.id === current.id)).toBe(true)
    expect(utf8Bytes(JSON.stringify(trimmed))).toBeLessThanOrEqual(QUEUE_JSON_MAX_BYTES)

    const response = await putSession('session-client', {
      deviceLabel: 'Laptop', track: current, queue: trimmed, positionMs: 42_000, playing: true,
    })
    expect(response.status).toBe(200)

    const rows = rawRows()
    expect(rows).toHaveLength(1)
    const storedQueue = JSON.parse(rows[0]!.queue_json) as MusicTrack[]
    const storedTrack = JSON.parse(rows[0]!.track_json) as MusicTrack
    expect(Array.isArray(storedQueue)).toBe(true)
    expect(storedTrack.id).toBe(current.id)
    expect(utf8Bytes(rows[0]!.queue_json)).toBeLessThanOrEqual(QUEUE_JSON_MAX_BYTES)
    expect(storedQueue.some((item) => item.id === current.id)).toBe(true)
  })

  it('server also bounds direct oversized queue PUTs without truncating JSON strings', async () => {
    const hugeQueue = Array.from({ length: 500 }, (_, i) => track(i + 1, { title: `曲目${i}-` + '字'.repeat(380) }))
    const current = hugeQueue[450]!

    const response = await putSession('session-server', {
      deviceLabel: 'Laptop', track: current, queue: hugeQueue, positionMs: 50_000, playing: true,
    })
    expect(response.status).toBe(200)

    const rows = rawRows()
    expect(rows).toHaveLength(1)
    expect(utf8Bytes(rows[0]!.queue_json)).toBeLessThanOrEqual(QUEUE_JSON_MAX_BYTES)
    const parsedQueue = JSON.parse(rows[0]!.queue_json) as MusicTrack[]
    expect(parsedQueue.some((item) => item.id === current.id)).toBe(true)
    expect((JSON.parse(rows[0]!.track_json) as MusicTrack).id).toBe(current.id)
  })

  it('rejects malformed queue elements and incomplete tracks with 400 without dirty rows', async () => {
    const baseBody = { deviceLabel: 'Laptop', track: track(1), positionMs: 1_000, playing: true }

    const stringItem = await putSession('bad-1', { ...baseBody, queue: ['not-a-track'] })
    expect(stringItem.status).toBe(400)

    const badTitle = await putSession('bad-2', { ...baseBody, queue: [track(1), { title: 123, id: 'netease:99' }] })
    expect(badTitle.status).toBe(400)

    const partialValidQueue = await putSession('bad-3', { ...baseBody, queue: [track(1), { title: 'missing ids' }] })
    expect(partialValidQueue.status).toBe(400)

    const missingArtists = await putSession('bad-4', {
      ...baseBody,
      track: { id: 'netease:1', provider: 'netease', providerId: '1', kind: 'song', title: 'No artists' },
      queue: [track(1)],
    })
    expect(missingArtists.status).toBe(400)

    const badKind = await putSession('bad-5', { ...baseBody, track: track(1, { kind: 'alien-kind' }), queue: [track(1)] })
    expect(badKind.status).toBe(400)

    expect(rawRows()).toHaveLength(0)
  })
})

describe('P2-09 playback session optimistic concurrency (CAS)', () => {
  it('rejects stale expectedVersion with 409 and leaves newer server data untouched', async () => {
    const first = await putSession('cas-tab', { deviceLabel: 'Laptop', track: track(1), queue: [track(1)], positionMs: 1_000, playing: true })
    expect(first.status).toBe(200)
    const firstVersion = ((await first.json()) as { session: { version: number } }).session.version
    expect(firstVersion).toBe(1)

    const writer2 = await putSession('cas-tab', {
      deviceLabel: 'Laptop', track: track(2), queue: [track(2)], positionMs: 20_000, playing: true, expectedVersion: firstVersion,
    })
    expect(writer2.status).toBe(200)
    expect(((await writer2.json()) as { session: { version: number } }).session.version).toBe(2)

    const staleWriter = await putSession('cas-tab', {
      deviceLabel: 'Laptop', track: track(3), queue: [track(3)], positionMs: 90_000, playing: false, expectedVersion: firstVersion,
    })
    expect(staleWriter.status).toBe(409)
    const conflictBody = (await staleWriter.json()) as { error: { details?: { version?: number } } }
    expect(conflictBody.error.details?.version).toBe(2)

    const rows = rawRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.version).toBe(2)
    expect(rows[0]!.position_ms).toBe(20_000)
    expect((JSON.parse(rows[0]!.track_json) as MusicTrack).providerId).toBe('2')

    // Requests without expectedVersion remain compatible and bump version atomically.
    const legacyWrite = await putSession('cas-tab', {
      deviceLabel: 'Laptop', track: track(4), queue: [track(4)], positionMs: 5_000, playing: true,
    })
    expect(legacyWrite.status).toBe(200)
    expect(((await legacyWrite.json()) as { session: { version: number } }).session.version).toBe(3)
  })

  it('client session-sync sends expectedVersion and recovers from one 409 without tight retry loops', async () => {
    vi.useFakeTimers()
    const currentTrack = track(11)
    useMusicPlayer.setState({
      queue: { tracks: [currentTrack], index: 0, mode: 'order', original: null },
      positionMs: 1_000,
      status: 'playing',
    } as never)
    sessionSyncModule.useMusicSessionSync.setState({ peer: null })
    vi.spyOn(musicApi, 'playbackSessions').mockResolvedValue({ sessions: [] })

    const baseInfo = (version: number, positionMs: number): { session: import('../src/client/features/music/api').MusicPlaybackSessionInfo } => ({
      session: {
        deviceId: 'self', deviceLabel: 'Laptop', track: currentTrack, queue: [currentTrack],
        positionMs, playing: true, version, updatedAt: Date.now() + version,
      },
    })

    const saveSpy = vi.spyOn(musicApi, 'savePlaybackSession')
      .mockResolvedValueOnce(baseInfo(1, 1_000))
      .mockRejectedValueOnce(new ClientApiError(409, 'conflict', 'Conflict', { reason: 'music_session_version_conflict', version: 7 }))
      .mockResolvedValueOnce(baseInfo(8, 9_000))
      .mockResolvedValueOnce(baseInfo(9, 30_000))

    const stop = sessionSyncModule.startPlaybackSessionSync()
    try {
      // First transition triggers initial save without cached version -> learns version 1.
      useMusicPlayer.setState({ status: 'paused' })
      await vi.advanceTimersByTimeAsync(0)
      expect(saveSpy).toHaveBeenCalledTimes(1)

      // Next transition sends expectedVersion=1, gets 409 (server at 7), retries once with 7 and succeeds.
      useMusicPlayer.setState({ status: 'playing', positionMs: 9_000 })
      await vi.advanceTimersByTimeAsync(0)
      expect(saveSpy).toHaveBeenCalledTimes(3)
      expect(saveSpy.mock.calls[1]?.[1]).toMatchObject({ expectedVersion: 1 })
      expect(saveSpy.mock.calls[2]?.[1]).toMatchObject({ expectedVersion: 7 })
      expect(saveSpy.mock.calls[2]?.[1].queue?.some((item) => item.id === currentTrack.id)).toBe(true)

      // Further ticks keep using refreshed version 8 (not retry storms).
      useMusicPlayer.setState({ positionMs: 30_000 })
      await vi.advanceTimersByTimeAsync(15_000)
      expect(saveSpy).toHaveBeenCalledTimes(4)
      expect(saveSpy.mock.calls[3]?.[1]).toMatchObject({ expectedVersion: 8 })
    } finally {
      stop()
    }
  })
})
