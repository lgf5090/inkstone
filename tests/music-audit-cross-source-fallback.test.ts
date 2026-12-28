// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { clearStreamProbeCache } from '../src/client/features/music/player/source-resolve'
import { findCrossSourceFallback } from '../src/client/features/music/player/cross-source-fallback'

const engineMock = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  return {
    play: vi.fn(),
    preload: vi.fn(),
    clearPreload: vi.fn(),
    canUsePreloaded: vi.fn(() => false),
    remotePlaybackActive: vi.fn(() => false),
    transition: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setMuted: vi.fn(),
    setRate: vi.fn(),
    prepareEqualizer: vi.fn(),
    subscribe: vi.fn((name: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
      return () => set.delete(listener)
    }),
    emit: (name: string, payload: unknown) => {
      for (const listener of listeners.get(name) ?? []) listener(payload)
    },
    currentTimeMs: vi.fn(() => 0),
    durationMs: vi.fn(() => 0),
    hasSource: vi.fn(() => false),
  }
})

vi.mock('../src/client/store/session', () => ({
  useSession: { getState: () => ({ user: { id: 'user-1' } }) },
}))

vi.mock('../src/client/features/music/offline/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/music/offline/store')>()
  return { ...actual, getOfflinePlaybackUrl: vi.fn(async () => null), revokeOfflineUrls: vi.fn() }
})

vi.mock('../src/client/features/music/player/engine', () => {
  class MusicPlaybackError extends Error {
    readonly code: number | null
    constructor(message: string, code: number | null = null) {
      super(message)
      this.name = 'MusicPlaybackError'
      this.code = code
    }
  }
  class MusicAutoplayBlockedError extends MusicPlaybackError {
    constructor(message = 'Autoplay was refused') {
      super(message)
      this.name = 'MusicAutoplayBlockedError'
    }
  }
  class MusicUnavailableError extends MusicPlaybackError {
    constructor(message = 'No audio element') {
      super(message)
      this.name = 'MusicUnavailableError'
    }
  }
  return {
    musicAudioEngine: engineMock,
    MusicPlaybackError,
    MusicAutoplayBlockedError,
    MusicUnavailableError,
    isAutoplayBlockedError: (error: unknown) => error instanceof MusicAutoplayBlockedError,
    isAudioUnavailableError: (error: unknown) => error instanceof MusicUnavailableError,
  }
})

import { musicApi } from '../src/client/features/music/api'
import { MusicPlaybackError } from '../src/client/features/music/player/engine'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { selectCurrentTrack, useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicSettings } from '../src/client/features/music/store/settings'

const PLAYER_STORAGE_KEY = 'inkstone.music.player'

