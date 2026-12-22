// @vitest-environment node
// The image proxy: R2 hit/miss, exact key layout, passthrough without R2, byte validation and the
// channel-icon host whitelist. The upstream is a fetch stub and R2 is the in-memory double.
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { deleteChannelIconCache } from '../src/worker/youtube/media'
import { youtubeLibraryRoutes } from '../src/worker/youtube/routes-library'
import { youtubeMediaRoutes } from '../src/worker/youtube/routes-media'
import { YOUTUBE_SCHEMA_STATEMENTS } from '../src/worker/youtube/schema'
import { YOUTUBE_MEDIA_RATE_LIMIT } from '../src/worker/youtube/limits'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const VIDEO_ID = 'dQw4w9WgXcQ'
const CHANNEL_ID = `UC${'b'.repeat(22)}`
const THUMBNAIL_KEY = `YouTube/images/thumbnails/${VIDEO_ID}.jpg`
const CHANNEL_ICON_KEY = `YouTube/icons/channels/${CHANNEL_ID}.jpg`
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const ALTERNATE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x4a, 0x46, 0x01])

const mocks = { userId: 'u1' }
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.use('*', async (c, next) => {
  c.set('userId', mocks.userId)
  await next()
})
app.route('/api/youtube/media', youtubeMediaRoutes)
app.route('/api/youtube/library', youtubeLibraryRoutes)

const ctx: ExecutionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
}

let sqlite: DatabaseSync
let db: D1Database
let calls: URL[]

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(YOUTUBE_SCHEMA_STATEMENTS.join(';'))
  sqlite.exec(`CREATE TABLE login_attempts (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    last_fail_at INTEGER NOT NULL,
    locked_until INTEGER
  )`)
  db = makeD1(sqlite)
  calls = []
  mocks.userId = 'u1'
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubFetch(handler: (url: URL) => Response | Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof URL
      ? input
      : new URL(input instanceof Request ? input.url : input)
    calls.push(url)
    return await handler(url)
  }))
}

function imageResponse(bytes: Uint8Array = JPEG, type = 'image/jpeg'): Response {
  return new Response(bytes as BodyInit, { headers: { 'content-type': type } })
}

function envWith(overrides: Partial<Env> = {}): Env {
  return testBindings(db, overrides)
}

async function get(path: string, env: Env, headers: Record<string, string> = {}): Promise<Response> {
  return await app.request(`/api/youtube/media${path}`, { method: 'GET', headers }, env, ctx)
}

async function readError(response: Response): Promise<{ error: { code: string; message: string } }> {
  return await response.json() as { error: { code: string; message: string } }
}

async function seedChannel(userId: string, id: string, thumbnailUrl: string): Promise<void> {
  const now = Date.now()
  await db.prepare(
    `INSERT INTO youtube_channels
       (user_id, id, data_json, tag_ids, pinned, notes, created_at, updated_at)
     VALUES (?, ?, ?, '[]', 0, '', ?, ?)`,
  )
    .bind(userId, id, JSON.stringify({ thumbnailUrl }), now, now)
    .run()
}

