// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import { QueryTab } from '../src/client/features/development/database/QueryTab'
import { DataTransferDialog } from '../src/client/features/development/database/DataTransferDialog'
import { DatabaseDumpDialog } from '../src/client/features/development/database/DatabaseDumpDialog'

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  downloadTextFile: vi.fn(),
  runBatch: vi.fn(async () => [] as QueryResult[]),
  createDriver: vi.fn(),
  targetClose: vi.fn(),
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: mocks.toast }) },
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  getSettings: vi.fn(async () => ({ historyLimit: 30 })),
  listHistory: vi.fn(async () => []),
  listSavedQueries: vi.fn(async () => []),
  runBatch: mocks.runBatch,
}))

vi.mock('../src/client/features/development/database/export-utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/export-utils')>(),
  downloadTextFile: mocks.downloadTextFile,
}))

vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  createDriver: mocks.createDriver,
}))

vi.mock('../src/client/features/development/database/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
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

vi.mock('../src/client/features/development/database/ToolbarPanel', () => ({ ToolbarPanel: () => null }))
vi.mock('../src/client/features/development/database/ResultGrid', () => ({ ResultGrid: () => null }))
vi.mock('../src/client/features/development/database/ExportPanel', () => ({ ExportPanel: () => null }))
vi.mock('../src/client/features/development/database/StructurePeekDialog', () => ({ StructurePeekDialog: () => null }))
vi.mock('../src/client/features/development/database/ResultChart', () => ({ ResultChart: () => null }))
vi.mock('../src/client/features/development/database/AggregatePanel', () => ({ AggregatePanel: () => null }))
vi.mock('../src/client/features/development/database/ExplainPlanView', () => ({
  ExplainPlanView: () => null,
  isExplainPlanResult: () => false,
  toExplainPlanRows: () => [],
}))
vi.mock('../src/client/features/development/database/AiSqlPanel', () => ({ AiSqlPanel: () => null }))
vi.mock('../src/client/features/development/database/AgentPanel', () => ({ AgentPanel: () => null }))

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  mocks.toast.mockReset()
  mocks.downloadTextFile.mockReset()
  mocks.runBatch.mockReset().mockResolvedValue([])
  mocks.createDriver.mockReset()
  mocks.targetClose.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index++) await Promise.resolve()
  })
}

function button(label: string, root: HTMLElement | Document = document.body): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => {
    const text = entry.textContent?.trim()
    return entry.getAttribute('aria-label') === label || text === label
  })
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

async function click(label: string, root: HTMLElement | Document = document.body): Promise<void> {
  act(() => button(label, root).click())
  await settle()
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function placeholderInput(container: HTMLElement, name: string): HTMLInputElement {
  const label = [...container.querySelectorAll('label')].find((entry) => entry.textContent?.includes(`:${name}`))
  const input = label?.querySelector('input')
  if (!input) throw new Error(`missing placeholder input ${name}`)
  return input
}

function driverWith(query: StudioDriver['query']): StudioDriver {
  return {
    type: 'sqlite',
    label: 'test',
    query,
    transaction: async () => undefined,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

function schema(): SchemaModel {
  const parsed = parseCreateTable('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)')
  if (!parsed) throw new Error('could not parse table')
  return { tables: [parsed], views: [], triggers: [], indexes: [] }
}

const emptyResult: QueryResult = { columns: [], rows: [], durationMs: 0 }

describe('QueryTab placeholder execution', () => {
  it('binds ordinary execution values without rejecting or retyping empty text', async () => {
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => emptyResult)
    const onError = vi.fn()
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT :value"
        onError={onError}
      />,
    )
    const input = placeholderInput(rendered.container, 'value')
    for (const value of ['', '001', 'NULL', 'true']) {
      typeInto(input, value)
      await click(t('development.database.query.run'), rendered.container)
    }
    expect(query.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['SELECT ?', ['']],
      ['SELECT ?', ['001']],
      ['SELECT ?', ['NULL']],
      ['SELECT ?', ['true']],
    ])
    expect(onError).not.toHaveBeenCalled()
  })

  it('uses the same bound statement shape for SQL file execution', async () => {
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => emptyResult)
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT :value, :empty"
        onError={() => undefined}
      />,
    )
    typeInto(placeholderInput(rendered.container, 'value'), 'NULL')
    typeInto(placeholderInput(rendered.container, 'empty'), '')
    const file = new File(['SELECT :value; SELECT :value, :empty;'], 'bound.sql', { type: 'text/plain' })
    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    act(() => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()

    expect(query.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['SELECT ?;', ['NULL']],
      ['SELECT ?, ?;', ['NULL', '']],
    ])
  })

  it('binds placeholders when explaining the current statement', async () => {
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => emptyResult)
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT :value"
        onError={() => undefined}
      />,
    )
    typeInto(placeholderInput(rendered.container, 'value'), 'true')
    await click(t('development.database.query.explain'), rendered.container)
    expect(query).toHaveBeenCalledWith('EXPLAIN QUERY PLAN SELECT ?', ['true'], { recordHistory: true })
  })

  it('passes bound parameters through the remote batch path', async () => {
    rendered = renderElement(
      <QueryTab
        driver={driverWith(async () => emptyResult)}
        connectionId="remote"
        connectionType="d1"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT :value; SELECT :value"
        onError={() => undefined}
      />,
    )
    typeInto(placeholderInput(rendered.container, 'value'), '001')
    await click(t('development.database.query.run_all'), rendered.container)
    expect(mocks.runBatch).toHaveBeenCalledWith('remote', [
      { sql: 'SELECT ?;', params: ['001'] },
      { sql: 'SELECT ?', params: ['001'] },
    ], true, false)
  })
})