function makeTrack(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id.replace(/^[^:]+:/, ''),
    kind: 'song',
    title: 'Sunny Day',
    artists: [{ id: 'artist-1', name: 'Jay' }],
    album: 'Album',
    albumId: 'al-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 210_000,
    format: 'mp3',
    bitrate: 128_000,
    size: 4_000_000,
    sha256: '',
    r2Key: '',
    source: '',
    sourceQuality: 'exhigh',
    fee: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function persistedQueueTrackIds(): string[] {
  const raw = localStorage.getItem(PLAYER_STORAGE_KEY)
  if (!raw) return []
  const parsed = JSON.parse(raw) as { queue?: { tracks?: MusicTrack[] } }
  return parsed.queue?.tracks?.map((track) => track.id) ?? []
}

describe('P0-04 cross-source fallback guardrails and chain budget', () => {
  beforeEach(() => {
    localStorage.clear()
    clearStreamProbeCache()
    engineMock.play.mockReset()
    engineMock.play.mockResolvedValue(undefined)
    engineMock.preload.mockReset()
    engineMock.clearPreload.mockReset()
    engineMock.canUsePreloaded.mockReset().mockReturnValue(false)
    engineMock.remotePlaybackActive.mockReset().mockReturnValue(false)
    engineMock.transition.mockReset()
    engineMock.pause.mockReset()
    engineMock.stop.mockReset()
    engineMock.seek.mockReset()
    engineMock.setVolume.mockReset()
    engineMock.setMuted.mockReset()
    engineMock.setRate.mockReset()
    useMusicSettings.getState().resetLocal()
    useMusicSettings.getState().setLocal({ transitionMode: 'off' })
    useMusicPlayer.setState({
      queue: emptyQueue('order'),
      status: 'idle',
      positionMs: 0,
      durationMs: 0,
      volume: 0.8,
      muted: false,
      rate: 1,
      error: null,
      errorDetail: null,
      consecutiveFailures: 0,
      awaitingGesture: false,
      sourceUrl: '',
      radio: null,
    })
  })

  afterEach(() => {
    useMusicPlayer.getState().setQueue([])
    useMusicPlayer.setState({ status: 'idle', radio: null })
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('never auto-falls back a local upload timeout (code null) or rewrites its queue slot', async () => {
    const localFlac = makeTrack('upload:flac-1', {
      provider: 'upload',
      providerId: 'flac-1',
      format: 'flac',
      r2Key: 'music/uploads/flac-1.flac',
      durationMs: 260_000,
    })
    const onlineCandidate = makeTrack('netease:alt-1', { durationMs: 260_000 })
    const searchSpy = vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song', tracks: [onlineCandidate], total: 1, page: 1, pageSize: 10, hasMore: false,
    } as never)
    engineMock.play.mockRejectedValue(new MusicPlaybackError('The audio source did not become playable in time', null))

    const played = await useMusicPlayer.getState().playTrack(localFlac, { autoplay: true })

    expect(played).toBe(false)
    expect(searchSpy).not.toHaveBeenCalled()
    expect(useMusicPlayer.getState().queue.tracks.map((track) => track.id)).toEqual(['upload:flac-1'])
    expect(selectCurrentTrack(useMusicPlayer.getState())?.id).toBe('upload:flac-1')
    expect(persistedQueueTrackIds()).toEqual(['upload:flac-1'])
  })

  it('never auto-falls back webdav/alist reference tracks even with r2Key null', async () => {
    for (const provider of ['webdav', 'alist'] as const) {
      engineMock.play.mockClear()
      const remoteLocal = makeTrack(`${provider}:ref-1`, { provider, providerId: 'ref-1', r2Key: null })
      const searchSpy = vi.spyOn(musicApi, 'search').mockResolvedValue({
        type: 'song', tracks: [makeTrack('qq:other-1')], total: 1, page: 1, pageSize: 10, hasMore: false,
      } as never)
      engineMock.play.mockRejectedValue(new MusicPlaybackError('source forbidden', 5))

      await useMusicPlayer.getState().playTrack(remoteLocal, { autoplay: true })

      expect(searchSpy).not.toHaveBeenCalled()
      expect(selectCurrentTrack(useMusicPlayer.getState())?.id).toBe(`${provider}:ref-1`)
      searchSpy.mockRestore()
    }
  })

  it('keeps the persisted queue on the original track while playing a session fallback with fallbackOfId', async () => {
    const origin = makeTrack('netease:orig-1', { durationMs: 210_000 })
    const fallback = makeTrack('qq:alt-1', { provider: 'qq', providerId: 'alt-1', durationMs: 210_000 })
    vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song', tracks: [fallback], total: 1, page: 1, pageSize: 10, hasMore: false,
    } as never)
    vi.spyOn(musicApi, 'mediaProbe').mockResolvedValue(new Response(null, { status: 200, headers: { 'x-music-free-trial': '0' } }))
    engineMock.play.mockImplementation(async (request: { url: string }) => {
      if (request.url.includes('netease')) throw new MusicPlaybackError('origin stream forbidden', 5)
    })

    useMusicPlayer.getState().setQueue([origin], { autoplay: false })
    const played = await useMusicPlayer.getState().playTrack(origin, { autoplay: true })

    expect(played).toBe(true)
    expect(useMusicPlayer.getState().status).toBe('playing')
    const sessionCurrent = selectCurrentTrack(useMusicPlayer.getState())
    expect(sessionCurrent?.id).toBe('qq:alt-1')
    expect(sessionCurrent?.fallbackOfId).toBe(origin.id)
    expect(useMusicPlayer.getState().fallbackOriginal?.id).toBe(origin.id)
    expect(persistedQueueTrackIds()).toEqual([origin.id])

    // Original stream has recovered by the time the listener asks to switch back to it.
    engineMock.play.mockResolvedValue(undefined)
    const restored = await useMusicPlayer.getState().restoreOriginalTrack()
    expect(restored).toBe(true)
    expect(selectCurrentTrack(useMusicPlayer.getState())?.id).toBe(origin.id)
    expect(useMusicPlayer.getState().fallbackOriginal).toBeNull()
    expect(persistedQueueTrackIds()).toEqual([origin.id])
  })

  it('stops the A->B->C->A chain within 3 cross-source attempts in terminal error without resetting failures', async () => {
    const origin = makeTrack('netease:A', { durationMs: 210_000 })
    const b = makeTrack('qq:B', { provider: 'qq', providerId: 'B', durationMs: 210_000 })
    const c = makeTrack('kugou:C', { provider: 'kugou', providerId: 'C', durationMs: 210_000 })
    const searchSpy = vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song', tracks: [origin, b, c], total: 3, page: 1, pageSize: 10, hasMore: false,
    } as never)
    vi.spyOn(musicApi, 'mediaProbe').mockResolvedValue(new Response(null, { status: 200, headers: { 'x-music-free-trial': '0' } }))

    const failureHistory: number[] = []
    let injectedFailureCount = false
    const unsubscribe = useMusicPlayer.subscribe((state, previous) => {
      if (state.consecutiveFailures !== previous.consecutiveFailures) failureHistory.push(state.consecutiveFailures)
    })
    engineMock.play.mockImplementation(async (request: { url: string }) => {
      if (request.url.includes('qq') && !injectedFailureCount) {
        injectedFailureCount = true
        useMusicPlayer.setState({ consecutiveFailures: 3 })
      }
      throw new MusicPlaybackError('candidate unplayable', 5)
    })

    try {
      const played = await useMusicPlayer.getState().playTrack(origin, { autoplay: true })
      expect(played).toBe(false)
    } finally {
      unsubscribe()
    }

    expect(searchSpy.mock.calls.length).toBeLessThanOrEqual(3)
    // 1 initial A play (+ up to 1 refresh per track only for codes null/2/4, here code 5 has none) + <=3 fallback plays.
    expect(engineMock.play.mock.calls.length).toBeLessThanOrEqual(4)
    expect(useMusicPlayer.getState().status).toBe('error')
    expect(useMusicPlayer.getState().consecutiveFailures).toBeGreaterThanOrEqual(3)
    // Once consecutiveFailures reached 3, no fallback path may have reset it back to 0.
    const reachedNonZero = failureHistory.findIndex((value) => value >= 3)
    expect(reachedNonZero).toBeGreaterThanOrEqual(0)
    expect(failureHistory.slice(reachedNonZero)).not.toContain(0)
    expect(persistedQueueTrackIds()).toEqual([origin.id])
  })

  it('rejects preview/freeTrial flags and duration differences above 5s (and unknown candidate duration)', async () => {
    const origin = makeTrack('netease:orig-dur', { durationMs: 210_000 })
    const previewCandidate = makeTrack('qq:preview', {
      provider: 'qq', providerId: 'preview', preview: true,
    } as Partial<MusicTrack>)
    const freeTrialCandidate = makeTrack('kuwo:free', {
      provider: 'kuwo', providerId: 'free', freeTrial: true,
    } as Partial<MusicTrack>)
    const longCandidate = makeTrack('migu:long', { provider: 'migu', providerId: 'long', durationMs: 216_000 })
    const unknownDuration = makeTrack('kugou:unknown', { provider: 'kugou', providerId: 'unknown', durationMs: 0 })
    const acceptable = makeTrack('bilibili:good', { provider: 'bilibili', providerId: 'good', durationMs: 214_000 })

    vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song',
      tracks: [previewCandidate, freeTrialCandidate, longCandidate, unknownDuration, acceptable],
      total: 5,
      page: 1,
      pageSize: 10,
      hasMore: false,
    } as never)

    const found = await findCrossSourceFallback(origin, new Set())
    expect(found?.id).toBe('bilibili:good')

    vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song',
      tracks: [longCandidate],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    } as never)
    expect(await findCrossSourceFallback(origin, new Set())).toBeNull()
  })
})
