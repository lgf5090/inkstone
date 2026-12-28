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

describe('trash purge batch partition', () => {
  it('keeps removed and skipped mutually exclusive and consistent with physical R2 deletion', async () => {
    const audioA = `music/mp3/${USER}/purge-a.mp3`
    const coverA = `music/covers/${USER}/purge-a.jpg`
    const audioB = `music/mp3/${USER}/keep-b.mp3`
    const coverB = `music/covers/${USER}/keep-b.jpg`
    const untrashed = `music/covers/${USER}/untrashed.jpg`
    const missing = `music/mp3/${USER}/missing.mp3`
    const allKeys = [audioA, coverA, audioB, coverB, untrashed]

    for (const key of allKeys) await seedObject(key, `bytes:${key}`)
    insertTrack('t-a', audioA, coverA)
    insertTrack('t-b', audioB, coverB)

    // Trash audioA, coverA and untrashed; coverA also stays named by t-b after track deletion? First give
    // coverA a second playlist reference so it survives the track purge and reports skipped once.
    sqlite.prepare(
      `INSERT INTO music_playlist
         (user_id, id, name, description, cover_url, cover_key, provider, provider_id, kind, sort_order, created_at, updated_at)
       VALUES (?1, 'p-hold', 'p-hold', '', '', ?2, 'local', '', 'manual', 0, 1, 1)`,
    ).run(USER, coverA)
    // Note: purgeR2Objects counts cover refs across music_track including soft-deleted rows; hold via playlist.
    const trash = await postJson('/api/music/drive/r2/trash', { keys: [audioA, coverA] })
    expect(trash.status).toBe(200)

    const beforeRes = await postJson('/api/music/drive/r2/impact', { keys: [audioA, coverA], action: 'purge' })
    expect(beforeRes.status).toBe(200)

    const purgeRes = await postJson('/api/music/drive/r2/purge', {
      keys: [audioA, coverA, coverA, audioB, untrashed, missing],
    })
    expect(purgeRes.status).toBe(200)
    const result = await purgeRes.json() as { removed: string[]; skipped: Array<{ key: string; reason: string }> }

    const removedSet = new Set(result.removed)
    expect(removedSet.size).toBe(result.removed.length)
    for (const entry of result.skipped) {
      expect(removedSet.has(entry.key)).toBe(false)
    }

    // Every removed key was physically deleted from the R2 bucket and no other R2 key was deleted.
    for (const key of allKeys) {
      const present = (await bucket.get(key)) !== null
      if (removedSet.has(key)) expect(present).toBe(false)
      else expect(present).toBe(true)
    }
    expect(removedSet.has(audioB)).toBe(false)
    expect(result.skipped).toContainEqual({ key: untrashed, reason: 'not_trashed' })
    expect(result.skipped).toContainEqual({ key: missing, reason: 'missing' })
  })
})
