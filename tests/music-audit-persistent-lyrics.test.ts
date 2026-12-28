// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { musicTrackKey, type MusicTrack } from '../src/shared/music/model'
import type { AppBindings, Env } from '../src/worker/env'
import { SCHEMA_MIGRATIONS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore, type MusicTrackInput } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-persistent'
const OTHER_USER = 'user-other'
const DAY_MS = 24 * 60 * 60 * 1000
const EMBEDDED_LRC = '[00:01.00]Embedded opening\n[00:05.00]Embedded chorus'

interface LyricBody {
  lrc: string
  source: string
  roma?: string
  revision?: number
}

let sqlite: DatabaseSync
let env: Env
let store: MusicStore
let app: Hono<AppBindings>

function trackInput(overrides: Partial<MusicTrackInput> = {}): MusicTrackInput {
  return {
    provider: 'upload',
    providerId: 'upload-1',
    kind: 'song',
    title: 'Uploaded Song',
    artists: [{ id: '', name: 'Singer' }],
    album: '',
    ...overrides,
  }
}

async function createTrack(overrides: Partial<MusicTrackInput> = {}): Promise<MusicTrack> {
  return store.upsertTrack(trackInput(overrides))
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'x-test-user': USER }
  if (body !== undefined) headers['content-type'] = 'application/json'
  return app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env)
}

function mockProviderLyric(lrc: string): void {
  env.MUSIC_UPSTREAM_API = 'https://music.example/api'
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/lyric/new') {
      return Response.json({
        code: 200,
        lrc: { lyric: lrc },
        tlyric: { lyric: '' },
        yrc: { lyric: '' },
      })
    }
    throw new Error(`Unexpected provider request: ${url.pathname}`)
  }))
}

