/**
 * Local, bounded history of song-recognition attempts.
 *
 * Only the reader's browser keeps these entries (IndexedDB, newest 50) so reopening the dialog can
 * replay candidates without another microphone capture or upload. Audio clips and fingerprints are
 * never stored, only the server response and which input produced it.
 */
import type { MusicRecognizeResponse } from '@shared/music/recognize'

export const RECOGNIZE_HISTORY_LIMIT = 50
const DB_NAME = 'inkstone-music-recognize-history'
const DB_VERSION = 1
const STORE_NAME = 'history'

export type RecognizeHistorySource = 'microphone' | 'current' | 'file'

export interface RecognizeHistoryEntry {
  id: string
  recognizedAt: number
  source: RecognizeHistorySource
  result: MusicRecognizeResponse
}

let databasePromise: Promise<IDBDatabase> | null = null
let lastRecognizedAt = 0

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment'))
  }
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => {
        database.close()
        databasePromise = null
      }
      resolve(database)
    }
    request.onerror = () => reject(request.error ?? new Error('Recognition history storage could not be opened'))
    request.onblocked = () => reject(new Error('Recognition history storage is blocked by another tab'))
  })
  return databasePromise
}

function sortNewestFirst(entries: readonly RecognizeHistoryEntry[]): RecognizeHistoryEntry[] {
  return [...entries].sort((left, right) => right.recognizedAt - left.recognizedAt)
}

function newHistoryId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
  return `recognize-${Date.now()}-${random}`
}

export async function listRecognizeHistory(): Promise<RecognizeHistoryEntry[]> {
  const database = await openDatabase()
  return await new Promise<RecognizeHistoryEntry[]>((resolve, reject) => {
    const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll()
    request.onsuccess = () => resolve(sortNewestFirst(request.result as RecognizeHistoryEntry[]).slice(0, RECOGNIZE_HISTORY_LIMIT))
    request.onerror = () => reject(request.error ?? new Error('Recognition history could not be read'))
  })
}

export async function saveRecognizeHistory(
  result: MusicRecognizeResponse,
  source: RecognizeHistorySource,
): Promise<RecognizeHistoryEntry> {
  const recognizedAt = Math.max(Date.now(), lastRecognizedAt + 1)
  lastRecognizedAt = recognizedAt
  const entry: RecognizeHistoryEntry = {
    id: newHistoryId(),
    recognizedAt,
    source,
    result,
  }
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    const store = transaction.objectStore(STORE_NAME)
    store.put(entry)
    const all = store.getAll()
    all.onsuccess = () => {
      const rows = sortNewestFirst(all.result as RecognizeHistoryEntry[])
      for (const row of rows.slice(RECOGNIZE_HISTORY_LIMIT)) store.delete(row.id)
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Recognition history could not be saved'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Recognition history save was aborted'))
  })
  return entry
}

export async function clearRecognizeHistory(): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).clear()
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Recognition history could not be cleared'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Recognition history clear was aborted'))
  })
}
