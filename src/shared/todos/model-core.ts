/** Core task entities, limits, batch results and task display helpers. */
import type { Task, TaskStatus } from '../assistant'
import { isTaskDone, isTaskOpen } from './status'
import { ORGANIZER_COLORS, organizerColorOrNull } from '../organizer-colors'
import type { RepeatRule } from './model-repeat'
import type { TodoTimeEntry } from './model-time'
export const MIN_TODO_TIMESTAMP_MS = 0

export const MAX_TODO_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999)

export function isTodoTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
    && value >= MIN_TODO_TIMESTAMP_MS && value <= MAX_TODO_TIMESTAMP_MS
}

/** The views the server can answer in one query. */
export const TASK_VIEWS = ['inbox', 'today', 'upcoming', 'overdue', 'open', 'completed', 'starred', 'all'] as const

export type TaskView = (typeof TASK_VIEWS)[number]

/**
 * How far ahead "upcoming" reaches.
 *
 * A week is what a reader can still plan around; anything further is a list they will look at when
 * it gets closer, and putting it in the same view makes that view unusable.
 */
export const UPCOMING_DAYS = 7

/**
 * The orders a listing can be asked to answer in.
 *
 * A named key rather than a column, because the caller is choosing a reading order and not a SQL
 * expression: the store decides what each key means, including the tiebreaker that keeps two pages
 * of the same query from disagreeing about rows that share a value.
 */
export const TASK_SORTS = ['due', 'priority', 'created', 'completed'] as const

export type TaskSort = (typeof TASK_SORTS)[number]

export const MAX_LIST_NAME_CHARS = 60

export const MAX_TAG_NAME_CHARS = 40

export const MAX_TAGS_PER_TASK = 8

export const MAX_STEPS_PER_TASK = 50

export const MAX_STEP_TEXT_CHARS = 200

/** The longest task note a person may write through the to-do app's own HTTP form. */
export const MAX_TASK_DESCRIPTION_CHARS = 10_000

/**
 * The longest task icon a person may store.
 *
 * Sized for a lucide name — `lucide:Briefcase` and friends — the way the list route already judges
 * one, rather than for the eight units an emoji needs: a name truncated to eight is a name no picker
 * can ever produce again, and a task that cannot show the face its reader chose is worse than one
 * that refused it.
 */
export const MAX_TASK_ICON_CHARS = 40

/** The longest substring a task listing searches for; the HTTP `q` and both task tool surfaces share it. */
export const MAX_TASK_QUERY_CHARS = 200

/** The most a single listing answers with; a page smaller than this is what a caller normally asks for. */
export const MAX_TASKS_PER_QUERY = 500

/**
 * The shape `GET /api/todos/export?format=json` answers with.
 *
 * Declared here rather than in the worker because both sides read it: the route builds it, the app hands
 * it to a file and a reader who restores one needs the `truncated` mark to survive the trip — a document
 * that walks only part of an account is a partial answer, and saying so is the difference between a
 * backup and a false sense of one.
 */
export interface TodoExportDocument {
  format: 'inkstone-todos'
  version: 1
  exportedAt: number
  timezone: string
  /** How many rows the walk took in, which is the ceiling when {@link truncated} says the walk stopped. */
  total: number
  truncated: boolean
  tasks: TodoTask[]
}

/** A completed list is history: the newest page is enough to answer "what did I finish". */
export const COMPLETED_PAGE_SIZE = 200

/** One page of the trash: a holding area, not a shelf, so its pages are smaller than the listing's. */
export const TRASH_PAGE_SIZE = 50

/**
 * One page of the shelf, which has the same job: a management screen a reader opens to find one thing,
 * not a list to work in. Its own name rather than `TRASH_PAGE_SIZE` because the two windows answer for
 * different pages — a retention sweep can change how long the trash holds rows, and nothing about that
 * has anything to say about the shelf.
 */
export const SHELF_PAGE_SIZE = 50

/**
 * How long a deleted task stays restorable.
 *
 * Thirty days is long enough to notice a mistake a week later and short enough that the trash does not
 * become a second task list. The retention sweep is the only place that acts on it, but the number is
 * kept here rather than beside that sweep because the surfaces that promise the window — the trash
 * page and its copy — have to name the same one: a screen that advertises longer than the sweep keeps
 * promises a restore that will not come.
 */
export const TODO_TRASH_RETENTION_DAYS = 30

/**
 * The most tasks one batch may name.
 *
 * A batch is a gesture over a selection a person made on screen. Fifty rows is what one request can
 * finish inside the per-invocation D1 budget even when every row is a repeating task carrying steps,
 * tags and a reminder; a larger selection is split into several requests by the client, and a script
 * can send two batches.
 */
