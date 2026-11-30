import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteAsset, InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { emptyPageContent } from '@shared/inknote/parse'
import { useInknoteStore } from '../store'
import { commitImageAsset, insertImage } from './operations'
import { inknoteTextDefaults } from '../tool-state'
import { ApiError } from '../../../lib/api'

const mocks = vi.hoisted(() => ({ savePage: vi.fn(), uploadAsset: vi.fn() }))
vi.mock('../api', () => ({ inknoteApi: { savePage: mocks.savePage, uploadAsset: mocks.uploadAsset } }))

const note: InknoteNoteMeta = {
  id: 'note-1', notebookId: 'book-1', title: 'Images', pageCount: 2, contentBytes: 0,
  pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
  paper: { style: 'blank', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
  coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
}

function imagePage(id: string): InknotePage {
  const content = emptyPageContent()
  content.images.push({ id: 'image-1', x: 0.2, y: 0.2, w: 0.3, h: 0.2, assetId: 'old', url: '/old', rot: 0 })
  return { id, position: id === 'page-1' ? 0 : 1, content, rev: 1, updatedAt: 1 }
}

const asset: InknoteAsset = {
  id: 'new', kind: 'image', filename: 'new.png', mime: 'image/png', size: 10,
  width: 100, height: 100, url: '/new', createdAt: 2,
}

beforeEach(() => {
  localStorage.clear()
  mocks.savePage.mockReset()
  mocks.uploadAsset.mockReset()
  mocks.savePage.mockResolvedValue({ rev: 2, updatedAt: 2 })
  mocks.uploadAsset.mockResolvedValue(asset)
  useInknoteStore.setState({
    note,
    pages: [imagePage('page-1'), imagePage('page-2')],
    activePageId: 'page-2',
    activePageIndex: 1,
    undoStack: [],
    redoStack: [],
    applyingHistory: false,
    replaying: false,
    saveState: 'idle',
    saveError: null,
    conflicts: {},
    drafts: {},
  })
})

describe('image insertion', () => {
  it('inserts immutably with history and preserves the source aspect ratio', async () => {
    const original = useInknoteStore.getState().pages[0]!.content
    mocks.uploadAsset.mockResolvedValue({ ...asset, width: 400, height: 100 })
    await expect(insertImage(new File(['x'], 'wide.png', { type: 'image/png' }), note, useInknoteStore.getState().pages[0]!, 'layer-1')).resolves.toBe(true)

    const state = useInknoteStore.getState()
    expect(original.images).toHaveLength(1)
    expect(state.pages[0]!.content.images).toHaveLength(2)
    const inserted = state.pages[0]!.content.images[1]!
    expect(inserted.w / inserted.h).toBeCloseTo(4)
    expect(inserted.w).toBeLessThanOrEqual(0.44)
    expect(inserted.h).toBeLessThanOrEqual(0.3)
    expect(inserted.layer).toBe('layer-1')
    expect(state.undoStack.at(-1)).toMatchObject({ kind: 'content', pageId: 'page-1', label: 'image' })
  })

  it('fits a portrait image by height', async () => {
    mocks.uploadAsset.mockResolvedValue({ ...asset, width: 100, height: 400 })
    await expect(insertImage(new File(['x'], 'tall.png', { type: 'image/png' }), note, useInknoteStore.getState().pages[0]!)).resolves.toBe(true)
    const inserted = useInknoteStore.getState().pages[0]!.content.images[1]!
    expect(inserted.w / inserted.h).toBeCloseTo(0.25)
    expect(inserted.h).toBeCloseTo(0.3)
  })

  it('does not insert into another note after an asynchronous upload', async () => {
    mocks.uploadAsset.mockImplementation(async () => {
      useInknoteStore.setState({ note: { ...note, id: 'note-2' } })
      return asset
    })
    await expect(insertImage(new File(['x'], 'x.png', { type: 'image/png' }), note, useInknoteStore.getState().pages[0]!)).resolves.toBe(false)
    expect(useInknoteStore.getState().pages[0]!.content.images).toHaveLength(1)
    expect(mocks.savePage).not.toHaveBeenCalled()
  })

  it('reports a failed save while keeping the insertion in history', async () => {
    mocks.savePage.mockRejectedValue(new ApiError(0, 'offline', 'Offline'))
    await expect(insertImage(new File(['x'], 'x.png', { type: 'image/png' }), note, useInknoteStore.getState().pages[0]!)).resolves.toBe(false)
    expect(useInknoteStore.getState().pages[0]!.content.images).toHaveLength(2)
    expect(useInknoteStore.getState().undoStack.at(-1)?.kind).toBe('content')
  })

  it('appends assistant text immutably through the same history path', async () => {
    const original = useInknoteStore.getState().pages[0]!.content
    const item = { ...inknoteTextDefaults(), id: 'assistant-1', x: 0.1, y: 0.1, w: 0.5, h: 0.1, text: 'Answer' }
    await expect(useInknoteStore.getState().appendText('page-1', [item])).resolves.toBe(true)
    expect(original.texts).toHaveLength(0)
    expect(useInknoteStore.getState().pages[0]!.content.texts[0]?.text).toBe('Answer')
    expect(useInknoteStore.getState().undoStack.at(-1)).toMatchObject({ kind: 'content', pageId: 'page-1', label: 'assistant' })
  })
})

describe('commitImageAsset', () => {
  it('updates the owning page and history even when another page is active', async () => {
    await expect(commitImageAsset(note.id, 'page-1', 'image-1', asset)).resolves.toBe(true)

    const state = useInknoteStore.getState()
    expect(state.pages[0]!.content.images[0]).toMatchObject({ assetId: 'new', url: '/new' })
    expect(state.pages[1]!.content.images[0]).toMatchObject({ assetId: 'old', url: '/old' })
    const entry = state.undoStack.at(-1)
    expect(entry?.kind).toBe('content')
    if (entry?.kind === 'content') expect(entry.pageId).toBe('page-1')
    expect(mocks.savePage).toHaveBeenCalledWith(note.id, 'page-1', expect.any(String), 1)
  })

  it('does not write into a different note after an asynchronous upload', async () => {
    useInknoteStore.setState({ note: { ...note, id: 'note-2' } })
    await expect(commitImageAsset(note.id, 'page-1', 'image-1', asset)).resolves.toBe(false)
    expect(useInknoteStore.getState().pages[0]!.content.images[0]?.assetId).toBe('old')
    expect(mocks.savePage).not.toHaveBeenCalled()
  })
})
