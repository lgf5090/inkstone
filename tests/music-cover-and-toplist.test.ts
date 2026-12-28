// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
vi.mock('../src/worker/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/crypto')>()
  return { ...actual, decryptMusicMountToken: async (_env: unknown, _id: string, token: string) => token }
})

import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { musicProviderFor } from '../src/worker/music/providers/account'
import { createSubsonicProvider } from '../src/worker/music/providers/subsonic/client'
import { musicRoutes } from '../src/worker/routes/music'
import { parseMusicAddress, musicPathFor } from '../src/client/features/music/music-address'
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

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('cover whitelist & Subsonic authenticated cover proxy (SRC-08)', () => {
  it('allows QQ y.gtimg.cn by default and extra MUSIC_COVER_HOSTS union, refuses unknown host with 403', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      expect(String(url)).not.toContain('evil.com')
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const env = testBindings(makeD1(sqlite), { MUSIC_COVER_HOSTS: 'extra-cdn.example.org' })

    const qq = await app.request('/api/music/media/provider-cover?url=' + encodeURIComponent('https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg'), {}, env)
    expect(qq.status).toBe(200)
    expect(qq.headers.get('content-type')).toContain('image/')

    const extra = await app.request('/api/music/media/provider-cover?url=' + encodeURIComponent('https://extra-cdn.example.org/pic.png'), {}, env)
    expect(extra.status).toBe(200)

    const evil = await app.request('/api/music/media/provider-cover?url=' + encodeURIComponent('https://evil.com/pic.png'), {}, env)
    expect(evil.status).toBe(403)
  })

  it('subsonic tracks expose clean proxy coverUrl without auth tokens and serve real bytes via mount-cover', async () => {
    const config = { mountId: 'm1', baseUrl: 'https://nas.example.com', rootPath: '/', username: 'alice', password: 'secret-pw' }
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url.includes('getCoverArt')) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      if (url.includes('search3')) {
        return Response.json({
          'subsonic-response': {
            status: 'ok',
            searchResult3: { song: [{ id: 'song-1', title: 'Navidrome Song', coverArt: 'al-9', suffix: 'flac' }] },
          },
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    const provider = createSubsonicProvider(config)
    const found = await provider.search({ type: 'song', keywords: 'Navidrome', limit: 10, offset: 0 })
    const coverUrl = found.tracks[0]?.coverUrl ?? ''
    expect(coverUrl.startsWith('/api/music/media/mount-cover?')).toBe(true)
    expect(coverUrl).not.toContain('secret-pw')
    expect(coverUrl).not.toContain('t=')
    expect(coverUrl).not.toContain('u=')

    // Wire a real active Subsonic mount + encrypted secret for the route test
    const env = testBindings(makeD1(sqlite))
    const store = new MusicStore(env.DB, USER)
    const mountId = 's'.repeat(26)
    const secret = JSON.stringify({ username: 'alice', password: 'secret-pw' })
    await store.createMount({ kind: 'subsonic', name: 'NAS', baseUrl: 'https://nas.example.com', rootPath: '/', secret }, mountId)

    const res = await app.request('/api/music/media/mount-cover?mountId=' + encodeURIComponent(mountId) + '&coverId=al-9', {}, env)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/png')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect(Array.from(bytes)).toEqual([0x89, 0x50, 0x4e, 0x47])

    // Another user cannot use someone else's mount id
    const otherEnv = { ...env }
    const otherApp = new Hono<AppBindings>()
    otherApp.onError((err, c) => errorResponse(c, err))
    otherApp.use('/api/music/*', async (c, next) => {
      c.set('userId', 'other-user')
      c.set('user', { id: 'other-user', username: 'o', login: 'o', name: 'o', avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}' })
      await next()
    })
    otherApp.route('/api/music', musicRoutes)
    const crossUser = await otherApp.request('/api/music/media/mount-cover?mountId=' + encodeURIComponent(mountId) + '&coverId=al-9', {}, otherEnv)
    expect([404, 409]).toContain(crossUser.status)
  })
})

describe('QQ toplists and Bilibili lyric candidate exclusion (FG-17 / SRC-09)', () => {
  it('serves QQ toplists list and detail over HTTP with source=qq and isolates toplist cache keys', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url.includes('fcg_myqq_toplist.fcg')) {
        return Response.json({ data: { topList: [{ id: 4, topTitle: 'Peak Chart', picUrl: 'https://y.gtimg.cn/c.jpg', songList: [{}, {}] }] } })
      }
      if (url.includes('fcg_v8_toplist_opt.fcg')) {
        return Response.json({
          topinfo: { ListName: 'Peak Chart', MacListPicUrl: 'https://y.gtimg.cn/c.jpg', ListCount: 2 },
          songlist: [
            { data: { mid: 'mid001', songname: 'Chart Hit', singer: [{ name: 'S1' }, { name: 'S2' }], strMediaMid: 'media001', interval: 210 } },
          ],
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const env: Env = testBindings(makeD1(sqlite), { MUSIC_ENABLE_QQ: '1' })

    // Awaiting musicProviderFor must resolve the provider object, not its Proxy then-trap stub
    const directQq = await musicProviderFor(env, USER, { source: 'qq' })
    expect(directQq.id).toBe('qq')

    const lists = await app.request('/api/music/toplists?source=qq', {}, env)
    expect(lists.status).toBe(200)
    const listBody = (await lists.json()) as { items: Array<{ id: string; name: string }> }
    expect(listBody.items[0]).toMatchObject({ id: '4', name: 'Peak Chart' })

    const detail = await app.request('/api/music/toplists/4?source=qq&limit=10&offset=0', {}, env)
    expect(detail.status).toBe(200)
    const detailBody = (await detail.json()) as { playlist: { id: string; name: string; provider: string }; tracks: Array<{ providerId: string; title: string; artists: Array<{ name: string }>; providerMeta?: { mediaMid?: string } }> }
    expect(detailBody.playlist).toMatchObject({ id: '4', name: 'Peak Chart', provider: 'qq' })
    expect(detailBody.tracks[0]?.providerId).toBe('mid001')
    expect(detailBody.tracks[0]?.artists.map((a) => a.name).join('/')).toBe('S1/S2')
    expect(detailBody.tracks[0]?.providerMeta?.mediaMid).toBe('media001')

    expect(musicPathFor({ kind: 'toplist', id: '4', source: 'qq' })).toBe('/music/toplist/4?source=qq')
    expect(parseMusicAddress('/music/toplist/4', '?source=qq')).toEqual({ kind: 'toplist', id: '4', source: 'qq' })
  })

  it('never invokes Bilibili search on /library/lyrics/:trackId/candidates even when enabled', async () => {
    const store = new MusicStore(makeD1(sqlite), USER)
    const track = await store.upsertTrack({ id: 'local-lyric-candidate-1', provider: 'upload', providerId: 'upload-lyric-1', title: 'Lyric Target', artists: [{ id: '1', name: 'Artist' }], album: 'Alb', kind: 'song' })
    const requestedUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      requestedUrls.push(String(input))
      return Response.json({ code: 0, result: { songs: [], songCount: 0 }, data: { song: { list: [], totalnum: 0 } }, abslist: [] })
    }))
    const env: Env = testBindings(makeD1(sqlite), { MUSIC_ENABLE_BILIBILI: '1', MUSIC_ENABLE_QQ: '1' })
    const res = await app.request(`/api/music/library/lyrics/${encodeURIComponent(track.id)}/candidates`, {}, env)
    expect(res.status).toBe(200)
    expect(requestedUrls.some((u) => u.includes('bilibili.com'))).toBe(false)
  })
})
