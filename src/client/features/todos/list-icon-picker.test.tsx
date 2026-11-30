// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { ListIconPicker } from './ListIconPicker'

vi.mock('../../lib/emoji-catalog', () => ({
  loadEmojiCatalog: async () => ({ EMOJI_ICON_CATEGORIES: [] }),
  searchEmojiIn: () => [],
}))

let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

describe('ListIconPicker tabs', () => {
  it('links tabs to panels and moves selection with the arrow keys', async () => {
    view = renderElement(createElement(ListIconPicker, { value: null, onChange: () => {} }))
    const tabs = [...view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs).toHaveLength(2)
    expect(tabs[0]!.tabIndex).toBe(0)
    expect(tabs[1]!.tabIndex).toBe(-1)
    expect(document.getElementById(tabs[0]!.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('tabpanel')

    act(() => { tabs[0]!.focus() })
    await act(async () => {
      tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })

    expect(document.activeElement).toBe(tabs[1])
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById(tabs[1]!.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('tabpanel')

    await act(async () => {
      tabs[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(tabs[0])
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    expect(tabs[0]!.textContent).toContain(t('todo.icon.tab_icons'))
  })
})
