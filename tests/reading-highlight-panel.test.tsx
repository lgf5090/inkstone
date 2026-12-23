// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HighlightsPanel } from '../src/client/features/reading/reader/HighlightsPanel'
import { SelectionToolbar } from '../src/client/features/reading/reader/SelectionToolbar'
import { installTestGlobals } from '../src/client/lib/test-render'
import { DEFAULT_READER_SETTINGS } from '../src/client/features/reading/store/reader-settings'
import type { Highlight } from '../src/client/features/reading/types'
import type { StageSelection } from '../src/client/features/reading/reader/epub-selection'

vi.mock('../src/client/lib/i18n', () => ({
  t: (key: string, values?: Record<string, unknown>) => `${key}${values ? `:${JSON.stringify(values)}` : ''}`,
}))

let root: Root | null = null
let host: HTMLElement

beforeEach(() => {
  installTestGlobals()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  document.body.innerHTML = ''
})

describe('HighlightsPanel', () => {
  it('lets a highlight without a comment be annotated from the list', () => {
    const onComment = vi.fn()
    const highlight = {
      id: 'h1', bookId: 'b1', chapter: 0, start: 0, end: 2, quote: '道可道', prefix: '', suffix: '',
      color: 'yellow', comment: '', createdAt: 1, updatedAt: 1,
    } as Highlight
    act(() => {
      root!.render(
        <HighlightsPanel
          book={{ id: 'b1', toc: [] }}
          list={[highlight]}
          positionFor={() => ({ kind: 'epub', chapter: 0, offset: 0 })}
          onJump={vi.fn()}
          onRemove={vi.fn()}
          onComment={onComment}
        />,
      )
    })
    const field = host.querySelector('textarea')
    expect(field).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    act(() => {
      setter?.call(field, '新批注')
      field!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onComment).toHaveBeenCalledWith('h1', '新批注')
  })
})

describe('SelectionToolbar', () => {
  const selection = {
    rect: { top: 100, left: 100, right: 160, bottom: 120, width: 60, height: 20 },
    text: '道可道',
  } as unknown as StageSelection

  function render(defaultHighlightColor: 'yellow' | 'red' | 'purple') {
    if (root) act(() => root!.unmount())
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        <SelectionToolbar
          selection={selection}
          settings={{ ...DEFAULT_READER_SETTINGS, defaultHighlightColor }}
          onHighlight={vi.fn()}
          onComment={vi.fn()}
          onCopy={vi.fn()}
          onTranslate={vi.fn()}
        />,
      )
    })
  }

  it('offers every colour once when the default is one of the overflow colours', () => {
    for (const color of ['red', 'purple'] as const) {
      render(color)
      act(() => {
        host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click()
      })
      // Six colours in total: the leading swatch, the first four, and the overflow colours minus the
      // default — never the same colour twice.
      expect(host.querySelectorAll('.reader-swatch').length).toBe(6)
      const labels = [...host.querySelectorAll('button[aria-label]')].map((one) => one.getAttribute('aria-label'))
      expect(new Set(labels).size).toBe(labels.length)
    }
  })

  it('renders six distinct colours with the default yellow too', () => {
    render('yellow')
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click()
    })
    expect(host.querySelectorAll('.reader-swatch').length).toBe(6)
    const labels = [...host.querySelectorAll('button[aria-label]')].map((one) => one.getAttribute('aria-label'))
    expect(new Set(labels).size).toBe(labels.length)
  })
})