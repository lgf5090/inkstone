// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicPublicPlaylistPayload } from '../src/shared/music/api'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { musicPlaylistRoutes } from '../src/worker/routes/music-playlists'
import { musicSharePublicRoutes } from '../src/worker/routes/music-share'
import { MusicStore } from '../src/worker/music/store'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ApiError } from '../src/client/lib/api'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { PublicPlaylistPage } from '../src/client/features/music/pages/PublicPlaylistPage'
import { buildPlaylistSharePosterSvg } from '../src/client/features/music/playlist-share-poster'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'a'.repeat(26)

function uploadTrack(id: string, r2Key: string): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: 'Shared song',
    artists: [{ id: 'a', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 120_000,
    format: 'mp3',
    bitrate: 128_000,
    size: 4,
    sha256: '',
    r2Key,
    source: 'upload',
    sourceQuality: 'original',
    createdAt: 1,
    updatedAt: 1,
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null
let sqlite: DatabaseSync
let bucket: TestR2Bucket
let env: Env

function privateApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music/library', musicPlaylistRoutes)
  return instance
}

function publicApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.route('/api/public/music', musicSharePublicRoutes)
  return instance
}

async function privateApi(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return await privateApp().fetch(new Request(`http://localhost/api/music/library${path}`, init), env)
}

async function publicGet(path: string): Promise<Response> {
  return await publicApp().fetch(new Request(`http://localhost/api/public/music${path}`), env)
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket, MUSIC_SHARE_SECRET: 'share-test-secret' })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  sqlite.close()
})

