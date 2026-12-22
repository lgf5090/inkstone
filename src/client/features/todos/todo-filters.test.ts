// @vitest-environment jsdom
/**
 * The controls that change what the server is asked for, rather than what the browser holds.
 *
 * A filter is only a filter if the question leaves the page: a control that changes a variable and
 * then slices the rows already in memory looks right on a small account and silently answers a
 * different question past the first page. Each case here presses the control the way a reader does and
 * reads the request the fake service received, which is the same line the search cases hold.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { localDate } from '@shared/assistant-time'
import { renderElement, stubBreakpoint, type RenderedElement } from '../../lib/test-render'
import { chooseOption, selectedLabel, selectTrigger } from '../../lib/test-menu'
import type { TodoTask } from '@shared/todos/model'

const service = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  rows: [] as TodoTask[],
  counts: {
    inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0, completed: 0, starred: 0,
    byList: { inbox: { open: 0, done: 0 }, L1: { open: 0, done: 0 } }, byTag: {},
  },
  answer(params: Record<string, unknown>): Record<string, unknown> {
    service.requests.push(params)
    let matched = service.rows
    // The collection filter is the server's job, so the stand-in honours it: a client that kept
    // slicing the unfiltered page would show the wrong rows here even if it sent the parameter.
    if (typeof params.list === 'string') {
      matched = matched.filter((task) => (params.list === 'none' ? task.listId === null : task.listId === params.list))
    }
    const listed = matched
    // The completion window is the server's too. The stub answers in UTC, which is the zone it reports,
    // and applies the same half-open comparison the route does.
    if (typeof params.completedFrom === 'string' || typeof params.completedTo === 'string') {
      const from = params.completedFrom as string | undefined
      const to = params.completedTo as string | undefined
      matched = matched.filter((task) => {
        if (task.completedAt === null) return false
        const day = new Date(task.completedAt).toISOString().slice(0, 10)
        return (!from || day >= from) && (!to || day < to)
      })
    }
    const limit = Number(params.limit ?? 0)
    const offset = Number(params.offset ?? 0)
    // The years the finished page offers are the account's, scoped by collection, not the years of
    // the page itself; a stand-in that read them off the page would hide the bug the menu exists for.
    const finished = listed.filter((row) => row.status === 'done' || row.status === 'cancelled')
    const years = [...new Set(finished.map((row) => new Date(row.completedAt ?? row.updatedAt).toISOString().slice(0, 4)))]
      .sort()
      .reverse()
    return {
      tasks: matched.slice(offset, offset + limit),
      total: matched.length,
      counts: service.counts,
      dayEnd: Date.now() + 3_600_000,
      timezone: 'UTC',
      ...(params.view === 'completed' ? { completedYears: years } : {}),
    }
  },
}))

vi.mock('../../lib/api', () => ({
  api: {
    todos: {
      list: async (params: Record<string, unknown> = {}) => service.answer(params),
      lists: async () => ({ lists: [{ id: 'L1', name: 'Work', icon: null, color: null, position: 0, createdAt: 0, updatedAt: 0, openCount: 0, doneCount: 0 }] }),
      tags: async () => ({ tags: [] }),
      get: async () => ({ task: null, steps: [] }),
    },
  },
}))

import { TodosApp } from './TodosApp'
import { useTodos } from './store'

const original = useTodos.getState()
let view: RenderedElement | null = null

/** The task rows on screen — the ones a reader would say they are looking at. */
function openIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[data-todo-open]')].map((node) => node.getAttribute('data-todo-open') ?? '')
}

