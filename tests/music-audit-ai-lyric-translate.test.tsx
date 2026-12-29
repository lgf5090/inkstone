// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { AssistantStore } from '../src/worker/assistant/store'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { musicTrackKey, type MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { LyricPanel } from '../src/client/features/music/components/LyricPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const ALICE = 'user-ai-local'
const LRC = '[00:01.00]你好世界\n[00:03.00]月光如水'
const mocks = vi.hoisted(() => ({ userId: 'user-ai-local' }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

let sqlite: DatabaseSync
let env: ReturnType<typeof testBindings>
let music: MusicStore
let assistant: AssistantStore
let rendered: RenderedElement | null = null

const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

function sse(frames: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  })
}

function modelResponse(text: string): Response {
  const frame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`
  const stream = sse([
    frame({ choices: [{ index: 0, finish_reason: null, delta: { content: text } }] }),
    frame({ choices: [{ index: 0, finish_reason: 'stop', delta: {} }] }),
  ])
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
}

function stubModelSequence(...texts: string[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn()
  for (const text of texts) fetchMock.mockResolvedValueOnce(modelResponse(text))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function configureModel(): Promise<void> {
  const provider = await assistant.createProvider({ label: 'Example', protocol: 'openai', baseUrl: 'https://api.example.com', apiKey: '' })
  const model = await assistant.createModel({ providerId: provider.id, model: 'example-model', label: 'Example one' })
  await assistant.saveSettings({ ...(await assistant.getSettings()), activeModelId: model.id })
}

function translate(trackId: string, body: unknown = { targetLang: 'en-US' }): Promise<Response> {
  return Promise.resolve(app.request(
    `/api/music/library/lyrics/${trackId}/ai-translate`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env,
  ))
}

function uiTrack(overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id: 'upload-ui-1',
    provider: 'upload',
    providerId: 'upload-ui-1',
    kind: 'song',
    title: 'Local Song',
    artists: [{ id: 'a1', name: 'Singer' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'flac',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: 'music/flac/local.flac',
    source: 'upload',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function aiTranslateButton(): HTMLButtonElement | undefined {
  return [...(rendered?.container.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find((button) => button.textContent?.trim() === musicText('music.lyrics.ai_translate'))
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite), { PUBLIC_URL: 'http://localhost' })
  mocks.userId = ALICE
  music = new MusicStore(env.DB, ALICE)
  assistant = new AssistantStore(env.DB, ALICE, env)
  await initI18n()
  localStorage.clear()
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('AI lyric translation for local and cloud tracks', () => {
  it('translates an upload track lyric stored only in the persistent layer and caches by source hash', async () => {
    const track = await music.upsertTrack({
      provider: 'upload',
      providerId: 'upload-flac-persistent',
      title: 'Upload Song',
      artists: [{ id: 'a1', name: 'Singer' }],
    })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await music.saveLyric({ trackKey, source: 'embedded', lrc: LRC })
    sqlite.prepare(`UPDATE music_track_lyric SET updated_at = ? WHERE user_id = ?`)
      .run(Date.now() - 31 * 24 * 60 * 60 * 1000, ALICE)
    const cacheCount = sqlite.prepare(`SELECT COUNT(*) AS n FROM music_lyric`).get() as { n: number }
    expect(cacheCount.n).toBe(0)

    await configureModel()
    const fetchMock = stubModelSequence('{"lines":[{"index":0,"text":"Hello world"},{"index":1,"text":"Moonlight"}]}')

    const first = await translate(track.id)
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({
      cached: false,
      lines: [{ startTime: 1_000, text: 'Hello world' }, { startTime: 3_000, text: 'Moonlight' }],
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const cachedRow = await music.getAiLyric(trackKey, 'translation', 'en-US')
    expect(cachedRow?.sourceHash).toHaveLength(64)

    const second = await translate(track.id)
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ cached: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('translates a webdav track lyric from the persistent store', async () => {
    const track = await music.upsertTrack({
      provider: 'webdav',
      providerId: 'target:Album/song.mp3',
      title: 'Cloud Song',
      artists: [{ id: 'a1', name: 'Singer' }],
    })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await music.saveLyric({ trackKey, source: 'manual', lrc: LRC })
    await configureModel()
    stubModelSequence('{"lines":[{"index":0,"text":"Hello world"},{"index":1,"text":"Moonlight"}]}')

    const response = await translate(track.id)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      cached: false,
      lines: [{ startTime: 1_000, text: 'Hello world' }, { startTime: 3_000, text: 'Moonlight' }],
    })
    expect(await music.getAiLyric(trackKey, 'translation', 'en-US')).not.toBeNull()
  })

  it('answers no-lyrics without calling the model or an online upstream for an upload track with no lyric', async () => {
    const track = await music.upsertTrack({
      provider: 'upload',
      providerId: 'upload-no-lyric',
      title: 'Silent Song',
      artists: [],
    })
    await configureModel()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = await translate(track.id)
    expect(response.status).toBe(404)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('music_lyrics_unavailable')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('re-translates and replaces the cache row when the source lyric changes its hash', async () => {
    const track = await music.upsertTrack({
      provider: 'upload',
      providerId: 'upload-source-edit',
      title: 'Editable Song',
      artists: [{ id: 'a1', name: 'Singer' }],
    })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await music.saveLyric({ trackKey, source: 'embedded', lrc: LRC })
    await configureModel()
    const fetchMock = stubModelSequence(
      '{"lines":[{"index":0,"text":"First one"},{"index":1,"text":"First two"}]}',
      '{"lines":[{"index":0,"text":"Fresh one"},{"index":1,"text":"Fresh two"}]}',
    )

    const first = await translate(track.id)
    expect(first.status).toBe(200)
    const firstHash = (await music.getAiLyric(trackKey, 'translation', 'en-US'))?.sourceHash

    await music.saveLyric({ trackKey, source: 'manual', lrc: '[00:01.00]全新的歌词\n[00:03.00]不同的句子' })
    const second = await translate(track.id)
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({
      cached: false,
      lines: [{ startTime: 1_000, text: 'Fresh one' }, { startTime: 3_000, text: 'Fresh two' }],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const secondHash = (await music.getAiLyric(trackKey, 'translation', 'en-US'))?.sourceHash
    expect(secondHash).toHaveLength(64)
    expect(secondHash).not.toBe(firstHash)
  })

  it('refuses a timed instrumental marker without calling the model', async () => {
    const track = await music.upsertTrack({
      provider: 'upload',
      providerId: 'upload-instrumental',
      title: 'Instrumental',
      artists: [],
    })
    const trackKey = musicTrackKey(track.provider, track.providerId)
    await music.saveLyric({ trackKey, source: 'embedded', lrc: '[00:00.00]纯音乐，请欣赏' })
    await configureModel()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = await translate(track.id)
    expect(response.status).toBe(404)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('music_lyrics_unavailable')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('LyricPanel AI translation entry', () => {
  it('offers AI translation for an upload track with ready timed lyrics and incomplete translation', async () => {
    vi.spyOn(musicApi, 'lyrics').mockResolvedValue({
      lrc: LRC,
      tlyric: '',
      yrc: '',
      source: 'embedded',
      fetchedAt: 1,
    })
    rendered = renderElement(createElement(LyricPanel, { track: uiTrack() }))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(aiTranslateButton()).toBeDefined()
    expect(aiTranslateButton()?.disabled).toBe(false)
  })

  it('does not offer AI translation for a pure-music marker or untimed text without timed lines', async () => {
    vi.spyOn(musicApi, 'lyrics').mockResolvedValueOnce({
      lrc: '[00:00.00]纯音乐，请欣赏',
      tlyric: '',
      yrc: '',
      source: 'embedded',
      fetchedAt: 1,
    })
    rendered = renderElement(createElement(LyricPanel, { track: uiTrack({ id: 'instr-timed' }) }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(rendered.container.textContent).toContain(musicText('music.lyrics.instrumental'))
    expect(aiTranslateButton()).toBeUndefined()

    act(() => rendered?.unmount())
    rendered = null
    vi.spyOn(musicApi, 'lyrics').mockResolvedValueOnce({
      lrc: '纯音乐',
      tlyric: '',
      yrc: '',
      source: 'embedded',
      fetchedAt: 1,
    })
    rendered = renderElement(createElement(LyricPanel, { track: uiTrack({ id: 'instr-untimed' }) }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(aiTranslateButton()).toBeUndefined()
  })
})
