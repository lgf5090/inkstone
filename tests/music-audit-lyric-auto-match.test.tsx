// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicLyric, MusicTrack } from '../src/shared/music/model'
import type { MusicSourceId } from '../src/worker/music/providers/capabilities'
import type { MusicProvider } from '../src/worker/music/providers/types'
import { musicTrackKey } from '../src/shared/music/model'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore, type MusicTrackInput } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { ApiError } from '../src/client/lib/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { LyricMatchDialog } from '../src/client/features/music/components/LyricMatchDialog'
import { LyricPanel } from '../src/client/features/music/components/LyricPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-lyric-match'
const EMBED_LRC = '[00:01.00]Embedded line\n[00:05.00]Embedded chorus'
const KUWO_LRC = '[00:01.00]Kuwo matched line'
const MIGU_LRC = '[00:01.00]Migu matched line'

const providerRegistry = vi.hoisted(() => ({
  factories: new Map<string, () => MusicProvider>(),
  requestedSources: [] as string[],
}))

vi.mock('../src/worker/music/providers/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/music/providers/account')>()
  return {
    ...actual,
    musicProviderFor: vi.fn(async (_env: Env, _userId: string, options?: { source?: MusicSourceId }) => {
      const source = options?.source ?? 'netease'
      providerRegistry.requestedSources.push(source)
      const factory = providerRegistry.factories.get(source)
      if (!factory) throw new Error(`Unmocked provider source: ${source}`)
      return factory()
    }),
  }
})

let sqlite: DatabaseSync
let env: Env
let store: MusicStore
let app: Hono<AppBindings>
let rendered: RenderedElement | null = null

function onlineTrack(provider: MusicTrack['provider'], id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider,
    providerId: id,
    kind: 'song',
    title: '月光',
    artists: [{ id: 'a1', name: 'Artist A' }],
    album: 'Album',
    albumId: 'album-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 200_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: provider,
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function providerLyric(trackKey: string, source: string, lrc: string, roma?: string): MusicLyric {
  return { trackKey, source, lrc, tlyric: '', yrc: '', ...(roma ? { roma } : {}), fetchedAt: 1 }
}

function mockProvider(
  id: MusicSourceId,
  tracks: MusicTrack[],
  lyricsById: Record<string, MusicLyric | null> = {},
): MusicProvider {
  return {
    id,
    search: vi.fn(async () => ({ tracks, total: tracks.length })),
    lyrics: vi.fn(async (providerId: string) => ({ lyric: lyricsById[providerId] ?? null })),
  } as unknown as MusicProvider
}

function registerProvider(provider: MusicProvider): void {
  providerRegistry.factories.set(provider.id, () => provider)
}

async function createLocalTrack(overrides: Partial<MusicTrackInput> = {}): Promise<MusicTrack> {
  return store.upsertTrack({
    provider: 'upload',
    providerId: 'upload-song-1',
    kind: 'song',
    title: '月光',
    artists: [{ id: 'a1', name: 'Artist A' }],
    album: 'Album',
    durationMs: 200_000,
    ...overrides,
  })
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'x-test-user': USER }
  if (body !== undefined) headers['content-type'] = 'application/json'
  return app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env)
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  localStorage.clear()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  store = new MusicStore(env.DB, USER)
  providerRegistry.factories.clear()
  providerRegistry.requestedSources.length = 0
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
  act(() => rendered?.unmount())
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  sqlite.close()
})

