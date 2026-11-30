// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ParsedTable, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { SchemaEditor } from '../src/client/features/development/database/SchemaEditor'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import type { StudioDriver } from '../src/client/features/development/database/drivers'

function table(sql: string): ParsedTable {
  const parsed = parseCreateTable(sql)
  if (!parsed) throw new Error(`could not parse ${sql}`)
  return parsed
}

const USERS = table('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)')
const ORDERS = table('CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users (id))')
const EXTERNAL_USERS = table('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, nickname TEXT)')

let rendered: RenderedElement | null = null

function schema(selectedTable: ParsedTable): SchemaModel {
  return { tables: [selectedTable, ORDERS], views: [], triggers: [], indexes: [] }
}

function mount(onDirtyChange: (dirty: boolean) => void) {
  const driver = {
    type: 'sqlite',
    label: 'test',
    query: vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 })),
    transaction: vi.fn(async () => undefined),
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  } as unknown as StudioDriver
  const editor = (selectedTable: ParsedTable) => (
    <SchemaEditor
      driver={driver}
      table={selectedTable}
      schemaModel={schema(selectedTable)}
      onDirtyChange={onDirtyChange}
      onError={() => undefined}
    />
  )
  rendered = renderElement(editor(USERS))
  return (selectedTable: ParsedTable) => rendered!.rerender(editor(selectedTable))
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function names(): HTMLInputElement[] {
  return [...rendered!.container.querySelectorAll<HTMLInputElement>(`input[placeholder="${t('development.database.schema.name')}"]`)]
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('SchemaEditor external schema changes', () => {
  it('keeps a dirty draft and offers to continue editing', async () => {
    const onDirtyChange = vi.fn()
    const rerender = mount(onDirtyChange)
    typeInto(names()[1]!, 'edited_email')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    rerender(EXTERNAL_USERS)
    await settle()

    expect(names()[1]!.value).toBe('edited_email')
    expect(document.body.textContent).toContain(t('development.database.diagram.reload_schema'))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    act(() => button(t('development.database.diagram.keep_editing')).click())
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(names()[1]!.value).toBe('edited_email')
  })

  it('reloads the external table only after the user chooses reload', async () => {
    const onDirtyChange = vi.fn()
    const rerender = mount(onDirtyChange)
    typeInto(names()[1]!, 'edited_email')

    rerender(EXTERNAL_USERS)
    await settle()
    act(() => button(t('development.database.diagram.reload_schema')).click())
    await settle()

    expect(names().map((entry) => entry.value)).toEqual(['id', 'email', 'nickname'])
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('reloads a clean draft without prompting', async () => {
    const onDirtyChange = vi.fn()
    const rerender = mount(onDirtyChange)

    rerender(EXTERNAL_USERS)
    await settle()

    expect(names().map((entry) => entry.value)).toEqual(['id', 'email', 'nickname'])
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})
