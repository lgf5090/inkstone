// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { MusicAudioEngine } from '../src/client/features/music/player/engine'
import { musicEqualizer } from '../src/client/features/music/player/eq'
import { runStreamProbe } from '../src/client/features/music/player/source-resolve'
import { musicApi } from '../src/client/features/music/api'

function audioNode(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 0 },
    attack: { value: 0 },
    release: { value: 0 },
    frequency: { value: 0 },
    Q: { value: 0 },
    gain: { value: 1, setValueAtTime: vi.fn() },
    type: 'peaking',
    fftSize: 256,
    smoothingTimeConstant: 0.8,
    frequencyBinCount: 128,
    getByteFrequencyData: vi.fn(),
    ...extra,
  }
}

class FakeAudio {
  src = ''
  currentSrc = ''
  currentTime = 0
  duration = 210
  volume = 1
  muted = false
  playbackRate = 1
  paused = true
  ended = false
  readyState = 4
  error: MediaError | null = null
  preload = ''
  remote = null
  buffered = { length: 0, end: () => 0 }
  loadCalls = 0
  playCalls = 0
  pauseCalls = 0
  playError: Error | null = null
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
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }

  load(): void {
    this.loadCalls++
    if (!this.currentSrc) this.currentSrc = this.src
    queueMicrotask(() => this.emit('loadedmetadata'))
  }

  async play(): Promise<void> {
    this.playCalls++
    if (this.playError) throw this.playError
    this.paused = false
    this.emit('play')
    this.emit('playing')
  }

  pause(): void {
    this.pauseCalls++
    this.paused = true
    this.emit('pause')
  }

  removeAttribute(name: string): void {
    if (name === 'src') {
      this.src = ''
      this.currentSrc = ''
    }
  }
}

