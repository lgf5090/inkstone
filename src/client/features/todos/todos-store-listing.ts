/** Todo listing parameters, filters and sync matching. */
import { api } from '../../lib/api'
import { localDate, localDayBounds, parseLocalTime } from '@shared/assistant-time'
import { getZonedParts, zonedTimeToUtc } from '@shared/assistant-schedule'
import { parseTodoFilter, type TodoFilterQuery } from '@shared/todos/filter-query'
import { type TodoTask, UPCOMING_DAYS } from '@shared/todos/model'
import { isTaskOpen } from '@shared/todos/status'
import { type TodoView } from './todo-address'
import { daysToRange } from './due-range'
import type { TodosState } from './todos-store-types'
import { PAGE_SIZE, SERVER_VIEWS, readsOwnRows } from './todos-store-view'
export type ListingParams = NonNullable<Parameters<typeof api.todos.list>[0]>

/**
 * The listing the screen states, as the route reads it.
 *
 * Every condition that decides *which* tasks are on screen is here, and nothing else is: the browser
 * groups what comes back and asks for the next page of it, and the database decides what matches.
 *
 * The search box's line is read here too. Its qualifiers become the route's own parameters — the
 * address keeps the line itself — and the words that are not qualifiers become `q`. A list or tag the
 * account does not have is put back among the words rather than sent as an id: the route answers an
 * unknown id with a 404, and a mistyped name should read as "nothing matches", not as a broken screen.
 */
export function listingParams(
  state: Pick<TodosState, 'view' | 'listId' | 'tagId' | 'query' | 'sort' | 'dueFrom' | 'dueTo'
    | 'completedFrom' | 'completedTo' | 'lists' | 'tags'>,
  offset = 0,
): ListingParams {
  const params: ListingParams = { limit: PAGE_SIZE }
  if (readsOwnRows(state.view)) return { ...params, limit: 1 }
  const filter = parseTodoFilter(state.query)
  if (offset > 0) params.offset = offset
  // The order is the reader's when they picked one, and otherwise absent: the route reads the order a
  // view has always had, so the default here is the default there rather than a second answer.
  if (state.sort) params.sort = state.sort
  if (state.view === 'list') {
    // A list shows its finished rows under its open ones, so it asks for both rather than for the open
    // page and a guess about the rest. The inbox is a collection with no row behind it: `none`.
    params.view = 'all'
    params.list = state.listId && state.listId !== 'inbox' ? state.listId : 'none'
    // A list's page also draws its sections, and a section is a child list: asked in the same read, so
    // the page cannot draw a section it has not fetched and then offer to drop a row into it.
    if (params.list !== 'none') params.scope = 'subtree'
  } else if (state.view === 'tag') {
    params.view = 'all'
    if (state.tagId) params.tag = state.tagId
  } else if (state.view === 'completed') {
    // Finished work is one bucket, optionally scoped to one collection and to a completion window. The
    // dropdown is the same `list` parameter the list view uses, because the route already reads a
    // collection there; the window is the route's half-open pair of account-zone days.
    params.view = 'completed'
    if (state.listId) params.list = state.listId === 'inbox' ? 'none' : state.listId
    if (state.completedFrom) params.completedFrom = state.completedFrom
    if (state.completedTo) params.completedTo = state.completedTo
  } else {
    params.view = SERVER_VIEWS[state.view]
  }
  // The line's conditions are applied after the view's, so what the reader just typed wins over the
  // collection the screen was opened on. The due window is the exception: the bar's window and the
  // line's are intersected, so neither statement is thrown away and the rows on screen satisfy both.
  const words = [filter.text]
  if (filter.list) {
    const id = knownId(state.lists, filter.list)
    if (id) params.list = id
    else words.push(`list:${filter.list}`)
  }
  if (filter.tag) {
    const id = knownId(state.tags, filter.tag)
    if (id) params.tag = id
    else words.push(`tag:${filter.tag}`)
  }
  const line = filter.dueFrom || filter.dueTo ? daysToRange(filter.dueFrom ?? '', filter.dueTo ?? '') : null
  const dueFrom = laterBound(state.dueFrom, line?.from ?? null)
  const dueTo = earlierBound(state.dueTo, line?.to ?? null)
  if (dueFrom) params.dueFrom = dueFrom
  if (dueTo) params.dueTo = dueTo
  if (filter.priority) params.priority = filter.priority
  if (filter.starred) params.starred = '1'
  if (filter.status) params.status = filter.status.join(',')
  const text = words.filter(Boolean).join(' ')
  if (text) params.q = text
  return params
}

