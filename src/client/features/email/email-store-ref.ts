import type { StoreApi } from 'zustand'
import type { EmailState } from './email-store-support'

let bound: StoreApi<EmailState> | null = null

export function bindEmailStore(store: StoreApi<EmailState>): void {
  bound = store
}

export function emailStore(): StoreApi<EmailState> {
  if (!bound) throw new Error('Email store is not bound yet')
  return bound
}
