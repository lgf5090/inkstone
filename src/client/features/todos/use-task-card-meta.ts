import { useMemo } from 'react'
import { t } from '../../lib/i18n'
import { formatTaskDuration } from '@shared/todos/duration'
import { isTaskDone, isTaskOpen } from '@shared/todos/status'
import { taskIsBlocked, type TaskList, type TodoTask } from '@shared/todos/model'
import { dueLabel } from './todo-ui'
import { taskColorOf } from './task-face'
import { ESTIMATE_BAR_FULL, descriptionPreview } from './task-card-support'

export function useTaskCardMeta({ task, lists, bounds, timezone }: {
  task: TodoTask
  lists: readonly TaskList[]
  bounds: { dayEnd: number; now: number }
  timezone: string
}) {
  const list = task.listId ? lists.find((entry) => entry.id === task.listId) ?? null : null
  // The row's colour identity: the task's own when it has one, its list's otherwise. The accent stays
  // the inbox's fallback here — a card's checkbox is the row's own mark — where the calendar, whose
  // chips sit beside other days' work, draws the neutral instead (`task-face.ts`).
  const colour = taskColorOf(task, lists)
  const due = dueLabel(task.dueAt, bounds, timezone, { allDay: task.dueAllDay, dueOn: task.dueOn })
  /**
   * The two questions the card used to ask with one boolean.
   *
   * `finished` is what the tick and the strikethrough claim — the reader did this — and `owed` is what
   * every affordance for work still on the plate keys off: the stopwatch, the reminder rows, the late
   * date painted in the danger colour. While `done` was the only way a row could stop being owed the
   * two were the same question and one literal answered both. Ask them apart and a row in neither set
   * — the shape an abandoned task will arrive with — is drawn as what it is: off the plate, unticked,
   * and not offered the controls of work the reader still has.
   */
  const finished = isTaskDone(task.status)
  const owed = isTaskOpen(task.status)
  const progress = task.stepTotal > 0 ? t('todo.steps.progress', { done: task.stepDone, total: task.stepTotal }) : null
  /**
   * The blockers that are still blockers.
   *
   * A finished predecessor is not something to wait for, and counting it would keep a row marked as
   * waiting after the thing it was waiting on had been done — which is the one moment the mark has to
   * come off. The status travels on the ref for exactly this reason, so no extra read is needed here.
   */
  const waitingOn = task.dependsOn.filter((entry) => !isTaskDone(entry.status))
  const blocked = taskIsBlocked(task) && owed
  /**
   * The note in the row's own words, read once per note.
   *
   * Held against the description rather than recomputed, because a row redraws for reasons the note has
   * nothing to do with — the minute the clock crossed, another row being picked for a batch.
   */
  const notes = useMemo(() => descriptionPreview(task.description), [task.description])
  /**
   * What this row's ledger says, and what it can be made to say.
   *
   * Three readings, none of them stored twice: the plan the reader made, the closed intervals the
   * ledger holds, and the instant of the one interval still running. The chip is shown when either
   * number means something, and the bar under a *tracked* row is the only one of the three that is
   * allowed to be seen moving — which is why it is the running row alone that wears it.
   */
  const estimateMs = task.timeEstimateMs ?? null
  const spentMs = task.timeSpentMs ?? 0
  const runningSince = task.runningSince ?? null
  /** Whether this row is the one interval the account is running. */
  const timed = runningSince !== null
  // The chip is the only door to a plan that is not the editor, so it is always on the row: a task
  // with neither an estimate nor logged time still has to be able to acquire its first one.
  // What that state shows is the hourglass alone — an empty label would read as a rendering bug.
  const timeLabel = estimateMs === null
    ? (spentMs > 0 ? formatTaskDuration(spentMs) : '')
    : `${formatTaskDuration(spentMs)} / ${formatTaskDuration(estimateMs)}`
  /** How far a tracked row has gone through its plan, as the share of the bar that is filled. */
  const estimateProgress = runningSince === null || estimateMs === null || estimateMs <= 0
    ? null
    : Math.min(ESTIMATE_BAR_FULL, Math.round(((spentMs + Math.max(0, bounds.now - runningSince)) / estimateMs) * ESTIMATE_BAR_FULL))
  return { list, colour, due, finished, owed, progress, waitingOn, blocked, notes, estimateMs, spentMs, runningSince, timed, timeLabel, estimateProgress }
}
