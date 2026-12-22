// @vitest-environment jsdom
/**
 * What a landed write does to the listing on screen.
 *
 * A create, a completion, a reopen and an edit answer with the row the server now holds. That row
 * belongs on the page only when it satisfies the listing's own parameters — view, list, tag, search,
 * date window, client-only tag exclusion — and the page's totals move with every row that joins or
 * leaves. A screen whose filter cannot place the row is read again rather than painted with a row the
 * listing never answered with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import type { TodoTask } from '@shared/todos/model'
import { useTodos } from './store'

const service = vi.hoisted(() => ({
  creates: [] as Record<string, unknown>[],
  updates: [] as { id: string, body: Record<string, unknown> }[],
  listCalls: 0,
  page: [] as TodoTask[],
  pageTotal: 0,
  created: null as TodoTask | null,
  updated: null as TodoTask | null,
  updatedNext: null as TodoTask | null,
}))

const EMPTY_COUNTS = { inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0, completed: 0, starred: 0, byList: {}, byTag: {} }

vi.mock('../../lib/api', () => ({
  api: {
    todos: {
      list: async () => {
        service.listCalls += 1
        return {
          tasks: service.page,
          total: service.pageTotal,
          counts: EMPTY_COUNTS,
          dayEnd: Date.now() + 3_600_000,
          timezone: 'UTC',
        }
      },
      counts: async () => ({ counts: EMPTY_COUNTS, dayEnd: Date.now() + 3_600_000, timezone: 'UTC' }),
      lists: async () => ({ lists: [] }),
      tags: async () => ({ tags: [] }),
      create: async (body: Record<string, unknown>) => {
        service.creates.push(body)
        return { task: service.created! }
      },
      update: async (id: string, body: Record<string, unknown>) => {
        service.updates.push({ id, body })
        return service.updatedNext ? { task: service.updated!, next: service.updatedNext } : { task: service.updated! }
      },
    },
  },
}))

const original = useTodos.getState()

function row(id: string, title: string, extra: Partial<TodoTask> = {}): TodoTask {
  return {
    id,
    title,
    description: '',
    status: 'todo',
    priority: 'medium',
    dueAt: null,
    remindAt: null,
    remindedAt: null,
    plannedFor: null,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
    listId: null,
    tags: [],
    parentId: null,
    dependsOn: [],
    blocks: [],
    starred: false,
    repeat: null,
    noteId: null,
    conversationId: null,
    projectId: null,
    stepTotal: 0,
    stepDone: 0,
    ...extra,
  }
}

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  service.creates.length = 0
  service.updates.length = 0
  service.listCalls = 0
  service.page = []
  service.pageTotal = 0
  service.created = null
  service.updated = null
  service.updatedNext = null
  useUi.setState({ toasts: [] })
  useTodos.setState(original, true)
})

afterEach(() => {
  useTodos.setState(original, true)
  useUi.setState({ toasts: [] })
})

describe('a write landing on the listing', () => {
  it('shows a new task that matches the listing and moves the total and offset with it', async () => {
    const existing = row('a', 'Existing')
    useTodos.setState({ status: 'ready', view: 'board', tasks: [existing], total: 5, fetched: 1, completed: [], completedTotal: 0 })
    service.created = row('new', 'Matches the board')

    await useTodos.getState().createTask({ title: 'Matches the board' })

    expect(useTodos.getState().tasks.map((entry) => entry.id)).toEqual(['a', 'new'])
    expect(useTodos.getState().total).toBe(6)
    expect(useTodos.getState().fetched).toBe(2)
    expect(service.listCalls).toBe(0)
  })

  it('reads the listing again instead of pasting in a new task its filter excludes', async () => {
    const listed = row('a', 'In Work', { listId: 'list-work' })
    useTodos.setState({ status: 'ready', view: 'list', listId: 'list-work', tasks: [listed], total: 1, fetched: 1, completed: [], completedTotal: 0 })
    service.created = row('new', 'Filed elsewhere', { listId: 'list-home' })
    service.page = [listed]
    service.pageTotal = 1

    await useTodos.getState().createTask({ title: 'Filed elsewhere', listId: 'list-home' })

    expect(useTodos.getState().tasks.map((entry) => entry.id)).toEqual(['a'])
    expect(useTodos.getState().total).toBe(1)
    expect(service.listCalls).toBe(1)
  })

  it('pops a task finished on the open list and moves the total and offset down', async () => {
    const first = row('a', 'First')
    const second = row('b', 'Second')
    useTodos.setState({ status: 'ready', view: 'board', tasks: [first, second], total: 2, fetched: 2, completed: [], completedTotal: 0 })
    service.updated = row('a', 'First', { status: 'done', completedAt: 1_000 })

    await useTodos.getState().updateTask('a', { status: 'done' })

    expect(useTodos.getState().tasks.map((entry) => entry.id)).toEqual(['b'])
    expect(useTodos.getState().total).toBe(1)
    expect(useTodos.getState().fetched).toBe(1)
    expect(useTodos.getState().completed.map((entry) => entry.id)).toContain('a')
  })

  it('takes a task edited out of the search off the filtered page', async () => {
    const found = row('a', 'Quarterly report')
    useTodos.setState({ status: 'ready', view: 'board', query: 'report', tasks: [found], total: 1, fetched: 1, completed: [], completedTotal: 0 })
    service.updated = row('a', 'Groceries')

    await useTodos.getState().updateTask('a', { title: 'Groceries' })

    expect(useTodos.getState().tasks).toEqual([])
    expect(useTodos.getState().total).toBe(0)
    expect(useTodos.getState().fetched).toBe(0)
  })

  it('keeps a task that still matches the search on the page without moving the totals', async () => {
    const found = row('a', 'Quarterly report')
    useTodos.setState({ status: 'ready', view: 'board', query: 'report', tasks: [found], total: 1, fetched: 1, completed: [], completedTotal: 0 })
    service.updated = row('a', 'Quarterly report draft')

    await useTodos.getState().updateTask('a', { title: 'Quarterly report draft' })

    expect(useTodos.getState().tasks.map((entry) => entry.id)).toEqual(['a'])
    expect(useTodos.getState().total).toBe(1)
    expect(useTodos.getState().fetched).toBe(1)
  })

  it('adds the next occurrence of a repeating task only when it belongs to the listing', async () => {
    const repeating = row('a', 'Water the plants', { dueAt: 1_000, repeat: { freq: 'daily', interval: 1 } })
    useTodos.setState({ status: 'ready', view: 'starred', tasks: [repeating], total: 1, fetched: 1, completed: [], completedTotal: 0 })
    service.updated = row('a', 'Water the plants', { status: 'done', repeat: { freq: 'daily', interval: 1 } })
    service.updatedNext = row('a-next', 'Water the plants', { dueAt: 2_000 })

    await useTodos.getState().updateTask('a', { status: 'done' })

    // The starred view only holds starred rows, and the occurrence filed is not starred.
    expect(useTodos.getState().tasks).toEqual([])
    expect(useTodos.getState().total).toBe(0)
    expect(useTodos.getState().fetched).toBe(0)
  })

  it('reopening a finished task drops it from the completed page and lowers the footer count', async () => {
    const finished = row('done', 'Finished', { status: 'done', completedAt: 1_000 })
    useTodos.setState({ status: 'ready', view: 'completed', tasks: [], total: 0, fetched: 1, completed: [finished], completedTotal: 3 })
    service.updated = row('done', 'Finished', { status: 'todo', completedAt: null })

    await useTodos.getState().updateTask('done', { status: 'todo' })

    expect(useTodos.getState().completed).toEqual([])
    // The open listing is not on screen: the reopened row is not pasted into its hidden array.
    expect(useTodos.getState().tasks).toEqual([])
    expect(useTodos.getState().completedTotal).toBe(2)
    expect(useTodos.getState().fetched).toBe(0)
  })

  it('reopening a finished task on the open list shows it again and counts it', async () => {
    const finished = row('done', 'Finished', { status: 'done', completedAt: 1_000 })
    const open = row('open', 'Open')
    useTodos.setState({ status: 'ready', view: 'board', tasks: [open], total: 1, fetched: 1, completed: [finished], completedTotal: 0 })
    service.updated = row('done', 'Finished', { status: 'todo', completedAt: null })

    await useTodos.getState().updateTask('done', { status: 'todo' })

    expect(useTodos.getState().tasks.map((entry) => entry.id)).toEqual(['open', 'done'])
    expect(useTodos.getState().completed).toEqual([])
    expect(useTodos.getState().total).toBe(2)
    expect(useTodos.getState().fetched).toBe(2)
  })
})