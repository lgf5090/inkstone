// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { act, createElement } from 'react'
import initSqlJs from 'sql.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { CsvImportDialog } from '../src/client/features/development/database/CsvImportDialog'
import type { StudioDriver, StudioQueryOptions } from '../src/client/features/development/database/drivers'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import { runSqliteQuery, runSqliteTransaction } from '../src/client/features/development/database/sqlite-query'
import {
  MAX_CSV_FILE_BYTES,
  parseCsv,
  readCsvFile,
} from '../src/client/features/development/database/csv-parse'

function parseError(text: string, options: Parameters<typeof parseCsv>[1] = {}): Error & {
  code?: string
  kind?: string
  line?: number
  column?: number
} {
  try {
    parseCsv(text, options)
  } catch (error) {
    return error as Error & { code?: string; kind?: string; line?: number; column?: number }
  }
  throw new Error('Expected CSV parsing to fail')
}

describe('strict database CSV parsing', () => {
  it('accepts a UTF-8 BOM and ignores quoted separators during delimiter detection', () => {
    const parsed = parseCsv('\uFEFF"last, first";age\r\n"Doe, Jane";30\r\n')
    expect(parsed.delimiter).toBe(';')
    expect(parsed.headers).toEqual(['last, first', 'age'])
    expect(parsed.rows).toEqual([['Doe, Jane', '30']])
  })

  it('keeps multiline fields and escaped quotes intact', () => {
    const parsed = parseCsv('name,note\r\n"Ada","line one\r\nline ""two"""\r\n', { hasHeader: true })
    expect(parsed.headers).toEqual(['name', 'note'])
    expect(parsed.rows).toEqual([['Ada', 'line one\r\nline "two"']])
  })

  it('reports an unclosed quote at its opening line and column', () => {
    const error = parseError('name,note\n"Ada,lovelace')
    expect(error.code).toBe('unclosed_quote')
    expect(error.kind).toBe('invalid')
    expect(error.line).toBe(2)
    expect(error.column).toBe(1)
    expect(error.message).toContain('line 2, column 1')
  })

  it('rejects characters after a closing quote and quotes inside unquoted fields', () => {
    const afterQuote = parseError('name,note\n"Ada"tail,ok')
    expect(afterQuote.code).toBe('character_after_quote')
    expect(afterQuote.line).toBe(2)
    expect(afterQuote.column).toBe(6)
    expect(afterQuote.message).toContain('line 2, column 6')

    const unquotedQuote = parseError('name,note\nAda"x,ok')
    expect(unquotedQuote.code).toBe('quote_in_unquoted_field')
    expect(unquotedQuote.line).toBe(2)
    expect(unquotedQuote.column).toBe(4)
  })

  it('rejects both extra and missing columns with physical line context', () => {
    const extra = parseError('a,b\n1,2\n3,4,5')
    expect(extra.code).toBe('column_count')
    expect(extra.line).toBe(3)
    expect(extra.column).toBe(3)
    expect(extra.message).toContain('Expected 2 columns')

    const missing = parseError('a,b,c\n1,2')
    expect(missing.code).toBe('column_count')
    expect(missing.line).toBe(2)
    expect(missing.column).toBe(3)
    expect(missing.message).toContain('Expected 3 columns')

    const multiline = parseError('a,b\n"x\ny",z\n1')
    expect(multiline.line).toBe(4)
    expect(multiline.column).toBe(2)
  })

  it('skips only genuinely blank lines by default and preserves empty CSV records', () => {
    const parsed = parseCsv('\nname,note\n\n1,2\n,\n,""\n')
    expect(parsed.headers).toEqual(['name', 'note'])
    expect(parsed.rows).toEqual([['1', '2'], ['', ''], ['', '']])

    expect(parseCsv('name\n\n""\n').rows).toEqual([['']])
    expect(parseCsv(' \n1\n', { hasHeader: false }).rows).toEqual([[' '], ['1']])
  })

  it('can reject blank lines explicitly without treating empty fields as blank', () => {
    const error = parseError('a\n\n1', { emptyLines: 'error' })
    expect(error.code).toBe('empty_line')
    expect(error.line).toBe(2)
    expect(error.column).toBe(1)
    expect(parseCsv('a\n""', { emptyLines: 'error' }).rows).toEqual([['']])
  })

  it('enforces data row, total cell, column, cell length, and record length limits', () => {
    const rows = parseError('a\n1\n2', { maxRows: 1 })
    expect(rows.code).toBe('too_many_rows')
    expect(rows.kind).toBe('too-large')
    expect(rows.line).toBe(3)

    const cells = parseError('a,b\n1,2', { maxCells: 2 })
    expect(cells.code).toBe('too_many_cells')
    expect(cells.kind).toBe('too-large')
    expect(cells.line).toBe(2)

    const columns = parseError('a,b', { maxColumns: 1 })
    expect(columns.code).toBe('too_many_columns')
    expect(columns.kind).toBe('too-large')

    const length = parseError('a\n"abcd"', { maxCellChars: 3 })
    expect(length.code).toBe('cell_too_large')
    expect(length.kind).toBe('too-large')
    expect(length.line).toBe(2)
    expect(length.column).toBe(1)

    const record = parseError(`a,b\n${'x'.repeat(60_000)},${'y'.repeat(60_001)}`, { maxCellChars: 100_000 })
    expect(record.code).toBe('record_too_large')
    expect(record.kind).toBe('too-large')
    expect(record.line).toBe(2)
  })

  it('returns an explicit empty result for empty or blank-only input', () => {
    expect(parseCsv('')).toEqual({ headers: [], rows: [], delimiter: ',' })
    expect(parseCsv('\n\r\n')).toEqual({ headers: [], rows: [], delimiter: ',' })
  })
})