describe('unified high-confidence server lyric matching', () => {
  it('returns unmatched without touching stored embedded lyrics when candidates lack confidence', async () => {
    const track = await createLocalTrack()
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBED_LRC })
    registerProvider(mockProvider('netease', [
      onlineTrack('netease', 'wrong-artist', { artists: [{ id: 'x', name: 'Someone Else' }] }),
      onlineTrack('netease', 'live-version', { title: '月光 (Live)', durationMs: 260_000 }),
    ]))

    const response = await call('POST', `/api/music/library/lyrics/${track.id}/match`, {})
    expect(response.status).toBe(200)
    const body = await response.json() as { matched: boolean, lyric: unknown, reason?: string, candidates: unknown[] }
    expect(body.matched).toBe(false)
    expect(body.lyric).toBeNull()
    expect(typeof body.reason).toBe('string')
    expect(await store.getLyric(trackKey)).toMatchObject({ lrc: EMBED_LRC, source: 'embedded' })
  })

  it('client matchLyrics uses the server match endpoint instead of applying candidate index 0', async () => {
    const track = await createLocalTrack({ providerId: 'upload-client-auto' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBED_LRC })
    registerProvider(mockProvider('netease', [
      onlineTrack('netease', 'wrong-artist', { artists: [{ id: 'x', name: 'Someone Else' }] }),
    ]))

    const paths: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const url = new URL(raw.startsWith('http') ? raw : `http://localhost${raw}`)
      paths.push(`${url.pathname}:${(init?.method ?? 'GET').toUpperCase()}`)
      return app.fetch(new Request(url, init), env)
    }))

    await expect(musicApi.matchLyrics(track.id)).rejects.toMatchObject({
      code: 'music_lyric_match_low_confidence',
    })
    expect(paths).toContain(`/api/music/library/lyrics/${track.id}/match:POST`)
    expect(paths.some((entry) => entry.includes('/apply') || entry.includes('/candidates'))).toBe(false)
    expect(await store.getLyric(trackKey)).toMatchObject({ lrc: EMBED_LRC, source: 'embedded' })
  })

  it('searches multiple sources and picks the confident candidate at ranked index 1 from kuwo', async () => {
    const track = await createLocalTrack({
      providerId: 'upload-kuwo-hit',
      artists: [{ id: 'a1', name: 'Artist A' }, { id: 'a2', name: 'Artist B' }],
    })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBED_LRC, roma: 'embedded roma' })

    const wrongTop = onlineTrack('netease', 'netease-top', {
      artists: [{ id: 'x', name: 'Wrong Artist' }],
    })
    const rightSecond = onlineTrack('kuwo', 'kuwo-good-1', {
      artists: [{ id: 'a1', name: 'Artist A' }],
      album: 'Different',
      durationMs: 199_000,
    })
    registerProvider(mockProvider('netease', [wrongTop], { 'netease-top': providerLyric('netease:netease-top', 'netease', '[00:01]Wrong') }))
    const kuwoProvider = mockProvider('kuwo', [rightSecond], {
      'kuwo-good-1': providerLyric('kuwo:kuwo-good-1', 'kuwo', KUWO_LRC),
    })
    registerProvider(kuwoProvider)

    const response = await call('POST', `/api/music/library/lyrics/${track.id}/match`, {})
    expect(response.status).toBe(200)
    const body = await response.json() as {
      matched: boolean
      candidate?: { provider: string, providerId: string }
      lyric?: { lrc: string, source: string }
    }
    expect(body.matched).toBe(true)
    expect(body.candidate).toMatchObject({ provider: 'kuwo', providerId: 'kuwo-good-1' })
    expect(body.lyric).toMatchObject({ lrc: KUWO_LRC, source: 'kuwo' })
    expect(providerRegistry.requestedSources).toEqual(expect.arrayContaining(['netease', 'kuwo']))
    expect(kuwoProvider.lyrics).toHaveBeenCalledWith('kuwo-good-1')
    expect(await store.getLyric(trackKey)).toMatchObject({ lrc: KUWO_LRC, source: 'kuwo', roma: 'embedded roma' })
    expect(await store.restoreEmbeddedLyric(trackKey)).toMatchObject({ lrc: EMBED_LRC })
  })

  it('falls back to another enabled source when netease finds nothing', async () => {
    const track = await createLocalTrack({ providerId: 'upload-migu-hit' })
    registerProvider(mockProvider('netease', []))
    registerProvider(mockProvider('migu', [
      onlineTrack('migu', 'migu-1'),
    ], { 'migu-1': providerLyric('migu:migu-1', 'migu', MIGU_LRC) }))

    const response = await call('POST', `/api/music/library/lyrics/${track.id}/match`, {})
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      matched: true,
      candidate: { provider: 'migu', providerId: 'migu-1' },
    })
    expect(providerRegistry.requestedSources).toEqual(expect.arrayContaining(['netease', 'migu']))
  })

  it('rejects an otherwise high-scoring candidate whose duration differs beyond tolerance', async () => {
    const track = await createLocalTrack({ providerId: 'upload-duration-gate' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBED_LRC })
    registerProvider(mockProvider('netease', [
      onlineTrack('netease', 'far-duration', { durationMs: 215_000 }),
    ], { 'far-duration': providerLyric('netease:far-duration', 'netease', '[00:01]Wrong timing') }))

    const response = await call('POST', `/api/music/library/lyrics/${track.id}/match`, {})
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ matched: false })
    expect(await store.getLyric(trackKey)).toMatchObject({ lrc: EMBED_LRC })
  })

  it('preserves existing roma on /apply when the provider returns empty or absent roma', async () => {
    const track = await createLocalTrack({ providerId: 'upload-roma-preserve' })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await store.saveLyric({ trackKey, source: 'embedded', lrc: EMBED_LRC, roma: 'keep this roma' })
    registerProvider(mockProvider('netease', [], {
      'p1': { trackKey: 'netease:p1', source: 'netease', lrc: '[00:02.00]Applied online', tlyric: '', yrc: '', roma: '', fetchedAt: 1 },
    }))

    const response = await call('POST', `/api/music/library/lyrics/${track.id}/apply`, {
      provider: 'netease',
      providerId: 'p1',
    })
    expect(response.status).toBe(200)
    expect(await store.getLyric(trackKey)).toMatchObject({ lrc: '[00:02.00]Applied online', roma: 'keep this roma' })
  })
})

