// @vitest-environment jsdom
/**
 * The calendar: the month grid, the week's hour axis, and the day panel.
 *
 * A cell is a container of buttons now, not one big button: the date opens the day, a title opens the
 * task, and the plus files a new one. That is what lets the calendar act on a task instead of only
 * pointing at the day it falls on.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TodoTask } from '@shared/todos/model'
import { MAX_TASKS_PER_QUERY } from '@shared/todos/model'
import { buildMonthGridCells } from '../../components/calendar-grids'
import { initI18n, localeTag, t } from '../../lib/i18n'
import { addDaysKey, daysBetweenKeys, formatDateKey, weekStartFor } from '../../lib/time'
import { renderElement, stubBreakpoint, type RenderedElement } from '../../lib/test-render'
import { CalendarView } from './CalendarView'
import { TODO_DRAG_GROUP_TYPE, TODO_DRAG_TYPE } from './TaskCard'
import { useTodos } from './store'

interface ListParams {
  view?: string
  dueFrom?: string
  dueTo?: string
  limit?: number
}

function row(id: string, title: string, dueAt: number, extra: Partial<TodoTask> = {}): TodoTask {
  return {
    id,
    title,
    description: '',
    status: 'todo',
    priority: 'medium',
    dueAt,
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

const service = vi.hoisted(() => ({
  requests: [] as ListParams[],
  rows: [] as TodoTask[],
  /** When set, the listing answers this `total` instead of its own row count, to model a truncated page. */
  totalOverride: undefined as number | undefined,
  updates: [] as { id: string; patch: Record<string, unknown> }[],
  answer(params: ListParams): Record<string, unknown> {
    service.requests.push(params)
    return {
      tasks: service.rows,
      total: service.totalOverride ?? service.rows.length,
      counts: {
        inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0, completed: 0, starred: 0, byList: {}, byTag: {},
      },
      dayEnd: Date.now() + 3_600_000,
      timezone: 'UTC',
    }
  },
}))

vi.mock('../../lib/api', () => ({
  api: { todos: {
    list: async (params: ListParams = {}) => service.answer(params),
    update: async (id: string, patch: Record<string, unknown>) => {
      service.updates.push({ id, patch })
      const task = service.rows.find((entry) => entry.id === id)!
      return { task: { ...task, ...patch }, next: null }
    },
  } },
}))

const original = useTodos.getState()
let view: RenderedElement | null = null

async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, ms)) })
  await act(async () => { await Promise.resolve() })
}

async function mount(): Promise<HTMLElement> {
  await act(async () => { view = renderElement(createElement(CalendarView)) })
  await settle()
  return view!.container
}

