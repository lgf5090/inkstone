/** Shared types and draft interfaces for the todo store. */
import { type TaskListEntry } from '../../lib/api'
import type { SavedTodoFilter } from '@shared/types'
import { type RemindOffset, type TaskBatchOp, type TaskBatchResult, type TaskCounts, type TaskList, type TaskSort, type TaskStatsBucket, type TaskStep, type TaskTag, type TodoStats, type TodoTask } from '@shared/todos/model'
import { type TodoTimelineScale, type TodoView } from './todo-address'
/** One step back: what the toast calls it, and the inverse writes that take it. */
export interface TodoUndoEntry {
  label: string
  undo: () => Promise<void>
}

/** What the editor is open on: an existing task, or a draft for a new one. */
export interface TaskDraft {
  id?: string
  title?: string
  description?: string
  listId?: string | null
  /** The task's own icon — `lucide:<Name>` or a single emoji — or null to wear the list's. */
  icon?: string | null
  /** The task's own colour from the shared palette, or null to wear the list's. */
  color?: string | null
  /** An instant, or a local `YYYY-MM-DD[THH:MM]` the server reads in the reader's timezone. */
  dueAt?: number | string | null
  /** Whether the due date is a whole calendar day. */
  dueAllDay?: boolean
  /** The account-zone day for an all-day due date. */
  dueOn?: string | null
  /** When the work starts, in either of the two shapes `dueAt` takes. */
  startAt?: number | string | null
  priority?: TodoTask['priority']
  starred?: boolean
  tags?: string[]
  /** The task this one sits under, or null for the top. A place in a tree, not a kind of row. */
  parentId?: string | null
  /**
   * The ids of the tasks this one waits on, replacing whatever it waited on before.
   *
   * The set is sent whole because an empty list is the answer "nothing waits" rather than an absence,
   * and the row at the other end of every edge is restated by the server on the partner's own copy.
   */
  dependsOn?: string[]
  repeat?: TodoTask['repeat']
  /** The task's pending reminders as absolute instants; what the task endpoints accept. */
  reminders?: number[]
  /** One reminder from a quick-add line, as the instant the parser computed. */
  remindAt?: number | null
  /** The quick-add offset; the API client converts it to `reminders` at the network boundary. */
  remind?: RemindOffset
  conversationId?: string | null
  noteId?: string | null
  steps?: string[]
  /**
   * What the reader plans the task to take, in milliseconds, or null for no plan.
   *
   * The wire name the task routes read, kept as it goes over the network so a draft is one shape on the
   * way in and on the way out. A quick-add line that wrote `2h` lands here; the spent half of `5m/2h`
   * does not, because that is a ledger entry rather than a property of the row.
   */
  timeEstimate?: number | null
  /**
   * Hours the line says have already gone, filed as a span ending at the press.
   *
   * The `5m` half of `5m/1h`. It is a fact about time rather than a column on the row, so it never
   * reaches the create body: `createTask` writes it through the ledger's back-fill door instead.
   */
  timeLoggedMs?: number
}

