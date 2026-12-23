import type { QueryHistoryEntry, QueryResult } from '@shared/development/database/types'

export const SLOW_QUERY_MS = 1000

export interface QueryStatsSummary {
  total: number
  failed: number
  successRate: number
  averageMs: number
  slowCount: number
  slowest: QueryHistoryEntry[]
  totalRows: number
  totalBytes: number
}

export function measureQueryResults(results: QueryResult[]): { rows: number; bytes: number } {
  const encoder = new TextEncoder()
  let rows = 0
  let bytes = 0
  for (const result of results) {
    rows += result.rows.length
    bytes += encoder.encode(JSON.stringify(result.rows)).byteLength
  }
  return { rows, bytes }
}

export function formatByteSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  if (size < 1024) return `${Math.round(size)} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function summarizeQueryHistory(history: QueryHistoryEntry[]): QueryStatsSummary {
  const total = history.length
  const failed = history.filter((entry) => Boolean(entry.error)).length
  const durationSum = history.reduce((sum, entry) => sum + (Number.isFinite(entry.durationMs) ? entry.durationMs : 0), 0)
  const slowest = [...history]
    .filter((entry) => entry.durationMs >= SLOW_QUERY_MS)
    .sort((left, right) => right.durationMs - left.durationMs)
    .slice(0, 5)
  return {
    total,
    failed,
    successRate: total === 0 ? 100 : Math.round(((total - failed) / total) * 100),
    averageMs: total === 0 ? 0 : Math.round(durationSum / total),
    slowCount: history.filter((entry) => entry.durationMs >= SLOW_QUERY_MS).length,
    slowest,
    totalRows: history.reduce((sum, entry) => sum + (typeof entry.rows === 'number' && Number.isFinite(entry.rows) ? entry.rows : 0), 0),
    totalBytes: history.reduce((sum, entry) => sum + (typeof entry.bytes === 'number' && Number.isFinite(entry.bytes) ? entry.bytes : 0), 0),
  }
}