export const MAX_BATCH_TASKS = 50

/**
 * The changes a batch request can make. One operation for the whole batch, so a mixed request has no
 * order to guess.
 *
 * `due` is the page-level "move every overdue row to today" gesture, pressed from the overdue banner;
 * the selection bar at the foot of the list offers the other six — complete, delete, move, priority,
 * star and tag. `value` on a due batch is the day to land on — absent means the end of the reader's
 * own today — and the write touches `due_at` alone, never `planned_for`.
 *
 * `archive` is the shelf the day's closing gesture puts rows on, and `value` on it is a boolean: true
 * files the row, false takes it back — which is what lets the selection bar's undo mean something.
 */
export const TASK_BATCH_OPS = ['complete', 'delete', 'move', 'priority', 'star', 'tag', 'due', 'archive'] as const

export type TaskBatchRequestOp = (typeof TASK_BATCH_OPS)[number]

/** The operations the selection bar offers; `due` is the banner's own gesture. */
export type TaskBatchOp = Exclude<TaskBatchRequestOp, 'due'>

export function isTaskBatchRequestOp(value: unknown): value is TaskBatchRequestOp {
  return typeof value === 'string' && (TASK_BATCH_OPS as readonly string[]).includes(value)
}

/** One task a batch could not change, and the reason it was left as it was. */
export interface TaskBatchFailure {
  id: string
  reason: string
}

/**
 * One task a batch did change.
 *
 * An object rather than a bare id because a completion is not only a status: a repeating row files
 * its next occurrence, and the caller that pressed the batch bar has to be told what that new row is
 * — the same thing the single-task PATCH answers with. Every operation shares the shape, so a `move`
 * or a `delete` answers `next` as null rather than as a field that only exists for one operation and
 * would make the caller guess which one it had sent.
 */
export interface TaskBatchDone {
  id: string
  /** The occurrence a completed repeating task filed, or null — which is also every other operation. */
  next: TodoTask | null
}

/**
 * What a batch answers with.
 *
 * Both lists are always present, because a batch is allowed to be partly true: the rows that changed
 * are named, the rows that did not are named with their reason, and the status stays 200 either way —
 * one account's bad id is not a server failure of the other ninety-nine. An id that names no task of
 * this account is `not found`, exactly as the single-task routes answer it, so a refusal never tells
 * the caller whether an id exists somewhere else.
 */
export interface TaskBatchResult {
  done: TaskBatchDone[]
  failed: TaskBatchFailure[]
}

export interface TaskList {
  id: string
  name: string
  /** A lucide icon name or one emoji, stored as the reader picked it. */
  icon: string | null
  color: string | null
  position: number
  createdAt: number
  updatedAt: number
  openCount: number
  doneCount: number
}

export interface TaskTag {
  id: string
  name: string
  color: string | null
  createdAt: number
  updatedAt: number
  openCount: number
}

export interface TaskStep {
  id: string
  taskId: string
  text: string
  done: boolean
  position: number
  createdAt: number
}

/**
 * One end of a dependency, as the row that names it carries it: enough to read aloud, and enough to say
 * whether the wait is over.
 *
 * The status travels because "waiting on the report" and "waiting on the report (already done)" are
 * different facts for the reader, and re-reading the task table to work out which one it is would be a
 * second answer to a question the link already knows.
 */
export interface TaskRef {
  id: string
  title: string
  status: TaskStatus
}

/** Whether this row is still owed something else before it can be considered finished. */
export function taskIsBlocked(task: Pick<TodoTask, 'dependsOn'>): boolean {
  return task.dependsOn.some((entry) => !isTaskDone(entry.status))
}

/** One row of a task's history, as the panel reads it back. */
export interface TaskEvent {
  id: string
  kind: 'born' | 'status'
  fromStatus: TaskStatus | null
  toStatus: TaskStatus
  at: number
}

