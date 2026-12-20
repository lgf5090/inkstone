// @vitest-environment jsdom
import 'idb-keyval'

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import type { InknoteLibraryResponse, InknoteNoteResponse } from '@shared/inknote/api'
import type { InknotePageContent } from '@shared/inknote/types'
import {
  cacheNoteAssets,
  collectPageAssetIds,
  deleteCachedNote,
  enqueuePendingPage,
  listPendingPages,
  readCachedAsset,
  readCachedLibrary,
  readCachedNote,
  readCachedRecordings,
  removePendingPage,
  saveCachedAsset,
  saveCachedLibrary,
  saveCachedNote,
  saveCachedRecordings,
  type PendingInknotePage,
} from './offline-library'

interface FakeRequest<T> extends IDBRequest<T> {
  result: T
  error: DOMException | null
}

const stores = new Map<string, Map<IDBValidKey, unknown>>()
const openRequest = {} as IDBOpenDBRequest & { result: typeof database }
const transaction = {
  get oncomplete() {
    return null
  },
  set oncomplete(handler: (() => void) | null) {
    if (handler) queueMicrotask(handler)
  },
  get onerror() {
    return null
  },
  set onerror(_handler: ((event: Event) => void) | null) {},
  get onabort() {
    return null
  },
  set onabort(_handler: ((event: Event) => void) | null) {},
}
const database = {
  objectStoreNames: { contains: (name: string) => stores.has(name) },
  createObjectStore(name: string) {
    stores.set(name, new Map())
  },
  transaction(_storeNames: string | string[], mode?: IDBTransactionMode) {
    const transaction = {
      objectStore(name: string) {
        const rows = stores.get(name)
        if (!rows) throw new Error(`Missing object store ${name}`)
        function request<T>(succeed: () => T): IDBRequest<T> {
          const result = {} as FakeRequest<T>
          queueMicrotask(() => {
            try {
              result.result = succeed()
              result.onsuccess?.(new Event('success'))
            } catch (error) {
              result.error = error instanceof DOMException ? error : new DOMException(String(error), 'DataError')
              result.onerror?.(new Event('error'))
            }
          })
          return result
        }
        return {
          transaction,
          get(key: IDBValidKey) {
            return request<unknown>(() => rows.get(key))
          },
          put(value: unknown, key?: IDBValidKey) {
            const rowKey = key ?? (value as { id?: IDBValidKey }).id
            if (rowKey === undefined) throw new Error('Missing key')
            return request(() => {
              rows.set(rowKey, value)
              return rowKey
            })
          },
          delete(key: IDBValidKey) {
            return request(() => {
              rows.delete(key)
              return undefined
            })
          },
        }
      },
      get oncomplete() {
        return null
      },
      set oncomplete(handler: (() => void) | null) {
        if (handler && mode !== 'readonly') queueMicrotask(handler)
      },
      get onerror() {
        return null
      },
      set onerror(_handler: ((event: Event) => void) | null) {},
      get onabort() {
        return null
      },
      set onabort(_handler: ((event: Event) => void) | null) {},
    }
    return transaction
  },
  close() {},
}

Object.defineProperty(openRequest, 'result', { value: database })
Object.defineProperty(openRequest, 'transaction', { value: transaction })
openRequest.onupgradeneeded = vi.fn(() => {
  database.createObjectStore('keyval')
  database.createObjectStore('kv')
})
vi.stubGlobal('indexedDB', { open: () => openRequest })

function pageContent(assetIds: Array<string | null | undefined>): InknotePageContent {
  return {
    format: 'inknote-page',
    version: 1,
    strokes: [],
    texts: [],
    images: assetIds.map((assetId, index) => ({
      id: `image-${index}`,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      assetId: assetId as string,
      url: `/assets/${String(assetId)}`,
      rot: 0,
    })),
    bg: null,
  }
}

