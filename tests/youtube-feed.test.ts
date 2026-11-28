// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  YOUTUBE_FEED_MAX_CHANNELS,
  YOUTUBE_FEED_MAX_DESCRIPTION_CHARS,
  parseCachedYouTubeFeedChannel,
  parseYouTubeFeedDocument,
  youtubeChannelFeedUrl,
  youtubeVideoIdFromUrl,
  type YouTubeFeedResponse,
} from '../src/shared/youtube/feed'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { assertYouTubeFeedUrl, readYouTubeFeed } from '../src/worker/youtube/feed'
import { youtubeFeedRoutes } from '../src/worker/youtube/routes-feed'
import { YOUTUBE_SCHEMA_STATEMENTS } from '../src/worker/youtube/schema'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'feed-user'
const OTHER = 'other-user'
const CHANNEL_A = `UC${'a'.repeat(22)}`
const CHANNEL_B = `UC${'b'.repeat(22)}`
const VIDEO_A = 'abcdefghijk'
const VIDEO_B = 'lmnopqrstuv'
const LOGIN_SCHEMA = `CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL,
  locked_until INTEGER
)`

const mocks = { userId: USER }
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.use('*', async (c, next) => {
  c.set('userId', mocks.userId)
  await next()
})
app.route('/api/youtube/feed', youtubeFeedRoutes)
const ctx: ExecutionContext = { waitUntil() {}, passThroughOnException() {}, props: {} }

let sqlite: DatabaseSync
let db: D1Database
let calls: URL[]

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(YOUTUBE_SCHEMA_STATEMENTS.join(';'))
  sqlite.exec(LOGIN_SCHEMA)
  db = makeD1(sqlite)
  calls = []
  mocks.userId = USER
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

function channelId(letter: string): string {
  return `UC${letter.repeat(22)}`
}

function atom(channelIdValue: string, items = `
  <entry><title>First &amp; best</title><link href="https://www.youtube.com/watch?v=${VIDEO_A}"/>
    <published>2026-11-20T12:00:00Z</published><summary>Plain summary</summary></entry>
  <entry><title>Second</title><link href="https://www.youtube.com/watch?v=${VIDEO_B}"/>
    <published>2026-11-21T12:00:00+00:00</published><summary>Another</summary></entry>`): string {
  return `<feed xmlns="http://www.w3.org/2005/Atom"><title>Channel ${channelIdValue.slice(-1)}</title>
    <id>yt:channel:${channelIdValue}</id><link href="https://www.youtube.com/channel/${channelIdValue}"/>${items}</feed>`
}

function xml(body: string, status = 200, contentType = 'application/atom+xml; charset=utf-8'): Response {
  return new Response(body, { status, headers: { 'content-type': contentType } })
}

function stubFetch(handler: (url: URL) => Response | Promise<Response>): ReturnType<typeof vi.fn> {
  const stub = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof URL ? input : new URL(input instanceof Request ? input.url : input)
    calls.push(url)
    return await handler(url)
  })
  vi.stubGlobal('fetch', stub)
  return stub
}

function saveChannel(user: string, id: string, order = 0): void {
  sqlite.prepare(`INSERT INTO youtube_channels
    (user_id, id, data_json, tag_ids, pinned, sort_order, notes, created_at, updated_at)
    VALUES (?1, ?2, '{}', '[]', 0, ?3, '', 1, 1)`).run(user, id, order)
}

async function get(path = '', user = USER, env: Env = testBindings(db)): Promise<Response> {
  mocks.userId = user
  return await app.request(`/api/youtube/feed${path}`, { method: 'GET' }, env, ctx)
}

class MemoryCache implements CacheStorage {
  readonly entries = new Map<string, Response>()
  async delete(request: RequestInfo | URL): Promise<boolean> { return this.entries.delete(String(request)) }
  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const response = this.entries.get(String(request))
    return response?.clone()
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(String(request), response.clone())
  }
}

function useCache(): MemoryCache {
  const cache = new MemoryCache()
  vi.stubGlobal('caches', { default: cache })
  return cache
}