describe('youtube thumbnail media', () => {
  it('answers 304 for a matching cached ETag without refetching', async () => {
    const bucket = testR2Bucket()
    stubFetch(() => imageResponse())
    const env = envWith({ FILES: bucket })
    const first = await get(`/thumbnail/${VIDEO_ID}`, env)
    const etag = first.headers.get('ETag')
    expect(etag).toBeTruthy()
    expect(calls).toHaveLength(1)

    const cached = await get(`/thumbnail/${VIDEO_ID}`, env, { 'If-None-Match': etag! })
    expect(cached.status).toBe(304)
    expect(cached.headers.get('ETag')).toBe(etag)
    expect(await cached.text()).toBe('')
    expect(calls).toHaveLength(1)

    const different = await get(`/thumbnail/${VIDEO_ID}`, env, { 'If-None-Match': '"other"' })
    expect(different.status).toBe(200)
    expect(await different.arrayBuffer()).toHaveProperty('byteLength', JPEG.byteLength)
  })

  it('fetches, validates and writes the thumbnail under the exact key', async () => {
    const bucket = testR2Bucket()
    stubFetch((url) => {
      expect(url.href).toBe(`https://i.ytimg.com/vi/${VIDEO_ID}/mqdefault.jpg`)
      return imageResponse()
    })

    const response = await get(`/thumbnail/${VIDEO_ID}`, envWith({ FILES: bucket }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(response.headers.get('cache-control')).toBe('private, max-age=86400')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG)

    expect(calls).toHaveLength(1)
    expect(bucket.objects.has(THUMBNAIL_KEY)).toBe(true)
    expect(bucket.types.get(THUMBNAIL_KEY)).toBe('image/jpeg')
    const metadata = bucket.metadata.get(THUMBNAIL_KEY)
    expect(metadata?.source).toBe(`https://i.ytimg.com/vi/${VIDEO_ID}/mqdefault.jpg`)
    expect(metadata?.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('serves the second read from R2 with its etag and no second fetch', async () => {
    const bucket = testR2Bucket()
    stubFetch(() => imageResponse())
    const env = envWith({ FILES: bucket })

    expect((await get(`/thumbnail/${VIDEO_ID}`, env)).status).toBe(200)
    const second = await get(`/thumbnail/${VIDEO_ID}`, env)
    expect(second.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(second.headers.get('etag')).toBeTruthy()
    expect(second.headers.get('cache-control')).toBe('private, max-age=86400')
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(JPEG)
  })

  it('treats a zero-byte object as a miss and refetches it', async () => {
    const bucket = testR2Bucket()
    await bucket.put(THUMBNAIL_KEY, new Uint8Array(0), { httpMetadata: { contentType: 'image/jpeg' } })
    stubFetch(() => imageResponse())

    const response = await get(`/thumbnail/${VIDEO_ID}`, envWith({ FILES: bucket }))
    expect(response.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(bucket.objects.get(THUMBNAIL_KEY)?.byteLength).toBe(JPEG.byteLength)
  })

  it('passes the image through without writing when R2 is not bound', async () => {
    stubFetch(() => imageResponse())
    const response = await get(`/thumbnail/${VIDEO_ID}`, envWith())

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, max-age=3600')
    expect(response.headers.get('etag')).toBeNull()
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG)
    expect(calls).toHaveLength(1)
  })

  it('refuses a non-image content type without writing', async () => {
    const bucket = testR2Bucket()
    stubFetch(() => new Response('<html>not an image</html>', {
      headers: { 'content-type': 'text/html' },
    }))

    const response = await get(`/thumbnail/${VIDEO_ID}`, envWith({ FILES: bucket }))
    expect(response.status).toBe(502)
    const body = await readError(response)
    expect(body.error.code).toBe('youtube_upstream')
    expect(bucket.objects.size).toBe(0)
  })

  it('refuses an image above two mebibytes without writing', async () => {
    const bucket = testR2Bucket()
    const oversized = new Uint8Array(2 * 1024 * 1024 + 1)
    stubFetch(() => imageResponse(oversized))

    const response = await get(`/thumbnail/${VIDEO_ID}`, envWith({ FILES: bucket }))
    expect(response.status).toBe(502)
    expect(bucket.objects.size).toBe(0)
  })

  it('throttles media requests with the shared attempt budget', async () => {
    const bucket = testR2Bucket()
    stubFetch(() => imageResponse())
    const env = envWith({ FILES: bucket })

    for (let index = 0; index < YOUTUBE_MEDIA_RATE_LIMIT.maxAttempts; index += 1) {
      expect((await get(`/thumbnail/${VIDEO_ID}`, env)).status).toBe(200)
    }
    const limited = await get(`/thumbnail/${VIDEO_ID}`, env)
    expect(limited.status).toBe(429)
    expect((await readError(limited)).error.code).toBe('too_many_attempts')
    expect(calls).toHaveLength(1)
  })

  it('rejects a malformed video id before any fetch', async () => {
    stubFetch(() => imageResponse())
    const response = await get('/thumbnail/short', envWith())
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('youtube comment avatar media', () => {
  it('proxies an allowlisted avatar and reuses the R2 cache', async () => {
    const bucket = testR2Bucket()
    const avatar = 'https://yt3.googleusercontent.com/ytc/avatar=s32'
    stubFetch((url) => {
      expect(url.href).toBe(avatar)
      return imageResponse()
    })
    const env = envWith({ FILES: bucket })
    const path = `/avatar?url=${encodeURIComponent(avatar)}`

    const first = await get(path, env)
    expect(first.status).toBe(200)
    expect(calls).toHaveLength(1)
    const keys = Array.from(bucket.objects.keys())
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^YouTube\/images\/avatars\/[0-9a-f]{64}\.jpg$/)

    const second = await get(path, env)
    expect(second.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(JPEG)
  })

  it('refuses avatar hosts outside the allowlist before any fetch', async () => {
    stubFetch(() => imageResponse())
    const response = await get(`/avatar?url=${encodeURIComponent('https://evil.example/avatar.jpg')}`, envWith())
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('refuses a missing or malformed avatar address', async () => {
    stubFetch(() => imageResponse())
    expect((await get('/avatar', envWith())).status).toBe(400)
    expect((await get('/avatar?url=not-a-url', envWith())).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('youtube preview image media', () => {
  it('proxies allowlisted YouTube CDN images and caches them', async () => {
    const bucket = testR2Bucket()
    const source = 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
    stubFetch((url) => {
      expect(url.href).toBe(source)
      return imageResponse()
    })
    const env = envWith({ FILES: bucket })
    const path = `/image?url=${encodeURIComponent(source)}`

    expect((await get(path, env)).status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(Array.from(bucket.objects.keys())[0]).toMatch(/^YouTube\/images\/previews\/[0-9a-f]{64}\.jpg$/)
    expect((await get(path, env)).status).toBe(200)
    expect(calls).toHaveLength(1)
  })

  it('rejects non-YouTube preview hosts and malformed addresses', async () => {
    stubFetch(() => imageResponse())
    expect((await get(`/image?url=${encodeURIComponent('https://example.com/image.jpg')}`, envWith())).status).toBe(400)
    expect((await get('/image?url=http%3A%2F%2Fi.ytimg.com%2Fviolence.jpg', envWith())).status).toBe(400)
    expect((await get('/image', envWith())).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('youtube channel icon media', () => {
  it('reads the saved icon address and caches it under the channel key', async () => {
    const bucket = testR2Bucket()
    const iconUrl = 'https://yt3.googleusercontent.com/ytc/icon=s88'
    await seedChannel('u1', CHANNEL_ID, iconUrl)
    stubFetch((url) => {
      expect(url.href).toBe(iconUrl)
      return imageResponse(JPEG, 'image/png')
    })

    const response = await get(`/channel/${CHANNEL_ID}`, envWith({ FILES: bucket }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(bucket.objects.has(CHANNEL_ICON_KEY)).toBe(true)
    expect(bucket.types.get(CHANNEL_ICON_KEY)).toBe('image/png')
    expect(bucket.metadata.get(CHANNEL_ICON_KEY)?.source).toBe(iconUrl)
  })

  it('does not serve one account\'s icon source to another account with the same channel id', async () => {
    const bucket = testR2Bucket()
    const firstSource = 'https://yt3.googleusercontent.com/ytc/icon=s88'
    const secondSource = 'https://yt3.ggpht.com/ytc/icon=s88'
    await seedChannel('u1', CHANNEL_ID, firstSource)
    await seedChannel('u2', CHANNEL_ID, secondSource)
    stubFetch(url => imageResponse(url.href === firstSource ? JPEG : ALTERNATE_JPEG))
    const env = envWith({ FILES: bucket })

    mocks.userId = 'u1'
    const first = await get(`/channel/${CHANNEL_ID}`, env)
    mocks.userId = 'u2'
    const second = await get(`/channel/${CHANNEL_ID}`, env)
    mocks.userId = 'u1'
    const firstAgain = await get(`/channel/${CHANNEL_ID}`, env)

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(firstAgain.status).toBe(200)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(JPEG)
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(ALTERNATE_JPEG)
    expect(new Uint8Array(await firstAgain.arrayBuffer())).toEqual(JPEG)
    expect(calls.map(url => url.href)).toEqual([firstSource, secondSource, firstSource])
    expect(bucket.objects.size).toBe(1)
    expect(bucket.metadata.get(CHANNEL_ICON_KEY)?.source).toBe(firstSource)
  })

  it('refetches when the saved icon source changes', async () => {
    const bucket = testR2Bucket()
    const firstSource = 'https://yt3.googleusercontent.com/ytc/icon=old'
    const secondSource = 'https://yt3.googleusercontent.com/ytc/icon=new'
    await seedChannel('u1', CHANNEL_ID, firstSource)
    stubFetch(url => imageResponse(url.href === firstSource ? JPEG : ALTERNATE_JPEG))
    const env = envWith({ FILES: bucket })

    const first = await get(`/channel/${CHANNEL_ID}`, env)
    await db.prepare('UPDATE youtube_channels SET data_json = ? WHERE user_id = ? AND id = ?')
      .bind(JSON.stringify({ thumbnailUrl: secondSource }), 'u1', CHANNEL_ID)
      .run()
    const second = await get(`/channel/${CHANNEL_ID}`, env)

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(JPEG)
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(ALTERNATE_JPEG)
    expect(calls.map(url => url.href)).toEqual([firstSource, secondSource])
    expect(bucket.metadata.get(CHANNEL_ICON_KEY)?.source).toBe(secondSource)
  })

  it('revalidates an icon after fetchedAt reaches the cache TTL', async () => {
    const bucket = testR2Bucket()
    const iconUrl = 'https://yt3.googleusercontent.com/ytc/icon=s88'
    await seedChannel('u1', CHANNEL_ID, iconUrl)
    let fetchCount = 0
    stubFetch(() => imageResponse(++fetchCount === 1 ? JPEG : ALTERNATE_JPEG))
    const env = envWith({ FILES: bucket })

    expect((await get(`/channel/${CHANNEL_ID}`, env)).status).toBe(200)
    expect((await get(`/channel/${CHANNEL_ID}`, env)).status).toBe(200)
    expect(calls).toHaveLength(1)

    bucket.metadata.set(CHANNEL_ICON_KEY, {
      source: iconUrl,
      fetchedAt: new Date(Date.now() - 86_400_001).toISOString(),
    })
    const refreshed = await get(`/channel/${CHANNEL_ID}`, env)

    expect(refreshed.status).toBe(200)
    expect(new Uint8Array(await refreshed.arrayBuffer())).toEqual(ALTERNATE_JPEG)
    expect(calls).toHaveLength(2)
    expect(Date.parse(bucket.metadata.get(CHANNEL_ICON_KEY)?.fetchedAt ?? '')).toBeGreaterThan(
      Date.now() - 1_000,
    )
  })

  it('removes the cached icon when the saved channel deletion cleans up', async () => {
    const bucket = testR2Bucket()
    await seedChannel('u1', CHANNEL_ID, 'https://yt3.googleusercontent.com/ytc/icon=s88')
    stubFetch(() => imageResponse())
    const env = envWith({ FILES: bucket })
    expect((await get(`/channel/${CHANNEL_ID}`, env)).status).toBe(200)
    expect(bucket.objects.has(CHANNEL_ICON_KEY)).toBe(true)

    await db.prepare('DELETE FROM youtube_channels WHERE user_id = ? AND id = ?')
      .bind('u1', CHANNEL_ID)
      .run()
    await deleteChannelIconCache(env, CHANNEL_ID)

    expect(bucket.objects.has(CHANNEL_ICON_KEY)).toBe(false)
  })

  it('cleans the icon cache through the real channel deletion route', async () => {
    const bucket = testR2Bucket()
    await seedChannel('u1', CHANNEL_ID, 'https://yt3.googleusercontent.com/ytc/icon=s88')
    stubFetch(() => imageResponse())
    const env = envWith({ FILES: bucket })
    expect((await get(`/channel/${CHANNEL_ID}`, env)).status).toBe(200)
    expect(bucket.objects.has(CHANNEL_ICON_KEY)).toBe(true)

    const deleted = await app.request(
      `/api/youtube/library/channels/${CHANNEL_ID}`,
      { method: 'DELETE' },
      env,
      ctx,
    )
    expect(deleted.status).toBe(204)
    expect(bucket.objects.has(CHANNEL_ICON_KEY)).toBe(false)
  })

  it('only warns when best-effort icon cleanup fails', async () => {
    const bucket = testR2Bucket()
    await seedChannel('u1', CHANNEL_ID, 'https://yt3.googleusercontent.com/ytc/icon=s88')
    stubFetch(() => imageResponse())
    const env = envWith({ FILES: bucket })
    expect((await get(`/channel/${CHANNEL_ID}`, env)).status).toBe(200)

    const failure = new Error('R2 unavailable')
    vi.spyOn(bucket, 'delete').mockRejectedValueOnce(failure)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(deleteChannelIconCache(env, CHANNEL_ID)).resolves.toBeUndefined()
    expect(warning).toHaveBeenCalledWith(
      '[youtube] channel icon cache delete failed',
      CHANNEL_ICON_KEY,
      failure,
    )
    expect(bucket.objects.has(CHANNEL_ICON_KEY)).toBe(true)
  })

  it('refuses a saved icon on a host outside the whitelist', async () => {
    await seedChannel('u1', CHANNEL_ID, 'https://evil.example/icon.jpg')
    stubFetch(() => imageResponse())

    const response = await get(`/channel/${CHANNEL_ID}`, envWith({ FILES: testR2Bucket() }))
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('refuses a saved icon over plain http', async () => {
    await seedChannel('u1', CHANNEL_ID, 'http://yt3.googleusercontent.com/icon.jpg')
    stubFetch(() => imageResponse())

    const response = await get(`/channel/${CHANNEL_ID}`, envWith())
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('answers 404 when the account has not saved the channel', async () => {
    stubFetch(() => imageResponse())
    const response = await get(`/channel/${CHANNEL_ID}`, envWith())
    expect(response.status).toBe(404)
    const body = await readError(response)
    expect(body.error.code).toBe('youtube_not_found')
    expect(calls).toHaveLength(0)
  })

  it('cannot read another account\'s saved channel', async () => {
    await seedChannel('u2', CHANNEL_ID, 'https://yt3.googleusercontent.com/icon.jpg')
    stubFetch(() => imageResponse())

    const response = await get(`/channel/${CHANNEL_ID}`, envWith())
    expect(response.status).toBe(404)
    expect(calls).toHaveLength(0)
  })

  it('answers 404 when the saved channel has no icon address', async () => {
    await seedChannel('u1', CHANNEL_ID, '')
    stubFetch(() => imageResponse())
    const response = await get(`/channel/${CHANNEL_ID}`, envWith())
    expect(response.status).toBe(404)
    expect(calls).toHaveLength(0)
  })
})