describe('dump and transfer success boundaries', () => {
  it('does not download or report success when a dump page is truncated', async () => {
    const onError = vi.fn()
    const onClose = vi.fn()
    rendered = renderElement(
      <DatabaseDumpDialog
        open
        driver={driverWith(async () => ({ columns: ['id'], rows: [[1]], durationMs: 0, truncated: true }))}
        schema={schema()}
        connectionName="test"
        onClose={onClose}
        onError={onError}
      />,
    )
    await click(t('development.database.dump.run'))
    expect(mocks.downloadTextFile).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/truncated/i))
  })

  it('does not download a dump after cancellation during a page read', async () => {
    let resolve!: (result: QueryResult) => void
    const query = vi.fn(() => new Promise<QueryResult>((done) => { resolve = done }))
    const onError = vi.fn()
    const onClose = vi.fn()
    rendered = renderElement(
      <DatabaseDumpDialog
        open
        driver={driverWith(query)}
        schema={schema()}
        connectionName="test"
        onClose={onClose}
        onError={onError}
      />,
    )
    act(() => button(t('development.database.dump.run')).click())
    await settle()
    await click(t('development.database.transfer.stop'))
    await act(async () => resolve({ columns: ['id', 'rowid'], rows: [[1, 1]], durationMs: 0 }))
    await settle()
    expect(mocks.downloadTextFile).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  function mountTransfer(sourceQuery: StudioDriver['query'], transaction: () => Promise<void>) {
    mocks.createDriver.mockReturnValue({
      type: 'd1',
      label: 'target',
      query: async () => emptyResult,
      transaction,
      isDirty: () => false,
      markSaved: () => undefined,
      close: mocks.targetClose,
    })
    const onError = vi.fn()
    const onClose = vi.fn()
    rendered = renderElement(
      <DataTransferDialog
        open
        sourceDriver={driverWith(sourceQuery)}
        sourceLabel="source"
        sourceConnectionId="source"
        schema={schema()}
        connections={[{
          id: 'target',
          name: 'Target',
          type: 'd1',
          d1AccountId: '',
          d1DatabaseId: '',
          d1DatabaseName: '',
          tursoUrl: '',
          hasSecret: true,
          sort: 0,
          isFavorite: false,
          isPinned: false,
          readOnly: false,
          production: false,
          unlockedUntil: 0,
          createdAt: 0,
          updatedAt: 0,
        }]}
        onClose={onClose}
        onError={onError}
      />,
    )
    const select = document.body.querySelector('select')!
    act(() => {
      select.value = 'target'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    return { onError, onClose }
  }

  it('never starts the target transaction when a transfer page is truncated', async () => {
    const transaction = vi.fn(async () => undefined)
    const { onError } = mountTransfer(
      async () => ({ columns: ['id'], rows: [[1]], durationMs: 0, truncated: true }),
      transaction,
    )
    await click(t('development.database.transfer.run'))
    expect(transaction).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/truncated/i))
  })

  it('does not report success when cancellation arrives during the target transaction', async () => {
    let resolve!: () => void
    const transaction = vi.fn(() => new Promise<void>((done) => { resolve = done }))
    const { onError, onClose } = mountTransfer(
      async () => ({ columns: ['id', 'rowid'], rows: [[1, 1]], durationMs: 0 }),
      transaction,
    )
    act(() => button(t('development.database.transfer.run')).click())
    await settle()
    expect(transaction).toHaveBeenCalledTimes(1)
    await click(t('development.database.transfer.stop'))
    await act(async () => resolve())
    await settle()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('development.database.common.cancel'))
    expect(mocks.targetClose).toHaveBeenCalledTimes(1)
  })
})
