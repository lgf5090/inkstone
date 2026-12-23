/** Insert statement generation, chunking, and budget control for database import. */
import { sqlLiteral } from './export-utils'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { MAX_TRANSACTION_STATEMENTS } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'

import { type StudioDriver, type StudioQueryOptions, type StudioStatement } from './drivers'

export const MAX_ROWS_PER_CHUNK = 50
export const MAX_CHARS_PER_CHUNK = 120_000
export const MAX_REPORTED_ERRORS = 5
export const PAGE_SIZE = 500
export const MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const MAX_DUMP_STATEMENTS = 5_000

export interface DataOperationBudget {
  maxRowsPerTable: number
  maxTotalRows: number
  maxBytes: number
  maxStatements: number
}

export const DEFAULT_TRANSFER_BUDGET: Readonly<DataOperationBudget> = Object.freeze({
  maxRowsPerTable: 5_000,
  maxTotalRows: 50_000,
  maxBytes: MAX_TOTAL_BYTES,
  maxStatements: MAX_TRANSACTION_STATEMENTS,
})

export const DEFAULT_DUMP_BUDGET: Readonly<DataOperationBudget> = Object.freeze({
  maxRowsPerTable: 20_000,
  maxTotalRows: 100_000,
  maxBytes: MAX_TOTAL_BYTES,
  maxStatements: MAX_DUMP_STATEMENTS,
})

export class DataTransferCancelledError extends Error {
  constructor() {
    super(t('development.database.transfer.cancelled'))
    this.name = 'DataTransferCancelledError'
  }
}

export function buildRowInsert(table: string, columns: string[], row: unknown[]): string {
  return `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES (${columns.map((_, index) => sqlLiteral(row[index])).join(', ')})`
}

export function buildInsertManySql(table: string, columns: string[], rows: unknown[][]): string {
  return `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES ${rows.map((row) => `(${columns.map((_, index) => sqlLiteral(row[index])).join(', ')})`).join(', ')}`
}

export function rowSize(columns: number, row: unknown[]): number {
  let size = 3
  for (let index = 0; index < columns; index++) {
    const value = row[index]
    if (value === null || value === undefined) size += 5
    else if (typeof value === 'string') size += value.length + 4
    else if (typeof value === 'number' || typeof value === 'boolean') size += 16
    else size += 64
  }
  return size
}

export function chunkInsertRows(columns: string[], rows: unknown[][]): unknown[][][] {
  const chunks: unknown[][][] = []
  let current: unknown[][] = []
  let chars = 0
  for (const row of rows) {
    const size = rowSize(columns.length, row)
    if (current.length > 0 && (current.length >= MAX_ROWS_PER_CHUNK || chars + size > MAX_CHARS_PER_CHUNK)) {
      chunks.push(current)
      current = []
      chars = 0
    }
    current.push(row)
    chars += size
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

export function buildInsertStatements(
  table: string,
  columns: string[],
  rows: unknown[][],
): StudioStatement[] {
  return chunkInsertRows(columns, rows).map((chunk) => ({
    sql: buildInsertManySql(table, columns, chunk),
  }))
}

export interface InsertOutcome {
  inserted: number
  failed: number
  errors: string[]
}

export async function insertRowsInChunks(
  driver: Pick<StudioDriver, 'query'>,
  table: string,
  columns: string[],
  rows: unknown[][],
  onProgress?: (done: number) => void,
  options?: StudioQueryOptions,
): Promise<InsertOutcome> {
  const outcome: InsertOutcome = { inserted: 0, failed: 0, errors: [] }
  if (rows.length === 0 || columns.length === 0) return outcome
  for (const chunk of chunkInsertRows(columns, rows)) {
    try {
      await driver.query(buildInsertManySql(table, columns, chunk), undefined, options)
      outcome.inserted += chunk.length
    } catch (error) {
      outcome.failed += chunk.length
      if (outcome.errors.length < MAX_REPORTED_ERRORS) {
        outcome.errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    onProgress?.(outcome.inserted + outcome.failed)
  }
  return outcome
}

export interface BudgetTracker {
  limits: DataOperationBudget
  rows: number
  bytes: number
  statements: number
  addRows(count: number): void
  addStatement(sql: string): void
}

export const textEncoder = new TextEncoder()

export function createBudgetTracker(defaults: Readonly<DataOperationBudget>, overrides?: Partial<DataOperationBudget>): BudgetTracker {
  const limits = { ...defaults, ...overrides }
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid data operation budget: ${name}`)
  }
  const tracker: BudgetTracker = {
    limits,
    rows: 0,
    bytes: 0,
    statements: 0,
    addRows(count) {
      tracker.rows += count
      if (tracker.rows > limits.maxTotalRows) {
        throw new Error(`Total row budget exceeded (${tracker.rows}/${limits.maxTotalRows}).`)
      }
    },
    addStatement(sql) {
      tracker.statements += 1
      tracker.bytes += textEncoder.encode(sql).byteLength
      if (tracker.statements > limits.maxStatements) {
        throw new Error(`Statement budget exceeded (${tracker.statements}/${limits.maxStatements}).`)
      }
      if (tracker.bytes > limits.maxBytes) {
        throw new Error(`Byte budget exceeded (${tracker.bytes}/${limits.maxBytes}).`)
      }
    },
  }
  return tracker
}

export function checkCancelled(shouldCancel?: () => boolean): void {
  if (shouldCancel?.()) throw new DataTransferCancelledError()
}
