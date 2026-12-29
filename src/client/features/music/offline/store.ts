import type { MusicTrack } from '@shared/music/model'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { logger } from '../logger'

const DB_NAME = 'inkstone-music-offline'
const DB_VERSION = 1
const META_STORE = 'meta'
const AUDIO_STORE = 'audio'
const MAX_TRACK_BYTES = 256 * 1024 * 1024
const FALLBACK_LIMIT_MB = 512
const objectUrls = new Map<string, string>()
const liveObjectUrls = new Set<string>()
let databasePromise: Promise<IDBDatabase> | null = null
/** Bytes currently reserved by concurrent in-flight stream saves; released on settle. */
let reservedDownloadBytes = 0

export interface OfflineTrackMeta {
  key: string
  userId: string
  trackId: string
  track: MusicTrack
  mime: string
  size: number
  sha256: string
  savedAt: number
  lastPlayedAt: number
  pinned: boolean
}

interface OfflineAudioRecord {
  key: string
  blob: Blob
}

export type OfflineStorageErrorCode = 'quota' | 'unsupported' | 'preview' | 'invalid' | 'offline'

export class OfflineStorageError extends Error {
  constructor(readonly code: OfflineStorageErrorCode, message: string) {
    super(message)
    this.name = 'OfflineStorageError'
  }
}

export function offlineKey(userId: string, trackId: string): string {
  if (!userId || !trackId || userId.length > 200 || trackId.length > 200) {
    throw new OfflineStorageError('invalid', 'A user and track id are required')
  }
  return `${userId}:${trackId}`
}

export function offlineUsage(items: readonly OfflineTrackMeta[]): number {
  return items.reduce((total, item) => total + item.size, 0)
}

export async function validateOfflineBlob(blob: Blob, mime: string): Promise<void> {
  if (blob.size <= 0 || blob.size > MAX_TRACK_BYTES) {
    throw new OfflineStorageError('invalid', 'The audio file is empty or too large')
  }
  if (!mime.toLowerCase().startsWith('audio/') && mime.toLowerCase() !== 'application/octet-stream') {
    throw new OfflineStorageError('invalid', 'The response is not an audio file')
  }
  const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  const text = String.fromCharCode(...header)
  const framed = header[0] === 0xff && (header[1]! & 0xe0) === 0xe0
  const valid = text.startsWith('ID3')
    || text.startsWith('fLaC')
    || text.startsWith('OggS')
    || (text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE')
    || (text.startsWith('FORM') && text.slice(8, 12) === 'AIFF')
    || text.slice(4, 8) === 'ftyp'
    || text.startsWith('\u001aE\u00df\u00a3')
    || framed
  if (!valid) throw new OfflineStorageError('invalid', 'The response does not contain a supported audio file')
}

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new OfflineStorageError('unsupported', 'Offline music storage is not available'))
  }
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(META_STORE)) {
        const meta = database.createObjectStore(META_STORE, { keyPath: 'key' })
        meta.createIndex('userId', 'userId', { unique: false })
      }
      if (!database.objectStoreNames.contains(AUDIO_STORE)) {
        database.createObjectStore(AUDIO_STORE, { keyPath: 'key' })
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
    request.onerror = () => reject(request.error ?? new Error('Offline music storage could not be opened'))
    request.onblocked = () => reject(new OfflineStorageError('unsupported', 'Offline music storage is blocked by another tab'))
  })
  return databasePromise
}

async function readAll<T>(storeName: string): Promise<T[]> {
  const database = await openDatabase()
  return new Promise<T[]>((resolve, reject) => {
    const request = database.transaction(storeName, 'readonly').objectStore(storeName).getAll()
    request.onsuccess = () => resolve(request.result as T[])
    request.onerror = () => reject(request.error ?? new Error('Offline music storage could not be read'))
  })
}

