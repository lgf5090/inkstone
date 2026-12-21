
import { pushTodoTaskAddress, readTodoAddress, replaceTodoTaskAddress } from './todo-address'
import type { TodosState } from './todos-store-types'
import { viewSelection } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

export function createTodoSelectionActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'select' | 'toggleSelected' | 'clearSelection' | 'openEditor' | 'closeEditor' | 'openListEditor' | 'closeListEditor'> {
  return {
    select: (id) => set({ selectedId: id }),
    toggleSelected: (id) => set((state) => {
      const next = new Set(state.selectedIds)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return { selectedIds: next }
    }),
    clearSelection: () => set({ selectedIds: new Set<string>() }),
    openEditor: (draft) => {
      set({ editorOpen: true, draft })
      // An existing task has an address of its own, so opening its panel goes there: what the reader can
      // copy out of the bar is the task they are looking at, and back closes the panel. A draft for a new
      // task names no task, so it takes the previous one out of the bar instead of leaving it claiming the
      // screen the panel has stopped being.
      if (draft.id) pushTodoTaskAddress(draft.id, viewSelection(get()))
      else if (readTodoAddress().taskId) replaceTodoTaskAddress(viewSelection(get()))
    },
    closeEditor: () => {
      set({ editorOpen: false, draft: null })
      // The task screen is left behind rather than pushed: a back button after a close should go to where
      // the reader came from, not to a panel they just shut.
      if (readTodoAddress().taskId) replaceTodoTaskAddress(viewSelection(get()))
    },
    openListEditor: (list = null) => set({ listEditor: { open: true, list } }),
    closeListEditor: () => set({ listEditor: { open: false, list: null } }),
  }
}
