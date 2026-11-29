import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import type { InknoteToolState } from '../engine/inknote-engine-types'
import { InkToolbar } from './InkToolbar'

const tool: InknoteToolState = {
  tool: 'ballpen',
  color: '#1e293b',
  width: 2,
  style: 'normal',
  shape: 'line',
  eraserSize: 8,
  eraserMode: 'stroke',
}

let view: RenderedElement | null = null
let anchorRect: DOMRect
let rectSpy: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  vi.stubGlobal('innerWidth', 1024)
  vi.stubGlobal('innerHeight', 768)
  anchorRect = new DOMRect(400, 50, 32, 32)
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-inknote-palette')) return new DOMRect(0, 0, 430, 160)
    if (this.getAttribute('aria-label') === t('inknote.color.current')) return anchorRect
    return new DOMRect(0, 0, 32, 32)
  })
})

afterEach(() => {
  view?.unmount()
  view = null
  rectSpy.mockRestore()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function renderToolbar(orientation: 'horizontal' | 'vertical' = 'horizontal') {
  const onChange = vi.fn()
  const noop = () => {}
  view = renderElement(createElement('div', { className: 'h-60 overflow-hidden' },
    createElement(InkToolbar, {
      tool,
      orientation,
      onUndo: noop,
      onRedo: noop,
      canUndo: true,
      canRedo: true,
      onChange,
      onPages: noop,
      onLayers: noop,
      onSettings: noop,
      onRecord: noop,
      onRead: noop,
      onMarkup: noop,
      onStickers: noop,
      onVersions: noop,
      onLinks: noop,
      onAi: noop,
      onSaveFavorite: noop,
    }),
  ))
  return { onChange }
}

function colorTrigger(): HTMLButtonElement {
  const trigger = view?.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('inknote.color.current')}"]`)
  expect(trigger).not.toBeNull()
  return trigger!
}

function openPalette(): HTMLElement {
  act(() => colorTrigger().click())
  const palette = document.body.querySelector<HTMLElement>('[data-inknote-palette]')
  expect(palette).not.toBeNull()
  return palette!
}

describe('InkToolbar keyboard navigation', () => {
  it('moves focus between toolbar buttons with arrow keys', () => {
    renderToolbar()
    const buttons = Array.from(view!.container.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button:not([disabled])'))
    act(() => {
      buttons[0]!.focus()
      buttons[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(buttons[1])
  })
})

describe('InkToolbar palette layout', () => {
  it.each([
    { name: 'top', orientation: 'horizontal' as const, anchor: new DOMRect(400, 50, 32, 32), placement: 'bottom', top: 86, left: 400 },
    { name: 'bottom', orientation: 'horizontal' as const, anchor: new DOMRect(400, 700, 32, 32), placement: 'top', top: 536, left: 400 },
    { name: 'left', orientation: 'vertical' as const, anchor: new DOMRect(40, 300, 32, 32), placement: 'right', top: 300, left: 76 },
  ])('keeps the $name palette outside the scrolling toolbar and inside the viewport', ({ orientation, anchor, placement, top, left }) => {
    anchorRect = anchor
    renderToolbar(orientation)
    const toolbar = view!.container.querySelector('[role="toolbar"]')!
    expect(toolbar.classList.contains('overflow-x-auto')).toBe(orientation === 'horizontal')
    if (orientation === 'vertical') {
      expect(toolbar.classList.contains('h-full')).toBe(true)
      expect(toolbar.classList.contains('min-h-0')).toBe(true)
      expect(toolbar.classList.contains('overflow-y-auto')).toBe(true)
    }

    const palette = openPalette()
    expect(palette.parentElement).toBe(document.body)
    expect(view!.container.contains(palette)).toBe(false)
    expect(palette.classList.contains('fixed')).toBe(true)
    expect(palette.dataset.placement).toBe(placement)
    expect(palette.style.top).toBe(`${top}px`)
    expect(palette.style.left).toBe(`${left}px`)
  })

  it('moves focus into the palette and restores it to the trigger on Escape', () => {
    renderToolbar()
    const trigger = colorTrigger()
    const palette = openPalette()
    const firstColor = palette.querySelector<HTMLButtonElement>('button')!
    expect(document.activeElement).toBe(firstColor)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(palette.id)

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(document.body.querySelector('[data-inknote-palette]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('does not treat palette interaction as an outside click', () => {
    const { onChange } = renderToolbar()
    const palette = openPalette()
    const firstColor = palette.querySelector<HTMLButtonElement>('button')!
    act(() => {
      firstColor.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      firstColor.click()
    })
    expect(onChange).toHaveBeenCalledWith({ color: firstColor.getAttribute('aria-label') })
    expect(document.body.querySelector('[data-inknote-palette]')).toBe(palette)
  })

  it('returns focus to the trigger when tabbing out of the palette', () => {
    renderToolbar()
    const trigger = colorTrigger()
    const palette = openPalette()
    const firstColor = palette.querySelector<HTMLButtonElement>('button')!
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    act(() => firstColor.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(document.body.querySelector('[data-inknote-palette]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