async function readOne<T>(storeName: string, key: string): Promise<T | undefined> {
  const database = await openDatabase()
  return new Promise<T | undefined>((resolve, reject) => {
    const request = database.transaction(storeName, 'readonly').objectStore(storeName).get(key)
    request.onsuccess = () => resolve(request.result as T | undefined)
    request.onerror = () => reject(request.error ?? new Error('Offline music storage could not be read'))
  })
}

async function writeRecords(write: (transaction: IDBTransaction) => void): Promise<void> {
  const database = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction([META_STORE, AUDIO_STORE], 'readwrite')
    write(transaction)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline music storage could not be written'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Offline music storage write was aborted'))
  })
}

async function blobSha256Hex(blob: Blob): Promise<string> {
  return bytesToHex(sha256(new Uint8Array(await blob.arrayBuffer())))
}

async function resolveLimitBytes(limitBytes?: number): Promise<number> {
  if (limitBytes !== undefined && Number.isFinite(limitBytes) && limitBytes > 0) return limitBytes
  try {
    const { useMusicSettings } = await import('../store/settings')
    const limitMb = useMusicSettings.getState().local.offlineLimitMb
    return limitMb > 0 ? limitMb * 1024 * 1024 : FALLBACK_LIMIT_MB * 1024 * 1024
  } catch (error) {
    logger.warn('music/offline/store', '[inkstone] Offline limit preference could not be read; using default:', error)
    return FALLBACK_LIMIT_MB * 1024 * 1024
  }
}

async function browserEstimateSafe(): Promise<StorageEstimate | null> {
  try {
    return await offlineStorageEstimate()
  } catch (error) {
    // Storage estimates are advisory; the IndexedDB transaction itself enforces real quota errors.
    logger.warn('music/offline/store', '[inkstone] Browser storage estimate failed:', error)
    return null
  }
}

function revokeCachedUrl(key: string): void {
  const url = objectUrls.get(key)
  if (!url) return
  objectUrls.delete(key)
  liveObjectUrls.delete(url)
  URL.revokeObjectURL(url)
}

/** True only while this cache still holds a live, non-revoked object URL of that exact value. */
export function isLiveOfflineUrl(url: string): boolean {
  return liveObjectUrls.has(url)
}

export async function touchOfflineTrack(key: string): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(META_STORE, 'readwrite')
    const store = transaction.objectStore(META_STORE)
    const request = store.get(key)
    request.onsuccess = () => {
      const meta = request.result as OfflineTrackMeta | undefined
      if (meta) store.put({ ...meta, lastPlayedAt: Date.now() })
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline playback time could not be saved'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Offline playback time update was aborted'))
  })
}

export async function listOfflineTracks(userId: string): Promise<OfflineTrackMeta[]> {
  if (!userId) return []
  const items = (await readAll<OfflineTrackMeta>(META_STORE)).filter((item) => item.userId === userId)
  return items.sort((left, right) => right.savedAt - left.savedAt)
}

/** Wipes every cached offline audio and metadata record for all users on this device. */
export async function clearAllOfflineTracks(): Promise<number> {
  const items = await readAll<OfflineTrackMeta>(META_STORE)
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction([META_STORE, AUDIO_STORE], 'readwrite')
    transaction.objectStore(META_STORE).clear()
    transaction.objectStore(AUDIO_STORE).clear()
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline music cache could not be cleared'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Offline music cache clear was aborted'))
  })
  revokeOfflineUrls()
  return items.length
}

/**
 * Save metadata and audio in one readwrite transaction, evicting unpinned least-played rows first.
 * Eviction URLs are only revoked and the overwritten URL dropped once the transaction commits.
 */
