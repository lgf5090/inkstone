// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import { DataTable } from '../src/client/features/development/database/DataTable'
import { RowMutationConflictError } from '../src/client/features/development/database/row-ops'
import type { StudioDriver } from '../src/client/features/development/database/drivers'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: mocks.confirm,
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: mocks.toast }) },
}))

vi.mock('../src/client/components/select-menu', () => ({
  SelectMenu: ({ label, value, options, onChange }: {
    label: string
    value: string
    options: Array<{ value: string; label: string }>
    onChange: (value: string) => void
  }) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}))

vi.mock('../src/client/features/development/database/ExportPanel', () => ({ ExportPanel: () => null }))
vi.mock('../src/client/features/development/database/AggregatePanel', () => ({ AggregatePanel: () => null }))
vi.mock('../src/client/features/development/database/ToolbarPanel', () => ({ ToolbarPanel: () => null }))
vi.mock('../src/client/features/development/database/DistinctValuePanel', () => ({ DistinctValuePanel: () => null }))
vi.mock('../src/client/features/development/database/CellTransformDialog', () => ({ CellTransformDialog: () => null }))
vi.mock('../src/client/features/development/database/CsvImportDialog', () => ({ CsvImportDialog: () => null }))
vi.mock('../src/client/features/development/database/DataGenerateDialog', () => ({ DataGenerateDialog: () => null }))

const ROWID = '__inkstone_rowid__'
const TABLE = parseCreateTable('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, note TEXT)')!

let rendered: RenderedElement | null = null

function result(columns: string[], rows: unknown[][]): QueryResult {
  return { columns, rows, durationMs: 0 }
}

function button(label: string, root: HTMLElement | Document = document.body): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label || entry.textContent?.trim().startsWith(`${label} `)
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function commitButton(): HTMLButtonElement {
  const label = t('development.database.table.commit', { count: 1 })
  return button(label)
}

function cell(row: number, column: number): HTMLTableCellElement {
  const found = document.querySelector<HTMLTableCellElement>(`[data-cell="${row}-${column}"]`)
  if (!found) throw new Error(`missing cell ${row}-${column}`)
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
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
  })
}

async function click(target: HTMLElement): Promise<void> {
  act(() => target.click())
  await settle()
}

function mount(transaction = vi.fn(async (_statements: unknown[]) => undefined), driverType: StudioDriver['type'] = 'sqlite') {
  const query = vi.fn(async (sql: string): Promise<QueryResult> => {
    if (sql.includes('COUNT(*)')) return result(['__cnt'], [[1]])
    return result([ROWID, 'id', 'name', 'note'], [[1, 1, 'Alice', null]])
  })
  const driver: StudioDriver = {
    type: driverType,
    label: 'test',
    query,
    transaction,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
  const onError = vi.fn()
  rendered = renderElement(<DataTable driver={driver} table={TABLE} onError={onError} />)
  return { query, transaction, onError }
}

async function makeDirty(): Promise<void> {
  act(() => cell(0, 1).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  const editor = cell(0, 1).querySelector<HTMLInputElement>('input')!
  typeInto(editor, 'Bob')
  act(() => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
}

beforeEach(async () => {
  await initI18n()
  mocks.confirm.mockReset().mockResolvedValue(false)
  mocks.toast.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('DataTable optimistic concurrency', () => {
  it('includes the original row snapshot in cell updates', async () => {
    const { transaction } = mount()
    await settle()
    await makeDirty()
    await click(commitButton())

    expect(transaction.mock.calls[0]?.[0]).toEqual([{
      sql: 'UPDATE "items" SET "name" = ? WHERE "id" = ? AND "name" IS ? AND "note" IS ?',
      params: ['Bob', 1, 'Alice', null],
      expectedRowsAffected: 1,
    }])
  })

  it('includes the original row snapshot in deletes', async () => {
    const { transaction } = mount()
    await settle()
    mocks.confirm.mockResolvedValue(true)
    await click(document.querySelector<HTMLTableCellElement>('th[scope="row"]')!)
    await click(button(t('development.database.table.delete')))

    expect(transaction.mock.calls[0]?.[0]).toEqual([{
      sql: 'DELETE FROM "items" WHERE "id" = ? AND "name" IS ? AND "note" IS ?',
      params: [1, 'Alice', null],
      expectedRowsAffected: 1,
    }])
  })

  it('includes the original row snapshot in row-detail updates', async () => {
    const { transaction } = mount()
    await settle()
    await click(document.querySelector<HTMLTableCellElement>('th[scope="row"]')!)
    await click(button(t('development.database.detail.edit')))
    typeInto(document.querySelector<HTMLInputElement>('input[aria-label="name"]')!, 'Bob')
    await click(button(t('development.database.detail.save')))

    expect(transaction.mock.calls[0]?.[0]).toEqual([{
      sql: 'UPDATE "items" SET "name" = ? WHERE "id" = ? AND "name" IS ? AND "note" IS ?',
      params: ['Bob', 1, 'Alice', null],
      expectedRowsAffected: 1,
    }])
  })

  it('keeps pending edits and offers a reload after a conflict', async () => {
    const transaction = vi.fn(async (_statements: unknown[]) => { throw new RowMutationConflictError() })
    const { onError } = mount(transaction)
    await settle()
    await makeDirty()
    await click(commitButton())

    expect(onError).toHaveBeenLastCalledWith(t('common.save_failed'))
    expect(commitButton()).toBeTruthy()
    const alert = [...document.querySelectorAll<HTMLElement>('[role="alert"]')]
      .find((entry) => entry.textContent?.includes(t('common.save_failed')))
    expect(alert).toBeTruthy()
    expect(button(t('development.database.table.refresh'), alert!)).toBeTruthy()
  })

  it('recognizes a remote row-count assertion conflict', async () => {
    const transaction = vi.fn(async (_statements: unknown[]) => { throw new Error('integer overflow') })
    const { onError } = mount(transaction, 'd1')
    await settle()
    await makeDirty()
    await click(commitButton())

    expect(onError).toHaveBeenLastCalledWith(t('common.save_failed'))
    expect(commitButton()).toBeTruthy()
  })
})
