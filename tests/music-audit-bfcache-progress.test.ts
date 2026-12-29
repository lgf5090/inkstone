// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { createPlayerPersistence } from '../src/client/features/music/player/persistence'
import { musicAudioEngine } from '../src/client/features/music/player/engine'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useSession } from '../src/client/store/session'
import {
  getOfflinePlaybackUrl,
  isLiveOfflineUrl,
  revokeOfflineUrls,
  saveOfflineTrack,
} from '../src/client/features/music/offline/store'

type Row = { key: string }

class FakeRequest<T = unknown> {
  result: T | undefined
  error: unknown = null
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
}

class FakeTransaction {
  error: unknown = null
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  private pending = 0
  private settled = false
  private aborted = false
  private readonly working = new Map<string, Map<string, Row>>()

  constructor(private readonly db: FakeDatabase, names: string[]) {
    for (const name of names) this.working.set(name, new Map(db.rows.get(name) ?? new Map()))
  }

  objectStore(name: string) {
    const rows = this.working.get(name)!
    const tx = this
    return {
      get(key: string): FakeRequest<Row | undefined> {
        return tx.enqueue(rows.get(key))
      },
      getAll(): FakeRequest<Row[]> {
        return tx.enqueue([...rows.values()])
      },
      put(value: Row): FakeRequest<undefined> {
        return tx.enqueue(undefined, () => { rows.set(value.key, { ...value }) })
      },
      delete(key: string): FakeRequest<undefined> {
        return tx.enqueue(undefined, () => { rows.delete(key) })
      },
      clear(): FakeRequest<undefined> {
        return tx.enqueue(undefined, () => { rows.clear() })
      },
    }
  }

  private enqueue<T>(value: T, apply?: () => void): FakeRequest<T> {
    this.pending++
    const request = new FakeRequest<T>()
    queueMicrotask(() => {
      if (this.aborted || this.settled) return
      apply?.()
      request.result = value
      request.onsuccess?.()
      this.pending--
      this.checkDone()
    })
    return request
  }

  abort(): void {
    if (this.settled || this.aborted) return
    this.aborted = true
    this.settled = true
    queueMicrotask(() => this.onabort?.())
  }

  private checkDone(): void {
    queueMicrotask(() => {
      if (this.settled || this.aborted || this.pending > 0) return
      for (const [name, copy] of this.working) this.db.rows.set(name, new Map(copy))
      this.settled = true
      this.oncomplete?.()
    })
  }
}

class FakeDatabase {
  rows = new Map<string, Map<string, Row>>()
  objectStoreNames = { contains: (name: string) => this.rows.has(name) }
  createObjectStore(name: string): { createIndex: () => object } {
    if (!this.rows.has(name)) this.rows.set(name, new Map())
    return { createIndex: () => ({}) }
  }
  transaction(names: string | string[]): FakeTransaction {
    return new FakeTransaction(this, Array.isArray(names) ? names : [names])
  }
  close(): void {}
}

function wavBlob(label: string): Blob {
  const bytes = new Uint8Array(64)
  bytes.set([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69], 0)
  bytes.set(new TextEncoder().encode(label), 16)
  return new Blob([bytes], { type: 'audio/wav' })
}

function track(id: string): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'a', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 300_000,
    format: 'wav',
    bitrate: null,
    size: 64,
    sha256: '',
    r2Key: `${id}.wav`,
    source: 'upload',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

function pageEvent(type: string, persisted: boolean): Event {
  const event = new Event(type)
  Object.defineProperty(event, 'persisted', { value: persisted })
  return event
}

const { readPlayerSnapshot } = createPlayerPersistence(() => null)
const PLAYER_KEY = 'inkstone.music.player'

