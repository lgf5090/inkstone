import type { ParsedTable } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import type { StudioDriver } from './drivers'
import { buildKeysetPageSql } from './transfer-ops'

export const TABLE_EXPORT_PAGE_SIZE = 1_000
export const TABLE_EXPORT_MAX_ROWS = 100_000

export class TableExportCancelledError extends Error {
  constructor() {
    super('Table export was cancelled')
    this.name = 'TableExportCancelledError'
  }
}

export interface StreamTableRowsOptions {
  pageSize?: number
  maxRows?: number
  shouldCancel?: () => boolean
  onPage: (rows: unknown[][]) => void | Promise<void>
}

export interface StreamTableRowsResult {
  rows: number
  pages: number
  /** True when the export stopped at `maxRows` or the server truncated a page. */
  truncated: boolean
}

/**
 * Reads a table page by page instead of through the 2000-row result cap. Keyset pagination is used
 * whenever the table has a usable key so the cost per page stays flat; tables without one fall back
 * to LIMIT/OFFSET and accept the deeper-page cost.
 */
export async function streamTableRows(
  driver: StudioDriver,
  table: ParsedTable,
  options: StreamTableRowsOptions,
): Promise<StreamTableRowsResult> {
  const pageSize = options.pageSize ?? TABLE_EXPORT_PAGE_SIZE
  const maxRows = options.maxRows ?? TABLE_EXPORT_MAX_ROWS
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) throw new Error('Page size must be a positive integer.')
  if (!Number.isSafeInteger(maxRows) || maxRows <= 0) throw new Error('Row limit must be a positive integer.')

  let keyset = true
  try {
    buildKeysetPageSql(table, undefined, pageSize)
  } catch {
    // No primary key and no rowid alias: fall back to OFFSET pagination instead of failing the export.
    keyset = false
  }

  let cursor: unknown[] | undefined
  let offset = 0
  let rows = 0
  let pages = 0
  for (;;) {
    if (options.shouldCancel?.()) throw new TableExportCancelledError()
    const remaining = maxRows - rows
    if (remaining <= 0) return { rows, pages, truncated: true }
    const limit = Math.min(pageSize, remaining)
    const page = keyset ? buildKeysetPageSql(table, cursor, limit) : null
    const sql = page ? page.sql : `SELECT * FROM ${quoteIdent(table.name)} LIMIT ${limit} OFFSET ${offset}`
    const result = await driver.query(sql, page ? page.params : [], { recordHistory: false })
    if (result.rows.length === 0) break
    await options.onPage(result.rows)
    rows += result.rows.length
    pages += 1
    if (result.truncated) return { rows, pages, truncated: true }
    if (result.rows.length < limit) break
    if (page) {
      const indexes = page.cursorColumns.map((name) => result.columns.indexOf(name))
      const last = result.rows[result.rows.length - 1]!
      if (indexes.some((index) => index < 0)) {
        throw new Error(`Could not read the pagination key of table "${table.name}"`)
      }
      cursor = indexes.map((index) => last[index])
    } else {
      offset += result.rows.length
    }
  }
  return { rows, pages, truncated: false }
}
