// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { clearStreamProbeCache } from '../src/client/features/music/player/source-resolve'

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
const toastMock = vi.hoisted(() => vi.fn())
const offlineMock = vi.hoisted(() => ({ get: vi.fn(async () => null as string | null) }))

vi.mock('../src/client/store/session', () => ({
  useSession: { getState: () => ({ user: { id: 'user-1' } }) },
}))

vi.mock('../src/client/features/music/offline/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/music/offline/store')>()
  return { ...actual, getOfflinePlaybackUrl: offlineMock.get, revokeOfflineUrls: vi.fn() }
})

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: toastMock }) },
}))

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
import { MusicAutoplayBlockedError } from '../src/client/features/music/player/engine'
import { emptyQueue, MAX_CONSECUTIVE_FAILURES } from '../src/client/features/music/player/queue'
import {
  MUSIC_PLAYER_ERROR_KEYS,
  MUSIC_RADIO_ERROR_KEYS,
  useMusicPlayer,
} from '../src/client/features/music/store/player'
import { subscribeMusicPlayerNotices, type MusicPlayerNotice } from '../src/client/features/music/player/notices'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import { MUSIC_LIBRARY_ERROR_KEYS, useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicUi } from '../src/client/features/music/store/ui'
import { musicPathFor, parseMusicAddress } from '../src/client/features/music/music-address'
import { MUSIC_SEEK_STEP_MS, musicHotkeys } from '../src/client/features/music/shortcuts'

function track(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }],
    album: 'Album',
    albumId: 'album',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: 'exhigh',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

const tracks = [track('a'), track('b'), track('c')]
const settingsStorageKey = 'inkstone.music.settings'
const playerStorageKey = 'inkstone.music.player'
const searchStorageKey = 'inkstone.music.searchHistory'

function resetPlayer(): void {
  useMusicPlayer.setState({
    queue: emptyQueue('order'),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    volume: 1,
    muted: false,
    rate: 1,
    error: null,
    errorDetail: null,
    consecutiveFailures: 0,
    awaitingGesture: false,
    sourceUrl: '',
  })
}