async function saveOfflineTrackData(
  userId: string,
  track: MusicTrack,
  blob: Blob,
  mime: string,
  limitBytes: number | undefined,
  hashHex?: string,
  otherReservedBytes: () => number = () => 0,
): Promise<OfflineTrackMeta> {
  const key = offlineKey(userId, track.id)
  const resolvedLimit = await resolveLimitBytes(limitBytes)
  const digest = hashHex ?? await blobSha256Hex(blob)
  const estimate = await browserEstimateSafe()
  const database = await openDatabase()

  const savePromise = new Promise<OfflineTrackMeta>((resolve, reject) => {
    const transaction = database.transaction([META_STORE, AUDIO_STORE], 'readwrite')
    const metaStore = transaction.objectStore(META_STORE)
    const audioStore = transaction.objectStore(AUDIO_STORE)
    let evictedKeys: string[] = []
    let savedMeta: OfflineTrackMeta | null = null
    let abortReason: Error | null = null

    const request = metaStore.getAll()
    request.onsuccess = () => {
      const all = (request.result as OfflineTrackMeta[] | undefined) ?? []
      const items = all.filter((item) => item.userId === userId)
      const previous = items.find((item) => item.key === key)
      const usageWithoutTarget = offlineUsage(items) - (previous?.size ?? 0)
      const effectiveLimit = Math.max(0, resolvedLimit - otherReservedBytes())
      const unpinnedCandidates = items
        .filter((item) => item.key !== key && item.pinned !== true)
        .sort((left, right) => (left.lastPlayedAt - right.lastPlayedAt) || (left.savedAt - right.savedAt))

      const evicted: OfflineTrackMeta[] = []
      let projectedUsage = usageWithoutTarget + blob.size
      for (const candidate of unpinnedCandidates) {
        if (projectedUsage <= effectiveLimit) break
        evicted.push(candidate)
        projectedUsage -= candidate.size
      }

      const reclaimedBytes = offlineUsage(evicted)
      const browserShort = estimate?.quota != null && estimate.usage != null
        ? estimate.usage - reclaimedBytes + blob.size > estimate.quota
        : false
      if (projectedUsage > effectiveLimit || browserShort) {
        abortReason = new OfflineStorageError('quota', projectedUsage > effectiveLimit
          ? 'Pinned offline tracks leave too little space; unpin tracks to free space'
          : 'The browser storage quota is too small for this offline track')
        transaction.abort()
        return
      }

      for (const victim of evicted) {
        evictedKeys.push(victim.key)
        metaStore.delete(victim.key)
        audioStore.delete(victim.key)
      }
      savedMeta = {
        key,
        userId,
        trackId: track.id,
        track,
        mime,
        size: blob.size,
        sha256: digest,
        savedAt: Date.now(),
        lastPlayedAt: previous?.lastPlayedAt ?? Date.now(),
        pinned: previous?.pinned ?? false,
      }
      audioStore.put({ key, blob } satisfies OfflineAudioRecord)
      metaStore.put(savedMeta)
    }

    transaction.oncomplete = () => {
      if (!savedMeta) {
        reject(new Error('Offline music transaction finished without a saved record'))
        return
      }
      for (const evictedKey of evictedKeys) revokeCachedUrl(evictedKey)
      revokeCachedUrl(key)
      resolve(savedMeta)
    }
    const fail = (): void => {
      reject(abortReason ?? transaction.error ?? new Error('Offline music storage could not be written'))
    }
    transaction.onerror = fail
    transaction.onabort = fail
  })

  try {
    return await savePromise
  } catch (error) {
    if (error instanceof OfflineStorageError) throw error
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new OfflineStorageError('quota', 'The browser rejected the save because its storage quota is full')
    }
    throw error
  }
}

export async function saveOfflineTrack(
  userId: string,
  track: MusicTrack,
  blob: Blob,
  mime: string,
  limitBytes?: number,
): Promise<OfflineTrackMeta> {
  await validateOfflineBlob(blob, mime)
  return saveOfflineTrackData(userId, track, blob, mime, limitBytes)
}