export interface TodosState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  tasks: TodoTask[]
  /** How many tasks the filter on screen matches, whether or not this page holds all of them. */
  total: number
  /**
   * How many rows of the current listing the server has sent, hidden ones included.
   *
   * This is the offset the next page is asked from. It is not `tasks.length`: a `-tag:` line hides
   * rows after they arrive, and asking for the count of visible rows would fetch the hidden ones
   * again on the next page.
   */
  fetched: number
  completed: TodoTask[]
  /** The same count for the finished page, which is the rows the completed view pages through. */
  completedTotal: number
  /**
   * The account-wide (or collection-scoped) years finished work was filed in, newest first.
   *
   * Kept beside the finished rows rather than derived from them: one page holds only the newest rows,
   * so the year menu would be missing every earlier year until the reader loaded their way back to it.
   */
  completedYears: string[]
  loadingMore: boolean
  lists: TaskListEntry[]
  /** The put-away lists, read only when the archive shelf is opened. */
  archivedLists: TaskListEntry[]
  tags: TaskTag[]
  /**
   * Whether the lists and tags have been read at least once.
   *
   * A `list:` or `tag:` line names its collection by name, and only the directory can turn that into
   * the id the route reads. A cold load therefore reads the directory first; after that first read
   * the listing's own parallel reads keep it current, and a name that still matches nothing is treated
   * as a word rather than causing a second directory read on every keystroke.
   */
  directoryKnown: boolean
  counts: TaskCounts | null
  /**
   * Whether the sidebar's numbers are known to be behind.
   *
   * They are the server's aggregate, refreshed after every write the reader lands. When one of those
   * refreshes fails the old numbers stay on screen — which is the right call over blanking them — but a
   * count that is quietly wrong is worse than one that says it may be. The nav marks itself when this is
   * true and clears on any read that answers, so the doubt does not outlive the last failed attempt.
   */
  countsStale: boolean
  /**
   * Which parents the reader has folded up, by task id.
   *
   * Listing state rather than row state: a fold changes what is drawn, not what the task is, and nothing
   * about it travels to another device or to the server. It survives a view switch because a reader who
   * folded a section to find one thing does not want it unfolded by the act of looking elsewhere, and it
   * is empty on a reload because a fold is not a fact worth keeping.
   */
  collapsedTasks: string[]
  dayEnd: number
  timezone: string

  view: TodoView
  listId: string | null
  tagId: string | null
  /**
   * The filter line as typed. The address keeps it verbatim and `listingParams` reads it into the
   * route's own parameters, so `list:Work` narrows the listing rather than being searched for.
   */
  query: string
  /** The order the reader picked; null leaves it to the server, which decides it per view. */
  sort: TaskSort | null
  /** Due bounds in local wall time, as `todo-address.ts` carries them. Both null is "any due date". */
  dueFrom: string | null
  dueTo: string | null
  /** The completion window of the finished view, as account-zone days; the upper bound is exclusive. */
  completedFrom: string | null
  completedTo: string | null

  /** The statistics screen's last answer, and the range the address currently names. */
  stats: TodoStats | null
  statsStatus: 'idle' | 'loading' | 'ready' | 'error'
  statsError: string | null
  statsFrom: string | null
  statsTo: string | null
  statsBucket: TaskStatsBucket | null

  /** The timeline's half-open day window and scale; null asks for the current week. */
  timelineFrom: string | null
  timelineTo: string | null
  timelineScale: TodoTimelineScale | null

  selectedId: string | null
  /**
   * The rows picked for a batch write.
   *
   * Separate from `selectedId`, which is the one task the editor is open on: a reader can be editing
   * one task and have a selection of others, and a selection must not change what the panel shows.
   * An empty set is not selection mode.
   */
  selectedIds: Set<string>
  editorOpen: boolean
  draft: TaskDraft | null
  saving: boolean
  /** The single step the toast is offering, if any. A new write replaces it rather than queuing. */
  undo: TodoUndoEntry | null
  /**
   * The list editor's own open state, mirroring the task editor's: the sidebar's "+" opens it from
   * any screen, so the state cannot live inside the one view that also happens to render it.
   */
  listEditor: { open: boolean; list: TaskList | null }

  load: () => Promise<void>
  loadMore: () => Promise<void>
  refreshCounts: () => Promise<void>
  /** Take the offered step back; a no-op when nothing is offered or the toast has gone. */
  undoLast: () => Promise<void>

  setView: (view: TodoView, target?: { listId?: string; tagId?: string }) => void
  setQuery: (query: string) => void
  /**
   * Open a saved filter line as its own screen: the board, narrowed by the line.
   *
   * The saved line is the whole question, so the screen it was opened from — a list, a tag, a due
   * window — is left behind rather than stacked under it: two filters that happened to be on screen at
   * once is not a saved filter, and a reader who opens one twice must land in the same place.
   */
  applySavedFilter: (filter: SavedTodoFilter) => void
  /** The order the listing is read in; the address carries it and the server applies it. */
  setSort: (sort: TaskSort | null) => void
  /** A due window in local wall time; both bounds null is the range cleared back to "any date". */
  setDueRange: (range: { from: string | null; to: string | null }) => void
  /** The finished view's completion window, as account-zone days; `from` is included, `to` is not. */
  setCompletedRange: (range: { from: string | null; to: string | null }) => void
  /** Read the statistics for the range the store and the address now name. */
  loadStats: () => Promise<void>
  /** Move the statistics to another range, writing the move into the address and asking again. */
  setStatsRange: (range: { from: string; to: string; bucket: TaskStatsBucket }) => void
  /** Move the timeline to another half-open day window, keeping the move in the address. */
  setTimelineRange: (range: { from: string; to: string; scale: TodoTimelineScale }) => void
  /** Put the store where the address bar says the screen is — what a back button asks of it. */
  syncFromAddress: () => void
  select: (id: string | null) => void
  /** Add or remove one row from the batch selection; selection mode is "at least one row". */
  toggleSelected: (id: string) => void
  /** Leave selection mode; the bar disappears with the last row. */
  clearSelection: () => void
  openEditor: (draft: TaskDraft) => void
  closeEditor: () => void
  openTask: (id: string) => Promise<void>
  /** Open the list editor on a new list, or on `list` to edit it; callable from any screen. */
  openListEditor: (list?: TaskList | null) => void
  closeListEditor: () => void

  createTask: (input: TaskDraft) => Promise<TodoTask | null>
  /**
   * Save a patch, naming the revision the row was read at.
   *
   * `rev` is optional so an undo or a caller holding only an id can still write; when it is left out the
   * store sends the revision of the row on screen. A 409 is not a failure line: it opens the conflict
   * choice below.
   */
  updateTask: (id: string, patch: Record<string, unknown>, rev?: number) => Promise<TodoTask | null>
  toggleTask: (task: TodoTask) => Promise<void>
  /** Fold or unfold one parent's children on the listings. Writes nothing. */
  toggleTaskCollapsed: (id: string) => void
  removeTask: (id: string) => Promise<boolean>
  /** Put a trashed task back by id and re-read the listing; answers whether the server took it. */
  restoreTask: (id: string) => Promise<boolean>
  /**
   * Apply one change to every selected row and re-read the listing.
   *
   * Answers with the server's own done/failed split so a caller can say what happened to each half; a
   * partial answer is surfaced rather than hidden. A delete offers one undo that restores every id it
   * removed, because the rail holds one step and a batch is one step.
   */
  batchTasks: (op: TaskBatchOp, value?: string | string[] | null) => Promise<TaskBatchResult | null>
  /**
   * Report a write the reader can take back, on the same single-slot rail every other undo shares.
   *
   * A surface that owns its own reads (the end-of-day pass) still has to put its step back on the toast
   * rail, and the rail holds exactly one step with one window. Re-implementing that per screen is how
   * two toasts start offering to undo the same write.
   */
  reportUndo: (label: string, undo: () => Promise<void>) => void
  /** Pick a task into an account-zone day, or clear the pick with `null`; re-reads the listing after. */
  planTask: (id: string, date: string | null) => Promise<TodoTask | null>
  /** Append one reminder `minutes` from now; the task's existing reminders stay. */
  /** Any whole number of minutes the route accepts; the four presets are a menu, not the range. */
  snoozeTask: (id: string, minutes: number) => Promise<TodoTask | null>
  /**
   * Start the account's one running interval on this task, and move the row to `in_progress` with it.
   *
   * One gesture, because "am I working on this" has to have one answer: an interval running under a row
   * that still says `todo` is the second truth the card rule forbids. The status is written first and
   * through the row's own guard, and nothing here writes `done` — finishing stays `completeTask`'s path.
   */
  startTimer: (task: TodoTask) => Promise<void>
  /** Close this task's running interval. The row keeps whatever status it had: stopping is not finishing. */
  stopTimer: (id: string) => Promise<void>
  /**
   * File one finished focus phase. Best effort in the sense that a failed record never blocks the
   * overlay, but the failure is reported rather than swallowed.
   */
  recordFocusRun: (run: {
    taskId: string | null
    kind: 'work' | 'short_break' | 'long_break'
    startedAt: number
    endedAt: number
    plannedMs: number
    actualMs: number
    completed: boolean
  }) => Promise<void>
  /** Open tasks matching a title search, for the today screen's picker. Errors are reported, not thrown. */
  searchTasks: (query: string) => Promise<TodoTask[]>

  createList: (input: { name: string; icon?: string | null; color?: string | null }) => Promise<TaskListEntry | null>
  /**
   * Save one field set of a list.
   *
   * `position` is the slot the organizer page wrote the list into: the route forwards it and the
   * worker stores it whole, so a reorder is a plain write with no revision to name.
   */
  updateList: (id: string, patch: { name?: string; icon?: string | null; color?: string | null; position?: number; archived?: boolean; parentId?: string | null }) => Promise<TaskListEntry | null>
  removeList: (id: string) => Promise<void>
  /** Read the archive shelf; called when the reader opens it, not on every page load. */
  loadArchivedLists: () => Promise<void>

  createTag: (input: { name: string; color?: string | null }) => Promise<TaskTag | null>
  updateTag: (id: string, patch: { name?: string; color?: string | null }) => Promise<TaskTag | null>
  removeTag: (id: string) => Promise<void>

  reloadSteps: (taskId: string) => Promise<void>
  addStep: (taskId: string, text: string) => Promise<TaskStep | null>
  updateStep: (taskId: string, stepId: string, patch: { text?: string; done?: boolean }) => Promise<void>
  removeStep: (taskId: string, stepId: string) => Promise<void>
}
