/** Todo store error reporting and revision-conflict resolution. */
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { type TodoTask } from '@shared/todos/model'
import type { TodosState } from './todos-store-types'
import { inFinishedPage } from './todos-store-rows'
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
