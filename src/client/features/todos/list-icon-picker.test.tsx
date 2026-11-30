// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { ListIconPicker } from './ListIconPicker'

const catalogLoader = vi.hoisted(() => ({ fail: false }))

vi.mock('../../lib/emoji-catalog', () => ({
  loadEmojiCatalog: async () => {
    if (catalogLoader.fail) throw new Error('offline')
    return { EMOJI_ICON_CATEGORIES: [{ id: 'test', labelKey: 'todo.icon.tab_emoji', entries: [{ char: '🏠', keys: 'home' }] }] }
  },
  searchEmojiIn: () => [],
}))

let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  catalogLoader.fail = false
  await initI18n()
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
}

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

  it('shows a retry when the emoji catalog fails instead of an empty picker', async () => {
    catalogLoader.fail = true
    view = renderElement(createElement(ListIconPicker, { value: null, onChange: () => {} }))
    const emojiTab = [...view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((entry) => (entry.textContent ?? '').trim() === t('todo.icon.tab_emoji'))!
    act(() => { emojiTab.click() })
    await flush()
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(t('todo.icon.load_failed'))

    catalogLoader.fail = false
    const retry = [...view.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => (entry.textContent ?? '').trim() === t('common.retry'))!
    act(() => { retry.click() })
    await flush()

    expect(view.container.querySelector('[role="alert"]')).toBeNull()
    expect(view.container.textContent).toContain('🏠')
  })
})
