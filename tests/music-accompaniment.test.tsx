// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { musicVariantRoutes } from '../src/worker/routes/music-variants'
import { MusicStore } from '../src/worker/music/store'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { AccompanimentPanel } from '../src/client/features/music/components/AccompanimentPanel'
import { useAccompanimentSession } from '../src/client/features/music/store/accompaniment-session'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import {
  applyEffectsChain,
  createEffectsChain,
  defaultEffectsSettings,
  effectsAreActive,
  sanitizeEffectsSettings,
} from '../src/client/features/music/player/effects'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'a'.repeat(26)

function track(id: string, title = `Track ${id}`): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title,
    artists: [{ id: 'a', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 200_000,
    format: 'mp3',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'upload',
    sourceQuality: '',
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
let env: Env

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music/library', musicVariantRoutes)
  return instance
}

async function api(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return await app().fetch(new Request(`http://localhost/api/music/library${path}`, init), env)
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  useAccompanimentSession.getState().clear()
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0 })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  sqlite.close()
})

describe('accompaniment versions and center-channel vocal attenuation (F-12)', () => {
  it('stores, validates and removes a per-track accompaniment binding', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const original = await store.upsertTrack(track('orig', 'Original') as never)
    const accompaniment = await store.upsertTrack(track('inst', 'Instrumental') as never)

    const initial = await api('GET', `/tracks/${original.id}/variants/instrumental`)
    expect((await initial.json() as { variant: unknown }).variant).toBeNull()

    const saved = await api('PUT', `/tracks/${original.id}/variants/instrumental`, {
      targetTrackId: accompaniment.id,
    })
    expect(saved.status).toBe(200)
    expect(await saved.json() as { variant: { targetTrackId: string; kind: string } }).toMatchObject({
      variant: { targetTrackId: accompaniment.id, kind: 'instrumental' },
    })
    const loaded = await api('GET', `/tracks/${original.id}/variants/instrumental`)
    expect((await loaded.json() as { variant: { targetTrackId: string } }).variant.targetTrackId).toBe(accompaniment.id)

    expect((await api('PUT', `/tracks/${original.id}/variants/instrumental`, { targetTrackId: original.id })).status).toBe(400)
    expect((await api('PUT', `/tracks/${original.id}/variants/instrumental`, { targetTrackId: 'missing' })).status).toBe(404)
    expect((await api('GET', `/tracks/${original.id}/variants/unsupported`)).status).toBe(400)

    const removed = await api('DELETE', `/tracks/${original.id}/variants/instrumental`)
    expect(removed.status).toBe(200)
    expect(await removed.json() as { removed: boolean }).toEqual({ removed: true })
    expect((await (await api('GET', `/tracks/${original.id}/variants/instrumental`)).json() as { variant: unknown }).variant).toBeNull()
  })

  it('switches original and accompaniment while preserving the exact playback position', async () => {
    const original = track('orig', 'Original')
    const accompaniment = track('inst', 'Instrumental')
    const sibling = track('other', 'Other')
    useMusicPlayer.setState({
      queue: { ...emptyQueue('order'), tracks: [original, sibling], index: 0 },
      status: 'paused',
      positionMs: 42_000,
      durationMs: original.durationMs,
      sourceUrl: `/api/music/media/stream/${original.id}`,
    } as never)
    await expect(useMusicPlayer.getState().switchCurrentTrack(accompaniment)).resolves.toBe(true)
    const switched = useMusicPlayer.getState()
    expect(switched.queue.tracks[0]?.id).toBe(accompaniment.id)
    expect(switched.positionMs).toBe(42_000)
    expect(switched.status).toBe('paused')
    expect(switched.queue.tracks[1]?.id).toBe(sibling.id)

    await expect(useMusicPlayer.getState().switchCurrentTrack(original)).resolves.toBe(true)
    expect(useMusicPlayer.getState().queue.tracks[0]?.id).toBe(original.id)
    expect(useMusicPlayer.getState().positionMs).toBe(42_000)
  })

  it('binds, switches and restores an accompaniment from the panel', async () => {
    const original = track('orig', 'Original')
    const accompaniment = track('inst', 'Instrumental')
    useMusicPlayer.setState({
      queue: { ...emptyQueue('order'), tracks: [original], index: 0 },
      status: 'paused',
      positionMs: 15_000,
      durationMs: original.durationMs,
    } as never)
    vi.spyOn(musicApi, 'instrumentalVariant').mockResolvedValue({ variant: null })
    vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song',
      tracks: [accompaniment],
      albums: [],
      artists: [],
      playlists: [],
      users: [],
      mvs: [],
      radios: [],
      total: 1,
      hasMore: false,
    })
    const save = vi.spyOn(musicApi, 'saveInstrumentalVariant').mockResolvedValue({
      variant: {
        trackId: original.id,
        kind: 'instrumental',
        quality: '',
        targetTrackId: accompaniment.id,
        status: 'ready',
        format: '',
        r2Key: '',
        size: null,
        error: '',
        createdAt: 1,
        updatedAt: 1,
      },
    })
    rendered = renderElement(createElement(AccompanimentPanel))
    await flush()

    const input = rendered.container.querySelector<HTMLInputElement>(
      `input[aria-label="${musicText('music.accompaniment.search_label')}"]`,
    )!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(input, 'Instrumental')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const searchButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.accompaniment.search_action'))!
    act(() => searchButton.click())
    await flush()

    const bindButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.accompaniment.bind_action'))!
    act(() => bindButton.click())
    await flush()
    expect(save).toHaveBeenCalledWith(original.id, accompaniment.id)
    expect(rendered.container.textContent).toContain(musicText('music.accompaniment.linked', {
      name: `${accompaniment.title} - Artist`,
    }))

    const switchButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.accompaniment.switch_variant'))!
    await act(async () => { switchButton.click(); await Promise.resolve() })
    await flush()
    expect(useMusicPlayer.getState().queue.tracks[0]?.id).toBe(accompaniment.id)
    expect(useMusicPlayer.getState().positionMs).toBe(15_000)
    expect(rendered.container.textContent).toContain(musicText('music.accompaniment.switch_original'))

    const backButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.accompaniment.switch_original'))!
    await act(async () => { backButton.click(); await Promise.resolve() })
    await flush()
    expect(useMusicPlayer.getState().queue.tracks[0]?.id).toBe(original.id)
    expect(useMusicPlayer.getState().positionMs).toBe(15_000)
  })

  it('routes experimental center-channel vocal attenuation through the same-origin effect chain', () => {
    const settings = sanitizeEffectsSettings({ ...defaultEffectsSettings(), enabled: true, vocalRemoval: true })
    expect(settings.vocalRemoval).toBe(true)
    expect(effectsAreActive(settings)).toBe(true)

    const makeGain = () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() })
    const context = {
      sampleRate: 48_000,
      createGain: () => makeGain(),
      createBiquadFilter: () => ({ type: '', frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }),
      createConvolver: () => ({ normalize: false, buffer: null, connect: vi.fn(), disconnect: vi.fn() }),
      createWaveShaper: () => ({ oversample: '', curve: null, connect: vi.fn(), disconnect: vi.fn() }),
      createChannelSplitter: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createChannelMerger: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createBuffer: (_channels: number, length: number) => ({ length, getChannelData: () => new Float32Array(length) }),
    }
    const chain = createEffectsChain(context as unknown as BaseAudioContext)!
    expect(chain.vocalDry).not.toBeNull()
    expect(chain.vocalWet).not.toBeNull()
    applyEffectsChain(context as unknown as BaseAudioContext, chain, { ...defaultEffectsSettings().custom }, true)
    expect(chain.vocalDry!.gain.value).toBe(0)
    expect(chain.vocalWet!.gain.value).toBe(1)
    applyEffectsChain(context as unknown as BaseAudioContext, chain, { ...defaultEffectsSettings().custom }, false)
    expect(chain.vocalDry!.gain.value).toBe(1)
    expect(chain.vocalWet!.gain.value).toBe(0)
  })
})
