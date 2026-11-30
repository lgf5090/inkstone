// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import {
  createLastfmAuthorization,
  drainMusicScrobbles,
  enqueueMusicScrobble,
  exchangeLastfmSession,
  getMusicScrobbleAccount,
  listMusicScrobbles,
  parseMusicScrobbleEventInput,
  saveMusicScrobbleAccount,
  signLastfmParams,
  validateListenBrainzToken,
  type MusicScrobbleEventInput,
} from '../src/worker/music/scrobble'
import { musicScrobbleRoutes } from '../src/worker/routes/music-scrobble'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = '0123456789abcdefghjkmnpqrs'
const OTHER_USER = 'z'.repeat(26)
const NOW = 1_700_000_600_000
const PLAYED_AT = 1_700_000_000_123
const DURATION_MS = 185_999
const LASTFM_SECRET = 'secret'
const INPUT: MusicScrobbleEventInput = {
  trackId: 'track-1', eventId: 'event-1', kind: 'scrobble', playedAt: PLAYED_AT, durationMs: DURATION_MS,
}

let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>
let store: MusicStore
let trackId: string
let vaultStorage: Map<string, unknown>

function fakeVaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) { return vaultStorage.get(key) },
      async put(key: string, value: unknown) { vaultStorage.set(key, value) },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> { return await fn() },
  } as unknown as DurableObjectState
}

function fetcherReturning(body: unknown = {}, status = 200) {
  return vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status }))
}

function paramsOf(fetcher: ReturnType<typeof vi.fn<typeof fetch>>, call = 0): URLSearchParams {
  return new URLSearchParams(String(fetcher.mock.calls[call]?.[1]?.body))
}

async function seedTrack(userId = USER): Promise<string> {
  const track = await new MusicStore(env.DB, userId).upsertTrack({
    provider: 'netease', providerId: `42-${userId}`, title: 'Song',
    artists: [{ id: 'artist-1', name: 'Artist A' }, { id: 'artist-2', name: 'Artist B' }], album: 'Album',
  })
  return track.id
}

async function seedLastfm(userId = USER): Promise<void> {
  await saveMusicScrobbleAccount(env, userId, 'lastfm', 'session-key')
}

