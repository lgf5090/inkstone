import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { initI18n, setLocaleAsync } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { SettingsDrawer } from './SettingsDrawer'

let view: RenderedElement | null = null

beforeAll(async () => { await initI18n() })
beforeEach(async () => { await setLocaleAsync('zh-CN') })
afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

function renderSettings(): void {
  view = renderElement(createElement(SettingsDrawer, {
    open: true,
    onClose() {},
    note: null,
    settings: { ...DEFAULT_INKNOTE_SETTINGS },
    onOpenSnapshots() {},
    onOpenShortcuts() {},
    onOpenTemplates() {},
  }))
}

describe('Inknote settings keyboard navigation', () => {
  it('uses roving tabs and moves selection with arrows, Home and End', async () => {
    renderSettings()
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs[0]!.tabIndex).toBe(0)
    expect(tabs[1]!.tabIndex).toBe(-1)
    act(() => {
      tabs[0]!.focus()
      tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(document.activeElement).toBe(tabs[1])
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    expect(tabs[1]!.getAttribute('aria-controls')).toBe('inknote-settings-panel-paper')

    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(document.activeElement).toBe(tabs.at(-1))
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(document.activeElement).toBe(tabs[0])
  })
})
