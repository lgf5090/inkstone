// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
vi.mock('../src/worker/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/crypto')>()
  return {
    ...actual,
    decryptMusicMountToken: async (_env: unknown, _id: string, token: string) => token,
    decryptMusicCookie: async (_env: unknown, _userId: string, token: string) => token,
  }
})

import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { isAllowedMusicSourceHost, fetchAllowedMusicUrl } from '../src/worker/music/stream'
import { musicProviderFor } from '../src/worker/music/providers/account'
import { MusicStore } from '../src/worker/music/store'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'c'.repeat(26)
let sqlite: DatabaseSync
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('provider stream security', () => {
  it('allows official QQ/Kugou/Bilibili CDN hosts and refuses untrusted or link-local hosts', () => {
    for (const host of ['ws.stream.qqmusic.qq.com', 'dl.stream.qqmusic.qq.com', 'trackergz.kugou.com', 'fsweb.kugou.net', 'upos-sz-mirror.bilivideo.com', 'p1.hdslb.com']) {
      expect(isAllowedMusicSourceHost(host)).toBe(true)
    }
    for (const host of ['evil.com', 'qqmusic.qq.com.evil.com', '169.254.169.254', 'localhost']) {
      expect(isAllowedMusicSourceHost(host)).toBe(false)
    }
  })

  it('refuses to fetch non-allowlisted hosts without issuing an outbound request', async () => {
    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)
    await expect(fetchAllowedMusicUrl('https://evil.com/track.mp3')).rejects.toThrow()
    await expect(fetchAllowedMusicUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow()
    expect(spy).not.toHaveBeenCalled()
  })

  it('strips Cookie and Authorization headers when a stream redirects across origins', async () => {
    const calls: Array<{ url: string; cookie: string | null; auth: string | null }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, cookie: headers.get('cookie'), auth: headers.get('authorization') })
      if (calls.length === 1) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn2.kugou.com/other-host.mp3' } })
      }
      return new Response('ok', { status: 200 })
    }))

    const response = await fetchAllowedMusicUrl('https://trackergz.kugou.com/start.mp3', {
      headers: { Cookie: 'session=secret', Authorization: 'Bearer secret-token', Range: 'bytes=0-9' },
    })
    expect(response.status).toBe(200)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.cookie).toBe('session=secret')
    expect(calls[1]!.url).toBe('https://cdn2.kugou.com/other-host.mp3')
    expect(calls[1]!.cookie).toBeNull()
    expect(calls[1]!.auth).toBeNull()
  })

  it('plays the selected second Subsonic mount baseUrl rather than the first active mount', async () => {
    const store = new MusicStore(env.DB, USER)
    await store.createMount({
      kind: 'subsonic', name: 'First', baseUrl: 'https://m1.example.com/music', rootPath: '',
      secret: JSON.stringify({ username: 'u1', password: 'p1' }), status: 'active',
    }, 'm1')
    await store.createMount({
      kind: 'subsonic', name: 'Second', baseUrl: 'https://m2.example.com/sub', rootPath: '',
      secret: JSON.stringify({ username: 'u2', password: 'p2' }), status: 'active',
    }, 'm2')

    const second = await musicProviderFor(env, USER, { source: 'subsonic', mountId: 'm2' })
    const stream = second.stream('m2:track-42', 'lossless')
    const source = await Promise.resolve(stream)
    const parsed = new URL(source.url)
    expect(parsed.origin).toBe('https://m2.example.com')
    expect(parsed.pathname.startsWith('/sub/rest/stream')).toBe(true)
    expect(parsed.searchParams.get('id')).toBe('track-42')

    const crossMount = second.stream('m1:track-42', 'lossless')
    await expect(Promise.resolve(crossMount)).rejects.toThrow()

    // Real upstream request issued by the second mount also hits m2's origin.
    const seenUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      seenUrls.push(url)
      return Response.json({ 'subsonic-response': { status: 'ok', song: { id: 'song-7', title: 'Mount two song' } } })
    }))
    await second.songDetail(['m2:song-7'])
    expect(seenUrls.length).toBeGreaterThan(0)
    expect(seenUrls.every((url) => url.startsWith('https://m2.example.com/'))).toBe(true)
  })
})