async function seedEvent(overrides: Partial<MusicScrobbleEventInput> = {}, userId = USER): Promise<MusicScrobbleEventInput> {
  const input: MusicScrobbleEventInput = { trackId, eventId: 'event-1', kind: 'scrobble', playedAt: PLAYED_AT, durationMs: DURATION_MS, ...overrides }
  await enqueueMusicScrobble(env, userId, input)
  return input
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return await app.fetch(new Request(`http://localhost/api/music/library/scrobble${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env)
}

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vaultStorage = new Map()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite), {
    LASTFM_API_KEY: 'test-key', LASTFM_API_SECRET: LASTFM_SECRET,
    PUBLIC_URL: 'http://localhost', DO_AUTH_KEY: 'test-internal-key',
    CREDENTIAL_VAULT: testDurableObjectNamespace(
      async (request) => await new CredentialVault(fakeVaultState(), env).fetch(request),
    ),
  })
  store = new MusicStore(env.DB, USER)
  const hono = new Hono<AppBindings>()
  hono.onError((error, context) => errorResponse(context, error))
  hono.use('*', async (context, next) => {
    context.set('userId', USER)
    await next()
  })
  hono.route('/api/music/library/scrobble', musicScrobbleRoutes)
  app = hono
  trackId = await seedTrack()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  sqlite.close()
})

describe('Last.fm signatures and authorization', () => {
  it('sorts parameter names and excludes format and api_sig before hashing', () => {
    const params = { token: 'request-token', method: 'auth.getSession', format: 'json', api_sig: 'ignored', api_key: 'test-key' }
    const expected = '51430edb8518fa6d68c4538688f70897'
    expect(signLastfmParams(params, LASTFM_SECRET)).toBe(expected)
    expect(signLastfmParams(Object.fromEntries(Object.entries(params).reverse()), LASTFM_SECRET)).toBe(expected)
    expect(signLastfmParams({ ...params, token: 'changed' }, LASTFM_SECRET)).not.toBe(expected)
  })

  it('requests an unsigned authorization token and builds a URL-safe authorization URL', async () => {
    const fetcher = fetcherReturning({ token: 'token +/&?' })
    await expect(createLastfmAuthorization(env, fetcher)).resolves.toEqual({
      token: 'token +/&?', authorizationUrl: 'https://www.last.fm/api/auth/?api_key=test-key&token=token+%2B%2F%26%3F',
    })
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('https://ws.audioscrobbler.com/2.0/')
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(Object.fromEntries(paramsOf(fetcher))).toEqual({ method: 'auth.getToken', api_key: 'test-key', format: 'json' })
  })

  it('signs auth.getSession with the trimmed token and returns only the session key', async () => {
    const fetcher = fetcherReturning({ session: { key: 'session-key', name: 'listener' } })
    await expect(exchangeLastfmSession(env, '  request-token  ', fetcher)).resolves.toBe('session-key')
    const params = paramsOf(fetcher)
    expect(params.get('method')).toBe('auth.getSession')
    expect(params.get('token')).toBe('request-token')
    expect(params.get('api_sig')).toBe('51430edb8518fa6d68c4538688f70897')
  })

  it('rejects an invalid session response and malformed authorization tokens without fetching', async () => {
    const fetcher = fetcherReturning({ session: {} })
    await expect(exchangeLastfmSession(env, 'token', fetcher)).rejects.toMatchObject({ code: 'lastfm_invalid_response' })
    fetcher.mockClear()
    for (const token of ['', ' '.repeat(2), 'x'.repeat(513), 'bad\nvalue']) {
      await expect(exchangeLastfmSession(env, token, fetcher)).rejects.toMatchObject({ status: 400 })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('ListenBrainz token validation', () => {
  it('sends the trimmed user token to the validation endpoint', async () => {
    const fetcher = fetcherReturning({ valid: true })
    await expect(validateListenBrainzToken('  user-token  ', fetcher)).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledWith('https://api.listenbrainz.org/1/auth/token', expect.objectContaining({
      method: 'GET', headers: { Authorization: 'Token user-token', Accept: 'application/json' }, redirect: 'manual',
    }))
  })

  it.each([
    [401, { valid: true }], [403, { valid: true }], [200, { valid: false }],
  ])('marks HTTP %i with valid=%j as an auth failure', async (status, body) => {
    await expect(validateListenBrainzToken('user-token', fetcherReturning(body, status)))
      .rejects.toMatchObject({ code: 'listenbrainz_invalid_token', authFailed: true })
  })

  it.each([500, 200])('does not treat HTTP %i with a missing/invalid payload as a bad token', async (status) => {
    const fetcher = fetcherReturning(status === 200 ? {} : { valid: true }, status)
    await expect(validateListenBrainzToken('user-token', fetcher))
      .rejects.toMatchObject({ code: `listenbrainz_http_${status}`, authFailed: false })
  })

  it('rejects empty, oversized and control-character tokens before fetching', async () => {
    const fetcher = fetcherReturning({ valid: true })
    for (const token of ['', 'x'.repeat(4097), 'bad\ntoken']) {
      await expect(validateListenBrainzToken(token, fetcher)).rejects.toMatchObject({ status: 400 })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('parseMusicScrobbleEventInput', () => {
  it('trims ids and accepts inclusive timestamp, duration and event-id boundaries', () => {
    expect(parseMusicScrobbleEventInput({ ...INPUT, trackId: '  track-1  ', eventId: ' event-1 ', playedAt: NOW + 300_000 }, NOW))
      .toEqual({ ...INPUT, playedAt: NOW + 300_000 })
    expect(parseMusicScrobbleEventInput({ ...INPUT, eventId: 'e'.repeat(128), playedAt: 1, durationMs: 86_400_000 }, NOW))
      .toMatchObject({ eventId: 'e'.repeat(128), playedAt: 1, durationMs: 86_400_000 })
    expect(parseMusicScrobbleEventInput({ ...INPUT, kind: 'now-playing' }, NOW).kind).toBe('now-playing')
  })

  it.each([
    null, [], 'event', 1,
    { ...INPUT, trackId: '' }, { ...INPUT, trackId: 1 }, { ...INPUT, trackId: 'x'.repeat(129) },
    { ...INPUT, eventId: '' }, { ...INPUT, eventId: 'bad id' }, { ...INPUT, eventId: 'bad/id' },
    { ...INPUT, eventId: 'x'.repeat(129) }, { ...INPUT, eventId: 1 },
    { ...INPUT, kind: 'playing' }, { ...INPUT, kind: null },
    { ...INPUT, playedAt: 0 }, { ...INPUT, playedAt: -1 }, { ...INPUT, playedAt: 1.5 },
    { ...INPUT, playedAt: '1700000000000' }, { ...INPUT, playedAt: NOW + 300_001 },
    { ...INPUT, playedAt: Number.MAX_SAFE_INTEGER + 1 }, { ...INPUT, playedAt: Number.NaN },
    { ...INPUT, durationMs: 0 }, { ...INPUT, durationMs: -1 }, { ...INPUT, durationMs: 1.5 },
    { ...INPUT, durationMs: 86_400_001 }, { ...INPUT, durationMs: '185000' },
  ])('rejects invalid input %#', (value) => {
    expect(() => parseMusicScrobbleEventInput(value, NOW)).toThrowError(expect.objectContaining({ status: 400 }))
  })
})

describe('scrobble accounts and event queue', () => {
  it('stores ciphertext and never exposes plaintext tokens through account or event reads', async () => {
    const token = 'super-secret-session-key'
    await saveMusicScrobbleAccount(env, USER, 'lastfm', token)
    await seedEvent()
    const stored = await env.DB.prepare('SELECT token_ciphertext FROM music_scrobble_account WHERE user_id = ?1').bind(USER).first<{ token_ciphertext: string }>()
    expect(stored?.token_ciphertext).toMatch(/^v1\./)
    expect(stored?.token_ciphertext).not.toContain(token)
    expect(JSON.stringify(await getMusicScrobbleAccount(env.DB, USER))).not.toContain(token)
    expect(JSON.stringify(await listMusicScrobbles(env.DB, USER))).not.toContain(token)
    expect(JSON.stringify(await (await call('GET', '')).json())).not.toContain(token)
  })

  it('refuses to queue without an enabled account', async () => {
    await expect(enqueueMusicScrobble(env, USER, { ...INPUT, trackId })).rejects.toMatchObject({ status: 409 })
    await expect(enqueueMusicScrobble(env, USER, { ...INPUT, trackId: 'missing' })).rejects.toMatchObject({ status: 409 })
  })

  it('returns 404 for a missing track and queues nothing', async () => {
    await seedLastfm()
    await expect(enqueueMusicScrobble(env, USER, { ...INPUT, trackId: 'missing' })).rejects.toMatchObject({ status: 404 })
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([])
  })

  it('snapshots track metadata and ignores a duplicate event without overwriting the original', async () => {
    await seedLastfm()
    const first = await enqueueMusicScrobble(env, USER, { ...INPUT, trackId })
    expect(first).toMatchObject({
      eventId: INPUT.eventId, trackId, provider: 'lastfm', kind: 'scrobble', status: 'pending', attempts: 0,
      payload: { title: 'Song', artists: ['Artist A', 'Artist B'], album: 'Album' },
    })
    await store.updateTrackMetadata(trackId, { title: 'Renamed', artists: [], album: '' })
    const duplicate = await enqueueMusicScrobble(env, USER, { ...INPUT, trackId, kind: 'now-playing', playedAt: PLAYED_AT + 1 })
    expect(duplicate).toEqual(first)
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([first])
  })

  it('isolates identical event ids and track reads by user', async () => {
    await seedLastfm()
    await seedLastfm(OTHER_USER)
    const otherTrack = await seedTrack(OTHER_USER)
    const mine = await enqueueMusicScrobble(env, USER, { ...INPUT, trackId })
    const other = await enqueueMusicScrobble(env, OTHER_USER, { ...INPUT, trackId: otherTrack })
    expect(other.eventId).toBe(mine.eventId)
    expect((await listMusicScrobbles(env.DB, USER)).map((event) => event.trackId)).toEqual([trackId])
    expect((await listMusicScrobbles(env.DB, OTHER_USER)).map((event) => event.trackId)).toEqual([otherTrack])
    await expect(enqueueMusicScrobble(env, OTHER_USER, { ...INPUT, trackId })).rejects.toMatchObject({ status: 404 })
  })

  it('exposes route validation, account redaction and provider auth failures', async () => {
    expect((await call('POST', '/events', { ...INPUT, playedAt: NOW + 300_001 })).status).toBe(400)
    expect((await call('PUT', '/account', { provider: 'lastfm', token: 'plaintext-session' })).status).toBe(200)
    const accountText = await (await call('GET', '')).text()
    expect(accountText).toContain('"provider":"lastfm"')
    expect(accountText).not.toContain('plaintext-session')
    expect(accountText).not.toContain('token_ciphertext')

    vi.stubGlobal('fetch', fetcherReturning({ valid: false }))
    const rejected = await call('PUT', '/account', { provider: 'listenbrainz', token: 'bad-token' })
    expect(rejected.status).toBe(409)
    expect(await getMusicScrobbleAccount(env.DB, USER)).toMatchObject({ provider: 'lastfm' })
  })
})

describe('drainMusicScrobbles', () => {
  it('posts a signed Last.fm scrobble with seconds, metadata and the stored session key', async () => {
    await seedLastfm()
    await seedEvent()
    const fetcher = fetcherReturning({ scrobbles: {} })
    await expect(drainMusicScrobbles(env, NOW, 100, fetcher)).resolves.toEqual({ sent: 1, failed: 0, authFailed: 0 })
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://ws.audioscrobbler.com/2.0/')
    expect(Object.fromEntries(paramsOf(fetcher))).toEqual({
      method: 'scrobble', 'artist[0]': 'Artist A, Artist B', 'track[0]': 'Song', sk: 'session-key',
      'album[0]': 'Album', 'timestamp[0]': '1700000000', 'duration[0]': '185',
      api_key: 'test-key', format: 'json', api_sig: '2fe0223b2d7f1214e472aae44913f413',
    })
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([
      expect.objectContaining({ status: 'sent', attempts: 1, nextRetryAt: null, lastError: '' }),
    ])
  })

  it('posts Last.fm now-playing fields without a scrobble timestamp', async () => {
    await seedLastfm()
    await seedEvent({ kind: 'now-playing' })
    const fetcher = fetcherReturning({ nowplaying: {} })
    await drainMusicScrobbles(env, NOW, 100, fetcher)
    const params = paramsOf(fetcher)
    expect(params.get('method')).toBe('updateNowPlaying')
    expect(params.get('artist')).toBe('Artist A, Artist B')
    expect(params.get('track')).toBe('Song')
    expect(params.get('album')).toBe('Album')
    expect(params.get('duration')).toBe('185')
    expect(params.has('timestamp[0]')).toBe(false)
    expect(params.has('duration[0]')).toBe(false)
    expect(params.get('api_sig')).toBe(signLastfmParams(Object.fromEntries(params), LASTFM_SECRET))
  })

  it.each(['scrobble', 'now-playing'] as const)('posts the ListenBrainz %s payload', async (kind) => {
    await saveMusicScrobbleAccount(env, USER, 'listenbrainz', 'lb-user-token')
    await seedEvent({ kind })
    const fetcher = fetcherReturning({ status: 'ok' })
    await expect(drainMusicScrobbles(env, NOW, 100, fetcher)).resolves.toEqual({ sent: 1, failed: 0, authFailed: 0 })
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('https://api.listenbrainz.org/1/submit-listens')
    expect(new Headers(init?.headers).get('authorization')).toBe('Token lb-user-token')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual({
      listen_type: kind === 'now-playing' ? 'playing' : 'single',
      listens: [{
        listened_at: 1_700_000_000,
        track_metadata: {
          artist_name: 'Artist A, Artist B', track_name: 'Song', release_name: 'Album',
          additional_info: { duration_ms: DURATION_MS },
        },
      }],
    })
  })

  it('retries a failed event only after its backoff expires', async () => {
    await seedLastfm()
    await seedEvent()
    const fetcher = fetcherReturning({ error: 11 }, 500)
    await expect(drainMusicScrobbles(env, NOW, 100, fetcher)).resolves.toEqual({ sent: 0, failed: 1, authFailed: 0 })
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([
      expect.objectContaining({ status: 'failed', attempts: 1, nextRetryAt: NOW + 60_000, lastError: 'lastfm_11' }),
    ])
    await expect(drainMusicScrobbles(env, NOW + 59_999, 100, fetcher)).resolves.toEqual({ sent: 0, failed: 0, authFailed: 0 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockResolvedValue(Response.json({ scrobbles: {} }))
    await expect(drainMusicScrobbles(env, NOW + 60_000, 100, fetcher)).resolves.toEqual({ sent: 1, failed: 0, authFailed: 0 })
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([
      expect.objectContaining({ status: 'sent', attempts: 2, nextRetryAt: null, lastError: '' }),
    ])
  })

  it.each([
    ['lastfm', 'session-key', { error: 4 }, 200, 'lastfm_4'],
    ['listenbrainz', 'lb-user-token', {}, 401, 'listenbrainz_auth_failed'],
    ['listenbrainz', 'lb-user-token', {}, 403, 'listenbrainz_auth_failed'],
  ] as const)('marks %s rejection as auth_failed without scheduling a retry', async (provider, token, body, status, code) => {
    await saveMusicScrobbleAccount(env, USER, provider, token)
    await seedEvent()
    const fetcher = fetcherReturning(body, status)
    await expect(drainMusicScrobbles(env, NOW, 100, fetcher)).resolves.toEqual({ sent: 0, failed: 0, authFailed: 1 })
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([
      expect.objectContaining({ status: 'auth_failed', attempts: 1, nextRetryAt: null, lastError: code }),
    ])
    await expect(drainMusicScrobbles(env, NOW + 86_400_000, 100, fetcher)).resolves.toEqual({ sent: 0, failed: 0, authFailed: 0 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('marks a changed provider as auth_failed and sends no stale credential upstream', async () => {
    await seedLastfm()
    await seedEvent()
    await saveMusicScrobbleAccount(env, USER, 'listenbrainz', 'new-token')
    const fetcher = fetcherReturning({ status: 'ok' })
    await expect(drainMusicScrobbles(env, NOW, 100, fetcher)).resolves.toEqual({ sent: 0, failed: 0, authFailed: 1 })
    expect(fetcher).not.toHaveBeenCalled()
    expect(await listMusicScrobbles(env.DB, USER)).toEqual([
      expect.objectContaining({ status: 'auth_failed', lastError: 'scrobble_credential_unavailable' }),
    ])
  })
})
