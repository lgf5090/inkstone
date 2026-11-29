import { del, get, set } from 'idb-keyval'

export interface InknoteDraftRecord {
  content: string
  baseRev: number
  savedAt: number
  offline: boolean
}

function fallbackKey(key: string): string {
  return key.startsWith('inknote-draft:') ? key : `inknote-draft:${key}`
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
  const stored = await get<InknoteDraftRecord>(key)
  if (stored) return stored
  const legacy = readFallback(key)
  if (legacy) await set(key, legacy)
  return legacy
}

export async function writeInknoteDraft(key: string, draft: InknoteDraftRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') {
    localStorage.setItem(fallbackKey(key), JSON.stringify(draft))
    return
  }
  await set(key, draft)
}

export async function deleteInknoteDraft(key: string): Promise<void> {
  if (typeof indexedDB !== 'undefined') await del(key)
  try { localStorage.removeItem(fallbackKey(key)) } catch { /* storage may be unavailable */ }
}