function noteResponse(): InknoteNoteResponse {
  return {
    note: {
      id: 'note-1', notebookId: 'notebook-1', title: 'Offline note', pageCount: 1,
      contentBytes: 20, pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
      paper: { style: 'blank', color: '#ffffff', spacing: 'normal' }, colorTag: null, pinned: false,
      coverAssetId: 'cover-1', coverUrl: '/assets/cover-1', rev: 2, createdAt: 1, updatedAt: 2,
      deletedAt: null,
    },
    pages: [{ id: 'page-1', position: 0, rev: 1, updatedAt: 1, content: pageContent(['image-1', 'image-1']) }],
  }
}

function libraryResponse(): InknoteLibraryResponse {
  return {
    subjects: [{ id: 'subject-1', name: 'Subject', position: 0 }],
    notebooks: [{ id: 'notebook-1', subjectId: 'subject-1', name: 'Notebook', coverColor: '#ffffff', emoji: '', position: 0 }],
    notes: [noteResponse().note],
    settings: { ...DEFAULT_INKNOTE_SETTINGS },
    templates: [],
    counts: { subjects: 1, notebooks: 1, notes: 1 },
  }
}

beforeEach(() => {
  stores.clear()
  stores.set('keyval', new Map())
  stores.set('kv', new Map())
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('Inknote offline library', () => {
  it('waits for a real IndexedDB open request', async () => {
    const opened = vi.fn<() => Promise<void>>()
    globalThis.indexedDB = {
      open: vi.fn(() => {
        const request = {} as IDBOpenDBRequest
        queueMicrotask(() => {
          Object.defineProperty(request, 'result', { value: database })
          request.onsuccess?.(new Event('success'))
        })
        return request
      }),
    } as unknown as IDBFactory
    await import('idb-keyval').then(async ({ set }) => {
      await set('open-check', true)
      opened()
    })
    expect(opened).toHaveBeenCalledOnce()
  })

  it('isolates library, note, asset, recording and pending-page records by user', async () => {
    await saveCachedLibrary('user-1', libraryResponse())
    await saveCachedNote('user-1', 'note-1', noteResponse())
    await saveCachedAsset('user-1', 'asset-1', new Blob(['one'], { type: 'text/plain' }))
    await saveCachedRecordings('user-1', 'note-1', [{
      id: 'recording-1', noteId: 'note-1', title: 'Recording', durationMs: 10,
      audioAssetId: 'asset-1', audioUrl: '/assets/asset-1', peaks: [0.5], createdAt: 1,
    }])
    await enqueuePendingPage('user-1', { id: 'page-local', noteId: 'note-1', afterPageId: null, createdAt: 1 })

    expect(await readCachedLibrary('user-2')).toBeUndefined()
    expect(await readCachedNote('user-2', 'note-1')).toBeUndefined()
    expect(await readCachedAsset('user-2', 'asset-1')).toBeUndefined()
    expect(await readCachedRecordings('user-2', 'note-1')).toBeUndefined()
    expect(await listPendingPages('user-2')).toEqual([])
    expect((await readCachedLibrary('user-1'))?.counts.notes).toBe(1)
    expect((await readCachedNote('user-1', 'note-1'))?.note.title).toBe('Offline note')
    expect(await (await readCachedAsset('user-1', 'asset-1'))?.blob.text()).toBe('one')
    expect((await readCachedRecordings('user-1', 'note-1'))?.recordings[0]?.id).toBe('recording-1')
    expect((await listPendingPages('user-1'))[0]?.id).toBe('page-local')
  })

  it('round-trips notes with savedAt and deletes only the selected user note', async () => {
    const note = noteResponse()
    note.pages[0]!.content.images[0]!.assetId = 'edited-image'
    await saveCachedNote('user-1', note.note.id, note)
    await saveCachedNote('user-2', note.note.id, note)

    const cached = await readCachedNote('user-1', note.note.id)
    expect(cached).toMatchObject(note)
    expect(cached?.savedAt).toEqual(expect.any(Number))
    await deleteCachedNote('user-1', note.note.id)
    expect(await readCachedNote('user-1', note.note.id)).toBeUndefined()
    expect(await readCachedNote('user-2', note.note.id)).toMatchObject(note)
  })

  it('round-trips Blob bytes and metadata', async () => {
    await saveCachedAsset('user-1', 'audio-1', new Blob([new Uint8Array([0, 1, 255])], { type: 'audio/webm' }))
    const cached = await readCachedAsset('user-1', 'audio-1')
    expect(cached?.blob.type).toBe('audio/webm')
    expect(cached?.blob.size).toBe(3)
    expect(new Uint8Array(await cached!.blob.arrayBuffer())).toEqual(new Uint8Array([0, 1, 255]))
    expect(cached?.savedAt).toEqual(expect.any(Number))
  })

  it('deduplicates pending pages by stable id and removes them', async () => {
    const pending: PendingInknotePage = { id: 'local-page-1', noteId: 'note-1', afterPageId: 'page-1', createdAt: 10 }
    await enqueuePendingPage('user-1', pending)
    await enqueuePendingPage('user-1', { ...pending, afterPageId: 'page-2', createdAt: 20 })
    await enqueuePendingPage('user-1', { ...pending, id: 'local-page-2', createdAt: 30 })

    expect(await listPendingPages('user-1')).toEqual([
      { ...pending, afterPageId: 'page-2', createdAt: 10 },
      { ...pending, id: 'local-page-2', createdAt: 30 },
    ])
    await removePendingPage('user-1', pending.id)
    expect(await listPendingPages('user-1')).toEqual([{ ...pending, id: 'local-page-2', createdAt: 30 }])
  })

  it('collects valid image, PDF background, source PDF and cover asset ids once', () => {
    const content = pageContent(['image-1', ' image-1 ', '', '   ', null, undefined])
    content.bg = { kind: 'pdf', assetId: 'pdf-background', url: '/assets/pdf-background', width: 1, height: 1, alpha: 1 }
    const note = {
      ...noteResponse().note,
      coverAssetId: 'cover-1',
      sourcePdf: { assetId: 'source-pdf', url: '/assets/source-pdf', pageCount: 2 },
    }
    expect(collectPageAssetIds(note, [content, pageContent(['cover-1', 'source-pdf'])])).toEqual([
      'cover-1', 'source-pdf', 'image-1', ' image-1 ', 'pdf-background',
    ])
  })

  it('fetches only missing note assets and fails when an asset is absent', async () => {
    const note = noteResponse()
    const fetcher = vi.fn(async () => new Map([
      ['cover-1', new Blob(['cover'])],
      ['image-1', new Blob(['image'])],
    ]))
    await cacheNoteAssets('user-1', note, new Map(), fetcher)
    expect(fetcher.mock.calls.flat()).toEqual(expect.arrayContaining([['cover-1'], ['image-1']]))
    expect(await (await readCachedAsset('user-1', 'cover-1'))?.blob.text()).toBe('cover')
    expect(await (await readCachedAsset('user-1', 'image-1'))?.blob.text()).toBe('image')

    await expect(cacheNoteAssets('user-2', note, new Map())).rejects.toThrow('missing asset')
    await expect(cacheNoteAssets('user-2', note, new Map(), async () => new Map())).rejects.toThrow('could not fetch asset')
    expect(await readCachedAsset('user-2', 'cover-1')).toBeUndefined()
  })

  it('skips assets already stored offline and stops at the byte budget', async () => {
    const note = noteResponse()
    await saveCachedAsset('user-3', 'image-1', new Blob(['image']))
    const fetcher = vi.fn(async () => new Map([['cover-1', new Blob(['cover'])] ]))
    await cacheNoteAssets('user-3', note, new Map(), fetcher)
    expect(fetcher.mock.calls.flat()).toEqual([['cover-1']])
    expect(await (await readCachedAsset('user-3', 'cover-1'))?.blob.text()).toBe('cover')

    const big = noteResponse()
    big.note.coverAssetId = null
    big.pages[0]!.content = pageContent(['asset-a', 'asset-b'])
    const budgetFetcher = vi.fn(async ([assetId]: readonly string[]) => new Map([
      [assetId, new Blob([assetId === 'asset-a' ? 'aa' : 'bbbb'])],
    ]))
    await cacheNoteAssets('user-4', big, new Map(), budgetFetcher, { concurrency: 1, maxBytes: 5 })
    expect(await readCachedAsset('user-4', 'asset-a')).toBeDefined()
    expect(await readCachedAsset('user-4', 'asset-b')).toBeUndefined()
  })
})