describe('lyric match dialog and one-click match UI', () => {
  it('does not fetch candidates or show a 409 error for podcast and netease tracks, and still offers manual import', async () => {
    const candidatesSpy = vi.spyOn(musicApi, 'lyricCandidates').mockRejectedValue(
      new ApiError(409, 'music_lyric_match_unsupported', 'unsupported'),
    )

    rendered = renderElement(createElement(LyricMatchDialog, {
      trackId: 'podcast-1',
      kind: 'podcast',
      provider: 'upload',
      open: true,
      onClose: () => {},
      onChanged: () => {},
    }))
    await flush()
    expect(candidatesSpy).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
    expect(document.body.textContent).toContain(musicText('music.lyrics.match.online_unsupported'))
    expect(document.body.textContent).toContain(musicText('music.lyrics.match.manual_title'))

    act(() => rendered?.unmount())
    rendered = renderElement(createElement(LyricMatchDialog, {
      trackId: 'netease-1',
      kind: 'song',
      provider: 'netease',
      open: true,
      onClose: () => {},
      onChanged: () => {},
    }))
    await flush()
    expect(candidatesSpy).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alert"]')).toBeNull()

    act(() => rendered?.unmount())
    candidatesSpy.mockResolvedValue({ items: [] })
    rendered = renderElement(createElement(LyricMatchDialog, {
      trackId: 'local-song-1',
      kind: 'song',
      provider: 'upload',
      open: true,
      onClose: () => {},
      onChanged: () => {},
    }))
    await flush()
    expect(candidatesSpy).toHaveBeenCalledTimes(1)
  })

  it('passes kind and provider from LyricPanel so a podcast match dialog never triggers 409', async () => {
    const candidatesSpy = vi.spyOn(musicApi, 'lyricCandidates').mockRejectedValue(
      new ApiError(409, 'music_lyric_match_unsupported', 'unsupported'),
    )
    const podcast = onlineTrack('netease', 'pod-episode', { id: 'podcast-panel-1', kind: 'podcast' })

    rendered = renderElement(createElement(LyricPanel, { track: podcast }))
    await flush()
    const headerButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === musicText('music.lyrics.match.title'))
    expect(headerButton).toBeDefined()
    act(() => headerButton!.click())
    await flush()

    expect(candidatesSpy).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
  })

  it('shows an explicit manual-choice notice when one-click auto match finds no confident lyric', async () => {
    const local = onlineTrack('upload', 'local-empty-1', { id: 'local-empty-1', provider: 'upload' })
    vi.spyOn(musicApi, 'lyrics').mockRejectedValue(new ApiError(404, 'music_lyrics_unavailable', 'No lyrics'))
    vi.spyOn(musicApi, 'matchLyrics').mockRejectedValue(
      new ApiError(404, 'music_lyric_match_low_confidence', 'No high-confidence match'),
    )

    rendered = renderElement(createElement(LyricPanel, { track: local }))
    await flush()
    const matchButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === musicText('music.lyrics.match'))
    expect(matchButton).toBeDefined()
    await act(async () => {
      matchButton!.click()
      await Promise.resolve()
    })
    await flush()

    const alert = rendered.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe(musicText('music.lyrics.match.no_confident_match'))
  })
})