describe('YouTube feed pure contract', () => {
  it('builds and validates only the exact official HTTPS channel feed', () => {
    const url = youtubeChannelFeedUrl(CHANNEL_A)
    expect(assertYouTubeFeedUrl(url, CHANNEL_A).href).toBe(url)
    for (const invalid of [
      url.replace('https:', 'http:'),
      url.replace('www.youtube.com', 'youtube.com'),
      `https://www.youtube.com@127.0.0.1/feeds/videos.xml?channel_id=${CHANNEL_A}`,
      url.replace('videos.xml', 'other.xml'),
      `${url}&extra=1`,
      `${url}#fragment`,
    ]) expect(() => assertYouTubeFeedUrl(invalid, CHANNEL_A)).toThrow()
    expect(() => youtubeChannelFeedUrl('UCshort')).toThrow()
  })

  it('accepts only canonical YouTube watch URLs', () => {
    expect(youtubeVideoIdFromUrl(`https://www.youtube.com/watch?v=${VIDEO_A}`)).toBe(VIDEO_A)
    for (const invalid of [
      `https://example.com/watch?v=${VIDEO_A}`,
      `https://www.youtube.com/channel/${CHANNEL_A}`,
      `https://www.youtube.com/watch?v=short`,
      `http://www.youtube.com/watch?v=${VIDEO_A}`,
      `https://www.youtube.com/watch?v=${VIDEO_A}#ad`,
    ]) expect(youtubeVideoIdFromUrl(invalid)).toBeNull()
  })

  it('normalizes, sorts, clips and reports invalid or duplicate entries', () => {
    const parsed = parseYouTubeFeedDocument({
      title: '  Example   channel ',
      entries: [
        { link: `https://www.youtube.com/watch?v=${VIDEO_A}`, title: ' Older ', publishedTs: 1000, summary: 'x'.repeat(10_000) },
        { link: `https://www.youtube.com/watch?v=${VIDEO_B}`, title: 'Newer', publishedTs: 2000, summary: 'Summary' },
        { link: `https://www.youtube.com/watch?v=${VIDEO_B}`, title: 'Duplicate', publishedTs: 3000 },
        { link: 'https://example.com/watch?v=abcdefghijk', title: 'Wrong host', publishedTs: 4000 },
        { link: `https://www.youtube.com/watch?v=${VIDEO_A}`, title: 'No date' },
      ],
    }, CHANNEL_A)
    expect(parsed.title).toBe('Example channel')
    expect(parsed.items.map(item => item.id)).toEqual([VIDEO_B, VIDEO_A])
    expect(parsed.items[1]).toMatchObject({
      channelId: CHANNEL_A,
      channelTitle: 'Example channel',
      description: 'x'.repeat(YOUTUBE_FEED_MAX_DESCRIPTION_CHARS),
      thumbnailUrl: `https://i.ytimg.com/vi/${VIDEO_A}/mqdefault.jpg`,
    })
    expect(parsed.skipped).toBe(3)
  })

  it('rejects missing metadata and feeds whose every entry is invalid', () => {
    expect(() => parseYouTubeFeedDocument({ title: '', entries: [] }, CHANNEL_A)).toThrow(/title/)
    expect(() => parseYouTubeFeedDocument({ title: 'Channel', entries: [{ title: 'Bad' }] }, CHANNEL_A)).toThrow(/no valid videos/)
    expect(parseYouTubeFeedDocument({ title: 'Empty channel', entries: [] }, CHANNEL_A).items).toEqual([])
  })

  it('validates cached payloads before reusing them', () => {
    const channel = { ...parseYouTubeFeedDocument({ title: 'Channel', entries: [] }, CHANNEL_A), cached: false, error: null }
    expect(parseCachedYouTubeFeedChannel(channel, CHANNEL_A)).toMatchObject({ channelId: CHANNEL_A, cached: true })
    expect(parseCachedYouTubeFeedChannel({ ...channel, channelId: CHANNEL_B }, CHANNEL_A)).toBeNull()
    expect(parseCachedYouTubeFeedChannel({ ...channel, items: [{ id: 'bad' }] }, CHANNEL_A)).toBeNull()
  })
})

