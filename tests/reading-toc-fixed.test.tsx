// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TocPanel } from '../src/client/features/reading/reader/TocPanel'
import { PageRegionCapture, type CaptureRegion } from '../src/client/features/reading/reader/PageRegionCapture'
import { installTestGlobals } from '../src/client/lib/test-render'
import type { BookRecord } from '../src/client/features/reading/types'
import type { BookPosition } from '../src/client/features/reading/position'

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

function fixedBook(toc: BookRecord['toc']): BookRecord {
  return {
    id: 'b1', format: 'pdf', title: '扫描书', author: '', language: '', publisher: '',
    filename: 'a.pdf', size: 10, addedAt: 1, updatedAt: 1, unitCount: 5, coverPath: null, toc,
  }
}

describe('TocPanel for fixed-layout books', () => {
  it('lists the imported outline and jumps to its page', () => {
    const onJump = vi.fn()
    act(() => {
      root!.render(
        <TocPanel
          book={fixedBook([
            { label: '封面', position: { kind: 'fixed', page: 1 }, level: 0 },
            { label: '第二章', position: { kind: 'fixed', page: 4 }, level: 1 },
          ])}
          handle={null}
          onJump={onJump}
        />,
      )
    })
    const buttons = [...host.querySelectorAll('button')]
    expect(buttons.map((one) => one.textContent)).toEqual(['封面1', '第二章4'])
    act(() => buttons[1]!.click())
    expect(onJump).toHaveBeenCalledWith({ kind: 'fixed', page: 4 })
  })

  it('says there are no contents when neither a package nor a fixed outline exists', () => {
    act(() => {
      root!.render(<TocPanel book={fixedBook([])} handle={null} onJump={vi.fn()} />)
    })
    expect(host.querySelector('button')).toBeNull()
    expect(host.textContent).toContain('reading.no_contents')
  })
})

describe('PageRegionCapture keyboard path', () => {
  function rectBox(): HTMLDivElement {
    const box = document.createElement('div')
    box.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect
    return box
  }

  it('focuses itself, moves the region with arrows and confirms with Enter', () => {
    const holder = { current: rectBox() }
    const onCapture = vi.fn<(region: CaptureRegion) => void>()
    const onCancel = vi.fn()
    act(() => {
      root!.render(<PageRegionCapture holder={holder} onCapture={onCapture} onCancel={onCancel} />)
    })
    const layer = host.querySelector<HTMLDivElement>('[role="application"]')!
    expect(layer.tabIndex).toBe(0)
    expect(document.activeElement).toBe(layer)

    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onCapture).toHaveBeenCalledTimes(1)
    // The seeded rectangle spans 20%..80% of the 200×100 box and moved 10px right.
    expect(onCapture.mock.calls[0]?.[0]).toEqual({ x: 50, y: 20, width: 120, height: 60 })

    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onCancel).toHaveBeenCalled()
  })
})