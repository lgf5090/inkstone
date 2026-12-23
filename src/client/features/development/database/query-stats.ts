import type { QueryHistoryEntry } from '@shared/development/database/types'

export const SLOW_QUERY_MS = 1000

export interface QueryStatsSummary {
  total: number
  failed: number
  successRate: number
  averageMs: number
  slowCount: number
  slowest: QueryHistoryEntry[]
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
  }
}