export interface TodoTask extends Task {
  listId: string | null
  /**
   * The task this one is a step of, or null for a row that stands on its own.
   *
   * A place in a tree, not a second kind of row: a child is listed, counted, due, timed and exported like
   * any other task, and nothing about its status is inherited from the parent. The parent's added power is
   * only to gather its children next to it on the grouped listings, which is a reading of the rows already
   * on the page — a child whose parent is not on this page is shown at the top level, not hidden.
   *
   * The chain is kept acyclic, shallow and this-account-only by the store on write; see `checkedTaskParent`.
   */
  parentId: string | null
  /**
   * The task's own icon, or null while it wears its list's.
   *
   * The same vocabulary a list icon speaks — `lucide:<Name>` or a single emoji — so one picker and one
   * renderer serve both. Optional because an older answer, or a fixture written before the column
   * existed, simply has no face to speak of; every row this app reads answers with one, null included.
   */
  icon?: string | null
  /** The task's own colour from the shared palette, or null while it wears its list's. */
  color?: string | null
  /**
   * The face fields *this row's own write* asked for and could not carry, and why.
   *
   * A write-time report rather than a column: the row has no memory of what was asked of it. The store
   * judges a face with {@link taskIconOrNull} and {@link taskColorOrNull} and answers a value outside
   * that accept set with null rather than a refusal, because one unusable field must not undo the rest
   * of the write — while the HTTP route, judging the same value, answers 400. Null is also what a
   * caller that *clears* a face writes, so a tool or an agent that went straight to the store could
   * report "the icon is set" over a row that carries none. This field is what makes that loss visible
   * to the caller; see {@link taskFaceDrops}. Absent whenever the write lost nothing, which is every
   * read of a row and every ordinary write.
   */
  droppedFace?: TaskFaceDrop[]
  /**
   * Where the reader placed this task among its list's rows, or null while nobody has moved it.
   *
   * Only the default listing reads it: rows carrying a place are read in that order first, and rows
   * without one follow in the view's own order. An explicit `sort` is the reader's chosen reading and
   * ignores it. Optional because an older answer, or a fixture written before the column existed,
   * simply has no place to speak of.
   */
  position?: number | null
  tags: TaskTag[]
  /**
   * The tasks this one waits on, and the tasks waiting on it, as the reader arranged them.
   *
   * A dependency is a fact about order, not about visibility: a blocked task stays on the board, in the
   * badges, on the calendar and in the statistics exactly where it would be with none, because hiding it
   * would make the counts disagree with the rows a reader can see. What the pair adds is the chance to
   * say *why* a row is still open.
   *
   * Both sides are read from `todos_task_links` on every listing that returns rows, the way `tags` is,
   * and each carries the blocker's live status rather than a stored verdict — finishing a task unblocks
   * its dependents without a write ever touching them. Judge "is this waiting" with {@link taskIsBlocked}
   * rather than by re-reading the statuses here.
   */
  dependsOn: TaskRef[]
  blocks: TaskRef[]
  starred: boolean
  repeat: RepeatRule | null
  /** The next occurrence this completion already filed, or null when it has not filed one. */
  spawnedNextId?: string | null
  /**
   * When the task may be begun, as an absolute instant, or null when the reader named no start.
   *
   * Independent of `dueAt`: a report can start on the first of the month and be owed on the last. The
   * plan view files a not-yet-due task under the future by this day, and falls back to the due date
   * when the task never named one.
   */
  startAt?: number | null
  /** True when `dueAt` names a calendar day rather than a wall-clock instant. */
  dueAllDay?: boolean
  /** The authoritative account-zone `YYYY-MM-DD` for an all-day due date. */
  dueOn?: string | null
  /**
   * The task's pending reminders, as absolute instants in ascending order. Up to
   * `MAX_REMINDERS_PER_TASK`; fired ones are delivery history and are not listed.
   */
  reminders?: number[]
  /**
   * The earliest pending reminder, derived from {@link reminders}. Kept as its own field because the
   * quick-add preview and the assistant's task output speak one instant, not a list.
   */
  remindAt: number | null
  /**
   * @deprecated A delivery fact now lives on each `todos_reminders` row (`fired_at`) and is not part of
   * the task. Always null; kept until the old `todos_tasks` columns are dropped so older clients and
   * fixtures keep one shape to read.
   */
  remindedAt: number | null
  /**
   * The account-zone day (`YYYY-MM-DD`) the reader picked this task into "today", or null when it
   * was never picked. Orthogonal to `dueAt`: a task can be planned for today while being due next
   * week, and a task due today is in today without a plan. A stored day rather than a flag is what
   * lets yesterday's plan lapse at midnight with no sweep.
   */
  plannedFor: string | null
  noteId: string | null
  conversationId: string | null
  /**
   * The row's version, moved on by every write. A caller editing a task names the revision it read;
   * a write naming an older one is refused with a 409 rather than replacing an edit it never saw.
   */
  rev?: number
  /**
   * When the task was moved to the trash, or null while it is live. Only the trash page answers with a
   * stamp; every other read filters trashed rows out, so this is null there.
   */
  deletedAt?: number | null
  /**
   * When the reader put this task away, or null while it is in front of them.
   *
   * The shelf and the trash are different answers, and the difference is what the row keeps: an archived
   * task is not deleted — its status and its hours are untouched, it stays in the statistics, in every
   * export, sync and backup, and `getTask` still answers for its id. What it loses is the screens: the
   * working surfaces *and* the completed list, which is what makes closing a day change anything at all.
   * One rule states it, in `taskVisible`, rather than four screens each remembering to ask.
   */
  archivedAt?: number | null
  /**
   * The task's ledger rows — closed ones and, at most once across the account, the running one — as
   * the sync stream attaches them to every page it sends.
   *
   * The whole list, not a delta: a task the stream names arrives with the complete set of intervals
   * the server holds for it, so a receiving device replaces rather than merges — which is what lets a
   * deleted span on one device delete it on the other without a second tombstone stream. Every ledger
   * write moves the task's `updatedAt`, and that bump is what makes this page-level restatement
   * arrive at all. Reads outside the sync stream leave it absent, not empty.
   */
  timeEntries?: TodoTimeEntry[]
  /**
   * What the reader planned for this task, in milliseconds, or null when nobody estimated one.
   *
   * The row's own column (`todos_tasks.time_estimate_ms`, migration 148): a plan is a fact the reader
   * stated, so it is stored rather than derived. Absent on a row read before the column existed.
   */
  timeEstimateMs?: number | null
  /**
   * What the ledger says this task has actually taken, in milliseconds.
   *
   * Derived, never stored (D3): the sum of the task's *closed* intervals, so a timer still running is
   * not counted — it is not yet a fact, and counting the open slot is how "yesterday" starts growing
   * while nobody watches. The listing reads it in the same statement it reads the rows in, so a page of
   * a hundred tasks costs no second read per row.
   */
  timeSpentMs?: number
  /**
   * When this task's running interval began, or null while nothing is running on it.
   *
   * Derived from the account's one open ledger row, which `ux_todos_time_open` guarantees is at most
   * one: a non-null value is the whole of "this task is being timed", and the surfaces that show a
   * running timer read this rather than keeping a second flag of their own. The elapsed clock a screen
   * paints is interpolated from it locally; nothing asks the server every second.
   */
  runningSince?: number | null
  /**
   * The reader's importance answer for the Eisenhower matrix, or null while the matrix derives it
   * from the priority ladder. A stored false is a deliberate "not important", not an absence.
   */
  important?: boolean | null
  /** The urgency answer, or null while the matrix derives it from the due date and priority. */
  urgent?: boolean | null
  stepTotal: number
  stepDone: number
}

