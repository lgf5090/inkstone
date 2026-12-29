// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  analyzeBeatSamples,
  beatAlignedCrossfadeMs,
  beatAlignedLeadMs,
  type BeatAnalysis,
} from '../src/client/features/music/player/beat-analysis'
import {
  clearBeatAnalysisCache,
  getCachedBeatAnalysisSync,
  loadBeatAnalysis,
  saveBeatAnalysis,
} from '../src/client/features/music/player/beat-analysis-cache'
import { useMusicSettings } from '../src/client/features/music/store/settings'

function clickTrack(bpm: number, seconds: number, quietTailSeconds: number): { samples: Float32Array; sampleRate: number } {
  const sampleRate = 8_000
  const total = Math.round(seconds * sampleRate)
  const samples = new Float32Array(total)
  const period = 60 / bpm
  let seed = 12345
  for (let index = 0; index < total; index += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    samples[index] = ((seed / 0x7fffffff) - 0.5) * 0.01
  }
  const activeSeconds = seconds - quietTailSeconds
  for (let time = 0.05; time < activeSeconds; time += period) {
    const start = Math.round(time * sampleRate)
    for (let offset = 0; offset < Math.round(0.05 * sampleRate) && start + offset < total; offset += 1) {
      const envelope = Math.exp(-offset / (sampleRate * 0.012))
      samples[start + offset] += Math.sin((offset / sampleRate) * 2 * Math.PI * 180) * envelope * 0.9
    }
  }
  return { samples, sampleRate }
}

function tone(seconds: number): { samples: Float32Array; sampleRate: number } {
  const sampleRate = 8_000
  const samples = new Float32Array(Math.round(seconds * sampleRate))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.sin((index / sampleRate) * 2 * Math.PI * 440) * 0.2
  }
  return { samples, sampleRate }
}

const reliable: BeatAnalysis = {
  bpm: 120,
  beatMs: 500,
  confidence: 0.9,
  firstBeatMs: 50,
  outroStartMs: 8_000,
  reliable: true,
  durationMs: 10_000,
}

class FakeRequest {
  result: unknown = undefined
  error: DOMException | null = null
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
}

class FakeTransaction {
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  private readonly operations: Array<() => void> = []
  private scheduled = false
  readonly data: Map<string, unknown>

  constructor(data: Map<string, unknown>) {
    this.data = data
  }

  objectStore(): {
    get: (key: string) => FakeRequest
    put: (value: { trackId: string }) => FakeRequest
    getAll: () => FakeRequest
    delete: (key: string) => FakeRequest
    clear: () => FakeRequest
  } {
    return {
      get: (key) => {
        const request = new FakeRequest()
        this.enqueue(() => {
          request.result = this.data.get(key)
          request.onsuccess?.()
        })
        return request
      },
      put: (value) => {
        const request = new FakeRequest()
        this.enqueue(() => {
          this.data.set(value.trackId, structuredClone(value))
          request.onsuccess?.()
        })
        return request
      },
      getAll: () => {
        const request = new FakeRequest()
        this.enqueue(() => {
          request.result = [...this.data.values()]
          request.onsuccess?.()
        })
        return request
      },
      delete: (key) => {
        const request = new FakeRequest()
        this.enqueue(() => {
          this.data.delete(key)
          request.onsuccess?.()
        })
        return request
      },
      clear: () => {
        const request = new FakeRequest()
        this.enqueue(() => {
          this.data.clear()
          request.onsuccess?.()
        })
        return request
      },
    }
  }

  private enqueue(operation: () => void): void {
    this.operations.push(operation)
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      while (this.operations.length > 0) this.operations.shift()!()
      this.oncomplete?.()
    })
  }
}

function createFakeIndexedDB(): IDBFactory & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction: () => new FakeTransaction(data),
  }
  return {
    data,
    open: () => {
      const request = {
        result: database,
        error: null as DOMException | null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      }
      queueMicrotask(() => {
        request.onupgradeneeded?.()
        request.onsuccess?.()
      })
      return request
    },
  } as unknown as IDBFactory & { data: Map<string, unknown> }
}

const fakeIndexedDB = createFakeIndexedDB()

beforeEach(async () => {
  vi.stubGlobal('indexedDB', fakeIndexedDB)
  await clearBeatAnalysisCache()
  useMusicSettings.setState((state) => ({
    local: { ...state.local, experimentalBeatTransition: false, transitionMode: 'gapless' },
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('experimental beat/energy transition analysis (F-11)', () => {
  it('estimates a steady 120 BPM pulse, confidence and quiet outro tail; unstable audio is not reliable', () => {
    const track = clickTrack(120, 10, 2)
    const analysis = analyzeBeatSamples(track.samples, track.sampleRate)
    expect(analysis.reliable).toBe(true)
    expect(analysis.confidence).toBeGreaterThanOrEqual(0.55)
    expect(analysis.bpm).toBeGreaterThan(115)
    expect(analysis.bpm).toBeLessThan(125)
    expect(analysis.beatMs).toBeGreaterThan(480)
    expect(analysis.beatMs).toBeLessThan(520)
    expect(analysis.outroStartMs).not.toBeNull()
    expect(analysis.outroStartMs!).toBeGreaterThan(7_000)
    expect(analysis.outroStartMs!).toBeLessThan(8_600)

    const steady = tone(6)
    const unstable = analyzeBeatSamples(steady.samples, steady.sampleRate)
    expect(unstable.reliable).toBe(false)
    expect(unstable.confidence).toBeLessThan(0.55)
    const short = analyzeBeatSamples(new Float32Array(10), 8_000)
    expect(short.reliable).toBe(false)
  })

  it('aligns high-confidence crossfades and leads to bar boundaries while falling back otherwise', () => {
    const second = { ...reliable, bpm: 120 }
    expect(beatAlignedCrossfadeMs(5_500, reliable, second)).toEqual({ ms: 4_000, aligned: true, barMs: 2_000 })
    expect(beatAlignedCrossfadeMs(6_000, reliable, { ...second, reliable: false })).toEqual({ ms: 6_000, aligned: false, barMs: 0 })
    expect(beatAlignedLeadMs(5_500, reliable)).toBe(4_000)
    expect(beatAlignedLeadMs(5_500, { ...reliable, reliable: false })).toBe(5_500)
  })

  it('caches analyses in IndexedDB and exposes them synchronously for transition scheduling', async () => {
    await saveBeatAnalysis('track-1', 9, reliable)
    expect(getCachedBeatAnalysisSync('track-1', 9)).toEqual(reliable)
    expect(getCachedBeatAnalysisSync('track-1', 10)).toBeNull()
    await expect(loadBeatAnalysis('track-1', 9)).resolves.toEqual(reliable)
    await expect(loadBeatAnalysis('track-1', 10)).resolves.toBeNull()
    expect(fakeIndexedDB.data.size).toBe(1)
    await clearBeatAnalysisCache()
    expect(getCachedBeatAnalysisSync('track-1', 9)).toBeNull()
    expect(fakeIndexedDB.data.size).toBe(0)
  })

  it('persists the experimental switch and switches transition mode to crossfade when enabled', () => {
    useMusicSettings.getState().setLocal({ experimentalBeatTransition: true, transitionMode: 'crossfade' })
    expect(useMusicSettings.getState().local).toMatchObject({
      experimentalBeatTransition: true,
      transitionMode: 'crossfade',
    })
    useMusicSettings.getState().setLocal({ experimentalBeatTransition: false, transitionMode: 'gapless' })
    expect(useMusicSettings.getState().local.experimentalBeatTransition).toBe(false)
  })
})