/** A row the way the route serialises one. */
function task(id: string, title: string, extra: Partial<TodoTask> = {}): TodoTask {
  return {
    id,
    title,
    description: '',
    status: 'todo',
    priority: 'medium',
    dueAt: null,
    remindAt: null,
    completedAt: null,
    createdAt: Date.parse('2026-10-01T08:00:00Z'),
    updatedAt: Date.parse('2026-10-01T08:00:00Z'),
    listId: 'L1',
    tags: [],
    parentId: null,
    dependsOn: [],
    blocks: [],
    starred: false,
    repeat: null,
    remindedAt: null,
    noteId: null,
    conversationId: null,
    stepTotal: 0,
    stepDone: 0,
    ...extra,
  } as unknown as TodoTask
}

function rows(count: number, extra: Partial<TodoTask> = {}): TodoTask[] {
  return Array.from({ length: count }, (_, index) => task(`t${index}`, `Task ${index}`, { dueAt: index * 60_000, ...extra }))
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 20)) })
  await act(async () => { await Promise.resolve() })
}

async function mount(address = '/todo'): Promise<HTMLElement> {
  window.history.replaceState(null, '', address)
  await act(async () => { view = renderElement(createElement(TodosApp)) })
  await settle()
  return view!.container
}

function lastRequest(): Record<string, unknown> {
  return service.requests.at(-1) ?? {}
}

/** The words a select-menu shows for the values these cases choose. */
const SORT_WORDS = {
  due: 'todo.sort.due',
  priority: 'todo.sort.priority',
  created: 'todo.sort.created',
  completed: 'todo.sort.completed',
} as const
const DUE_WORDS = {
  any: 'todo.due.any',
  today: 'todo.smart.today',
  week: 'todo.due.week',
  next30: 'todo.due.next30',
  custom: 'todo.due.custom',
} as const

/**
 * The due fields are the shared calendar control, so a day is picked off the open panel the way a
 * reader picks one rather than typed into a box. The panel opens on the month the field holds — the
 * month the clock sits in while the field holds nothing — and lays its cells out in order: the days
 * spilled in from the month before, the month's own, then the days spilled in from the next. Taking
 * the first cell with the day's number therefore reads the month's own cell whenever that number is
 * not one of the spilled-in ones, which holds for the days picked here; the field is read back after
 * each pick, so a cell from the wrong month could not pass quietly anyway.
 */
async function pickDay(container: HTMLElement, label: string, day: string): Promise<void> {
  const trigger = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')]
    .find((node) => node.textContent?.includes(label))
  expect(trigger, `no picker named ${label}`).not.toBeNull()
  await act(async () => { trigger!.click() })
  const panel = container.querySelector('[role="dialog"]')
  expect(panel, `the ${label} picker never opened`).not.toBeNull()
  const cell = [...panel!.querySelectorAll<HTMLElement>('div.grid button')]
    .find((node) => node.textContent?.trim() === day)
  expect(cell, `no ${day} cell in the ${label} calendar`).toBeTruthy()
  await act(async () => { cell!.click() })
}

/** The day a closed picker shows, which is the bound it holds spelled as the day a reader picked. */
function shownDay(container: HTMLElement, label: string): string {
  const trigger = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')]
    .find((node) => node.textContent?.includes(label))
  return trigger?.querySelector('span:not(.sr-only)')?.textContent?.trim() ?? ''
}

/** Calendar arithmetic on the local day strings the presets are made of, with no timezone in it. */
function shift(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + delta)
  return date.toISOString().slice(0, 10)
}

function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
  return shift(day, -((dow + 6) % 7))
}

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  service.requests.length = 0
  service.rows = rows(3)
  useTodos.setState(original, true)
  window.history.replaceState(null, '', '/todo')
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/todo')
  vi.unstubAllGlobals()
  vi.useRealTimers()
  useTodos.setState(original, true)
})

