import type { QueryResult } from '@shared/development/database/types'

export const DEFAULT_SLOW_QUERY_MS = 500

export interface QueryPlanRow {
  detail: string
}

export interface QueryIndexSuggestion {
  table: string
  columns: string[]
}

export interface QueryPlanInsights {
  scans: string[]
  tempBtrees: number
  suggestions: QueryIndexSuggestion[]
}

export interface QueryInsights extends QueryPlanInsights {
  durationMs: number
  rowsReturned: number
  rowsAffected: number | null
  rowsRead: number | null
  rowsWritten: number | null
  slow: boolean
  truncated: boolean
}

function numericMeta(result: QueryResult, key: string): number | null {
  const value = result.meta?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function maskSql(sql: string): string {
  return sql
    .replace(/'(?:''|[^'])*'/g, (literal) => ' '.repeat(literal.length))
    .replace(/"(?:""|[^"])*"/g, (literal) => ' '.repeat(literal.length))
    .replace(/`(?:``|[^`])*`/g, (literal) => ' '.repeat(literal.length))
    .replace(/\[[^\]]*\]/g, (literal) => ' '.repeat(literal.length))
    .replace(/--[^\n]*/g, (comment) => ' '.repeat(comment.length))
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => ' '.repeat(comment.length))
}

function unquoteIdentifier(value: string): string {
  const trimmed = value.trim().replace(/[,;]$/, '')
  const parts = trimmed.match(/"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[^\s.]+/g) ?? [trimmed]
  return parts.map((part) => {
    if (part.startsWith('"') && part.endsWith('"')) return part.slice(1, -1).replace(/""/g, '"')
    if (part.startsWith('`') && part.endsWith('`')) return part.slice(1, -1).replace(/``/g, '`')
    if (part.startsWith('[') && part.endsWith(']')) return part.slice(1, -1)
    return part
  }).join('.')
}

function scannedTable(detail: string): string | null {
  const match = detail.match(/\bSCAN(?:\s+TABLE)?\s+((?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[\w-]+)(?:\s*\.\s*(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[\w-]+))*)/i)
  return match?.[1] ? unquoteIdentifier(match[1]) : null
}

function indexColumns(sql: string): string[] {
  const masked = maskSql(sql)
  const where = masked.match(/\bWHERE\b([\s\S]*?)(?=\bGROUP\s+BY\b|\bORDER\s+BY\b|\bHAVING\b|\bLIMIT\b|\bRETURNING\b|$)/i)
  if (!where?.[1]) return []
  const columns: string[] = []
  const pattern = /(?:^|[\s(,])((?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[\w.-]+))\s*(?:=|IN\b|BETWEEN\b|>=|<=|<>|!=|>|<)/gi
  for (const match of where[1].matchAll(pattern)) {
    const identifier = unquoteIdentifier(match[1]!)
    const column = identifier.includes('.') ? identifier.slice(identifier.lastIndexOf('.') + 1) : identifier
    if (!column || /^(?:null|true|false)$/i.test(column) || /^\d+$/.test(column)) continue
    if (!columns.includes(column)) columns.push(column)
  }
  return columns.slice(0, 3)
}

export function buildPlanInsights(sql: string, planRows: QueryPlanRow[] = []): QueryPlanInsights {
  const scans = [...new Set(planRows.map((row) => scannedTable(row.detail)).filter((table): table is string => Boolean(table)))]
  const searchedTables = new Set(
    planRows
      .map((row) => row.detail.match(/\bSEARCH(?:\s+TABLE)?\s+((?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[\w-]+)(?:\s*\.\s*(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[\w-]+))*)/i)?.[1])
      .filter((table): table is string => Boolean(table))
      .map(unquoteIdentifier),
  )
  const columns = indexColumns(sql)
  const suggestions = scans
    .filter((table) => !searchedTables.has(table) && columns.length > 0)
    .map((table) => ({ table, columns }))
  return {
    scans,
    tempBtrees: planRows.filter((row) => /\bTEMP\s+B-TREE\b/i.test(row.detail)).length,
    suggestions,
  }
}

export function buildQueryInsights(
  result: QueryResult,
  sql: string,
  planRows: QueryPlanRow[] = [],
  slowThresholdMs = DEFAULT_SLOW_QUERY_MS,
): QueryInsights {
  const durationMs = Number.isFinite(result.durationMs) ? Math.max(0, result.durationMs) : 0
  return {
    ...buildPlanInsights(sql, planRows),
    durationMs,
    rowsReturned: result.rows.length,
    rowsAffected: result.rowsAffected ?? null,
    rowsRead: numericMeta(result, 'rowsRead'),
    rowsWritten: numericMeta(result, 'rowsWritten'),
    slow: durationMs >= slowThresholdMs,
    truncated: result.truncated === true,
  }
}
