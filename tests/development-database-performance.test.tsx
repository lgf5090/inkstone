// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { EditorState } from '@codemirror/state'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ParsedTable, SchemaModel } from '../src/shared/development/database/types'
import { findStatementRangeAt, splitSqlStatements } from '../src/shared/development/database/sql-utils'
import { initI18n, setLocale } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ResultGrid } from '../src/client/features/development/database/ResultGrid'
import { statementDecorations } from '../src/client/features/development/database/SqlEditorImpl'
import { StudioSidebar, type StudioSidebarProps } from '../src/client/features/development/database/StudioSidebar'
import { SvgFlow } from '../src/client/features/development/database/SvgFlow'
import { buildErdLayout } from '../src/client/features/development/database/flow-layout'
import { buildExportSvg, downloadFlowPng } from '../src/client/features/development/database/flow-export'
import {
  buildDatabaseDump,
  DataTransferCancelledError,
  DEFAULT_DUMP_BUDGET,
  MAX_TOTAL_BYTES,
  writeDatabaseDump,
} from '../src/client/features/development/database/transfer-ops'

const SQL_BUDGET_BYTES = 8 * 1024 * 1024
const RESULT_ROWS = 2_000
const RESULT_COLUMNS = 64
const RESULT_CELL_BUDGET = 1_700
const SCHEMA_OBJECTS = 2_000
const SIDEBAR_OBJECT_BUDGET = 60
const ERD_TABLES = 200
const MINIMAP_HEIGHT_BUDGET = 160
const PNG_PIXEL_BUDGET = 16_000_000
const DUMP_ROWS = 20_000
const OPERATION_TIME_BUDGET_MS = 5_000
const SQL_SCAN_BUDGET_MS = 100

let rendered: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function column(name: string) {
  return {
    name,
    type: 'TEXT',
    notNull: false,
    pk: false,
    pkPosition: 0,
    default: null,
    unique: false,
    autoIncrement: false,
  }
}

function table(index: number, columnCount = 2): ParsedTable {
  const name = `table_${String(index).padStart(4, '0')}`
  return {
    name,
    sql: '',
    columns: Array.from({ length: columnCount }, (_, position) => column(`column_${position}`)),
    tableConstraints: [],
    withoutRowid: false,
    strict: false,
  }
}

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

function elapsedSince(start: number): number {
  return performance.now() - start
}

function sidebarProps(schema: SchemaModel): StudioSidebarProps {
  const noop = () => undefined
  return {
    connections: [],
    loading: false,
    selection: { kind: 'local', name: 'local.db' },
    localName: 'local.db',
    schema,
    schemaLoading: false,
    tableSearch: '',
    onTableSearch: noop,
    connSearch: '',
    onConnSearch: noop,
    connFilter: 'all',
    onConnFilter: noop,
    onSelectSaved: noop,
    onSelectLocal: noop,
    onNewLocal: noop,
    onNew: noop,
    onEdit: noop,
    onDelete: noop,
    onToggleFavorite: noop,
    onTogglePinned: noop,
    onReorder: noop,
    onMove: noop,
    onOpenData: noop,
    onOpenSchema: noop,
    onViewSql: noop,
  }
}

function dumpDriver(totalRows: number) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (!sql.includes('FROM "t"')) return { columns: [], rows: [], durationMs: 0 }
    const start = params.length > 0 ? Number(params[0]) : 0
    const end = Math.min(totalRows, start + 500)
    return {
      columns: ['id', 'value'],
      rows: Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
        const id = start + offset + 1
        return [id, `value-${id}`]
      }),
      durationMs: 0,
    }
  })
  return { query }
}

const dumpSchema: SchemaModel = {
  tables: [{
    ...table(0),
    name: 't',
    sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)',
    columns: [{ ...column('id'), type: 'INTEGER', pk: true, pkPosition: 1, notNull: true }, column('value')],
  }],
  views: [],
  triggers: [],
  indexes: [],
}

