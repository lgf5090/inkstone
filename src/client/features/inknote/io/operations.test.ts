import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteNoteMeta, InknotePage, InknotePageContent } from '@shared/inknote/types'
import { emptyPageContent } from '@shared/inknote/parse'
import { setLocale } from '../../../lib/i18n'
import { clearImageCache } from '../engine/renderer'
import { exportNotebookFile, exportPagePng, exportPdf } from './operations'

const mocks = vi.hoisted(() => ({
  downloadBlob: vi.fn(),
  renderPageToCanvas: vi.fn(),
  note: vi.fn(),
  library: vi.fn(),
}))

vi.mock('../../../lib/export-note', () => ({
  downloadBlob: mocks.downloadBlob,
  safeFileName: (value: string) => value,
}))

vi.mock('../api', () => ({
  inknoteApi: { note: mocks.note, library: mocks.library },
}))

vi.mock('../store', () => ({
  useInknoteStore: { getState: () => ({}) },
}))

vi.mock('../engine/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../engine/renderer')>()
  return { ...actual, renderPageToCanvas: mocks.renderPageToCanvas }
})

class ControlledImage {
  static instances: ControlledImage[] = []
  onload: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  src = ''

  constructor() {
    ControlledImage.instances.push(this)
  }

  load(): void {
    this.onload?.(new Event('load'))
  }

  fail(): void {
    this.onerror?.(new Event('error'))
  }
}

function note(): InknoteNoteMeta {
  return {
    id: 'n1', notebookId: 'b1', title: 'Note', pageCount: 2, contentBytes: 10,
    pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
    paper: { style: 'blank', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
    coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
  }
}

function page(position: number, content: InknotePageContent = emptyPageContent()): InknotePage {
  return { id: `p${position + 1}`, position, rev: 1, updatedAt: 1, content }
}

function imagePage(url: string): InknotePage {
  const content = emptyPageContent()
  content.images.push({ id: 'i1', x: 0.1, y: 0.1, w: 0.2, h: 0.2, assetId: 'a1', url, rot: 0 })
  return page(0, content)
}

function renderedCanvas(): HTMLCanvasElement {
  return {
    width: 1224,
    height: 1584,
    toBlob: (callback: BlobCallback, type = 'image/jpeg') => callback(new Blob(['image'], { type })),
  } as unknown as HTMLCanvasElement
}

beforeAll(async () => {
  await setLocale('en-US', false)
})

beforeEach(() => {
  mocks.downloadBlob.mockReset()
  mocks.renderPageToCanvas.mockReset()
  mocks.renderPageToCanvas.mockReturnValue(renderedCanvas())
  mocks.note.mockReset()
  mocks.library.mockReset()
  ControlledImage.instances = []
  clearImageCache()
  vi.stubGlobal('Image', ControlledImage)
})

afterEach(() => {
  clearImageCache()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Inknote media-safe export', () => {
  it('waits for a cold image before rendering a PNG', async () => {
    const pending = exportPagePng(note(), imagePage('/api/inknote/assets/a1'), { fontFamily: 'system' })

    expect(ControlledImage.instances).toHaveLength(1)
    expect(mocks.renderPageToCanvas).not.toHaveBeenCalled()

    ControlledImage.instances[0]!.load()
    await pending

    expect(mocks.renderPageToCanvas).toHaveBeenCalledTimes(1)
    expect(mocks.downloadBlob).toHaveBeenCalledWith('Note-p1.png', expect.any(Blob))
    expect(mocks.downloadBlob.mock.calls[0]![1].type).toBe('image/png')
  })

  it('reports the page and asset when media cannot load', async () => {
    const pending = exportPagePng(note(), imagePage('/api/inknote/assets/missing'), { fontFamily: 'system' })
    ControlledImage.instances[0]!.fail()

    await expect(pending).rejects.toThrow(/page 1.*media missing or timed out.*\/api\/inknote\/assets\/missing/i)
    expect(mocks.renderPageToCanvas).not.toHaveBeenCalled()
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('reports the page and asset when media times out', async () => {
    vi.useFakeTimers()
    const pending = exportPagePng(note(), imagePage('/api/inknote/assets/slow'), { fontFamily: 'system' })
    const rejection = expect(pending).rejects.toThrow(/page 1.*media missing or timed out.*\/api\/inknote\/assets\/slow/i)

    await vi.advanceTimersByTimeAsync(3_000)
    await rejection

    expect(mocks.renderPageToCanvas).not.toHaveBeenCalled()
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('does not download a PDF when a selected page cannot render', async () => {
    mocks.renderPageToCanvas
      .mockReturnValueOnce(renderedCanvas())
      .mockReturnValueOnce(null)

    await expect(exportPdf(note(), [page(0), page(1)], { fontFamily: 'system' }))
      .rejects.toThrow(/page 2.*rendering failed/i)

    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('returns false only when cancellation stops a cold-media wait', async () => {
    let cancelled = false
    const pending = exportPdf(note(), [imagePage('/api/inknote/assets/a1')], { fontFamily: 'system' }, {
      isCancelled: () => cancelled,
    })

    cancelled = true
    ControlledImage.instances[0]!.load()

    await expect(pending).resolves.toBe(false)
    expect(mocks.renderPageToCanvas).not.toHaveBeenCalled()
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('does not download when image encoding fails', async () => {
    mocks.renderPageToCanvas.mockReturnValue({
      width: 1224,
      height: 1584,
      toBlob: (callback: BlobCallback) => callback(null),
    } as unknown as HTMLCanvasElement)

    await expect(exportPagePng(note(), page(0), { fontFamily: 'system' }))
      .rejects.toThrow(/page 1.*image\/png encoding failed/i)
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('reports notebook export progress and stops before downloading once cancelled', async () => {
    mocks.library.mockResolvedValue({
      subjects: [],
      notebooks: [],
      templates: [],
      notes: [note(), { ...note(), id: 'n2', title: 'Second' }],
    })
    mocks.note.mockResolvedValue({ note: note(), pages: [page(0)] })

    const progress: Array<[number, number]> = []
    await expect(exportNotebookFile({ onProgress: (done, total) => progress.push([done, total]) })).resolves.toBe(true)
    expect(progress).toEqual([[0, 2], [1, 2], [2, 2]])
    expect(mocks.downloadBlob).toHaveBeenCalledTimes(1)

    mocks.downloadBlob.mockClear()
    let checks = 0
    await expect(exportNotebookFile({ isCancelled: () => ++checks > 1 })).resolves.toBe(false)
    expect(mocks.note).toHaveBeenCalledTimes(2)
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })
})
