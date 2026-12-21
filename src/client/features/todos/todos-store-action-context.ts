import type { TodosState } from './todos-store-types'

/** Store writer exposed to todo action factories. */
export type TodoStoreSet = (partial: Partial<TodosState> | ((state: TodosState) => Partial<TodosState>)) => void
/** Store reader exposed to todo action factories. */
export type TodoStoreGet = () => TodosState
