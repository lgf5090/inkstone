// @vitest-environment jsdom
/**
 * A dirty task editor survives a reload without raising the browser's leave-page dialog.
 *
 * The repo's no-native-dialog guard forbids `beforeunload` prompting, so the form is kept in
 * `sessionStorage` as it changes and offered back through the editor's own restore row. Saving or
 * discarding clears the stored copy, and a clean editor writes nothing.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import type { TodoTask } from '@shared/todos/model'

vi.mock('../../lib/export-note', () => ({
  downloadTextFile: vi.fn(),
  downloadBlob: vi.fn(),
  safeFileName: (name: string) => name,
  exportNoteAsHtml: vi.fn(),
  exportNoteAsMarkdown: vi.fn(),
  exportNoteAsPdf: vi.fn(),
}))
vi.mock('katex/dist/katex.min.css?inline', () => ({ default: '' }))

const server = vi.hoisted(() => ({
  rows: new Map<string, TodoTask>(),
}))

const overlay = vi.hoisted(() => ({ answer: false, calls: 0 }))

vi.mock('../../components/overlay', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/overlay')>()),
  confirm: async () => {
    overlay.calls += 1
    return overlay.answer
  },
}))

const EMPTY_COUNTS = { inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0, completed: 0, starred: 0, byList: {}, byTag: {} }

vi.mock('../../lib/api', () => ({
  api: {
    todos: {
      list: async () => ({
        tasks: [...server.rows.values()],
        total: server.rows.size,
        counts: { ...EMPTY_COUNTS, all: server.rows.size },
        dayEnd: Date.now() + 3_600_000,
        timezone: 'UTC',
      }),
      lists: async () => ({ lists: [] }),
      tags: async () => ({ tags: [] }),
      get: async (id: string) => ({ task: server.rows.get(id)!, steps: [] }),
      update: async (id: string, body: Record<string, unknown>) => {
        const saved = { ...server.rows.get(id)!, ...body }
        server.rows.set(id, saved)
        return { task: saved, next: null }
      },
    },
  },
}))

import { TaskEditor } from './TaskEditor'
import { useTodos } from './store'
import { editorDraftKey } from './use-unsaved-guard'

function task(id: string): TodoTask {
  return {
    id,
    title: 'Write the report',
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

const original = useTodos.getState()
let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  overlay.answer = false
  overlay.calls = 0
  await initI18n()
  server.rows.clear()
  server.rows.set('a', task('a'))
  useTodos.setState(original, true)
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  useTodos.setState(original, true)
})

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => { setTimeout(resolve, 0) })
  })
}

async function mountEditor(): Promise<void> {
  act(() => {
    useTodos.setState({
      status: 'ready',
      tasks: [server.rows.get('a')!],
      completed: [],
      lists: [],
      tags: [],
      counts: { ...EMPTY_COUNTS, all: 1 },
      timezone: 'UTC',
      dayEnd: Date.now() + 86_400_000,
      editorOpen: true,
      draft: { id: 'a' },
      saving: false,
    })
  })
  view = renderElement(createElement(TaskEditor))
  await flush()
}

function titleField(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(`[role="dialog"] input[aria-label="${t('todo.task.title_label')}"]`)
  if (!input) throw new Error('the editor shows no title field')
  return input
}

function typeInto(field: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function dialogButton(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find((entry) => (entry.textContent ?? '').trim() === label)
  if (!button) throw new Error(`the editor offers no ${label} button`)
  return button
}

function storedDraft(): string | null {
  return sessionStorage.getItem(editorDraftKey('a'))
}

function restoreRow(): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[role="status"]')]
    .find((entry) => (entry.textContent ?? '').includes(t('todo.task.unsaved_found'))) ?? null
}

async function reopenAfterReload(): Promise<void> {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  useTodos.setState(original, true)
  await mountEditor()
}

describe('leaving a dirty task editor', () => {
  it('stores edits while dirty, offers them back after a reload, and clears them on save', async () => {
    await mountEditor()
    expect(storedDraft(), 'a clean form wrote a draft').toBeNull()

    typeInto(titleField(), 'Changed title')
    expect(storedDraft()).toContain('Changed title')

    await reopenAfterReload()
    expect(titleField().value, 'the draft was applied before the reader chose').toBe('Write the report')
    const restore = dialogButton(t('todo.task.restore_draft'))
    expect(restore.closest('[role="status"]')?.textContent).toContain(t('todo.task.unsaved_found'))
    expect(restoreRow()).not.toBeNull()

    act(() => { restore.click() })
    expect(titleField().value).toBe('Changed title')

    await act(async () => {
      dialogButton(t('todo.action.save')).click()
      await new Promise((resolve) => { setTimeout(resolve, 0) })
    })
    await flush()
    expect(useTodos.getState().editorOpen).toBe(false)
    expect(storedDraft(), 'the stored draft survived the save').toBeNull()

    await reopenAfterReload()
    expect(restoreRow(), 'the restore row came back after a save').toBeNull()
  })

  it('drops the stored draft when the reader dismisses the restore row', async () => {
    await mountEditor()
    typeInto(titleField(), 'Changed title')
    await reopenAfterReload()

    act(() => { dialogButton(t('todo.task.dismiss_draft')).click() })
    expect(restoreRow()).toBeNull()
    expect(storedDraft()).toBeNull()
    expect(titleField().value).toBe('Write the report')
  })

  it('clears the stored draft when an in-app close confirms the discard', async () => {
    overlay.answer = true
    await mountEditor()
    typeInto(titleField(), 'Changed title')

    await act(async () => { dialogButton(t('todo.action.cancel')).click() })
    await flush()
    expect(overlay.calls).toBe(1)
    expect(useTodos.getState().editorOpen).toBe(false)
    expect(storedDraft()).toBeNull()
  })
})