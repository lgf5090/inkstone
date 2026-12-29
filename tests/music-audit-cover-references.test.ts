import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { runMusicMaintenance } from '../src/worker/music/cleanup'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const ALICE = 'a'.repeat(26)
const BOB = 'b'.repeat(26)
const PNG_1PX = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3CnwAAAABJRU5ErkJggg==',
  'base64',
))
const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
const mocks = vi.hoisted(() => ({ userId: 'a'.repeat(26) }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

let sqlite: DatabaseSync
let db: D1Database
let bucket: TestR2Bucket
let env: Env
let store: MusicStore

const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

async function send(method: string, path: string, body?: BodyInit, contentType?: string): Promise<Response> {
  const headers: Record<string, string> = { 'x-test-user': mocks.userId }
  if (contentType) headers['content-type'] = contentType
  return app.request(path, { method, headers, body }, env)
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

async function startUpload(title = 'Song'): Promise<string> {
  const response = await send('POST', '/api/music/uploads', JSON.stringify({
    filename: `${title.toLowerCase().replace(/\s+/g, '-')}.mp3`,
    mime: 'audio/mpeg',
    size: MP3_BYTES.byteLength,
    format: 'mp3',
    metadata: { title },
  }), 'application/json')
  expect(response.status).toBe(201)
  return (await json<{ uploadId: string }>(response)).uploadId
}

async function uploadCover(uploadId: string, bytes = PNG_1PX): Promise<string> {
  const response = await send('PUT', `/api/music/uploads/${uploadId}/cover`, bytes, 'image/png')
  expect(response.status).toBe(200)
  return (await json<{ key: string }>(response)).key
}

function cleanupCount(key: string): number {
  return (sqlite.prepare('SELECT COUNT(*) AS count FROM music_cleanup WHERE object_key = ?').get(key) as { count: number }).count
}

function ledgerCount(key: string, userId = ALICE): number {
  return (sqlite.prepare('SELECT COUNT(*) AS count FROM music_object WHERE user_id = ? AND r2_key = ?').get(userId, key) as { count: number }).count
}



beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  env = testBindings(db, { FILES: bucket })
  store = new MusicStore(db, ALICE)
  mocks.userId = ALICE
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('music cover reference protection', () => {
  it('counts upload task covers so cancelling one task never deletes a cover another task uses', async () => {
    const idA = await startUpload('Alpha')
    const idB = await startUpload('Beta')
    const keyA = await uploadCover(idA)
    const keyB = await uploadCover(idB)
    expect(keyB).toBe(keyA)
    expect(await store.objectReferenceCount(keyA)).toBe(2)

    // Cancel B: its abort clears its own cover_key and must leave the shared image for A.
    expect((await send('DELETE', `/api/music/uploads/${idB}`)).status).toBe(200)
    expect(bucket.objects.has(keyA)).toBe(true)
    expect(await bucket.head(keyA)).not.toBeNull()

    // Complete A with its audio part; the track takes over the cover reference.
    expect((await send('PUT', `/api/music/uploads/${idA}/parts/1`, MP3_BYTES)).status).toBe(200)
    const completed = await send('POST', `/api/music/uploads/${idA}/complete`)
    expect(completed.status).toBe(200)
    expect(bucket.objects.has(keyA)).toBe(true)
    expect((await send('GET', `/api/music/media/cover/${idA}`)).status).toBe(200)
    const uploadRow = sqlite.prepare('SELECT cover_key FROM music_upload WHERE id = ?').get(idA) as { cover_key: string | null }
    expect(uploadRow.cover_key).toBeNull()
    expect((await store.getTrack(idA))?.coverKey).toBe(keyA)
  })

  it('sweep re-checks references before deleting R2 and never removes another user ledger row', async () => {
    const coverKey = 'music/covers/shared-reused.png'
    const audioKey = 'music/mp3/unreferenced-audio.mp3'
    // A queued cover deletion from an earlier track, followed by a new track reusing the same key.
    await bucket.put(coverKey, PNG_1PX)
    await store.registerObject({ r2Key: coverKey, format: 'cover', quality: 'original', size: PNG_1PX.byteLength })
    await db.prepare('INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)')
      .bind(coverKey, ALICE, Date.now()).run()
    await store.queueCleanup([audioKey])
    await bucket.delete(audioKey)
    // Restore R2 bytes only for the cover being reused; audioKey stays a genuinely dead object.
    const freshTrack = await store.upsertTrack({
      provider: 'netease', providerId: 'new-track', title: 'New', coverKey, r2Key: null,
    })
    await store.registerObject({ r2Key: coverKey, format: 'cover', quality: 'original', size: PNG_1PX.byteLength })
    expect(freshTrack.coverKey).toBe(coverKey)

    // A second account holds a ledger row with the same r2_key value; sweep must scope by user_id.
    await bucket.put(audioKey, MP3_BYTES)
    await db.prepare(
      `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at)
       VALUES (?1, ?2, NULL, 'mp3', 'original', 10, '', 1)`,
    ).bind(BOB, audioKey).run()

    await runMusicMaintenance(env)

    // Referenced cover: queue entry dropped, R2 bytes and ledger row intact, media route serves 200.
    expect(cleanupCount(coverKey)).toBe(0)
    expect(bucket.objects.has(coverKey)).toBe(true)
    expect(await bucket.head(coverKey)).not.toBeNull()
    expect(ledgerCount(coverKey, ALICE)).toBe(1)
    expect((await send('GET', `/api/music/media/cover/${freshTrack.id}`)).status).toBe(200)

    // Unreferenced audio was deleted for ALICE, but BOB's ledger row for the same key survived.
    expect(cleanupCount(audioKey)).toBe(0)
    expect(ledgerCount(audioKey, ALICE)).toBe(0)
    expect(ledgerCount(audioKey, BOB)).toBe(1)
  })

  it('reusing a ledger-known cover revokes pending cleanup and restores missing R2 bytes', async () => {
    const idA = await startUpload('First')
    const key = await uploadCover(idA)
    // Simulate a stale cleanup queue entry left behind while the ledger row still exists.
    await db.prepare('INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)')
      .bind(key, ALICE, Date.now()).run()

    const idB = await startUpload('Second')
    expect(await uploadCover(idB)).toBe(key)
    expect(cleanupCount(key)).toBe(0)

    // Even if the physical object was already deleted while its ledger row remained, reuse repairs it.
    await bucket.delete(key)
    await db.prepare('INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)')
      .bind(key, ALICE, Date.now()).run()
    const idC = await startUpload('Third')
    expect(await uploadCover(idC)).toBe(key)
    expect(bucket.objects.has(key)).toBe(true)
    expect(cleanupCount(key)).toBe(0)

    await runMusicMaintenance(env)
    expect(bucket.objects.has(key)).toBe(true)
  })

  it('keeps a playlist cover shared with another playlist or track until the last reference is gone', async () => {
    const first = await json<{ id: string }>(await send('POST', '/api/music/library/playlists', JSON.stringify({ name: 'One' }), 'application/json'))
    const second = await json<{ id: string }>(await send('POST', '/api/music/library/playlists', JSON.stringify({ name: 'Two' }), 'application/json'))
    const key = `music/covers/${ALICE}/shared-playlist-cover.png`
    await bucket.put(key, PNG_1PX, { httpMetadata: { contentType: 'image/png' } })
    await store.registerObject({ r2Key: key, format: 'cover', quality: 'original', size: PNG_1PX.byteLength })
    await store.updatePlaylist(first.id, { coverKey: key, coverUrl: `/api/music/media/cover/playlist/${first.id}` })
    await store.updatePlaylist(second.id, { coverKey: key })

    // Removing playlist A's cover leaves playlist B's shared cover served by the media route.
    expect((await send('DELETE', `/api/music/library/playlists/${first.id}/cover`)).status).toBe(200)
    expect(bucket.objects.has(key)).toBe(true)
    expect(ledgerCount(key)).toBe(1)
    expect((await send('GET', `/api/music/media/cover/playlist/${second.id}`)).status).toBe(200)

    // Changing playlist B's cover URL also keeps the key while a track still references it.
    const track = await store.upsertTrack({
      provider: 'netease', providerId: 'uses-playlist-cover', title: 'T', coverKey: key, r2Key: null,
    })
    expect((await send('PATCH', `/api/music/library/playlists/${second.id}`, JSON.stringify({ coverUrl: 'https://cdn.example.com/other.png' }), 'application/json')).status).toBe(200)
    expect(bucket.objects.has(key)).toBe(true)
    expect((await send('GET', `/api/music/media/cover/${track.id}`)).status).toBe(200)

    // Deleting a playlist that points at the track's cover does not delete the track's cover either.
    await store.updatePlaylist(second.id, { coverKey: key })
    expect((await send('DELETE', `/api/music/library/playlists/${second.id}`)).status).toBe(200)
    expect(bucket.objects.has(key)).toBe(true)
    expect((await send('GET', `/api/music/media/cover/${track.id}`)).status).toBe(200)

    // Once the last reference (the track) is deleted, normal release deletes the R2 bytes.
    await store.deleteTrack(track.id)
    await runMusicMaintenance(env)
    expect(bucket.objects.has(key)).toBe(false)
  })
})
