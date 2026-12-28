// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { clearStreamProbeCache } from '../src/client/features/music/player/source-resolve'
import { MusicAudioEngine, musicAudioEngine } from '../src/client/features/music/player/engine'
import { useMusicPlayer, selectCurrentTrack } from '../src/client/features/music/store/player'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import { useSession } from '../src/client/store/session'
import { musicSleepTimer } from '../src/client/features/music/components/SleepTimer'

interface RealAudioHarness {
  audio: HTMLAudioElement
  playSpy: ReturnType<typeof vi.spyOn>
  pauseSpy: ReturnType<typeof vi.spyOn>
  isPaused: () => boolean
}

function createRealAudio(): RealAudioHarness {
  const audio = document.createElement('audio')
  let paused = true
  Object.defineProperty(audio, 'paused', { configurable: true, get: () => paused })
  Object.defineProperty(audio, 'ended', { configurable: true, get: () => false })
  Object.defineProperty(audio, 'duration', { configurable: true, value: 180, writable: true })
  Object.defineProperty(audio, 'readyState', { configurable: true, get: () => 4 })
  vi.spyOn(audio, 'load').mockImplementation(() => {
    queueMicrotask(() => {
      audio.dispatchEvent(new Event('loadedmetadata'))
      audio.dispatchEvent(new Event('canplay'))
    })
  })
  const playSpy = vi.spyOn(audio, 'play').mockImplementation(async () => {
    paused = false
    audio.dispatchEvent(new Event('play'))
    audio.dispatchEvent(new Event('playing'))
  })
  const pauseSpy = vi.spyOn(audio, 'pause').mockImplementation(() => {
    const changed = !paused
    paused = true
    if (changed) audio.dispatchEvent(new Event('pause'))
  })
  return { audio, playSpy, pauseSpy, isPaused: () => paused }
}

function track(id: string): MusicTrack {
  return {
    id,
    provider: 'upload',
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
    r2Key: `music/${id}.mp3`,
    source: 'upload',
    sourceQuality: 'exhigh',
    createdAt: 1,
    updatedAt: 1,
  }
}

function readPersistedVolume(): number | null {
  const raw = localStorage.getItem('inkstone.music.settings')
  if (!raw) return null
  const parsed = JSON.parse(raw) as { volume?: number; local?: { volume?: number } }
  return parsed.local?.volume ?? parsed.volume ?? null
}

