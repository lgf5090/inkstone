// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/worker/app'
import { AssistantStore } from '../src/worker/assistant/store'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { newId } from '../src/worker/lib/id'
import { errorResponse } from '../src/worker/lib/errors'
import {
  MAX_TODO_JSON_IMPORT_TASKS,
  todoImportJsonRoutes,
} from '../src/worker/routes/todo-import-json'
import type { TodoTask } from '../src/shared/todos/model'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'
const OTHER = '0123456789abcdefghjkmnpqrt'
const NOW = Date.parse('2026-01-02T03:04:05.000Z')

const mocks = vi.hoisted(() => ({ userId: '' }))

vi.mock('../src/worker/middleware/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/middleware/auth')>()
  return {
    ...actual,
    requireAuth: async (
      c: { set: (key: string, value: string) => void },
      next: () => Promise<void>,
    ) => {
      c.set('userId', mocks.userId)
      await next()
    },
  }
})

interface ImportAnswer {
  total: number
  created: number
  skipped: number
  failed: number
  partial: boolean
  imported: Array<{ row: number, sourceId: string, taskId: string }>
  errors: Array<{ row: number, sourceId: string | null, reason: string, taskId?: string }>
  warnings: Array<{ row: number, sourceId: string, reason: string }>
  nextOffset: number | null
  resolved: Record<string, string | null>
}

let sqlite: DatabaseSync
let env: Env

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.route('/api/todos/import-json', todoImportJsonRoutes)
  return instance
}

async function importJson(
  document: unknown,
  options: { conflict?: 'skip' | 'duplicate', idempotencyKey?: string, raw?: boolean, offset?: number, limit?: number } = {},
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (!options.raw) headers['Content-Type'] = 'application/json'
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
  const params = new URLSearchParams()
  if (options.conflict) params.set('conflict', options.conflict)
  if (options.offset !== undefined) params.set('offset', String(options.offset))
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  const query = params.toString()
  return await app().request(
    `/api/todos/import-json${query ? `?${query}` : ''}`,
    { method: 'POST', headers, body: options.raw ? String(document) : JSON.stringify(document) },
    env,
  )
}

/** The D1 double with a tally of the statements that actually execute. */
function countingD1(inner: D1Database): { db: D1Database; count: () => number } {
  let statements = 0
  const db = {
    prepare(sql: string) {
      const statement = inner.prepare(sql)
      const wrapped = {
        bind(...values: unknown[]) {
          statement.bind(...values)
          return wrapped
        },
        async first<T>() { statements++; return statement.first<T>() },
        async all<T>() { statements++; return statement.all<T>() },
        async run<T>() { statements++; return statement.run<T>() },
        async raw<T>() { statements++; return statement.raw<T>() },
      }
      return wrapped
    },
    async batch(prepared: D1PreparedStatement[]) {
      return inner.batch(prepared as never)
    },
  } as unknown as D1Database
  return { db, count: () => statements }
}

async function answer(response: Response): Promise<ImportAnswer> {
  return await response.json() as ImportAnswer
}

function rawTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: newId(),
    title: 'Imported task',
    description: '',
    status: 'todo',
    priority: 'medium',
    dueAt: null,
    startAt: null,
    projectId: null,
    listId: null,
    parentId: null,
    tags: [],
    dependsOn: [],
    blocks: [],
    starred: false,
    repeat: null,
    reminders: [],
    remindAt: null,
    plannedFor: null,
    noteId: null,
    conversationId: null,
    archivedAt: null,
    timeEstimateMs: null,
    stepTotal: 0,
    stepDone: 0,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    ...overrides,
  }
}

function document(tasks: ReadonlyArray<object>, overrides: Record<string, unknown> = {}) {
  return {
    format: 'inkstone-todos',
    version: 1,
    exportedAt: NOW,
    timezone: 'Asia/Shanghai',
    total: tasks.length,
    truncated: false,
    tasks,
    ...overrides,
  }
}