function ok(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

function failed(status: number, text: string): Response {
  return {
    ok: false,
    status,
    statusText: 'Server Error',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({}),
    text: async () => text,
  } as Response
}

beforeEach(() => {
  localStorage.clear()
  clearStreamProbeCache()
  vi.unstubAllGlobals()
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
  toastMock.mockReset()
  offlineMock.get.mockReset().mockResolvedValue(null)
  useMusicSettings.getState().resetLocal()
  resetPlayer()
  useMusicLibrary.getState().reset()
  useMusicUi.setState({
    page: { kind: 'home' },
    queueOpen: false,
    lyricsOpen: false,
    searchHistory: [],
    quality: 'exhigh',
  })
})

afterEach(() => {
  useMusicPlayer.getState().setQueue([])
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('music player store', () => {
  it('sets a queue and plays the chosen track through the streaming route', async () => {
    const selected = useMusicPlayer.getState().setQueue(tracks)
    expect(selected?.id).toBe('a')
    expect(useMusicPlayer.getState().queue.tracks.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(useMusicPlayer.getState().status).toBe('paused')

    const played = await useMusicPlayer.getState().playTrack(tracks[1]!)
    expect(played).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(1)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(engineMock.play).toHaveBeenCalledTimes(1)
    expect(engineMock.play.mock.calls[0]?.[0]).toMatchObject({
      url: '/api/music/media/stream/b',
      autoplay: true,
      volume: 1,
      muted: false,
      rate: 1,
    })
    expect(engineMock.preload).toHaveBeenCalledWith(expect.objectContaining({
      url: '/api/music/media/stream/c',
      autoplay: false,
    }))
  })

  it('starts an explicit resume at the requested offset even when autoplay is disabled', async () => {
    const previousAutoPlay = useMusicSettings.getState().server.autoPlay
    useMusicSettings.setState((state) => ({ server: { ...state.server, autoPlay: false } }))
    try {
      const resume = track('resume', { provider: 'upload', source: 'upload', updatedAt: 1 })
      await expect(useMusicPlayer.getState().playTrack(resume, { autoplay: true, startAtMs: 42_000 })).resolves.toBe(true)
      expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({
        url: '/api/music/media/stream/resume',
        autoplay: true,
        startAtMs: 42_000,
      })
      expect(useMusicPlayer.getState().status).toBe('playing')
      expect(useMusicPlayer.getState().positionMs).toBe(42_000)
      expect(JSON.parse(localStorage.getItem(playerStorageKey) ?? '{}').positionMs).toBe(42_000)
      await useMusicPlayer.getState().playTrack(resume, { autoplay: true, startAtMs: 999_999 })
      expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({ startAtMs: 180_000 })
      expect(useMusicPlayer.getState().positionMs).toBe(180_000)
    } finally {
      useMusicSettings.setState((state) => ({ server: { ...state.server, autoPlay: previousAutoPlay } }))
    }
  })

  it('hands off to a ready next track before the current track ends', async () => {
    const first = track('gapless-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('gapless-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const history = vi.spyOn(useMusicLibrary.getState(), 'recordHistory').mockResolvedValue(undefined)
    engineMock.canUsePreloaded.mockReturnValue(true)
    engineMock.transition.mockImplementation(async (_request: unknown, commit: () => boolean) => { commit() })
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    await vi.waitFor(() => expect(engineMock.preload).toHaveBeenCalledWith(expect.objectContaining({ url: '/api/music/media/stream/gapless-b' })))
    await Promise.resolve()
    await Promise.resolve()
    for (let position = 500; position <= 30_500; position += 500) {
      engineMock.emit('timeupdate', { positionMs: position, durationMs: 180_000, bufferedFraction: 0.5 })
    }
    useMusicPlayer.setState({ positionMs: 179_600, durationMs: 180_000 })
    engineMock.emit('timeupdate', { positionMs: 179_600, durationMs: 180_000, bufferedFraction: 1 })

    await vi.waitFor(() => expect(useMusicPlayer.getState().queue.index).toBe(1))
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(engineMock.transition).toHaveBeenCalledOnce()
    expect(history).toHaveBeenCalledWith(expect.objectContaining({ track: first, completed: true }))
  })

  it('starts a crossfade inside the configured window without marking the overlapped tail complete', async () => {
    const first = track('fade-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('fade-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const history = vi.spyOn(useMusicLibrary.getState(), 'recordHistory').mockResolvedValue(undefined)
    useMusicSettings.getState().setLocal({ transitionMode: 'crossfade', crossfadeSeconds: 2 })
    engineMock.canUsePreloaded.mockReturnValue(true)
    engineMock.transition.mockImplementation(async (_request: unknown, commit: () => boolean) => { commit() })
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    await vi.waitFor(() => expect(engineMock.preload).toHaveBeenCalled())
    await Promise.resolve()
    await Promise.resolve()
    for (let position = 500; position <= 30_500; position += 500) {
      engineMock.emit('timeupdate', { positionMs: position, durationMs: 180_000, bufferedFraction: 0.5 })
    }
    useMusicPlayer.setState({ positionMs: 178_500, durationMs: 180_000 })
    engineMock.emit('timeupdate', { positionMs: 178_500, durationMs: 180_000, bufferedFraction: 1 })

    await vi.waitFor(() => expect(useMusicPlayer.getState().queue.index).toBe(1))
    expect(engineMock.transition.mock.calls[0]?.[2]).toBe(1_500)
    expect(history).toHaveBeenCalledWith(expect.objectContaining({ track: first, completed: false }))
  })

  it('does not preload a next track when transitions are off', async () => {
    const first = track('off-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('off-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    useMusicSettings.getState().setLocal({ transitionMode: 'off' })
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    await Promise.resolve()
    expect(engineMock.preload).not.toHaveBeenCalled()
  })

  it('cancels a prepared handoff when playback is paused', async () => {
    const first = track('cancel-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('cancel-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    engineMock.canUsePreloaded.mockReturnValue(true)
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    await vi.waitFor(() => expect(engineMock.preload).toHaveBeenCalled())
    useMusicPlayer.getState().pause()
    engineMock.emit('timeupdate', { positionMs: 179_600, durationMs: 180_000, bufferedFraction: 1 })
    await Promise.resolve()
    expect(engineMock.transition).not.toHaveBeenCalled()
    expect(engineMock.clearPreload).toHaveBeenCalled()
  })

  it('does not prepare a local handoff while remote playback is active', async () => {
    const first = track('remote-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('remote-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    engineMock.remotePlaybackActive.mockReturnValue(true)
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    await Promise.resolve()
    expect(engineMock.preload).not.toHaveBeenCalled()
    expect(engineMock.clearPreload).toHaveBeenCalled()
  })

  it('resumes next-track preparation after remote playback disconnects', async () => {
    const first = track('remote-resume-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('remote-resume-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    engineMock.remotePlaybackActive.mockReturnValue(true)
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    await Promise.resolve()
    expect(engineMock.preload).not.toHaveBeenCalled()

    engineMock.remotePlaybackActive.mockReturnValue(false)
    engineMock.emit('remoteplaybackchange', 'disconnected')
    await vi.waitFor(() => expect(engineMock.preload).toHaveBeenCalledWith(expect.objectContaining({ autoplay: false })))
  })

  it('keeps the remote media element when advancing to the next track', async () => {
    const first = track('remote-next-a', { provider: 'upload', source: 'upload', updatedAt: 1 })
    const second = track('remote-next-b', { provider: 'upload', source: 'upload', updatedAt: 1 })
    engineMock.remotePlaybackActive.mockReturnValue(true)
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))

    await useMusicPlayer.getState().next()
    expect(engineMock.stop).toHaveBeenLastCalledWith(true, true)
    expect(useMusicPlayer.getState().queue.index).toBe(1)
  })

  it('prefers an offline object URL and skips network metadata preparation', async () => {
    const offline = track('offline', { provider: 'upload', source: 'upload', updatedAt: 1 })
    offlineMock.get.mockResolvedValue('blob:https://inkstone.test/offline-track')
    const upsert = vi.spyOn(musicApi, 'upsertTracks').mockResolvedValue({ tracks: [offline] })
    const probe = vi.spyOn(musicApi, 'mediaProbe')

    await expect(useMusicPlayer.getState().playTrack(offline)).resolves.toBe(true)
    expect(offlineMock.get).toHaveBeenCalledWith('user-1', offline.id)
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({ url: 'blob:https://inkstone.test/offline-track' })
    expect(upsert).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })

  it('uses embedded ReplayGain for local normalization without a network probe', async () => {
    const local = track('loud-local', {
      provider: 'upload', source: 'upload', updatedAt: 1, gainDb: -6, peak: 0.9, loudnessSource: 'replaygain',
    })
    useMusicSettings.getState().setLocal({ normalize: true })
    const probe = vi.spyOn(musicApi, 'mediaProbe')

    await expect(useMusicPlayer.getState().playTrack(local)).resolves.toBe(true)
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({
      normalizationGain: Math.pow(10, -6 / 20),
    })
    expect(probe).not.toHaveBeenCalled()
  })

  it('fails explicitly when a missing offline track is played without a network', async () => {
    const offline = track('missing', { provider: 'upload', source: 'upload', updatedAt: 1 })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const probe = vi.spyOn(musicApi, 'mediaProbe')

    await expect(useMusicPlayer.getState().playTrack(offline)).resolves.toBe(false)
    expect(useMusicPlayer.getState().status).toBe('error')
    expect(useMusicPlayer.getState().error).toBe(MUSIC_PLAYER_ERROR_KEYS.playback)
    expect(probe).not.toHaveBeenCalled()
  })

  it('keeps Web Audio off when the stream HEAD leaves this origin, and on when it stays', async () => {
    useMusicSettings.getState().setLocal({ normalize: true })
    const cacheHeaders = new Headers({ 'x-music-quality': 'exhigh', 'x-music-gain': '-6', 'x-music-peak': '0.9' })
    const responses = [
      { ok: true, status: 200, url: 'https://music.126.net/redirected.mp3', headers: cacheHeaders },
      { ok: true, status: 200, url: `${window.location.origin}/api/music/media/stream/a`, headers: cacheHeaders },
    ]
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') return responses.shift() as Response
      return ok({ ok: true })
    }))
    const selected = track('a', { updatedAt: 1 })

    await useMusicPlayer.getState().playTrack(selected)
    expect(engineMock.prepareEqualizer).toHaveBeenCalled()
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({
      equalizer: true,
      graphAllowed: false,
    })

    await useMusicPlayer.getState().playTrack(selected)
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({
      equalizer: true,
      graphAllowed: true,
    })
  })

  it('walks the queue, stops at its end and loops when the mode says so', async () => {    useMusicPlayer.getState().setQueue(tracks)
    await useMusicPlayer.getState().playTrack(tracks[0]!)

    expect(await useMusicPlayer.getState().next()).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(1)

    expect(await useMusicPlayer.getState().next()).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(2)

    // A press at the end of an order queue keeps the current track playing.
    expect(await useMusicPlayer.getState().next()).toBe(false)
    expect(useMusicPlayer.getState().status).toBe('playing')

    // A natural end stops instead, which is what the ended handler passes.
    expect(await useMusicPlayer.getState().next('ended')).toBe(false)
    expect(useMusicPlayer.getState().status).toBe('ended')

    useMusicPlayer.getState().setMode('repeat')
    expect(await useMusicPlayer.getState().next('ended')).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(0)
  })

  it('repeats one track on a natural end but moves on when the reader presses next', async () => {
    useMusicPlayer.getState().setQueue(tracks)
    await useMusicPlayer.getState().playTrack(tracks[0]!)
    useMusicPlayer.getState().setMode('repeatOne')

    expect(await useMusicPlayer.getState().next('ended')).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(0)
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({
      url: '/api/music/media/stream/a',
      startAtMs: 0,
    })

    expect(await useMusicPlayer.getState().next()).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(1)
  })

  it('steps back, and restarts the current track when the position is past the threshold', async () => {
    useMusicPlayer.getState().setQueue(tracks)
    await useMusicPlayer.getState().playTrack(tracks[1]!)

    expect(await useMusicPlayer.getState().prev()).toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(0)

    useMusicPlayer.setState({ positionMs: 5_000 })
    const calls = engineMock.play.mock.calls.length
    expect(await useMusicPlayer.getState().prev()).toBe(true)
    expect(engineMock.seek).toHaveBeenCalledWith(0)
    expect(engineMock.play).toHaveBeenCalledTimes(calls)
  })

  it('inserts after the current track and moves rather than duplicates an existing one', () => {
    useMusicPlayer.getState().setQueue(tracks)
    useMusicPlayer.getState().addNext(track('x'))
    expect(useMusicPlayer.getState().queue.tracks.map((entry) => entry.id)).toEqual(['a', 'x', 'b', 'c'])

    useMusicPlayer.getState().addNext(tracks[2]!)
    expect(useMusicPlayer.getState().queue.tracks.map((entry) => entry.id)).toEqual(['a', 'c', 'x', 'b'])
  })

  it('removes the current track and leaves the queue on the next one', async () => {
    useMusicPlayer.getState().setQueue(tracks)
    await useMusicPlayer.getState().playTrack(tracks[1]!)

    expect(await useMusicPlayer.getState().removeFromQueue('b')).toBe(true)
    expect(useMusicPlayer.getState().queue.tracks.map((entry) => entry.id)).toEqual(['a', 'c'])
    expect(useMusicPlayer.getState().queue.index).toBe(1)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({ url: '/api/music/media/stream/c' })

    expect(await useMusicPlayer.getState().removeFromQueue('c')).toBe(true)
    expect(await useMusicPlayer.getState().removeFromQueue('a')).toBe(false)
    expect(useMusicPlayer.getState().queue.tracks).toEqual([])
    expect(useMusicPlayer.getState().status).toBe('idle')
    expect(engineMock.stop).toHaveBeenCalled()
  })

  it('removes several queued tracks at once and keeps the rest playing', async () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => track(id))
    useMusicPlayer.getState().setQueue(many)
    await useMusicPlayer.getState().playTrack(many[2]!)
    expect(useMusicPlayer.getState().status).toBe('playing')

    expect(await useMusicPlayer.getState().removeTracksByIds(['b', 'c', 'e'])).toBe(3)
    expect(useMusicPlayer.getState().queue.tracks.map((entry) => entry.id)).toEqual(['a', 'd', 'f'])
    expect(useMusicPlayer.getState().queue.index).toBe(1)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(engineMock.play.mock.calls.at(-1)?.[0]).toMatchObject({ url: '/api/music/media/stream/d' })

    const calls = engineMock.play.mock.calls.length
    expect(await useMusicPlayer.getState().removeTracksByIds(['f'])).toBe(1)
    expect(useMusicPlayer.getState().queue.index).toBe(1)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(engineMock.play).toHaveBeenCalledTimes(calls)

    expect(await useMusicPlayer.getState().removeTracksByIds(['a', 'd'], { keepCurrentIfPlaying: true })).toBe(1)
    expect(useMusicPlayer.getState().queue.tracks.map((entry) => entry.id)).toEqual(['d'])

    expect(await useMusicPlayer.getState().removeTracksByIds(['d'])).toBe(1)
    expect(useMusicPlayer.getState().queue.tracks).toEqual([])
    expect(useMusicPlayer.getState().status).toBe('idle')
    expect(engineMock.stop).toHaveBeenCalled()
  })

  it('replaces a queue row after an imported track gains its metadata', async () => {
    const imported = track('s', {
      provider: 'webdav',
      providerId: 'target:song.mp3',
      durationMs: 0,
      updatedAt: 10,
    })
    useMusicPlayer.getState().setQueue([imported])
    await useMusicPlayer.getState().playTrack(imported)
    expect(useMusicPlayer.getState().durationMs).toBe(0)

    const read = {
      ...imported,
      durationMs: 214_000,
      coverKey: 'music/covers/owner/s.png',
      updatedAt: 11,
    }
    useMusicPlayer.getState().updateTrackSnapshot(read)

    expect(useMusicPlayer.getState().queue.tracks[0]).toEqual(read)
    expect(useMusicPlayer.getState().durationMs).toBe(214_000)
    // A snapshot for a row this queue no longer holds is a no-op.
    useMusicPlayer.getState().updateTrackSnapshot({ ...read, id: 'missing', updatedAt: 12 })
    expect(useMusicPlayer.getState().queue.tracks).toHaveLength(1)
  })

  it('stops after the fifth consecutive load failure instead of skipping forever', async () => {
    const many = Array.from({ length: 10 }, (_, index) => track(`t${index}`))
    useMusicPlayer.getState().setQueue(many)
    engineMock.play.mockRejectedValue(new Error('stream unavailable'))

    const played = await useMusicPlayer.getState().playTrack(many[0]!)

    expect(played).toBe(false)
    expect(engineMock.play).toHaveBeenCalledTimes(MAX_CONSECUTIVE_FAILURES * 2)
    expect(useMusicPlayer.getState().consecutiveFailures).toBe(MAX_CONSECUTIVE_FAILURES)
    expect(useMusicPlayer.getState().queue.index).toBe(MAX_CONSECUTIVE_FAILURES - 1)
    expect(useMusicPlayer.getState().status).toBe('error')
    expect(useMusicPlayer.getState().error).toBe(MUSIC_PLAYER_ERROR_KEYS.playback)
  })

  it('keeps a refused autoplay paused until a gesture instead of counting it as a bad track', async () => {
    useMusicPlayer.getState().setQueue(tracks)
    engineMock.play.mockRejectedValueOnce(new MusicAutoplayBlockedError())

    expect(await useMusicPlayer.getState().playTrack(tracks[0]!)).toBe(false)
    expect(useMusicPlayer.getState().status).toBe('paused')
    expect(useMusicPlayer.getState().awaitingGesture).toBe(true)
    expect(useMusicPlayer.getState().consecutiveFailures).toBe(0)
    expect(useMusicPlayer.getState().error).toBe(MUSIC_PLAYER_ERROR_KEYS.autoplay)

    engineMock.play.mockResolvedValueOnce(undefined)
    expect(await useMusicPlayer.getState().toggle()).toBe(true)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(useMusicPlayer.getState().awaitingGesture).toBe(false)
  })

  it('continues to audio playback when the bounded HEAD probe fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') throw new DOMException('probe timed out', 'TimeoutError')
      return ok({ ok: true })
    }))
    try {
      await expect(useMusicPlayer.getState().playTrack(track('a', { updatedAt: 1 }))).resolves.toBe(true)
      expect(timeout).toHaveBeenCalledWith(1_500)
      expect(engineMock.play).toHaveBeenCalledWith(expect.objectContaining({ url: '/api/music/media/stream/a', autoplay: true }))
      expect(warn).toHaveBeenCalled()
    } finally {
      timeout.mockRestore()
      warn.mockRestore()
    }
  })

  it('publishes reader notices for the display layer without calling UI toast', async () => {
    const notices: MusicPlayerNotice[] = []
    const unsubscribe = subscribeMusicPlayerNotices((notice) => notices.push(notice))
    try {
      expect(await useMusicPlayer.getState().startRadio('FM', 'heart')).toBe(false)
      expect(notices).toEqual([{ key: MUSIC_RADIO_ERROR_KEYS.needTrack, tone: 'warning' }])

      vi.stubGlobal('fetch', vi.fn(async () => failed(500, 'radio unavailable')))
      expect(await useMusicPlayer.getState().startRadio('FM', 'DEFAULT')).toBe(false)
      expect(notices[1]).toEqual({
        key: MUSIC_RADIO_ERROR_KEYS.start,
        tone: 'danger',
        description: expect.any(String),
      })
      expect(useMusicPlayer.getState().radioLoading).toBe(false)

      vi.stubGlobal('fetch', vi.fn(async () => ok({ tracks: [] })))
      expect(await useMusicPlayer.getState().startRadio('FM', 'DEFAULT')).toBe(false)
      expect(notices[2]).toEqual({ key: MUSIC_RADIO_ERROR_KEYS.empty, tone: 'warning' })
      expect(useMusicPlayer.getState().radioLoading).toBe(false)
      expect(toastMock).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }

    expect(await useMusicPlayer.getState().startRadio('FM', 'heart')).toBe(false)
    expect(notices).toHaveLength(3)
  })

  it('logs a broken notice listener and still notifies the remaining display layers', async () => {
    const failure = new Error('display failed')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const listener = vi.fn()
    const unsubscribeBroken = subscribeMusicPlayerNotices(() => { throw failure })
    const unsubscribe = subscribeMusicPlayerNotices(listener)
    try {
      expect(await useMusicPlayer.getState().startRadio('FM', 'heart')).toBe(false)
      expect(listener).toHaveBeenCalledWith({ key: MUSIC_RADIO_ERROR_KEYS.needTrack, tone: 'warning' })
      expect(consoleError).toHaveBeenCalledWith('[inkstone] Music player notice listener failed', failure)
    } finally {
      unsubscribeBroken()
      unsubscribe()
      consoleError.mockRestore()
    }
  })

  it('persists a bounded window around the current track for a huge queue', () => {
    const many = Array.from({ length: 600 }, (_, index) => track(`q${index}`))
    useMusicPlayer.getState().setQueue(many, { startIndex: 599 })
    const snapshot = JSON.parse(localStorage.getItem(playerStorageKey) ?? '{}') as {
      queue: { tracks: Array<{ id: string }>; index: number }
    }
    expect(snapshot.queue.tracks).toHaveLength(500)
    expect(snapshot.queue.index).toBe(499)
    expect(snapshot.queue.tracks.at(-1)?.id).toBe('q599')
    useMusicPlayer.setState({ queue: { tracks: [], index: 0, mode: 'order', original: null } })
    expect(useMusicPlayer.getState().restore()).toBe(true)
    expect(useMusicPlayer.getState().queue.tracks.at(-1)?.id).toBe('q599')
  })

  it('restores a persisted queue paused, without pretending it is playing', () => {
    const snapshot = {
      version: 1,
      queue: {
        tracks: [tracks[0], tracks[1]],
        index: 1,
        mode: 'repeat',
        original: null,
      },
      positionMs: 5_000,
    }
    localStorage.setItem(playerStorageKey, JSON.stringify(snapshot))

    expect(useMusicPlayer.getState().restore()).toBe(true)
    const state = useMusicPlayer.getState()
    expect(state.queue.tracks.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(state.queue.index).toBe(1)
    expect(state.queue.mode).toBe('repeat')
    expect(state.status).toBe('paused')
    expect(state.awaitingGesture).toBe(true)
    expect(state.positionMs).toBe(5_000)
    expect(engineMock.play).not.toHaveBeenCalled()
    expect(useMusicSettings.getState().local.mode).toBe('repeat')
  })

  it('sanitizes a corrupted persisted snapshot instead of trusting its shape', () => {
    localStorage.setItem(playerStorageKey, JSON.stringify({
      version: 1,
      queue: {
        tracks: [tracks[0], null, 7, { id: '' }, { id: 'x' }],
        index: 99,
        mode: 'sideways',
        original: 'nope',
      },
      positionMs: 3_000,
    }))

    expect(useMusicPlayer.getState().restore()).toBe(true)
    const state = useMusicPlayer.getState()
    expect(state.queue.tracks.map((entry) => entry.id)).toEqual(['a'])
    expect(state.queue.index).toBe(0)
    expect(state.queue.mode).toBe(useMusicSettings.getState().local.mode)
    expect(state.queue.original).toBeNull()
    expect(state.positionMs).toBe(3_000)
  })

  it('drops a persisted snapshot whose queue holds no readable track', () => {
    localStorage.setItem(playerStorageKey, JSON.stringify({
      version: 1,
      queue: { tracks: [null, 'junk'], index: 4, mode: 'shuffle' },
      positionMs: -50,
    }))

    expect(useMusicPlayer.getState().restore()).toBe(false)
    expect(useMusicPlayer.getState().queue.tracks).toEqual([])
    expect(useMusicPlayer.getState().positionMs).toBe(0)
  })
})

