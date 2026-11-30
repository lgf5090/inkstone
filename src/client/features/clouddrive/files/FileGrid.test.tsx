// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudDriveEntry } from '@shared/clouddrive/model'
import { initI18n } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { FileGrid } from './FileGrid'

let view: RenderedElement | null = null

const entries = Array.from({ length: 5 }, (_, index) => ({
  id: `file-${index}`,
  kind: 'file',
  name: `file-${index}.txt`,
  path: `/file-${index}.txt`,
  mountId: 'primary',
  mountName: 'Drive',
  category: 'txt',
  mime: 'text/plain',
  size: 0,
  uploadedAt: 1,
  modifiedAt: 1,
  starredAt: null,
  readOnly: false,
  hasThumbnail: false,
  storage: 'r2',
  storageKind: 'r2',
  color: null,
  tags: [],
})) as CloudDriveEntry[]

function keydown(element: HTMLElement, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

beforeEach(async () => { await initI18n() })
afterEach(() => {
  act(() => view?.unmount())
  view = null
  vi.restoreAllMocks()
})

describe('FileGrid keyboard behavior', () => {
  it('delegates Space and Enter without opening preview itself', () => {
    const onKeyCommand = vi.fn().mockReturnValue(true)
    const onPreview = vi.fn()
    view = renderElement(createElement(FileGrid, {
      entries, selected: new Set<string>(), focusedId: 'file-0', showCheckboxes: true, readOnly: false,
      onFocusEntry: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), onPreview,
      onSelectAll: vi.fn(), onClearSelection: vi.fn(), onContextMenu: vi.fn(), onKeyCommand,
    }))
    const first = view.container.querySelector<HTMLButtonElement>('[data-cd-entry="file-0"]')!
    keydown(first, ' ')
    keydown(first, 'Enter')
    expect(onKeyCommand).toHaveBeenCalledTimes(2)
    expect(onPreview).not.toHaveBeenCalled()
  })

  it('moves ArrowDown by the rendered column count', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ gridTemplateColumns: '100px 100px 100px' } as CSSStyleDeclaration)
    const onFocusEntry = vi.fn()
    view = renderElement(createElement(FileGrid, {
      entries, selected: new Set<string>(), focusedId: 'file-0', showCheckboxes: false, readOnly: false,
      onFocusEntry, onSelect: vi.fn(), onOpen: vi.fn(), onPreview: vi.fn(),
      onSelectAll: vi.fn(), onClearSelection: vi.fn(), onContextMenu: vi.fn(), onKeyCommand: () => false,
    }))
    const first = view.container.querySelector<HTMLButtonElement>('[data-cd-entry="file-0"]')!
    act(() => first.focus())
    keydown(first, 'ArrowDown')
    expect(document.activeElement).toBe(view.container.querySelector('[data-cd-entry="file-3"]'))
    expect(onFocusEntry).toHaveBeenCalledWith('file-3')
  })
})