/** The identity of one listing, independent of which page of it is being read. */
export function listingKey(state: Parameters<typeof listingParams>[0]): string {
  return JSON.stringify({ view: state.view, params: listingParams(state) })
}

/** The id a list or tag name from the line points at, or null when the account has no such row. */
export function knownId(rows: readonly { id: string; name: string }[], value: string): string | null {
  const wanted = value.trim().toLowerCase()
  return rows.find((row) => row.id === value || row.name.trim().toLowerCase() === wanted)?.id ?? null
}

/** The later of two local wall-clock bounds; they are `YYYY-MM-DDTHH:MM`, so strings compare as time. */
export function laterBound(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}

/** The earlier of two local wall-clock bounds. */
export function earlierBound(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a < b ? a : b
}

/** The end of the coming week in the account zone, matching the route's calendar-day window. */
export function upcomingBoundary(dayEnd: number, timeZone: string): number {
  const parts = getZonedParts(new Date(dayEnd), timeZone)
  const target = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + UPCOMING_DAYS))
  return zonedTimeToUtc(
    target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate(), 0, 0, timeZone,
  ).getTime()
}

/** Whether a row satisfies the server-side view clause of the current listing. */
export function matchesTaskView(task: TodoTask, state: TodosState, view: string | undefined): boolean {
  switch (view) {
    case 'open':
      return isTaskOpen(task.status)
    case 'today': {
      if (!isTaskOpen(task.status)) return false
      const dayEnd = state.dayEnd || localDayBounds(state.timezone).end
      const today = localDate(new Date(dayEnd - 1), state.timezone)
      return (task.dueAt !== null && task.dueAt < dayEnd)
        || (task.dueAt === null && task.status === 'in_progress')
        || task.plannedFor === today
    }
    case 'upcoming': {
      if (!isTaskOpen(task.status) || task.dueAt === null) return false
      const dayEnd = state.dayEnd || localDayBounds(state.timezone).end
      return task.dueAt >= dayEnd && task.dueAt < upcomingBoundary(dayEnd, state.timezone)
    }
    case 'starred':
      return isTaskOpen(task.status) && task.starred
    case 'completed':
      return !isTaskOpen(task.status)
    default:
      return true
  }
}

/**
 * Whether a server row belongs to the listing currently on screen.
 *
 * This is the client-side gate for sync rows, not a second listing implementation: the route still
 * chooses and orders every page. It reuses the exact parameters sent to that route so a delta from
 * another list, tag, search or date window cannot be pasted into a page that never asked for it.
 */
