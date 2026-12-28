// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { createQqProvider } from '../src/worker/music/providers/qq/client'
import { musicSourceCapabilities } from '../src/worker/music/providers/capabilities'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

const TAG_CONF_BODY = {
  code: 0,
  data: {
    categories: [
      {
        categoryGroupName: '热门',
        items: [
          { categoryId: 10000000, categoryName: '全部' },
          { categoryId: 1, categoryName: '流行' },
        ],
      },
      {
        categoryGroupName: '语种',
        items: [
          { categoryId: 165, categoryName: '国语' },
          { categoryId: 167, categoryName: '英语' },
          { categoryId: 165, categoryName: '国语重复' },
        ],
      },
    ],
  },
}

const SQUARE_ITEM = {
  dissid: '7707261125',
  dissname: '甜度爆表',
  imgurl: 'http://qpic.y.qq.com/music_cover/abc/300?n=1',
  creator: { name: '西柚' },
}

function squareBody(list: unknown[] = [SQUARE_ITEM], sum = 11615) {
  return { code: 0, data: { sum, list } }
}

function dissDetailBody() {
  return {
    req_1: {
      code: 0,
      data: {
        dirinfo: {
          title: '甜度爆表',
          desc: '精选旋律说唱',
          picurl: 'http://qpic.y.qq.com/music_cover/abc/600',
          songnum: 66,
          host_nick: '西柚',
        },
        songlist: [
          {
            mid: '002xTzGb2UBQRk',
            name: '你的',
            singer: [{ name: 'DouDou' }, { name: 'Viva' }],
            album: { mid: '0023VbHy1oT80v', name: '你的' },
            interval: 205,
            file: { media_mid: 'media-abc' },
            pay: { pay_play: 0 },
          },
        ],
      },
    },
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('QQ playlist square provider contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('advertises playlist square capability only for QQ among online non-netease sources', () => {
    expect(musicSourceCapabilities('qq').playlists).toBe(true)
    expect(musicSourceCapabilities('kuwo').playlists).toBe(false)
    expect(musicSourceCapabilities('kugou').playlists).toBe(false)
    expect(musicSourceCapabilities('migu').playlists).toBe(false)
  })

  it('parses categories without duplicating the aggregate all tab', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(TAG_CONF_BODY))
    vi.stubGlobal('fetch', fetchMock)
    const categories = await createQqProvider().playlistCategories()
    expect(categories).toEqual([
      { name: '流行', hot: true },
      { name: '国语', hot: false },
      { name: '英语', hot: false },
    ])
  })

  it('resolves a category name to QQ categoryId and maps square summaries with https covers', async () => {
    const urls: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('fcg_get_diss_tag_conf')) return jsonResponse(TAG_CONF_BODY)
      if (url.includes('fcg_get_diss_by_tag')) return jsonResponse(squareBody())
      throw new Error('Unexpected URL: ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)

    const page = await createQqProvider().playlists({ kind: 'hot', category: '国语', order: 'hot', limit: 30, offset: 0 })
    expect(page.items).toEqual([{
      id: '7707261125',
      provider: 'qq',
      providerId: '7707261125',
      name: '甜度爆表',
      description: '',
      coverUrl: 'https://qpic.y.qq.com/music_cover/abc/300?n=1',
      trackCount: 0,
      creator: '西柚',
    }])
    expect(page.total).toBe(11615)
    expect(page.hasMore).toBe(true)
    const squareUrl = new URL(urls.find((u) => u.includes('fcg_get_diss_by_tag'))!)
    expect(squareUrl.searchParams.get('categoryId')).toBe('165')
    expect(squareUrl.searchParams.get('sortId')).toBe('3')
    expect(squareUrl.searchParams.get('sin')).toBe('0')
  })

  it('requests sortId=2 for new order and uses default category id when category omitted', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return jsonResponse(squareBody([], 0))
    }))
    await createQqProvider().playlists({ kind: 'hot', order: 'new', limit: 20, offset: 20 })
    const u = new URL(urls[0]!)
    expect(u.searchParams.get('categoryId')).toBe('10000000')
    expect(u.searchParams.get('sortId')).toBe('2')
    expect(u.searchParams.get('sin')).toBe('20')
  })

  it('rejects unknown category names and upstream errors instead of returning fake shelves', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(TAG_CONF_BODY))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createQqProvider().playlists({ kind: 'hot', category: '不存在分类xyz', order: 'hot', limit: 20, offset: 0 }))
      .rejects.toMatchObject({ status: 400 })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 12345 }))
    await expect(createQqProvider().playlists({ kind: 'hot', order: 'hot', limit: 20, offset: 0 }))
      .rejects.toMatchObject({ status: 502 })
  })

  it('loads public playlist detail via CgiGetDiss POST and maps QQ song fields', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return jsonResponse(dissDetailBody())
    }))
    const detail = await createQqProvider().playlist('7707261125', { limit: 2, offset: 0 })
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.url).toBe('https://u.y.qq.com/cgi-bin/musicu.fcg')
    expect(call.init?.method).toBe('POST')
    expect(new Headers(call.init?.headers).get('Content-Type')).toBe('application/json')
    const sent = JSON.parse(String(call.init?.body)) as { req_1: { module: string; method: string; param: Record<string, unknown> } }
    expect(sent.req_1.module).toBe('music.srfDissInfo.DissInfo')
    expect(sent.req_1.method).toBe('CgiGetDiss')
    expect(sent.req_1.param.disstid).toBe(7707261125)
    expect(sent.req_1.param.song_begin).toBe(0)
    expect(sent.req_1.param.song_num).toBe(2)

    expect(detail.playlist.provider).toBe('qq')
    expect(detail.playlist.providerId).toBe('7707261125')
    expect(detail.playlist.creator).toBe('西柚')
    expect(detail.playlist.coverUrl).toBe('https://qpic.y.qq.com/music_cover/abc/600')
    expect(detail.playlist.trackCount).toBe(66)
    expect(detail.total).toBe(66)
    expect(detail.tracks).toHaveLength(1)
    const track = detail.tracks[0]!
    expect(track.provider).toBe('qq')
    expect(track.providerId).toBe('002xTzGb2UBQRk')
    expect(track.title).toBe('你的')
    expect(track.artists.map((a) => a.name)).toEqual(['DouDou', 'Viva'])
    expect(track.albumId).toBe('0023VbHy1oT80v')
    expect(track.durationMs).toBe(205000)
    expect(track.coverUrl).toContain('T002R300x300M0000023VbHy1oT80v.jpg')
    expect(track.providerMeta?.mediaMid).toBe('media-abc')
  })

  it('rejects non-numeric playlist ids and upstream CgiGetDiss error codes', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ req_1: { code: 1000, data: null } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createQqProvider().playlist('not-a-number', { limit: 10, offset: 0 })).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(createQqProvider().playlist('123', { limit: 10, offset: 0 })).rejects.toMatchObject({ status: 502 })
  })
})