describe('music settings store', () => {
  it('persists player preferences and delegates them to the engine', () => {
    useMusicPlayer.getState().setVolume(0.35)
    expect(useMusicSettings.getState().local.volume).toBe(0.35)
    expect(engineMock.setVolume).toHaveBeenLastCalledWith(0.35)

    useMusicPlayer.getState().setRate(2.5)
    expect(useMusicSettings.getState().local.rate).toBe(2.5)
    expect(engineMock.setRate).toHaveBeenLastCalledWith(2.5)

    useMusicPlayer.getState().toggleMute()
    expect(useMusicSettings.getState().local.muted).toBe(true)
    expect(engineMock.setMuted).toHaveBeenLastCalledWith(true)

    useMusicPlayer.getState().setVolume(0.6)
    expect(useMusicSettings.getState().local.muted).toBe(false)
    expect(engineMock.setMuted).toHaveBeenLastCalledWith(false)

    const stored = JSON.parse(localStorage.getItem(settingsStorageKey) ?? '{}') as {
      volume?: number
      rate?: number
      muted?: boolean
    }
    expect(stored).toMatchObject({ volume: 0.6, rate: 2.5, muted: false })
  })

  it('clamps hand-edited values on the way back from storage', () => {
    useMusicSettings.getState().setVolume(2)
    expect(useMusicSettings.getState().local.volume).toBe(1)
    useMusicSettings.getState().setRate(99)
    expect(useMusicSettings.getState().local.rate).toBe(4)
  })
})