export interface TaskCounts {
  inbox: number
  today: number
  upcoming: number
  overdue: number
  all: number
  completed: number
  starred: number
  byList: Record<string, { open: number; done: number }>
  /** A tag carries both numbers for the same reason a list does: its view shows the finished rows too. */
  byTag: Record<string, { open: number; done: number }>
}

/** What one page of tasks answers with, so the client never has to compute "today" itself. */
export interface TaskPage {
  tasks: TodoTask[]
  /** How many tasks the filter on this page matches, whatever the page itself carries. */
  total: number
  counts: TaskCounts
  /** End of the reader's local day, in UTC milliseconds. */
  dayEnd: number
  /** The zone `dayEnd` was measured in, so the client reads the same calendar the server did. */
  timezone: string
  /**
   * The account-zone years in which finished work was filed, newest first.
   *
   * Sent on the finished view alone: the year menu cannot be read off one page of rows, because an
   * older year appears only after loading far enough to reach it, and a year the collection filter
   * excludes should not stay in the menu.
   */
  completedYears?: string[]
}

/** One page of the trash: only the rows that still carry a deletion stamp, newest first. */
export interface TaskTrashPage {
  tasks: TodoTask[]
  /** The size of the whole trash, not of the page. */
  total: number
}

export function isTaskView(value: unknown): value is TaskView {
  return typeof value === 'string' && (TASK_VIEWS as readonly string[]).includes(value)
}

export function isTaskSort(value: unknown): value is TaskSort {
  return typeof value === 'string' && (TASK_SORTS as readonly string[]).includes(value)
}

/**
 * The tag names a caller asked for, as this app stores them.
 *
 * A leading `#` is how a reader writes a tag and not part of its name; duplicates differ only by
 * case, so `Work` and `work` are one tag. Order is kept, because the list is also what the reader
 * sees on the task.
 */
