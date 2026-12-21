/** 待办状态存储的冲突处理、离线写入、乐观更新、同步与筛选辅助。 */
import { CLIENT_ID, api, type TaskListEntry } from '../../lib/api'
import { localDb, type OutboxItem } from '../../lib/db'
import { replayTodoOutboxItem as replayTodoOutboxItemWithRuntime, todoQueuedRev, type TodoOutboxOutcome, type TodoOutboxPayload } from './todo-outbox'
import { t } from '../../lib/i18n'
import { localDate, localDayBounds, parseLocalTime } from '@shared/assistant-time'
import { getZonedParts, zonedTimeToUtc } from '@shared/assistant-schedule'
import { useUi } from '../../store/ui'
import { parseQuickAdd } from '@shared/todos/quick-parse'
import { parseTodoFilter, type TodoFilterQuery } from '@shared/todos/filter-query'
import type { MessageKey } from '@shared/locales/en-US'
import { MAX_SINGLE_TIME_ENTRY_MS, remindOffsetForDelta, type RemindOffset, type SnoozeMinutes, type TaskBatchOp, type TaskList, type TaskStatus, type TaskTag, type TodoTask, UPCOMING_DAYS } from '@shared/todos/model'
import { isTaskOpen } from '@shared/todos/status'
import { readTodoAddress, type TodoView, type TodoViewSelection } from './todo-address'
import { daysToRange } from './due-range'
import type { TaskDraft, TodosState } from './todos-store-types'
import { todosStore } from './todos-store-ref'
/** The list shape this feature reads, re-exported so its screens do not reach the API module. */
export type { TaskListEntry } from '../../lib/api'

export function toastError(error: unknown): void {
  useUi.getState().toast({
    title: t('todo.toast.failed'),
    description: error instanceof Error ? error.message : String(error),
    tone: 'danger',
  })
}

/** Whether a failed write was refused because the row moved: the 409 every task conflict carries. */
export function isRevisionConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 409
}

/**
 * What a 409 offers, and what each answer does.
 *
 * The server row is read before the choice is put up, so "use the server version" adopts what really
 * stands rather than a guess. "Retry my change" sends the same patch again against the revision the
 * server reported: a retry, not a merge. Until the reader answers, the store keeps the row it had —
 * the refused value was never painted, and showing it would claim a save that did not happen.
 *
 * The dialog is the app's own `confirm`; when no host is mounted it answers with the cancelling side,
 * which here is the safe one — the row the server holds.
 */
export async function resolveRevisionConflict(
  id: string,
  patch: Record<string, unknown>,
  set: (partial: Partial<TodosState> | ((state: TodosState) => Partial<TodosState>)) => void,
  get: () => TodosState,
): Promise<void> {
  let server: TodoTask
  try {
    server = (await api.todos.get(id)).task
  } catch (error) {
    toastError(error)
    return
  }
  // Loaded on the failure path rather than imported at the top: the chat's task chips reach this store
  // too, and they need no dialog — pulling the whole overlay surface (and the editor stylesheet behind
  // it) into every such entry point is a cost paid by everyone for a prompt almost nobody sees.
  const { confirm } = await import('../../components/overlay')
  const retry = await confirm({
    title: t('todo.conflict.title'),
    description: t('todo.conflict.description'),
    confirmLabel: t('todo.conflict.retry'),
    cancelLabel: t('todo.conflict.use_server'),
  })
  if (retry) {
    await get().updateTask(id, patch, server.rev)
    return
  }
  // The server's row replaces whichever bucket held the old one; a row that finished elsewhere moves
  // to the finished page rather than staying on the open board.
  set((state) => ({
    tasks: inFinishedPage(server.status)
      ? state.tasks.filter((entry) => entry.id !== id)
      : [...state.tasks.filter((entry) => entry.id !== id), server],
    completed: inFinishedPage(server.status)
      ? [server, ...state.completed.filter((entry) => entry.id !== id)]
      : state.completed.filter((entry) => entry.id !== id),
  }))
}

