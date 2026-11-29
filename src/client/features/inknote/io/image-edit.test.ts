import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteAsset, InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { emptyPageContent } from '@shared/inknote/parse'
import { useInknoteStore } from '../store'
import { commitImageAsset } from './operations'

const mocks = vi.hoisted(() => ({ savePage: vi.fn() }))
vi.mock('../api', () => ({ inknoteApi: { savePage: mocks.savePage } }))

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
  mocks.savePage.mockResolvedValue({ rev: 2, updatedAt: 2 })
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