export function normalizeTagNames(input: unknown, limit = MAX_TAGS_PER_TASK): string[] {
  const source = Array.isArray(input)
    ? input
    : typeof input === 'string' ? input.split(',') : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of source) {
    if (typeof entry !== 'string') continue
    const name = entry.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_NAME_CHARS)
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
    if (out.length >= limit) break
  }
  return out
}

/**
 * The colour a list or tag gets when its reader did not pick one.
 *
 * Derived from the name so two devices that create the same list independently agree, and so the
 * colour survives a restore that dropped the column. The palette is the one folders and note tags
 * already use: a second set of colours would be a second vocabulary for the same idea.
 */
export function defaultColorFor(seed: string): string {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  return ORGANIZER_COLORS[hash % ORGANIZER_COLORS.length]!
}

/**
 * The icon a task may store, or null when the value is not one.
 *
 * The same shape the task route already judges — control characters stripped, trimmed, no longer than
 * {@link MAX_TASK_ICON_CHARS}, an empty string read as "none" — because the route is not the only
 * door: the assistant's tools and the MCP surface write through the store directly, and a value that
 * reached a row by that road has to answer to the same rule. Refusing returns null rather than
 * throwing, so one bad value in a batch leaves the rest of the write standing.
 */
export function taskIconOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const icon = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!icon || icon.length > MAX_TASK_ICON_CHARS) return null
  return icon
}

/**
 * The colour a task may store, or null when the value is not one of the palette.
 *
 * {@link organizerColorOrNull} under the task's name, for the same reason {@link taskIconOrNull}
 * exists: the store is a second door beside the route, and a colour is a colour whichever door it
 * came through. A custom hex a reader mixed themselves stays allowed, lowercased, exactly as the
 * lists and tags that share the palette already allow it.
 */
export function taskColorOrNull(value: unknown): string | null {
  return typeof value === 'string' ? organizerColorOrNull(value) : null
}

/** One face field a task write named that its row will not carry. */
export interface TaskFaceDrop {
  field: 'icon' | 'color'
  /** What the caller has to send instead, in the words the surface repeats to whoever asked. */
  reason: string
}

/**
 * The face fields a write asked for and the shared guards refuse, judged by the guards themselves.
 *
 * The store's door answers an unusable icon or colour with null rather than a refusal, so a caller that
 * wrote through it could tell the reader the face was set when the row carries none — and null is also
 * what *clearing* a face writes, which is why the row alone cannot tell the two apart afterwards. This
 * is the half that says so: ask it what a patch will land and it names the fields that will not.
 *
 * It deliberately calls {@link taskIconOrNull} and {@link taskColorOrNull} rather than restating their
 * rules. The accept set is one rule with two doors (the route refuses, the store nulls); a second
 * spelling of it here is how the two would start disagreeing about what a face may be.
 */
export function taskFaceDrops(icon: unknown, color: unknown): TaskFaceDrop[] {
  const dropped: TaskFaceDrop[] = []
  // Absent, null and empty are the caller asking for no face, which is a write that lands exactly as
  // asked; only a value that meant something and will not reach the row is a loss.
  if (icon !== undefined && icon !== null && icon !== '' && taskIconOrNull(icon) === null) {
    dropped.push({
      field: 'icon',
      reason: `An icon is one emoji or an icon name such as Briefcase, at most ${MAX_TASK_ICON_CHARS} characters.`,
    })
  }
  if (color !== undefined && color !== null && color !== '' && taskColorOrNull(color) === null) {
    dropped.push({
      field: 'color',
      reason: 'A colour is one of the palette names or a six-digit hex such as #2563eb.',
    })
  }
  return dropped
}

/** The `done / total` a list card shows. A list with no tasks reads as `0 / 0`. */
export function taskListProgress(list: { openCount: number; doneCount: number }): { done: number; total: number } {
  return { done: list.doneCount, total: list.openCount + list.doneCount }
}

/**
 * The status a task moves to when its checkbox is pressed.
 *
 * The checkbox is the gesture for "flip this row between finished and not", so it reads off the open
 * set: work still owed becomes `done`, and anything that already stopped being owed becomes `todo`
 * again. A finished row reopens — that was the whole meaning while `done` was the only way to stop
 * owing a task. When the enum gained `cancelled`, the same press on an abandoned row reopens it rather
 * than quietly re-labeling it finished: the reader said "not going to do it", and one tap on the box
 * is the plain way to take that back. Choosing between finished and abandoned stays a deliberate edit
 * in the row's menu, not something the checkbox guesses at.
 */
export function toggledStatus(status: TaskStatus): TaskStatus {
  return isTaskOpen(status) ? 'done' : 'todo'
}
