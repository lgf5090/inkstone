// @vitest-environment jsdom
/** Fit, text editing and selection actions should only dirty the page when the document really changed. */
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPageContent } from '@shared/inknote/parse'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { initI18n, setLocaleAsync, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { inknoteToolState } from '../tool-state'
import { useInknoteStore } from '../store'
import type { InknoteState } from '../store-types'
import { InkCanvasArea } from './InkCanvasArea'

const created = vi.hoisted(() => ({ engines: [] as FakeEngine[] }))

interface FakeEngine {
  host: {
    onTextTap(world: { x: number; y: number }): void
    onSelectionChange(ids: string[]): void
    onCommit(before: string, after: string, label: string): void
    onContentChange(reason: string): void
  } | null
  deleteResult: boolean
  fitView: ReturnType<typeof vi.fn>
  deleteSelection: ReturnType<typeof vi.fn>
  copySelection: ReturnType<typeof vi.fn>
  rotateSelection: ReturnType<typeof vi.fn>
  commitExternal: ReturnType<typeof vi.fn>
}

vi.mock('../engine/inknote-engine', () => {
  class Engine {
    host: FakeEngine['host'] = null
    deleteResult = false
    fitView = vi.fn(() => {})
    deleteSelection = vi.fn(() => this.deleteResult)
    copySelection = vi.fn(() => false)
    rotateSelection = vi.fn(() => false)
    commitExternal = vi.fn((before: string, after: string, label: string) => {
      this.host?.onCommit(before, after, label)
      this.host?.onContentChange('text')
      return before !== after
    })
    mount(_canvas: unknown, host: FakeEngine['host']) { this.host = host }
    destroy() {}
    setPage = vi.fn(() => {})
    setFont = vi.fn(() => {})
    setTool = vi.fn(() => {})
    worldToScreen = vi.fn((x: number, y: number) => ({ x, y }))
    getScale = vi.fn(() => 1)
    hitText = vi.fn(() => null)
    invalidate = vi.fn(() => {})
    renderNow = vi.fn(() => {})
    selectAll = vi.fn(() => {})
    clearSelection = vi.fn(() => {})
    loadContent = vi.fn(() => {})
    constructor() { created.engines.push(this as unknown as FakeEngine) }
  }
  return { InknoteEngineImpl: Engine }
})

vi.mock('../engine/renderer', () => ({ renderPageToCanvas: () => null }))
vi.mock('../api', () => ({ inknoteApi: { uploadAsset: vi.fn(), deleteAsset: vi.fn() } }))
vi.mock('../io/operations', () => ({ commitImageAsset: vi.fn() }))
vi.mock('../io/CropDialog', () => ({ CropDialog: () => null }))
vi.mock('../../../lib/inknote/text-detector', () => ({ detectInknoteText: vi.fn(async () => null) }))
vi.mock('../../../lib/inknote/share', () => ({ shareOrDownload: vi.fn() }))
vi.mock('../../../lib/export-note', () => ({ safeFileName: (name: string) => name }))
vi.mock('./InkTextStyleBar', () => ({ InkTextStyleBar: () => null }))

function note(): InknoteNoteMeta {
  return {
    id: 'n1', notebookId: 'b1', title: 'Note', pageCount: 1, contentBytes: 10,
    pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
    paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
    coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
  }
}

function page(): InknotePage {
  return { id: 'p1', position: 0, rev: 1, updatedAt: 1, content: emptyPageContent() }
}

let view: RenderedElement | null = null
let touchPage: ReturnType<typeof vi.fn>
let savePage: ReturnType<typeof vi.fn>

function props(settings = { ...DEFAULT_INKNOTE_SETTINGS }) {
  return {
    note: note(),
    page: page(),
    pageIndex: 0,
    pageCount: 1,
    previousPage: null,
    nextPage: null,
    settings,
    activeLayerId: null,
    onSelectPage: vi.fn(),
    onPrevPage: vi.fn(),
    onNextPage: vi.fn(),
    onEngine: vi.fn(),
    tool: inknoteToolState(settings),
  }
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(async () => {
  await setLocaleAsync('zh-CN')
  created.engines.length = 0
  touchPage = vi.fn()
  savePage = vi.fn(async () => true)
  useInknoteStore.setState({
    touchPage: touchPage as unknown as InknoteState['touchPage'],
    savePage: savePage as unknown as InknoteState['savePage'],
    recordContentHistory: vi.fn(),
    createPage: vi.fn(async () => {}),
    setActivePage: vi.fn(),
    updateSettings: vi.fn(async () => {}),
  })
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('InkCanvasArea change tracking', () => {
  it('keeps the zoom when settings change and does not fit again', () => {
    const current = props()
    view = renderElement(createElement(InkCanvasArea, current))
    const engine = created.engines.at(-1)!
    expect(engine.fitView).toHaveBeenCalledTimes(1)
    view.rerender(createElement(InkCanvasArea, { ...current, settings: { ...current.settings, fontFamily: 'serif' as const } }))
    expect(engine.fitView).toHaveBeenCalledTimes(1)
  })

  it('does not mark the page dirty when a text edit is cancelled', () => {
    const current = props()
    view = renderElement(createElement(InkCanvasArea, current))
    const engine = created.engines.at(-1)!
    act(() => { engine.host!.onTextTap({ x: 20, y: 20 }) })
    const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    act(() => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(view.container.querySelector('textarea')).toBeNull()
    expect(current.page.content.texts).toHaveLength(0)
    expect(touchPage).not.toHaveBeenCalled()
    expect(savePage).not.toHaveBeenCalled()
    expect(engine.commitExternal).not.toHaveBeenCalled()
  })

  it('dirty-checks only selection actions that change the page', () => {
    const current = props()
    view = renderElement(createElement(InkCanvasArea, current))
    const engine = created.engines.at(-1)!
    act(() => { engine.host!.onSelectionChange(['s:1']) })
    const copy = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('inknote.action.copy_selection')}"]`)!
    const remove = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('inknote.action.delete_selection')}"]`)!
    act(() => { copy.click() })
    act(() => { remove.click() })
    expect(touchPage).not.toHaveBeenCalled()
    engine.deleteResult = true
    act(() => { remove.click() })
    expect(touchPage).toHaveBeenCalledTimes(1)
  })
})