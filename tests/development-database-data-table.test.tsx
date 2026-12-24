// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import { DataTable } from '../src/client/features/development/database/DataTable'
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
const TABLE = parseCreateTable('CREATE TABLE items (id INTEGER PRIMARY KEY, nullable TEXT, empty TEXT, value TEXT)')!

let rendered: RenderedElement | null = null

function result(columns: string[], rows: unknown[][]): QueryResult {
  return { columns, rows, durationMs: 0 }
}

function button(label: string, root: HTMLElement | Document = document.body): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function commitButton(): HTMLButtonElement {
  const label = t('development.database.table.commit', { count: 1 })
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.textContent?.trim() === label
  ))
  if (!found) throw new Error('missing commit button')
  return found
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

function mount() {
  const query = vi.fn(async (sql: string): Promise<QueryResult> => {
    if (sql.includes('COUNT(*)')) return result(['__cnt'], [[120]])
    return result([ROWID, 'id', 'nullable', 'empty', 'value'], [
      [1, 1, null, '', 'Alice'],
      [2, 2, 'present', '', 'Bob'],
    ])
  })
  const transaction = vi.fn(async (_statements: Array<{ sql: string; params?: unknown[] }>) => undefined)
  const driver: StudioDriver = {
    type: 'sqlite',
    label: 'test',
    query,
    transaction,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
  const onDirtyChange = vi.fn()
  rendered = renderElement(
    <DataTable
      driver={driver}
      table={TABLE}
      onError={() => undefined}
      onDirtyChange={onDirtyChange}
    />,
  )
  return { query, transaction, onDirtyChange }
}

async function makeDirty(): Promise<void> {
  act(() => cell(0, 3).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  const editor = cell(0, 3).querySelector<HTMLInputElement>('input')!
  typeInto(editor, 'changed')
  act(() => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
}

function mountKeyless() {
  const query = vi.fn(async (sql: string): Promise<QueryResult> => {
    if (sql.includes('COUNT(*)')) return result(['__cnt'], [[2]])
    // The rowid probe fails, and both rows share the primary key, so no row can be located safely.
    if (sql.includes(ROWID)) return result(['id', 'nullable', 'empty', 'value'], [])
    return result(['id', 'nullable', 'empty', 'value'], [
      [1, null, '', 'Alice'],
      [1, null, '', 'Bob'],
    ])
  })
  const transaction = vi.fn(async () => undefined)
  const driver: StudioDriver = {
    type: 'sqlite',
    label: 'keyless',
    query,
    transaction,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
  rendered = renderElement(<DataTable driver={driver} table={TABLE} onError={() => undefined} />)
  return { query, transaction }
}

function mountPaging() {  const query = vi.fn(async (sql: string): Promise<QueryResult> => {
    if (sql.includes('COUNT(*)')) throw new Error('COUNT is not available')
    const offset = Number(/OFFSET (\d+)/i.exec(sql)?.[1] ?? 0)
    const count = offset === 0 ? 51 : 3
    return result([ROWID, 'id', 'nullable', 'empty', 'value'], Array.from({ length: count }, (_unused, index) => {
      const id = offset + index + 1
      return [id, id, null, '', `Row ${id}`]
    }))
  })
  const driver: StudioDriver = {
    type: 'sqlite',
    label: 'paging',
    query,
    transaction: vi.fn(async () => undefined),
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
  rendered = renderElement(
    <DataTable driver={driver} table={TABLE} onError={() => undefined} />,
  )
  return { query }
}

beforeEach(async () => {
  await initI18n()
  mocks.confirm.mockReset().mockResolvedValue(false)
  mocks.toast.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('DataTable value semantics', () => {
  it('keeps an edited empty string distinct from NULL in the grid and update parameters', async () => {
    const { transaction, onDirtyChange } = mount()
    await settle()
    expect(cell(0, 1).textContent).toBe('NULL')
    expect(cell(0, 2).textContent).toBe('')
    expect(cell(0, 3).textContent).toBe('Alice')

    act(() => cell(0, 2).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    const editor = cell(0, 2).querySelector<HTMLInputElement>('input')!
    expect(editor.value).toBe('')
    act(() => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await settle()
    expect(cell(0, 2).textContent).toBe('')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    await click(commitButton())
    const statement = transaction.mock.calls[0]![0]![0]!
    expect(statement.sql.startsWith('UPDATE "items" SET "empty" = ? WHERE ')).toBe(true)
    expect(statement.params?.slice(0, 2)).toEqual(['', 1])
  })

  it('saves only the row-detail field changed by the user', async () => {
    const { transaction } = mount()
    await settle()
    await click(document.querySelector<HTMLTableCellElement>('th[scope="row"]')!)
    await click(button(t('development.database.detail.edit')))
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="value"]')!
    typeInto(nameInput, 'Carol')
    await click(button(t('development.database.detail.save')))

    const statement = transaction.mock.calls[0]![0]![0]!
    expect(statement.sql.startsWith('UPDATE "items" SET "value" = ? WHERE ')).toBe(true)
    expect(statement.params?.slice(0, 2)).toEqual(['Carol', 1])
  })
})

type NavigationAction = [string, () => Promise<void>]

const navigationActions: NavigationAction[] = [
  ['sort', async () => {
    const header = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent?.trim() === 'value')!
    await click(header)
  }],
  ['filter', async () => {
    await click(button(t('development.database.table.filter')))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const value = dialog.querySelector<HTMLInputElement>('input')!
    typeInto(value, 'needle')
    await click(button(t('development.database.table.add_condition'), dialog))
  }],
  ['search', async () => {
    const search = document.querySelector<HTMLInputElement>('input[placeholder*="items"]')!
    typeInto(search, 'needle')
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await settle()
  }],
  ['page', async () => click(button(t('development.database.table.next_page')))],
  ['page size', async () => {
    const select = document.querySelector(`select[aria-label="${t('development.database.table.page_size')}"]`) as unknown as HTMLSelectElement
    act(() => {
      select.value = '100'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
  }],
  ['refresh', async () => click(button(t('development.database.table.refresh')))],
]

describe('DataTable rows without a usable key', () => {
  it('explains why a keyless row cannot be edited instead of ignoring the double-click', async () => {
    const { transaction } = mountKeyless()
    await settle()

    act(() => cell(0, 3).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    await settle()

    expect(cell(0, 3).querySelector('input')).toBeNull()
    expect(transaction).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'warning' }))
  })
})

describe('DataTable search and count failures', () => {
  it('uses the latest page size and search when page size changes during the debounce window', async () => {
    vi.useFakeTimers()
    const { query } = mount()
    await settle()
    const search = document.querySelector<HTMLInputElement>('input[placeholder*="items"]')!
    typeInto(search, 'needle')
    const select = document.querySelector(`select[aria-label="${t('development.database.table.page_size')}"]`) as unknown as HTMLSelectElement
    act(() => {
      select.value = '100'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await settle()

    const dataCalls = query.mock.calls.filter(([sql]) => /LIMIT \d+/i.test(sql))
    expect(dataCalls).toHaveLength(2)
    const [latestSql, latestParams] = dataCalls[1] as unknown as [string, unknown[]]
    expect(latestSql).toMatch(/LIMIT 101\b/i)
    expect(latestSql).toMatch(/instr\(lower/i)
    expect(latestParams).toContain('needle')
    expect(query.mock.calls.filter(([sql]) => /COUNT\(\*\)/i.test(sql))).toHaveLength(2)
  })

  it('does not schedule a duplicate search after Enter submits immediately', async () => {
    vi.useFakeTimers()
    const { query } = mount()
    await settle()
    const search = document.querySelector<HTMLInputElement>('input[placeholder*="items"]')!
    typeInto(search, 'needle')
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    await settle()

    expect(query.mock.calls.filter(([sql]) => /LIMIT \d+/i.test(sql))).toHaveLength(2)
    expect(query.mock.calls.filter(([sql]) => /COUNT\(\*\)/i.test(sql))).toHaveLength(2)
  })

  it('shows the COUNT failure reason and retries only the count query', async () => {
    const { query } = mountPaging()
    await settle()
    const message = t('development.database.table.count_failed', { message: 'COUNT is not available' })
    expect(document.body.textContent).toContain(message)
    const isCount = ([sql]: [string]) => /COUNT\(\*\)/i.test(sql)
    const isData = ([sql]: [string]) => /LIMIT \d+/i.test(sql)
    const countBefore = query.mock.calls.filter(isCount).length
    const dataBefore = query.mock.calls.filter(isData).length

    await click(button(t('development.database.table.retry_count')))

    expect(query.mock.calls.filter(isCount)).toHaveLength(countBefore + 1)
    expect(query.mock.calls.filter(isData)).toHaveLength(dataBefore)
    expect(document.body.textContent).toContain(message)
  })
})

describe('DataTable pagination without COUNT', () => {
  it('keeps the next page usable when COUNT fails and disables it on the last page', async () => {
    const { query } = mountPaging()
    await settle()

    expect(document.body.textContent).toContain('1/?')
    const next = button(t('development.database.table.next_page'))
    expect(next.disabled).toBe(false)

    await click(next)
    expect(query.mock.calls.some(([sql]) => /OFFSET 50/i.test(sql))).toBe(true)
    expect(button(t('development.database.table.next_page')).disabled).toBe(true)
    expect(document.body.textContent).toContain('2/2')
  })
})

describe('DataTable dirty navigation', () => {  it.each(navigationActions)('asks before %s and preserves pending edits when cancelled', async (_name, navigate) => {
    const { query, onDirtyChange } = mount()
    await settle()
    await makeDirty()
    const callsBefore = query.mock.calls.length

    await navigate()

    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledTimes(callsBefore)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(commitButton()).toBeTruthy()
  })

  it('reloads and clears pending edits only after discard confirmation', async () => {
    const { query, onDirtyChange } = mount()
    await settle()
    await makeDirty()
    const callsBefore = query.mock.calls.length
    mocks.confirm.mockResolvedValue(true)

    await click([...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent?.trim() === 'value')!)
    await settle()

    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(query.mock.calls.length).toBeGreaterThan(callsBefore)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(() => commitButton()).toThrow()
  })

  it('uses edits made after a debounced search was scheduled when deciding whether to confirm', async () => {
    vi.useFakeTimers()
    const { query } = mount()
    await settle()
    const search = document.querySelector<HTMLInputElement>('input[placeholder*="items"]')!
    typeInto(search, 'needle')
    await settle()
    await makeDirty()
    const callsBefore = query.mock.calls.length

    await act(async () => { await vi.advanceTimersByTimeAsync(300) })

    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledTimes(callsBefore)
    expect(commitButton()).toBeTruthy()
  })

  it('confirms before an automatic refresh instead of silently dropping or keeping edits', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const { query } = mount()
    await settle()
    await makeDirty()
    const callsBefore = query.mock.calls.length
    const select = document.querySelector(`select[aria-label="${t('development.database.table.auto_refresh')}"]`) as unknown as HTMLSelectElement
    act(() => {
      select.value = '5'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledTimes(callsBefore)

    mocks.confirm.mockResolvedValue(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(mocks.confirm).toHaveBeenCalledTimes(2)
    expect(query.mock.calls.length).toBeGreaterThan(callsBefore)
  })
})