function countRows(table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  store = new MusicStore(env.DB, USER)
  const server = new Hono<AppBindings>()
  server.onError((error, c) => errorResponse(c, error))
  server.use('/api/music/*', async (c, next) => {
    const userId = c.req.header('x-test-user') ?? USER
    c.set('userId', userId)
    c.set('user', {
      id: userId,
      username: userId,
      login: userId,
      name: userId,
      avatarUrl: '',
      role: 'owner',
      createdAt: 0,
      settingsRaw: '{}',
    })
    await next()
  })
  server.route('/api/music', musicRoutes)
  app = server
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('persistent track lyrics', () => {
  it('serves uploaded embedded lyrics after 31 days and keeps them out of the online cache', async () => {
    const track = await createTrack({ providerId: 'upload-31d' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBEDDED_LRC })

    expect(countRows('music_lyric')).toBe(0)
    const future = Date.now() + 31 * DAY_MS
    expect(await store.getLyric(trackKey, { now: future })).toMatchObject({
      lrc: EMBEDDED_LRC,
      source: 'embedded',
    })

    vi.useFakeTimers()
    vi.setSystemTime(future)
    const response = await call('GET', `/api/music/library/lyrics/${track.id}`)
    expect(response.status).toBe(200)
    const body = await response.json() as LyricBody
    expect(body).toMatchObject({ lrc: EMBEDDED_LRC, source: 'embedded' })
    expect(typeof body.revision).toBe('number')
  })

  it('restores embedded lyrics after an online match overwrote them', async () => {
    const track = await createTrack({ providerId: 'upload-restore' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBEDDED_LRC, roma: 'embedded romaji' })

    mockProviderLyric('[00:09.00]Online replacement')
    const applied = await call('POST', `/api/music/library/lyrics/${track.id}/apply`, {
      provider: 'netease',
      providerId: 'provider-song-1',
    })
    expect(applied.status).toBe(200)
    expect(await store.getLyric(trackKey)).toMatchObject({
      lrc: '[00:09.00]Online replacement',
      source: 'netease',
      roma: 'embedded romaji',
    })

    const restored = await call('POST', `/api/music/library/lyrics/${track.id}/restore-embedded`)
    expect(restored.status).toBe(200)
    expect(await restored.json()).toMatchObject({ lrc: EMBEDDED_LRC, source: 'embedded' })
    expect(await store.getLyric(trackKey)).toMatchObject({ lrc: EMBEDDED_LRC, roma: 'embedded romaji' })
  })

  it('restores the embedded draft on DELETE instead of erasing it and deletes unbacked manual rows', async () => {
    const backed = await createTrack({ providerId: 'upload-backed' })
    const backedKey = musicTrackKey(backed.provider, backed.providerId)
    await store.saveLyric({ trackKey: backedKey, source: 'embedded', lrc: EMBEDDED_LRC })
    const manual = await call('PUT', `/api/music/library/lyrics/${backed.id}/manual`, {
      content: '[00:01.00]My manual words',
    })
    expect(manual.status).toBe(200)
    expect(countRows('music_lyric')).toBe(0)
    expect(await store.getLyric(backedKey, { now: Date.now() + 31 * DAY_MS })).toMatchObject({
      lrc: '[00:01.00]My manual words',
      source: 'manual',
    })

    const deleted = await call('DELETE', `/api/music/library/lyrics/${backed.id}`)
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ cleared: true })
    expect(await store.getLyric(backedKey)).toMatchObject({ lrc: EMBEDDED_LRC, source: 'embedded' })

    const manualOnly = await createTrack({ providerId: 'upload-manual-only' })
    const manualOnlyKey = musicTrackKey(manualOnly.provider, manualOnly.providerId)
    await store.saveLyric({ trackKey: manualOnlyKey, source: 'manual', lrc: 'standalone manual' })
    expect((await call('DELETE', `/api/music/library/lyrics/${manualOnly.id}`)).status).toBe(200)
    expect(await store.getLyric(manualOnlyKey)).toBeNull()
  })

  it('never prunes persistent or manual/embedded lyrics with the online cache TTL', async () => {
    const embeddedTrack = await createTrack({ providerId: 'upload-prune-embedded' })
    const manualTrack = await createTrack({ providerId: 'upload-prune-manual' })
    const embeddedKey = musicTrackKey(embeddedTrack.provider, embeddedTrack.providerId)
    const manualKey = musicTrackKey(manualTrack.provider, manualTrack.providerId)
    await store.saveLyric({ trackKey: embeddedKey, source: 'embedded', lrc: EMBEDDED_LRC })
    await store.saveLyric({ trackKey: manualKey, source: 'manual', lrc: 'manual survives' })
    await store.saveLyric({ trackKey: 'netease:99', source: 'netease', lrc: '[00:01]cached' })
    sqlite.prepare(`UPDATE music_lyric SET fetched_at = ?`).run(Date.now() - 31 * DAY_MS)

    expect(await store.pruneLyrics()).toBe(1)
    expect(countRows('music_lyric')).toBe(0)
    expect(await store.getLyric(embeddedKey, { now: Date.now() + 31 * DAY_MS })).toMatchObject({ lrc: EMBEDDED_LRC })
    expect(await store.getLyric(manualKey, { now: Date.now() + 31 * DAY_MS })).toMatchObject({ lrc: 'manual survives' })
  })

  it('keeps existing roma when input omits it and clears it on explicit empty string', async () => {
    const track = await createTrack({ providerId: 'upload-roma' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBEDDED_LRC, roma: 'first roma' })
    await store.saveLyric({ trackKey, source: 'manual', lrc: 'manual body' })
    expect((await store.getLyric(trackKey))?.roma).toBe('first roma')
    await store.saveLyric({ trackKey, source: 'manual', lrc: 'manual body 2', roma: '' })
    expect((await store.getLyric(trackKey))?.roma).toBeUndefined()

    const onlineKey = 'netease:123'
    await store.saveLyric({ trackKey: onlineKey, lrc: 'online v1', roma: 'cached roma' })
    await store.saveLyric({ trackKey: onlineKey, lrc: 'online v2' })
    expect((await store.getLyric(onlineKey))?.roma).toBe('cached roma')
    await store.saveLyric({ trackKey: onlineKey, lrc: 'online v3', roma: '' })
    expect((await store.getLyric(onlineKey))?.roma).toBeUndefined()
  })

  it('removes persistent lyrics in the same transaction when a track is deleted', async () => {
    const track = await createTrack({ providerId: 'upload-delete-row' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBEDDED_LRC })

    await store.deleteTrack(track.id)
    expect(countRows('music_track_lyric')).toBe(0)
  })

  it('migrates legacy manual and embedded cache rows for matching owner and track id', async () => {
    const uploadTrack = await createTrack({ providerId: 'legacy-upload' })
    const webdavTrack = await createTrack({
      provider: 'webdav',
      providerId: 'target-album:song.mp3',
    })
    const otherTrack = await new MusicStore(env.DB, OTHER_USER).upsertTrack(trackInput({
      provider: 'upload',
      providerId: 'other-upload',
    }))
    const webdavKey = musicTrackKey(webdavTrack.provider, webdavTrack.providerId)
    const now = Date.now()
    sqlite.prepare(
      `INSERT INTO music_lyric (user_id, track_key, source, lrc, tlyric, yrc, roma, fetched_at)
       VALUES (?, ?, ?, ?, '', '', ?, ?)`,
    ).run(USER, `upload:${uploadTrack.providerId}`, 'embedded', EMBEDDED_LRC, 'legacy roma', now)
    sqlite.prepare(
      `INSERT INTO music_lyric (user_id, track_key, source, lrc, tlyric, yrc, fetched_at)
       VALUES (?, ?, 'manual', 'legacy manual', '', '', ?)`,
    ).run(USER, webdavKey, now)
    sqlite.prepare(
      `INSERT INTO music_lyric (user_id, track_key, source, lrc, fetched_at)
       VALUES (?, 'upload:missing-track', 'embedded', 'orphan', ?)`,
    ).run(USER, now)
    sqlite.prepare(
      `INSERT INTO music_lyric (user_id, track_key, source, lrc, fetched_at)
       VALUES (?, ?, 'embedded', 'wrong owner', ?)`,
    ).run(USER, `upload:${otherTrack.providerId}`, now)

    const migration = SCHEMA_MIGRATIONS.find((entry) => (
      entry.version >= 643 && entry.statements.some((sql) => sql.includes('music_track_lyric'))
    ))
    expect(migration).toBeDefined()
    for (const statement of migration!.statements) sqlite.exec(statement)
    for (const statement of migration!.statements) sqlite.exec(statement)

    const rows = sqlite.prepare(
      `SELECT track_id, source, lrc, roma, locked, embedded_backup_json
         FROM music_track_lyric WHERE user_id = ? ORDER BY track_id`,
    ).all(USER) as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    const migratedUpload = rows.find((row) => row.track_id === uploadTrack.id)
    const migratedWebdav = rows.find((row) => row.track_id === webdavTrack.id)
    expect(migratedUpload).toMatchObject({
      source: 'embedded',
      lrc: EMBEDDED_LRC,
      roma: 'legacy roma',
    })
    expect(String(migratedUpload?.embedded_backup_json)).not.toBe('{}')
    expect(migratedWebdav).toMatchObject({ source: 'manual', lrc: 'legacy manual', locked: 1 })
    expect(await store.getLyric(`upload:${uploadTrack.providerId}`, { now: now + 31 * DAY_MS }))
      .toMatchObject({ lrc: EMBEDDED_LRC })
  })
})
