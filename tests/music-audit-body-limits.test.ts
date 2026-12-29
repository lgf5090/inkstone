import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = 'body-limit-user'

let sqlite: DatabaseSync
let env: Env
let trackId: string
let app: Hono<AppBindings>

function streamBody(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let sent = false
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) {
        controller.close()
        return
      }
      sent = true
      for (let offset = 0; offset < bytes.length; offset += 4096) {
        controller.enqueue(bytes.slice(offset, offset + 4096))
      }
      controller.close()
    },
  })
}

async function requestWithStream(path: string, method: string, text: string, extraHeaders: Record<string, string> = {}): Promise<Response> {
  const init: RequestInit & { duplex: 'half' } = {
    method,
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: streamBody(text),
    duplex: 'half',
  }
  return app.fetch(new Request(`http://localhost${path}`, init), env)
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  const store = new MusicStore(env.DB, USER)
  const track = await store.upsertTrack({
    provider: 'upload',
    providerId: 'local-body-1',
    kind: 'song',
    title: '月光',
    artists: [{ id: 'a1', name: 'Artist A' }],
    durationMs: 200_000,
  })
  trackId = track.id

  const server = new Hono<AppBindings>()
  server.onError((error, c) => errorResponse(c, error))
  server.use('/api/music/*', async (c, next) => {
    c.set('userId', USER)
    c.set('user', {
      id: USER,
      username: USER,
      login: USER,
      name: USER,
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('music route request body byte limits', () => {
  it('rejects declared oversized Content-Length on lyric apply with 413 before reading body', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const res = await requestWithStream(
      `/api/music/library/lyrics/${trackId}/apply`,
      'POST',
      JSON.stringify({ providerId: 'abc' }),
      { 'content-length': '999999' },
    )
    expect(res.status).toBe(413)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('aborts lyric apply body streaming past the limit when Content-Length is missing', async () => {
    const oversized = JSON.stringify({ providerId: 'p'.repeat(20 * 1024) })
    const res = await requestWithStream(`/api/music/library/lyrics/${trackId}/apply`, 'POST', oversized)
    expect(res.status).toBe(413)
  })

  it('bounds manual lyric JSON envelope while still accepting legitimate multi-line lyrics near field limit', async () => {
    const bigEnvelope = JSON.stringify({ content: '[00:01.00]第一句', padding: 'x'.repeat(600 * 1024) })
    const tooBig = await requestWithStream(`/api/music/library/lyrics/${trackId}/manual`, 'PUT', bigEnvelope)
    expect(tooBig.status).toBe(413)

    const validContent = '[00:01.00]月光色女子香\n'.repeat(8_000)
    const valid = await requestWithStream(`/api/music/library/lyrics/${trackId}/manual`, 'PUT', JSON.stringify({ content: validContent }))
    expect(valid.status).toBe(200)
  })

  it('measures recognize payload in UTF-8 bytes and stops oversized streams before upstream fetch', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)

    const declared = await requestWithStream('/api/music/recognize', 'POST', '{"fingerprint":"x"}', { 'content-length': '999999' })
    expect(declared.status).toBe(413)

    const payload = JSON.stringify({ fingerprint: 'A'.repeat(64), durationMs: 10_000, pad: '字'.repeat(80_000) })
    const utf8Bytes = new TextEncoder().encode(payload).byteLength
    expect(payload.length).toBeLessThan(256 * 1024)
    expect(utf8Bytes).toBeGreaterThan(16 * 1024)
    const streamed = await requestWithStream('/api/music/recognize', 'POST', payload)
    expect(streamed.status).toBe(413)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