function csvFile(bytes: Uint8Array, name = 'data.csv', size = bytes.byteLength): File {
  const file = new File([new Uint8Array(bytes).buffer], name, { type: 'text/csv' })
  if (size !== bytes.byteLength) Object.defineProperty(file, 'size', { value: size })
  return file
}

function utf16le(text: string): Uint8Array {
  const bytes = new Uint8Array(2 + text.length * 2)
  bytes[0] = 0xff
  bytes[1] = 0xfe
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    bytes[2 + index * 2] = code & 0xff
    bytes[3 + index * 2] = code >> 8
  }
  return bytes
}

describe('strict database CSV file decoding', () => {
  it('accepts UTF-8 with a BOM', async () => {
    const bytes = new TextEncoder().encode('\uFEFFname,note\nAda,math')
    await expect(readCsvFile(csvFile(bytes))).resolves.toBe('name,note\nAda,math')
  })

  it('rejects UTF-16 and other invalid UTF-8 instead of displaying mojibake', async () => {
    await expect(readCsvFile(csvFile(utf16le('name\nAda')))).rejects.toMatchObject({
      code: 'unsupported_encoding',
      kind: 'invalid',
    })
    await expect(readCsvFile(csvFile(new Uint8Array([0xfe, 0xff, 0x00, 0x6e])))).rejects.toMatchObject({
      code: 'unsupported_encoding',
    })
    await expect(readCsvFile(csvFile(new Uint8Array([0xff, 0xfe, 0x00, 0x00])))).rejects.toMatchObject({
      code: 'unsupported_encoding',
    })
    await expect(readCsvFile(csvFile(new TextEncoder().encode('+/v8name\nAda')))).rejects.toMatchObject({
      code: 'unsupported_encoding',
    })
    await expect(readCsvFile(csvFile(new Uint8Array([0x61, 0x00, 0x62])))).rejects.toMatchObject({
      code: 'unsupported_encoding',
    })
    await expect(readCsvFile(csvFile(new Uint8Array([0xc3, 0x28])))).rejects.toMatchObject({
      code: 'invalid_encoding',
      kind: 'invalid',
    })
  })

  it('rejects an oversized file before reading its bytes', async () => {
    const file = csvFile(new TextEncoder().encode('a\n1'))
    const read = vi.spyOn(file, 'arrayBuffer')
    Object.defineProperty(file, 'size', { value: MAX_CSV_FILE_BYTES + 1 })
    await expect(readCsvFile(file)).rejects.toMatchObject({ code: 'file_too_large', kind: 'too-large' })
    expect(read).not.toHaveBeenCalled()
  })
})