describe('the order a listing is read in', () => {
  it('asks the server for the order the reader picked, and says so in the address', async () => {
    stubBreakpoint(true)
    const container = await mount()

    const select = selectTrigger(container, t('todo.filter.sort'))
    expect(select, 'the board has no way to ask for an order').not.toBeNull()
    // The default is the server's own: no parameter, and the word for the order the server uses.
    expect(selectedLabel(container, t('todo.filter.sort'))).toBe(t(SORT_WORDS.due))
    expect(lastRequest().sort, 'the default order was sent as if it were a choice').toBeUndefined()

    await chooseOption(container, t('todo.filter.sort'), t(SORT_WORDS.priority))
    await settle()

    expect(lastRequest().sort, 'the order never left the browser').toBe('priority')
    expect(window.location.search).toContain('sort=priority')
  })

  it('reads the order back out of a shared address', async () => {
    stubBreakpoint(true)
    const container = await mount('/todo?sort=created')

    expect(lastRequest().sort).toBe('created')
    expect(selectedLabel(container, t('todo.filter.sort'))).toBe(t(SORT_WORDS.created))
  })

  it('sends the order from the plan and keeps the answer’s own order inside a group', async () => {
    stubBreakpoint(true)
    const future = Date.now() + 40 * 24 * 60 * 60 * 1000
    // The server answered in priority order, while the plan's default would read the same two rows by
    // due time. The second row is due first, so a group sorted in the browser is recognisably different.
    service.rows = [
      task('urgent-later', 'Urgent later', { priority: 'urgent', dueAt: future + 60_000 }),
      task('medium-first', 'Medium first', { priority: 'medium', dueAt: future }),
    ]
    const container = await mount('/todo?view=plan')

    expect(openIds(container)).toEqual(['medium-first', 'urgent-later'])

    await chooseOption(container, t('todo.filter.sort'), t(SORT_WORDS.priority))
    await settle()

    expect(lastRequest().sort, 'the plan’s order never left the browser').toBe('priority')
    expect(window.location.search).toContain('sort=priority')
    // The answer's order is what the reader asked for; sorting the group again would overrule it.
    expect(openIds(container)).toEqual(['urgent-later', 'medium-first'])
  })

  it('does the same for a list and for the tag view that shares its grouping', async () => {
    stubBreakpoint(true)
    const now = Date.now()
    service.rows = [
      task('open-sooner', 'Open sooner', { dueAt: now + 60 * 60_000 }),
      task('open-later', 'Open later', { dueAt: now + 2 * 60 * 60_000 }),
    ]
    const container = await mount('/todo?list=L1')
    // Without a chosen order the list keeps the page's order; the route already answered soonest first.
    expect(openIds(container)).toEqual(['open-sooner', 'open-later'])

    // The chosen order is the server's answer: the stand-in changes the page it hands back.
    service.rows = [
      task('open-later', 'Open later', { dueAt: now + 2 * 60 * 60_000 }),
      task('open-sooner', 'Open sooner', { dueAt: now + 60 * 60_000 }),
    ]
    await chooseOption(container, t('todo.filter.sort'), t(SORT_WORDS.priority))
    await settle()
    expect(lastRequest().sort, 'the list’s order never left the browser').toBe('priority')
    expect(openIds(container)).toEqual(['open-later', 'open-sooner'])

    await act(async () => { useTodos.getState().setView('tag', { tagId: 'T1' }) })
    await settle()
    await chooseOption(container, t('todo.filter.sort'), t(SORT_WORDS.created))
    await settle()
    expect(lastRequest().tag).toBe('T1')
    expect(lastRequest().sort, 'the tag view’s order never left the browser').toBe('created')
  })

  it('shows the completed list’s own default rather than a sort the server would not use', async () => {
    stubBreakpoint(true)
    service.rows = rows(3, { status: 'done', completedAt: Date.parse('2026-10-18T09:00:00Z') })
    const container = await mount('/todo?view=completed')

    expect(lastRequest().sort, 'the completed view’s default was overridden').toBeUndefined()
    expect(selectedLabel(container, t('todo.filter.sort'))).toBe(t(SORT_WORDS.completed))
  })

  it('gives a phone the same control, in the tab order', async () => {
    stubBreakpoint(false)
    const container = await mount('/todo?list=L1')

    const select = selectTrigger(container, t('todo.filter.sort'))
    expect(select, 'the order is unreachable on a phone').not.toBeNull()
    act(() => { select!.focus() })
    expect(document.activeElement).toBe(select)
  })
})