describe('music ui store', () => {
  it('keeps the last fifty distinct search terms, newest first', () => {
    const ui = useMusicUi.getState()
    ui.clearSearchHistory()
    for (let index = 0; index < 55; index++) useMusicUi.getState().pushSearchHistory(`term ${index}`)

    expect(useMusicUi.getState().searchHistory).toHaveLength(50)
    expect(useMusicUi.getState().searchHistory[0]).toBe('term 54')

    useMusicUi.getState().pushSearchHistory('term 10')
    expect(useMusicUi.getState().searchHistory[0]).toBe('term 10')
    expect(useMusicUi.getState().searchHistory.filter((entry) => entry === 'term 10')).toHaveLength(1)

    const stored = JSON.parse(localStorage.getItem(searchStorageKey) ?? '[]') as string[]
    expect(stored).toHaveLength(50)
    expect(stored[0]).toBe('term 10')
  })

  it('keeps the queue drawer and lyrics layer from being open together', () => {
    useMusicUi.getState().setQueueOpen(true)
    expect(useMusicUi.getState().queueOpen).toBe(true)
    useMusicUi.getState().setLyricsOpen(true)
    expect(useMusicUi.getState().lyricsOpen).toBe(true)
    expect(useMusicUi.getState().queueOpen).toBe(false)

    useMusicUi.getState().setQueueOpen(true)
    expect(useMusicUi.getState().lyricsOpen).toBe(false)
  })
})

