// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { MAX_QUERY_ROWS, type DatabaseConnectionView, type ParsedColumn, type ParsedTable, type QueryResult, type SchemaModel } from '@shared/development/database/types'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import type { DriverSource, StudioDriver } from './drivers'
import { CompareDialog, type CompareDialogProps } from './CompareDialog'

const mocks = vi.hoisted(() => ({
  createDriver: vi.fn(),
  loadSchema: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('./drivers', () => ({ createDriver: mocks.createDriver }))
vi.mock('./schema-utils', () => ({ loadSchema: mocks.loadSchema }))
vi.mock('../../../components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../components/overlay')>(),
  confirm: mocks.confirm,
}))
vi.mock('../../../store/ui', () => ({ useUi: { getState: () => ({ toast: mocks.toast }) } }))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function column(name: string, type = 'TEXT', pk = false): ParsedColumn {
  return {
    name,
    type,
    notNull: false,
    pk,
    pkPosition: pk ? 1 : 0,
    default: null,
    unique: false,
    autoIncrement: false,
  }
}

function table(name: string, columns: ParsedColumn[]): ParsedTable {
  return {
    name,
    sql: `CREATE TABLE ${name} (${columns.map((entry) => `${entry.name} ${entry.type}${entry.pk ? ' PRIMARY KEY' : ''}`).join(', ')})`,
    columns,
    tableConstraints: [],
    withoutRowid: false,
    strict: false,
  }
}

function schema(tables: ParsedTable[]): SchemaModel {
  return { tables, views: [], triggers: [], indexes: [] }
}