/**
 * How long a step stays reachable, in milliseconds.
 *
 * The toast is the clock, so the store keeps no second one: the step is only taken while the toast
 * that offers it is still on the rail. A dismissed or expired toast therefore closes the window in
 * both places at once, and hovering — which pauses the toast — pauses the undo with it.
 */
export const UNDO_WINDOW_MS = 6000

/** The toast currently offering the step; a new write dismisses it rather than stacking a second. */
let undoToastId: string | null = null

/** Guards inverse writes: an undo that recorded an undo would offer a redo of the undo. */
let undoing = false

export function isUndoing(): boolean { return undoing }

/** Runs the last undo offered by the toast rail, dismissing it afterwards. */
export async function runUndoLast(
  set: (partial: Partial<TodosState>) => void,
  get: () => TodosState,
): Promise<void> {
  const entry = get().undo
  const toastId = undoToastId
  const offered = toastId !== null && useUi.getState().toasts.some((item) => item.id === toastId)
  undoToastId = null
  set({ undo: null })
  if (toastId) useUi.getState().dismissToast(toastId)
  if (!entry || !offered) return
  undoing = true
  try {
    await entry.undo()
  } catch (error) {
    toastError(error)
  } finally {
    undoing = false
  }
}

/** Puts the one step back on the toast rail, replacing whatever step was offered before. */
export function offerUndo(
  set: (partial: Partial<TodosState>) => void,
  get: () => TodosState,
  label: string,
  undo: () => Promise<void>,
): void {
  const ui = useUi.getState()
  if (undoToastId) ui.dismissToast(undoToastId)
  set({ undo: { label, undo } })
  undoToastId = ui.toast({
    title: label,
    action: { label: t('todo.action.undo'), run: () => { void get().undoLast() } },
    duration: UNDO_WINDOW_MS,
  })
}

/** The list a typed name points at, or null. A name that matches nothing is not a list to create. */
export function listNamed(lists: readonly TaskList[], name: string): TaskList | null {
  const wanted = name.trim().toLowerCase()
  if (!wanted) return null
  return lists.find((list) => list.name.trim().toLowerCase() === wanted) ?? null
}