function dayKey(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** The three numbers of a `YYYY-MM-DD` day key, for feeding to `Date.UTC`. */
function startParts(key: string): [number, number, number] {
  const [year, month, day] = key.split('-').map((part) => Number.parseInt(part, 10))
  return [year!, month! - 1, day!]
}

const now = new Date()
const YEAR = now.getFullYear()
const MONTH = now.getMonth()

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  service.requests.length = 0
  service.rows = []
  service.totalOverride = undefined
  service.updates.length = 0
  useTodos.setState({ timezone: 'UTC', editorOpen: false, draft: null })
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  useTodos.setState(original, true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the month grid', () => {
  it('draws a month of days and at most three titles per day', async () => {
    stubBreakpoint(true)
    const due = Date.UTC(YEAR, MONTH, 5, 9)
    service.rows = [
      row('a', 'Alpha', due),
      row('b', 'Bravo', due),
      row('c', 'Charlie', due),
      row('d', 'Delta', due),
    ]

    const container = await mount()

    const cells = container.querySelectorAll('[data-calendar-day]')
    expect(cells.length % 7).toBe(0)
    expect(cells.length).toBeGreaterThanOrEqual(28)

    const cell = container.querySelector<HTMLElement>(`[data-calendar-cell="${dayKey(YEAR, MONTH, 5)}"]`)
    expect(cell, 'the fifth day has no cell').not.toBeNull()
    expect(cell!.textContent).toContain('Alpha')
    expect(cell!.textContent).toContain('Bravo')
    expect(cell!.textContent).toContain('Charlie')
    expect(cell!.textContent).not.toContain('Delta')
    expect(cell!.textContent).toContain('+1')
    expect(service.requests[0]?.limit).toBe(500)
    expect(service.requests[0]?.view).toBe('open')
  })

  it('writes the picked group into a real calendar dragstart', async () => {
    stubBreakpoint(true)
    const due = Date.UTC(YEAR, MONTH, 5, 9)
    service.rows = [row('a', 'Alpha', due), row('b', 'Bravo', due)]
    useTodos.setState({ selectedIds: new Set(['a', 'b']) })
    const container = await mount()
    const chip = [...container.querySelectorAll<HTMLButtonElement>(`[data-calendar-cell="${dayKey(YEAR, MONTH, 5)}"] button`)]
      .find((button) => (button.textContent ?? '').includes('Alpha'))!
    const bag = new Map<string, string>()
    const event = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        setData: (key: string, value: string) => { bag.set(key, value) },
        effectAllowed: 'none',
      },
    })
    await act(async () => { chip.dispatchEvent(event) })

    expect(bag.get(TODO_DRAG_TYPE)).toBe('a')
    expect(JSON.parse(bag.get(TODO_DRAG_GROUP_TYPE) ?? 'null')).toEqual(['a', 'b'])
  })

  it('moves the today marker when the month stays open across midnight', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(Date.UTC(YEAR, MONTH, 29, 23, 59, 30)))
    stubBreakpoint(true)
    view = renderElement(createElement(CalendarView))
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve()
    })

    const before = view.container.querySelector<HTMLElement>(`[data-calendar-cell="${dayKey(YEAR, MONTH, 29)}"]`)!
    expect(before.className).toContain('ring-[var(--accent)]')

    await act(async () => {
      vi.advanceTimersByTime(60_000)
      for (let index = 0; index < 8; index += 1) await Promise.resolve()
    })

    const after = view.container.querySelector<HTMLElement>(`[data-calendar-cell="${dayKey(YEAR, MONTH, 30)}"]`)!
    expect(after.className).toContain('ring-[var(--accent)]')
    expect(before.className).not.toContain('ring-[var(--accent)]')
  })

  it('reschedules every row carried by a picked-group drop', async () => {
    stubBreakpoint(true)
    const due = Date.UTC(YEAR, MONTH, 5, 9)
    service.rows = [row('a', 'Alpha', due), row('b', 'Bravo', due)]
    const container = await mount()
    const target = container.querySelector<HTMLElement>(`[data-calendar-cell="${dayKey(YEAR, MONTH, 6)}"]`)!
    const bag = new Map<string, string>([
      [TODO_DRAG_TYPE, 'a'],
      [TODO_DRAG_GROUP_TYPE, JSON.stringify(['a', 'b'])],
    ])
    const dataTransfer = {
      types: [...bag.keys()],
      getData: (key: string) => bag.get(key) ?? '',
      dropEffect: 'none',
    }
    for (const type of ['dragover', 'drop']) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
      await act(async () => { target.dispatchEvent(event) })
    }
    await settle()

    expect(service.updates).toEqual([
      { id: 'a', patch: { dueAt: `${dayKey(YEAR, MONTH, 6)}T09:00` } },
      { id: 'b', patch: { dueAt: `${dayKey(YEAR, MONTH, 6)}T09:00` } },
    ])
  })

  it('draws colour dots and a count on a phone instead of unreadable titles', async () => {
    stubBreakpoint(false)
    const due = Date.UTC(YEAR, MONTH, 5, 9)
    service.rows = [
      row('a', 'Alpha', due),
      row('b', 'Bravo', due),
      row('c', 'Charlie', due),
      row('d', 'Delta', due),
    ]
    const container = await mount()
    const cell = container.querySelector<HTMLElement>(`[data-calendar-cell="${dayKey(YEAR, MONTH, 5)}"]`)
    expect(cell, 'the fifth day has no cell').not.toBeNull()
    expect(cell!.textContent).not.toContain('Alpha')
    expect(cell!.textContent).toContain('+1')
    const day = container.querySelector<HTMLElement>(`[data-calendar-day="${dayKey(YEAR, MONTH, 5)}"]`)
    expect(day!.getAttribute('aria-label')).toContain('4')
  })

  it('asks for the neighbouring month when the reader moves on', async () => {
    const container = await mount()
    const first = service.requests[0] as ListParams

    const next = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('todo.calendar.next')}"]`)
    expect(next, 'no way to reach the next month').not.toBeNull()
    act(() => { next!.click() })
    await settle()

    const second = service.requests.at(-1) as ListParams
    expect(second.dueFrom).not.toBe(first.dueFrom)
    const cursor = new Date(YEAR, MONTH + 1, 1)
    const cells = buildMonthGridCells(cursor.getFullYear(), cursor.getMonth(), weekStartFor(localeTag()))
    expect(second.dueFrom).toBe(`${cells[0]!.key}T00:00`)
    expect(second.dueTo).toBe(`${addDaysKey(cells[cells.length - 1]!.key, 1)}T00:00`)
  })

  it('says the month is empty when no task falls in it', async () => {
    const container = await mount()
    expect(container.textContent).toContain(t('todo.empty.plan'))
    expect(container.querySelectorAll('[data-calendar-day]').length).toBeGreaterThanOrEqual(28)
  })

  it('says the window was cut short when the listing carries only its first page', async () => {
    stubBreakpoint(true)
    // The route caps one listing at MAX_TASKS_PER_QUERY; when the month holds more than a page, the
    // calendar must not draw it as if the whole window were on screen.
    const due = Date.UTC(YEAR, MONTH, 5, 9)
    service.rows = Array.from({ length: MAX_TASKS_PER_QUERY }, (_unused, index) =>
      row(`t${index}`, `Task ${index}`, due))
    service.totalOverride = MAX_TASKS_PER_QUERY + 40

    const container = await mount()

    const notice = container.querySelector<HTMLElement>('[data-calendar-truncated]')
    expect(notice, 'a truncated window says nothing about the rows it left out').not.toBeNull()
    expect(notice!.textContent).toContain(t('todo.calendar.truncated', { count: MAX_TASKS_PER_QUERY }))
  })

  it('draws one bar across the days a task covers, not a title per day', async () => {
    stubBreakpoint(true)
    // A bar is drawn once per grid row, so the two fixture days have to land in the same row: the
    // week start comes from the locale and the cursor month from the real clock, so hardcoded day
    // numbers straddle a row boundary in some months and the second piece made this red.
    const cells = buildMonthGridCells(YEAR, MONTH, weekStartFor(localeTag()))
    const firstRow = cells.slice(0, 7)
    const start = Date.UTC(...startParts(firstRow[0]!.key), 9)
    const end = Date.UTC(...startParts(firstRow[Math.min(3, firstRow.length - 1)]!.key), 17)
    service.rows = [row('span', 'Conference', end, { startAt: start })]

    const container = await mount()

    const bar = container.querySelector<HTMLElement>('[data-calendar-span="span"]')
    expect(bar, 'a task with a start date drew no bar').not.toBeNull()
    expect(bar!.textContent).toContain('Conference')
    // The bar covers the columns its days fall in, and it is drawn once.
    expect(bar!.style.gridColumn).not.toBe('')
    expect(container.querySelectorAll('[data-calendar-span="span"]')).toHaveLength(1)
  })

  it('scrolls the control row instead of painting it past a phone screen', async () => {
    stubBreakpoint(false)
    const container = await mount()
    const controls = container.querySelector<HTMLElement>('[data-calendar-controls]')
    expect(controls, 'the calendar has no control row').not.toBeNull()
    // A row that cannot scroll is a row whose last buttons the frame's `overflow-hidden` eats.
    expect(controls!.classList.contains('overflow-x-auto')).toBe(true)
    expect(controls!.classList.contains('w-full')).toBe(true)
    // Every control keeps its own width; shrinking is what pushed the plus off the edge.
    for (const child of controls!.children) {
      expect((child as HTMLElement).classList.contains('shrink-0'), `${child.textContent} shrinks`).toBe(true)
    }
  })

  it('draws the month cell plus on a phone, at a thumb size', async () => {
    stubBreakpoint(false)
    const container = await mount()
    const label = t('todo.calendar.add_on_day_aria', { date: formatDateKey(dayKey(YEAR, MONTH, 5)) })
    const plus = container.querySelector<HTMLElement>(
      `[data-calendar-cell="${dayKey(YEAR, MONTH, 5)}"] button[aria-label="${label}"]`,
    )
    expect(plus, 'a month cell has no date-specific plus').not.toBeNull()
    expect(plus!.getAttribute('aria-label')).toContain(formatDateKey(dayKey(YEAR, MONTH, 5)))
    // `opacity-0` as a bare class would hide it behind a hover a finger cannot perform.
    expect(plus!.classList.contains('opacity-0')).toBe(false)
    expect(plus!.classList.contains('size-9')).toBe(true)
  })

  it('gives the week grid a readable floor and one scroller for all three bands', async () => {
    stubBreakpoint(false)
    const container = await mount()
    const week = [...container.querySelectorAll('button')]
      .find((button) => (button.textContent ?? '').trim() === t('preview.kanban_calendar_week'))
    act(() => { week!.click() })
    await settle()

    const scroller = container.querySelector<HTMLElement>('[data-calendar-week]')
    expect(scroller, 'the week grid has no horizontal scroller').not.toBeNull()
    expect(scroller!.classList.contains('overflow-x-auto')).toBe(true)
    // The day row, the all-day strip and the hour axis share a column template, so all three carry
    // the floor — one of them narrower would slide the columns out of line.
    const bands = [...scroller!.children].filter((node) => node.classList.contains('min-w-[560px]'))
    expect(bands.length, 'a week band can be squeezed below its readable width').toBe(3)
  })
})

