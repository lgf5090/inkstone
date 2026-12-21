import type { StoreApi } from 'zustand'
import type { AssistantState } from './assistant-store-types'

let bound: StoreApi<AssistantState> | null = null

export function bindAssistantStore(store: StoreApi<AssistantState>): void {
  bound = store
}

export function assistantStore(): StoreApi<AssistantState> {
  if (!bound) throw new Error('Assistant store is not bound yet')
  return bound
}
