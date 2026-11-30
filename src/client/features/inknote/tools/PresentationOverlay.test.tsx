import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { emptyPageContent } from '@shared/inknote/parse'
import { initI18n, setLocaleAsync } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { PresentationOverlay } from './PresentationOverlay'

vi.mock('../engine/renderer', () => ({
  renderPageToCanvas: () => document.createElement('canvas'),
}))

const note: InknoteNoteMeta = {
  id: 'note', notebookId: 'book', title: 'Talk', pageCount: 2, contentBytes: 0,
  pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
  paper: { style: 'blank', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
  coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
}
const pages: InknotePage[] = [0, 1].map((position) => ({ id: `page-${position}`, position, rev: 1, updatedAt: 1, content: emptyPageContent() }))

let view: RenderedElement | null = null
let opener: HTMLButtonElement

beforeAll(async () => {
  await initI18n()
})

beforeEach(async () => {
  await setLocaleAsync('zh-CN')
  opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
})

afterEach(() => {
  view?.unmount()
  view = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function renderPresentation() {
  view = renderElement(createElement(PresentationOverlay, { note, pages, initialIndex: 0, onClose() {} }))
  return document.querySelector<HTMLElement>('[data-presentation-index]')!
}

describe('presentation keyboard access', () => {
  it('traps Tab and restores focus after closing', () => {
    const presentation = renderPresentation()
    const buttons = Array.from(presentation.querySelectorAll<HTMLButtonElement>('button'))
    expect(presentation.contains(document.activeElement)).toBe(true)
    act(() => {
      buttons.at(-1)!.focus()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(buttons[0])
    act(() => view!.unmount())
    view = null
    expect(document.activeElement).toBe(opener)
  })

  it('does not use Space for paging while a control has focus', () => {
    const presentation = renderPresentation()
    const play = Array.from(presentation.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === '播放')!
    act(() => {
      play.focus()
      play.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(presentation.dataset.presentationIndex).toBe('0')

    act(() => {
      presentation.focus()
      presentation.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(presentation.dataset.presentationIndex).toBe('1')
  })

  it('gives annotation colors a 24 pixel target', () => {
    const presentation = renderPresentation()
    const color = presentation.querySelector<HTMLButtonElement>('button[aria-pressed="true"][aria-label^="#"]')
    expect(color?.classList.contains('size-6')).toBe(true)
  })
})
