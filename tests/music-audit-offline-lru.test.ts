// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import {
  OfflineStorageError,
  getOfflineBlob,
  getOfflinePlaybackUrl,
  listOfflineTracks,
  removeOfflineTrack,
  revokeOfflineUrls,
  saveOfflineTrack,
  saveOfflineTrackFromStream,
  setOfflinePinned,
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
  aborted = false
  private pending = 0
  private settled = false
  private readonly working = new Map<string, Map<string, Row>>()

  readonly txId: number

  constructor(
    private readonly db: FakeDatabase,
    private readonly names: string[],
    readonly mode: string,
  ) {
    this.txId = ++db.txCounter
    for (const name of names) {
      this.working.set(name, new Map(db.rows.get(name) ?? new Map()))
    }
    queueMicrotask(() => this.scheduleCheck())
  }

  objectStore(name: string) {
    const rows = this.working.get(name)
    if (!rows) throw new Error(`Store ${name} is not part of this transaction`)
    const tx = this
    return {
      get(key: string): FakeRequest<Row | undefined> {
        return tx.enqueue(rows.get(key))
      },
      getAll(): FakeRequest<Row[]> {
        return tx.enqueue([...rows.values()])
      },
      put(value: Row): FakeRequest<undefined> {
        tx.db.txOps.push({ txId: tx.txId, type: 'put', key: value.key, mode: tx.mode })
        return tx.enqueue(undefined, () => {
          if (tx.db.failPutForKey === value.key) {
            tx.db.failPutForKey = null
            throw new Error(`Injected write failure for ${value.key}`)
          }
          rows.set(value.key, { ...value })
        }, true)
      },
      delete(key: string): FakeRequest<undefined> {
        tx.db.txOps.push({ txId: tx.txId, type: 'delete', key, mode: tx.mode })
        return tx.enqueue(undefined, () => {
          rows.delete(key)
        }, true)
      },
      clear(): FakeRequest<undefined> {
        return tx.enqueue(undefined, () => {
          rows.clear()
        }, true)
      },
    }
  }

  private enqueue<T>(value: T, apply?: () => void, canFail = false): FakeRequest<T> {
    this.pending++
    const request = new FakeRequest<T>()
    queueMicrotask(() => {
      if (this.aborted || this.settled) return
      try {
        apply?.()
        request.result = value
        request.onsuccess?.()
        this.pending--
        this.scheduleCheck()
      } catch (error) {
        request.error = error
        this.error = error
        if (canFail || this.mode === 'readwrite') {
          this.failOrAbort()
        } else {
          this.pending--
          request.onerror?.()
          this.scheduleCheck()
        }
      }
    })
    return request
  }

  abort(error?: unknown): void {
    if (this.settled) return
    if (error) this.error = error
    this.aborted = true
    queueMicrotask(() => this.finishAbort())
  }

  private failOrAbort(): void {
    this.aborted = true
    this.pending = 0
    this.finishAbort()
  }

  private finishAbort(): void {
    if (this.settled) return
    this.settled = true
    const done = this.onerror
    this.onabort?.()
    done?.()
  }

  private scheduleCheck(): void {
    queueMicrotask(() => {
      if (this.settled || this.aborted || this.pending > 0) return
      for (const [name, copy] of this.working) {
        if (this.mode === 'readwrite') this.db.rows.set(name, new Map(copy))
      }
      this.settled = true
      this.oncomplete?.()
    })
  }
}

class FakeDatabase {
  rows = new Map<string, Map<string, Row>>()
  failPutForKey: string | null = null
  transactions: FakeTransaction[] = []
  txCounter = 0
  txOps: Array<{ txId: number; type: 'put' | 'delete'; key: string; mode: string }> = []
  objectStoreNames = { contains: (name: string) => this.rows.has(name) }

  createObjectStore(name: string): { createIndex: () => object } {
    if (!this.rows.has(name)) this.rows.set(name, new Map())
    return { createIndex: () => ({}) }
  }

  transaction(names: string | string[], mode: string): FakeTransaction {
    const list = Array.isArray(names) ? names : [names]
    const tx = new FakeTransaction(this, list, mode)
    this.transactions.push(tx)
    return tx
  }

  close(): void {
    // Connection stays open for the suite's shared singleton database promise.
  }
}

