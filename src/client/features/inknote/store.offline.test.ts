// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteLibraryResponse, InknoteNoteResponse } from '@shared/inknote/api'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { emptyPageContent } from '@shared/inknote/parse'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { ApiError } from '../../lib/api'

const mocks = vi.hoisted(() => ({
  library: vi.fn(),
  settings: vi.fn(),
  templates: vi.fn(),
  note: vi.fn(),
  createPage: vi.fn(),
  savePage: vi.fn(),
  recordings: vi.fn(),
  uploadAsset: vi.fn(),
  createSnapshot: vi.fn(),
  readCachedLibrary: vi.fn(),
  readCachedNote: vi.fn(),
  listPendingPages: vi.fn(),
  enqueuePendingPage: vi.fn(),
  removePendingPage: vi.fn(),
  saveCachedNote: vi.fn(),
  saveCachedLibrary: vi.fn(),
  saveCachedAsset: vi.fn(),
  saveCachedRecordings: vi.fn(),
  cacheNoteAssets: vi.fn(),
  deleteCachedNote: vi.fn(),
  readCachedRecordings: vi.fn(),
}))

vi.mock('./api', () => ({
  inknoteApi: {
    library: mocks.library,
    settings: mocks.settings,
    templates: mocks.templates,
    note: mocks.note,
    createPage: mocks.createPage,
    savePage: mocks.savePage,
    recordings: mocks.recordings,
    uploadAsset: mocks.uploadAsset,
    createSnapshot: mocks.createSnapshot,
  },
}))

vi.mock('./engine/renderer', () => ({ renderPageToCanvas: () => null }))

vi.mock('./offline-library', () => ({
  cacheNoteAssets: mocks.cacheNoteAssets,
  deleteCachedNote: mocks.deleteCachedNote,
  enqueuePendingPage: mocks.enqueuePendingPage,
  listPendingPages: mocks.listPendingPages,
  readCachedLibrary: mocks.readCachedLibrary,
  readCachedNote: mocks.readCachedNote,
  readCachedRecordings: mocks.readCachedRecordings,
  removePendingPage: mocks.removePendingPage,
  saveCachedAsset: mocks.saveCachedAsset,
  saveCachedLibrary: mocks.saveCachedLibrary,
  saveCachedNote: mocks.saveCachedNote,
  saveCachedRecordings: mocks.saveCachedRecordings,
}))

vi.mock('../../store/session', () => ({
  useSession: { getState: () => ({ user: { id: 'user-1' } }) },
}))

function note(): InknoteNoteMeta {
  return {
    id: 'n1', notebookId: 'b1', title: 'Offline', pageCount: 1, contentBytes: 10,
    pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
    paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
    coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
  }
}

function page(id = 'p1', position = 0): InknotePage {
  return { id, position, rev: 1, updatedAt: 1, content: emptyPageContent() }
}

function noteResponse(): InknoteNoteResponse {
  return { note: { ...note(), pageCount: 2 }, pages: [page(), page('p2', 1)] }
}

function cachedLibrary(): InknoteLibraryResponse {
  const response = noteResponse()
  return {
    subjects: [],
    notebooks: [{ id: 'b1', subjectId: 's1', name: 'Book', coverColor: '#ffffff', emoji: '', position: 0 }],
    notes: [response.note],
    settings: { ...DEFAULT_INKNOTE_SETTINGS },
    templates: [],
    counts: { subjects: 0, notebooks: 1, notes: 1 },
  }
}

async function loaded() {
  const { useInknoteStore } = await import('./store')
  const response = noteResponse()
  useInknoteStore.setState({
    note: response.note,
    pages: response.pages,
    activePageId: 'p1',
    activePageIndex: 0,
    library: {
      subjects: cachedLibrary().subjects,
      notebooks: cachedLibrary().notebooks,
      notes: [response.note],
      settings: { ...DEFAULT_INKNOTE_SETTINGS },
      templates: [],
    },
    initialized: true,
    loading: false,
    opening: false,
    conflicts: {},
    drafts: {},
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    offlineCacheError: false,
  })
  return useInknoteStore
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true })
  mocks.library.mockResolvedValue(cachedLibrary())
  mocks.settings.mockResolvedValue({ config: { ...DEFAULT_INKNOTE_SETTINGS }, updatedAt: 1 })
  mocks.templates.mockResolvedValue({ templates: [] })
  mocks.note.mockResolvedValue(noteResponse())
  mocks.recordings.mockResolvedValue({ recordings: [] })
  mocks.cacheNoteAssets.mockResolvedValue(undefined)
  mocks.saveCachedNote.mockResolvedValue(undefined)
  mocks.saveCachedLibrary.mockResolvedValue(undefined)
  mocks.saveCachedAsset.mockResolvedValue(undefined)
  mocks.saveCachedRecordings.mockResolvedValue(undefined)
  mocks.listPendingPages.mockResolvedValue([])
  mocks.enqueuePendingPage.mockResolvedValue(undefined)
  mocks.removePendingPage.mockResolvedValue(undefined)
  mocks.createPage.mockResolvedValue(page('server-page', 2))
  mocks.savePage.mockResolvedValue({ rev: 2, updatedAt: 2, searchText: '', dropped: 0 })
})

describe('Inknote offline store', () => {
  it('boots from the cached library when the network is unavailable', async () => {
    const store = await loaded()
    mocks.library.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    mocks.settings.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    mocks.templates.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    mocks.readCachedLibrary.mockResolvedValue({ ...cachedLibrary(), savedAt: 1 })
    await store.getState().bootstrap()
    expect(store.getState().initialized).toBe(true)
    expect(store.getState().library?.notes[0]?.title).toBe('Offline')
    expect(store.getState().saveState).toBe('offline')
  })

  it('opens a cached note when the network request fails', async () => {
    const store = await loaded()
    mocks.note.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    mocks.readCachedNote.mockResolvedValue({ ...noteResponse(), savedAt: 1 })
    await store.getState().openNote('n1')
    expect(store.getState().note?.id).toBe('n1')
    expect(store.getState().pages).toHaveLength(2)
    expect(store.getState().saveState).toBe('offline')
  })

  it('queues an offline page with a stable id and replays it once', async () => {
    const store = await loaded()
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
    mocks.createPage.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    await store.getState().createPage('p1')
    const localId = store.getState().activePageId!
    expect(localId).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/)
    expect(store.getState().pages).toHaveLength(3)
    expect(mocks.enqueuePendingPage).toHaveBeenCalledWith('user-1', expect.objectContaining({ id: localId, noteId: 'n1', afterPageId: 'p1' }))

    mocks.listPendingPages.mockResolvedValue([{ id: localId, noteId: 'n1', afterPageId: 'p1', createdAt: 1 }])
    mocks.createPage.mockResolvedValue(page(localId, 1))
    await store.getState().replayOfflineDrafts()
    expect(mocks.createPage).toHaveBeenCalledTimes(2)
    expect(mocks.createPage).toHaveBeenLastCalledWith('n1', { id: localId, afterPageId: 'p1' })
    expect(mocks.removePendingPage).toHaveBeenCalledWith('user-1', localId)

    mocks.listPendingPages.mockResolvedValue([])
    await store.getState().replayOfflineDrafts()
    expect(mocks.createPage).toHaveBeenCalledTimes(2)
  })
})
