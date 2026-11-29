// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_QUERY_ROWS, type QueryResult } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import { DataTable } from '../src/client/features/development/database/DataTable'
import { loadForeignKeyReferenceRows } from '../src/client/features/development/database/row-ops'
import type { StudioDriver } from '../src/client/features/development/database/drivers'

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

function result(columns: string[], rows: unknown[][]): QueryResult {
  return { columns, rows, durationMs: 0 }
}

function sqliteDriver(db: DatabaseSync): StudioDriver {
  return {
    type: 'sqlite',
    label: 'test',
    async query(sql: string, params: unknown[] = []) {
      const statement = db.prepare(sql)
      const columns = statement.columns().map((column) => column.name)
      const rows = statement.all(...params as never[]).map((row) => columns.map((column) => row[column]))
      return result(columns, rows)
    },
    async transaction() {},
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

beforeEach(async () => {
  await initI18n()
})

describe('foreign key reference queries', () => {
  it('loads referenced parent and child rows with bound values', async () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id), note TEXT);
      INSERT INTO parent VALUES (1, 'Parent');
      INSERT INTO child VALUES (10, 1, 'Child');`)
    const driver = sqliteDriver(db)

    await expect(loadForeignKeyReferenceRows(driver, {
      table: 'child', column: 'parent_id', columns: ['id', 'parent_id', 'note'], row: [10, 1, 'Child'],
    })).resolves.toEqual([{ direction: 'parent', table: 'parent', columns: ['id', 'name'], rows: [[1, 'Parent']] }])

    await expect(loadForeignKeyReferenceRows(driver, {
      table: 'parent', column: 'id', columns: ['id', 'name'], row: [1, 'Parent'],
    })).resolves.toEqual([{ direction: 'child', table: 'child', columns: ['id', 'parent_id', 'note'], rows: [[10, 1, 'Child']] }])
    db.close()
  })

  it('infers omitted referenced columns from composite primary keys', async () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE parent (a TEXT, b INTEGER, PRIMARY KEY (a, b)) WITHOUT ROWID;
      CREATE TABLE child (id INTEGER PRIMARY KEY, a TEXT, b INTEGER, FOREIGN KEY (a, b) REFERENCES parent);
      INSERT INTO parent VALUES ('x', 2);
      INSERT INTO child VALUES (10, 'x', 2);`)
    const driver = sqliteDriver(db)

    await expect(loadForeignKeyReferenceRows(driver, {
      table: 'child', column: 'a', columns: ['id', 'a', 'b'], row: [10, 'x', 2],
    })).resolves.toEqual([{ direction: 'parent', table: 'parent', columns: ['a', 'b'], rows: [['x', 2]] }])

    await expect(loadForeignKeyReferenceRows(driver, {
      table: 'parent', column: 'b', columns: ['a', 'b'], row: ['x', 2],
    })).resolves.toEqual([{ direction: 'child', table: 'child', columns: ['id', 'a', 'b'], rows: [[10, 'x', 2]] }])
    db.close()
  })

  it('parameterizes metadata, row values, and row limits', async () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
      INSERT INTO parent VALUES (1, 'Parent');`)
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      const statement = db.prepare(sql)
      const columns = statement.columns().map((column) => column.name)
      const rows = statement.all(...params as never[]).map((row) => columns.map((column) => row[column]))
      return result(columns, rows)
    })
    const driver = { ...sqliteDriver(db), query }

    await loadForeignKeyReferenceRows(driver, {
      table: 'child', column: 'parent_id', columns: ['id', 'parent_id'], row: [10, 1],
    })

    expect(query.mock.calls.find(([sql]) => sql.includes('pragma_foreign_key_list(?)'))?.[1]).toEqual(['child'])
    expect(query.mock.calls.find(([sql]) => sql.includes('pragma_foreign_key_list(m.name)'))?.[1]).toEqual(['child'])
    expect(query.mock.calls.find(([sql]) => sql === 'SELECT * FROM "parent" WHERE "id" IS ? LIMIT ?')?.[1]).toEqual([1, MAX_QUERY_ROWS])
    db.close()
  })
})

const ROWID = '__inkstone_rowid__'
const CHILD_TABLE = parseCreateTable('CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id), note TEXT)')!
let rendered: RenderedElement | null = null

function button(label: string, root: HTMLElement | Document = document.body): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function menuItem(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((entry) => entry.textContent?.trim() === label)
  if (!found) throw new Error(`missing menu item ${label}`)
  return found
}

function referenceDialog(): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .find((entry) => entry.textContent?.includes(t('development.database.doc.references')))
  if (!found) throw new Error('missing reference dialog')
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
    for (let index = 0; index < 16; index += 1) await Promise.resolve()
  })
}

async function click(target: HTMLElement): Promise<void> {
  act(() => target.click())
  await settle()
}

function mount() {
  const query = vi.fn(async (sql: string, _params?: unknown[]): Promise<QueryResult> => {
    if (sql.includes('COUNT(*)')) return result(['__cnt'], [[1]])
    if (sql.includes('pragma_foreign_key_list(?)')) return result(['id', 'seq', 'table', 'from', 'to'], [[0, 0, 'parent', 'parent_id', 'id']])
    if (sql.includes('pragma_foreign_key_list(m.name)')) return result(['child_table', 'id', 'seq', 'table', 'from', 'to'], [])
    if (sql.includes('pragma_table_info(?)')) return result(['name', 'pk'], [['id', 1]])
    if (sql === 'SELECT * FROM "parent" WHERE "id" IS ? LIMIT ?') return result(['id', 'name'], [[1, 'Parent']])
    return result([ROWID, 'id', 'parent_id', 'note'], [[1, 10, 1, 'Child']])
  })
  const transaction = vi.fn(async (_statements: unknown[]) => undefined)
  const driver: StudioDriver = {
    type: 'sqlite',
    label: 'test',
    query,
    transaction,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
  const onError = vi.fn()
  rendered = renderElement(<DataTable driver={driver} table={CHILD_TABLE} onError={onError} />)
  return { query, transaction, onError }
}

async function makeDirty(): Promise<void> {
  act(() => cell(0, 2).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  const editor = cell(0, 2).querySelector<HTMLInputElement>('input')!
  typeInto(editor, 'Pending')
  act(() => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
}

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('foreign key navigation UI', () => {
  it('opens referenced rows from a cell without changing dirty state', async () => {
    const { query, transaction } = mount()
    await settle()
    await makeDirty()
    act(() => cell(0, 1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })))
    await click(menuItem(t('development.database.doc.references')))

    const dialog = referenceDialog()
    expect(dialog.textContent).toContain('parent')
    expect(dialog.textContent).toContain('Parent')
    expect(dialog.textContent).toContain(t('development.database.query.read_only'))
    expect(query.mock.calls.some(([sql, params]) => sql === 'SELECT * FROM "parent" WHERE "id" IS ? LIMIT ?' && params?.[0] === 1)).toBe(true)
    expect(transaction).not.toHaveBeenCalled()
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].some((entry) => entry.textContent?.includes(t('development.database.table.commit', { count: 1 })))).toBe(true)
  })

  it('opens references from a column context for the selected row', async () => {
    mount()
    await settle()
    await click(document.querySelector<HTMLTableCellElement>('th[scope="row"]')!)
    const header = [...document.querySelectorAll<HTMLTableCellElement>('th[scope="col"]')]
      .find((entry) => entry.textContent?.includes('parent_id'))!
    await click(button(t('development.database.grid.column_actions'), header))
    await click(menuItem(t('development.database.doc.references')))

    expect(referenceDialog().textContent).toContain('Parent')
  })

  it('opens references from a row-detail field context', async () => {
    mount()
    await settle()
    await click(document.querySelector<HTMLTableCellElement>('th[scope="row"]')!)
    await click(button(`${t('development.database.doc.references')}: parent_id`))

    expect(referenceDialog().textContent).toContain('Parent')
  })
})