function connection(id: string, name: string, overrides: Partial<DatabaseConnectionView> = {}): DatabaseConnectionView {
  return {
    id,
    name,
    type: 'd1',
    d1AccountId: '',
    d1DatabaseId: '',
    d1DatabaseName: '',
    tursoUrl: '',
    hasSecret: false,
    sort: 0,
    isFavorite: false,
    isPinned: false,
    readOnly: false,
    production: false,
    unlockedUntil: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

function queryResult(columns: string[], rows: unknown[][] = []): QueryResult {
  return { columns, rows, durationMs: 0 }
}

function driver(label: string): StudioDriver {
  return {
    type: label.startsWith('local:') ? 'sqlite' : 'd1',
    label,
    query: vi.fn(async () => queryResult([])),
    transaction: vi.fn(async () => undefined),
    isDirty: vi.fn(() => false),
    markSaved: vi.fn(),
    close: vi.fn(),
  }
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((entry) => entry.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

function selectTrigger(label: string): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!found) throw new Error(`Missing select: ${label}`)
  return found
}

async function choose(label: string, option: string): Promise<void> {
  await act(async () => { selectTrigger(label).click() })
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'))
    .find((entry) => entry.textContent?.trim() === option)
  if (!item) throw new Error(`Missing option: ${option}`)
  await act(async () => { item.click() })
  await settle()
}

async function click(label: string): Promise<void> {
  await act(async () => { button(label).click() })
  await settle()
}

async function pickFile(input: HTMLInputElement, file: File): Promise<void> {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}

async function compareData(): Promise<void> {
  await choose(t('development.database.compare.target'), 'Target A · D1')
  await click(t('development.database.compare.mode_data'))
  await click(t('development.database.compare.run'))
}

let view: RenderedElement | null = null
let sourceDriver: StudioDriver
let onClose: Mock<() => void>
let onError: Mock<(message: string) => void>
let drivers: Map<string, StudioDriver>
const sourceSchema = schema([
  table('items', [column('id', 'INTEGER', true), column('name', 'TEXT')]),
  table('notes', [column('id', 'INTEGER', true)]),
])
const targetA = connection('target-a', 'Target A')
const targetB = connection('target-b', 'Target B')

function element(overrides: Partial<CompareDialogProps> = {}) {
  return (
    <CompareDialog
      open
      sourceDriver={sourceDriver}
      sourceLabel="Source"
      sourceConnectionId="source"
      sourceSchema={sourceSchema}
      connections={[targetA, targetB]}
      onClose={onClose}
      onError={onError}
      {...overrides}
    />
  )
}

async function mount(overrides: Partial<CompareDialogProps> = {}): Promise<void> {
  view = renderElement(element(overrides))
  await settle()
}

function expectInputsDisabled(disabled: boolean): void {
  expect(selectTrigger(t('development.database.compare.target')).disabled).toBe(disabled)
  expect(button(t('development.database.compare.local_file')).disabled).toBe(disabled)
  expect(document.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(disabled)
  for (const radio of document.querySelectorAll<HTMLButtonElement>('[role="radio"]')) {
    expect(radio.disabled).toBe(disabled)
  }
  if (document.querySelector(`button[aria-label="${t('development.database.compare.table')}"]`)) {
    expect(selectTrigger(t('development.database.compare.table')).disabled).toBe(disabled)
    for (const key of document.querySelectorAll<HTMLButtonElement>('[aria-pressed]')) {
      if (key.getAttribute('role') !== 'radio') expect(key.disabled).toBe(disabled)
    }
  }
}

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  mocks.createDriver.mockReset()
  mocks.loadSchema.mockReset()
  mocks.confirm.mockReset().mockResolvedValue(true)
  mocks.toast.mockReset()
  drivers = new Map()
  mocks.createDriver.mockImplementation((source: DriverSource) => {
    const label = source.kind === 'local' ? `local:${source.file?.name ?? source.label}` : source.label
    let created = drivers.get(label)
    if (!created) {
      created = driver(label)
      drivers.set(label, created)
    }
    return created
  })
  mocks.loadSchema.mockImplementation(async () => schema([]))
  sourceDriver = driver('Source')
  vi.mocked(sourceDriver.query).mockResolvedValue(queryResult(['id', 'name'], [[1, 'source']]))
  onClose = vi.fn<() => void>()
  onError = vi.fn<(message: string) => void>()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('CompareDialog request safety', () => {
  it('discards an older deferred result after the dialog is reopened for another target', async () => {
    const pendingA = deferred<SchemaModel>()
    const pendingB = deferred<SchemaModel>()
    mocks.loadSchema.mockImplementation((target: StudioDriver) => target.label === 'Target A' ? pendingA.promise : pendingB.promise)
    await mount()
    await choose(t('development.database.compare.target'), 'Target A · D1')
    await click(t('development.database.compare.run'))
    expect(mocks.loadSchema).toHaveBeenCalledTimes(1)

    view!.rerender(element({ open: false }))
    view!.rerender(element())
    await choose(t('development.database.compare.target'), 'Target B · D1')
    await click(t('development.database.compare.run'))
    expect(mocks.loadSchema).toHaveBeenCalledTimes(2)

    await act(async () => {
      pendingB.resolve(schema([]))
      await pendingB.promise
    })
    await settle()
    expect(document.body.textContent).toContain('CREATE TABLE items')

    await act(async () => {
      pendingA.resolve(schema([table('items', [column('id', 'INTEGER', true)])]))
      await pendingA.promise
    })
    await settle()
    expect(document.body.textContent).toContain('CREATE TABLE items')
    expect(document.body.textContent?.includes('ALTER TABLE items ADD COLUMN name')).toBe(false)
    view!.unmount()
    view = null
  })

  it('locks every comparison input while a deferred data comparison is running', async () => {
    const pendingRows = deferred<QueryResult>()
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name']))
    drivers.set('Target A', targetDriver)
    vi.mocked(sourceDriver.query).mockReturnValue(pendingRows.promise)
    await mount()
    await choose(t('development.database.compare.target'), 'Target A · D1')
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
        .find((entry) => entry.textContent?.trim() === t('development.database.compare.mode_data'))!
        .click()
    })
    await settle()
    await click(t('development.database.compare.run'))

    expectInputsDisabled(true)
    expect(button(t('development.database.common.cancel')).disabled).toBe(true)
    expect(selectTrigger(t('development.database.compare.target')).getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      pendingRows.resolve(queryResult(['id', 'name'], [[1, 'source']]))
      await pendingRows.promise
    })
    await settle()
    expectInputsDisabled(false)
    expect(document.body.textContent).toContain('1 inserts')
  })

  it('locks inputs through apply confirmation and execution, then applies to the compared target', async () => {
    const confirmation = deferred<boolean>()
    const transaction = deferred<void>()
    mocks.confirm.mockReturnValue(confirmation.promise)
    const targetDriver = driver('Target A')
    drivers.set('Target A', targetDriver)
    vi.mocked(targetDriver.transaction).mockReturnValue(transaction.promise)
    await mount()
    await choose(t('development.database.compare.target'), 'Target A · D1')
    await click(t('development.database.compare.run'))
    await click(t('development.database.compare.apply'))

    expectInputsDisabled(true)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(targetDriver.transaction).toHaveBeenCalledTimes(0)

    await act(async () => {
      confirmation.resolve(true)
      await confirmation.promise
    })
    await settle()
    expectInputsDisabled(true)
    expect(targetDriver.transaction).toHaveBeenCalledWith(
      [
        { sql: 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);' },
        { sql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY);' },
      ],
      { confirmProduction: true },
    )
    expect(drivers.has('Target B')).toBe(false)

    await act(async () => {
      transaction.resolve()
      await transaction.promise
    })
    await settle()
    expectInputsDisabled(false)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })

  it('requires a new comparison when the result target disappears during apply confirmation', async () => {
    const confirmation = deferred<boolean>()
    mocks.confirm.mockReturnValue(confirmation.promise)
    await mount()
    await choose(t('development.database.compare.target'), 'Target A · D1')
    await click(t('development.database.compare.run'))
    await click(t('development.database.compare.apply'))

    view!.rerender(element({ connections: [targetB] }))
    await act(async () => {
      confirmation.resolve(true)
      await confirmation.promise
    })
    await settle()

    expect(drivers.get('Target A')?.transaction).toHaveBeenCalledTimes(0)
    expect(drivers.has('Target B')).toBe(false)
    expect(onError).toHaveBeenCalledWith(`${t('common.retry')}: ${t('development.database.compare.run')}`)
    expect(document.body.textContent?.includes('CREATE TABLE items')).toBe(false)
    expectInputsDisabled(false)
  })

  it('closes the local driver when switching to a remote target and when closing the dialog', async () => {
    await mount()
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    await pickFile(input, new File(['first'], 'first.sqlite', { type: 'application/vnd.sqlite3' }))
    await click(t('development.database.compare.run'))
    const firstLocal = drivers.get('local:first.sqlite')!
    expect(firstLocal.close).toHaveBeenCalledTimes(0)

    await choose(t('development.database.compare.target'), 'Target A · D1')
    expect(firstLocal.close).toHaveBeenCalledTimes(1)
    expect(button(t('development.database.compare.local_file')).textContent).toBe(t('development.database.compare.local_file'))

    await pickFile(input, new File(['second'], 'second.sqlite', { type: 'application/vnd.sqlite3' }))
    await click(t('development.database.compare.run'))
    const secondLocal = drivers.get('local:second.sqlite')!
    view!.rerender(element({ open: false }))
    expect(secondLocal.close).toHaveBeenCalledTimes(1)
  })
})

