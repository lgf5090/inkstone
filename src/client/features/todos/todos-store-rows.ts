/** Todo server-row mirroring into the open and finished buckets. */
import { type TaskStatus, type TodoTask } from '@shared/todos/model'
import { isTaskOpen } from '@shared/todos/status'
import { todosStore } from './todos-store-ref'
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

/** The optimistic row a create/edit shows, re-implemented for the queue because the server answered nothing. */
export function storeOptimisticTask(task: TodoTask, replaceId?: string): void {
  storeServerTask(task, { addIfMissing: true, ...(replaceId ? { replaceId } : {}) })
}
