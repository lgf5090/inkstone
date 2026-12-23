// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import { isAbortError, type StudioDriver } from '../src/client/features/development/database/drivers'
import { databaseCapabilitySummary } from '../src/client/features/development/database/capability-text'
import { DatabaseDumpDialog } from '../src/client/features/development/database/DatabaseDumpDialog'
import { QueryTab } from '../src/client/features/development/database/QueryTab'
import { ExportPanel } from '../src/client/features/development/database/ExportPanel'

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  downloadBlob: vi.fn(),
  copyText: vi.fn(async () => true),
  createExport: vi.fn(async () => ({ id: 'export-1', size: 10, url: '/export-1' })),
  fetchExportBlob: vi.fn(async () => new Blob(['csv'])),
}))

vi.mock('../src/client/store/ui', () => ({ useUi: { getState: () => ({ toast: mocks.toast }) } }))
vi.mock('../src/client/lib/clipboard', () => ({ copyText: mocks.copyText }))
vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  getSettings: vi.fn(async () => ({ historyLimit: 30 })),
  listHistory: vi.fn(async () => []),
  listSavedQueries: vi.fn(async () => []),
  listExports: vi.fn(async () => []),
  createExport: mocks.createExport,
  fetchExportBlob: mocks.fetchExportBlob,
  deleteExport: vi.fn(async () => undefined),
  clearExports: vi.fn(async () => 0),
}))
vi.mock('../src/client/features/development/database/export-utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/export-utils')>(),
  downloadBlob: mocks.downloadBlob,
}))
vi.mock('../src/client/features/development/database/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}))
vi.mock('../src/client/features/development/database/ResultGrid', () => ({ ResultGrid: () => null }))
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
const emptySchema: SchemaModel = { tables: [], views: [], triggers: [], indexes: [] }
const emptyResult: QueryResult = { columns: [], rows: [], durationMs: 0 }

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  mocks.toast.mockReset()
  mocks.downloadBlob.mockReset()
  mocks.copyText.mockReset().mockResolvedValue(true)
  mocks.createExport.mockReset().mockResolvedValue({ id: 'export-1', size: 10, url: '/export-1' })
  mocks.fetchExportBlob.mockReset().mockResolvedValue(new Blob(['csv']))
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 16; index++) await Promise.resolve()
  })
}

function button(label: string, root: HTMLElement | Document = document.body): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function radio(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((entry) => entry.textContent?.includes(text))
  if (!found) throw new Error(`missing radio ${text}`)
  return found
}

function exportPanel(): HTMLElement {
  const panel = document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${t('development.database.export.title')}"]`)
  if (!panel) throw new Error('missing export panel')
  return panel
}

async function click(label: string, root: HTMLElement | Document = document.body): Promise<void> {
  act(() => button(label, root).click())
  await settle()
}

