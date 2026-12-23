// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { RowDetailPanel } from '../src/client/features/development/database/RowDetailPanel'

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: vi.fn() }) },
}))

let rendered: RenderedElement | null = null

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function input(column: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${column}"]`)
  if (!found) throw new Error(`missing input ${column}`)
  return found
}

function typeInto(target: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value)
    target.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

function mount(onSave: (values: Record<string, unknown>) => Promise<void> | void) {
  rendered = renderElement(
    <RowDetailPanel
      columns={['id', 'nullable', 'empty', 'name']}
      row={[1, null, '', 'Alice']}
      title="Row 1"
      editable
      onSave={onSave}
      onClose={() => undefined}
    />,
  )
}

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('RowDetailPanel values', () => {
  it('renders NULL, an empty string, and a text value distinctly', () => {
    mount(vi.fn())
    const items = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .map((entry) => entry.textContent ?? '')
    expect(items.some((text) => text.includes('nullable: null'))).toBe(true)
    expect(items.some((text) => text.includes('empty: ""'))).toBe(true)
    expect(items.some((text) => text.includes('name: "Alice"'))).toBe(true)
  })

  it('submits only fields whose final value changed', async () => {
    const onSave = vi.fn()
    mount(onSave)
    act(() => button(t('development.database.detail.edit')).click())
    typeInto(input('name'), 'Bob')
    act(() => button(t('development.database.detail.save')).click())
    await settle()

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith({ name: 'Bob' })
  })

  it('sets NULL and an empty string explicitly without conflating them', async () => {
    const onSave = vi.fn()
    mount(onSave)
    act(() => button(t('development.database.detail.edit')).click())
    act(() => button(`${t('development.database.table.set_null')} name`).click())
    act(() => button(`${t('development.database.table.set_empty_string')} nullable`).click())
    expect(input('name').disabled).toBe(false)
    expect(input('nullable').value).toBe('')
    act(() => button(t('development.database.detail.save')).click())
    await settle()

    expect(onSave).toHaveBeenCalledWith({ name: null, nullable: '' })
  })

  it('edits a NULL field directly into text and keeps edits open when saving fails', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error('conflict'))
    mount(onSave)
    act(() => button(t('development.database.detail.edit')).click())
    expect(input('nullable').value).toBe('')
    typeInto(input('nullable'), 'filled')
    act(() => button(t('development.database.detail.save')).click())
    await settle()

    expect(onSave).toHaveBeenCalledWith({ nullable: 'filled' })
    expect(input('nullable').disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('conflict')
  })
})