describe('CompareDialog data integrity', () => {
  it('probes one row beyond the cap and allows a complete 2000-row comparison', async () => {
    const rows = Array.from({ length: MAX_QUERY_ROWS }, (_, index) => [index, `source-${index}`])
    vi.mocked(sourceDriver.query).mockResolvedValue(queryResult(['id', 'name'], rows))
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name']))
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()

    expect(sourceDriver.query).toHaveBeenCalledWith(expect.stringContaining(`LIMIT ${MAX_QUERY_ROWS + 1}`))
    expect(targetDriver.query).toHaveBeenCalledWith(expect.stringContaining(`LIMIT ${MAX_QUERY_ROWS + 1}`))
    expect(document.body.textContent).toContain(`${MAX_QUERY_ROWS} inserts`)
    expect(button(t('development.database.compare.apply')).disabled).toBe(false)
  })

  it('detects 2001 rows even when a driver does not set the truncated flag and blocks apply', async () => {
    const rows = Array.from({ length: MAX_QUERY_ROWS + 1 }, (_, index) => [index, `source-${index}`])
    vi.mocked(sourceDriver.query).mockResolvedValue(queryResult(['id', 'name'], rows))
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name']))
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()

    expect(document.body.textContent).toContain(t('development.database.compare.truncated_note', { rows: MAX_QUERY_ROWS }))
    expect(button(t('development.database.compare.apply')).disabled).toBe(true)
    await click(t('development.database.compare.apply'))
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(targetDriver.transaction).not.toHaveBeenCalled()
  })

  it('blocks apply when either driver reports truncated data', async () => {
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue({ ...queryResult(['id', 'name'], [[1, 'target']]), truncated: true })
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()

    expect(button(t('development.database.compare.apply')).disabled).toBe(true)
    expect(targetDriver.transaction).not.toHaveBeenCalled()
  })

  it('rejects duplicate keys without producing an applicable result', async () => {
    vi.mocked(sourceDriver.query).mockResolvedValue(queryResult(['id', 'name'], [[1, 'first'], [1, 'second']]))
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name'], [[1, 'target']]))
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()

    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/key.*unique/i))
    expect(document.querySelector('pre')).toBeNull()
    expect(targetDriver.transaction).not.toHaveBeenCalled()
  })

  it('re-reads both sides before apply and refuses a stale data diff', async () => {
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name'], [[1, 'target']]))
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()

    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name'], [[1, 'concurrent']]))
    await click(t('development.database.compare.apply'))

    expect(sourceDriver.query).toHaveBeenCalledTimes(2)
    expect(targetDriver.query).toHaveBeenCalledTimes(2)
    expect(targetDriver.transaction).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(`${t('common.retry')}: ${t('development.database.compare.run')}`)
    expect(document.querySelector('pre')).toBeNull()
  })

  it('keeps the result bound when the target changes during the fresh data read', async () => {
    const pendingRows = deferred<QueryResult>()
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query)
      .mockResolvedValueOnce(queryResult(['id', 'name'], [[1, 'target']]))
      .mockReturnValueOnce(pendingRows.promise)
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()
    await click(t('development.database.compare.apply'))
    expect(targetDriver.query).toHaveBeenCalledTimes(2)
    expectInputsDisabled(true)

    view!.rerender(element({ connections: [targetB] }))
    await act(async () => {
      pendingRows.resolve(queryResult(['id', 'name'], [[1, 'target']]))
      await pendingRows.promise
    })
    await settle()

    expect(targetDriver.transaction).not.toHaveBeenCalled()
    expect(drivers.has('Target B')).toBe(false)
    expect(onError).toHaveBeenCalledWith(`${t('common.retry')}: ${t('development.database.compare.run')}`)
    expectInputsDisabled(false)
  })

  it('blocks apply if the fresh target read is truncated', async () => {
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query)
      .mockResolvedValueOnce(queryResult(['id', 'name'], [[1, 'target']]))
      .mockResolvedValueOnce({ ...queryResult(['id', 'name'], [[1, 'target']]), truncated: true })
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()
    await click(t('development.database.compare.apply'))

    expect(targetDriver.query).toHaveBeenCalledTimes(2)
    expect(targetDriver.transaction).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(`${t('common.retry')}: ${t('development.database.compare.run')}`)
  })

  it('applies a freshly confirmed diff only to the originally compared target', async () => {
    const targetDriver = driver('Target A')
    vi.mocked(targetDriver.query).mockResolvedValue(queryResult(['id', 'name'], [[1, 'target']]))
    drivers.set('Target A', targetDriver)
    await mount()
    await compareData()
    await click(t('development.database.compare.apply'))

    expect(sourceDriver.query).toHaveBeenCalledTimes(2)
    expect(targetDriver.query).toHaveBeenCalledTimes(2)
    expect(targetDriver.transaction).toHaveBeenCalledWith(
      [{ sql: `UPDATE "items" SET "name" = 'source' WHERE "id" = 1 COLLATE BINARY AND "name" = 'target' COLLATE BINARY;` }],
      { confirmProduction: true },
    )
    expect(drivers.has('Target B')).toBe(false)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })

  it('marks an unsupported added column manual and never emits its ADD COLUMN statement', async () => {
    const code = column('code')
    code.unique = true
    const sourceTable = table('items', [column('id', 'INTEGER', true), code])
    sourceTable.sql = 'CREATE TABLE items (id INTEGER PRIMARY KEY, code TEXT CONSTRAINT code_unique UNIQUE)'
    mocks.loadSchema.mockResolvedValue(schema([table('items', [column('id', 'INTEGER', true)])]))
    await mount({ sourceSchema: schema([sourceTable]) })
    await choose(t('development.database.compare.target'), 'Target A · D1')
    await click(t('development.database.compare.run'))

    expect(document.body.textContent).toContain(t('development.database.compare.manual_rebuild_note'))
    expect(document.body.textContent).not.toContain('ALTER TABLE "items" ADD COLUMN')
    expect(button(t('development.database.compare.apply')).disabled).toBe(true)
    expect(drivers.get('Target A')?.transaction).not.toHaveBeenCalled()
  })
})
