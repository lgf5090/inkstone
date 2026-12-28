// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { musicRoutes } from '../src/worker/routes/music'
import { testBindings } from './doubles/bindings'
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
let rangeSeen: string[]

function stubUpstream(): void {
  rangeSeen = []
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
    if (url.includes('c.y.qq.com/soso/fcgi-bin/client_search_cp')) {
      return Response.json({
        data: {
          song: {
            totalnum: 1,
            list: [{
              songmid: 'shared-mid-001',
              songname: 'Cross Source Song',
              singername: 'QQ Singer',
              albumname: 'QQ Album',
              albummid: 'albm1',
              media_mid: 'media-mid-001',
              interval: 210,
              pay: { pay_play: 0 },
            }],
          },
        },
      })
    }
    if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
      return Response.json({
        req_0: {
          data: {
            sip: ['https://ws.stream.qqmusic.qq.com/'],
            midurlinfo: [{ purl: 'C400shared-mid-001.m4a?guid=1' }],
          },
        },
      })
    }
    if (url.startsWith('https://ws.stream.qqmusic.qq.com/')) {
      const range = new Headers(init?.headers).get('range')
      if (range) rangeSeen.push(range)
      const bytes = new Uint8Array([1, 2, 3, 4])
      return new Response(bytes, {
        status: range ? 206 : 200,
        headers: {
          'content-type': 'audio/mp4',
          'content-length': String(bytes.byteLength),
          ...(range ? { 'content-range': 'bytes 0-3/100000' } : {}),
        },
      })
    }
    if (url.includes('c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg')) {
      return Response.json({ lyric: '[00:01.00]QQ line one&#10;[00:02.00]QQ line two', trans: '' })
    }
    throw new Error('Unexpected upstream URL: ' + url)
  }))
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite), { MUSIC_ENABLE_QQ: '1' })
  stubUpstream()
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('multi-source search -> play -> lyrics over HTTP', () => {
  it('searches QQ with sources=qq, saves the row without mixing IDs, proxies Range stream and returns lyrics', async () => {
    const searchRes = await app.fetch(new Request('http://localhost/api/music/search?type=song&q=Cross&sources=qq'), env)
    expect(searchRes.status).toBe(200)
    const search = await searchRes.json() as { tracks: Array<{ id: string; provider: string; providerId: string }>; sourceErrors?: Record<string, string> }
    expect(search.tracks.length).toBeGreaterThanOrEqual(1)
    const row = search.tracks.find((item) => item.providerId === 'shared-mid-001')
    expect(row).toBeTruthy()
    expect(row!.provider).toBe('qq')
    expect(row!.id).not.toBe(row!.providerId)
    expect(row!.id).toBe(`qq:${row!.providerId}`)

    const savedRes = await app.fetch(new Request('http://localhost/api/music/library/tracks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tracks: search.tracks.filter((item) => item.id === row!.id).map((track) => ({ ...track })) }),
    }), env)
    expect(savedRes.status).toBe(200)
    const saved = await savedRes.json() as { tracks: Array<{ id: string; provider: string; providerId: string }> }
    expect(saved.tracks).toHaveLength(1)
    expect(saved.tracks[0]).toMatchObject({ provider: 'qq', providerId: 'shared-mid-001' })

    const streamRes = await app.fetch(new Request(
      `http://localhost/api/music/media/stream/${encodeURIComponent(row!.id)}`,
      { headers: { Range: 'bytes=0-3' } },
    ), env)
    expect(streamRes.status).toBe(206)
    expect(rangeSeen).toContain('bytes=0-3')
    const buf = new Uint8Array(await streamRes.arrayBuffer())
    expect(Array.from(buf)).toEqual([1, 2, 3, 4])

    const lyricRes = await app.fetch(new Request(
      `http://localhost/api/music/library/lyrics/${encodeURIComponent(row!.id)}`,
    ), env)
    expect(lyricRes.status).toBe(200)
    const lyric = await lyricRes.json() as { lrc: string; source: string }
    expect(lyric.lrc).toContain('QQ line one')
    expect(lyric.source).toBe('qq')
  })
})