describe('music address', () => {
  it('reads the screens under /music and round-trips them back to an address', () => {
    expect(parseMusicAddress('/music')).toEqual({ kind: 'home' })
    expect(parseMusicAddress('/music/')).toEqual({ kind: 'home' })
    expect(parseMusicAddress('/music/search', '?q=rain')).toEqual({ kind: 'search', query: 'rain' })
    expect(parseMusicAddress('/music/playlist/42')).toEqual({ kind: 'playlist', id: '42' })
    expect(parseMusicAddress('/music/album/7')).toEqual({ kind: 'album', id: '7' })
    expect(parseMusicAddress('/music/artist/9')).toEqual({ kind: 'artist', id: '9' })
    expect(parseMusicAddress('/music/toplist/3')).toEqual({ kind: 'toplist', id: '3' })
    expect(parseMusicAddress('/music/mv')).toEqual({ kind: 'mv' })
    expect(parseMusicAddress('/music/mv/8')).toEqual({ kind: 'mvDetail', id: '8' })
    expect(parseMusicAddress('/music/podcast')).toEqual({ kind: 'podcast' })
    expect(parseMusicAddress('/music/podcast/5')).toEqual({ kind: 'podcastDetail', id: '5' })
    expect(parseMusicAddress('/music/favorites')).toEqual({ kind: 'favorites' })
    expect(parseMusicAddress('/music/history')).toEqual({ kind: 'history' })
    expect(parseMusicAddress('/music/heatmap')).toEqual({ kind: 'history' })
    expect(parseMusicAddress('/music/user')).toEqual({ kind: 'me' })
    expect(parseMusicAddress('/music/user/77')).toEqual({ kind: 'user', id: '77' })
    expect(parseMusicAddress('/music/settings')).toEqual({ kind: 'settings' })

    const page = { kind: 'playlist', id: 'a b' } as const
    expect(musicPathFor(page)).toBe('/music/playlist/a%20b')
    expect(parseMusicAddress(musicPathFor(page))).toEqual(page)

    expect(parseMusicAddress('/music/playlist').kind).toBe('notFound')
    expect(parseMusicAddress('/music/nope').kind).toBe('notFound')
    expect(parseMusicAddress('/other').kind).toBe('notFound')
  })
})

