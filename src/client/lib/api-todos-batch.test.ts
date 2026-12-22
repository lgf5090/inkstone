// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_BATCH_TASKS, type TaskBatchResult } from '@shared/todos/model'
import { api } from './api'
import { initI18n } from './i18n'

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `task-${index}`)
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>, call: number): { ids: string[], op: string } {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit
  return JSON.parse(String(init.body)) as { ids: string[], op: string }
}

describe('the to-do batch client', () => {
  it('sends a selection that fits the ceiling as one request', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ done: [], failed: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const selection = ids(MAX_BATCH_TASKS)

    await api.todos.batch({ ids: selection, op: 'complete' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentBody(fetchMock, 0)).toEqual({ ids: selection, op: 'complete' })
  })

  it('walks a larger selection in slices of the ceiling and joins the answers in order', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        done: [{ id: 'task-0', next: null }],
        failed: [{ id: 'task-1', reason: 'conflict' }],
      } satisfies TaskBatchResult))
      .mockResolvedValueOnce(jsonResponse({
        done: [{ id: 'task-2', next: null }],
        failed: [{ id: 'task-3', reason: 'not found' }],
      } satisfies TaskBatchResult))
    vi.stubGlobal('fetch', fetchMock)
    const selection = ids(MAX_BATCH_TASKS + 2)

    const result = await api.todos.batch({ ids: selection, op: 'priority', value: 'high' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentBody(fetchMock, 0)).toEqual({ ids: selection.slice(0, MAX_BATCH_TASKS), op: 'priority', value: 'high' })
    expect(sentBody(fetchMock, 1)).toEqual({ ids: selection.slice(MAX_BATCH_TASKS), op: 'priority', value: 'high' })
    expect(result).toEqual({
      done: [{ id: 'task-0', next: null }, { id: 'task-2', next: null }],
      failed: [{ id: 'task-1', reason: 'conflict' }, { id: 'task-3', reason: 'not found' }],
    })
  })
})