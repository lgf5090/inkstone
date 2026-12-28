import type { MusicTrack } from '@shared/music/model'

const DB_NAME = 'inkstone-music-offline'
const DB_VERSION = 1
const META_STORE = 'meta'
const AUDIO_STORE = 'audio'
const MAX_TRACK_BYTES = 256 * 1024 * 1024
const objectUrls = new Map<string, string>()
let databasePromise: Promise<IDBDatabase> | null = null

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

async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

async function touchOfflineTrack(key: string): Promise<void> {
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

export async function saveOfflineTrack(
  userId: string,
  track: MusicTrack,
  blob: Blob,
  mime: string,
  limitBytes: number,
): Promise<OfflineTrackMeta> {
  const key = offlineKey(userId, track.id)
  await validateOfflineBlob(blob, mime)
  const items = await listOfflineTracks(userId)
  const previous = items.find((item) => item.key === key)
  const nextUsage = offlineUsage(items) - (previous?.size ?? 0) + blob.size
  if (nextUsage > limitBytes) {
    throw new OfflineStorageError('quota', 'Saving this track would exceed the offline music limit')
  }
  const savedAt = Date.now()
  const meta: OfflineTrackMeta = {
    key,
    userId,
    trackId: track.id,
    track,
    mime,
    size: blob.size,
    sha256: await sha256(blob),
    savedAt,
    lastPlayedAt: previous?.lastPlayedAt ?? 0,
    pinned: previous?.pinned ?? false,
  }
  try {
    await writeRecords((transaction) => {
      transaction.objectStore(AUDIO_STORE).put({ key, blob } satisfies OfflineAudioRecord)
      transaction.objectStore(META_STORE).put(meta)
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new OfflineStorageError('quota', 'The browser rejected the save because its storage quota is full')
    }
    throw error
  }
  return meta
}

export async function saveOfflineTrackFromStream(
  userId: string,
  track: MusicTrack,
  url: string,
  limitBytes: number,
): Promise<OfflineTrackMeta> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new OfflineStorageError('offline', 'Connect to the internet before saving a track for offline playback')
  }
  const response = await fetch(url, { credentials: 'same-origin' })
  if (!response.ok) throw new OfflineStorageError('invalid', 'The track could not be downloaded')
  if (response.headers.get('x-music-free-trial') === '1') {
    throw new OfflineStorageError('preview', 'Preview clips cannot be saved for offline playback')
  }
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? 'application/octet-stream'
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MAX_TRACK_BYTES || declared > limitBytes) {
    throw new OfflineStorageError('quota', 'The track is larger than the available offline music limit')
  }
  if (!response.body) throw new OfflineStorageError('invalid', 'The track response has no audio body')
  const reader = response.body.getReader()
  const chunks: ArrayBuffer[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_TRACK_BYTES || size > limitBytes) {
        await reader.cancel()
        throw new OfflineStorageError('quota', 'The track is larger than the available offline music limit')
      }
      chunks.push(Uint8Array.from(value).buffer)
    }
  } finally {
    reader.releaseLock()
  }
  const blob = new Blob(chunks, { type: mime })
  await validateOfflineBlob(blob, mime)
  return saveOfflineTrack(userId, track, blob, mime, limitBytes)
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
      if (meta) store.put({ ...meta, pinned })
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline track could not be updated'))
  })
}

export async function removeOfflineTrack(userId: string, trackId: string): Promise<void> {
  const key = offlineKey(userId, trackId)
  const url = objectUrls.get(key)
  if (url) {
    URL.revokeObjectURL(url)
    objectUrls.delete(key)
  }
  await writeRecords((transaction) => {
    transaction.objectStore(AUDIO_STORE).delete(key)
    transaction.objectStore(META_STORE).delete(key)
  })
}

export function revokeOfflineUrls(userId?: string): void {
  for (const [key, url] of objectUrls) {
    if (userId && !key.startsWith(`${userId}:`)) continue
    URL.revokeObjectURL(url)
    objectUrls.delete(key)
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
