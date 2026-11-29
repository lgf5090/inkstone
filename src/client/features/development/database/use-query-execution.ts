import { useCallback, useRef, useState } from 'react'
import type { QueryResult } from '@shared/development/database/types'

export interface QueryExecutionProgress {
  current: number
  total: number
}

export type QueryExecutionRunResult<T> =
  | { status: 'completed'; value: T }
  | { status: 'locked' }

export interface UseQueryExecutionResult {
  results: QueryResult[]
  executedSql: string
  activeResult: number
  running: boolean
  error: string | null
  progress: QueryExecutionProgress | null
  detailRow: number | null
  selectedRows: Set<number>
  setResults(results: QueryResult[]): void
  setExecutedSql(sql: string): void
  setActiveResult(index: number): void
  setRunning(running: boolean): void
  setError(error: string | null): void
  setProgress(progress: QueryExecutionProgress | null): void
  setDetailRow(row: number | null): void
  setSelectedRows(rows: Set<number>): void
  showResults(results: QueryResult[], executedSql?: string): void
  clearResults(): void
  runExclusive<T>(operation: () => Promise<T>): Promise<QueryExecutionRunResult<T>>
}

/** Shares one synchronous execution lock between query and SQL-file work and owns result-scoped state. */
export function useQueryExecution(): UseQueryExecutionResult {
  const [results, setResults] = useState<QueryResult[]>([])
  const [executedSql, setExecutedSql] = useState('')
  const [activeResult, setActiveResult] = useState(0)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<QueryExecutionProgress | null>(null)
  const [detailRow, setDetailRow] = useState<number | null>(null)
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set())
  const executionLock = useRef(false)

  const showResults = useCallback((next: QueryResult[], sql?: string) => {
    setResults(next)
    if (sql !== undefined) setExecutedSql(sql)
    setActiveResult(0)
    setDetailRow(null)
    setSelectedRows(new Set())
  }, [])

  const clearResults = useCallback(() => {
    setResults([])
    setError(null)
  }, [])

  const runExclusive = useCallback(async <T>(operation: () => Promise<T>): Promise<QueryExecutionRunResult<T>> => {
    if (executionLock.current) return { status: 'locked' }
    executionLock.current = true
    try {
      const value = await operation()
      return { status: 'completed', value }
    } finally {
      executionLock.current = false
    }
  }, [])

  return {
    results,
    executedSql,
    activeResult,
    running,
    error,
    progress,
    detailRow,
    selectedRows,
    setResults,
    setExecutedSql,
    setActiveResult,
    setRunning,
    setError,
    setProgress,
    setDetailRow,
    setSelectedRows,
    showResults,
    clearResults,
    runExclusive,
  }
}
