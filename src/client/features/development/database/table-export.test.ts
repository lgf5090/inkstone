import { describe, expect, it, vi } from 'vitest'
import type { QueryResult } from '@shared/development/database/types'
import type { StudioDriver } from './drivers'
import { parseCreateTable } from './schema-parse'
import { streamTableRows, TableExportCancelledError } from './table-export'

const TABLE = parseCreateTable('CREATE TABLE items (id INTEGER PRIMARY KEY NOT NULL, name TEXT)')!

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

function result(rows: unknown[][], truncated = false): QueryResult {
  return { columns: ['id', 'name'], rows, durationMs: 0, ...(truncated ? { truncated: true } : {}) }
}

describe('streamTableRows', () => {
  it('walks keyset pages without repeating rows', async () => {
    const source = Array.from({ length: 5 }, (_, index) => [index + 1, `row-${index + 1}`])
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? '0')
      const cursor = typeof params[0] === 'number' ? params[0] : 0
      return result(source.filter((row) => (row[0] as number) > cursor).slice(0, limit))
    })
    const pages: unknown[][] = []
    const outcome = await streamTableRows(driverWith(query), TABLE, {
      pageSize: 3,
      onPage: (rows) => { pages.push(...rows) },
    })
    expect(outcome).toEqual({ rows: 5, pages: 2, truncated: false })
    expect(pages.map((row) => row[0])).toEqual([1, 2, 3, 4, 5])
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('stops at the row budget and reports the truncation', async () => {
    const source = Array.from({ length: 10 }, (_, index) => [index + 1, `row-${index + 1}`])
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? '0')
      const cursor = typeof params[0] === 'number' ? params[0] : 0
      return result(source.filter((row) => (row[0] as number) > cursor).slice(0, limit))
    })
    const outcome = await streamTableRows(driverWith(query), TABLE, { pageSize: 2, maxRows: 3, onPage: () => undefined })
    expect(outcome).toEqual({ rows: 3, pages: 2, truncated: true })
  })

  it('falls back to OFFSET when the table has no usable key', async () => {
    const parsed = parseCreateTable('CREATE TABLE tags (name TEXT)')!
    const table = { ...parsed, withoutRowid: true }
    const query = vi.fn(async (sql: string) => {
      expect(sql).toContain('OFFSET')
      return result([['a', 'a']])
    })
    await streamTableRows(driverWith(query), table, { pageSize: 2, onPage: () => undefined })
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('stops when the caller cancels', async () => {
    const rows = [[1, 'a']]
    const query = vi.fn(async () => result(rows))
    const shouldCancel = vi.fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
    await expect(streamTableRows(driverWith(query), TABLE, { pageSize: 1, shouldCancel, onPage: () => undefined }))
      .rejects.toBeInstanceOf(TableExportCancelledError)
    expect(query).toHaveBeenCalledTimes(1)
  })
})
