// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult } from '@shared/development/database/types'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useQueryExecution, type UseQueryExecutionResult } from './use-query-execution'

let current: UseQueryExecutionResult | null = null
let rendered: RenderedElement | null = null

function Probe() {
  current = useQueryExecution()
  return null
}

function execution(): UseQueryExecutionResult {
  if (!current) throw new Error('query execution hook is not mounted')
  return current
}

function result(value: number): QueryResult {
  return { columns: ['value'], rows: [[value]], durationMs: 1 }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  rendered = renderElement(createElement(Probe))
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  current = null
})

describe('useQueryExecution', () => {
  it('starts with empty results and idle execution state', () => {
    expect(execution().results).toEqual([])
    expect(execution().executedSql).toBe('')
    expect(execution().activeResult).toBe(0)
    expect(execution().running).toBe(false)
    expect(execution().error).toBeNull()
    expect(execution().progress).toBeNull()
    expect(execution().detailRow).toBeNull()
    expect(execution().selectedRows.size).toBe(0)
  })

  it('publishes results and resets result-scoped selection', () => {
    act(() => {
      execution().setActiveResult(1)
      execution().setDetailRow(4)
      execution().setSelectedRows(new Set([2, 3]))
      execution().showResults([result(1), result(2)], 'SELECT value FROM items')
    })

    expect(execution().results).toHaveLength(2)
    expect(execution().executedSql).toBe('SELECT value FROM items')
    expect(execution().activeResult).toBe(0)
    expect(execution().detailRow).toBeNull()
    expect(execution().selectedRows.size).toBe(0)
  })

  it('can publish partial results without implicitly clearing selection', () => {
    act(() => {
      execution().setDetailRow(4)
      execution().setSelectedRows(new Set([2]))
      execution().setResults([result(1)])
      execution().setExecutedSql('SELECT 1; SELECT 2')
      execution().setActiveResult(0)
    })

    expect(execution().results).toEqual([result(1)])
    expect(execution().detailRow).toBe(4)
    expect(execution().selectedRows).toEqual(new Set([2]))
  })

  it('clears results and errors without changing unrelated execution state', () => {
    act(() => {
      execution().showResults([result(1)], 'SELECT 1')
      execution().setError('old error')
      execution().setProgress({ current: 1, total: 2 })
      execution().setRunning(true)
      execution().clearResults()
    })

    expect(execution().results).toEqual([])
    expect(execution().error).toBeNull()
    expect(execution().executedSql).toBe('SELECT 1')
    expect(execution().progress).toEqual({ current: 1, total: 2 })
    expect(execution().running).toBe(true)
  })

  it('acquires one synchronous lock shared by query and file execution', async () => {
    const pending = deferred<string>()
    const firstOperation = vi.fn(() => pending.promise)
    const secondOperation = vi.fn(async () => 'second')
    let first!: ReturnType<UseQueryExecutionResult['runExclusive']>
    act(() => {
      first = execution().runExclusive(firstOperation)
    })
    let second!: Awaited<ReturnType<UseQueryExecutionResult['runExclusive']>>
    await act(async () => {
      second = await execution().runExclusive(secondOperation)
    })

    expect(second).toEqual({ status: 'locked' })
    expect(firstOperation).toHaveBeenCalledTimes(1)
    expect(secondOperation).not.toHaveBeenCalled()

    await act(async () => {
      pending.resolve('first')
    })
    await expect(first).resolves.toEqual({ status: 'completed', value: 'first' })
    await expect(execution().runExclusive(secondOperation)).resolves.toEqual({ status: 'completed', value: 'second' })
  })

  it('releases the lock after a rejected operation so a retry can run', async () => {
    const failure = new Error('query failed')
    await act(async () => {
      await expect(execution().runExclusive(() => Promise.reject(failure))).rejects.toBe(failure)
    })
    await expect(execution().runExclusive(async () => 'retried')).resolves.toEqual({ status: 'completed', value: 'retried' })
  })

  it('does not change the running indicator merely because the lock is held', async () => {
    const pending = deferred<void>()
    let running!: ReturnType<UseQueryExecutionResult['runExclusive']>
    await act(async () => {
      running = execution().runExclusive(() => pending.promise)
    })
    expect(execution().running).toBe(false)

    await act(async () => {
      execution().setRunning(true)
      pending.resolve()
      await running
    })
    expect(execution().running).toBe(true)
  })
})
