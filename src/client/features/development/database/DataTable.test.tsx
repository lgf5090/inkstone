// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ParsedTable } from '@shared/development/database/types'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { DataTable } from './DataTable'
import type { StudioDriver } from './drivers'

const table: ParsedTable = {
  name: 'people',
  sql: 'CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT) WITHOUT ROWID',
  columns: [
    { name: 'id', type: 'INTEGER', notNull: true, pk: true, pkPosition: 1, default: null, unique: false, autoIncrement: false },
    { name: 'name', type: 'TEXT', notNull: false, pk: false, pkPosition: 0, default: null, unique: false, autoIncrement: false },
  ],
  tableConstraints: [],
  withoutRowid: true,
  strict: false,
}

const driver: StudioDriver = {
  type: 'sqlite',
  label: 'Local database',
  query: vi.fn(async (sql: string) => /count\s*\(/i.test(sql)
    ? { columns: ['count'], rows: [[1]], durationMs: 0 }
    : { columns: ['id', 'name'], rows: [[1, 'Ada']], durationMs: 0 }),
  transaction: vi.fn(async () => undefined),
  isDirty: vi.fn(() => false),
  markSaved: vi.fn(),
  close: vi.fn(),
}

let view: RenderedElement | null = null
let onError: Mock<(message: string) => void>

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
}

async function mount(): Promise<void> {
  view = renderElement(<DataTable driver={driver} table={table} onError={onError} />)
  await settle()
}

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  vi.clearAllMocks()
  onError = vi.fn<(message: string) => void>()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('DataTable row detail surface', () => {
  it('uses a named modal Drawer with Escape dismissal and focus return', async () => {
    await mount()
    const cell = document.querySelector<HTMLElement>('[data-cell="0-0"]')!
    const rowHeader = document.querySelector<HTMLElement>('th[scope="row"]')!
    expect(cell).not.toBeNull()
    expect(rowHeader).not.toBeNull()
    await act(async () => { cell.focus() })
    await act(async () => { rowHeader.click() })
    await settle()

    const drawer = document.querySelector<HTMLElement>('[data-surface="drawer"]')
    expect(drawer).not.toBeNull()
    expect(drawer?.getAttribute('role')).toBe('dialog')
    expect(drawer?.getAttribute('aria-modal')).toBe('true')
    expect(drawer?.getAttribute('aria-label')).toBe(t('development.database.table.row_detail', { table: 'people', row: 1 }))
    expect(drawer?.contains(document.activeElement)).toBe(true)

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(document.querySelector('[data-surface="drawer"]')).toBeNull()
    expect(document.activeElement).toBe(cell)
  })
})