describe('P1-18 BFCache offline URL preservation and throttled progress persistence', () => {
  const db = new FakeDatabase()
  const createUrlSpy = vi.fn()
  const revokeUrlSpy = vi.fn()
  let urlSeq = 0

  beforeAll(() => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: {
          result: FakeDatabase
          error: null
          onupgradeneeded: (() => void) | null
          onsuccess: (() => void) | null
          onerror: (() => void) | null
          onblocked: (() => void) | null
        } = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null }
        queueMicrotask(() => {
          request.onupgradeneeded?.()
          request.onsuccess?.()
        })
        return request
      },
    })
  })

  beforeEach(() => {
    localStorage.clear()
    db.rows.set('meta', new Map())
    db.rows.set('audio', new Map())
    revokeOfflineUrls()
    urlSeq = 0
    createUrlSpy.mockReset().mockImplementation(() => `blob:mock-${++urlSeq}`)
    revokeUrlSpy.mockReset()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createUrlSpy })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeUrlSpy })
    useSession.setState({
      status: 'authed',
      user: { id: 'u1', username: 'u1', login: 'u1', name: 'User', avatarUrl: '', role: 'member', createdAt: 0 },
    })
    useMusicPlayer.getState().setQueue([])
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('does not revoke the playing offline URL on BFCache pagehide and replaces a stale URL on pageshow', async () => {
    const t = track('offline-bfcache')
    await saveOfflineTrack('u1', t, wavBlob('offline-audio'), 'audio/wav', 1_000_000)
    const originalUrl = await getOfflinePlaybackUrl('u1', t.id)
    expect(originalUrl).not.toBeNull()
    const audio = document.createElement('audio')
    let paused = false
    Object.defineProperty(audio, 'paused', { configurable: true, get: () => paused })
    vi.spyOn(audio, 'load').mockImplementation(() => undefined)
    vi.spyOn(audio, 'play').mockImplementation(async () => {
      paused = false
      audio.dispatchEvent(new Event('play'))
    })
    vi.spyOn(audio, 'pause').mockImplementation(() => { paused = true })
    audio.src = originalUrl!
    audio.currentTime = 45
    musicAudioEngine.audio = audio
    useMusicPlayer.setState({
      queue: { tracks: [t], index: 0, mode: 'order', original: null },
      status: 'playing',
      positionMs: 45_000,
      durationMs: 300_000,
      sourceUrl: originalUrl!,
    })

    revokeUrlSpy.mockClear()
    window.dispatchEvent(pageEvent('pagehide', true))
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === originalUrl)).toHaveLength(0)
    expect(isLiveOfflineUrl(originalUrl!)).toBe(true)

    // Simulate external cache cleanup while the frozen DOM still holds the old URL string.
    revokeOfflineUrls('u1')
    revokeUrlSpy.mockClear()
    expect(isLiveOfflineUrl(originalUrl!)).toBe(false)

    window.dispatchEvent(pageEvent('pageshow', true))
    await vi.waitFor(() => {
      expect(audio.src).not.toBe(originalUrl)
    })
    expect(audio.src).toBeTruthy()
    expect(audio.src.startsWith('blob:')).toBe(true)
    expect(isLiveOfflineUrl(audio.src)).toBe(true)
    expect(audio.currentTime).toBeCloseTo(45, 1)

    // A still-valid source on pageshow must be left untouched.
    const validSrc = audio.src
    window.dispatchEvent(pageEvent('pageshow', true))
    await Promise.resolve()
    expect(audio.src).toBe(validSrc)
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === validSrc)).toHaveLength(0)
  })

  it('persists progress every ~8s when advancing and reads back via createPlayerPersistence', async () => {
    vi.useFakeTimers()
    const t = track('progress-throttle')
    useMusicPlayer.getState().setQueue([t], { autoplay: false })
    useMusicPlayer.setState({ status: 'playing', positionMs: 0, durationMs: 300_000 })
    localStorage.clear()

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    for (let ms = 250; ms <= 30_000; ms += 250) {
      await vi.advanceTimersByTimeAsync(250)
      musicAudioEngine.emit('timeupdate', { positionMs: ms, durationMs: 300_000, bufferedFraction: 0.1 })
    }

    const progressWrites = setItemSpy.mock.calls.filter(([key]) => key === PLAYER_KEY)
    expect(progressWrites.length).toBeGreaterThanOrEqual(3)
    expect(progressWrites.length).toBeLessThan(10)
    expect(readPlayerSnapshot('order')?.positionMs ?? 0).toBeGreaterThan(15_000)

    musicAudioEngine.emit('pause', undefined)
    const snapshot = readPlayerSnapshot('order')
    expect(snapshot).not.toBeNull()
    expect(snapshot!.positionMs).toBe(30_000)
    setItemSpy.mockRestore()
  })

  it('persists immediately on store seek and engine seeked without waiting for the throttle window', async () => {
    vi.useFakeTimers()
    const t = track('progress-seek')
    useMusicPlayer.getState().setQueue([t], { autoplay: false })
    useMusicPlayer.setState({ status: 'playing', positionMs: 0, durationMs: 300_000 })
    localStorage.clear()

    useMusicPlayer.getState().seek(45_000)
    expect(readPlayerSnapshot('order')?.positionMs).toBe(45_000)

    await vi.advanceTimersByTimeAsync(100)
    musicAudioEngine.emit('seeked', { positionMs: 62_500, durationMs: 300_000, bufferedFraction: 0.2 })
    expect(readPlayerSnapshot('order')?.positionMs).toBe(62_500)
  })
})
