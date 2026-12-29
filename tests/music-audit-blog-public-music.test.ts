// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { initializeDatabase } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { Env } from '../src/worker/env'
import type { AppBindings } from '../src/worker/env'
import { blogPublicRoutes } from '../src/worker/blog/public-routes'
import { loadBlogSettings, saveBlogSetting } from '../src/worker/blog/settings-store'
import { listBlogMusicLibrary, resolvePublicBlogMusic } from '../src/worker/blog/music-library'
import { publicBlogSite } from '@shared/blog/settings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'owner-1'
const PROXY_KEY = 'blog-proxy-secret-key'
const BLOG_SECRET = 'blog-media-hmac-secret-0123456789'

const counts = { posts: 0, categories: 0, tags: 0, series: 0, views: 0 }

function trackInsert(sqlite: DatabaseSync, id: string, r2Key: string, coverKey = ''): void {
  sqlite.prepare(
    `INSERT INTO music_track
       (user_id, id, provider, provider_id, title, artists, album, album_id, cover_url, cover_key,
        duration_ms, format, size, sha256, r2_key, source, source_quality, created_at, updated_at)
     VALUES (?, ?, 'upload', ?, ?, '[]', '', '', '', ?, 180000, 'mp3', 1024, '', ?, '', '', 1, 1)`,
  ).run(OWNER, id, id, `Track ${id}`, coverKey, r2Key)
}

function makeBucket(objects: Map<string, Uint8Array>): R2Bucket {
  const bucket = {
    async head(key: string) {
      const bytes = objects.get(key)
      if (!bytes) return null
      return {
        size: bytes.byteLength,
        httpMetadata: { contentType: key.endsWith('.jpg') ? 'image/jpeg' : 'audio/mpeg' },
        httpEtag: `"etag-${key}"`,
      }
    },
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      const bytes = objects.get(key)
      if (!bytes) return null
      const start = options?.range?.offset ?? 0
      const end = options?.range ? start + options.range.length : bytes.byteLength
      const slice = bytes.slice(start, end)
      return {
        body: new Response(slice).body,
        size: slice.byteLength,
        httpMetadata: { contentType: key.endsWith('.jpg') ? 'image/jpeg' : 'audio/mpeg' },
        httpEtag: `"etag-${key}"`,
      }
    },
  }
  return bucket as unknown as R2Bucket
}

interface Harness {
  sqlite: DatabaseSync
  db: D1Database
  env: Env
  app: Hono<AppBindings>
}

let h: Harness

async function projectMusicSite() {
  const settings = await loadBlogSettings(h.db, OWNER)
  return resolvePublicBlogMusic(h.env, h.db, OWNER, publicBlogSite(settings, counts))
}

async function proxyGet(upstreamPath: string, extraHeaders: Record<string, string> = {}, withKey = true): Promise<Response> {
  const headers: Record<string, string> = { ...extraHeaders }
  if (withKey) headers['x-blog-proxy-key'] = PROXY_KEY
  return h.app.fetch(
    new Request(`http://localhost${upstreamPath}`, { headers }),
    h.env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  )
}

