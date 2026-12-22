// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

const EMPTY_SLICE = {
  total: 0, created: 0, skipped: 0, failed: 0, partial: false, imported: [], errors: [], warnings: [],
  nextOffset: null, resolved: {},
}

describe('the JSON to-do import client', () => {
  it('parses the picked document and sends the conflict rule, first slice and retry key', async () => {
    const document = { format: 'inkstone-todos', version: 1, tasks: [] }
    const fetchMock = vi.fn(async () => jsonResponse(EMPTY_SLICE))
    vi.stubGlobal('fetch', fetchMock)

    await api.todos.importJson(
      new File([JSON.stringify(document)], 'tasks.json', { type: 'application/json' }),
      'duplicate',
      'todo-json-retry-1',
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/todos/import-json?conflict=duplicate&offset=0&limit=50', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify(document),
      headers: expect.objectContaining({ 'Idempotency-Key': 'todo-json-retry-1' }),
    }))
  })

  it('walks a document in slices, echoes the resolved map and adds the totals up', async () => {
    const document = { format: 'inkstone-todos', version: 1, total: 2, tasks: [{ id: 'source-a' }, { id: 'source-b' }] }
    const first = {
      total: 2, created: 1, skipped: 0, failed: 0, partial: true, imported: [{ row: 1, sourceId: 'source-a', taskId: 'task-a' }],
      errors: [], warnings: [{ row: 1, sourceId: 'source-a', reason: 'step text' }],
      nextOffset: 1, resolved: { 'source-a': 'task-a' },
    }
    const second = {
      total: 2, created: 0, skipped: 1, failed: 0, partial: false, imported: [], errors: [], warnings: [],
      nextOffset: null, resolved: { 'source-a': 'task-a', 'source-b': 'task-b' },
    }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(first))
      .mockResolvedValueOnce(jsonResponse(second))
    vi.stubGlobal('fetch', fetchMock)
    const progress: Array<[number, number]> = []

    const result = await api.todos.importJson(
      new File([JSON.stringify(document)], 'tasks.json', { type: 'application/json' }),
      'skip',
      'todo-json-retry-2',
      (processed, total) => progress.push([processed, total]),
    )

    expect(result).toEqual({
      total: 2, created: 1, skipped: 1, failed: 0, partial: true,
      imported: [{ row: 1, sourceId: 'source-a', taskId: 'task-a' }],
      errors: [], warnings: [{ row: 1, sourceId: 'source-a', reason: 'step text' }],
    })
    expect(progress).toEqual([[1, 2], [2, 2]])
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/todos/import-json?conflict=skip&offset=0&limit=50', expect.objectContaining({
      body: JSON.stringify(document),
      headers: expect.objectContaining({ 'Idempotency-Key': 'todo-json-retry-2' }),
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/todos/import-json?conflict=skip&offset=1&limit=50', expect.objectContaining({
      body: JSON.stringify({ ...document, resolved: { 'source-a': 'task-a' } }),
      headers: expect.objectContaining({ 'Idempotency-Key': 'todo-json-retry-2:1' }),
    }))
  })

  it('names the offset a failed slice stopped at', async () => {
    const document = { format: 'inkstone-todos', version: 1, total: 1, tasks: [{ id: 'source-a' }] }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ ...EMPTY_SLICE, total: 1, nextOffset: 1, resolved: { a: null } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'internal', message: 'Disk full' } }), {
        status: 500, headers: { 'content-type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.todos.importJson(
      new File([JSON.stringify(document)], 'tasks.json', { type: 'application/json' }),
      'skip',
      'todo-json-retry-3',
    )).rejects.toThrow('stopped at offset 1')
  })

  it('refuses malformed JSON before making a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.todos.importJson(
      new File(['{broken'], 'tasks.json', { type: 'application/json' }),
      'skip',
      'todo-json-retry-4',
    )).rejects.toBeInstanceOf(SyntaxError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})