export async function saveOfflineTrackFromStream(
  userId: string,
  track: MusicTrack,
  url: string,
  limitBytes?: number,
): Promise<OfflineTrackMeta> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new OfflineStorageError('offline', 'Connect to the internet before saving a track for offline playback')
  }
  const resolvedLimit = await resolveLimitBytes(limitBytes)
  const response = await fetch(url, { credentials: 'same-origin' })
  if (!response.ok) throw new OfflineStorageError('invalid', 'The track could not be downloaded')
  if (response.headers.get('x-music-free-trial') === '1') {
    throw new OfflineStorageError('preview', 'Preview clips cannot be saved for offline playback')
  }
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? 'application/octet-stream'
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MAX_TRACK_BYTES || declared > resolvedLimit) {
    throw new OfflineStorageError('quota', 'The track is larger than the available offline music limit')
  }

  if (!response.body) {
    const buffer = await response.arrayBuffer()
    const blob = new Blob([buffer], { type: mime })
    await validateOfflineBlob(blob, mime)
    return saveOfflineTrackData(userId, track, blob, mime, resolvedLimit, bytesToHex(sha256(new Uint8Array(buffer))))
  }

  const reader = response.body.getReader()
  const hasher = sha256.create()
  const chunks: ArrayBuffer[] = []
  let size = 0
  let reserved = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      reserved += value.byteLength
      reservedDownloadBytes += value.byteLength
      if (size > MAX_TRACK_BYTES || size > resolvedLimit) {
        await reader.cancel()
        throw new OfflineStorageError('quota', 'The track is larger than the available offline music limit')
      }
      hasher.update(value)
      // Copy each small chunk once into an exact ArrayBuffer; never materialize the whole file again.
      chunks.push(Uint8Array.from(value).buffer)
    }
    const blob = new Blob(chunks, { type: mime })
    await validateOfflineBlob(blob, mime)
    const digest = bytesToHex(hasher.digest())
    return await saveOfflineTrackData(
      userId,
      track,
      blob,
      mime,
      resolvedLimit,
      digest,
      () => reservedDownloadBytes - reserved,
    )
  } finally {
    reader.releaseLock()
    reservedDownloadBytes -= reserved
  }
}

export async function getOfflinePlaybackUrl(userId: string, trackId: string): Promise<string | null> {
  const key = offlineKey(userId, trackId)
  const cached = objectUrls.get(key)
  if (cached) {
    await touchOfflineTrack(key)
    return cached
  }
  const record = await readOne<OfflineAudioRecord>(AUDIO_STORE, key)
  if (!record?.blob) return null
  const url = URL.createObjectURL(record.blob)
  objectUrls.set(key, url)
  liveObjectUrls.add(url)
  await touchOfflineTrack(key)
  return url
}

export async function getOfflineBlob(userId: string, trackId: string): Promise<Blob | null> {
  const record = await readOne<OfflineAudioRecord>(AUDIO_STORE, offlineKey(userId, trackId))
  return record?.blob ?? null
}

export async function setOfflinePinned(userId: string, trackId: string, pinned: boolean): Promise<void> {
  const key = offlineKey(userId, trackId)
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(META_STORE, 'readwrite')
    const store = transaction.objectStore(META_STORE)
    const request = store.get(key)
    request.onsuccess = () => {
      const meta = request.result as OfflineTrackMeta | undefined
      if (meta) store.put({ ...meta, pinned, lastPlayedAt: Date.now() })
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline track could not be updated'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Offline track update was aborted'))
  })
}

export async function removeOfflineTrack(userId: string, trackId: string): Promise<void> {
  const key = offlineKey(userId, trackId)
  await writeRecords((transaction) => {
    transaction.objectStore(AUDIO_STORE).delete(key)
    transaction.objectStore(META_STORE).delete(key)
  })
  revokeCachedUrl(key)
}

export function revokeOfflineUrls(userId?: string): void {
  for (const [key, url] of objectUrls) {
    if (userId && !key.startsWith(`${userId}:`)) continue
    objectUrls.delete(key)
    liveObjectUrls.delete(url)
    URL.revokeObjectURL(url)
  }
}

export async function offlineStorageEstimate(): Promise<StorageEstimate | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null
  return navigator.storage.estimate()
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false
  return navigator.storage.persist()
}
