/** Todo labels, sorting and display helpers. */
import { type TaskListEntry } from '../../lib/api'
import { t } from '../../lib/i18n'
import type { MessageKey } from '@shared/locales/en-US'
import { remindOffsetForDelta, type RemindOffset, type SnoozeMinutes, type TaskBatchOp, type TaskList } from '@shared/todos/model'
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