describe('music shortcuts', () => {
  it('seeks in five-second steps and toggles mute only with a current track', () => {
    const hotkeys = musicHotkeys()
    const seekBack = hotkeys.find((entry) => entry.id === 'music-seek-back')!
    const seekForward = hotkeys.find((entry) => entry.id === 'music-seek-forward')!
    const mute = hotkeys.find((entry) => entry.id === 'music-mute')!
    useMusicPlayer.setState({ queue: emptyQueue('order'), muted: false })
    expect(mute.enabled?.()).toBe(false)
    useMusicPlayer.setState({
      queue: { tracks: [track('a')], index: 0, mode: 'order', original: null },
      positionMs: 10_000,
      durationMs: 60_000,
    })
    expect(mute.enabled?.()).toBe(true)
    seekBack.handler(new KeyboardEvent('keydown'))
    expect(useMusicPlayer.getState().positionMs).toBe(10_000 - MUSIC_SEEK_STEP_MS)
    seekForward.handler(new KeyboardEvent('keydown'))
    expect(useMusicPlayer.getState().positionMs).toBe(10_000)
    mute.handler(new KeyboardEvent('keydown'))
    expect(useMusicPlayer.getState().muted).toBe(true)
    mute.handler(new KeyboardEvent('keydown'))
    expect(useMusicPlayer.getState().muted).toBe(false)
  })
})

