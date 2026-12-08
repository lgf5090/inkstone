import { quoteIdent } from '@shared/development/database/sql-utils'

const TOP_VALUE_LIMIT = 10

export interface ColumnProfileQueries {
  summary: string
  topValues: string
}

export interface ColumnProfileTopValue {
  value: unknown
  count: number
}

export interface ColumnProfile {
  total: number
  nonNull: number
  distinct: number | null
  min: unknown
  max: unknown
  nullPercent: number
  top: ColumnProfileTopValue[]
}

function isBlobType(type: string): boolean {
  return type.toUpperCase().includes('BLOB')
}

/**
 * One aggregate plus one GROUP BY keeps the profile cheap: both statements use the column
 * index when one exists and never load the table into the client.
 */
export function buildColumnProfileQueries(table: string, column: string, type: string): ColumnProfileQueries {
  const columnIdent = quoteIdent(column)
  const bounds = isBlobType(type) ? ', NULL, NULL' : `, MIN(${columnIdent}), MAX(${columnIdent})`
  return {
    summary: `SELECT COUNT(*) AS total, COUNT(${columnIdent}) AS non_null, COUNT(DISTINCT ${columnIdent}) AS distinct_count${bounds} FROM ${quoteIdent(table)}`,
    topValues: `SELECT ${columnIdent} AS value, COUNT(*) AS count FROM ${quoteIdent(table)} GROUP BY ${columnIdent} ORDER BY count DESC, value ASC LIMIT ${TOP_VALUE_LIMIT}`,
  }
}

function toCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value))
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : null
  }
  return null
}

export function toColumnProfile(summary: unknown[] | undefined, topRows: unknown[][]): ColumnProfile | null {
  if (!summary) return null
  const total = toCount(summary[0])
  const nonNull = toCount(summary[1])
  if (total === null || nonNull === null) return null
  const top = topRows.flatMap((row) => {
    const count = toCount(row[1])
    if (count === null) return []
    return [{ value: row[0] ?? null, count }]
  })
  return {
    total,
    nonNull,
    distinct: toCount(summary[2]),
    min: summary[3] ?? null,
    max: summary[4] ?? null,
    nullPercent: total === 0 ? 0 : ((total - Math.min(nonNull, total)) / total) * 100,
    top,
  }
}