function store(userId = USER): AssistantStore {
  return new AssistantStore(env.DB, userId, env)
}

async function tasksOf(userId = USER): Promise<TodoTask[]> {
  return await store(userId).listTasks({ status: 'all', archived: 'any', sort: 'created' })
}

beforeEach(() => {
  mocks.userId = USER
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA journal_mode = OFF')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  env = testBindings(makeD1(sqlite), { PUBLIC_URL: 'http://localhost' })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('the JSON import route wiring', () => {
  it('owns /api/todos/import-json before the task router can read it as an id', () => {
    const routes = createApp().routes.map((route) => `${route.method} ${route.path}`)
    expect(routes).toContain('POST /api/todos/import-json')
    expect(routes.indexOf('POST /api/todos/import-json')).toBeLessThan(routes.indexOf('GET /api/todos/:id'))
  })
})

describe('the JSON todo import endpoint', () => {
  it('round-trips scheduling, tags, steps, repeats, parents and dependencies', async () => {
    const source = store()
    const list = await source.createTaskList({ name: 'Home' })
    const dueAt = Date.parse('2030-04-03T02:00:00.000Z')
    const startAt = Date.parse('2030-04-01T02:00:00.000Z')
    const parent = await source.createTask({
      title: 'Parent',
      description: 'Keep this note',
      status: 'in_progress',
      priority: 'high',
      dueAt,
      startAt,
      listId: list.id,
      starred: true,
      repeat: { freq: 'weekly', interval: 2, weekdays: [3], count: 8, produced: 2 },
      reminders: [dueAt - 60_000],
      timeEstimateMs: 90 * 60_000,
      plannedFor: '2030-04-01',
      tags: ['work', 'home'],
      steps: ['first', 'second'],
    })
    const parentSteps = await source.listSteps(parent.id)
    await source.updateStep(parent.id, parentSteps[1]!.id, { done: true })
    const blocker = await source.createTask({ title: 'Blocker', status: 'done' })
    const child = await source.createTask({
      title: 'Child',
      listId: list.id,
      parentId: parent.id,
      dependsOn: [blocker.id],
    })
    const sourceTasks = await source.listTasks({ status: 'all', sort: 'created' })
    const byId = new Map(sourceTasks.map((task) => [task.id, task]))
    // The current TodoExportDocument carries step counts, not step rows. The importer also accepts the
    // lossless step extension so a caller that has the rows can preserve their text and completion.
    const parentStepRows = (await source.listSteps(parent.id))
      .map((step) => ({ text: step.text, done: step.done }))
    const tasks = [child, parent, blocker].map((task) => ({
      ...byId.get(task.id)!,
      steps: task.id === parent.id ? parentStepRows : undefined,
    }))

    const response = await importJson(document(tasks), { conflict: 'duplicate' })

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({ created: 3, skipped: 0, failed: 0, partial: false, errors: [], warnings: [] })
    const restored = await tasksOf()
    const restoredParent = restored.find((task) => task.title === 'Parent')!
    const restoredChild = restored.find((task) => task.title === 'Child')!
    const restoredBlocker = restored.find((task) => task.title === 'Blocker')!
    expect(restoredParent).toMatchObject({
      description: 'Keep this note',
      status: 'in_progress',
      priority: 'high',
      dueAt,
      startAt,
      listId: list.id,
      starred: true,
      repeat: { freq: 'weekly', interval: 2, weekdays: [3], count: 8, produced: 2 },
      reminders: [dueAt - 60_000],
      timeEstimateMs: 90 * 60_000,
      plannedFor: '2030-04-01',
      stepTotal: 2,
      stepDone: 1,
    })
    expect(restoredParent.tags.map((tag) => tag.name).sort()).toEqual(['home', 'work'])
    expect((await source.listSteps(restoredParent.id)).map((step) => [step.text, step.done])).toEqual([
      ['first', false],
      ['second', true],
    ])
    expect(restoredChild.parentId).toBe(restoredParent.id)
    expect(restoredChild.dependsOn.map((entry) => entry.id)).toEqual([restoredBlocker.id])
    expect(restoredParent.id).not.toBe(parent.id)

    const skipped = await answer(await importJson(document(tasks), { conflict: 'skip' }))
    expect(skipped).toMatchObject({ created: 0, skipped: 3, failed: 0 })
    expect(await tasksOf()).toHaveLength(6)
  })

  it('round-trips an all-day due date without confusing it with a timed 23:59 task', async () => {
    const response = await importJson(document([rawTask({
      title: 'All day',
      dueAt: Date.parse('2026-03-02T15:59:00.000Z'),
      dueAllDay: true,
      dueOn: '2026-03-02',
    })]), { conflict: 'duplicate' })

    expect(response.status).toBe(200)
    expect((await tasksOf())[0]).toMatchObject({ dueAllDay: true, dueOn: '2026-03-02' })
  })

  it('rejects malformed JSON and a damaged row without discarding a usable neighbour', async () => {
    const malformed = await importJson('{not json', { raw: true })
    expect(malformed.status).toBe(400)
    expect(await tasksOf()).toHaveLength(0)

    const wrongFormat = await importJson(document([rawTask()], { format: 'another-app' }))
    expect(wrongFormat.status).toBe(400)

    const response = await importJson(document([
      rawTask({ title: 'Good' }),
      rawTask({ title: 'Bad', status: 'finished' }),
      rawTask({ title: 'Also good' }),
    ]))
    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      created: 2,
      failed: 1,
      partial: true,
      errors: [{ row: 2, reason: 'task.status must be todo, in_progress, done or cancelled' }],
    })
    expect((await tasksOf()).map((task) => task.title).sort()).toEqual(['Also good', 'Good'])
  })

  it('refuses a truncated document before writing anything', async () => {
    const response = await importJson(document([rawTask()], { truncated: true }))

    expect(response.status).toBe(400)
    expect((await response.json() as { error: { message: string } }).error.message).toContain('truncated')
    expect(await tasksOf()).toHaveLength(0)
  })

  it('refuses a list belonging to another account instead of relinking or dropping it', async () => {
    const foreignList = await store(OTHER).createTaskList({ name: 'Private' })
    const response = await importJson(document([rawTask({ listId: foreignList.id })]))

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      created: 0,
      failed: 1,
      errors: [{ row: 1, reason: 'The referenced list does not belong to this account' }],
    })
    expect(await tasksOf()).toHaveLength(0)
    expect(await store(USER).listTaskLists()).toEqual([])
    expect((await store(OTHER).listTaskLists()).map((list) => list.id)).toEqual([foreignList.id])
  })

  it('refuses more than the documented task ceiling before writing anything', async () => {
    expect(MAX_TODO_JSON_IMPORT_TASKS).toBe(500)
    const tasks = Array.from({ length: MAX_TODO_JSON_IMPORT_TASKS + 1 }, (_, index) => rawTask({ title: `Task ${index}` }))

    const response = await importJson(document(tasks))

    expect(response.status).toBe(400)
    expect((await response.json() as { error: { message: string } }).error.message).toContain('500')
    expect(await tasksOf()).toHaveLength(0)
  })

  it('keeps successful rows when another row fails validation', async () => {
    const response = await importJson(document([
      rawTask({ title: 'First' }),
      rawTask({ title: 'Broken', priority: 'critical' }),
      rawTask({ title: 'Last' }),
    ]))

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      total: 3,
      created: 2,
      skipped: 0,
      failed: 1,
      partial: true,
      errors: [{ row: 2, sourceId: expect.any(String), reason: 'task.priority must be low, medium, high or urgent' }],
    })
    expect((await tasksOf()).map((task) => task.title).sort()).toEqual(['First', 'Last'])
  })

  it('validates timestamps and tag references row by row', async () => {
    const response = await importJson(document([
      rawTask({ title: 'Bad time', dueAt: 'tomorrow' }),
      rawTask({ title: 'Bad tag', tags: [{ id: 'not-an-id', name: 'work' }] }),
      rawTask({ title: 'Good' }),
    ]))

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      created: 1,
      failed: 2,
      errors: [
        { row: 1, reason: 'task.dueAt must be a supported millisecond timestamp' },
        { row: 2, reason: 'tag.id must be an id' },
      ],
    })
    expect((await tasksOf()).map((task) => task.title)).toEqual(['Good'])
  })

  it('names the created task when a later step write fails', async () => {
    vi.spyOn(AssistantStore.prototype, 'updateStep').mockResolvedValueOnce(null)
    const response = await importJson(document([rawTask({
      title: 'Partly written',
      steps: [{ text: 'only step', done: true }],
      stepTotal: 1,
      stepDone: 1,
    })]))

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      created: 0,
      failed: 1,
      partial: true,
      errors: [{ row: 1, taskId: expect.any(String), reason: 'A step could not be marked complete' }],
    })
    expect((await tasksOf()).map((task) => task.title)).toEqual(['Partly written'])
  })

  it('reports unavailable step text rather than claiming a lossless restore', async () => {
    const source = store()
    const task = await source.createTask({ title: 'Has steps', steps: ['one', 'two'] })
    const response = await importJson(document([task]), { conflict: 'duplicate' })

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      created: 1,
      failed: 0,
      partial: true,
      warnings: [{ row: 1, reason: expect.stringContaining('step text') }],
    })
    const restored = (await tasksOf()).find((entry) => entry.title === 'Has steps')!
    expect(restored.stepTotal).toBe(0)
    expect(await source.listSteps(restored.id)).toEqual([])
  })

  it('replays an idempotency key and refuses to reuse it for another document', async () => {
    const doc = document([rawTask({ title: 'Once' })])
    const options = { conflict: 'duplicate' as const, idempotencyKey: 'todo-import-2026-01' }

    const first = await answer(await importJson(doc, options))
    const second = await answer(await importJson(doc, options))

    expect(first).toMatchObject({ created: 1, failed: 0 })
    expect(second).toEqual(first)
    expect(await tasksOf()).toHaveLength(1)

    const changed = await importJson(document([rawTask({ title: 'Different' })]), options)
    expect(changed.status).toBe(409)
    expect(await tasksOf()).toHaveLength(1)
  })

  it('walks a larger document in slices, links references across them and answers document errors once', async () => {
    const parentId = newId()
    const childId = newId()
    const blockerId = newId()
    const dependentId = newId()
    const tasks = [
      rawTask({ id: parentId, title: 'Parent' }),
      rawTask({ id: childId, title: 'Child', parentId }),
      rawTask({ id: blockerId, title: 'Blocker' }),
      rawTask({ id: dependentId, title: 'Dependent', dependsOn: [{ id: blockerId }] }),
      rawTask({ title: 'Broken', priority: 'critical' }),
    ]

    const first = await answer(await importJson(document(tasks), { limit: 2 }))
    expect(first).toMatchObject({ total: 5, created: 2, skipped: 0, failed: 1, nextOffset: 2, partial: true })
    expect(first.errors).toEqual([{ row: 5, sourceId: expect.any(String), reason: 'task.priority must be low, medium, high or urgent' }])
    expect(Object.keys(first.resolved).sort()).toEqual([parentId, childId].sort())
    expect((await tasksOf()).map((task) => task.title).sort()).toEqual(['Child', 'Parent'])

    const carried = { ...document(tasks), resolved: first.resolved }
    const second = await answer(await importJson(carried, { limit: 2, offset: 2 }))
    expect(second).toMatchObject({ total: 5, created: 2, skipped: 0, failed: 0, nextOffset: null, partial: false })
    expect(second.errors).toEqual([])

    const restored = await tasksOf()
    expect(restored).toHaveLength(4)
    const restoredParent = restored.find((task) => task.title === 'Parent')!
    const restoredChild = restored.find((task) => task.title === 'Child')!
    const restoredBlocker = restored.find((task) => task.title === 'Blocker')!
    const restoredDependent = restored.find((task) => task.title === 'Dependent')!
    expect(restoredChild.parentId).toBe(restoredParent.id)
    expect(restoredDependent.dependsOn.map((entry) => entry.id)).toEqual([restoredBlocker.id])
    expect(first.resolved[parentId]).toBe(restoredParent.id)
    expect(first.resolved[childId]).toBe(restoredChild.id)
    expect(second.resolved[blockerId]).toBe(restoredBlocker.id)
    expect(second.resolved[dependentId]).toBe(restoredDependent.id)

    const beyond = await answer(await importJson(carried, { limit: 2, offset: 4 }))
    expect(beyond).toMatchObject({ created: 0, skipped: 0, failed: 0, nextOffset: null })
  })

  it('fails a reference that crosses a slice when the caller does not echo the resolved map', async () => {
    const parentId = newId()
    const childId = newId()
    const tasks = [
      rawTask({ id: parentId, title: 'Parent' }),
      rawTask({ id: childId, title: 'Child', parentId }),
    ]

    const first = await answer(await importJson(document(tasks), { limit: 1 }))
    expect(first).toMatchObject({ created: 1, nextOffset: 1 })
    const second = await answer(await importJson(document(tasks), { limit: 1, offset: 1 }))

    expect(second).toMatchObject({ created: 0, failed: 1, nextOffset: null })
    expect(second.errors).toEqual([{ row: 2, sourceId: childId, reason: 'The parent task could not be imported' }])
    // The row is remembered as handled without a task, so a later slice neither retries nor links it.
    expect(second.resolved).toEqual({ [childId]: null })
    expect(await tasksOf()).toHaveLength(1)
  })

  it('refuses a malformed slice or resolved map with 400', async () => {
    const doc = document([rawTask({ title: 'One' })])

    expect((await importJson(doc, { offset: -1 })).status).toBe(400)
    expect((await importJson(doc, { limit: 0 })).status).toBe(400)
    expect((await importJson({ ...doc, resolved: [] })).status).toBe(400)
    expect((await importJson({ ...doc, resolved: { 'not-an-id': '0123456789abcdefghjkmnpqrs' } })).status).toBe(400)
    expect(await tasksOf()).toHaveLength(0)
  })

  it('writes one slice of fifty loaded rows inside the D1 statement budget', async () => {
    const { db, count } = countingD1(env.DB)
    const instance = new Hono<AppBindings>()
    instance.onError((err, c) => errorResponse(c, err))
    instance.route('/api/todos/import-json', todoImportJsonRoutes)
    const tasks = Array.from({ length: 50 }, (_, index) => rawTask({
      title: `Loaded ${index}`,
      dueAt: NOW + 60_000,
      tags: [{ name: 'work' }, { name: 'home' }],
      steps: [
        { text: 'one', done: false },
        { text: 'two', done: false },
        { text: 'three', done: false },
      ],
      stepTotal: 3,
      stepDone: 0,
      reminders: [NOW + 30_000],
    }))

    const response = await instance.request('/api/todos/import-json?conflict=duplicate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(document(tasks)),
    }, { ...env, DB: db } as unknown as Env)

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({ created: 50, failed: 0, nextOffset: null })
    // A whole document of the ceiling at this weight used to run in one request (~4,000 statements,
    // past D1's 1,000-query ceiling for an invocation); one slice of fifty has to leave headroom.
    expect(count()).toBeLessThanOrEqual(500)
  })
})
