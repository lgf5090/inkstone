// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import type { StudioDriver, StudioQueryOptions } from '../src/client/features/development/database/drivers'
import { QueryTab } from '../src/client/features/development/database/QueryTab'
import { DataTransferDialog } from '../src/client/features/development/database/DataTransferDialog'
import { DatabaseDumpDialog } from '../src/client/features/development/database/DatabaseDumpDialog'
import { DdlPreviewDialog } from '../src/client/features/development/database/DdlPreviewDialog'

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  downloadTextFile: vi.fn(),
  downloadBlob: vi.fn(),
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
  downloadBlob: mocks.downloadBlob,
}))

vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  createDriver: mocks.createDriver,
  validateLocalSqliteHeader: async () => undefined,
}))

const localSource = vi.hoisted(() => ({ schema: null as SchemaModel | null }))

vi.mock('../src/client/features/development/database/schema-utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/schema-utils')>(),
  loadSchema: async () => localSource.schema!,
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
  mocks.downloadBlob.mockReset()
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

  it('keeps SQL file statements literal and separate from editor placeholders', async () => {
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => emptyResult)
    const transaction = vi.fn(async () => undefined)
    rendered = renderElement(
      <QueryTab
        driver={{ ...driverWith(query), transaction }}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT :value, :empty"
        onError={() => undefined}
      />,
    )
    typeInto(placeholderInput(rendered.container, 'value'), 'NULL')
    typeInto(placeholderInput(rendered.container, 'empty'), '')
    await click(t('development.database.query.run_file'), rendered.container)
    const file = new File(['SELECT :value; SELECT :value, :empty;'], 'literal.sql', { type: 'text/plain' })
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]')!
    act(() => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(query).not.toHaveBeenCalled()
    expect(transaction).not.toHaveBeenCalled()
    await click(t('development.database.import.run'))

    expect(transaction).toHaveBeenCalledWith([
      { sql: 'SELECT :value;' },
      { sql: 'SELECT :value, :empty;' },
    ], { confirmProduction: true, foreignKeysOff: true, signal: expect.any(AbortSignal) })
    expect(rendered.container.querySelector('textarea')?.value).toBe('SELECT :value, :empty')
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
    expect(query).toHaveBeenCalledWith('EXPLAIN QUERY PLAN SELECT ?', ['true'], { recordHistory: true, signal: expect.any(AbortSignal) })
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
    ], true, false, expect.any(AbortSignal))
  })
})

