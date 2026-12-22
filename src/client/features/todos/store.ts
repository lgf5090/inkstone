/**
 * The to-do app's state, and the only place it is written.
 *
 * Three rules shape it. Which tasks belong on screen is a question for the server and not for the
 * browser: the view, the list, the tag, the search text and the offset go out as query parameters, and the
 * store keeps one page of the answer plus the count of what the same filter matches — a page cannot be
 * filtered into news about the rows it never received. A write replaces the row with what the server
 * returned rather than patching a guess, so a repeat that rolled forward or a due date the server re-read
 * shows up as it actually is. And the counts are re-read after a write instead of being adjusted by hand:
 * they are a timezone-aware aggregate, and a second implementation in the browser is a second answer
 * waiting to be wrong.
 *
 * A fourth governs the view: which view is up, what it is filtered to, what is being searched for and
 * which task the panel is open on are the address bar's, not the store's private business. The store
 * reads the address when it is created, writes it back through `todo-address.ts` when the reader moves,
 * and follows it when the browser moves on its own — so a reload, a back button and an address pasted
 * into a chat all say the same thing about the screen they name.
 */
import { create } from 'zustand'
import { subscribeToAddress } from '../../lib/app-history'
import type { TodosState } from './todos-store-types'
import { bindTodosStore } from './todos-store-ref'
import { initialAddress } from './todos-store-support'
import { createTodoLoadingActions } from './todos-store-actions-loading'
import { createTodoViewActions } from './todos-store-actions-view'
import { createTodoSelectionActions } from './todos-store-actions-selection'
import { createTodoTaskCrudActions } from './todos-store-actions-task-crud'
import { createTodoTaskScheduleActions } from './todos-store-actions-task-schedule'
import { createTodoMetadataActions } from './todos-store-actions-metadata'
import { createTodoStepActions } from './todos-store-actions-steps'
export * from './todos-store-types'
export * from './todos-store-support'
export type { TodoTimelineScale, TodoView } from './todo-address'

export const useTodos = create<TodosState>((set, get) => ({
  status: 'idle',
  error: null,
  tasks: [],
  total: 0,
  fetched: 0,
  completed: [],
  completedTotal: 0,
  completedYears: [],
  loadingMore: false,
  lists: [],
  archivedLists: [],
  tags: [],
  directoryKnown: false,
  counts: null,
  countsStale: false,
  collapsedTasks: [],
  dayEnd: 0,
  timezone: 'UTC',
  view: initialAddress.view,
  listId: initialAddress.listId,
  tagId: initialAddress.tagId,
  query: initialAddress.query,
  sort: initialAddress.sort,
  dueFrom: initialAddress.dueFrom,
  dueTo: initialAddress.dueTo,
  completedFrom: initialAddress.completedFrom ?? null,
  completedTo: initialAddress.completedTo ?? null,
  stats: null,
  statsStatus: 'idle',
  statsError: null,
  statsFrom: initialAddress.statsFrom ?? null,
  statsTo: initialAddress.statsTo ?? null,
  statsBucket: initialAddress.statsBucket ?? null,
  timelineFrom: initialAddress.timelineFrom ?? null,
  timelineTo: initialAddress.timelineTo ?? null,
  timelineScale: initialAddress.timelineScale ?? null,
  selectedId: null,
  selectedIds: new Set<string>(),
  editorOpen: false,
  draft: null,
  saving: false,
  undo: null,
  listEditor: { open: false, list: null },
  ...createTodoLoadingActions(set, get),
  ...createTodoViewActions(set, get),
  ...createTodoSelectionActions(set, get),
  ...createTodoTaskCrudActions(set, get),
  ...createTodoTaskScheduleActions(set, get),
  ...createTodoMetadataActions(set, get),
  ...createTodoStepActions(set, get),
}))

bindTodosStore(useTodos)

/**
 * Follow the address bar when the browser moves it.
 *
 * `popstate` is the back button, a forward, and a history entry the reader picked out of the bar's own
 * list — the moves the app was not asked for. A store that kept its own answer would leave the screen and
 * the address describing two different places, which is the failure this state was moved out of memory to
 * stop. The writers above announce their own changes through the same listener set, so the sync they
 * trigger is a comparison that finds nothing to do.
 *
 * The guard is for a build without a window: nothing here renders in one today, and an import that threw
 * on `addEventListener` would take the chat's task chips down with it, since they reach this store too.
 */
if (typeof window !== 'undefined') {
  subscribeToAddress(() => { useTodos.getState().syncFromAddress() })
}
