/**
 * Template favourites, kept on this device.
 *
 * A favourite is a bookmark in the store, not data the server has any use for; keeping it in
 * localStorage means starring a template costs nothing and survives a reload. The store is small
 * (ids only), and a malformed entry is dropped rather than breaking every screen that asks.
 */
import { useSyncExternalStore } from 'react'
import { currentStorageScope, scopedStorageKey } from './storage-scope'

const STORAGE_KEY = 'inkstone:cloudflare:favorites'
const listeners = new Set<() => void>()
let loadedScope: string | null = null
let ids: Set<string> = new Set()

function load(scope: string): Set<string> {
  try {
    const raw = localStorage.getItem(scopedStorageKey(STORAGE_KEY, scope))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Re-reads storage when the signed-in reader changed since the last call. */
function idsForCurrentReader(): Set<string> {
  const scope = currentStorageScope()
  if (scope !== loadedScope) {
    loadedScope = scope
    ids = load(scope)
  }
  return ids
}

function persist(): void {
  try {
    localStorage.setItem(scopedStorageKey(STORAGE_KEY, loadedScope ?? currentStorageScope()), JSON.stringify([...ids].sort()))
  } catch {
    // A full quota leaves the in-memory set correct for this tab; the next write may succeed.
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function isFavorite(id: string): boolean {
  return idsForCurrentReader().has(id)
}

export function toggleFavorite(id: string): boolean {
  const current = idsForCurrentReader()
  if (current.has(id)) current.delete(id)
  else current.add(id)
  persist()
  return current.has(id)
}

export function useFavorite(id: string): [boolean, () => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => (idsForCurrentReader().has(id) ? 1 : 0),
    () => (idsForCurrentReader().has(id) ? 1 : 0),
  )
  return [value === 1, () => { toggleFavorite(id) }]
}

export function useFavoriteCount(): number {
  return useSyncExternalStore(subscribe, () => idsForCurrentReader().size, () => idsForCurrentReader().size)
}

export function favoriteIds(): string[] {
  return [...idsForCurrentReader()]
}