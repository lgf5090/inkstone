/**
 * IndexedDB persistence for device-local directory handles and their incremental scan cache.
 *
 * Directory handles are structured-cloneable in Chromium, so saving them here lets the next visit
 * ask only for permission instead of making the reader pick the folder again. The scan entries are
 * metadata and optional cover blobs; the audio itself is never copied into browser storage.
 */
import type { StoredLocalDirectoryRecord } from './types'

const DB_NAME = 'inkstone-music-local-device'
const DB_VERSION = 1
const DIRECTORY_STORE = 'directories'

let databasePromise: Promise<IDBDatabase> | null = null

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment'))
  }
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(DIRECTORY_STORE)) {
        database.createObjectStore(DIRECTORY_STORE, { keyPath: 'id' })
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
    request.onerror = () => reject(request.error ?? new Error('Local music directory storage could not be opened'))
    request.onblocked = () => reject(new Error('Local music directory storage is blocked by another tab'))
  })
  return databasePromise
}

export function localDevicePersistenceAvailable(): boolean {
  return typeof indexedDB !== 'undefined'
}

export async function listLocalDirectoryRecords(): Promise<StoredLocalDirectoryRecord[]> {
  const database = await openDatabase()
  return new Promise<StoredLocalDirectoryRecord[]>((resolve, reject) => {
    const request = database.transaction(DIRECTORY_STORE, 'readonly').objectStore(DIRECTORY_STORE).getAll()
    request.onsuccess = () => resolve(request.result as StoredLocalDirectoryRecord[])
    request.onerror = () => reject(request.error ?? new Error('Local music directory records could not be read'))
  })
}

export async function saveLocalDirectoryRecord(record: StoredLocalDirectoryRecord): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(DIRECTORY_STORE, 'readwrite')
    transaction.objectStore(DIRECTORY_STORE).put(record)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Local music directory record could not be saved'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Local music directory record save was aborted'))
  })
}

export async function deleteLocalDirectoryRecord(id: string): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(DIRECTORY_STORE, 'readwrite')
    transaction.objectStore(DIRECTORY_STORE).delete(id)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Local music directory record could not be deleted'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Local music directory record delete was aborted'))
  })
}

export async function clearLocalDirectoryRecords(): Promise<void> {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(DIRECTORY_STORE, 'readwrite')
    transaction.objectStore(DIRECTORY_STORE).clear()
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Local music directory records could not be cleared'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Local music directory record clear was aborted'))
  })
}
