// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import type { TodoTask } from '@shared/todos/model'
import { TaskFinder } from './TaskFinder'
import { useTodos } from './store'

function task(id: string, title: string): TodoTask {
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
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const original = useTodos.getState()
let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  useTodos.setState(original, true)
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  useTodos.setState(original, true)
})

function input(): HTMLInputElement {
  const field = view!.container.querySelector<HTMLInputElement>('input')
  if (!field) throw new Error('no finder input')
  return field
}

function typeInto(value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function search(): Promise<void> {
  const button = [...view!.container.querySelectorAll<HTMLButtonElement>('button')]
    .find((entry) => (entry.textContent ?? '').trim() === t('todo.action.search'))!
  await act(async () => { button.click() })
}

describe('TaskFinder query freshness', () => {
  it('drops an older answer after the query changes', async () => {
    const old = deferred<TodoTask[]>()
    const current = deferred<TodoTask[]>()
    const searchTasks = vi.fn()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise)
    useTodos.setState({ searchTasks })
    view = renderElement(createElement(TaskFinder, {
      findLabel: 'Find a task',
      statusId: 'finder-status',
      excludeIds: [],
      onPick: () => {},
    }))

    typeInto('old')
    await search()
    typeInto('current')
    await search()

    await act(async () => { old.resolve([task('old', 'Old answer')]) })
    expect(view!.container.textContent).not.toContain('Old answer')

    await act(async () => { current.resolve([task('new', 'Current answer')]) })
    expect(view!.container.textContent).toContain('Current answer')
  })

  it('clears the previous empty state as soon as the query changes', async () => {
    const searchTasks = vi.fn(async () => [])
    useTodos.setState({ searchTasks })
    view = renderElement(createElement(TaskFinder, {
      findLabel: 'Find a task',
      statusId: 'finder-status',
      excludeIds: [],
      onPick: () => {},
    }))

    typeInto('missing')
    await search()
    expect(view!.container.textContent).toContain(t('todo.empty.search'))

    typeInto('another')
    expect(view!.container.textContent).not.toContain(t('todo.empty.search'))
  })
})
