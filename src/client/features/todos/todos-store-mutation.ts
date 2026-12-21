/** Todo optimistic mutations, time logging and dependency refreshes. */
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { parseLocalTime } from '@shared/assistant-time'
import { useUi } from '../../store/ui'
import type { MessageKey } from '@shared/locales/en-US'
import { MAX_SINGLE_TIME_ENTRY_MS, type TaskTag, type TodoTask } from '@shared/todos/model'
import { isTaskOpen } from '@shared/todos/status'
import type { TaskDraft, TodosState } from './todos-store-types'
import { todosStore } from './todos-store-ref'
import { toastError } from './todos-store-errors'
import { offlineNow } from './todos-store-queue'
import { storeServerTask } from './todos-store-rows'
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
