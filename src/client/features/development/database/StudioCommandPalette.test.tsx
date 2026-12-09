// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { StudioCommandPalette, type StudioCommandPaletteProps } from './StudioCommandPalette'

let view: RenderedElement | null = null
let callbacks: Pick<StudioCommandPaletteProps, 'onClose' | 'onSelectSaved' | 'onSelectLocal' | 'onOpenData' | 'onOpenSchema' | 'onViewSql' | 'onNewQuery' | 'onExportSchema' | 'onRefreshSchema' | 'onShowShortcuts'>

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function element(): ReactElement {
  return (
    <StudioCommandPalette
      open
      connections={[]}
      hasLocal={false}
      schema={null}
      {...callbacks}
    />
  )
}

async function mount(): Promise<void> {
  view = renderElement(element())
  await settle()
}

function combobox(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')
  if (!input) throw new Error('Missing command combobox')
  return input
}

function options(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
}

async function type(value: string): Promise<void> {
  const input = combobox()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function press(key: string): Promise<void> {
  await act(async () => {
    combobox().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  callbacks = {
    onClose: vi.fn(),
    onSelectSaved: vi.fn(),
    onSelectLocal: vi.fn(),
    onOpenData: vi.fn(),
    onOpenSchema: vi.fn(),
    onViewSql: vi.fn(),
    onNewQuery: vi.fn(),
    onExportSchema: vi.fn(),
    onRefreshSchema: vi.fn(),
    onShowShortcuts: vi.fn(),
  }
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('StudioCommandPalette combobox contract', () => {
  it('exposes a controlled listbox and supports arrows, Home, End and Enter', async () => {
    await mount()
    const input = combobox()
    const listbox = document.getElementById(input.getAttribute('aria-controls')!)
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(listbox?.getAttribute('role')).toBe('listbox')
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(options()[0])

    await press('ArrowDown')
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(options()[1])
    await press('Home')
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(options()[0])
    await press('ArrowUp')
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(options()[0])
    await press('End')
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)).toBe(options().at(-1))
    expect(options().at(-1)?.getAttribute('aria-selected')).toBe('true')

    await press('Enter')
    expect(callbacks.onShowShortcuts).toHaveBeenCalledTimes(1)
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })

  it('resets the active descendant when filtering changes the result list', async () => {
    await mount()
    await press('End')
    const previous = combobox().getAttribute('aria-activedescendant')
    await type(t('development.database.palette.action_new_query'))

    expect(options()).toHaveLength(1)
    expect(combobox().getAttribute('aria-activedescendant')).toBe(options()[0]?.id)
    expect(combobox().getAttribute('aria-activedescendant')).not.toBe(previous)
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true')
    await press('Enter')
    expect(callbacks.onNewQuery).toHaveBeenCalledTimes(1)
  })

  it('announces empty results and does not run a stale command', async () => {
    await mount()
    await press('End')
    await type('no-such-command-anywhere')

    expect(options()).toHaveLength(0)
    expect(combobox().hasAttribute('aria-activedescendant')).toBe(false)
    expect(document.querySelector('[role="status"]')?.textContent).toBe(t('development.database.palette.no_results'))
    await press('ArrowDown')
    await press('Home')
    await press('Enter')
    expect(callbacks.onRefreshSchema).not.toHaveBeenCalled()
    expect(callbacks.onShowShortcuts).not.toHaveBeenCalled()
    expect(callbacks.onNewQuery).not.toHaveBeenCalled()
    expect(callbacks.onClose).not.toHaveBeenCalled()
  })
})
