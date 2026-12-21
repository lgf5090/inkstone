/** Todo view selection, quick-add drafts and listing configuration. */
import { parseQuickAdd } from '@shared/todos/quick-parse'
import { type TaskList } from '@shared/todos/model'
import { readTodoAddress, type TodoView, type TodoViewSelection } from './todo-address'
import type { TaskDraft, TodosState } from './todos-store-types'
import { listNamed } from './todos-store-presentation'
/**
 * One quick-add line as the draft a panel opens on.
 *
 * The parser decides what the words meant; this only decides which of them the account can honour.
 * A list is used only when its name is one the account already has, and a line typed under a card
 * keeps that card's list when it names nothing new. Only fields the line actually carried are set,
 * so a draft is a diff against the form's own defaults rather than a second set of them.
 */
export function quickAddDraft(
  input: string,
  now: number,
  timezone: string,
  lists: readonly TaskList[],
  baseListId: string | null = null,
): TaskDraft | null {
  const text = input.trim()
  if (!text) return null
  const parsed = parseQuickAdd(text, now, timezone)
  const named = parsed.listName ? listNamed(lists, parsed.listName) : null
  const listId = named?.id ?? baseListId
  return {
    title: parsed.title,
    ...(listId !== null ? { listId } : {}),
    ...(parsed.dueAt !== null ? { dueAt: parsed.dueAt } : {}),
    ...(parsed.remindAt !== null ? { remindAt: parsed.remindAt } : {}),
    ...(parsed.priority ? { priority: parsed.priority } : {}),
    ...(parsed.tags.length ? { tags: parsed.tags } : {}),
    ...(parsed.repeat ? { repeat: parsed.repeat } : {}),
    ...(parsed.timeEstimateMs !== null ? { timeEstimate: parsed.timeEstimateMs } : {}),
    ...(parsed.timeLoggedMs !== null ? { timeLoggedMs: parsed.timeLoggedMs } : {}),
  }
}

/** The view part of the state, which is the part the query string carries. */
export function viewSelection(
  state: Pick<TodosState, 'view' | 'listId' | 'tagId' | 'query' | 'sort' | 'dueFrom' | 'dueTo'
    | 'completedFrom' | 'completedTo' | 'statsFrom' | 'statsTo' | 'statsBucket'
    | 'timelineFrom' | 'timelineTo' | 'timelineScale'>,
): TodoViewSelection {
  return {
    view: state.view,
    listId: state.listId,
    tagId: state.tagId,
    query: state.query,
    sort: state.sort,
    dueFrom: state.dueFrom,
    dueTo: state.dueTo,
    completedFrom: state.completedFrom,
    completedTo: state.completedTo,
    statsFrom: state.statsFrom,
    statsTo: state.statsTo,
    statsBucket: state.statsBucket,
    timelineFrom: state.timelineFrom,
    timelineTo: state.timelineTo,
    timelineScale: state.timelineScale,
  }
}

/** The screen the address bar names when the store is first asked for one — a reload opens where it left off. */
export const initialAddress = readTodoAddress()

/** How many rows one page of a list carries, in every view that pages. */
export const PAGE_SIZE = 100

/**
 * How long the store waits after the last keystroke before asking for a search.
 *
 * A search box is typed into one character at a time, and each character would otherwise be a query. A
 * quarter of a second is shorter than the pause a reader makes between words and longer than a round trip,
 * so the answer lands while the next keystroke is still on its way.
 */
export const SEARCH_DEBOUNCE_MS = 250

/**
 * The server-side view each aggregate screen reads. A list or a tag names its own collection instead.
 *
 * The plan screen reads the whole open set because that is the set its five headings divide: scoped
 * to today's shelf, its upcoming, later and no-date groups are empty by construction rather than by
 * the reader having none of that work.
 */
export const SERVER_VIEWS: Record<'board' | 'today' | 'plan' | 'upcoming' | 'starred' | 'matrix', string> = {
  board: 'open',
  today: 'today',
  plan: 'open',
  upcoming: 'upcoming',
  starred: 'starred',
  matrix: 'open',
}

/**
 * The screens that read their own rows.
 *
 * The statistics, the calendar, the end-of-day pass and the habits screen get their content from
 * somewhere other than the plate's listing, so three things follow at once: the frame does not fetch a
 * page of tasks for them, it does not resolve a `#tag`/`@list` name they cannot have typed, and it does
 * not draw the filter bar beside rows nobody is showing. One predicate, because the three followings are
 * one fact.
 */
export function readsOwnRows(view: TodoView): view is 'stats' | 'calendar' | 'timeline' | 'finish-day' | 'counters' {
  return view === 'stats' || view === 'calendar' || view === 'timeline' || view === 'finish-day' || view === 'counters'
}

/**
 * How many candidate rows the today screen's picker asks for.
 *
 * Eight is about what fits under the field without turning a picker into a second listing; a reader
 * who does not see the task narrows the words rather than scrolling.
 */
export const PICKER_LIMIT = 8