function onlineTrack(provider: MusicTrack['provider'], providerId: string): MusicTrack {
  return {
    id: `${provider}:${providerId}`,
    provider,
    providerId,
    kind: 'song',
    title: `Track ${providerId}`,
    artists: [{ id: 'a', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 210_000,
    format: 'mp3',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: '',
    sourceQuality: 'exhigh',
    createdAt: 1,
    updatedAt: 1,
  }
}

describe('P1-13 WebAudio cross-origin EQ capture guard and direct handoff', () => {
  let created: FakeAudio[]
  let contextNodes: ReturnType<typeof audioNode>[]

  beforeEach(() => {
    vi.useFakeTimers()
    created = []
    contextNodes = []
    vi.stubGlobal('Audio', function Audio() {
      const element = new FakeAudio()
      created.push(element)
      return element
    } as unknown as typeof Audio)
    class FakeAudioContext {
      state = 'running'
      currentTime = 0
      destination = audioNode()
      resume = vi.fn(async () => undefined)
      createMediaElementSource = vi.fn(() => {
        const node = audioNode()
        contextNodes.push(node)
        return node
      })
      createGain = () => audioNode()
      createDynamicsCompressor = () => audioNode()
      createBiquadFilter = () => audioNode()
      createAnalyser = () => audioNode()
    }
    window.AudioContext = FakeAudioContext as unknown as typeof AudioContext
  })

  afterEach(() => {
    for (const element of created) musicEqualizer.release(element as unknown as HTMLAudioElement)
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('probes non-netease online streams and rejects cross-origin final response.url from the graph', async () => {
    const probeSpy = vi.spyOn(musicApi, 'mediaProbe').mockResolvedValueOnce({
      ok: true,
      status: 200,
      url: 'https://external-cdn.example.com/song.mp3',
      headers: new Headers({ 'x-music-quality': 'exhigh' }),
      body: null,
    } as unknown as Response)

    const crossOutcome = await runStreamProbe({
      track: onlineTrack('qq', '1001'),
      sourceUrl: '/api/music/media/stream/qq%3A1001',
      graphWanted: true,
      isStale: () => false,
    })
    expect(probeSpy).toHaveBeenCalledTimes(1)
    expect(crossOutcome?.graphAllowed).toBe(false)

    probeSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      url: `${window.location.origin}/api/music/media/stream/qq%3A1001`,
      headers: new Headers({ 'x-music-quality': 'exhigh' }),
      body: null,
    } as unknown as Response)
    const sameOutcome = await runStreamProbe({
      track: onlineTrack('kugou', '2002'),
      sourceUrl: '/api/music/media/stream/kugou%3A2002',
      graphWanted: true,
      isStale: () => false,
    })
    expect(sameOutcome?.graphAllowed).toBe(true)

    const connectSpy = vi.spyOn(musicEqualizer, 'connect')
    const engine = new MusicAudioEngine()
    const playPromise = engine.play({
      url: '/api/music/media/stream/qq%3A1001',
      autoplay: true,
      volume: 0.6,
      muted: false,
      rate: 1,
      equalizer: true,
      graphAllowed: crossOutcome?.graphAllowed,
    })
    await vi.advanceTimersByTimeAsync(400)
    await playPromise
    expect(connectSpy).not.toHaveBeenCalled()
    engine.stop()
  })

  it('swaps a captured element that redirects cross-origin to a fresh uncaptured element at position and volume', async () => {
    const connectSpy = vi.spyOn(musicEqualizer, 'connect')
    const engine = new MusicAudioEngine()
    const streamUrl = '/api/music/media/stream/qq%3A3003'
    const playPromise = engine.play({
      url: streamUrl,
      autoplay: true,
      volume: 0.65,
      muted: false,
      rate: 1.25,
      equalizer: true,
      graphAllowed: true,
    })
    await vi.advanceTimersByTimeAsync(400)
    await playPromise

    expect(created).toHaveLength(1)
    const original = created[0]!
    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(original.paused).toBe(false)
    expect(original.volume).toBeCloseTo(0.65, 2)

    // Late redirect (expired URL -> 302 to a CDN without CORS): currentSrc leaves this origin.
    original.currentTime = 42
    original.currentSrc = 'https://cdn-without-cors.example.com/track.mp3'
    original.emit('playing')
    await vi.advanceTimersByTimeAsync(200)

    expect(created.length).toBe(2)
    const replacement = created[1]!
    expect(original.paused).toBe(true)
    expect(original.pauseCalls).toBeGreaterThanOrEqual(1)
    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(replacement.src).toBe(new URL(streamUrl, window.location.href).href)
    expect(replacement.paused).toBe(false)
    expect(replacement.playCalls).toBeGreaterThanOrEqual(1)
    expect(replacement.currentTime).toBeCloseTo(42, 1)
    expect(replacement.volume).toBeCloseTo(0.65, 2)
    expect(replacement.playbackRate).toBe(1.25)
    expect(musicEqualizer.unavailableReason).not.toBeNull()

    // Even if the new direct element's currentSrc is cross-origin and EQ toggles on, never re-capture or loop.
    replacement.currentSrc = 'https://cdn-without-cors.example.com/track.mp3'
    replacement.emit('playing')
    replacement.emit('loadedmetadata')
    engine.enableEqualizer()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(created).toHaveLength(2)
    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(replacement.paused).toBe(false)
    engine.stop()
  })

  it('reports autoplay refusal during cross-origin direct handoff without leaving a paused silent graph', async () => {
    let autoplayBlocked: boolean | undefined
    const engine = new MusicAudioEngine()
    engine.subscribe('error', (failure) => {
      autoplayBlocked = failure.autoplayBlocked
    })
    const playPromise = engine.play({
      url: '/api/music/media/stream/kugou%3A4004',
      autoplay: true,
      volume: 0.5,
      muted: false,
      rate: 1,
      equalizer: true,
      graphAllowed: true,
    })
    await vi.advanceTimersByTimeAsync(400)
    await playPromise

    const original = created[0]!
    original.currentSrc = 'https://external-cdn.example.com/redirected.mp3'
    original.currentTime = 12
    // Factory returns a fresh element for handoff whose play() is refused by autoplay policy.
    vi.stubGlobal('Audio', function Audio() {
      const element = new FakeAudio()
      element.playError = new DOMException('gesture required', 'NotAllowedError')
      created.push(element)
      return element
    } as unknown as typeof Audio)
    original.emit('loadedmetadata')
    await vi.advanceTimersByTimeAsync(50)

    expect(created.length).toBe(2)
    expect(original.paused).toBe(true)
    expect(autoplayBlocked).toBe(true)
    engine.stop()
  })
})
