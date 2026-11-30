import { createStore, del, get, set } from 'idb-keyval'
import { CLIENT_DATABASE_NAME } from '../../lib/runtime'
import { useSession } from '../../store/session'

export interface InknoteDraftRecord {
  content: string
  baseRev: number
  savedAt: number
  offline: boolean
}

const store = createStore(CLIENT_DATABASE_NAME, 'kv')

function scopedKey(key: string): string {
  const userId = useSession.getState().user?.id
  return userId ? `user:${userId}:${key}` : key
}

function fallbackKey(key: string): string {
  const scoped = scopedKey(key)
  return scoped.startsWith('inknote-draft:') ? scoped : `inknote-draft:${scoped}`
}

function readFallback(key: string): InknoteDraftRecord | null {
  try {
    const raw = localStorage.getItem(fallbackKey(key))
    return raw ? JSON.parse(raw) as InknoteDraftRecord : null
  } catch {
    return null
  }
}

export async function readInknoteDraft(key: string): Promise<InknoteDraftRecord | null> {
  if (typeof indexedDB === 'undefined') return readFallback(key)
  const stored = await get<InknoteDraftRecord>(scopedKey(key), store)
  if (stored) return stored
  const legacy = readFallback(key)
  if (legacy) await set(scopedKey(key), legacy, store)
  return legacy
}

export async function writeInknoteDraft(key: string, draft: InknoteDraftRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') {
    localStorage.setItem(fallbackKey(key), JSON.stringify(draft))
    return
  }
  await set(scopedKey(key), draft, store)
}

export async function deleteInknoteDraft(key: string): Promise<void> {
  if (typeof indexedDB !== 'undefined') await del(scopedKey(key), store)
  try { localStorage.removeItem(fallbackKey(key)) } catch { /* storage may be unavailable */ }
}
