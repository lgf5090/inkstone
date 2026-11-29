// @vitest-environment jsdom
/**
 * The audio element's fade and gain arithmetic, and the buffered fraction a seek bar reads.
 *
 * A fake element is enough here: the browser's decoder and the Web Audio graph are separate concerns,
 * while the fade must not depend on them. Timers are faked so the test can observe both ends of a
 * fade without waiting on wall-clock time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MusicAudioEngine } from '../src/client/features/music/player/engine'
import { streamStaysSameOrigin } from '../src/client/features/music/player/eq'
import { normalizationGainFrom } from '../src/client/features/music/store/player'

class FakeAudio {
  src = ''
  currentTime = 0
  duration = 120
  volume = 1
  muted = false
  playbackRate = 1
  paused = true
  readyState = 4
  error: MediaError | null = null
  preload = ''
  remote: { prompt: () => Promise<void>; state?: string; addEventListener?: (type: string, listener: () => void) => void } | null = null
  buffered = { length: 1, end: () => 30 }
  private listeners = new Map<string, Set<() => void>>()

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  load(): void {
    queueMicrotask(() => this.emit('loadedmetadata'))
  }

  play(): Promise<void> {
    this.paused = false
    this.emit('play')
    return Promise.resolve()
  }

  pause(): void {
    this.paused = true
    this.emit('pause')
  }

  removeAttribute(): void {
    this.src = ''
  }
}

describe('the audio engine fade and gain', () => {
  const audio = new FakeAudio()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('Audio', function Audio() { return audio } as unknown as typeof Audio)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('starts at silence and fades in to the requested volume', async () => {
    const engine = new MusicAudioEngine()
    await engine.play({ url: '/api/music/media/stream/1', autoplay: true, volume: 0.8, muted: false, rate: 1 })
    expect(audio.volume).toBe(0)
    await vi.advanceTimersByTimeAsync(300)
    expect(audio.volume).toBeCloseTo(0.8, 2)
    expect(engine.bufferedFraction()).toBeCloseTo(0.25, 2)
  })

  it('promotes a preloaded next track without reloading its source', async () => {
    const created: FakeAudio[] = []
    vi.stubGlobal('Audio', function Audio() {
      const element = new FakeAudio()
      created.push(element)
      return element
    } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const request = { autoplay: true, volume: 0.8, muted: false, rate: 1 }
    engine.preload({ ...request, url: '/api/music/media/stream/2' })
    await engine.play({ ...request, url: '/api/music/media/stream/1' })
    engine.stop(true)
    await engine.play({ ...request, url: '/api/music/media/stream/2' })
    expect(created).toHaveLength(2)
    expect(created[1]?.src).toBe('')
    expect(created[0]?.src).toBe(new URL('/api/music/media/stream/2', window.location.href).href)
    expect(created[0]?.paused).toBe(false)
  })

  it('keeps the current audio audible until a gapless candidate commits', async () => {
    const created: FakeAudio[] = []
    vi.stubGlobal('Audio', function Audio() {
      const element = new FakeAudio()
      created.push(element)
      return element
    } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const request = { autoplay: true, volume: 0.8, muted: false, rate: 1 }
    await engine.play({ ...request, url: '/api/music/media/stream/1' })
    engine.preload({ ...request, url: '/api/music/media/stream/2' })
    const current = created[0]!
    const candidate = created[1]!
    const commit = vi.fn(() => {
      expect(current.paused).toBe(false)
      expect(candidate.volume).toBe(0)
      return true
    })

    await engine.transition({ ...request, url: '/api/music/media/stream/2' }, commit)
    expect(commit).toHaveBeenCalledOnce()
    expect(candidate.paused).toBe(false)
    expect(candidate.volume).toBeCloseTo(0.8)
    expect(current.src).toBe('')
    expect(engine.currentTimeMs()).toBe(candidate.currentTime * 1000)
  })

  it('ramps both voices during a crossfade and releases the outgoing voice', async () => {
    const created: FakeAudio[] = []
    vi.stubGlobal('Audio', function Audio() {
      const element = new FakeAudio()
      created.push(element)
      return element
    } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const request = { autoplay: true, volume: 0.8, muted: false, rate: 1 }
    await engine.play({ ...request, url: '/api/music/media/stream/1' })
    await vi.advanceTimersByTimeAsync(300)
    engine.preload({ ...request, url: '/api/music/media/stream/2' })
    const outgoing = created[0]!
    const incoming = created[1]!

    await engine.transition({ ...request, url: '/api/music/media/stream/2' }, () => true, 1_200)
    expect(incoming.volume).toBe(0)
    expect(outgoing.volume).toBeCloseTo(0.8)
    engine.setMuted(true)
    expect(incoming.muted).toBe(true)
    expect(outgoing.muted).toBe(true)
    engine.setMuted(false)
    await vi.advanceTimersByTimeAsync(600)
    expect(incoming.volume).toBeCloseTo(0.4, 1)
    expect(outgoing.volume).toBeCloseTo(0.4, 1)
    await vi.advanceTimersByTimeAsync(700)
    expect(incoming.volume).toBeCloseTo(0.8)
    expect(outgoing.src).toBe('')
  })

  it('releases an uncommitted candidate and leaves the current track playing', async () => {
    const created: FakeAudio[] = []
    vi.stubGlobal('Audio', function Audio() {
      const element = new FakeAudio()
      created.push(element)
      return element
    } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const request = { autoplay: true, volume: 0.8, muted: false, rate: 1 }
    await engine.play({ ...request, url: '/api/music/media/stream/1' })
    engine.preload({ ...request, url: '/api/music/media/stream/2' })
    const current = created[0]!
    const candidate = created[1]!

    await expect(engine.transition({ ...request, url: '/api/music/media/stream/2' }, () => false)).rejects.toThrow(/replaced/)
    expect(current.paused).toBe(false)
    expect(current.src).not.toBe('')
    expect(candidate.src).toBe('')
  })

  it('fades out before pausing', async () => {
    const engine = new MusicAudioEngine()
    await engine.play({ url: '/api/music/media/stream/1', autoplay: true, volume: 0.8, muted: false, rate: 1 })
    await vi.advanceTimersByTimeAsync(300)
    engine.pause()
    expect(audio.paused).toBe(false)
    await vi.advanceTimersByTimeAsync(220)
    expect(audio.paused).toBe(true)
    expect(audio.volume).toBeCloseTo(0, 2)
  })

  it('reaches the target volume even when animation frames never run', async () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
    try {
      const engine = new MusicAudioEngine()
      await engine.play({ url: '/api/music/media/stream/1', autoplay: true, volume: 0.6, muted: false, rate: 1 })
      expect(audio.volume).toBe(0)
      await vi.advanceTimersByTimeAsync(400)
      expect(audio.volume).toBeCloseTo(0.6, 2)
    } finally {
      frame.mockRestore()
    }
  })

  it('sets the volume directly when the tab is already hidden', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      const engine = new MusicAudioEngine()
      await engine.play({ url: '/api/music/media/stream/1', autoplay: true, volume: 0.7, muted: false, rate: 1 })
      expect(audio.volume).toBeCloseTo(0.7, 2)
    } finally {
      hidden.mockRestore()
    }
  })

  it('only captures a stream response that stayed on this origin', () => {
    expect(streamStaysSameOrigin('https://music.126.net/a.mp3', 'https://ink.example')).toBe(false)
    expect(streamStaysSameOrigin('https://ink.example/api/music/media/stream/1', 'https://ink.example')).toBe(true)
    expect(streamStaysSameOrigin('/api/music/media/stream/1', 'https://ink.example')).toBe(true)
    expect(streamStaysSameOrigin('http://[invalid', 'https://ink.example')).toBe(false)
  })

  it('offers remote playback only when the media element supports it', async () => {
    const prompt = vi.fn(async () => undefined)
    const element = new FakeAudio()
    element.remote = { prompt }
    vi.stubGlobal('Audio', function Audio() { return element } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    expect(engine.remotePlaybackAvailable()).toBe(false)
    await engine.play({ url: '/api/music/media/stream/1', autoplay: false, volume: 1, muted: false, rate: 1 })
    expect(engine.remotePlaybackAvailable()).toBe(true)
    await engine.promptRemotePlayback()
    expect(prompt).toHaveBeenCalledOnce()
  })

  it('emits remote playback state changes from the active media element', async () => {
    const stateListeners: Array<() => void> = []
    const element = new FakeAudio()
    const remote = {
      state: 'disconnected',
      prompt: vi.fn(async () => undefined),
      addEventListener: (_type: string, listener: () => void) => { stateListeners.push(listener) },
    }
    element.remote = remote
    vi.stubGlobal('Audio', function Audio() { return element } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    const states: string[] = []
    engine.subscribe('remoteplaybackchange', (state) => { states.push(state) })
    await engine.play({ url: '/api/music/media/stream/1', autoplay: false, volume: 1, muted: false, rate: 1 })

    remote.state = 'connected'
    stateListeners[0]?.()
    remote.state = 'disconnected'
    stateListeners[0]?.()
    expect(states).toEqual(['connected', 'disconnected'])
  })

  it('keeps a remote media element alive while changing sources', async () => {
    const element = new FakeAudio()
    element.remote = { state: 'connected', prompt: vi.fn(async () => undefined) }
    vi.stubGlobal('Audio', function Audio() { return element } as unknown as typeof Audio)
    const engine = new MusicAudioEngine()
    await engine.play({ url: '/api/music/media/stream/first', autoplay: true, volume: 1, muted: false, rate: 1 })

    engine.stop(true, true)
    expect(element.src).toContain('/first')
    expect(element.paused).toBe(true)
    expect(element.remote.state).toBe('connected')

    await engine.play({ url: '/api/music/media/stream/second', autoplay: true, volume: 1, muted: false, rate: 1 })
    expect(element.src).toContain('/second')
    expect(element.remote.state).toBe('connected')
  })

  it('turns a measured gain into a peak-guarded linear gain', () => {
    expect(normalizationGainFrom(0, 0)).toBe(1)
    expect(normalizationGainFrom(0, 0.5)).toBeCloseTo(Math.pow(10, 4 / 20), 3)
    expect(normalizationGainFrom(-6, 0)).toBeCloseTo(Math.pow(10, -2 / 20), 3)
    expect(normalizationGainFrom(3, 0.5)).toBe(2)
  })
})