describe('tiered playlist share, password, HMAC stream and poster (F-14)', () => {
  it('protects catalog shares with a salted password, unlocks with it, and opts into signed owner-R2 streams with Range', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const playlist = await store.createPlaylist({ name: 'Share mix', description: 'Tiered' })
    const r2Key = `music/mp3/${OWNER}/shared.mp3`
    const track = await store.upsertTrack(uploadTrack('shared-track', r2Key) as never)
    await bucket.put(r2Key, new Uint8Array([1, 2, 3, 4]), { httpMetadata: { contentType: 'audio/mpeg' } })
    await store.addPlaylistItems(playlist.id, [track.id])

    const shared = await privateApi('POST', `/playlists/${playlist.id}/share`, {
      expiresInDays: 30,
      mode: 'catalog',
      password: 'secret-password',
    })
    expect(shared.status).toBe(200)
    const sharedBody = await shared.json() as { url: string; playlist: { sharePasswordProtected?: boolean; shareMode?: string } }
    expect(sharedBody.playlist.sharePasswordProtected).toBe(true)
    expect(sharedBody.playlist.shareMode).toBeUndefined()
    const slug = sharedBody.url.split('/m/')[1]!

    expect((await publicGet(`/playlists/${slug}`)).status).toBe(401)
    expect((await publicGet(`/playlists/${slug}?password=wrong`)).status).toBe(401)
    const catalog = await publicGet(`/playlists/${slug}?password=secret-password`)
    expect(catalog.status).toBe(200)
    const catalogBody = await catalog.json() as MusicPublicPlaylistPayload
    expect(catalogBody.playlist.passwordProtected).toBe(true)
    expect(catalogBody.playlist.shareMode).toBeUndefined()
    expect(catalogBody.tracks[0]?.streamUrl).toBeUndefined()

    const streamed = await privateApi('POST', `/playlists/${playlist.id}/share`, { mode: 'stream', password: null })
    expect(streamed.status).toBe(200)
    const streamBody = await streamed.json() as { playlist: { shareMode?: string; sharePasswordProtected?: boolean } }
    expect(streamBody.playlist.shareMode).toBe('stream')
    expect(streamBody.playlist.sharePasswordProtected).toBeUndefined()

    const publicPayload = await publicGet(`/playlists/${slug}`)
    expect(publicPayload.status).toBe(200)
    const payload = await publicPayload.json() as MusicPublicPlaylistPayload
    expect(payload.playlist.shareMode).toBe('stream')
    const streamUrl = payload.tracks[0]?.streamUrl ?? ''
    expect(streamUrl).toContain(`/api/public/music/playlists/${slug}/stream/`)
    const token = new URL(streamUrl, 'http://localhost').searchParams.get('token')!

    const range = await publicApp().fetch(new Request(`http://localhost${streamUrl}`, { headers: { range: 'bytes=1-2' } }), env)
    expect(range.status).toBe(206)
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(new Uint8Array([2, 3]))
    expect((await publicGet(`/playlists/${slug}/stream/${track.id}?token=bad.token`)).status).toBe(403)
    expect((await publicGet(`/playlists/${slug}/stream/${track.id}?token=${encodeURIComponent(token.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')))}`)).status).toBe(403)

    const rotated = await privateApi('POST', `/playlists/${playlist.id}/share`, { rotate: true })
    const rotatedBody = await rotated.json() as { url: string; playlist: { shareSlug: string; shareVersion: number } }
    expect(rotatedBody.playlist.shareVersion).toBeGreaterThan(1)
    expect(rotatedBody.url.split('/m/')[1]).not.toBe(slug)
    expect((await publicGet(`/playlists/${slug}`)).status).toBe(404)
  })

  it('reports an explicit status when stream signing secret is missing and validates bad passwords/options', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const playlist = await store.createPlaylist({ name: 'No secret' })
    env = testBindings(makeD1(sqlite), { FILES: bucket })
    expect((await privateApi('POST', `/playlists/${playlist.id}/share`, { mode: 'stream' })).status).toBe(503)
    expect((await privateApi('POST', `/playlists/${playlist.id}/share`, { password: 'abc' })).status).toBe(400)
    expect((await privateApi('POST', `/playlists/${playlist.id}/share`, { mode: 'bad' })).status).toBe(400)
  })

  it('renders a password prompt and opt-in minimal audio player on the public page', async () => {
    const payload: MusicPublicPlaylistPayload = {
      playlist: {
        name: 'Streamed mix',
        description: '',
        coverUrl: '',
        trackCount: 1,
        updatedAt: 1_700_000_000_000,
        shareMode: 'stream',
        passwordProtected: true,
      },
      tracks: [{
        position: 1,
        title: 'Shared song',
        artists: 'Artist',
        album: '',
        durationMs: 120_000,
        format: 'mp3',
        streamUrl: '/api/public/music/playlists/slug-1/stream/shared-track?token=123.sig',
      }],
      truncated: false,
    }
    const spy = vi.spyOn(musicApi, 'publicPlaylist')
      .mockRejectedValueOnce(new ApiError(401, 'music_share_password_required', 'password'))
      .mockResolvedValueOnce(payload)
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'slug-1' }))
    await flush()
    expect(rendered.container.textContent).toContain(musicText('music.public.password_title'))

    const input = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(input, 'secret-password')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const submit = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('type') === 'submit')!
    await act(async () => { submit.click(); await Promise.resolve() })
    await flush()
    expect(spy).toHaveBeenLastCalledWith('slug-1', 'secret-password')
    expect(rendered.container.textContent).toContain(musicText('music.public.stream_note'))
    const audio = rendered.container.querySelector('audio')
    expect(audio?.getAttribute('src')).toBe(payload.tracks[0]?.streamUrl)
  })

  it('builds a scannable SVG share poster with uqr', () => {
    const svg = buildPlaylistSharePosterSvg({
      title: 'Share mix',
      description: 'Listen along',
      url: 'https://example.com/m/abc123',
      qrLabel: 'Scan',
    })
    expect(svg).toContain('<svg')
    expect(svg).toContain('Share mix')
    expect(svg).toContain('<rect')
    expect(svg).toContain('https://example.com/m/abc123')
  })
})