describe('database Studio performance budgets', () => {
  it('keeps DatabaseApp and ERD lazy while SQLite and the SQL editor stay on demand', () => {
    const development = source('../src/client/features/development/DevelopmentApp.tsx')
    const studio = source('../src/client/features/development/database/StudioApp.tsx')
    const editor = source('../src/client/features/development/database/SqlEditor.tsx')
    const drivers = source('../src/client/features/development/database/drivers.ts')
    const memory = source('../src/client/features/development/database/sqlite-memory.ts')

    expect(development).not.toMatch(/import\s+\{\s*DatabaseApp\s*\}\s+from/)
    expect(development).toMatch(/const DatabaseApp = lazy\(\(\) =>\s*import\('\.\/database\/DatabaseApp'\)/)
    const studioSupport = source('../src/client/features/development/database/studio-app-support.tsx')
    expect(studio).not.toMatch(/import\s+\{\s*ErdView\s*\}\s+from/)
    expect(studioSupport).toMatch(/const ErdView = lazy\(\(\) =>\s*import\('\.\/ErdView'\)/)
    expect(studio).toMatch(/<Suspense[\s\S]*?<ErdView/)
    expect(editor).toContain("import('./SqlEditorImpl')")
    expect(drivers).not.toMatch(/import\s+\{\s*MemorySqliteDriver\s*\}\s+from/)
    expect(drivers).toContain("import('./sqlite-memory')")
    expect(drivers).toContain("new Worker(new URL('./sqlite-worker.ts', import.meta.url)")
    expect(memory).toContain("import('sql.js')")
  })

  it('scans an 8 MB SQL document within the interaction budget', () => {
    const prefix = "SELECT '"
    const suffix = "';\nSELECT 1;"
    const sql = prefix + 'x'.repeat(SQL_BUDGET_BYTES - prefix.length - suffix.length) + suffix
    const start = performance.now()

    const statements = splitSqlStatements(sql)
    const range = findStatementRangeAt(sql, prefix.length + 10)

    expect(statements).toHaveLength(2)
    expect(range).toEqual({ from: 0, to: SQL_BUDGET_BYTES - suffix.length + 2 })
    expect(elapsedSince(start)).toBeLessThan(SQL_SCAN_BUDGET_MS)
  })

  it('bounds statement decorations to the editor viewport', () => {
    const lines = ['SELECT', ...Array.from({ length: 1_998 }, (_, index) => `  ${index},`), '  1', ';']
    const doc = lines.join('\n')
    const head = lines.slice(0, 1_000).join('\n').length
    const state = EditorState.create({ doc, selection: { anchor: head } })
    const range = findStatementRangeAt(doc, head)
    const decorations = statementDecorations({
      state,
      visibleRanges: [{ from: state.doc.line(100).from, to: state.doc.line(120).from }],
    }, range)
    let count = 0
    decorations.between(0, doc.length, () => { count++ })

    expect(range).toEqual({ from: 0, to: doc.length })
    expect(count).toBe(20)
  })

  it('virtualizes a 2000-row by 64-column result within the DOM cell budget', () => {
    const columns = Array.from({ length: RESULT_COLUMNS }, (_, index) => `column_${index}`)
    const rows = Array.from({ length: RESULT_ROWS }, (_, row) => (
      columns.map((_, columnIndex) => `row-${row}-column-${columnIndex}`)
    ))
    const start = performance.now()
    rendered = renderElement(<ResultGrid columns={columns} rows={rows} />)

    const grid = rendered.container.querySelector('[role="grid"]')
    expect(grid?.getAttribute('aria-rowcount')).toBe(String(RESULT_ROWS + 1))
    expect(grid?.getAttribute('aria-colcount')).toBe(String(RESULT_COLUMNS + 1))
    expect(rendered.container.querySelectorAll('[role="columnheader"]')).toHaveLength(RESULT_COLUMNS + 1)
    expect(rendered.container.querySelectorAll('[data-cell]').length).toBeLessThanOrEqual(RESULT_CELL_BUDGET)
    expect(elapsedSince(start)).toBeLessThan(OPERATION_TIME_BUDGET_MS)
  })

  it('virtualizes columns beyond the budget and reveals them on horizontal scroll', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const columns = Array.from({ length: 100 }, (_, index) => `column_${index}`)
    const rows = Array.from({ length: 100 }, (_, row) => columns.map((_, column) => `row-${row}-column-${column}`))
    rendered = renderElement(<ResultGrid columns={columns} rows={rows} />)

    const grid = rendered.container.querySelector<HTMLElement>('[role="grid"]')!
    const viewport = grid.parentElement!
    expect(grid.getAttribute('data-column-virtualization')).toBe('true')
    expect(rendered.container.querySelectorAll('[role="columnheader"]').length).toBeLessThan(columns.length)
    expect(rendered.container.querySelectorAll('[data-cell]').length).toBeLessThan(2_000)
    expect(rendered.container.textContent).not.toContain('column_99')

    await act(async () => {
      viewport.scrollLeft = 14_000
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(rendered.container.textContent).toContain('column_99')
    expect(rendered.container.textContent).not.toContain('column_0')
    expect(rendered.container.querySelectorAll('[role="columnheader"]').length).toBeLessThan(columns.length)
  })

  it('renders at most 60 objects for a 2000-object sidebar schema', () => {
    const schema: SchemaModel = {
      tables: Array.from({ length: SCHEMA_OBJECTS }, (_, index) => table(index)),
      views: [],
      triggers: [],
      indexes: [],
    }
    const start = performance.now()
    rendered = renderElement(<StudioSidebar {...sidebarProps(schema)} />)

    const objectButtons = [...rendered.container.querySelectorAll<HTMLButtonElement>('button[title]')]
      .filter((button) => /^table_\d+$/.test(button.title))
    expect(objectButtons).toHaveLength(SIDEBAR_OBJECT_BUDGET)
    expect(rendered.container.textContent).toContain('2000')
    expect(elapsedSince(start)).toBeLessThan(OPERATION_TIME_BUDGET_MS)
  })

  it('limits 2000 views and triggers while retaining their full counts', () => {
    const schema: SchemaModel = {
      tables: [],
      views: Array.from({ length: SCHEMA_OBJECTS }, (_, index) => ({ name: `view_${index}`, sql: `CREATE VIEW view_${index} AS SELECT 1` })),
      triggers: Array.from({ length: SCHEMA_OBJECTS }, (_, index) => ({ name: `trigger_${index}`, sql: `CREATE TRIGGER trigger_${index} AFTER INSERT ON t BEGIN SELECT 1; END`, table: 't' })),
      indexes: [],
    }
    rendered = renderElement(<StudioSidebar {...sidebarProps(schema)} />)

    expect(rendered.container.querySelectorAll('[data-studio-object="view"]').length).toBeLessThanOrEqual(SIDEBAR_OBJECT_BUDGET)
    expect(rendered.container.querySelectorAll('[data-studio-object="trigger"]').length).toBeLessThanOrEqual(SIDEBAR_OBJECT_BUDGET)
    expect(rendered.container.textContent).toContain('2000')
  })

  it('lays out 200 ERD tables and caps the minimap height', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1_200)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
    const tables = Array.from({ length: ERD_TABLES }, (_, index) => table(index, 12))
    const start = performance.now()
    const layout = buildErdLayout(tables)
    expect(layout.nodes).toHaveLength(ERD_TABLES)

    rendered = renderElement(
      <SvgFlow
        nodes={layout.nodes}
        edges={layout.edges}
        viewport={{ x: 600, y: 400, zoom: 1 }}
        renderNode={(id) => <span>{id}</span>}
      />,
    )
    await act(async () => { await Promise.resolve() })

    const minimap = rendered.container.querySelector<SVGSVGElement>('div[aria-hidden="true"] > svg[width][height]')
    expect(minimap).not.toBeNull()
    expect(Number(minimap?.getAttribute('height'))).toBeLessThanOrEqual(MINIMAP_HEIGHT_BUDGET)
    expect(Number(minimap?.getAttribute('width'))).toBeLessThanOrEqual(120)
    expect(rendered.container.querySelectorAll('[data-flow-node]').length).toBeLessThanOrEqual(80)
    expect(elapsedSince(start)).toBeLessThan(OPERATION_TIME_BUDGET_MS)
  })

  it('keeps a 200-table PNG inside the pixel budget and rejects oversized raster exports', async () => {
    const tables = Array.from({ length: ERD_TABLES }, (_, index) => table(index, 8))
    const layout = buildErdLayout(tables)
    const palette = {
      accent: '#8b5cf6',
      border: '#e4e4e7',
      surface: '#ffffff',
      text: '#18181b',
      muted: '#71717a',
      background: '#ffffff',
    }
    const exported = buildExportSvg(layout.nodes, layout.edges, () => null, palette)
    expect(exported.width * exported.height).toBeLessThanOrEqual(PNG_PIXEL_BUDGET)

    await expect(downloadFlowPng(
      [{ id: 'oversized', x: 0, y: 0, width: 5_000, height: 5_000 }],
      [],
      () => null,
      'oversized',
    )).rejects.toThrow(/pixel budget/i)
  })

  it('streams a 20k-row dump as bounded chunks with backpressure', async () => {
    const chunks: string[] = []
    const summary = await writeDatabaseDump(dumpDriver(DUMP_ROWS), dumpSchema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
    }, async (chunk) => {
      await Promise.resolve()
      chunks.push(chunk)
    })

    expect(summary.rows).toBe(DUMP_ROWS)
    expect(chunks.length).toBeGreaterThan(1)
    expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThanOrEqual(120_000)
    expect(summary.bytes).toBe(chunks.reduce((total, chunk) => total + new TextEncoder().encode(chunk).byteLength, 0))
    expect(summary.bytes).toBeLessThanOrEqual(MAX_TOTAL_BYTES)
    expect(chunks.at(-1)).toBe('PRAGMA foreign_keys = ON;\n')
  }, 15_000)

  it('stops a dump stream between chunks when cancelled', async () => {
    let writes = 0
    await expect(writeDatabaseDump(dumpDriver(100), dumpSchema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
      shouldCancel: () => writes >= 2,
    }, () => { writes++ })).rejects.toBeInstanceOf(DataTransferCancelledError)
    expect(writes).toBe(2)
  })

  it('builds a bounded 20k-row dump from 500-row pages', async () => {
    const driver = dumpDriver(DUMP_ROWS)
    const start = performance.now()
    const plan = await buildDatabaseDump(driver, dumpSchema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
    })

    expect(plan.rows).toBe(DUMP_ROWS)
    expect(plan.bytes).toBeLessThanOrEqual(MAX_TOTAL_BYTES)
    expect(plan.bytes).toBeLessThanOrEqual(DEFAULT_DUMP_BUDGET.maxBytes)
    expect(plan.statements).toBeLessThanOrEqual(DEFAULT_DUMP_BUDGET.maxStatements)
    expect(driver.query).toHaveBeenCalledTimes(41)
    expect(plan.sql).toContain('value-1')
    expect(plan.sql).toContain('value-20000')
    expect(elapsedSince(start)).toBeLessThan(OPERATION_TIME_BUDGET_MS)
  }, 15_000)
})
