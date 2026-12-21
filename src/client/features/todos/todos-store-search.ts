/** Todo search debounce timer scheduling. */
import type { TodosState } from './todos-store-types'
import { SEARCH_DEBOUNCE_MS } from './todos-store-view'
let searchTimer: ReturnType<typeof setTimeout> | null = null

/** Ask for the listing a beat after the last keystroke, so typing is not one query per character. */
export function scheduleListing(get: () => TodosState): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { void get().load() }, SEARCH_DEBOUNCE_MS)
}
