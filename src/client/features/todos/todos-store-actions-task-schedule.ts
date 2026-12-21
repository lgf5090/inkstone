
import { api } from '../../lib/api'
import { localDb } from '../../lib/db'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { type TodoTask } from '@shared/todos/model'
import type { TodosState } from './todos-store-types'
import { offerUndo, offlineNow, paintTimedRow, queuedTodoItem, refreshServerRows, storeOptimisticTask, timedRowIds, toastError } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

export function createTodoTaskScheduleActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'reportUndo' | 'planTask' | 'snoozeTask' | 'startTimer' | 'stopTimer' | 'recordFocusRun'> {
  return {
    reportUndo: (label, undo) => {
      offerUndo(set, get, label, undo)
    },
    /**
     * Pick a task into today, or take it back out.
     *
     * The pick is a write like any other, so the listing is asked for again rather than patched here:
     * a row that leaves today because its plan was cleared and a row that enters it because of one are
     * the same question, and the server already answers it. The task's own answer is returned so the
     * caller can tell a landed pick from a refused one.
     */
    planTask: async (id, date) => {
      if (offlineNow()) {
        const before = get().tasks.find((entry) => entry.id === id)
          ?? get().completed.find((entry) => entry.id === id)
          ?? null
        const task = before ? { ...before, plannedFor: date, updatedAt: Date.now() } : null
        if (task) storeOptimisticTask(task)
        try {
          await localDb.enqueueOutbox(queuedTodoItem(id, {
            op: 'plan',
            date,
            ...(before?.rev !== undefined ? { rev: before.rev } : {}),
          }))
          return task
        } catch (error) {
          toastError(error)
          return null
        }
      }
      try {
        const { task } = await api.todos.plan(id, date)
        await get().load()
        return task
      } catch (error) {
        toastError(error)
        return null
      }
    },
    /**
     * Snooze one task: append a reminder a fixed distance from now.
     *
     * The server answers with the whole pending list, so the store replaces the row with what landed
     * rather than guessing one more timestamp. Both lists are patched because the notification centre
     * can snooze a task that the completed page is showing.
     */
    snoozeTask: async (id, minutes) => {
      if (offlineNow()) {
        const before = get().tasks.find((entry) => entry.id === id)
          ?? get().completed.find((entry) => entry.id === id)
          ?? null
        let task: TodoTask | null = null
        if (before) {
          const reminders = [...(before.reminders ?? []), Date.now() + minutes * 60_000]
          task = { ...before, reminders, remindAt: reminders[0] ?? null, updatedAt: Date.now() }
          storeOptimisticTask(task)
        }
        try {
          await localDb.enqueueOutbox(queuedTodoItem(id, {
            op: 'snooze',
            minutes,
            ...(before?.rev !== undefined ? { rev: before.rev } : {}),
          }))
          useUi.getState().toast({ title: t('todo.toast.snoozed'), tone: 'success' })
          return task
        } catch (error) {
          toastError(error)
          return null
        }
      }
      try {
        const { task } = await api.todos.snooze(id, minutes)
        set((state) => ({
          tasks: state.tasks.map((entry) => (entry.id === id ? task : entry)),
          completed: state.completed.map((entry) => (entry.id === id ? task : entry)),
        }))
        useUi.getState().toast({ title: t('todo.toast.snoozed'), tone: 'success' })
        return task
      } catch (error) {
        toastError(error)
        return null
      }
    },
    /**
     * Start the account's one running interval on this task, and move the row to `in_progress` with it.
     *
     * Two writes, and the status first: a row that says `in_progress` with nothing timed yet is a state
     * the reader can see and put down, while an interval running on a row that still says `todo` is the
     * second answer this gesture exists to prevent. The status write is the same guarded edit every other
     * card action makes, and it writes nothing else — `done` is `completeTask`'s own path, so a stopwatch
     * cannot finish a task by accident.
     *
     * The account holds at most one open interval, and the server closes the previous one where a new one
     * begins, so the mirror of that is taken here rather than asked for: every other row stops claiming a
     * running timer, and the rows the ledger moved are re-read for the revision it spent.
     *
     * With no network the press is queued, and it is queued **with its own timestamp**. The route takes
     * `startAt` for exactly this caller: online, "now" is the server's clock and nothing is sent, but a
     * device that was away has the only reading of when the reader actually began. Both halves of the
     * gesture are replayable — a start on the task already running answers with that interval, and the
     * `in_progress` write ahead of it in the queue has already put the row where a start belongs.
     */
    startTimer: async (task) => {
      if (task.status === 'todo') {
        const saved = await get().updateTask(task.id, { status: 'in_progress' })
        // The row guard has already said what went wrong. Starting an interval on top of a row that
        // refused to move would put the two truths back together again.
        if (!saved) return
      }
      const closed = timedRowIds(get()).filter((id) => id !== task.id)
      // The press happened at an instant only this device has a clock for. Online, the server's now is
      // the one the ledger trusts and nothing is sent; away from the network, this reading is the whole
      // of what the interval is, because by the time the queue drains the press is hours past.
      const at = Date.now()
      if (offlineNow()) {
        try {
          await localDb.enqueueOutbox(queuedTodoItem(task.id, { op: 'timer-start', at }))
        } catch (error) {
          // A gesture that could not be queued has no record anywhere, so it is not painted: an indicator
          // counting hours that no replay will ever file is the silent failure this door exists to avoid.
          toastError(error)
          return
        }
        paintTimedRow(task.id, at)
        return
      }
      try {
        const { entry } = await api.todos.startTimer(task.id)
        paintTimedRow(entry.taskId, entry.startAt)
        await refreshServerRows([entry.taskId, ...closed])
      } catch (error) {
        toastError(error)
      }
    },
    /**
     * Stop this task's running interval, and nothing else.
     *
     * The status stays as it was: putting a task down is not finishing it, and the one door to `done` is
     * `completeTask`. The row is read back rather than adjusted because the closed span is the server's
     * to divide — an interval that crossed the account's midnight became several rows, and re-doing that
     * arithmetic here would be a second ledger.
     */
    stopTimer: async (id) => {
      const at = Date.now()
      if (offlineNow()) {
        try {
          await localDb.enqueueOutbox(queuedTodoItem(id, { op: 'timer-stop', at }))
        } catch (error) {
          toastError(error)
          return
        }
        // The row stops counting right here. What the span is finally divided into is the server's
        // ledger to say, on the pass that lands it — the same reason the online branch re-reads.
        paintTimedRow(id, null)
        return
      }
      try {
        await api.todos.stopTimer(id)
        paintTimedRow(id, null)
        await refreshServerRows([id])
      } catch (error) {
        toastError(error)
      }
    },
    recordFocusRun: async (run) => {
      try {
        await api.todos.recordFocus(run)
      } catch (error) {
        toastError(error)
      }
    },
  }
}