export function matchesListingParams(task: TodoTask, state: TodosState, params: ListingParams): boolean {
  if (readsOwnRows(state.view) || task.deletedAt != null || task.archivedAt != null) return false
  if (!matchesTaskView(task, state, params.view)) return false
  if (params.status && !params.status.split(',').includes(task.status)) return false
  if (params.list === 'none') {
    if (task.listId !== null) return false
  } else if (params.list) {
    const inSubtree = params.scope === 'subtree' && state.lists.some((list) =>
      list.parentId === params.list && list.id === task.listId)
    if (task.listId !== params.list && !inSubtree) return false
  }
  if (params.tag && !task.tags.some((tag) => tag.id === params.tag)) return false
  if (params.priority && task.priority !== params.priority) return false
  if (params.starred === '1' && !task.starred) return false
  if (params.dueFrom || params.dueTo) {
    if (task.dueAt === null) return false
    const from = params.dueFrom ? parseLocalTime(params.dueFrom, state.timezone) : null
    const to = params.dueTo ? parseLocalTime(params.dueTo, state.timezone) : null
    if (params.dueFrom && from === null) return false
    if (params.dueTo && to === null) return false
    if (from !== null && task.dueAt < from) return false
    if (to !== null && task.dueAt >= to) return false
  }
  if (params.completedFrom || params.completedTo) {
    if (task.completedAt === null) return false
    const day = localDate(task.completedAt, state.timezone)
    if (params.completedFrom && day < params.completedFrom) return false
    if (params.completedTo && day >= params.completedTo) return false
  }
  if (params.q) {
    const wanted = params.q.toLowerCase()
    const searchable = [task.title, task.description, ...task.tags.map((tag) => tag.name)]
    if (!searchable.some((value) => value.toLowerCase().includes(wanted))) return false
  }
  return true
}

/**
 * Whether a row belongs on the listing currently on screen.
 *
 * The same gate stream deltas pass, reused by the store's own writes so a created task, the next
 * occurrence of a repeating one, or a row that was just edited joins the page only when it satisfies
 * the listing's own parameters. The completed view holds finished rows only, a view that reads its own
 * rows holds none of the listing's, and a client-only `-tag:` exclusion hides its rows from the page too.
 */
export function belongsToCurrentListing(task: TodoTask, state: TodosState): boolean {
  if (readsOwnRows(state.view)) return false
  const params = listingParams(state)
  if (!matchesListingParams(task, state, params)) return false
  return withoutExcludedTags([task], parseTodoFilter(state.query).excludedTags).length > 0
}

/**
 * Whether the line names a list or tag that only a directory read can turn into an id.
 *
 * Asked once per store, not once per keystroke: after the first read the listing keeps the directory
 * current, and a name that still matches nothing is put back into the search words instead.
 */
export function needsDirectory(state: Pick<TodosState, 'view' | 'query' | 'directoryKnown'>): boolean {
  if (state.directoryKnown || readsOwnRows(state.view)) return false
  const filter: TodoFilterQuery = parseTodoFilter(state.query)
  return filter.list !== null || filter.tag !== null
}

/**
 * Hide the rows a `-tag:` line excluded.
 *
 * The route has no negative tag filter, so this is the one condition the browser applies itself, and
 * it reaches only the page it was given: `total` and the rows still on the server are not narrowed.
 * The page offset is counted in server rows (`fetched`), so a hidden row never makes the next page
 * skip one; a page can simply arrive with fewer visible rows than its limit.
 */
export function withoutExcludedTags(tasks: readonly TodoTask[], excluded: readonly string[]): TodoTask[] {
  const keys = new Set(excluded.map((name) => name.trim().toLowerCase()).filter(Boolean))
  if (!keys.size) return [...tasks]
  return tasks.filter((task) =>
    !task.tags.some((tag) => keys.has(tag.name.trim().toLowerCase()) || keys.has(tag.id.toLowerCase())))
}

/** The completed view pages through its own bucket, because its rows are a different question. */
export function isCompletedPage(view: TodoView): boolean {
  return view === 'completed'
}

/** The part of the screen a page footer reads: which bucket is on show, and how much of it was read. */
export interface TodoPageInfo {
  view: TodoView
  tasks: TodoTask[]
  completed: TodoTask[]
  total: number
  completedTotal: number
  /** Server rows read for this listing, hidden ones included — the offset the next page starts at. */
  fetched: number
}

/** How many rows the filter on screen still has behind the rows the server already sent. */
export function remainingCount(state: TodoPageInfo): number {
  return Math.max(0, isCompletedPage(state.view)
    ? state.completedTotal - state.fetched
    : state.total - state.fetched)
}