describe('YouTube feed service and route', () => {
  it('needs no API key or quota and returns only saved channels', async () => {
    saveChannel(USER, CHANNEL_A)
    stubFetch(url => xml(atom(CHANNEL_A)))
    const env = testBindings(db)
    const response = await get(`?channelIds=${CHANNEL_A}`, USER, env)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const body = await response.json() as YouTubeFeedResponse
    expect(body.channels[0]).toMatchObject({ channelId: CHANNEL_A, title: 'Channel a', cached: false, error: null })
    expect(body.channels[0]!.items.map(item => item.id)).toEqual([VIDEO_B, VIDEO_A])
    expect(calls[0]!.href).toBe(youtubeChannelFeedUrl(CHANNEL_A))
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM youtube_quota_usage').get()).toMatchObject({ count: 0 })
    expect(env.YOUTUBE_API_KEY).toBeUndefined()
  })

  it('rejects unsaved, malformed and oversized channel selections without fetching', async () => {
    saveChannel(USER, CHANNEL_A)
    const fetchStub = stubFetch(() => xml(atom(CHANNEL_A)))
    expect((await get(`?channelIds=${CHANNEL_B}`)).status).toBe(404)
    expect((await get('?channelIds=UCshort')).status).toBe(400)
    expect((await get(`?channelIds=${Array.from({ length: 26 }, (_, i) => channelId(String.fromCharCode(97 + i))).join(',')}`)).status).toBe(400)
    expect((await get(`?channelIds=${CHANNEL_A},${CHANNEL_B}`)).status).toBe(404)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('isolates HTTP, malformed-feed and content-type failures by channel', async () => {
    const channelC = channelId('c')
    for (const id of [CHANNEL_A, CHANNEL_B, channelC]) saveChannel(USER, id)
    stubFetch(url => {
      const id = url.searchParams.get('channel_id')
      if (id === CHANNEL_A) return xml('unavailable', 503)
      if (id === CHANNEL_B) return xml('<feed><title>Broken')
      return xml(atom(id!))
    })
    const response = await get(`?channelIds=${CHANNEL_A},${CHANNEL_B},${channelC}`)
    expect(response.status).toBe(200)
    const body = await response.json() as YouTubeFeedResponse
    expect(body.channels.map(channel => channel.error?.code ?? null)).toEqual(['http', 'invalid-feed', null])
    expect(body.channels[2]!.items).toHaveLength(2)
  })

  it('caps streamed response bodies and refuses HTML', async () => {
    saveChannel(USER, CHANNEL_A)
    saveChannel(USER, CHANNEL_B)
    stubFetch(url => {
      if (url.searchParams.get('channel_id') === CHANNEL_A) {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(3 * 1024 * 1024 + 1))
            controller.close()
          },
        }), { headers: { 'content-type': 'application/atom+xml' } })
      }
      return xml('<html>Not a feed</html>', 200, 'text/html')
    })
    const body = await (await get(`?channelIds=${CHANNEL_A},${CHANNEL_B}`)).json() as YouTubeFeedResponse
    expect(body.channels.map(channel => channel.error?.code)).toEqual(['too-large', 'invalid-feed'])
  })

  it('refuses redirects to private or non-YouTube hosts without following them', async () => {
    saveChannel(USER, CHANNEL_A)
    const fetchStub = stubFetch(() => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }))
    const body = await (await get()).json() as YouTubeFeedResponse
    expect(body.channels[0]!.error).toMatchObject({ code: 'blocked', status: 302 })
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })

  it('accepts validated JSON Feed input', async () => {
    saveChannel(USER, CHANNEL_A)
    stubFetch(() => new Response(JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: 'JSON channel',
      items: [{ id: VIDEO_A, url: `https://www.youtube.com/watch?v=${VIDEO_A}`, title: 'JSON video', date_published: '2026-11-20T00:00:00Z', content_text: 'Body' }],
    }), { headers: { 'content-type': 'application/feed+json' } }))
    const body = await (await get()).json() as YouTubeFeedResponse
    expect(body.channels[0]!.items[0]).toMatchObject({ id: VIDEO_A, title: 'JSON video', description: 'Body' })
  })

  it('shares a five-minute upstream cache but rechecks ownership for every user', async () => {
    saveChannel(USER, CHANNEL_A)
    const cache = useCache()
    const fetchStub = stubFetch(() => xml(atom(CHANNEL_A)))
    const first = await (await get()).json() as YouTubeFeedResponse
    expect(first.channels[0]!.cached).toBe(false)
    expect([...cache.entries.values()][0]!.headers.get('cache-control')).toBe('public, max-age=300')
    const second = await (await get()).json() as YouTubeFeedResponse
    expect(second.channels[0]!.cached).toBe(true)
    expect(fetchStub).toHaveBeenCalledTimes(1)
    expect((await get(`?channelIds=${CHANNEL_A}`, OTHER)).status).toBe(404)
    saveChannel(OTHER, CHANNEL_A)
    const other = await (await get('', OTHER)).json() as YouTubeFeedResponse
    expect(other.channels[0]!.cached).toBe(true)
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })

  it('does not trust malformed cache entries', async () => {
    saveChannel(USER, CHANNEL_A)
    const cache = useCache()
    const key = new Request(`https://inkstone.invalid/youtube/feed/${CHANNEL_A}`)
    await cache.put(key, Response.json({ channelId: CHANNEL_A, error: null, items: 'bad' }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    stubFetch(() => xml(atom(CHANNEL_A)))
    const body = await (await get()).json() as YouTubeFeedResponse
    expect(body.channels[0]!.items).toHaveLength(2)
    expect(warn).toHaveBeenCalled()
  })

  it('defaults to 25 saved channels and reports truncation', async () => {
    for (let index = 0; index < YOUTUBE_FEED_MAX_CHANNELS + 1; index++) saveChannel(USER, channelId(String.fromCharCode(97 + index)), index)
    const fetchStub = stubFetch(url => xml(atom(url.searchParams.get('channel_id')!)))
    const body = await (await get()).json() as YouTubeFeedResponse
    expect(body.channels).toHaveLength(25)
    expect(body.truncated).toBe(true)
    expect(fetchStub).toHaveBeenCalledTimes(25)
  })

  it('limits outbound concurrency to four', async () => {
    for (let index = 0; index < 8; index++) saveChannel(USER, channelId(String.fromCharCode(97 + index)))
    let active = 0
    let maximum = 0
    stubFetch(async (url) => {
      active++
      maximum = Math.max(maximum, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
      return xml(atom(url.searchParams.get('channel_id')!))
    })
    expect((await get()).status).toBe(200)
    expect(maximum).toBe(4)
  })

  it('caps the combined normalized response', async () => {
    const items = Array.from({ length: 60 }, (_, index) => `<entry><title>Video ${index}</title>
      <link href="https://www.youtube.com/watch?v=${String(index).padStart(11, '0')}"/>
      <published>2026-11-20T00:00:00Z</published><summary>${'😀'.repeat(600)}</summary></entry>`).join('')
    for (let index = 0; index < 20; index++) saveChannel(USER, channelId(String.fromCharCode(65 + index)))
    stubFetch(url => xml(atom(url.searchParams.get('channel_id')!, items)))
    expect((await get()).status).toBe(413)
  })

  it('applies the per-account refresh budget to cache misses', async () => {
    saveChannel(USER, CHANNEL_A)
    sqlite.prepare('INSERT INTO login_attempts (key, fails, last_fail_at, locked_until) VALUES (?, 121, 1, ?)')
      .run(`youtube-feed:${USER}`, Date.now() + 60_000)
    const fetchStub = stubFetch(() => xml(atom(CHANNEL_A)))
    expect((await get()).status).toBe(429)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('returns an empty stream when the account has no saved channels', async () => {
    const fetchStub = stubFetch(() => xml(atom(CHANNEL_A)))
    const response = await get()
    expect(await response.json()).toEqual({ channels: [], truncated: false })
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('keeps the service result deterministic for an explicit selection', async () => {
    saveChannel(USER, CHANNEL_A)
    saveChannel(USER, CHANNEL_B)
    stubFetch(url => xml(atom(url.searchParams.get('channel_id')!)))
    const direct = await readYouTubeFeed(testBindings(db), USER, [CHANNEL_B, CHANNEL_A, CHANNEL_B])
    expect(direct.channels.map(channel => channel.channelId)).toEqual([CHANNEL_B, CHANNEL_A])
  })
})