/** The organizer order — position, then name — which is the order the route reads them in. */
export function sortLists(entries: TaskListEntry[]): TaskListEntry[] {
  return entries.toSorted((left, right) =>
    left.position - right.position || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
}

export const SNOOZE_KEYS: Record<SnoozeMinutes, MessageKey> = {
  10: 'todo.snooze.10m',
  60: 'todo.snooze.1h',
  540: 'todo.snooze.tonight',
  1440: 'todo.snooze.tomorrow',
}

/** What a landed batch announces, per operation. The count is always the server's `done` length. */
export const BATCH_TOAST_KEYS: Record<TaskBatchOp, MessageKey> = {
  complete: 'todo.toast.batch_completed',
  delete: 'todo.toast.batch_deleted',
  move: 'todo.toast.batch_moved',
  priority: 'todo.toast.batch_priority',
  star: 'todo.toast.batch_starred',
  tag: 'todo.toast.batch_tagged',
  archive: 'todo.toast.batch_archived',
}

/** What one snooze duration reads as, shared by the card menu and the notification row. */
export function snoozeLabel(minutes: SnoozeMinutes): string {
  return t(SNOOZE_KEYS[minutes])
}

/** The offset a stored reminder stands for, as the forms and the create route speak it. */
export function remindOffsetOf(task: { remindAt: number | null; dueAt: number | null }): RemindOffset {
  if (task.remindAt === null || task.dueAt === null) return 'none'
  return remindOffsetForDelta(task.dueAt - task.remindAt)
}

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

/**
 * What one queued task write asks the server to do. The queue row's `entity` already says "task".
 *
 * The two timer gestures are here: a start is idempotent (starting on the task already running answers
 * with the interval that is), and a stop of nothing running is the 404 that means the stop already
 * landed. A back-filled span is missing from this set on purpose: `logTimeSpan` is the one door that
 * files hours, and it refuses with a reason when there is no network rather than queueing a write the
 * replay could land twice — `/time` has no idempotency key, so a lost answer would turn five minutes
 * into ten.
 */
/**
 * Put one server row into the lists, moving it between the open and finished buckets.
 *
 * Only rows already on screen are replaced by default: a delta or a replay of a row the current
 * filter never asked for must not be pasted into a listing it does not match. A create (and the next
 * occurrence a completion files) is explicitly new, so `addIfMissing` puts it on the open page.
 */
export function storeServerTask(task: TodoTask, options: { addIfMissing?: boolean; replaceId?: string } = {}): void {
  const present = todosStore().getState().tasks.some((entry) => entry.id === (options.replaceId ?? task.id))
    || todosStore().getState().completed.some((entry) => entry.id === (options.replaceId ?? task.id))
  if (!present && !options.addIfMissing) return
  todosStore().setState((state) => {
    const without = (entry: TodoTask) => entry.id !== task.id && entry.id !== options.replaceId
    const tasks = inFinishedPage(task.status)
      ? state.tasks.filter(without)
      : [...state.tasks.filter(without), task]
    const completed = inFinishedPage(task.status)
      ? [task, ...state.completed.filter(without)]
      : state.completed.filter(without)
    return {
      tasks,
      completed,
      total: inFinishedPage(task.status) || present ? state.total : state.total + 1,
      selectedId: options.replaceId && state.selectedId === options.replaceId ? task.id : state.selectedId,
      draft: options.replaceId && state.draft?.id === options.replaceId
        ? { ...state.draft, id: task.id }
        : state.draft,
    }
  })
}

export function removeServerTask(id: string): void {
  todosStore().setState((state) => ({
    tasks: state.tasks.filter((entry) => entry.id !== id),
    completed: state.completed.filter((entry) => entry.id !== id),
    selectedId: state.selectedId === id ? null : state.selectedId,
    selectedIds: state.selectedIds.has(id)
      ? new Set([...state.selectedIds].filter((entry) => entry !== id))
      : state.selectedIds,
  }))
}

/** Move the queued writes that were made against the revision a landed write replaced. */
export async function advanceTodoDependents(
  item: OutboxItem,
  payload: TodoOutboxPayload,
  nextRev: number,
  siblings: OutboxItem[],
): Promise<void> {
  const rev = todoQueuedRev(payload)
  if (rev === undefined || nextRev <= rev) return
  await localDb.advanceOutboxEntityRevisions('todo', item.entityId, nextRev).catch(() => {})
  // The batch was loaded before this write landed; without the in-memory move the later edits in it
  // would still carry the old revision and report a conflict this tab itself created.
  for (const sibling of siblings) {
    if (sibling === item || sibling.entity !== 'todo' || sibling.entityId !== item.entityId) continue
    const queuedRev = sibling.payload.rev
    if (typeof queuedRev === 'number' && queuedRev < nextRev)
      sibling.payload = { ...sibling.payload, rev: nextRev }
  }
}

/**
 * What a replayed 409 offers, and what each answer does here.
 *
 * The row the server holds is read first, then the same two answers the live write offers: adopt it,
 * or send the queued edit again against the revision it reported. Until the reader answers, the
 * optimistic row stays exactly as it was painted — a conflict is not permission to overwrite it.
 */
export async function resolveTodoReplayConflict(
  item: OutboxItem,
  payload: TodoOutboxPayload,
  siblings: OutboxItem[],
): Promise<'retry' | 'adopted' | 'failed'> {
  let server: TodoTask
  try {
    server = (await api.todos.get(item.entityId)).task
  } catch (error) {
    toastError(error)
    return 'failed'
  }
  const { confirm } = await import('../../components/overlay')
  const retry = await confirm({
    title: t('todo.conflict.title'),
    description: t('todo.conflict.description'),
    confirmLabel: t('todo.conflict.retry'),
    cancelLabel: t('todo.conflict.use_server'),
  })
  if (retry) {
    // The queued row itself moves to the revision the server reported, so the next pass is a retry
    // of the same edit rather than a second conflict.
    await localDb.updateOutboxRevision(item.id, item.writeId, server.rev ?? 1)
    item.payload = { ...item.payload, rev: server.rev ?? 1 }
    payload.rev = server.rev ?? 1
    return 'retry'
  }
  storeServerTask(server, { addIfMissing: true })
  await advanceTodoDependents(item, payload, server.rev ?? 1, siblings)
  return 'adopted'
}

export async function replayTodoOutboxItem(
  item: OutboxItem,
  siblings: OutboxItem[] = [],
): Promise<TodoOutboxOutcome> {
  return await replayTodoOutboxItemWithRuntime(item, siblings, {
    tasks: () => todosStore().getState().tasks,
    timedRowIds: () => timedRowIds(todosStore().getState()),
    storeServerTask,
    removeServerTask,
    advanceTodoDependents,
    resolveTodoReplayConflict,
    refreshServerRows,
    cachedDependPartners,
    dependsIds,
    paintTimedRow,
    toastError,
  })
}

export type ListingParams = NonNullable<Parameters<typeof api.todos.list>[0]>

/** Whether this document already knows it has no network; the API's own failures are handled live. */
export function offlineNow(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/**
 * The queue is byte-for-byte FIFO for one task: two edits typed in the same millisecond must not
 * replay in the order their random ids happen to sort in.
 */
export let lastTodoQueuedAt = 0

export function todoQueueId(entityId: string, writeId: string): string {
  return `todo:${CLIENT_ID}:${entityId}:${writeId}`
}

export function newTodoWriteId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function newLocalTodoId(): string {
  return `local-${newTodoWriteId()}`
}

export function queuedTodoItem(entityId: string, payload: TodoOutboxPayload): OutboxItem {
  const writeId = newTodoWriteId()
  const createdAt = Math.max(Date.now(), lastTodoQueuedAt + 1)
  lastTodoQueuedAt = createdAt
  return {
    id: todoQueueId(entityId, writeId),
    clientId: CLIENT_ID,
    writeId,
    entity: 'todo',
    entityId,
    payload,
    attempts: 0,
    createdAt,
  }
}

/** The tag chips a patch names, reusing the account's own tag rows where the names already exist. */
export function tagsForNames(names: readonly string[]): TaskTag[] {
  const known = new Map(todosStore().getState().tags.map((tag) => [tag.name, tag]))
  return names.map((name) => known.get(name) ?? {
    id: `local-tag-${name}`,
    name,
    color: null,
    createdAt: 0,
    updatedAt: 0,
    openCount: 0,
  })
}

/**
 * Whether a row belongs on the finished page rather than among the work still owed.
 *
 * The client keeps two buckets — the live list and the completed page — and mirrors each server row
 * into one of them. That choice is "has this row stopped being owed", which the open set answers, not
 * "was it finished": a cancelled task is abandoned work that lives on the finished page beside the done
 * ones, so the membership test reads the open set inverted rather than `isTaskDone`, which would leave
 * an abandoned row sitting among the tasks the reader still owes.
 */
export function inFinishedPage(status: TaskStatus): boolean {
  return !isTaskOpen(status)
}

/**
 * What a patch looks like on screen before the server has seen it.
 *
 * Only the fields the form writes are mapped; everything else keeps the row it had. A due date given
 * as wall-clock text is read in the account's zone, which is the same reading the route will apply.
 */
export function applyTodoPatch(task: TodoTask, patch: Record<string, unknown>): TodoTask {
  const now = Date.now()
  const next: TodoTask = { ...task, updatedAt: now }
  if (typeof patch.title === 'string') next.title = patch.title
  if (typeof patch.description === 'string') next.description = patch.description
  if (patch.status === 'todo' || patch.status === 'in_progress' || patch.status === 'done' || patch.status === 'cancelled') {
    next.status = patch.status
    // End moment, not finish moment: stamped for both ways a row leaves the plate (finished, abandoned)
    // and cleared on a reopen, matching the store's own `completed_at` write.
    next.completedAt = !isTaskOpen(patch.status) ? (task.completedAt ?? now) : null
  }
  if (patch.priority === 'low' || patch.priority === 'medium' || patch.priority === 'high' || patch.priority === 'urgent')
    next.priority = patch.priority
  if (patch.dueAt === null || patch.dueAt === '') next.dueAt = null
  else if (typeof patch.dueAt === 'number' && Number.isFinite(patch.dueAt)) next.dueAt = Math.trunc(patch.dueAt)
  else if (typeof patch.dueAt === 'string') next.dueAt = parseLocalTime(patch.dueAt, todosStore().getState().timezone)
  if (patch.listId === null) next.listId = null
  else if (typeof patch.listId === 'string') next.listId = patch.listId
  // A place in the tree mirrors the same way its list does: the row moves under or out of a parent the
  // reader is already looking at, and nothing about its status, hours or dates changes on the way.
  if (patch.parentId === null) next.parentId = null
  else if (typeof patch.parentId === 'string') next.parentId = patch.parentId
  if (patch.icon === null) next.icon = null
  else if (typeof patch.icon === 'string') next.icon = patch.icon
  if (patch.color === null) next.color = null
  else if (typeof patch.color === 'string') next.color = patch.color
  if (patch.noteId === null) next.noteId = null
  else if (typeof patch.noteId === 'string') next.noteId = patch.noteId
  if (patch.conversationId === null) next.conversationId = null
  else if (typeof patch.conversationId === 'string') next.conversationId = patch.conversationId
  if (patch.projectId === null) next.projectId = null
  else if (typeof patch.projectId === 'string') next.projectId = patch.projectId
  if (typeof patch.starred === 'boolean') next.starred = patch.starred
  // The estimate is the one ledger field a reader writes directly, so the optimistic row has to move it
  // too: a chip that kept printing the old plan after a saved change would be a row that disagreed with
  // itself for as long as the request took. `timeEstimate` is the wire name the routes speak.
  if ('timeEstimate' in patch) {
    next.timeEstimateMs = typeof patch.timeEstimate === 'number' ? patch.timeEstimate : null
  }
  if (Array.isArray(patch.tags)) next.tags = tagsForNames(patch.tags.filter((tag): tag is string => typeof tag === 'string'))
  if (Array.isArray(patch.reminders)) {
    const reminders = patch.reminders.filter((at): at is number => typeof at === 'number' && Number.isFinite(at))
    next.reminders = reminders
    next.remindAt = reminders[0] ?? null
  }
  return next
}

/** The optimistic row a task created offline is shown as, with the ids only the server can mint left out. */
export function optimisticTask(id: string, input: TaskDraft): TodoTask {
  const now = Date.now()
  const dueAt = typeof input.dueAt === 'number'
    ? input.dueAt
    : typeof input.dueAt === 'string'
      ? parseLocalTime(input.dueAt, todosStore().getState().timezone)
      : null
  const reminders = input.reminders ?? (input.remindAt != null ? [input.remindAt] : [])
  return {
    id,
    title: input.title ?? '',
    description: input.description ?? '',
    status: 'todo',
    priority: input.priority ?? 'medium',
    dueAt,
    projectId: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    listId: input.listId ?? null,
    parentId: input.parentId ?? null,
    icon: input.icon ?? null,
    color: input.color ?? null,
    tags: tagsForNames(input.tags ?? []),
    dependsOn: [],
    blocks: [],
    starred: input.starred ?? false,
    repeat: input.repeat ?? null,
    reminders,
    remindAt: reminders[0] ?? null,
    remindedAt: null,
    plannedFor: null,
    noteId: input.noteId ?? null,
    conversationId: input.conversationId ?? null,
    stepTotal: 0,
    stepDone: 0,
    // The plan is the row's own column, stated in the same words the create body carries, so the
    // optimistic row can show it before the server has heard of it. What was already spent is not: that
    // half is a ledger row, and its number arrives with the replay that files it.
    timeEstimateMs: input.timeEstimate ?? null,
  }
}

/** The optimistic row a create/edit shows, re-implemented for the queue because the server answered nothing. */
export function storeOptimisticTask(task: TodoTask, replaceId?: string): void {
  storeServerTask(task, { addIfMissing: true, ...(replaceId ? { replaceId } : {}) })
}

/**
 * Mirror the account's one open interval onto the rows on screen.
 *
 * `ux_todos_time_open` guarantees the server holds at most one running row for the whole account, so
 * naming the task that holds it is enough to say where every other row no longer does — which is what
 * makes starting a second task's timer take the first one's indicator away. A row that already reads
 * the way it is being painted is returned untouched, so a gesture on row B does not re-render row A.
 */
export function paintTimedRow(id: string, since: number | null): void {
  const apply = (task: TodoTask): TodoTask => {
    const next = task.id === id ? since : null
    return (task.runningSince ?? null) === next ? task : { ...task, runningSince: next }
  }
  todosStore().setState((state) => ({
    tasks: state.tasks.map(apply),
    completed: state.completed.map(apply),
  }))
}

/**
 * Re-read the rows a write moved but did not answer with, instead of adjusting them here.
 *
 * Two writes have that shape. A ledger write spends the task's revision — the interval hangs off the
 * row, and moving `updated_at` is what carries it to the other devices — while the timer routes answer
 * with the interval alone. A dependency write restates the row at the other end of the edge, and the
 * response for the row being saved cannot speak for that one either. In both cases the mirror of the
 * write has to be read, not guessed: a local `rev + 1` would be a guess about a number the server
 * holds, and the reader's next edit would then report a conflict this very press caused. Rows that left
 * the page are left alone, because `storeServerTask` only replaces what is on screen and the next
 * listing read owns the rest.
 */
export async function refreshServerRows(ids: readonly string[]): Promise<void> {
  await Promise.all(ids.map(async (id) => {
    try {
      const { task } = await api.todos.get(id)
      storeServerTask(task)
    } catch (error) {
      // The gesture landed and only its mirror failed; that is said out loud rather than left for the
      // reader to discover as a conflict on the next edit.
      toastError(error)
    }
  }))
}

/** The ids a request's `dependsOn` field names, when it names a list of them at all. */
export function dependsIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

/**
 * The partners a dependency write restates, narrowed to the rows a reader is actually looking at.
 *
 * Both sets are named — the edges being dropped as well as the ones being added — because a partner
 * that stops being waited on loses a chip as loudly as one being waited on gains one. A row nobody is
 * showing is left to the next listing read rather than fetched for a repaint no one sees.
 */
export function cachedDependPartners(ids: readonly string[]): string[] {
  const state = todosStore().getState()
  const onScreen = new Set([...state.tasks, ...state.completed].map((entry) => entry.id))
  return [...new Set(ids)].filter((id) => onScreen.has(id))
}

/** The rows the account is holding an open interval on, newest gesture included. */
export function timedRowIds(state: Pick<TodosState, 'tasks' | 'completed'>): string[] {
  return [...state.tasks, ...state.completed]
    .filter((entry) => entry.runningSince != null)
    .map((entry) => entry.id)
}

/**
 * The span a quick-add line's spent half stands for: as long as the words said, ending at the press.
 *
 * The line names no clock of its own, and "the last five minutes" is the only reading that does not
 * invent one. Past one ledger row's ceiling the span is refused here rather than sent — a request the
 * route is already known to answer 400 would say the same failure twice, and the reader is told once
 * instead.
 */
export function loggedSpan(ms: number): { startAt: number, endAt: number } | null {
  if (!Number.isInteger(ms) || ms <= 0 || ms > MAX_SINGLE_TIME_ENTRY_MS) return null
  const endAt = Date.now()
  return { startAt: endAt - ms, endAt }
}

/** Refuse a span this app may not file, in the reader's own words rather than in a silent return. */
export function refuseLoggedSpan(reason: MessageKey): void {
  useUi.getState().toast({ title: t(reason), tone: 'danger' })
}

/**
 * File the back-filled span one line asked for, then re-read the row the ledger moved.
 *
 * The span is written apart from the create because it is a different kind of fact: the plan is a column
 * on the row and the hours are rows of their own, and the server decides which account day each of them
 * belongs to. A refusal is reported with the route's reason and leaves the task standing — the reader
 * created something real, and losing it over a number they can add again would be the worse failure.
 *
 * This is the one task write the offline queue does not carry, and it is refused here rather than
 * queued: see the door below.
 */
export async function logTimeSpan(id: string, ms: number): Promise<void> {
  const span = loggedSpan(ms)
  if (!span) {
    refuseLoggedSpan('todo.time.logged_refused')
    return
  }
  // With no network the span is not filed, and the reader hears why. `POST /api/todos/:id/time` answers
  // by inserting, and it is the only task write with no idempotency door of its own — `Idempotency-Key`
  // is read by `POST /api/todos` alone — so a replay of a back-fill whose response was lost would file
  // the same five minutes twice. A doubled number in the ledger is precisely the wrong fact the route's
  // four clock guards were put there to make impossible, and the queue has no way to tell "never sent"
  // from "sent, answer lost". Telling the reader to add the hours once they are back is the honest
  // answer; the row they created is kept either way.
  if (offlineNow()) {
    refuseLoggedSpan('todo.time.logged_offline')
    return
  }
  try {
    await api.todos.addTime(id, span)
    await refreshServerRows([id])
  } catch (error) {
    toastError(error)
  }
}

/**
 * Fold a server delta into the listing every tab holds.
 *
 * Existing rows are the delta's default business: they are replaced without widening the page. A row
 * this store has never seen joins the current listing only when it matches the same parameters that
 * produced that listing; a non-matching new row means the page may now be incomplete, so it is read
 * again. `fetched` moves with `total` for rows entering or leaving the active listing, including rows
 * hidden by the client-only tag exclusion, so the next offset and the remaining count describe one
 * answer rather than two.
 */
export function applyTodoSync(payload: { todos: TodoTask[]; deleted: string[] }): void {
  const deleted = new Set(payload.deleted)
  if (!payload.todos.length && !deleted.size) return
  const before = todosStore().getState()
  // A task can arrive on this stream from a list the device has never been told about: the directory
  // rides on a listing read, not here. Left alone, that task reads as unfiled work beside a sidebar with
  // no row for its list — so the one thing the merge can tell is that its picture is behind, and the
  // directory is asked again. Only once a directory exists: a cold screen reads it as its first step.
  const known = new Set(before.lists.map((entry) => entry.id))
  const unknownList = payload.todos.some((task) => task.listId !== null && !known.has(task.listId))
    && before.directoryKnown
  const merged = mergeTodoSync(before, payload.todos, deleted)
  todosStore().setState({
    tasks: merged.tasks,
    completed: merged.completed,
    total: merged.total,
    completedTotal: merged.completedTotal,
    fetched: merged.fetched,
  })
  if (unknownList || merged.reload) void todosStore().getState().load()
  // The badges and "today" are the server's aggregate, and the delta above moves the rows without
  // moving them: another device's tick leaves the sidebar a step behind until the next listing is
  // asked for. The counts now have a door of their own, so the refresh is one cheap read — throttled,
  // because a stream can deliver several deltas inside a second.
  else scheduleCountsRefresh()
}

/** The row and count changes one delta makes, plus whether the active listing needs an authoritative read. */
export function mergeTodoSync(
  state: TodosState,
  todos: readonly TodoTask[],
  deleted: ReadonlySet<string>,
): Pick<TodosState, 'tasks' | 'completed' | 'total' | 'completedTotal' | 'fetched'> & { reload: boolean } {
  const completedPage = isCompletedPage(state.view)
  const params = listingParams(state)
  const excluded = parseTodoFilter(state.query).excludedTags
  let tasks = state.tasks.filter((entry) => !deleted.has(entry.id))
  let completed = state.completed.filter((entry) => !deleted.has(entry.id))
  let total = state.total - (state.tasks.length - tasks.length)
  let completedTotal = state.completedTotal - (state.completed.length - completed.length)
  let fetched = state.fetched
  if (completedPage) {
    const removed = state.completed.length - completed.length
    completedTotal = Math.max(0, completedTotal)
    fetched = Math.max(0, fetched - removed)
  } else {
    const removed = state.tasks.length - tasks.length
    total = Math.max(0, total)
    fetched = Math.max(0, fetched - removed)
  }
  let reload = false
  for (const task of todos) {
    if (deleted.has(task.id)) continue
    const inTasks = tasks.some((entry) => entry.id === task.id)
    const inCompleted = completed.some((entry) => entry.id === task.id)
    const inActive = completedPage ? inCompleted : inTasks
    const matches = matchesListingParams(task, state, params)
    const visible = matches && withoutExcludedTags([task], excluded).length > 0
    if (inActive) {
      if (!matches) {
        if (completedPage) {
          completed = completed.filter((entry) => entry.id !== task.id)
          completedTotal = Math.max(0, completedTotal - 1)
        } else {
          tasks = tasks.filter((entry) => entry.id !== task.id)
          total = Math.max(0, total - 1)
        }
        fetched = Math.max(0, fetched - 1)
        reload = true
      } else if (!visible) {
        // The route still counts this row; only the client-only `-tag:` line hides it. Keep the
        // server's total and offset unchanged while taking it out of the visible page.
        if (completedPage) completed = completed.filter((entry) => entry.id !== task.id)
        else tasks = tasks.filter((entry) => entry.id !== task.id)
      } else if (completedPage) {
        completed = completed.map((entry) => (entry.id === task.id ? task : entry))
      } else {
        tasks = tasks.map((entry) => (entry.id === task.id ? task : entry))
      }
      continue
    }
    if (inTasks || inCompleted) {
      if (!matches) {
        // It is already cached in the other bucket, so replace that copy without inserting anything
        // into the listing on screen.
        if (inTasks) tasks = tasks.map((entry) => (entry.id === task.id ? task : entry))
        if (inCompleted) completed = completed.map((entry) => (entry.id === task.id ? task : entry))
        continue
      }
      if (excluded.length) {
        // Hidden rows are not kept in `tasks`, so the store cannot tell whether this cached row was
        // already among the active page's fetched offsets. Re-read instead of counting it twice.
        if (inTasks) tasks = tasks.map((entry) => (entry.id === task.id ? task : entry))
        if (inCompleted) completed = completed.map((entry) => (entry.id === task.id ? task : entry))
        reload = true
        continue
      }
      // A cached row that now belongs to the active listing moves across rather than being duplicated.
      if (inTasks) {
        tasks = tasks.filter((entry) => entry.id !== task.id)
        total = Math.max(0, total - 1)
      }
      if (inCompleted) {
        completed = completed.filter((entry) => entry.id !== task.id)
        completedTotal = Math.max(0, completedTotal - 1)
      }
      if (completedPage) completedTotal += 1
      else total += 1
      fetched += 1
      if (visible) {
        if (completedPage) completed = [task, ...completed]
        else tasks = [task, ...tasks]
      }
      continue
    }
    if (!matches || excluded.length) {
      reload = true
      continue
    }
    if (completedPage) completedTotal += 1
    else total += 1
    fetched += 1
    if (visible) {
      if (completedPage) completed = [task, ...completed]
      else tasks = [task, ...tasks]
    }
  }
  return { tasks, completed, total, completedTotal, fetched, reload }
}

/** How often a stream delta may re-read the counts; several can land inside a second. */
export const COUNTS_REFRESH_INTERVAL_MS = 5_000

export let countsRefreshAt = 0

export function scheduleCountsRefresh(): void {
  const now = Date.now()
  if (now < countsRefreshAt) return
  countsRefreshAt = now + COUNTS_REFRESH_INTERVAL_MS
  void todosStore().getState().refreshCounts()
}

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

/**
 * The listing in flight, by number.
 *
 * A reader who moves on while a page is on the wire must not be shown the screen they left, and the last
 * answer to come back is not necessarily the one that was asked for last.
 */
export let listingSeq = 0

/** The next-page request in flight; a new first page invalidates it just as a new view does. */
export let loadMoreSeq = 0

/** The statistics read in flight: a range the reader moved off must not land on the next one. */
export let statsSeq = 0

export let searchTimer: ReturnType<typeof setTimeout> | null = null

/** Ask for the listing a beat after the last keystroke, so typing is not one query per character. */
export function scheduleListing(get: () => TodosState): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { void get().load() }, SEARCH_DEBOUNCE_MS)
}

