import { XGET_CATEGORIES, type XgetCategory } from '@shared/development/xget/types'

const KEY_PREFIX = 'inkstone.development.xget.prefs'

function storageKey(userId: string): string {
  return `${KEY_PREFIX}.${userId}`
}

function isCategory(value: unknown): value is XgetCategory {
  return typeof value === 'string' && XGET_CATEGORIES.includes(value as XgetCategory)
}

export function loadXgetCategory(userId: string | null | undefined): XgetCategory | null {
  if (!userId || typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const category = (parsed as { category?: unknown }).category
    return isCategory(category) ? category : null
  } catch (error) {
    console.warn('[inkstone] Xget preferences could not be read:', error)
    return null
  }
}

export function saveXgetCategory(userId: string | null | undefined, category: XgetCategory): void {
  if (!userId || typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify({ category }))
  } catch (error) {
    console.warn('[inkstone] Xget preferences could not be saved:', error)
  }
}
