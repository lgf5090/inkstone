// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { inknoteAssetObjectKey } from '../src/worker/inknote/assets'
import { inknoteRecordingsRoutes } from '../src/worker/routes/inknote-recordings'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'
const NOTE = '01m61bvqvcd7dxe3337x8pxwhv'
const PAGE = '01m61bvqvcd7dxe3337x8pxwhw'
const AUDIO = '01m61bvqvcd7dxe3337x8pxwhx'
const ctx: ExecutionContext = { waitUntil() {}, passThroughOnException() {}, props: {} }
const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => { c.set('userId', USER); await next() })
app.route('/api/inknote', inknoteRecordingsRoutes)

let sqlite: DatabaseSync
let env: Env
let bucket: TestR2Bucket

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
  sqlite.prepare(`INSERT INTO inknote_subjects (user_id, id, name, position, created_at, updated_at) VALUES (?, '01m61bvqvcd7dxe3337x8pxwha', 'Subject', 0, 1, 1)`).run(USER)
  sqlite.prepare(`INSERT INTO inknote_notebooks (user_id, id, subject_id, name, cover_color, emoji, position, created_at, updated_at) VALUES (?, '01m61bvqvcd7dxe3337x8pxwhb', '01m61bvqvcd7dxe3337x8pxwha', 'Book', '', '', 0, 1, 1)`).run(USER)
  sqlite.prepare(`INSERT INTO inknote_notes (user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing, page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at) VALUES (?, ?, '01m61bvqvcd7dxe3337x8pxwhb', 'Note', 'note', 'line', 'white', 'normal', 816, 1056, 816, 1056, NULL, 0, 1, 0, NULL, 1, 1, 1, NULL)`).run(USER, NOTE)
  const key = inknoteAssetObjectKey('audio', USER, AUDIO, 'audio/webm', 'audio.webm')
  sqlite.prepare(`INSERT INTO inknote_assets (user_id, id, note_id, page_id, kind, filename, mime, size, sha256, object_key, width, height, storage, created_at) VALUES (?, ?, ?, NULL, 'audio', 'audio.webm', 'audio/webm', 10, 'hash', ?, NULL, NULL, 'r2', 1)`).run(USER, AUDIO, NOTE, key)
  bucket.objects.set(key, new TextEncoder().encode('audio'))
})

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  return await app.request(`/api/inknote${path}`, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, env, ctx)
}

async function createRecording(): Promise<{ id: string }> {
  const response = await send('POST', '/recordings', {
    noteId: NOTE,
    audioAssetId: AUDIO,
    title: 'Recording',
    durationMs: 1000,
    peaks: [0.5],
    timeline: [{ t: 0, type: 'page', pageId: PAGE, data: { to: 0 } }],
  })
  expect(response.status).toBe(201)
  return await response.json() as { id: string }
}

describe('inknote recordings', () => {
  it('rejects malformed timeline events without storing them', async () => {
    const response = await send('POST', '/recordings', {
      noteId: NOTE,
      audioAssetId: AUDIO,
      title: 'Bad',
      durationMs: 1000,
      peaks: [0.5],
      timeline: [{ t: 0, type: 'stroke', pageId: PAGE, data: {} }],
    })
    expect(response.status).toBe(400)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM inknote_recordings').get()).toMatchObject({ n: 0 })
    expect([...bucket.objects.keys()].some((key) => key.includes('/recordings/'))).toBe(false)
  })

  it('removes the asset row and object when the last recording is deleted', async () => {
    const recording = await createRecording()
    expect((await send('DELETE', `/recordings/${recording.id}`)).status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM inknote_assets WHERE id = ?').get(AUDIO)).toMatchObject({ n: 0 })
    expect([...bucket.objects.keys()].some((key) => key.includes('/recordings/'))).toBe(false)
    expect([...bucket.objects.keys()].some((key) => key.includes(`/${AUDIO}.`))).toBe(false)
  })

  it('keeps a shared audio asset until its final recording is deleted', async () => {
    const first = await createRecording()
    const second = await createRecording()
    expect((await send('DELETE', `/recordings/${first.id}`)).status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM inknote_assets WHERE id = ?').get(AUDIO)).toMatchObject({ n: 1 })
    expect((await send('DELETE', `/recordings/${second.id}`)).status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM inknote_assets WHERE id = ?').get(AUDIO)).toMatchObject({ n: 0 })
  })
})
