// @vitest-environment jsdom
/** Saving must write only changed pages, and an edit made during a request must still reach the server. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { emptyPageContent, serializePageContent } from '@shared/inknote/parse'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { ApiError } from '../../lib/api'

const mocks = vi.hoisted(() => ({
  savePage: vi.fn(),
  copyPage: vi.fn(),
  uploadAsset: vi.fn(),
  createSnapshot: vi.fn(),
  library: vi.fn(),
  settings: vi.fn(),
  templates: vi.fn(),
  saveSettings: vi.fn(),
  createNote: vi.fn(),
  duplicateNote: vi.fn(),
  deleteNote: vi.fn(),
  deletePage: vi.fn(),
}))

vi.mock('./api', () => ({
  inknoteApi: {
    savePage: mocks.savePage,
    copyPage: mocks.copyPage,
    uploadAsset: mocks.uploadAsset,
    createSnapshot: mocks.createSnapshot,
    library: mocks.library,
    settings: mocks.settings,
    templates: mocks.templates,
    saveSettings: mocks.saveSettings,
    createNote: mocks.createNote,
    duplicateNote: mocks.duplicateNote,
    deleteNote: mocks.deleteNote,
    deletePage: mocks.deletePage,
  },
}))

vi.mock('./engine/renderer', () => ({ renderPageToCanvas: () => null }))

vi.mock('./offline-library', () => ({
  cacheNoteAssets: vi.fn(async () => {}),
  deleteCachedNote: vi.fn(async () => {}),
  enqueuePendingPage: vi.fn(async () => {}),
  listPendingPages: vi.fn(async () => []),
  readCachedLibrary: vi.fn(async () => undefined),
  readCachedNote: vi.fn(async () => undefined),
  readCachedRecordings: vi.fn(async () => undefined),
  removePendingPage: vi.fn(async () => {}),
  saveCachedAsset: vi.fn(async () => {}),
  saveCachedLibrary: vi.fn(async () => {}),
  saveCachedNote: vi.fn(async () => {}),
  saveCachedRecordings: vi.fn(async () => {}),
}))

function note(): InknoteNoteMeta {
  return {
    id: 'n1', notebookId: 'b1', title: 'Note', pageCount: 2, contentBytes: 10,
    pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
    paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
    coverAssetId: 'cover-test', coverUrl: '/cover-test', rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
  }
}

function page(id: string, position: number): InknotePage {
  return { id, position, rev: 1, updatedAt: 1, content: emptyPageContent() }
}

async function loaded() {
  const { useInknoteStore } = await import('./store')
  useInknoteStore.setState({
    note: note(),
    pages: [page('p1', 0), page('p2', 1)],
    activePageId: 'p1',
    activePageIndex: 0,
    library: {
      subjects: [], notebooks: [], notes: [note()], templates: [],
      settings: { ...DEFAULT_INKNOTE_SETTINGS },
    },
    initialized: true,
    loading: false,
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
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['asset']))))
  mocks.savePage.mockReset()
  mocks.createSnapshot.mockReset()
  mocks.copyPage.mockReset()
  mocks.uploadAsset.mockReset()
  mocks.createSnapshot.mockReset()
  mocks.library.mockReset()
  mocks.savePage.mockImplementation(async (_noteId: string, _pageId: string, _content: string, baseRev: number) => ({
    rev: baseRev + 1,
    updatedAt: Date.now(),
    searchText: '',
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('page saving', () => {
  it('stores a sticker as an image asset with its emoji label', async () => {
    const store = await loaded()
    const saved = await store.getState().insertImageAsset('n1', 'p1', {
      id: 'asset-1', kind: 'image', filename: 'sticker.png', mime: 'image/png', size: 10,
      width: 256, height: 256, url: '/api/inknote/assets/asset-1', createdAt: 1,
    }, null, '⭐')
    expect(saved).toBe(true)
    expect(store.getState().pages[0]!.content.images[0]).toMatchObject({ assetId: 'asset-1', sticker: '⭐' })
    expect(mocks.savePage).toHaveBeenCalledTimes(1)
  })

  it('writes only the pages that changed', async () => {
    const store = await loaded()
    await store.getState().saveAll()
    expect(mocks.savePage).not.toHaveBeenCalled()

    store.getState().touchPage()
    await store.getState().savePage('p1')
    expect(mocks.savePage).toHaveBeenCalledTimes(1)

    await store.getState().saveAll()
    expect(mocks.savePage).toHaveBeenCalledTimes(1)

    store.getState().replacePageContent('p2', emptyPageContent())
    await store.getState().saveAll()
    expect(mocks.savePage).toHaveBeenCalledTimes(2)
    expect(mocks.savePage.mock.calls[1]![1]).toBe('p2')
  })

  it('saves again when content changes while a request is in flight', async () => {
    const store = await loaded()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    mocks.savePage.mockImplementation(async (_noteId: string, _pageId: string, content: string, baseRev: number) => {
      await gate
      return { rev: baseRev + 1, updatedAt: Date.now(), searchText: content.length > 0 ? 'later' : '' }
    })
    store.getState().touchPage()
    const first = store.getState().savePage('p1')
    const page = store.getState().pages[0]!
    page.content.texts.push({
      id: 't1', x: 0, y: 0, w: 0.5, h: 0.1, text: 'later', fontSize: 26, color: '#1e293b',
      align: 'left', bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
    })
    store.getState().touchPage()
    release()
    await first
    expect(mocks.savePage).toHaveBeenCalledTimes(2)
    expect(mocks.savePage.mock.calls[1]![2]).toContain('later')
    await store.getState().saveAll()
  })

  it('reports a failed saveAll instead of success', async () => {
    const store = await loaded()
    mocks.savePage.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    store.getState().touchPage()
    await expect(store.getState().saveAll()).resolves.toBe(false)
  })

  it('advances the thumbnail content version only when the first page changes', async () => {
    const store = await loaded()
    store.getState().touchPage()
    await store.getState().savePage('p1')
    const firstVersion = store.getState().library?.notes[0]?.contentVersion
    expect(firstVersion).toBeGreaterThan(0)
    store.getState().replacePageContent('p2', emptyPageContent())
    await store.getState().savePage('p2')
    expect(store.getState().library?.notes[0]?.contentVersion).toBe(firstVersion)
  })

  it('persists automatic backup failures and clears them after a successful retry', async () => {
    const store = await loaded()
    mocks.createSnapshot.mockRejectedValue(new ApiError(500, 'internal', 'Backup unavailable'))
    await expect(store.getState().retryAutoSnapshot()).resolves.toBe(false)
    expect(store.getState().backupError).toContain('Backup unavailable')
    expect(JSON.parse(localStorage.getItem('inknote-backup-error')!)).toMatchObject({ message: 'Backup unavailable' })

    mocks.createSnapshot.mockResolvedValue({ id: 'snapshot' })
    await expect(store.getState().retryAutoSnapshot()).resolves.toBe(true)
    expect(store.getState().backupError).toBeNull()
    expect(localStorage.getItem('inknote-backup-error')).toBeNull()
  })

  it('does not copy a page whose latest save failed', async () => {
    const store = await loaded()
    mocks.savePage.mockRejectedValue(new ApiError(0, 'offline', 'No connection'))
    store.getState().touchPage()
    await expect(store.getState().copyPageTo('n2', 'p1')).rejects.toThrow()
    expect(mocks.copyPage).not.toHaveBeenCalled()
  })

  it('keeps a conflict visible instead of reporting the page saved', async () => {
    const store = await loaded()
    mocks.savePage.mockRejectedValue(new ApiError(409, 'conflict', 'Changed elsewhere', {
      current: {
        content: serializePageContent({
          ...emptyPageContent(),
          texts: [{
            id: 'remote', x: 0, y: 0, w: 0.5, h: 0.1, text: 'remote', fontSize: 26, color: '#1e293b',
            align: 'left', bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
          }],
        }),
        rev: 2,
        updatedAt: 2,
      },
    }))
    store.getState().touchPage()
    expect(await store.getState().savePage('p1')).toBe(false)
    expect(store.getState().saveState).toBe('conflict')
    expect(store.getState().conflicts.p1?.rev).toBe(2)
    expect(store.getState().drafts.p1).toBeDefined()
  })

  it('treats a repeated save with identical server content as synced', async () => {
    const store = await loaded()
    const content = serializePageContent(store.getState().pages[0]!.content)
    mocks.savePage.mockRejectedValue(new ApiError(409, 'conflict', 'Changed elsewhere', {
      current: { content, rev: 2, updatedAt: 2 },
    }))
    store.getState().touchPage()
    expect(await store.getState().savePage('p1')).toBe(true)
    expect(store.getState().saveState).toBe('saved')
    expect(store.getState().pages[0]?.rev).toBe(2)
    expect(store.getState().drafts.p1).toBeUndefined()
  })

  it('keeps a local draft and reports offline when a save fails', async () => {
    const store = await loaded()
    mocks.savePage.mockRejectedValue(new ApiError(0, 'offline', 'No connection'))
    store.getState().touchPage()
    const saved = await store.getState().savePage('p1')
    expect(saved).toBe(false)
    expect(store.getState().saveState).toBe('offline')
    expect(store.getState().drafts.p1).toBeDefined()
    const raw = localStorage.getItem('inknote-draft:n1:p1')
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw!)).toMatchObject({ offline: true })
    expect(serializePageContent(store.getState().pages[0]!.content)).toBe(JSON.parse(raw!).content)
  })

  it('flushes unsaved edits of the open note before creating a new note', async () => {
    const store = await loaded()
    const created = { ...note(), id: 'n2', notebookId: 'b1' }
    mocks.createNote.mockResolvedValue({ note: created, pages: [page('p3', 0)] })
    store.getState().pages[0]!.content.texts.push({
      id: 't1', x: 0, y: 0, w: 0.5, h: 0.1, text: 'last stroke', fontSize: 26, color: '#1e293b',
      align: 'left', bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
    })
    store.getState().touchPage()
    await store.getState().createNote('b1', 'New note')
    expect(mocks.savePage).toHaveBeenCalledTimes(1)
    expect(mocks.savePage.mock.calls[0]![0]).toBe('n1')
    expect(mocks.savePage.mock.calls[0]![1]).toBe('p1')
    expect(mocks.savePage.mock.calls[0]![2]).toContain('last stroke')
    expect(mocks.savePage.mock.invocationCallOrder[0]!).toBeLessThan(mocks.createNote.mock.invocationCallOrder[0]!)
    expect(store.getState().note?.id).toBe('n2')
    expect(store.getState().saveState).toBe('saved')
    // Nothing left over from the previous note should be saved against the new note id.
    await store.getState().saveAll()
    expect(mocks.savePage).toHaveBeenCalledTimes(1)
  })

  it('flushes unsaved edits before duplicating the open note', async () => {
    const store = await loaded()
    const copy = { ...note(), id: 'n3' }
    mocks.duplicateNote.mockResolvedValue({ note: copy, pages: [page('p4', 0)] })
    store.getState().touchPage()
    await store.getState().duplicateNote('n1')
    expect(mocks.savePage).toHaveBeenCalledTimes(1)
    expect(mocks.savePage.mock.invocationCallOrder[0]!).toBeLessThan(mocks.duplicateNote.mock.invocationCallOrder[0]!)
    expect(store.getState().note?.id).toBe('n3')
    await store.getState().saveAll()
    expect(mocks.savePage).toHaveBeenCalledTimes(1)
  })

  it('records failed page and note actions as error state instead of rejecting', async () => {
    const store = await loaded()
    mocks.deletePage.mockRejectedValue(new ApiError(500, 'internal', 'Delete unavailable'))
    const pages = store.getState().pages
    await expect(store.getState().deletePage('p2')).resolves.toBe(false)
    expect(store.getState().error).toBe('Delete unavailable')
    expect(store.getState().pages).toBe(pages)

    mocks.deleteNote.mockRejectedValue(new ApiError(500, 'internal', 'Trash unavailable'))
    const library = store.getState().library
    await expect(store.getState().deleteNote('n1')).resolves.toBe(false)
    expect(store.getState().error).toBe('Trash unavailable')
    expect(store.getState().library).toBe(library)
    expect(store.getState().note?.id).toBe('n1')

    mocks.duplicateNote.mockRejectedValue(new ApiError(500, 'internal', 'Copy failed'))
    await expect(store.getState().duplicateNote('n1')).resolves.toBeNull()
    expect(store.getState().error).toBe('Copy failed')
    expect(store.getState().note?.id).toBe('n1')
  })
})