describe('discovery HTTP routes for QQ playlist square', () => {
  let sqlite: DatabaseSync
  let env: AppBindings['Bindings']
  let app: Hono<AppBindings>

  const get = (path: string) => app.fetch(new Request('http://localhost' + path), env)

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:')
    for (const sql of SCHEMA_STATEMENTS) sqlite.exec(sql)
    env = testBindings(makeD1(sqlite), { FILES: testR2Bucket(), MUSIC_ENABLE_QQ: '1' })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('fcg_get_diss_tag_conf')) return jsonResponse(TAG_CONF_BODY)
      if (url.includes('fcg_get_diss_by_tag')) return jsonResponse(squareBody())
      if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg')) return jsonResponse(dissDetailBody())
      throw new Error('Unexpected upstream URL: ' + url)
    }))
    app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      c.set('userId', 'qq-square-user')
      c.set('user', { id: 'qq-square-user', username: 'qq-square-user', login: 'qq-square-user', name: 'qq-square-user', avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}' } as unknown as AppBindings['Variables']['user'])
      await next()
    })
    app.route('/api/music', musicRoutes)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sqlite.close()
  })

  it('GET /providers reports QQ playlists capability enabled and routes pass source=qq to QQ provider', async () => {
    const providersRes = await get('/api/music/providers')
    expect(providersRes.status).toBe(200)
    const providersBody = (await providersRes.json()) as { items: Array<{ id: string; enabled: boolean; capabilities: Record<string, unknown> }> }
    const qq = providersBody.items.find((item) => item.id === 'qq')!
    expect(qq.enabled).toBe(true)
    expect(qq.capabilities.playlists).toBe(true)

    const catsRes = await get('/api/music/playlists/categories?source=qq')
    expect(catsRes.status).toBe(200)
    const cats = (await catsRes.json()) as { items: Array<{ name: string }> }
    expect(cats.items.map((item) => item.name)).toEqual(['流行', '国语', '英语'])

    const squareRes = await get('/api/music/playlists?source=qq&cat=165&page=1&limit=2')
    expect(squareRes.status).toBe(200)
    const square = (await squareRes.json()) as { items: Array<{ provider: string; providerId: string }>; total: number }
    expect(square.items[0]).toMatchObject({ provider: 'qq', providerId: '7707261125' })
    expect(square.total).toBe(11615)

    const detailRes = await get('/api/music/playlists/7707261125?source=qq&provider=qq')
    expect(detailRes.status).toBe(200)
    const detail = (await detailRes.json()) as { playlist: { provider: string }; tracks: Array<{ provider: string }> }
    expect(detail.playlist.provider).toBe('qq')
    expect(detail.tracks[0]?.provider).toBe('qq')
  })
})
