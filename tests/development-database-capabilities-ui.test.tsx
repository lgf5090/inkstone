// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import { QueryTab } from '../src/client/features/development/database/QueryTab'
import { SchemaEditor } from '../src/client/features/development/database/SchemaEditor'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'

const mocks = vi.hoisted(() => ({
  runBatch: vi.fn(async () => [] as QueryResult[]),
}))

vi.mock('../src/client/lib/hooks', () => ({
  useMediaQuery: () => false,
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: vi.fn() }) },
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  getSettings: vi.fn(async () => ({ historyLimit: 30 })),
  listHistory: vi.fn(async () => []),
  listSavedQueries: vi.fn(async () => []),
  runBatch: mocks.runBatch,
}))

vi.mock('../src/client/features/development/database/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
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

const emptyResult: QueryResult = { columns: [], rows: [], durationMs: 0 }
let rendered: RenderedElement | null = null

function driverWith(query: StudioDriver['query']): StudioDriver {
  return {
    type: 'sqlite',
    label: 'D1 test',
    query,
    transaction: async () => undefined,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

function button(label: string, root: HTMLElement): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  mocks.runBatch.mockReset().mockResolvedValue([])
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('QueryTab capability limits', () => {
  it('disables D1 execution before a request when UTF-8 SQL exceeds 100 KB and exposes the reason', async () => {
    const query = vi.fn(async () => emptyResult)
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="remote"
        connectionType="d1"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql={`SELECT '${'é'.repeat(60 * 1024)}'`}
        onError={() => undefined}
      />,
    )
    await settle()

    const run = button(t('development.database.query.run'), rendered.container)
    expect(run.disabled).toBe(true)
    expect(button(t('development.database.query.explain'), rendered.container).disabled).toBe(true)
    const reasonId = run.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId!)?.textContent).toMatch(/100 KB/)
    act(() => run.click())
    expect(query).not.toHaveBeenCalled()
    expect(mocks.runBatch).not.toHaveBeenCalled()
  })

  it('disables D1 execution before a request when a statement binds more than 100 parameters', async () => {
    const query = vi.fn(async () => emptyResult)
    const parameters = Array.from({ length: 101 }, (_, index) => `:p${index}`).join(', ')
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="remote"
        connectionType="d1"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql={`SELECT ${parameters}`}
        onError={() => undefined}
      />,
    )
    await settle()

    const run = button(t('development.database.query.run'), rendered.container)
    expect(run.disabled).toBe(true)
    const reasonId = run.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId!)?.textContent).toMatch(/100 parameter/)
    act(() => run.click())
    expect(query).not.toHaveBeenCalled()
    expect(mocks.runBatch).not.toHaveBeenCalled()
  })

  it('disables D1 query cancellation and shows why before the query finishes', async () => {
    let resolve!: (result: QueryResult) => void
    const query = vi.fn(() => new Promise<QueryResult>((done) => { resolve = done }))
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="remote"
        connectionType="d1"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql="SELECT 1"
        onError={() => undefined}
      />,
    )
    const container = rendered.container
    await settle()
    act(() => button(t('development.database.query.run'), container).click())
    await settle()

    const stop = button(t('development.database.query.file_stop'), container)
    expect(stop.disabled).toBe(true)
    const reasonId = stop.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId!)?.textContent).toMatch(/cannot be cancelled/)
    await act(async () => resolve(emptyResult))
    await settle()
  })
})

describe('SchemaEditor capability notices', () => {
  it('shows D1 batch transaction and foreign-key toggle reasons before execution', async () => {
    const table = parseCreateTable('CREATE TABLE users (id INTEGER PRIMARY KEY)')
    if (!table) throw new Error('could not parse table')
    const driver = { ...driverWith(async () => emptyResult), type: 'd1' as const }
    rendered = renderElement(
      <SchemaEditor
        driver={driver}
        table={table}
        schemaModel={{ tables: [table], views: [], triggers: [], indexes: [] }}
        onError={() => undefined}
      />,
    )
    await settle()

    expect(rendered.container.textContent).toContain('atomic batch transaction')
    expect(rendered.container.textContent).toContain('cannot toggle PRAGMA foreign_keys')
  })
})
