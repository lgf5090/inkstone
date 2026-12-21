/** Todo undo toast window and inverse-action state. */
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import type { TodosState } from './todos-store-types'
import { toastError } from './todos-store-errors'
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