describe('the due window a listing is read through', () => {
  it('sends each preset as the half-open window it means, and clears back to any date', async () => {
    stubBreakpoint(true)
    const container = await mount()
    const today = localDate(Date.now(), 'UTC')
    expect(selectTrigger(container, t('todo.filter.due')), 'a due window cannot be chosen at all').not.toBeNull()
    expect(selectedLabel(container, t('todo.filter.due'))).toBe(t(DUE_WORDS.any))

    await chooseOption(container, t('todo.filter.due'), t(DUE_WORDS.today))
    await settle()
    expect(lastRequest().dueFrom, 'today’s window never left the browser').toBe(`${today}T00:00`)
    expect(lastRequest().dueTo).toBe(`${shift(today, 1)}T00:00`)
    expect(window.location.search).toContain('dueFrom=')

    await chooseOption(container, t('todo.filter.due'), t(DUE_WORDS.week))
    await settle()
    const monday = mondayOf(today)
    expect(lastRequest().dueFrom).toBe(`${monday}T00:00`)
    expect(lastRequest().dueTo).toBe(`${shift(monday, 7)}T00:00`)

    await chooseOption(container, t('todo.filter.due'), t(DUE_WORDS.next30))
    await settle()
    expect(lastRequest().dueFrom).toBe(`${today}T00:00`)
    expect(lastRequest().dueTo).toBe(`${shift(today, 30)}T00:00`)

    await chooseOption(container, t('todo.filter.due'), t(DUE_WORDS.any))
    await settle()
    expect(lastRequest().dueFrom, 'clearing the window left the bound behind').toBeUndefined()
    expect(lastRequest().dueTo).toBeUndefined()
    expect(window.location.search).not.toContain('dueFrom=')
  })

  it('takes a custom start and end, with the end day included', async () => {
    stubBreakpoint(true)
    // An empty field opens its calendar on the month the clock is in, so the clock is pinned to a day
    // in the month these cases pick from; without it they would only pass while that month lasts.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-15T12:00:00Z'))
    const container = await mount()
    await chooseOption(container, t('todo.filter.due'), t(DUE_WORDS.custom))
    await settle()

    await pickDay(container, t('todo.due.from'), '5')
    await settle()
    expect(shownDay(container, t('todo.due.from')), 'the start day the reader picked').toBe('2026-10-05')

    await pickDay(container, t('todo.due.to'), '9')
    await settle()

    expect(lastRequest().dueFrom).toBe('2026-10-05T00:00')
    // The bound is exclusive on the route, so the day the reader picked ends at the next midnight.
    expect(lastRequest().dueTo).toBe('2026-10-10T00:00')
  })

  it('reads a custom window back out of a shared address', async () => {
    stubBreakpoint(true)
    const container = await mount('/todo?dueFrom=2026-10-05T00:00&dueTo=2026-10-10T00:00')

    expect(lastRequest().dueFrom).toBe('2026-10-05T00:00')
    expect(lastRequest().dueTo).toBe('2026-10-10T00:00')
    expect(selectedLabel(container, t('todo.filter.due'))).toBe(t(DUE_WORDS.custom))
    // Each field spells its bound as the inclusive day a reader picked, so the upper one reads the
    // day before the exclusive midnight the route holds.
    expect(shownDay(container, t('todo.due.from'))).toBe('2026-10-05')
    expect(shownDay(container, t('todo.due.to'))).toBe('2026-10-09')
  })

  it('says a filtered listing has no matches instead of calling the list empty', async () => {
    stubBreakpoint(true)
    service.rows = []
    const container = await mount('/todo?list=L1&dueFrom=2026-10-05T00:00&dueTo=2026-10-10T00:00')

    expect(container.textContent).toContain(t('todo.empty.search'))
    expect(container.textContent).not.toContain(t('todo.empty.list'))
  })
})

