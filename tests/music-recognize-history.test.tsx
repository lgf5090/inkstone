// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicRecognizeResponse } from '../src/shared/music/recognize'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicText } from '../src/client/features/music/components/labels'
import { RecognizeMusicDialog } from '../src/client/features/music/components/RecognizeMusicDialog'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import {
  RECOGNIZE_HISTORY_LIMIT,
  clearRecognizeHistory,
  listRecognizeHistory,
  saveRecognizeHistory,
} from '../src/client/features/music/recognize-history'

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
  private readonly store: FakeObjectStore

  constructor(private readonly data: Map<string, unknown>) {
    this.store = new FakeObjectStore(this)
  }

  objectStore(): FakeObjectStore {
    return this.store
  }

  enqueue(operation: () => void): void {
    this.operations.push(operation)
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => this.flush())
  }

  private flush(): void {
    while (this.operations.length > 0) {
      this.operations.shift()!()
    }
    this.oncomplete?.()
  }

  readAll(): unknown[] {
    return [...this.data.values()]
  }
}

class FakeObjectStore {
  constructor(private readonly transaction: FakeTransaction) {}

  put(value: Record<string, unknown>): FakeRequest {
    const request = new FakeRequest()
    this.transaction.enqueue(() => {
      const key = String(value.id)
      const stored = structuredClone(value)
      const data = (this.transaction as unknown as { data: Map<string, unknown> }).data
      data.set(key, stored)
      request.result = key
      request.onsuccess?.()
    })
    return request
  }

  getAll(): FakeRequest {
    const request = new FakeRequest()
    this.transaction.enqueue(() => {
      request.result = this.transaction.readAll()
      request.onsuccess?.()
    })
    return request
  }

  delete(key: string): FakeRequest {
    const request = new FakeRequest()
    this.transaction.enqueue(() => {
      const data = (this.transaction as unknown as { data: Map<string, unknown> }).data
      data.delete(key)
      request.onsuccess?.()
    })
    return request
  }

  clear(): FakeRequest {
    const request = new FakeRequest()
    this.transaction.enqueue(() => {
      const data = (this.transaction as unknown as { data: Map<string, unknown> }).data
      data.clear()
      request.onsuccess?.()
    })
    return request
  }
}

function createFakeIndexedDB(): IDBFactory & { data: Map<string, unknown> } {
  const stores = new Map<string, Map<string, unknown>>()
  const data = new Map<string, unknown>()
  stores.set('history', data)
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction: () => new FakeTransaction(data),
  }
  return {
    data,
    open: () => {
      const request: {
        result: unknown
        error: DOMException | null
        onupgradeneeded: (() => void) | null
        onsuccess: (() => void) | null
        onerror: (() => void) | null
        onblocked: (() => void) | null
      } = {
        result: database,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      }
      queueMicrotask(() => {
        request.onupgradeneeded?.()
        request.onsuccess?.()
      })
      return request
    },
  } as unknown as IDBFactory & { data: Map<string, unknown> }
}

const candidateTrack: MusicTrack = {
  id: 'track-hit-1',
  provider: 'netease',
  providerId: '9001',
  kind: 'song',
  title: 'Recognized Song',
  artists: [{ id: 'a1', name: 'Recognized Artist' }],
  album: 'Recognized Album',
  albumId: '',
  coverUrl: '',
  coverKey: '',
  durationMs: 214_000,
  format: 'mp3',
  bitrate: null,
  size: null,
  sha256: '',
  r2Key: null,
  source: 'netease',
  sourceQuality: '',
  createdAt: 1,
  updatedAt: 1,
}

function matchedResponse(title = 'Recognized Song'): MusicRecognizeResponse {
  return {
    matched: true,
    best: { title, artist: 'Recognized Artist', album: 'Recognized Album', cover: '' },
    candidates: [{ source: 'netease', track: { ...candidateTrack, title }, score: 160 }],
    durationMs: 214_000,
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null
const fakeIndexedDB = createFakeIndexedDB()

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  vi.stubGlobal('indexedDB', fakeIndexedDB)
  await clearRecognizeHistory()
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('recognition history and honest ambient-only UX (F-07)', () => {
  it('keeps the newest 50 entries in IndexedDB and clears them on demand', async () => {
    for (let index = 0; index < RECOGNIZE_HISTORY_LIMIT + 5; index += 1) {
      await saveRecognizeHistory(matchedResponse(`Song ${index}`), index % 2 === 0 ? 'microphone' : 'file')
    }
    const entries = await listRecognizeHistory()
    expect(entries).toHaveLength(RECOGNIZE_HISTORY_LIMIT)
    expect(entries[0]?.result.best?.title).toBe(`Song ${RECOGNIZE_HISTORY_LIMIT + 4}`)
    expect(entries.some((entry) => entry.result.best?.title === 'Song 0')).toBe(false)
    expect(new Set(entries.map((entry) => entry.result.best?.title)).size).toBe(RECOGNIZE_HISTORY_LIMIT)

    const first = await listRecognizeHistory()
    await clearRecognizeHistory()
    expect(first.length).toBeGreaterThan(0)
    expect(await listRecognizeHistory()).toEqual([])
  })

  it('shows recent entries, replays candidates and explains ambient-only limits in the dialog', async () => {
    await saveRecognizeHistory(matchedResponse('History Hit'), 'microphone')
    const playTrack = vi.fn(async () => true)
    vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockImplementation(playTrack)
    rendered = renderElement(createElement(RecognizeMusicDialog, { open: true, onClose: vi.fn() }))
    await flush()

    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.textContent).toContain(musicText('music.recognize.ambient_only'))
    expect(dialog.textContent).toContain(musicText('music.recognize.humming_unavailable'))
    expect(dialog.textContent).toContain(musicText('music.recognize.history'))
    expect(dialog.textContent).toContain('History Hit - Recognized Artist')

    const view = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.recognize.history_view'))
    expect(view).toBeTruthy()
    act(() => view!.click())
    expect(dialog.textContent).toContain('History Hit')

    const play = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.recognize.play'))
    expect(play).toBeTruthy()
    act(() => play!.click())
    expect(playTrack).toHaveBeenCalledWith(expect.objectContaining({ title: 'History Hit' }))

    const clear = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.recognize.history_clear'))
    expect(clear).toBeTruthy()
    act(() => clear!.click())
    await flush()
    expect(dialog.textContent).not.toContain(musicText('music.recognize.history'))
    expect(await listRecognizeHistory()).toEqual([])
  })
})
