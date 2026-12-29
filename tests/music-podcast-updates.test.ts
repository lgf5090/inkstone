// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import type { AppBindings } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { musicRoutes } from '../src/worker/routes/music'
import { runPodcastUpdateSweep } from '../src/worker/music/podcast-updates'
import { PodcastWatchStore } from '../src/worker/music/podcast-watch-store'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'

const mocks = vi.hoisted(() => ({
  radio: vi.fn(),
  subscribe: vi.fn(async () => undefined),
  kick: vi.fn(async () => undefined),
  track: vi.fn(),
  flush: vi.fn(async () => ({ accounts: 0, devices: 0, notifications: 0, configuration: null })),
}))

vi.mock('../src/worker/music/providers/account', () => ({
  musicProviderFor: vi.fn(async () => ({ id: 'netease', radio: mocks.radio, radioSubscribe: mocks.subscribe })),
}))
vi.mock('../src/worker/music/queue', () => ({ kickMusicQueue: mocks.kick }))
vi.mock('../src/worker/assistant/push-fanout', () => ({
  NotificationPushFanout: class {
    track = mocks.track
    flush = mocks.flush
  },
}))

const USER = '0123456789abcdefghjkmnpqrs'
const NOW = 1_700_000_000_000

function episode(id: string): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'podcast', title: `Episode ${id}`,
    artists: [{ id: 'host', name: 'Host' }], album: 'Podcast', albumId: 'podcast',
    coverUrl: '', coverKey: '', durationMs: 60_000, format: 'mp3', bitrate: null,
    size: 1_000, sha256: '', r2Key: null, source: 'netease', sourceQuality: '',
    createdAt: 0, updatedAt: 0, programId: 'program-1',
  }
}

let sqlite: DatabaseSync
let env: Env
let store: MusicStore
let watches: PodcastWatchStore
let subscriptionId: string
let app: Hono<AppBindings>

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  return await app.request(`/api/music${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env)
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = { DB: makeD1(sqlite) } as unknown as Env
  app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.use('/api/music/*', async (c, next) => {
    c.set('userId', USER)
    c.set('user', {
      id: USER, username: 'listener', login: 'listener', name: 'Listener', avatarUrl: '',
      role: 'member', createdAt: 0, settingsRaw: '',
    })
    await next()
  })
  app.route('/api/music', musicRoutes)
  store = new MusicStore(env.DB, USER)
  watches = new PodcastWatchStore(env.DB, USER)
  const subscription = await store.createSubscription({ kind: 'radio', providerId: 'program-1', name: 'Podcast' })
  subscriptionId = subscription.id
  mocks.radio.mockReset().mockResolvedValue({ radio: { id: 'program-1', name: 'Podcast' }, programs: [episode('episode-1')], total: 1, hasMore: false })
  mocks.kick.mockClear()
  mocks.track.mockClear()
  mocks.flush.mockClear()
})

describe('podcast update watch', () => {
  it('stores per-subscription notification and cache settings', async () => {
    const watch = await watches.update(subscriptionId, { notifyEnabled: true, autoCache: true })
    expect(watch).toMatchObject({ subscriptionId, notifyEnabled: true, autoCache: true, nextCheckAt: 0 })
    expect(await watches.update('missing', { notifyEnabled: true })).toBeNull()
    expect((await new PodcastWatchStore(env.DB, 'z'.repeat(26)).list())).toEqual([])
  })

  it('persists provider subscriptions and validates podcast watch routes', async () => {
    expect((await send('POST', '/podcasts/program-1/subscribe', { subscribe: true })).status).toBe(200)
    expect(mocks.subscribe).toHaveBeenCalledWith('program-1', true)
    expect(await store.listSubscriptions()).toHaveLength(1)
    expect((await send('PUT', `/library/podcast-watch/${subscriptionId}`, { notifyEnabled: 'yes' })).status).toBe(400)
    expect((await send('PUT', `/library/podcast-watch/${subscriptionId}`, { notifyEnabled: true, autoCache: true })).status).toBe(200)
    expect((await send('GET', '/library/podcast-watch')).status).toBe(200)
    expect((await send('DELETE', `/library/subscriptions/${subscriptionId}`)).status).toBe(200)
    expect(await watches.list()).toEqual([])
  })

  it('establishes a baseline without notifying or caching old episodes', async () => {
    await watches.update(subscriptionId, { notifyEnabled: true, autoCache: true })
    const result = await runPodcastUpdateSweep(env, NOW)
    expect(result).toMatchObject({ checked: 1, episodes: 0, notifications: 0, cached: 0, failed: 0 })
    expect(mocks.track).not.toHaveBeenCalled()
    expect(mocks.kick).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT cache_state FROM music_podcast_episode').get()).toEqual({ cache_state: 'skipped' })
  })

  it('notifies and queues each newly published episode exactly once', async () => {
    await watches.update(subscriptionId, { notifyEnabled: true, autoCache: true })
    await runPodcastUpdateSweep(env, NOW)
    sqlite.prepare('UPDATE music_podcast_watch SET next_check_at = 0').run()
    mocks.radio.mockResolvedValue({ radio: { id: 'program-1', name: 'Podcast' }, programs: [episode('episode-2'), episode('episode-1')], total: 2, hasMore: false })

    const second = await runPodcastUpdateSweep(env, NOW + 1_000)
    expect(second).toMatchObject({ checked: 1, episodes: 1, notifications: 1, cached: 1, failed: 0 })
    expect(mocks.track).toHaveBeenCalledTimes(1)
    expect(mocks.kick).toHaveBeenCalledTimes(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM chat_notifications').get()).toEqual({ count: 1 })
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM music_download WHERE status = 'queued'").get()).toEqual({ count: 1 })

    sqlite.prepare('UPDATE music_podcast_watch SET next_check_at = 0').run()
    const third = await runPodcastUpdateSweep(env, NOW + 2_000)
    expect(third).toMatchObject({ episodes: 0, notifications: 0, cached: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM chat_notifications').get()).toEqual({ count: 1 })
  })

  it('cancels unfinished auto-cache tasks when the subscription is removed', async () => {
    await watches.update(subscriptionId, { autoCache: true })
    await runPodcastUpdateSweep(env, NOW)
    sqlite.prepare('UPDATE music_podcast_watch SET next_check_at = 0').run()
    mocks.radio.mockResolvedValue({ radio: { id: 'program-1', name: 'Podcast' }, programs: [episode('episode-2')], total: 1, hasMore: false })
    await runPodcastUpdateSweep(env, NOW + 1_000)
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM music_download WHERE status = 'queued'").get()).toEqual({ count: 1 })

    expect((await send('DELETE', `/library/subscriptions/${subscriptionId}`)).status).toBe(200)
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM music_download WHERE status = 'queued'").get()).toEqual({ count: 0 })
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM music_download WHERE status = 'canceled'").get()).toEqual({ count: 1 })
  })

  it('backs off failed provider checks without exposing upstream details', async () => {
    await watches.update(subscriptionId, { notifyEnabled: true, autoCache: false })
    mocks.radio.mockRejectedValueOnce(new Error('private upstream response'))
    const result = await runPodcastUpdateSweep(env, NOW)
    expect(result.failed).toBe(1)
    const row = sqlite.prepare('SELECT next_check_at, last_error FROM music_podcast_watch').get()
    expect(row).toEqual({ next_check_at: NOW + 5 * 60_000, last_error: 'upstream_failed' })
  })
})