describe('QueryTab cancellation', () => {
  it.each([
    { label: 'development.database.query.run', sql: 'SELECT 1' },
    { label: 'development.database.query.explain', sql: 'SELECT 1' },
  ] as const)('aborts $label and reports cancellation instead of success', async ({ label, sql }) => {
    let rejectQuery!: (reason?: unknown) => void
    const query = vi.fn((_sql: string, _params?: unknown[], _options?: StudioQueryOptions) => new Promise<QueryResult>((_resolve, reject) => {
      rejectQuery = reject
    }))
    const onError = vi.fn()
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql={sql}
        onError={onError}
      />,
    )

    await click(t(label), rendered.container)
    const signal = query.mock.calls[0]?.[2]?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    await click(t('development.database.query.file_stop'), rendered.container)
    expect(signal?.aborted).toBe(true)
    await act(async () => rejectQuery(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()

    expect(document.body.textContent).toContain(t('tasks.edit_cancelled'))
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(button(t('development.database.query.run'), rendered.container).disabled).toBe(false)
  })

  it('explains that stopping a remote query does not cancel the submitted database work', async () => {
    let rejectQuery!: (reason?: unknown) => void
    const query = vi.fn((_sql: string, _params?: unknown[], _options?: StudioQueryOptions) => new Promise<QueryResult>((_resolve, reject) => {
      rejectQuery = reject
    }))
    const driver = { ...driverWith(query), type: 'd1' as const, canCancelQuery: false }
    rendered = renderElement(
      <QueryTab
        driver={driver}
        connectionId="remote"
        connectionType="d1"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT 1"
        onError={() => undefined}
      />,
    )
    await click(t('development.database.query.run'), rendered.container)
    await click(t('development.database.query.file_stop'), rendered.container)
    await act(async () => rejectQuery(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()

    expect(document.body.textContent).toContain(t('tasks.edit_cancelled'))
    expect(document.body.textContent).toContain('The main-thread SQLite fallback cannot interrupt an active query; Worker cancellation requires a file-backed Worker.')
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('aborts the current SQL file statement and never reports a cancelled file as finished', async () => {
    let rejectQuery!: (reason?: unknown) => void
    const query = vi.fn((_sql: string, _params?: unknown[], _options?: StudioQueryOptions) => new Promise<QueryResult>((_resolve, reject) => {
      rejectQuery = reject
    }))
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql=""
        onError={() => undefined}
      />,
    )
    await click(t('development.database.query.run_file'), rendered.container)
    const file = new File(['SELECT 1; SELECT 2;'], 'cancel.sql', { type: 'text/plain' })
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]')!
    act(() => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    const batch = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((entry) => entry.textContent === t('development.database.dump.mode_batch'))!
    act(() => batch.click())
    await click(t('development.database.import.run'))

    const signal = query.mock.calls[0]?.[2]?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    await click(t('development.database.transfer.stop'))
    expect(signal?.aborted).toBe(true)
    await act(async () => rejectQuery(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()

    expect(query).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain(t('development.database.common.cancel'))
    expect(mocks.toast).not.toHaveBeenCalled()
  })
})

describe('DDL preview dismissal', () => {
  it('ignores Escape, backdrop, and close-button dismissal while executing', async () => {
    const onClose = vi.fn()
    rendered = renderElement(
      <DdlPreviewDialog
        plan={{
          statements: ['SELECT 1'],
          warnings: [],
          summary: { createdTables: 0, rebuiltTables: 0, droppedTables: 0, createdIndexes: 0, droppedIndexes: 0 },
          status: 'ready',
          manualReasons: [],
        }}
        remote={false}
        executing
        onClose={onClose}
        onExecute={() => undefined}
      />,
    )

    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await act(async () => dialog.parentElement!.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    const close = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (element) => element.getAttribute('aria-label') === t('common.close'),
    )
    expect(close).toBeUndefined()

    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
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
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/truncated/i))
  })

  it('aborts the current dump page read and does not download or report success', async () => {
    let rejectQuery!: (reason?: unknown) => void
    const query = vi.fn((_sql: string, _params?: unknown[], _options?: StudioQueryOptions) => new Promise<QueryResult>((_resolve, reject) => {
      rejectQuery = reject
    }))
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
    const signal = query.mock.calls[0]?.[2]?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => dialog.parentElement!.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onClose).not.toHaveBeenCalled()
    await click(t('development.database.transfer.stop'))
    expect(signal?.aborted).toBe(true)
    await act(async () => rejectQuery(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('tasks.edit_cancelled'))
  })

  function mountTransfer(sourceQuery: StudioDriver['query'], transaction: StudioDriver['transaction']) {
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

  it('uses a picked local SQLite file as the transfer source', async () => {
    localSource.schema = schema()
    const { onError } = mountTransfer(async () => emptyResult, vi.fn(async () => undefined))
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File([new Uint8Array([1])], 'local.sqlite')
    await act(async () => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(onError).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('development.database.transfer.file_ready', { name: 'local.sqlite', tables: 1 }))
  })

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

  it('aborts the target transaction without reporting success or a generic failure', async () => {
    let rejectTransaction!: (reason?: unknown) => void
    const transaction = vi.fn((_statements: Parameters<StudioDriver['transaction']>[0], _options?: StudioQueryOptions) => new Promise<void>((_resolve, reject) => {
      rejectTransaction = reject
    }))
    const { onError, onClose } = mountTransfer(
      async () => ({ columns: ['id', 'rowid'], rows: [[1, 1]], durationMs: 0 }),
      transaction,
    )
    act(() => button(t('development.database.transfer.run')).click())
    await settle()
    expect(transaction).toHaveBeenCalledTimes(1)
    const signal = transaction.mock.calls[0]?.[1]?.signal
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => dialog.parentElement!.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onClose).not.toHaveBeenCalled()
    await click(t('development.database.transfer.stop'))
    expect(signal?.aborted).toBe(true)
    await act(async () => rejectTransaction(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('development.database.common.cancel'))
    expect(mocks.targetClose).toHaveBeenCalledTimes(1)
  })

  it('aborts the current transfer source read before starting the target transaction', async () => {
    let rejectQuery!: (reason?: unknown) => void
    const query = vi.fn((_sql: string, _params?: unknown[], _options?: StudioQueryOptions) => new Promise<QueryResult>((_resolve, reject) => {
      rejectQuery = reject
    }))
    const transaction = vi.fn(async () => undefined)
    const { onError } = mountTransfer(query, transaction)
    act(() => button(t('development.database.transfer.run')).click())
    await settle()
    const signal = query.mock.calls[0]?.[2]?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    await click(t('development.database.transfer.stop'))
    expect(signal?.aborted).toBe(true)
    await act(async () => rejectQuery(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()

    expect(transaction).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('development.database.common.cancel'))
  })
})
