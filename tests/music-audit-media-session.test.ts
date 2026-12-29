import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '@shared/music/model'
import { coverUrlFor } from '../src/client/features/music/player/runtime'
import {
  bindMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPosition,
} from '../src/client/features/music/player/media-session'
import { bindPlayerEngine, disposePlayerEngineBindings } from '../src/client/features/music/player/engine-bindings'

function trackWithCover(coverKey: string, coverUrl: string): MusicTrack {
  return {
    id: 'track-ms-1',
    provider: 'netease',
    providerId: '123',
    kind: 'song',
    title: 'Song',
    artists: [],
    album: '',
    albumId: '',
    coverUrl,
    coverKey,
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 99_000,
  }
}

function fakeMediaSession() {
  return {
    metadata: null as { artwork?: Array<{ src: string; sizes?: string }> } | null,
    playbackState: 'none' as string,
    handlers: new Map<string, unknown>(),
    setActionHandler: vi.fn(function (this: { handlers: Map<string, unknown> }, action: string, handler: unknown) {
      this.handlers.set(action, handler)
    }),
    setPositionState: vi.fn(),
  }
}

let sessionMock: ReturnType<typeof fakeMediaSession>

beforeEach(() => {
  sessionMock = fakeMediaSession()
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: sessionMock })
  vi.stubGlobal('MediaMetadata', class {
    title: string
    artist: string
    album: string
    artwork: Array<{ src: string; sizes?: string }>
    constructor(input: { title: string; artist: string; album: string; artwork: Array<{ src: string; sizes?: string }> }) {
      this.title = input.title
      this.artist = input.artist
      this.album = input.album
      this.artwork = input.artwork
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: undefined })
})

describe('MediaSession artwork, position and handler lifecycle (P2-05)', () => {
  it('uses the same-origin stored cover endpoint or provider proxy instead of raw third-party URLs', () => {
    expect(coverUrlFor(trackWithCover('covers/c1.webp', 'https://p1.music.126.net/expired.jpg')))
      .toBe(`/api/music/media/cover/track-ms-1?v=${encodeURIComponent('99000')}`)

    const externalOnly = coverUrlFor(trackWithCover('', 'https://p1.music.126.net/expired.jpg'))
    expect(externalOnly.startsWith('/api/music/media/provider-cover?url=')).toBe(true)
    expect(externalOnly).not.toContain('https://p1.music.126.net')
    expect(coverUrlFor(trackWithCover('', ''))).toBe('')

    updateMediaSessionMetadata({ title: 'Song', artist: 'A', album: '', artworkUrl: externalOnly })
    expect(sessionMock.metadata?.artwork?.[0]?.src).toContain('/api/music/media/provider-cover')
    expect(sessionMock.metadata?.artwork?.[0]?.sizes).toBeUndefined()
  })

  it('clamps lock-screen position strictly below duration so Safari keeps updating progress', () => {
    updateMediaSessionPosition(180_000, 180_000, 1)
    const state = sessionMock.setPositionState.mock.calls.at(-1)?.[0] as { duration: number; position: number }
    expect(state.position).toBeLessThan(state.duration)
    expect(state.position).toBeGreaterThan(179)

    updateMediaSessionPosition(20, 20, 1)
    const tiny = sessionMock.setPositionState.mock.calls.at(-1)?.[0] as { duration: number; position: number }
    expect(tiny.position).toBeGreaterThanOrEqual(0)
    expect(tiny.position).toBeLessThan(tiny.duration)
  })

  it('unbinds bound MediaSession action handlers through the returned disposer', () => {
    const unbind = bindMediaSessionHandlers({
      play: () => {},
      pause: () => {},
      stop: () => {},
      next: () => {},
      previous: () => {},
      seek: () => {},
      seekBy: () => {},
    })
    expect(sessionMock.setActionHandler).toHaveBeenCalledWith('play', expect.any(Function))
    sessionMock.setActionHandler.mockClear()
    unbind()
    expect(sessionMock.setActionHandler).toHaveBeenCalledWith('play', null)
    expect(sessionMock.setActionHandler).toHaveBeenCalledWith('seekto', null)
  })

  it('keeps engine MediaSession bindings disposable and replaces previous bindings on rebind', () => {
    const noop = () => {}
    const deps = {
      get: () => ({ status: 'idle', queue: [], positionMs: 0, durationMs: 0, rate: 1 }),
      set: noop,
      listen: { scrobble: { update: noop, finish: noop } },
      cancelTransition: noop,
      commitTransition: async () => false,
      prepareTransition: noop,
      handleFailure: async () => false,
      hasTransitionCandidate: () => false,
      transitionSourceUrl: () => '',
      bumpGeneration: noop,
    }
    const disposeFirst = bindPlayerEngine(deps as unknown as Parameters<typeof bindPlayerEngine>[0])
    sessionMock.setActionHandler.mockClear()
    disposeFirst()
    expect(sessionMock.setActionHandler).toHaveBeenCalledWith('play', null)

    bindPlayerEngine(deps as unknown as Parameters<typeof bindPlayerEngine>[0])
    sessionMock.setActionHandler.mockClear()
    disposePlayerEngineBindings()
    expect(sessionMock.setActionHandler).toHaveBeenCalledWith('pause', null)
  })
})