describe('the finished list’s own two filters', () => {
  /** A finished row, the way the route serialises one. */
  function done(id: string, day: string, listId: string | null = 'L1'): TodoTask {
    return task(id, `Task ${id}`, {
      status: 'done',
      completedAt: Date.parse(`${day}T09:00:00Z`),
      listId,
    })
  }

  it('asks the server for the finished rows of the list the reader picked, and pages them there', async () => {
    stubBreakpoint(true)
    service.rows = [
      ...Array.from({ length: 130 }, (_, index) => done(`l1-${index}`, '2026-10-18')),
      done('l2-1', '2026-10-18', 'L2'),
      done('inbox-1', '2026-10-18', null),
    ]
    const container = await mount('/todo?view=completed')

    expect(selectTrigger(container, t('todo.task.list_label')), 'the finished list has no collection filter').not.toBeNull()
    expect(selectedLabel(container, t('todo.task.list_label'))).toBe(t('todo.filter.all_lists'))

    await chooseOption(container, t('todo.task.list_label'), 'Work')
    await settle()

    expect(lastRequest().view).toBe('completed')
    expect(lastRequest().list, 'the collection filter never left the browser').toBe('L1')
    expect(window.location.search).toContain('view=completed')
    expect(window.location.search).toContain('list=L1')
    expect(useTodos.getState().completedTotal).toBe(130)
    expect(openIds(container).every((id) => id.startsWith('l1-'))).toBe(true)

    const more = container.querySelector<HTMLButtonElement>('button[data-todo-more]')
    expect(more, 'a scoped finished page leaves no way to read the rest').not.toBeNull()
    await act(async () => { more!.click() })
    await settle()

    expect(lastRequest().offset).toBe(100)
    expect(lastRequest().list).toBe('L1')
    expect(useTodos.getState().completed).toHaveLength(130)
  })

  it('spells the inbox as the collection with no row behind it', async () => {
    stubBreakpoint(true)
    service.rows = [done('inbox-1', '2026-10-18', null), done('l1-1', '2026-10-18')]
    const container = await mount('/todo?view=completed')

    await chooseOption(container, t('todo.task.list_label'), t('todo.smart.inbox'))
    await settle()

    expect(lastRequest().view).toBe('completed')
    expect(lastRequest().list).toBe('none')
    expect(openIds(container)).toEqual(['inbox-1'])
  })

  it('asks the server for the completion year as a half-open day window', async () => {
    stubBreakpoint(true)
    service.rows = [
      done('a', '2025-05-01'),
      done('b', '2025-06-01'),
      done('c', '2026-01-01'),
      done('d', '2026-02-01'),
    ]
    const container = await mount('/todo?view=completed&list=L1')
    expect(lastRequest().list).toBe('L1')

    expect(selectTrigger(container, t('todo.view.completed')), 'the finished list has no year filter').not.toBeNull()
    await chooseOption(container, t('todo.view.completed'), '2025')
    await settle()

    // A year is a half-open day window on the day each task was finished: 1 January included, the next
    // 1 January not. It goes out as the route's own parameters, not as a filter over the loaded page.
    expect(lastRequest().view).toBe('completed')
    expect(lastRequest().completedFrom, 'the completion year never left the browser').toBe('2025-01-01')
    expect(lastRequest().completedTo).toBe('2026-01-01')
    expect(window.location.search).toContain('completedFrom=2025-01-01')
    expect(window.location.search).toContain('completedTo=2026-01-01')
    expect(openIds(container).sort()).toEqual(['a', 'b'])
    expect(useTodos.getState().completedTotal).toBe(2)
    // The year the filter excluded is still offered: the page it would have come from is not loaded.
    await act(async () => { selectTrigger(container, t('todo.view.completed'))!.click(); await Promise.resolve() })
    expect([...document.querySelectorAll('[role="menu"] button')].map((node) => (node.textContent ?? '').trim())).toContain('2026')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await Promise.resolve()
    })

    await chooseOption(container, t('todo.view.completed'), t('todo.completed.year_all'))
    await settle()
    expect(lastRequest().completedFrom, 'clearing the year left the bound behind').toBeUndefined()
    expect(lastRequest().completedTo).toBeUndefined()
    expect(openIds(container).sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('reads a completion year back out of a shared address', async () => {
    stubBreakpoint(true)
    service.rows = [done('a', '2025-05-01'), done('c', '2026-01-01')]
    const container = await mount('/todo?view=completed&completedFrom=2025-01-01&completedTo=2026-01-01')

    expect(lastRequest().completedFrom).toBe('2025-01-01')
    expect(lastRequest().completedTo).toBe('2026-01-01')
    expect(selectedLabel(container, t('todo.view.completed'))).toBe('2025')
    expect(openIds(container)).toEqual(['a'])
  })

  it('draws one toolbar for the finished list, without the due window', async () => {
    stubBreakpoint(true)
    service.rows = [done('a', '2026-10-18')]
    const container = await mount('/todo?view=completed')

    const bars = container.querySelectorAll('[data-todo-filters]')
    expect(bars, 'the finished list drew more than one toolbar').toHaveLength(1)
    expect(selectTrigger(container, t('todo.filter.due')), 'the finished list kept a due window').toBeNull()
    expect(selectTrigger(container, t('todo.filter.sort'))).not.toBeNull()
    expect(selectTrigger(container, t('todo.view.completed'))).not.toBeNull()
    expect(selectTrigger(container, t('todo.task.list_label'))).not.toBeNull()
    expect(bars[0]!.querySelectorAll('button[aria-haspopup="menu"]')).toHaveLength(3)
  })

  it('keeps the finished toolbar controls on one wrapping row on a phone', async () => {
    stubBreakpoint(false)
    service.rows = [done('a', '2026-10-18')]
    const container = await mount('/todo?view=completed')

    const bar = container.querySelector('[data-todo-filters]')
    expect(bar, 'the phone has no finished toolbar').not.toBeNull()
    expect(bar!.className).toContain('flex-wrap')
    expect(bar!.querySelectorAll('button[aria-haspopup="menu"]')).toHaveLength(3)
  })

  it('replaces the year menu with the years of the collection the reader switched to', async () => {
    stubBreakpoint(true)
    service.rows = [
      done('l1-row', '2026-10-18', 'L1'),
      done('l2-row', '2024-05-02', 'L2'),
    ]
    const container = await mount('/todo?view=completed')
    const yearMenu = async (): Promise<string[]> => {
      await act(async () => {
        selectTrigger(container, t('todo.view.completed'))!.click()
        await Promise.resolve()
      })
      const labels = [...document.querySelectorAll('[role="menu"] button')].map((node) => (node.textContent ?? '').trim())
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await Promise.resolve()
      })
      return labels
    }

    expect(await yearMenu()).toEqual(expect.arrayContaining([t('todo.completed.year_all'), '2026', '2024']))

    await chooseOption(container, t('todo.task.list_label'), 'Work')
    await settle()
    const workYears = await yearMenu()
    expect(workYears).toContain('2026')
    expect(workYears, 'a year from the collection left behind stayed in the menu').not.toContain('2024')

    await chooseOption(container, t('todo.view.completed'), '2026')
    await settle()
    expect(useTodos.getState().completedFrom).toBe('2026-01-01')
    await chooseOption(container, t('todo.task.list_label'), t('todo.smart.inbox'))
    await settle()
    expect(useTodos.getState().completedFrom, 'the year choice survived the collection switch').toBeNull()
    expect(lastRequest().list).toBe('none')
  })
})