describe('the day panel', () => {
  it('opens on a day and files a task on it', async () => {
    stubBreakpoint(true)
    const container = await mount()
    const key = dayKey(YEAR, MONTH, 5)
    const day = container.querySelector<HTMLButtonElement>(`[data-calendar-day="${key}"]`)
    expect(day).not.toBeNull()

    await act(async () => {
      day!.click()
      await Promise.resolve()
    })

    const panel = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(panel, 'the day opened no panel').not.toBeNull()
    const add = [...(panel?.querySelectorAll('button') ?? [])]
      .find((node) => (node.textContent ?? '').trim() === t('todo.calendar.add_on_day'))
    expect(add, 'the day panel offers no way to add a task').not.toBeUndefined()
    await act(async () => {
      add!.click()
      await Promise.resolve()
    })

    expect(useTodos.getState().editorOpen).toBe(true)
    expect(useTodos.getState().draft?.dueAt).toBe(key)
  })

  it('completes a task from the day panel', async () => {
    stubBreakpoint(true)
    const due = Date.UTC(YEAR, MONTH, 5, 9)
    service.rows = [row('a', 'Alpha', due)]
    const toggled = vi.fn(async (_task: TodoTask) => {})
    useTodos.setState({ toggleTask: toggled })
    const container = await mount()

    await act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-calendar-day="${dayKey(YEAR, MONTH, 5)}"]`)!.click()
      await Promise.resolve()
    })
    const rowNode = document.querySelector<HTMLElement>('[data-agenda-task="a"]')
    expect(rowNode, 'the day panel did not list the task').not.toBeNull()
    const checkbox = rowNode!.querySelector<HTMLButtonElement>('[role="checkbox"]')
    expect(checkbox, 'the day panel offers no way to finish the task').not.toBeNull()
    await act(async () => {
      checkbox!.click()
      await Promise.resolve()
    })

    expect(toggled).toHaveBeenCalledTimes(1)
    expect(toggled.mock.calls[0]![0]).toMatchObject({ id: 'a', title: 'Alpha' })
  })
})

describe('the week grid', () => {
  it('switches to a seven-day week and asks for exactly that window', async () => {
    const container = await mount()
    const week = [...container.querySelectorAll('button')]
      .find((button) => (button.textContent ?? '').trim() === t('preview.kanban_calendar_week'))
    expect(week, 'no week switch on the calendar').toBeDefined()

    act(() => { week!.click() })
    await settle()

    const last = service.requests.at(-1) as ListParams
    const from = last.dueFrom!.slice(0, 10)
    const to = last.dueTo!.slice(0, 10)
    expect(daysBetweenKeys(from, to)).toBe(7)
    expect(container.querySelectorAll('[data-calendar-day]').length).toBe(7)
  })

  it('places a timed task on the hour axis where it falls', async () => {
    stubBreakpoint(true)
    // The week grid opens on the current week, so the task has to fall inside it.
    const due = Date.UTC(YEAR, MONTH, now.getDate(), 9, 30)
    service.rows = [row('timed', 'Standup', due)]
    const container = await mount()

    const week = [...container.querySelectorAll('button')]
      .find((button) => (button.textContent ?? '').trim() === t('preview.kanban_calendar_week'))
    act(() => { week!.click() })
    await settle()

    const block = container.querySelector<HTMLElement>('[title="Standup"]')
    expect(block, 'the timed task is not on the week grid').not.toBeNull()
    // A task with no start time draws a half-hour block ending at its due time: 09:00 is 9 × 44px.
    expect(block!.style.top).toBe('396px')
  })
})
