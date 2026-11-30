// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import type { TodoTask } from '@shared/todos/model'
import { TaskCard } from './TaskCard'
import { useTodos } from './store'

const service = vi.hoisted(() => ({ rows: [] as TodoTask[] }))

vi.mock('../../lib/api', () => ({
  api: {
    todos: {
      update: async (id: string, patch: Record<string, unknown>) => {
        const next = { ...service.rows.find((entry) => entry.id === id)!, ...patch } as TodoTask
        service.rows = service.rows.map((entry) => entry.id === id ? next : entry)
        return { task: next, next: null }
      },
      list: async () => ({
        tasks: service.rows.filter((entry) => entry.status === 'todo'),
        total: service.rows.filter((entry) => entry.status === 'todo').length,
        counts: { inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0, completed: 0, starred: 0, byList: {}, byTag: {} },
        dayEnd: Date.now() + 3_600_000,
        timezone: 'UTC',
      }),
    },
  },
}))

function task(id: string): TodoTask {
  return {
    id,
    title: id,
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
  }
}

function List() {
  const rows = useTodos((state) => state.tasks)
  return createElement('div', { 'data-app-frame': '', tabIndex: -1 }, rows.map((row) =>
    createElement(TaskCard, {
      key: row.id,
      task: row,
      lists: [],
      bounds: { dayEnd: Date.now() + 86_400_000, now: Date.now() },
      timezone: 'UTC',
      onOpen: () => {},
      onStar: () => {},
    })))
}

const original = useTodos.getState()
let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  service.rows = [task('a'), task('b')]
  useTodos.setState(original, true)
  useTodos.setState({ tasks: service.rows, completed: [], lists: [], tags: [], timezone: 'UTC', dayEnd: Date.now() + 86_400_000 })
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  useTodos.setState(original, true)
})

describe('TaskCard completion focus', () => {
  it('moves focus to the next row when completion removes the current one', async () => {
    view = renderElement(createElement(List))
    const checkbox = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('todo.a11y.mark_done', { title: 'a' })}"]`)!
    act(() => { checkbox.focus(); checkbox.click() })
    await act(async () => {
      for (let index = 0; index < 12; index += 1) await Promise.resolve()
    })

    expect(view.container.querySelector('[data-todo-open="a"]')).toBeNull()
    expect(document.activeElement).toBe(view.container.querySelector('[data-todo-open="b"]'))
  })
})