describe('P0-02 sleep timer fade-out and pause', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    musicSleepTimer.cancel()
    musicAudioEngine.stop()
    musicAudioEngine.clearPreload()
    localStorage.clear()
    clearStreamProbeCache()
    useSession.setState({ user: null, status: 'anonymous' })
    useMusicSettings.getState().resetLocal()
    useMusicPlayer.setState({
      queue: useMusicPlayer.getState().queue,
      status: 'idle',
      positionMs: 0,
      durationMs: 0,
      volume: 1,
      muted: false,
      rate: 1,
      sourceUrl: '',
    })
    useMusicPlayer.getState().setQueue([])
  })

  afterEach(() => {
    musicSleepTimer.cancel()
    musicAudioEngine.stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('pauses the real audio element after the sleep fade while keeping the user volume', async () => {
    const harness = createRealAudio()
    vi.stubGlobal('Audio', function Audio() { return harness.audio } as unknown as typeof Audio)
    useMusicPlayer.getState().setVolume(0.6)

    const started = useMusicPlayer.getState().playTrack(track('sleep-main'))
    await vi.advanceTimersByTimeAsync(400)
    expect(await started).toBe(true)
    expect(harness.isPaused()).toBe(false)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(harness.audio.volume).toBeCloseTo(0.6, 2)

    musicSleepTimer.start(1)
    await vi.advanceTimersByTimeAsync(60_000)
    // Fade runs, then the engine pause and fallback timer settle well within 3 more seconds.
    await vi.advanceTimersByTimeAsync(3_000)

    expect(harness.pauseSpy).toHaveBeenCalled()
    expect(harness.isPaused()).toBe(true)
    expect(harness.audio.paused).toBe(true)
    expect(useMusicPlayer.getState().status).toBe('paused')
    expect(useMusicPlayer.getState().volume).toBeCloseTo(0.6, 2)
    expect(useMusicSettings.getState().local.volume).toBeCloseTo(0.6, 2)
    expect(readPersistedVolume()).toBeCloseTo(0.6, 2)
    expect(harness.audio.volume).toBeCloseTo(0.6, 2)

    // Playing again must start audible at the restored baseline, not stay at zero or keep playing silently.
    const resumed = useMusicPlayer.getState().toggle()
    await vi.advanceTimersByTimeAsync(400)
    expect(await resumed).toBe(true)
    expect(harness.isPaused()).toBe(false)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(harness.audio.volume).toBeCloseTo(0.6, 2)
  })

  it('never lowers the persisted user volume while the sleep fade is running', async () => {
    const harness = createRealAudio()
    vi.stubGlobal('Audio', function Audio() { return harness.audio } as unknown as typeof Audio)
    useMusicPlayer.getState().setVolume(0.8)
    const started = useMusicPlayer.getState().playTrack(track('sleep-volume'))
    await vi.advanceTimersByTimeAsync(400)
    expect(await started).toBe(true)

    musicSleepTimer.start(1)
    await vi.advanceTimersByTimeAsync(60_000 + 450)

    expect(harness.isPaused()).toBe(false)
    expect(harness.audio.volume).toBeLessThan(0.8)
    expect(harness.audio.volume).toBeGreaterThan(0)
    expect(useMusicPlayer.getState().volume).toBeCloseTo(0.8, 2)
    expect(useMusicSettings.getState().local.volume).toBeCloseTo(0.8, 2)
  })

  it('cancels an in-progress sleep fade by restoring volume without pausing playback', async () => {
    const harness = createRealAudio()
    vi.stubGlobal('Audio', function Audio() { return harness.audio } as unknown as typeof Audio)
    useMusicPlayer.getState().setVolume(0.7)
    const started = useMusicPlayer.getState().playTrack(track('sleep-cancel'))
    await vi.advanceTimersByTimeAsync(400)
    expect(await started).toBe(true)

    musicSleepTimer.start(1)
    await vi.advanceTimersByTimeAsync(60_000 + 450)
    expect(harness.audio.volume).toBeLessThan(0.7)

    musicSleepTimer.cancel()
    await vi.advanceTimersByTimeAsync(3_000)

    expect(musicSleepTimer.getSnapshot().endsAt).toBeNull()
    expect(harness.isPaused()).toBe(false)
    expect(harness.pauseSpy).not.toHaveBeenCalled()
    expect(harness.audio.volume).toBeCloseTo(0.7, 2)
    expect(useMusicPlayer.getState().status).toBe('playing')
    expect(useMusicPlayer.getState().volume).toBeCloseTo(0.7, 2)
    expect(useMusicSettings.getState().local.volume).toBeCloseTo(0.7, 2)
  })

  it('finishes fadeOutAndPause despite a normal setVolume and restores the volume baseline', async () => {
    const harness = createRealAudio()
    vi.stubGlobal('Audio', function Audio() { return harness.audio } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const playing = engine.play({ url: '/api/music/media/stream/fade-unit', autoplay: true, volume: 0.8, muted: false, rate: 1 })
    await vi.advanceTimersByTimeAsync(400)
    await playing

    const fading = engine.fadeOutAndPause(1_000)
    await vi.advanceTimersByTimeAsync(200)
    engine.setVolume(0.4)
    await vi.advanceTimersByTimeAsync(1_300)

    await expect(fading).resolves.toBe(true)
    expect(harness.pauseSpy).toHaveBeenCalled()
    expect(harness.audio.paused).toBe(true)
    expect(harness.audio.volume).toBeCloseTo(0.4, 2)
    engine.stop()
  })

  it('resolves false when a new play interrupts fadeOutAndPause and does not pause the new track', async () => {
    const harness = createRealAudio()
    vi.stubGlobal('Audio', function Audio() { return harness.audio } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const playing = engine.play({ url: '/api/music/media/stream/sleep-old', autoplay: true, volume: 0.8, muted: false, rate: 1 })
    await vi.advanceTimersByTimeAsync(400)
    await playing

    const fading = engine.fadeOutAndPause(1_000)
    await vi.advanceTimersByTimeAsync(200)
    const nextPlay = engine.play({ url: '/api/music/media/stream/sleep-new', autoplay: true, volume: 0.8, muted: false, rate: 1 })
    await vi.advanceTimersByTimeAsync(1_500)
    await nextPlay

    await expect(fading).resolves.toBe(false)
    expect(harness.isPaused()).toBe(false)
    expect(harness.audio.volume).toBeCloseTo(0.8, 2)
    engine.stop()
  })

  it('supports immediate/skipFade store pause without changing the default fading pause', async () => {
    const harness = createRealAudio()
    vi.stubGlobal('Audio', function Audio() { return harness.audio } as unknown as typeof Audio)
    useMusicPlayer.getState().setVolume(0.5)
    const started = useMusicPlayer.getState().playTrack(track('pause-options'))
    await vi.advanceTimersByTimeAsync(400)
    expect(await started).toBe(true)
    expect(selectCurrentTrack(useMusicPlayer.getState())?.id).toBe('pause-options')

    useMusicPlayer.getState().pause({ immediate: true })
    expect(harness.audio.paused).toBe(true)
    expect(useMusicPlayer.getState().status).toBe('paused')
    expect(harness.audio.volume).toBeCloseTo(0.5, 2)

    harness.pauseSpy.mockClear()
    const resumed = useMusicPlayer.getState().toggle()
    await vi.advanceTimersByTimeAsync(400)
    expect(await resumed).toBe(true)

    useMusicPlayer.getState().pause({ skipFade: true })
    expect(harness.audio.paused).toBe(true)
    expect(harness.audio.volume).toBeCloseTo(0.5, 2)

    const resumedAgain = useMusicPlayer.getState().toggle()
    await vi.advanceTimersByTimeAsync(400)
    expect(await resumedAgain).toBe(true)

    useMusicPlayer.getState().pause()
    expect(harness.audio.paused).toBe(false)
    await vi.advanceTimersByTimeAsync(250)
    expect(harness.audio.paused).toBe(true)
  })
})
