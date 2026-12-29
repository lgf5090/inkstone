// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'

const engineMock = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  return {
    play: vi.fn(async () => {}),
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
vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: vi.fn() }) },
}))
vi.mock('../src/client/features/music/offline/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/music/offline/store')>()
  return { ...actual, getOfflinePlaybackUrl: vi.fn(async () => null), revokeOfflineUrls: vi.fn() }
})
vi.mock('../src/client/features/music/player/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/music/player/engine')>()
  return { ...actual, musicAudioEngine: engineMock }
})
vi.mock('../src/client/features/music/player/source-resolve', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/music/player/source-resolve')>()
  return {
    ...actual,
    resolvePlaybackSource: vi.fn(async (track: MusicTrack) => ({ url: `https://cdn.example/${track.id}.mp3`, offline: true })),
  }
})

import { MusicAudioEngine } from '../src/client/features/music/player/engine'
import { musicApi } from '../src/client/features/music/api'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import { emptyQueue } from '../src/client/features/music/player/queue'

function track(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'song', title: `Track ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }], album: 'Show', albumId: 'show-1', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 128_000, size: 1_000, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: 'exhigh', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
    ...overrides,
  }
}

const episodeA = track('ep-a', { kind: 'podcast', programId: 'prog-a', title: 'Episode A' })
const episodeB = track('ep-b', { kind: 'podcast', programId: 'prog-b', title: 'Episode B' })
const song = track('song-1', { kind: 'song', title: 'Normal Song' })

function progressAnswer(programId: string, positionMs: number) {
  return { progress: { programId, positionMs, durationMs: 180_000, listened: false, updatedAt: 1 } }
}

function resetStore(): void {
  useMusicPlayer.setState({
    queue: emptyQueue('order'),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    sourceUrl: '',
    error: null,
    errorDetail: null,
  })
  useMusicSettings.setState({ server: { ...useMusicSettings.getState().server, autoPlay: true } })
}

beforeEach(() => {
  resetStore()
  engineMock.play.mockClear()
  engineMock.seek.mockClear()
  engineMock.stop.mockClear()
  engineMock.pause.mockClear()
})

afterEach(() => {
  resetStore()
  vi.restoreAllMocks()
})

describe('P1-16 unified podcast resume in player store', () => {
  it('loads saved podcast progress via startAtMs on playTrack from any entry without a post-play seek', async () => {
    const progressSpy = vi.spyOn(musicApi, 'podcastProgress').mockResolvedValue(progressAnswer('prog-a', 45_000))

    const ok = await useMusicPlayer.getState().playTrack(episodeA, { autoplay: true })

    expect(ok).toBe(true)
    expect(progressSpy).toHaveBeenCalledWith('prog-a')
    expect(engineMock.play).toHaveBeenCalledTimes(1)
    expect(engineMock.play).toHaveBeenCalledWith(expect.objectContaining({ startAtMs: 45_000, url: 'https://cdn.example/ep-a.mp3' }))
    expect(engineMock.seek).not.toHaveBeenCalledWith(45_000)
  })

  it('keeps an explicit startAtMs of 0 as a deliberate restart over saved progress', async () => {
    const progressSpy = vi.spyOn(musicApi, 'podcastProgress').mockResolvedValue(progressAnswer('prog-a', 45_000))

    await useMusicPlayer.getState().playTrack(episodeA, { autoplay: true, startAtMs: 0 })

    expect(progressSpy).not.toHaveBeenCalled()
    expect(engineMock.play).toHaveBeenCalledWith(expect.objectContaining({ startAtMs: 0 }))
  })

  it('drops a slow podcast resume prefetch when a newer track is chosen meanwhile', async () => {
    let release!: (value: ReturnType<typeof progressAnswer>) => void
    const pending = new Promise<ReturnType<typeof progressAnswer>>((resolve) => { release = resolve })
    vi.spyOn(musicApi, 'podcastProgress').mockReturnValueOnce(pending)

    const stalePlay = useMusicPlayer.getState().playTrack(episodeA, { autoplay: true })
    await useMusicPlayer.getState().playTrack(song, { autoplay: true })
    release(progressAnswer('prog-a', 45_000))
    const staleResult = await stalePlay

    expect(staleResult).toBe(false)
    expect(engineMock.play).toHaveBeenCalledTimes(1)
    expect(engineMock.play).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://cdn.example/song-1.mp3' }))
  })

  it('saves the latest podcast position to its programId on switch and pause without PodcastPage mounted', async () => {
    vi.spyOn(musicApi, 'podcastProgress').mockResolvedValue({ progress: null })
    const saveSpy = vi.spyOn(musicApi, 'savePodcastProgress').mockImplementation(async (programId, positionMs, durationMs) => ({
      progress: { programId, positionMs, durationMs, listened: false, updatedAt: 2 },
    }))

    await useMusicPlayer.getState().playTrack(episodeA, { autoplay: true })
    expect(useMusicPlayer.getState().status).toBe('playing')

    useMusicPlayer.setState({ positionMs: 30_000, durationMs: 180_000 })
    useMusicPlayer.setState({ positionMs: 30_500 })
    await useMusicPlayer.getState().playTrack(song, { autoplay: true })

    const savesForA = saveSpy.mock.calls.filter((call) => call[0] === 'prog-a')
    expect(savesForA.length).toBeGreaterThan(0)
    expect(savesForA.at(-1)?.[1]).toBe(30_500)
    expect(saveSpy.mock.calls.some((call) => call[0] !== 'prog-a')).toBe(false)

    saveSpy.mockClear()
    await useMusicPlayer.getState().playTrack(episodeB, { autoplay: true })
    useMusicPlayer.setState({ positionMs: 12_300 })
    useMusicPlayer.getState().pause({ immediate: true })
    useMusicPlayer.setState({ status: 'paused' })
    expect(saveSpy.mock.calls.every((call) => call[0] === 'prog-b')).toBe(true)
    expect(saveSpy.mock.calls.at(-1)?.[1]).toBe(12_300)
  })
})

describe('P1-16 engine startAtMs contract', () => {
  it('sets audio.currentTime from startAtMs before calling audio.play()', async () => {
    const audio = document.createElement('audio')
    Object.defineProperty(audio, 'duration', { configurable: true, value: 180 })
    Object.defineProperty(audio, 'readyState', { configurable: true, get: () => 4 })
    vi.spyOn(audio, 'load').mockImplementation(() => {
      queueMicrotask(() => audio.dispatchEvent(new Event('loadedmetadata')))
    })
    const positionsAtPlay: number[] = []
    vi.spyOn(audio, 'play').mockImplementation(async () => {
      positionsAtPlay.push(audio.currentTime)
    })

    const engine = new MusicAudioEngine()
    engine.audio = audio
    await engine.play({
      url: 'https://cdn.example/podcast-direct.mp3',
      autoplay: true,
      startAtMs: 45_000,
      volume: 1,
      muted: false,
      rate: 1,
    })

    expect(positionsAtPlay).toEqual([45])
  })
})
