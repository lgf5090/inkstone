/**
 * Bounded IndexedDB cache for offline beat analyses, plus a synchronous memory mirror so transition
 * scheduling can read the latest result without awaiting storage on every tick.
 */
import type { BeatAnalysis } from './beat-analysis'
import { logger } from '../logger'

const DB_NAME = 'inkstone-music-beat-analysis'
const DB_VERSION = 1
const STORE_NAME = 'analysis'
const CACHE_LIMIT = 120

export interface BeatAnalysisCacheEntry {
  trackId: string
  updatedAt: number
  analyzedAt: number
  analysis: BeatAnalysis
}

const memory = new Map<string, BeatAnalysisCacheEntry>()
let databasePromise: Promise<IDBDatabase> | null = null

function cacheKey(trackId: string, updatedAt: number): string {
  return `${trackId}:${updatedAt}`
}

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB is not available'))
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'trackId' })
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
    request.onerror = () => reject(request.error ?? new Error('Beat analysis cache could not be opened'))
    request.onblocked = () => reject(new Error('Beat analysis cache is blocked by another tab'))
  })
  return databasePromise
}

export function getCachedBeatAnalysisSync(trackId: string, updatedAt: number): BeatAnalysis | null {
  return memory.get(cacheKey(trackId, updatedAt))?.analysis ?? null
}

export async function loadBeatAnalysis(trackId: string, updatedAt: number): Promise<BeatAnalysis | null> {
  const key = cacheKey(trackId, updatedAt)
  const hit = memory.get(key)
  if (hit) return hit.analysis
  if (typeof indexedDB === 'undefined') return null
  try {
    const database = await openDatabase()
    const entry = await new Promise<BeatAnalysisCacheEntry | undefined>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(trackId)
      request.onsuccess = () => resolve(request.result as BeatAnalysisCacheEntry | undefined)
      request.onerror = () => reject(request.error ?? new Error('Beat analysis cache read failed'))
    })
    if (!entry || entry.updatedAt !== updatedAt) return null
    memory.set(key, entry)
    return entry.analysis
  } catch (error) {
    // Cache reads are an optimization; a storage-denied browser recomputes or falls back normally.
    logger.debug('music/beat-analysis-cache', '[inkstone] Beat analysis cache read failed:', error)
    return null
  }
}

export async function saveBeatAnalysis(
  trackId: string,
  updatedAt: number,
  analysis: BeatAnalysis,
): Promise<BeatAnalysisCacheEntry> {
  const entry: BeatAnalysisCacheEntry = { trackId, updatedAt, analyzedAt: Date.now(), analysis }
  memory.set(cacheKey(trackId, updatedAt), entry)
  const keys = [...memory.keys()]
  for (const stale of keys.slice(0, Math.max(0, keys.length - CACHE_LIMIT))) memory.delete(stale)
  if (typeof indexedDB === 'undefined') return entry
  try {
    const database = await openDatabase()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      store.put(entry)
      const all = store.getAll()
      all.onsuccess = () => {
        const rows = (all.result as BeatAnalysisCacheEntry[]).sort((left, right) => right.analyzedAt - left.analyzedAt)
        for (const row of rows.slice(CACHE_LIMIT)) store.delete(row.trackId)
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Beat analysis cache write failed'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Beat analysis cache write aborted'))
    })
  } catch (error) {
    // Memory cache already holds the result; persistent caching is best-effort.
    logger.debug('music/beat-analysis-cache', '[inkstone] Beat analysis cache write failed:', error)
  }
  return entry
}

export async function clearBeatAnalysisCache(): Promise<void> {
  memory.clear()
  if (typeof indexedDB === 'undefined') return
  try {
    const database = await openDatabase()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).clear()
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Beat analysis cache clear failed'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Beat analysis cache clear aborted'))
    })
  } catch (error) {
    logger.debug('music/beat-analysis-cache', '[inkstone] Beat analysis cache clear failed:', error)
  }
}