describe('music library store', () => {
  it('updates a favourite optimistically and keeps it after the server accepts it', async () => {
    const fetchMock = vi.fn(async () => ok({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    useMusicLibrary.setState({ favorites: [{ ...tracks[0]!, pinnedAt: null }] })

    const result = await useMusicLibrary.getState().toggleFavorite(tracks[1]!)

    expect(result).toBe(true)
    expect(useMusicLibrary.getState().favorites.map((entry) => entry.id)).toEqual(['b', 'a'])
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/music/library/favorites',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('rolls a refused favourite back and reports it', async () => {
    const fetchMock = vi.fn(async () => failed(500, 'cannot store'))
    vi.stubGlobal('fetch', fetchMock)
    useMusicLibrary.setState({ favorites: [{ ...tracks[0]!, pinnedAt: null }] })

    const result = await useMusicLibrary.getState().toggleFavorite(tracks[1]!)

    expect(result).toBe(false)
    expect(useMusicLibrary.getState().favorites.map((entry) => entry.id)).toEqual(['a'])
    expect(useMusicLibrary.getState().error).toBe(MUSIC_LIBRARY_ERROR_KEYS.favorite)
  })

  it('saves a track before queueing its download by library id', async () => {
    const fetchMock = vi.fn(async (path: string, _init?: RequestInit) => {
      if (path === '/api/music/library/tracks') {
        return ok({ tracks: [{ ...tracks[0]!, id: 'library-1' }] })
      }
      if (path === '/api/music/downloads') {
        return ok({
          download: {
            id: 'download-1',
            trackId: 'library-1',
            quality: 'exhigh',
            format: 'auto',
            status: 'queued',
            progress: 0,
            size: null,
            r2Key: null,
            error: '',
            attempts: 0,
            createdAt: 1,
            updatedAt: 1,
            completedAt: null,
          },
        })
      }
      return failed(500, 'unexpected request')
    })
    vi.stubGlobal('fetch', fetchMock)

    await useMusicLibrary.getState().requestDownload(tracks[0]!, 'exhigh', 'auto')

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      '/api/music/library/tracks',
      '/api/music/downloads',
    ])
    const downloadBody = JSON.parse(String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body))
    expect(downloadBody).toMatchObject({ trackId: 'library-1', quality: 'exhigh', format: 'auto' })
    expect(useMusicLibrary.getState().downloads[0]).toMatchObject({ id: 'download-1', track: { id: 'library-1' } })
  })

  it('writes a play once per track inside the debounce window', async () => {    const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => ok({
      ok: true,
      entry: {
        id: 'history-1',
        trackId: 'library-track-1',
        playedAt: Date.now(),
        durationPlayed: 0,
        completed: false,
        contextType: '',
        contextId: '',
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await useMusicLibrary.getState().recordHistory({ track: tracks[0]! })
    await useMusicLibrary.getState().recordHistory({ track: tracks[0]! })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(useMusicLibrary.getState().history).toHaveLength(1)
    expect(useMusicLibrary.getState().history[0]?.trackId).toBe('library-track-1')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/music/library/history',
      expect.objectContaining({ method: 'POST' }),
    )
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body))
    expect(body.track.id).toBe(tracks[0]!.id)
  })

  it('loads every collection and leaves the library ready', async () => {
    const fetchMock = vi.fn(async (path: string) => ok(
      path === '/api/music/downloads' ? { items: [] } : { items: [] },
    ))
    vi.stubGlobal('fetch', fetchMock)

    await useMusicLibrary.getState().load()

    expect(useMusicLibrary.getState().status).toBe('ready')
    expect(useMusicLibrary.getState().loadedAt).toBeGreaterThan(0)
    expect(fetchMock).toHaveBeenCalledTimes(6)
    const urls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(urls).toEqual(expect.arrayContaining([
      '/api/music/library/favorites?limit=100',
      '/api/music/library/history',
      '/api/music/library/recent',
      '/api/music/library/playlists',
      '/api/music/downloads',
      '/api/music/uploads',
    ]))
  })
})