beforeEach(async () => {
  const sqlite = new DatabaseSync(':memory:')
  const db = makeD1(sqlite) as unknown as D1Database
  const objects = new Map<string, Uint8Array>()
  const bytes = Uint8Array.from({ length: 1024 }, (_, index) => index % 256)
  objects.set('music/t1.mp3', bytes)
  objects.set('music/t2.mp3', bytes)
  objects.set('cover/t1.jpg', Uint8Array.from({ length: 32 }, (_, i) => i))
  const env = {
    DB: db,
    FILES: makeBucket(objects),
    BLOG_PROXY_KEY: PROXY_KEY,
    BLOG_UNLOCK_SECRET: BLOG_SECRET,
  } as unknown as Env
  await initializeDatabase(env)
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, role, created_at, last_seen_at)
     VALUES (?, 'owner', 'hash', 'owner', 'owner', 1, 1)`,
  ).run(OWNER)
  trackInsert(sqlite, 't1', 'music/t1.mp3', 'cover/t1.jpg')
  trackInsert(sqlite, 't2', 'music/t2.mp3')

  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.route('/api/blog', blogPublicRoutes)
  h = { sqlite, db, env, app }
})

describe('blog public music soft-delete, revocation and proxy contract', () => {
  it('excludes soft-deleted tracks from library lists, counts and public scope tracks', async () => {
    h.sqlite.prepare(`INSERT INTO music_playlist (user_id, id, name, created_at, updated_at) VALUES (?, 'p1', 'P', 1, 1)`).run(OWNER)
    h.sqlite.prepare(`INSERT INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at) VALUES (?, 'p1', 't2', 1, 1)`).run(OWNER)
    h.sqlite.prepare(`UPDATE music_track SET deleted_at = 12345 WHERE id = 't2'`).run()

    const summary = await listBlogMusicLibrary(h.db, OWNER)
    expect(summary.totalTracks).toBe(1)
    expect(summary.playableTracks).toBe(1)

    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'library', libraryScope: 'all' }, 1000)
    const allSite = await projectMusicSite()
    expect(allSite.integrations.music.tracks.map((track) => track.id)).toEqual(['t1'])

    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'library', libraryScope: 'playlist', libraryPlaylistId: 'p1' }, 2000)
    const playlistSite = await projectMusicSite()
    expect(playlistSite.integrations.music.tracks).toEqual([])
  })

  it('revokes an already issued audio token immediately when the track leaves the playlist scope', async () => {
    h.sqlite.prepare(`INSERT INTO music_playlist (user_id, id, name, created_at, updated_at) VALUES (?, 'p1', 'P', 1, 1)`).run(OWNER)
    h.sqlite.prepare(`INSERT INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at) VALUES (?, 'p1', 't1', 1, 1)`).run(OWNER)
    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'library', libraryScope: 'playlist', libraryPlaylistId: 'p1' }, 1000)

    const site = await projectMusicSite()
    const source = site.integrations.music.tracks.find((track) => track.id === 't1')?.source
    expect(source).toBeTruthy()
    const upstreamPath = source!.replace(/^\/_blog\//, '/api/blog/')
    expect(upstreamPath.startsWith('/api/blog/music/audio/t1?')).toBe(true)

    expect((await proxyGet(upstreamPath)).status).toBe(200)

    h.sqlite.prepare(`DELETE FROM music_playlist_item WHERE track_id = 't1'`).run()
    const afterRemoval = await proxyGet(upstreamPath)
    expect(afterRemoval.status).toBe(404)
  })

  it('invalidates issued tokens on scope version change or when library integration is turned off', async () => {
    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'library', libraryScope: 'all' }, 1000)
    const site = await projectMusicSite()
    const source = site.integrations.music.tracks.find((track) => track.id === 't1')!.source!
    const upstreamPath = source.replace(/^\/_blog\//, '/api/blog/')

    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'library', libraryScope: 'playlist', libraryPlaylistId: 'other-pl' }, 2000)
    const afterScopeChange = await proxyGet(upstreamPath)
    expect([403, 404]).toContain(afterScopeChange.status)

    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'none', libraryScope: 'all' }, 3000)
    const afterDisable = await proxyGet(upstreamPath)
    expect([403, 404]).toContain(afterDisable.status)
  })

  it('enforces proxy key auth and preserves Range 206, private cache headers and ETag 304 contract', async () => {
    await saveBlogSetting(h.db, OWNER, 'music', { provider: 'library', libraryScope: 'all' }, 1000)
    const site = await projectMusicSite()
    const track = site.integrations.music.tracks.find((entry) => entry.id === 't1')!
    const audioPath = track.source!.replace(/^\/_blog\//, '/api/blog/')

    expect((await proxyGet(audioPath, {}, false)).status).toBe(403)

    const ranged = await proxyGet(audioPath, { Range: 'bytes=0-99' })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe('bytes 0-99/1024')
    expect(ranged.headers.get('cache-control')).toContain('private')
    expect((await ranged.arrayBuffer()).byteLength).toBe(100)

    if (!track.cover) throw new Error('Expected issued cover token for t1')
    const coverPath = track.cover.replace(/^\/_blog\//, '/api/blog/')
    const coverRes = await proxyGet(coverPath)
    expect(coverRes.status).toBe(200)
    expect(coverRes.headers.get('cache-control')).toContain('private')
    const etag = coverRes.headers.get('etag')
    expect(etag).toBeTruthy()
    const notModified = await proxyGet(coverPath, { 'If-None-Match': etag! })
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get('cache-control')).toContain('private')
  })
})