const USERS = parseCreateTable('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)')!
let rendered: RenderedElement | null = null

function mountImport(driver?: StudioDriver) {
  const query = vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 }))
  const transaction = vi.fn(async () => undefined)
  const testDriver = driver ?? {
    type: 'sqlite',
    label: 'test',
    query,
    transaction,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  } as StudioDriver
  const onClose = vi.fn()
  const onImported = vi.fn()
  const onSchemaChanged = vi.fn()
  const onError = vi.fn()
  rendered = renderElement(createElement(CsvImportDialog, {
    open: true,
    table: USERS,
    driver: testDriver,
    ensureWritable: async () => true,
    onClose,
    onImported,
    onSchemaChanged,
    onError,
  }))
  return { query, transaction, onClose, onImported, onSchemaChanged, onError }
}

async function chooseFile(file: File): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    for (let index = 0; index < 8; index++) await Promise.resolve()
  })
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label,
  )
  if (!found) throw new Error(`Missing button ${label}`)
  return found
}

function click(label: string): void {
  act(() => button(label).click())
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index++) await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('CsvImportDialog strict import states', () => {
  it('distinguishes empty, invalid, and too-large files and shows the reason', async () => {
    mountImport()
    await chooseFile(csvFile(new Uint8Array()))
    expect(document.querySelector('[data-csv-state="empty"]')?.textContent).toContain(t('development.database.grid.no_data'))
    expect(button(t('development.database.import.run')).disabled).toBe(true)

    await chooseFile(csvFile(new TextEncoder().encode('name\n"Ada')))
    const invalid = document.querySelector('[data-csv-state="invalid"]')
    expect(invalid?.textContent).toContain('Unclosed quoted field')
    expect(invalid?.textContent).toContain('line 2, column 1')
    expect(button(t('development.database.import.run')).disabled).toBe(true)

    const tooManyRows = ['name', ...Array.from({ length: 5001 }, () => 'Ada')].join('\n')
    await chooseFile(csvFile(new TextEncoder().encode(tooManyRows)))
    expect(document.querySelector('[data-csv-state="too-large"]')?.textContent).toContain('5000 data rows')
    expect(button(t('development.database.import.run')).disabled).toBe(true)

    const oversized = csvFile(new TextEncoder().encode('name\nAda'))
    const read = vi.spyOn(oversized, 'arrayBuffer')
    Object.defineProperty(oversized, 'size', { value: MAX_CSV_FILE_BYTES + 1 })
    await chooseFile(oversized)
    expect(document.querySelector('[data-csv-state="too-large"]')?.textContent).toContain('1 MiB')
    expect(read).not.toHaveBeenCalled()
    expect(button(t('development.database.import.run')).disabled).toBe(true)
  })

  it('shows an explicit encoding error rather than a preview', async () => {
    mountImport()
    await chooseFile(csvFile(new Uint8Array([0xfe, 0xff, 0x00, 0x6e])))
    expect(document.querySelector('[data-csv-state="invalid"]')?.textContent).toContain('UTF-16')
    expect(document.querySelector('table')).toBeNull()
    expect(button(t('development.database.import.run')).disabled).toBe(true)
  })

  it('creates a new table and inserts all rows in one transaction', async () => {
    const { query, transaction, onSchemaChanged, onImported, onClose, onError } = mountImport()
    await chooseFile(csvFile(new TextEncoder().encode('id,name\n1,Ada\n2,Grace')))
    click(t('development.database.import.mode_new'))
    const nameInput = document.querySelector<HTMLInputElement>('input[placeholder="imported_table"]')!
    typeInto(nameInput, 'people')
    click(t('development.database.import.run'))
    await settle()

    expect(onError).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
    expect(transaction).toHaveBeenCalledTimes(1)
    const [statements, options] = transaction.mock.calls[0] as unknown as [Array<{ sql: string }>, { confirmProduction?: boolean }]
    expect(options.confirmProduction).toBe(true)
    expect(statements[0]?.sql).toBe('CREATE TABLE "people" ("id" INTEGER, "name" TEXT)')
    expect(statements.slice(1).map((statement) => statement.sql).join('\n')).toContain("'Ada'")
    expect(statements.slice(1).map((statement) => statement.sql).join('\n')).toContain("'Grace'")
    expect(onSchemaChanged).toHaveBeenCalledTimes(1)
    expect(onImported).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('aborts an active import transaction and keeps the non-dismissible dialog open', async () => {
    let rejectTransaction!: (reason?: unknown) => void
    let signal: AbortSignal | undefined
    const transaction = vi.fn<StudioDriver['transaction']>((_statements, options) => new Promise<void>((_resolve, reject) => {
      signal = options?.signal
      rejectTransaction = reject
    }))
    const driver: StudioDriver = {
      type: 'sqlite',
      label: 'csv-cancel',
      query: async () => ({ columns: [], rows: [], durationMs: 0 }),
      transaction,
      isDirty: () => false,
      markSaved: () => undefined,
      close: () => undefined,
    }
    const { onSchemaChanged, onImported, onClose, onError } = mountImport(driver)
    await chooseFile(csvFile(new TextEncoder().encode('id,name\n1,Ada')))
    click(t('development.database.import.run'))
    await settle()

    expect(signal).toBeInstanceOf(AbortSignal)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => dialog.parentElement!.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onClose).not.toHaveBeenCalled()
    click(t('development.database.query.file_stop'))
    expect(signal?.aborted).toBe(true)
    await act(async () => rejectTransaction(new DOMException('The operation was aborted.', 'AbortError')))
    await settle()

    expect(document.body.textContent).toContain(t('tasks.edit_cancelled'))
    expect(onError).not.toHaveBeenCalled()
    expect(onSchemaChanged).not.toHaveBeenCalled()
    expect(onImported).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reports transaction failure without claiming a successful import', async () => {
    const { transaction, onSchemaChanged, onImported, onClose, onError } = mountImport()
    transaction.mockRejectedValueOnce(new Error('insert failed'))
    await chooseFile(csvFile(new TextEncoder().encode('id,name\n1,Ada')))
    click(t('development.database.import.mode_new'))
    typeInto(document.querySelector<HTMLInputElement>('input[placeholder="imported_table"]')!, 'people')
    click(t('development.database.import.run'))
    await settle()

    expect(transaction).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('insert failed')
    expect(onSchemaChanged).not.toHaveBeenCalled()
    expect(onImported).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('rolls back the new table and its rows when an insert fails in SQLite', async () => {
    const require = createRequire(import.meta.url)
    const wasmBinary = new Uint8Array(readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'))).buffer
    const SQL = await initSqlJs({ wasmBinary })
    const sqlite = new SQL.Database()
    const transaction = vi.fn(async (statements: Parameters<StudioDriver['transaction']>[0], options?: Parameters<StudioDriver['transaction']>[1]) => {
      await runSqliteTransaction(sqlite, [...statements, { sql: 'INSERT INTO "missing_table" VALUES (1)' }], options)
    })
    const driver = {
      type: 'sqlite',
      label: 'csv-test',
      query: async (sql: string, params: unknown[] = []) => runSqliteQuery(sqlite, sql, params),
      transaction,
      isDirty: () => false,
      markSaved: () => undefined,
      close: () => undefined,
    } as StudioDriver
    const { onError } = mountImport(driver)
    try {
      await chooseFile(csvFile(new TextEncoder().encode('id,name\n1,Ada')))
      click(t('development.database.import.mode_new'))
      typeInto(document.querySelector<HTMLInputElement>('input[placeholder="imported_table"]')!, 'people')
      click(t('development.database.import.run'))
      await settle()

      expect(onError).toHaveBeenCalled()
      const objects = await runSqliteQuery(sqlite, "SELECT name FROM sqlite_master WHERE name = 'people'")
      expect(objects.rows).toEqual([])
    } finally {
      sqlite.close()
    }
  })
})
