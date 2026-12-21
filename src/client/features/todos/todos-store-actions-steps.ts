
import { api } from '../../lib/api'
import type { TodosState } from './todos-store-types'
import { toastError } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

export function createTodoStepActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'addStep' | 'updateStep' | 'removeStep' | 'reloadSteps'> {
  return {
    addStep: async (taskId, text) => {
      try {
        const { step } = await api.todos.addStep(taskId, text)
        void get().reloadSteps(taskId)
        return step
      } catch (error) {
        toastError(error)
        return null
      }
    },
    updateStep: async (taskId, stepId, patch) => {
      try {
        await api.todos.updateStep(taskId, stepId, patch)
        void get().reloadSteps(taskId)
      } catch (error) {
        toastError(error)
      }
    },
    removeStep: async (taskId, stepId) => {
      try {
        await api.todos.removeStep(taskId, stepId)
        void get().reloadSteps(taskId)
      } catch (error) {
        toastError(error)
      }
    },
    /** Re-reads one task so its step counts match the rows the detail panel is showing. */
    reloadSteps: async (taskId: string) => {
      try {
        const { task } = await api.todos.get(taskId)
        set((state) => ({
          tasks: state.tasks.map((entry) => (entry.id === taskId ? task : entry)),
          completed: state.completed.map((entry) => (entry.id === taskId ? task : entry)),
        }))
      } catch (error) {
        toastError(error)
      }
    },
  }
}
