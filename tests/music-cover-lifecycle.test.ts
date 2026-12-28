// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'c'.repeat(26)

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('/api/music/*', async (c, next) => {
  c.set('userId', USER)
  c.set('user', { id: USER, username: USER, login: USER, name: USER, avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}' })
  await next()
})
app.route('/api/music', musicRoutes)

let sqlite: DatabaseSync
let env: Env
let bucket: TestR2Bucket
let store: MusicStore

function insertTrack(id: string, audioKey: string, coverKey: string): void {
  sqlite.prepare(
    `INSERT INTO music_track
       (user_id, id, provider, provider_id, title, artists, album, album_id, cover_url, cover_key,
        duration_ms, format, size, sha256, r2_key, source, source_quality, created_at, updated_at)
     VALUES (?1, ?2, 'upload', ?2, ?2, '[]', '', '', '', ?3, 120000, 'mp3', 16, '', ?4, '', '', 1, 1)`,
  ).run(USER, id, coverKey, audioKey)
}

function insertPlaylist(id: string, coverKey: string): void {
  sqlite.prepare(
    `INSERT INTO music_playlist
       (user_id, id, name, description, cover_url, cover_key, provider, provider_id, kind, sort_order, created_at, updated_at)
     VALUES (?1, ?2, ?2, '', '', ?3, 'local', '', 'manual', 0, 1, 1)`,
  ).run(USER, id, coverKey)
}

async function seedObject(key: string, content: string): Promise<void> {
  await bucket.put(key, new TextEncoder().encode(content))
  await store.registerObject({ r2Key: key, format: key.endsWith('.jpg') ? 'jpg' : 'mp3', quality: 'standard', size: content.length })
}

async function postJson(path: string, body: unknown): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), env)
}

function trackDeletedAt(id: string): number | null {
  const row = sqlite.prepare('SELECT deleted_at FROM music_track WHERE user_id = ? AND id = ?').get(USER, id) as { deleted_at: number | null } | undefined
  return row ? row.deleted_at : null
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  bucket = testR2Bucket()
  env = testBindings(db, { FILES: bucket })
  store = new MusicStore(db, USER)
})

afterEach(() => {
  sqlite.close()
  vi.restoreAllMocks()
})

describe('cover ledger lifecycle', () => {
  it('keeps a cover referenced by another track and a playlist when one track is deleted', async () => {
    const shared = `music/covers/${USER}/shared.jpg`
    const audioA = `music/mp3/${USER}/a.mp3`
    const audioB = `music/mp3/${USER}/b.mp3`
    await seedObject(shared, 'jpeg-bytes')
    await seedObject(audioA, 'audio-a')
    await seedObject(audioB, 'audio-b')
    insertTrack('t-a', audioA, shared)
    insertTrack('t-b', audioB, shared)
    insertPlaylist('p-1', shared)

    const result = await store.deleteTrack('t-a')
    expect(result.deleted).toBe(true)
    expect(result.queuedObjects).toContain(audioA)
    expect(result.queuedObjects).not.toContain(shared)

    // The cover still has two owners (track t-b and playlist p-1): neither its ledger row nor R2 bytes go.
    const ledger = sqlite.prepare('SELECT r2_key FROM music_object WHERE user_id = ? AND r2_key = ? AND deleted_at IS NULL').get(USER, shared)
    expect(ledger).toBeTruthy()
    expect(await bucket.get(shared)).not.toBeNull()
    const rowB = sqlite.prepare('SELECT cover_key FROM music_track WHERE user_id = ? AND id = ?').get(USER, 't-b') as { cover_key: string }
    expect(rowB.cover_key).toBe(shared)
  })

  it('soft-deletes, restores and purges a cover without deleting its owning track', async () => {
    const cover = `music/covers/${USER}/solo.jpg`
    const audio = `music/mp3/${USER}/solo.mp3`
    await seedObject(cover, 'cover-solo')
    await seedObject(audio, 'audio-solo')
    insertTrack('t-solo', audio, cover)

    const trashed = await postJson('/api/music/drive/r2/trash', { keys: [cover] })
    expect(trashed.status).toBe(200)
    expect((await trashed.json() as { removed: string[] }).removed).toContain(cover)
    expect(trackDeletedAt('t-solo')).toBeNull()

    const restored = await postJson('/api/music/drive/r2/restore', { keys: [cover] })
    expect(restored.status).toBe(200)
    expect((await restored.json() as { removed: string[] }).removed).toContain(cover)
    expect(trackDeletedAt('t-solo')).toBeNull()
    const restoredObj = sqlite.prepare('SELECT deleted_at FROM music_object WHERE user_id = ? AND r2_key = ?').get(USER, cover) as { deleted_at: number | null }
    expect(restoredObj.deleted_at).toBeNull()

    // Trashing and purging again physically deletes only the cover and clears its metadata pointer.
    await postJson('/api/music/drive/r2/trash', { keys: [cover] })
    const purged = await postJson('/api/music/drive/r2/purge', { keys: [cover] })
    expect(purged.status).toBe(200)
    const body = await purged.json() as { removed: string[]; skipped: Array<{ key: string }> }
    expect(body.removed).toContain(cover)
    expect(body.skipped.map((entry) => entry.key)).not.toContain(cover)
    expect(await bucket.get(cover)).toBeNull()
    expect(await bucket.get(audio)).not.toBeNull()
    const rowAfter = sqlite.prepare('SELECT cover_key FROM music_track WHERE user_id = ? AND id = ?').get(USER, 't-solo') as { cover_key: string }
    expect(rowAfter.cover_key).toBe('')
    expect(trackDeletedAt('t-solo')).toBeNull()
  })

  it('refuses to purge a cover still referenced by more than one owner', async () => {
    const shared = `music/covers/${USER}/shared-purge.jpg`
    await seedObject(shared, 'shared-cover')
    insertTrack('t-1', `music/mp3/${USER}/t1.mp3`, shared)
    insertPlaylist('p-shared', shared)

    await postJson('/api/music/drive/r2/trash', { keys: [shared] })
    const res = await postJson('/api/music/drive/r2/purge', { keys: [shared] })
    expect(res.status).toBe(200)
    const body = await res.json() as { removed: string[]; skipped: Array<{ key: string; reason: string }> }
    expect(body.removed).not.toContain(shared)
    expect(body.skipped).toContainEqual({ key: shared, reason: 'referenced' })
    expect(await bucket.get(shared)).not.toBeNull()
  })
})
