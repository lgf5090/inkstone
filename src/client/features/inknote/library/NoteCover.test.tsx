// @vitest-environment jsdom
/** The library thumbnail must prefer the server cover instead of re-fetching the note on every save. */
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InknoteNoteMeta } from '@shared/inknote/types'
import { flushLazyModules, renderElement, type RenderedElement } from '../../../lib/test-render'
import { NoteCover } from './NoteCover'

const mocks = vi.hoisted(() => ({ note: vi.fn() }))

vi.mock('../api', () => ({ inknoteApi: { note: mocks.note } }))
vi.mock('../engine/renderer', () => ({
  renderPageToCanvas: () => ({ toDataURL: () => 'data:image/jpeg;base64,LOCAL' }),
}))

class ImmediateObserver {
  private readonly callback: IntersectionObserverCallback
  constructor(callback: IntersectionObserverCallback) { this.callback = callback }
  observe(node: Element): void {
    this.callback([{ isIntersecting: true, target: node } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] { return [] }
}

let view: RenderedElement | null = null

function meta(id: string, overrides: Partial<InknoteNoteMeta> = {}): InknoteNoteMeta {
  return {
    id, notebookId: 'b1', title: 'Note', pageCount: 1, contentBytes: 500,
    pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
    paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
    coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
    ...overrides,
  }
}

afterEach(() => {
  view?.unmount()
  view = null
  mocks.note.mockReset()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('NoteCover', () => {
  it('uses the server cover URL without fetching the note detail', async () => {
    view = renderElement(createElement(NoteCover, { note: meta('n-cover', { coverUrl: '/api/inknote/assets/n-cover?v=1', contentVersion: 3 }) }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(mocks.note).not.toHaveBeenCalled()
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/api/inknote/assets/n-cover?v=1')
  })

  it('follows a new server cover URL and ignores the local content version counter', async () => {
    const base = meta('n-refresh', { coverUrl: '/api/inknote/assets/n-refresh?v=1', contentVersion: 1 })
    view = renderElement(createElement(NoteCover, { note: base }))
    view.rerender(createElement(NoteCover, { note: { ...base, contentVersion: 7 } }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(mocks.note).not.toHaveBeenCalled()
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/api/inknote/assets/n-refresh?v=1')

    view.rerender(createElement(NoteCover, { note: { ...base, contentVersion: 8, coverUrl: '/api/inknote/assets/n-refresh?v=2' } }))
    expect(mocks.note).not.toHaveBeenCalled()
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/api/inknote/assets/n-refresh?v=2')
  })

  it('renders a local fallback once for notes without a server cover and stops refetching on saves', async () => {
    vi.stubGlobal('IntersectionObserver', ImmediateObserver)
    mocks.note.mockResolvedValue({ note: meta('n-local'), pages: [{ id: 'p1', position: 0, rev: 1, updatedAt: 1, content: {} }] })
    const base = meta('n-local')
    view = renderElement(createElement(NoteCover, { note: base }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    await flushLazyModules(() => view!.container.querySelector('img') !== null)
    expect(mocks.note).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,LOCAL')

    view.rerender(createElement(NoteCover, { note: { ...base, contentVersion: 2 } }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(mocks.note).toHaveBeenCalledTimes(1)

    view.rerender(createElement(NoteCover, { note: { ...base, contentVersion: 3, coverUrl: '/api/inknote/assets/n-local?v=9' } }))
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/api/inknote/assets/n-local?v=9')
    expect(mocks.note).toHaveBeenCalledTimes(1)
  })
})