async function chooseFile(content: string, name: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]')!
  const file = new File([content], name, { type: 'application/octet-stream' })
  act(() => {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}

function driverWith(query: StudioDriver['query'], transaction?: StudioDriver['transaction'], type: StudioDriver['type'] = 'sqlite'): StudioDriver {
  return {
    type,
    label: 'test',
    query,
    transaction: transaction ?? (async () => undefined),
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

function schema(): SchemaModel {
  const parsed = parseCreateTable('CREATE TABLE target (id INTEGER PRIMARY KEY, name TEXT, score REAL)')
  if (!parsed) throw new Error('could not parse table')
  return { tables: [parsed], views: [], triggers: [], indexes: [] }
}

function mountRestore(driver: StudioDriver, model: SchemaModel = schema(), ensureWritable?: () => Promise<boolean>) {
  const onError = vi.fn()
  rendered = renderElement(
    <DatabaseDumpDialog
      open
      mode="restore"
      driver={driver}
      schema={model}
      connectionName="test"
      ensureWritable={ensureWritable}
      onClose={() => undefined}
      onError={onError}
    />,
  )
  return { onError }
}

describe('SQL restore wizard', () => {
  it('opens from QueryTab without executing immediately or changing the SQL draft', async () => {
    const query = vi.fn(async () => emptyResult)
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        initialSql="SELECT 7"
        onError={() => undefined}
      />,
    )
    await click(t('development.database.query.run_file'), rendered.container)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('[role="dialog"] input[type="file"]')).not.toBeNull()
    expect(query).not.toHaveBeenCalled()
    expect(rendered.container.querySelector('textarea')?.value).toBe('SELECT 7')
  })

  it('previews dangerous SQL, explains the driver capability, and executes the prepared transaction', async () => {
    const transaction = vi.fn(async () => undefined)
    const query = vi.fn(async () => emptyResult)
    mountRestore(driverWith(query, transaction))
    await chooseFile('BEGIN; DROP TABLE old_items; CREATE TABLE target (id INTEGER); COMMIT;', 'backup.sql')
    expect(document.body.textContent).toContain('DROP TABLE old_items')
    expect(document.body.textContent).toContain(databaseCapabilitySummary('sqlite'))
    expect(query).not.toHaveBeenCalled()
    await click(t('development.database.import.run'))
    expect(transaction).toHaveBeenCalledWith([
      { sql: 'DROP TABLE old_items;' },
      { sql: 'CREATE TABLE target (id INTEGER);' },
    ], { confirmProduction: true, foreignKeysOff: true, signal: expect.any(AbortSignal) })
    expect(query).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }))
  })

  it('shows the exact batch failure position and the results completed before it', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FAIL')) throw new Error('constraint failed')
      return { columns: ['value'], rows: [[1]], durationMs: 4, rowsAffected: 1 }
    })
    mountRestore(driverWith(query))
    await chooseFile('SELECT 1; SELECT FAIL; SELECT 3;', 'partial.sql')
    act(() => radio('Batch').click())
    await click(t('development.database.import.run'))
    expect(document.body.textContent).toContain('#2')
    expect(document.body.textContent).toContain('constraint failed')
    expect(document.body.textContent).toContain(t('development.database.query.result', { n: 1 }))
    expect(document.body.textContent).toContain(t('development.database.import.preview', { rows: 1, columns: 1 }))
    expect(query).toHaveBeenCalledTimes(2)
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }))
  })

  it('shows D1 limits and requires batch mode when a transaction exceeds 500 statements', async () => {
    const transaction = vi.fn(async () => undefined)
    mountRestore(driverWith(async () => emptyResult, transaction, 'd1'))
    await chooseFile(Array.from({ length: 501 }, (_, index) => `SELECT ${index};`).join('\n'), 'large.sql')
    expect(document.body.textContent).toContain('100 KB SQL per statement')
    expect(button(t('development.database.import.run')).disabled).toBe(true)
    expect(document.body.textContent).toContain(t('development.database.transfer.too_many_statements', { max: 500 }))
    act(() => radio('Batch').click())
    expect(button(t('development.database.import.run')).disabled).toBe(false)
    expect(transaction).not.toHaveBeenCalled()
  })
})

describe('JSON and NDJSON restore', () => {
  it('maps JSON columns to a target table and imports them in one transaction', async () => {
    const transaction = vi.fn(async () => undefined)
    const ensureWritable = vi.fn(async () => true)
    mountRestore(driverWith(async () => emptyResult, transaction), schema(), ensureWritable)
    await chooseFile('[{"id":1,"name":"Ada","score":1.5}]', 'rows.json')
    const select = document.querySelector<HTMLButtonElement>(`[role="dialog"] button[aria-label="${t('development.database.query.peek_table')}"]`)
    if (!select) throw new Error('missing target table selector')
    act(() => select.click())
    const target = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]')]
      .find((entry) => entry.textContent?.trim() === 'target')
    if (!target) throw new Error('missing target table option')
    act(() => target.click())
    await settle()
    expect(document.body.textContent).toContain(t('development.database.import.preview', { rows: 1, columns: 3 }))
    await click(t('development.database.import.run'))
    expect(ensureWritable).toHaveBeenCalledTimes(1)
    expect(transaction).toHaveBeenCalledWith([
      { sql: 'INSERT INTO "target" ("id", "name", "score") VALUES (1, \'Ada\', 1.5);' },
    ], { confirmProduction: true, signal: expect.any(AbortSignal) })
  })

  it('rejects malformed NDJSON with its line number before any write', async () => {
    const transaction = vi.fn(async () => undefined)
    const { onError } = mountRestore(driverWith(async () => emptyResult, transaction))
    await chooseFile('{"id":1}\nnot-json\n', 'rows.ndjson')
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/line 2/i)
    expect(button(t('development.database.import.run')).disabled).toBe(true)
    expect(transaction).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })
})

