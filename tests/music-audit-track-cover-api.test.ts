// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import type { MusicTrack } from '../src/shared/music/model'
import { musicRoutes } from '../src/worker/routes/music'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const ALICE = 'a'.repeat(26)
const BOB = 'b'.repeat(26)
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

function jpegBytes(seed: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    0x00, 0x02,
    0x00, 0x03,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    seed, 0xff, 0xd9,
  ])
}

const JPEG_ONE = jpegBytes(11)
const JPEG_TWO = jpegBytes(22)

let sqlite: DatabaseSync
let db: D1Database
let bucket: TestR2Bucket
let env: Env
let store: MusicStore

const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

async function send(method: string, path: string, body?: Uint8Array<ArrayBuffer>, contentType?: string): Promise<Response> {
  const headers: Record<string, string> = {}
  if (contentType) headers['content-type'] = contentType
  const init: RequestInit = { method, headers }
  if (body !== undefined) init.body = body
  return await app.request(path, init, env)
}

async function createTrack(userId: string, title: string, providerId: string): Promise<MusicTrack> {
  mocks.userId = userId
  const response = await app.request('/api/music/library/tracks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tracks: [{
        provider: 'upload',
        providerId,
        kind: 'song',
        title,
        artists: [{ id: 'artist-1', name: '胡彦斌' }],
        album: '',
        albumId: '',
        coverUrl: '',
        durationMs: 180_000,
        format: 'flac',
        bitrate: 900_000,
      }],
    }),
  }, env)
  expect(response.status).toBe(200)
  const saved = (await response.json()) as { tracks: MusicTrack[] }
  mocks.userId = ALICE
  return saved.tracks[0]!
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  env = testBindings(db, { FILES: bucket }) as Env
  store = new MusicStore(db, ALICE)
  mocks.userId = ALICE
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('owner track cover PUT/DELETE routes', () => {
  it('lets the owner upload a binary cover, serve it via the cover endpoint and bump updatedAt', async () => {
    const track = await createTrack(ALICE, '月光', 'track-owner-1')
    const before = (await store.getTrack(track.id))!
    const response = await send('PUT', `/api/music/library/tracks/${track.id}/cover`, JPEG_ONE, 'image/jpeg')
    expect(response.status).toBe(200)
    const { track: updated } = (await response.json()) as { track: MusicTrack }
    expect(updated.coverKey).not.toBe('')
    expect(updated.updatedAt).toBeGreaterThan(before.updatedAt)
    expect(bucket.objects.has(updated.coverKey)).toBe(true)

    const media = await send('GET', `/api/music/media/cover/${track.id}`)
    expect(media.status).toBe(200)
    expect((await media.arrayBuffer()).byteLength).toBeGreaterThan(0)

    const fromDb = (await store.getTrack(track.id))!
    expect(fromDb.coverKey).toBe(updated.coverKey)
  })

  it('supports multipart cover uploads in the cover field', async () => {
    const track = await createTrack(ALICE, '月光 multipart', 'track-owner-multipart')
    const form = new FormData()
    form.append('cover', new File([JPEG_ONE], 'cover.jpg', { type: 'image/jpeg' }))
    const response = await app.request(`/api/music/library/tracks/${track.id}/cover`, {
      method: 'PUT',
      body: form,
    }, env)
    expect(response.status).toBe(200)
    const { track: updated } = (await response.json()) as { track: MusicTrack }
    expect(updated.coverKey).not.toBe('')
    const fetched = (await (await send('GET', `/api/music/library/tracks/${track.id}`)).json()) as { track: MusicTrack }
    expect(fetched.track.coverKey).toBe(updated.coverKey)
  })

  it('never deletes an old shared cover still referenced by another track, and releases it when unreferenced', async () => {
    const first = await createTrack(ALICE, '共享封面 A', 'shared-a')
    const second = await createTrack(ALICE, '共享封面 B', 'shared-b')

    const coverARes = await send('PUT', `/api/music/library/tracks/${first.id}/cover`, JPEG_ONE, 'image/jpeg')
    const keyA = ((await coverARes.json()) as { track: MusicTrack }).track.coverKey
    expect(keyA).not.toBe('')
    // Attach the same key to the second track directly (as an upload would via content addressing).
    sqlite.prepare('UPDATE music_track SET cover_key = ?, cover_url = ? WHERE user_id = ? AND id = ?')
      .run(keyA, `/api/music/media/cover/${second.id}`, ALICE, second.id)
    expect(await store.objectReferenceCount(keyA)).toBe(2)

    const coverBRes = await send('PUT', `/api/music/library/tracks/${first.id}/cover`, JPEG_TWO, 'image/jpeg')
    const updatedFirst = ((await coverBRes.json()) as { track: MusicTrack }).track
    expect(updatedFirst.coverKey).not.toBe(keyA)
    expect(bucket.objects.has(keyA)).toBe(true)

    const secondBeforeDelete = (await store.getTrack(second.id))!
    const deleteRes = await send('DELETE', `/api/music/library/tracks/${second.id}/cover`)
    expect(deleteRes.status).toBe(200)
    const deletedSecond = ((await deleteRes.json()) as { track: MusicTrack }).track
    expect(deletedSecond.coverKey).toBe('')
    expect(deletedSecond.coverUrl).toBe('')
    expect(deletedSecond.updatedAt).toBeGreaterThan(secondBeforeDelete.updatedAt)
    // Cover A is now unreferenced: released from R2. Cover B is still referenced by first.
    expect(bucket.objects.has(keyA)).toBe(false)
    expect(bucket.objects.has(updatedFirst.coverKey)).toBe(true)

    const firstDeleted = await send('DELETE', `/api/music/library/tracks/${first.id}/cover`)
    expect(firstDeleted.status).toBe(200)
    expect(bucket.objects.has(updatedFirst.coverKey)).toBe(false)
    expect((await send('GET', `/api/music/media/cover/${first.id}`)).status).toBe(404)
  })

  it('answers 404 for non-owner or unknown tracks and leaves the owner track untouched', async () => {
    const track = await createTrack(ALICE, '月光私有', 'private-track')
    const putOwner = await send('PUT', `/api/music/library/tracks/${track.id}/cover`, JPEG_ONE, 'image/jpeg')
    const ownerKey = ((await putOwner.json()) as { track: MusicTrack }).track.coverKey

    mocks.userId = BOB
    const bobPut = await send('PUT', `/api/music/library/tracks/${track.id}/cover`, JPEG_TWO, 'image/jpeg')
    const bobDelete = await send('DELETE', `/api/music/library/tracks/${track.id}/cover`)
    expect(bobPut.status).toBe(404)
    expect(bobDelete.status).toBe(404)

    mocks.userId = ALICE
    expect((await send('PUT', '/api/music/library/tracks/missing-track/cover', JPEG_TWO, 'image/jpeg')).status).toBe(404)
    expect((await send('DELETE', '/api/music/library/tracks/missing-track/cover')).status).toBe(404)
    expect((await store.getTrack(track.id))!.coverKey).toBe(ownerKey)
  })

  it('rejects SVG and forged image bytes with 415 without changing cover_key', async () => {
    const track = await createTrack(ALICE, '月光拒坏图', 'reject-bad')
    await send('PUT', `/api/music/library/tracks/${track.id}/cover`, JPEG_ONE, 'image/jpeg')
    const before = (await store.getTrack(track.id))!

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const svgRes = await send('PUT', `/api/music/library/tracks/${track.id}/cover`, svg, 'image/svg+xml')
    expect(svgRes.status).toBe(415)

    const forged = new Uint8Array([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00])
    const forgedRes = await send('PUT', `/api/music/library/tracks/${track.id}/cover`, forged, 'image/jpeg')
    expect(forgedRes.status).toBe(415)

    const after = (await store.getTrack(track.id))!
    expect(after.coverKey).toBe(before.coverKey)
  })
})
