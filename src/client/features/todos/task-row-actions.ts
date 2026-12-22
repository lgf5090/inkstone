import { useMemo } from 'react'
import type { TodoTask } from '@shared/todos/model'
import { useTodos } from './store'
import type { TaskMoveControls } from './task-card-support'
import type { TaskQuadrantControls } from './task-menu'

/**
 * The presses a row answers to, taken from the store once for the page rather than written per row.
 *
 * `TaskCard` takes its presses as zero-argument closures, so a listing that wrote them at the call site
 * handed a memoised row a new prop on every parent render and the memo never got to answer (M-08). One
 * of these objects is built per listing, and its identity moves only when something a row would really
 * draw differently moves with it.
 */
export interface TaskRowActions {
  /** Open the task itself — the row's whole-body press. */
  open: (task: TodoTask) => void
  /** Set the star to the other thing it is. */
  star: (task: TodoTask) => void
  /**
   * The manual-order controls, or nothing where the page's order is not the reader's: the plan groups by
   * day and an explicit sort has its own.
   */
  moveFor?: (task: TodoTask) => TaskMoveControls | null
  /** The matrix answers, or nothing where the screen is not a matrix. */
  quadrantFor?: (task: TodoTask) => TaskQuadrantControls | undefined
  /** Take this row out of today. Only the today screen has a plan to take a task out of. */
  unplan?: (task: TodoTask) => void
  /** Whether `unplan` would really take the row off this screen, which narrows the button further. */
  canUnplan?: (task: TodoTask) => boolean
  /** Fold or unfold one row's children. Listing state: it writes nothing and costs no request. */
  toggleCollapsed?: (id: string) => void
}

/** The page's own `TaskRowActions`, bound to the store's writes and to whatever order it keeps. */
export function useTaskRowActions(order: {
  moveFor?: (task: TodoTask) => TaskMoveControls | null
  quadrantFor?: (task: TodoTask) => TaskQuadrantControls | undefined
  unplan?: (task: TodoTask) => void
  canUnplan?: (task: TodoTask) => boolean
} = {}): TaskRowActions {
  const openEditor = useTodos((state) => state.openEditor)
  const updateTask = useTodos((state) => state.updateTask)
  const toggleCollapsed = useTodos((state) => state.toggleTaskCollapsed)
  const { moveFor, quadrantFor, unplan, canUnplan } = order
  return useMemo(() => ({
    open: (task: TodoTask) => { openEditor({ id: task.id }) },
    star: (task: TodoTask) => { void updateTask(task.id, { starred: !task.starred }) },
    moveFor,
    quadrantFor,
    unplan,
    canUnplan,
    toggleCollapsed,
  }), [openEditor, updateTask, moveFor, quadrantFor, unplan, canUnplan, toggleCollapsed])
}


