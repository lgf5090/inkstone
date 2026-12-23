import { downloadZip } from 'client-zip'
import { imgbedApi } from '../api'

export interface ImgbedBackupObject {
  fileId: string
  objectKey: string
  thumbnailKey: string
  sizeBytes?: number
}

export interface ImgbedBackupArchive {
  objects: ImgbedBackupObject[]
  files?: unknown[]
  settings?: unknown
  [key: string]: unknown
}

export interface BackupExportItem {
  name: string
  fileId: string
  thumbnail: boolean
  sizeBytes: number
}

export interface BackupExportFailure {
  item: BackupExportItem
  error: string
}

export interface BackupExportProgress {
  completed: number
  total: number
  failed: number
}

export interface BackupExportResult {
  completed: number
  total: number
  failures: BackupExportFailure[]
}

export interface BackupExportOptions {
  signal?: AbortSignal
  concurrency?: number
  onProgress?: (progress: BackupExportProgress) => void
  retryItems?: readonly BackupExportItem[]
  fetcher?: typeof fetch
}

const MAX_CONCURRENCY = 6
const LARGE_BACKUP_BYTES = 2 * 1024 * 1024 * 1024
const THUMBNAIL_ESTIMATE_RATIO = 0.1

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

function clampConcurrency(value: number | undefined): number {
  if (!value || !Number.isFinite(value)) return 4
  return Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(value)))
}

export async function loadBackupArchive(signal?: AbortSignal): Promise<ImgbedBackupArchive> {
  return imgbedApi<ImgbedBackupArchive>('/api/imgbed/manage/backup', signal ? { signal } : {})
}

export function backupArchiveBytes(archive: ImgbedBackupArchive): number {
  return archive.objects.reduce((sum, object) => {
    const size = Number.isFinite(object.sizeBytes) ? Math.max(0, Number(object.sizeBytes)) : 0
    const thumbnail = object.thumbnailKey ? Math.round(size * THUMBNAIL_ESTIMATE_RATIO) : 0
    return sum + size + thumbnail
  }, 0)
}

export function isLargeBackupArchive(archive: ImgbedBackupArchive): boolean {
  return backupArchiveBytes(archive) > LARGE_BACKUP_BYTES
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadBackupMetadata(archive: ImgbedBackupArchive): void {
  downloadBlob(`imgbed-backup-${new Date().toISOString().slice(0, 10)}.json`, new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' }))
}

export function backupArchiveItems(archive: ImgbedBackupArchive): BackupExportItem[] {
  const items: BackupExportItem[] = []
  for (const [index, object] of archive.objects.entries()) {
    const base = `objects/${index.toString().padStart(6, '0')}/${encodeURIComponent(object.fileId)}`
    const size = Number.isFinite(object.sizeBytes) ? Math.max(0, Number(object.sizeBytes)) : 0
    if (object.objectKey) items.push({ name: base, fileId: object.fileId, thumbnail: false, sizeBytes: size })
    if (object.thumbnailKey) items.push({ name: `${base}.webp`, fileId: object.fileId, thumbnail: true, sizeBytes: Math.round(size * THUMBNAIL_ESTIMATE_RATIO) })
  }
  return items
}

type FetchOutcome = Response | BackupExportFailure

async function fetchBackupItem(fetcher: typeof fetch, item: BackupExportItem, signal?: AbortSignal): Promise<Response> {
  if (signal?.aborted) throw abortError()
  const params = new URLSearchParams({ id: item.fileId })
  if (item.thumbnail) params.set('thumbnail', '1')
  const response = await fetcher(`/api/imgbed/manage/backup/object?${params.toString()}`, { credentials: 'same-origin', signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${response.status}`)
  }
  return response
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (reason: unknown) => { signal.removeEventListener('abort', onAbort); reject(reason) },
    )
  })
}

interface FileSystemWritableLike {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
  abort?(reason?: unknown): Promise<void>
}

interface SaveFileHandleLike {
  createWritable(): Promise<FileSystemWritableLike>
}

type SaveFilePicker = (options: { suggestedName: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<SaveFileHandleLike>

function saveFilePicker(): SaveFilePicker | null {
  if (typeof window === 'undefined') return null
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  return typeof picker === 'function' ? picker.bind(window) : null
}

export async function exportBackupArchive(archive: ImgbedBackupArchive, options: BackupExportOptions = {}): Promise<BackupExportResult> {
  const signal = options.signal
  const fetcher = options.fetcher ?? fetch
  const concurrency = clampConcurrency(options.concurrency)
  const items = options.retryItems ? [...options.retryItems] : backupArchiveItems(archive)
  const total = items.length
  const failures: BackupExportFailure[] = []
  let completed = 0
  let next = 0
  let stopped = false
  const inFlight = new Map<number, Promise<FetchOutcome>>()

  const cancelPending = (): void => {
    stopped = true
    for (const pending of inFlight.values()) {
      void pending.then((outcome) => {
        if (outcome instanceof Response) return outcome.body?.cancel().catch(() => {})
      }).catch(() => {})
    }
    inFlight.clear()
  }

  const schedule = (): void => {
    if (stopped || signal?.aborted) return
    while (inFlight.size < concurrency && next < items.length) {
      const index = next++
      const item = items[index]!
      const pending: Promise<FetchOutcome> = fetchBackupItem(fetcher, item, signal)
        .then((response): FetchOutcome => response)
        .catch((error: unknown): FetchOutcome => {
          if (signal?.aborted) throw error
          return { item, error: error instanceof Error ? error.message : String(error) }
        })
      inFlight.set(index, pending)
    }
  }

  const report = (): void => {
    options.onProgress?.({ completed, total, failed: failures.length })
  }

  async function* entries(): AsyncGenerator<{ name: string; input: string | Response }> {
    yield { name: 'metadata.json', input: JSON.stringify(archive) }
    schedule()
    try {
      for (let index = 0; index < items.length; index++) {
        if (stopped || signal?.aborted) throw abortError()
        let pending = inFlight.get(index)
        if (!pending) {
          schedule()
          pending = inFlight.get(index)
        }
        if (!pending) throw abortError()
        const outcome = await withAbort(pending, signal)
        inFlight.delete(index)
        schedule()
        if (signal?.aborted) {
          if (outcome instanceof Response) await outcome.body?.cancel().catch(() => {})
          throw abortError()
        }
        if (outcome instanceof Response) {
          yield { name: items[index]!.name, input: outcome }
        } else {
          failures.push(outcome)
        }
        completed += 1
        report()
      }
    } finally {
      cancelPending()
    }
  }

  const fileName = `imgbed-full-${new Date().toISOString().slice(0, 10)}.zip`
  const zip = downloadZip(entries())
  const picker = saveFilePicker()
  if (picker) {
    const handle = await picker({ suggestedName: fileName, types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] })
    const writable = await handle.createWritable()
    try {
      const body = zip.body
      if (!body) throw new Error('ZIP stream unavailable')
      await body.pipeTo(writable as unknown as WritableStream<Uint8Array>)
    } catch (error) {
      await writable.abort?.(error).catch(() => {})
      throw error
    }
  } else {
    downloadBlob(fileName, await zip.blob())
  }
  return { completed, total, failures }
}