import type { StoreApi } from 'zustand'
import type { TodosState } from './todos-store-types'

let bound: StoreApi<TodosState> | null = null

export function bindTodosStore(store: StoreApi<TodosState>): void {
  bound = store
}

export function todosStore(): StoreApi<TodosState> {
  if (!bound) throw new Error('Todos store is not bound yet')
  return bound
}