let clock = 1_000

function wavBytes(label: string, totalSize = 100): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(totalSize)
  bytes.set([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69], 0)
  const labelBytes = new TextEncoder().encode(label)
  bytes.set(labelBytes.subarray(0, totalSize - 16), 16)
  return bytes
}

function track(id: string): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 60_000,
    format: 'wav',
    bitrate: null,
    size: 100,
    sha256: '',
    r2Key: `${id}.wav`,
    source: 'upload',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

describe('P1-17 offline LRU eviction, URL cache invalidation and streaming sha256', () => {
  const db = new FakeDatabase()
  const createUrlSpy = vi.fn()
  const revokeUrlSpy = vi.fn()
  let urlCounter = 0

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
    clock = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    db.rows.set('meta', new Map())
    db.rows.set('audio', new Map())
    db.failPutForKey = null
    db.transactions = []
    revokeOfflineUrls()
    urlCounter = 0
    createUrlSpy.mockReset().mockImplementation(() => `blob:offline-${++urlCounter}`)
    revokeUrlSpy.mockReset()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createUrlSpy })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeUrlSpy })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  })

  afterEach(() => {
    revokeOfflineUrls()
    vi.restoreAllMocks()
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('evicts oldest unpinned tracks in one transaction and never evicts pinned ones', async () => {
    clock = 1_000
    await saveOfflineTrack('u1', track('A'), new Blob([wavBytes('A')]), 'audio/wav', 1_000)
    await setOfflinePinned('u1', 'A', true)
    clock = 2_000
    await saveOfflineTrack('u1', track('B'), new Blob([wavBytes('B')]), 'audio/wav', 1_000)
    clock = 3_000
    await saveOfflineTrack('u1', track('C'), new Blob([wavBytes('C')]), 'audio/wav', 1_000)
    // Touch C first and B later via playback URLs so C becomes the least recently played unpinned track.
    clock = 3_500
    const cUrl = await getOfflinePlaybackUrl('u1', 'C')
    clock = 4_000
    const bUrl = await getOfflinePlaybackUrl('u1', 'B')

    db.transactions = []
    clock = 5_000
    await saveOfflineTrack('u1', track('D'), new Blob([wavBytes('D')]), 'audio/wav', 300)
    const saveTransactions = [...db.transactions]
    const saveTxIds = new Set(saveTransactions.map((tx) => tx.txId))

    const remaining = await listOfflineTracks('u1')
    expect(remaining.map((item) => item.trackId).sort()).toEqual(['A', 'B', 'D'])
    expect(remaining.find((item) => item.trackId === 'A')?.pinned).toBe(true)
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === cUrl)).toHaveLength(1)
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === bUrl)).toHaveLength(0)
    expect(saveTransactions.filter((tx) => tx.mode === 'readwrite')).toHaveLength(1)
    expect(saveTransactions.filter((tx) => tx.mode === 'readonly')).toHaveLength(0)
    const writeOps = db.txOps.filter((op) => saveTxIds.has(op.txId) && (op.type === 'put' || op.type === 'delete'))
    expect(writeOps.length).toBeGreaterThanOrEqual(3)
    expect(writeOps.every((op) => op.txId === saveTransactions[0]!.txId)).toBe(true)
  })

  it('aborts atomically without half-deleting victims when write fails or only pinned tracks fill quota', async () => {
    await saveOfflineTrack('u1', track('keep1'), new Blob([wavBytes('k1')]), 'audio/wav', 1_000)
    clock = 2_000
    await saveOfflineTrack('u1', track('victim'), new Blob([wavBytes('v')]), 'audio/wav', 1_000)

    db.failPutForKey = 'u1:new-track'
    db.txOps = []
    await expect(saveOfflineTrack('u1', track('new-track'), new Blob([wavBytes('n')]), 'audio/wav', 200))
      .rejects.toThrow()
    db.failPutForKey = null
    // The oldest candidate's delete was staged inside the transaction before the failure aborted it.
    expect(db.txOps.some((op) => op.type === 'delete' && op.key === 'u1:keep1')).toBe(true)

    const afterAbort = await listOfflineTracks('u1')
    expect(afterAbort.map((item) => item.trackId).sort()).toEqual(['keep1', 'victim'])
    expect(await getOfflineBlob('u1', 'victim')).not.toBeNull()
    expect(await getOfflineBlob('u1', 'new-track')).toBeNull()

    await setOfflinePinned('u1', 'victim', true)
    await expect(saveOfflineTrack('u1', track('extra'), new Blob([wavBytes('e')]), 'audio/wav', 50))
      .rejects.toBeInstanceOf(OfflineStorageError)
    const pinnedRemaining = await listOfflineTracks('u1')
    expect(pinnedRemaining.map((item) => item.trackId).sort()).toEqual(['keep1', 'victim'])
    expect(pinnedRemaining.find((item) => item.trackId === 'victim')?.pinned).toBe(true)
  })

  it('revokes the old cached URL on overwrite, serves new bytes and revokes on removal', async () => {
    const oldBytes = wavBytes('old-content')
    const newBytes = wavBytes('brand-new-content')
    await saveOfflineTrack('u1', track('X'), new Blob([oldBytes]), 'audio/wav', 10_000)
    const firstUrl = await getOfflinePlaybackUrl('u1', 'X')
    expect(firstUrl).not.toBeNull()
    expect(await getOfflinePlaybackUrl('u1', 'X')).toBe(firstUrl)
    expect(createUrlSpy).toHaveBeenCalledTimes(1)

    const meta = await saveOfflineTrack('u1', track('X'), new Blob([newBytes]), 'audio/wav', 10_000)
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === firstUrl)).toHaveLength(1)

    const secondUrl = await getOfflinePlaybackUrl('u1', 'X')
    expect(secondUrl).not.toBe(firstUrl)
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === firstUrl)).toHaveLength(1)

    const storedBlob = await getOfflineBlob('u1', 'X')
    expect(storedBlob).not.toBeNull()
    expect(new Uint8Array(await storedBlob!.arrayBuffer())).toEqual(newBytes)
    const expectedDigest = await crypto.subtle.digest('SHA-256', newBytes)
    const expectedHex = [...new Uint8Array(expectedDigest)].map((v) => v.toString(16).padStart(2, '0')).join('')
    expect(meta.sha256).toBe(expectedHex)

    await removeOfflineTrack('u1', 'X')
    expect(revokeUrlSpy.mock.calls.filter((call) => call[0] === secondUrl)).toHaveLength(1)
    expect(await getOfflinePlaybackUrl('u1', 'X')).toBeNull()
  })

  it('hashes a multi-chunk stream incrementally and matches the one-shot digest without a full arrayBuffer copy', async () => {
    const chunks: Uint8Array[] = []
    // Start with the 16-byte WAV header split mid-signature, then irregular chunk sizes.
    chunks.push(wavBytes('x', 16).subarray(0, 5))
    chunks.push(wavBytes('x', 16).subarray(5))
    chunks.push(wavBytes('y', 7_003))
    chunks.push(wavBytes('z', 19_771))
    chunks.push(wavBytes('tail', 3_911))
    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
    const joined = new Uint8Array(totalLength)
    let offset = 0
    for (const chunk of chunks) {
      joined.set(chunk, offset)
      offset += chunk.byteLength
    }
    let pulls = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[pulls]
        pulls++
        if (!chunk) {
          controller.close()
          return
        }
        controller.enqueue(chunk)
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    })))
    const originalArrayBuffer = Blob.prototype.arrayBuffer
    const fullSizesSeen: number[] = []
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
      if (this.size > 16) fullSizesSeen.push(this.size)
      return originalArrayBuffer.call(this)
    })

    const meta = await saveOfflineTrackFromStream('u1', track('stream-1'), '/api/music/media/stream/stream-1', 100_000)
    const expectedDigest = await crypto.subtle.digest('SHA-256', joined)
    const expectedHex = [...new Uint8Array(expectedDigest)].map((v) => v.toString(16).padStart(2, '0')).join('')

    expect(meta.size).toBe(totalLength)
    expect(meta.sha256).toBe(expectedHex)
    expect(fullSizesSeen).toEqual([])
    expect(pulls).toBeGreaterThanOrEqual(chunks.length)
    expect(await getOfflineBlob('u1', 'stream-1')).not.toBeNull()
    const stored = await getOfflineBlob('u1', 'stream-1')
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(joined)
  })
})