describe('query result metrics', () => {
  it('shows zero-valued read/write/change meta, duration, and truncation', async () => {
    const query = vi.fn(async () => ({
      columns: ['id'],
      rows: [[1]],
      durationMs: 12,
      rowsAffected: 0,
      meta: { rows_read: 0, rows_written: 0, changes: 0 },
      truncated: true,
    }))
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        initialSql="SELECT 1"
        onError={() => undefined}
      />,
    )
    await click(t('development.database.query.run'), rendered.container)
    const metrics = rendered.container.querySelector('[data-query-metrics]')
    expect(metrics?.textContent).toContain(t('development.database.query.rows_read', { count: 0 }))
    expect(metrics?.textContent).toContain(t('development.database.query.rows_written', { count: 0 }))
    expect(metrics?.textContent).toContain(t('development.database.query.affected', { count: 0 }))
    expect(metrics?.textContent).toContain(`12${t('development.database.query.ms')}`)
    expect(rendered.container.textContent).toContain(t('development.database.query.truncated', { rows: 2_000, size: 8 }))
  })
})

describe('explicit export scope', () => {
  it('distinguishes the current page, selected rows, and all loaded visible rows', async () => {
    rendered = renderElement(
      <ExportPanel
        columns={['id']}
        rows={[[1], [2], [3]]}
        pageRows={[[1], [2]]}
        tableName="target"
        selectedRows={new Set([2])}
      />,
    )
    await click(t('development.database.export.button'), rendered.container)
    expect(radio(`${t('development.database.table.page')} (2)`)).not.toBeNull()
    expect(radio(t('development.database.export.selected_rows', { count: 1 }))).not.toBeNull()
    expect(radio(t('development.database.export.all_rows', { count: 3 }))).not.toBeNull()

    act(() => radio(`${t('development.database.table.page')} (2)`).click())
    await click(t('development.database.export.export'), exportPanel())
    expect(mocks.copyText).toHaveBeenLastCalledWith('\uFEFFid\r\n1\r\n2')

    await click(t('development.database.export.button'), rendered.container)
    act(() => radio(t('development.database.export.selected_rows', { count: 1 })).click())
    await click(t('development.database.export.export'), exportPanel())
    expect(mocks.copyText).toHaveBeenLastCalledWith('\uFEFFid\r\n3')

    await click(t('development.database.export.button'), rendered.container)
    act(() => radio(t('development.database.export.all_rows', { count: 3 })).click())
    await click(t('development.database.export.export'), exportPanel())
    expect(mocks.copyText).toHaveBeenLastCalledWith('\uFEFFid\r\n1\r\n2\r\n3')
  })

  it('falls back to defaults when stored export settings contain invalid field types', async () => {
    localStorage.setItem('inkstone.development.database.export', JSON.stringify({
      format: 'evil',
      target: 'evil',
      scope: 'bad',
      delimiter: 5,
      lineTerminator: null,
      encloser: 7,
      nullText: [],
    }))
    rendered = renderElement(
      <ExportPanel columns={['id']} rows={[[1]]} tableName="target" selectedRows={new Set()} />,
    )
    await click(t('development.database.export.button'), rendered.container)
    expect(JSON.parse(localStorage.getItem('inkstone.development.database.export')!)).toEqual({
      format: 'csv',
      target: 'clipboard',
      scope: 'visible',
      delimiter: ',',
      lineTerminator: '\\r\\n',
      encloser: '"',
      nullText: 'NULL',
    })
  })

  it('saves oversized selected exports locally without uploading to the server', async () => {
    const big = 'x'.repeat(8 * 1024 * 1024 + 1)
    rendered = renderElement(
      <ExportPanel columns={['id']} rows={[[big]]} tableName="target" selectedRows={new Set()} />,
    )
    await click(t('development.database.export.button'), rendered.container)
    act(() => radio(t('development.database.export.file')).click())
    await click(t('development.database.export.export'), exportPanel())
    expect(mocks.createExport).not.toHaveBeenCalled()
    expect(mocks.downloadBlob).toHaveBeenCalledWith('target.csv', expect.any(Blob))
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: t('development.database.export.server_too_large_local', { mb: 8 }),
    }))
  })

  it('marks truncated files as partial and includes the truncation warning in the result', async () => {
    rendered = renderElement(
      <ExportPanel columns={['id']} rows={[[1], [2]]} tableName="target" selectedRows={new Set()} truncated />,
    )
    await click(t('development.database.export.button'), rendered.container)
    expect(document.body.textContent).toContain(t('development.database.export.truncated_note'))
    act(() => radio(t('development.database.export.file')).click())
    await click(t('development.database.export.export'), exportPanel())
    expect(mocks.createExport).toHaveBeenCalledWith(expect.objectContaining({ filename: 'target.partial.csv' }))
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: t('development.database.export.truncated_note') }))
  })
})
