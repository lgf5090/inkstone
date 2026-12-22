/**
 * Client-side transfer queue for CloudDrive.
 *
 * Uploads and downloads are browser transfers rather than server tasks, so they live here and not in
 * `CloudDrive_tasks`. Active items hold a live `File`/stream and are deliberately not persisted; only
 * terminal history is written, capped at the last 100 entries per account on this device.
 */
import { create } from 'zustand'
import { CLIENT_HEADER } from '@shared/constants'
import type { CloudDriveEntry, CloudDriveUploadConflict } from '@shared/clouddrive/model'
import { useSession } from '../../../store/session'
import { CloudDriveApiError, clouddriveApi, cloudDriveErrorKey } from '../api'
import { useCloudDriveStore } from '../store'
import { sha256File } from './hash'

export type TransferKind = 'upload' | 'download'
export type TransferStatus = 'queued' | 'running' | 'success' | 'error' | 'cancelled'

export interface TransferItem {
  id: string
  kind: TransferKind
  name: string
  mime: string
  size: number
  transferred: number
  status: TransferStatus
  errorKey: string | null
  createdAt: number
  finishedAt: number | null
  mountId: string
  parentPath: string | null
  entryId: string | null
  sessionId: string | null
  /** How a name clash is settled. Only an upload has one; absent means `rename`. */
  conflict?: CloudDriveUploadConflict
  /** Present until the page reloads; a retry after that needs the reader to pick the file again. */
  file?: File
  /** Set when this transfer continues a session the server still holds, so parts are not re-sent. */
  resumeSessionId?: string
}

export interface TransferTarget {
  mountId: string
  parentPath: string
  conflict?: CloudDriveUploadConflict
}

interface TransferState {
  items: TransferItem[]
  enqueueUpload(files: File[], target: TransferTarget): string[]
  /** Continues a session the server still holds with the file the reader picks for it. */
  enqueueResume(sessionId: string, file: File, mountId: string): string
  enqueueDownload(entry: CloudDriveEntry): string
  cancel(id: string): void
  retry(id: string): void
  clearFinished(): void
  remove(id: string): void
  /** Load history for an account. Safe to call more than once for the same id. */
  hydrate(userId: string): void
}

const HISTORY_VERSION = 'v1'
const HISTORY_LIMIT = 100
const PART_RETRY_ATTEMPTS = 3
const PART_RETRY_BASE_MS = 300
const PART_RETRY_MAX_MS = 5_000
/** The reader's own ceiling on parts in flight, clamped to the deployment's policy as well. */
function concurrencyLimit(): number {
  const wanted = useCloudDriveStore.getState().prefs.uploadConcurrency
  const policy = Number(useCloudDriveStore.getState().bootstrap?.settings.uploadConcurrentParts)
  const serverCap = Number.isFinite(policy) && policy >= 1 ? Math.min(8, Math.round(policy)) : 8
  const preferred = Number.isFinite(wanted) ? Math.max(1, Math.round(wanted)) : 3
  return Math.min(serverCap, preferred)
}

const controllers = new Map<string, AbortController>()
let activePartRequests = 0
const waitingPartRequests: { resolve: () => void; reject: (error: Error) => void; signal: AbortSignal }[] = []

function acquirePartSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError())
  if (waitingPartRequests.length === 0 && activePartRequests < concurrencyLimit()) {
    activePartRequests += 1
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: () => { signal.removeEventListener('abort', onAbort); resolve() },
      reject: (error: Error) => reject(error),
      signal,
    }
    const onAbort = () => {
      const index = waitingPartRequests.indexOf(waiter)
      if (index >= 0) waitingPartRequests.splice(index, 1)
      signal.removeEventListener('abort', onAbort)
      waiter.reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    waitingPartRequests.push(waiter)
  })
}

function releasePartSlot(): void {
  const next = waitingPartRequests.shift()
  if (next) next.resolve()
  else activePartRequests = Math.max(0, activePartRequests - 1)
}
let historyUserId: string | null = null
let transferSequence = 0

class TransferError extends Error {
  constructor(readonly key: string) {
    super(key)
    this.name = 'TransferError'
  }
}

function transferId(): string {
  transferSequence += 1
  return `tr-${Date.now().toString(36)}-${transferSequence.toString(36)}`
}

function historyKey(userId: string): string {
  return `inkstone.clouddrive.transfers.${HISTORY_VERSION}.${userId}`
}

function currentHistoryOwner(): string {
  return historyUserId ?? useSession.getState().user?.id ?? 'anonymous'
}

function isTerminal(status: TransferStatus): boolean {
  return status !== 'queued' && status !== 'running'
}

function patchItem(id: string, patch: Partial<TransferItem>): void {
  useTransferStore.setState((state) => ({
    items: state.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  }))
}

function persistHistory(): void {
  if (typeof localStorage === 'undefined') return
  const history = useTransferStore.getState().items
    .filter((item) => isTerminal(item.status))
    .sort((left, right) => (right.finishedAt ?? right.createdAt) - (left.finishedAt ?? left.createdAt))
    .slice(0, HISTORY_LIMIT)
    .map(({ file: _file, sessionId: _sessionId, ...item }) => item)
  try {
    localStorage.setItem(historyKey(currentHistoryOwner()), JSON.stringify(history))
  } catch (error) {
    // Losing history only costs the record; the transfer itself is unaffected.
    console.warn('[inkstone] CloudDrive transfer history could not be saved', error)
  }
}

function readHistory(userId: string): TransferItem[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(historyKey(userId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((value) => {
      if (!value || typeof value !== 'object') return []
      const record = value as Record<string, unknown>
      const status = record.status
      if (status !== 'success' && status !== 'error' && status !== 'cancelled') return []
      if (record.kind !== 'upload' && record.kind !== 'download') return []
      if (typeof record.id !== 'string' || typeof record.name !== 'string') return []
      return [{
        id: record.id,
        kind: record.kind as TransferKind,
        name: record.name,
        mime: typeof record.mime === 'string' ? record.mime : '',
        size: typeof record.size === 'number' ? record.size : 0,
        transferred: typeof record.transferred === 'number' ? record.transferred : 0,
        status: status as TransferStatus,
        errorKey: typeof record.errorKey === 'string' ? record.errorKey : null,
        createdAt: typeof record.createdAt === 'number' ? record.createdAt : Date.now(),
        finishedAt: typeof record.finishedAt === 'number' ? record.finishedAt : null,
        mountId: typeof record.mountId === 'string' ? record.mountId : 'primary',
        parentPath: typeof record.parentPath === 'string' ? record.parentPath : null,
        entryId: typeof record.entryId === 'string' ? record.entryId : null,
        sessionId: null,
      }]
    }).slice(0, HISTORY_LIMIT)
  } catch (error) {
    console.warn('[inkstone] CloudDrive transfer history could not be read', error)
    return []
  }
}

function schedule(): void {
  const state = useTransferStore.getState()
  const running = state.items.filter((item) => item.status === 'running').length
  if (running >= concurrencyLimit()) return
  const next = state.items.find((item) => item.status === 'queued')
  if (!next) return
  void runTransfer(next.id)
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'
}

async function putBytes(url: string, body: Blob, signal: AbortSignal): Promise<void> {
  const response = await fetch(url, {
    method: 'PUT',
    body,
    credentials: 'same-origin',
    signal,
    headers: { [CLIENT_HEADER]: '1', 'Content-Type': 'application/octet-stream' },
  })
  if (response.ok) return
  const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
  throw new CloudDriveApiError(
    payload?.error?.code ?? 'internal',
    payload?.error?.message ?? response.statusText,
    response.status,
  )
}

function retryablePartError(error: unknown): boolean {
  if (isAbort(error)) return false
  if (error instanceof CloudDriveApiError) {
    return error.status === 408 || error.status === 429 || error.status >= 500
  }
  return error instanceof TypeError
}

export function partRetryDelay(attempt: number): number {
  return Math.min(PART_RETRY_MAX_MS, PART_RETRY_BASE_MS * 2 ** Math.max(0, attempt))
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Retry only transient part failures; a rejected part must not restart the whole file. */
export async function putPartWithRetry(url: string, body: Blob, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; attempt < PART_RETRY_ATTEMPTS; attempt += 1) {
    try {
      await acquirePartSlot(signal)
      try {
        await putBytes(url, body, signal)
      } finally {
        releasePartSlot()
      }
      return
    } catch (error) {
      if (!retryablePartError(error) || attempt === PART_RETRY_ATTEMPTS - 1) throw error
      await waitForRetry(partRetryDelay(attempt), signal)
    }
  }
}

async function runUpload(item: TransferItem, signal: AbortSignal): Promise<number> {
  const file = item.file
  if (!file) throw new TransferError('clouddrive.transfers.file_unavailable')
  if (signal.aborted) throw abortError()

  let sessionId: string
  let strategy: string
  let partSize: number
  let totalParts: number
  let uploaded: number[] = []
  if (item.resumeSessionId) {
    const resumed = (await clouddriveApi.uploadSession(item.resumeSessionId)).session
    if (resumed.size !== file.size || resumed.name !== file.name) {
      // The session belongs to the bytes the reader picked before the reload; continuing it with a
      // different file would store a mix of both under one name.
      throw new TransferError('clouddrive.transfers.resume_mismatch')
    }
    sessionId = resumed.id
    strategy = resumed.strategy
    partSize = resumed.partSize
    totalParts = resumed.totalParts
    uploaded = resumed.uploadedParts
    patchItem(item.id, { parentPath: resumed.path.slice(0, resumed.path.lastIndexOf('/') || 1) })
  } else {
    const checksum = await sha256File(file)
    const init = await clouddriveApi.initUpload({
      mountId: item.mountId,
      parentPath: item.parentPath ?? '/',
      name: item.name,
      size: item.size,
      mime: item.mime || 'application/octet-stream',
      conflict: item.conflict ?? 'rename',
      sha256: checksum,
    })
    if (!init.session) {
      if (!init.skipped) throw new TransferError('clouddrive.error.internal')
      patchItem(item.id, { entryId: init.existing?.id ?? null, transferred: 0 })
      return 0
    }
    sessionId = init.session.id
    strategy = init.session.strategy
    partSize = init.session.partSize
    totalParts = init.session.totalParts
  }
  patchItem(item.id, { sessionId })
  if (signal.aborted) {
    await clouddriveApi.abortUpload(sessionId).catch((error) => {
      console.warn('[inkstone] CloudDrive upload session could not be aborted', error)
    })
    throw abortError()
  }

  if (strategy === 'dedupe') {
    const completed = await clouddriveApi.completeUpload(sessionId)
    if (!completed.entry) throw new TransferError('clouddrive.error.internal')
    patchItem(item.id, { entryId: completed.entry.id, transferred: 0 })
    return 0
  }

  if (strategy === 'direct') {
    await putBytes(`/api/clouddrive/uploads/${encodeURIComponent(sessionId)}/content`, file, signal)
    patchItem(item.id, { transferred: file.size })
  } else {
    const done = new Set(uploaded)
    const pending: { part: number; chunk: Blob }[] = []
    let transferred = 0
    for (let part = 1; part <= totalParts; part += 1) {
      const start = (part - 1) * partSize
      const chunk = file.slice(start, Math.min(file.size, start + partSize))
      if (done.has(part)) transferred += chunk.size
      else pending.push({ part, chunk })
    }
    patchItem(item.id, { transferred })
    let next = 0
    let failure: unknown = null
    const worker = async () => {
      while (failure === null && !signal.aborted) {
        if (signal.aborted) throw abortError()
        const current = pending[next++]
        if (!current) return
        try {
          await putPartWithRetry(
            `/api/clouddrive/uploads/${encodeURIComponent(sessionId)}/parts/${current.part}`,
            current.chunk,
            signal,
          )
          transferred += current.chunk.size
          patchItem(item.id, { transferred: Math.min(file.size, transferred) })
        } catch (error) {
          if (failure === null) failure = error
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrencyLimit(), pending.length) }, () => worker()))
    if (failure !== null) throw failure
    if (signal.aborted) throw abortError()
  }

  if (signal.aborted) throw abortError()
  const completed = await clouddriveApi.completeUpload(sessionId)
  if (completed.skipped) {
    patchItem(item.id, { entryId: completed.existing?.id ?? null, transferred: 0 })
    return 0
  }
  patchItem(item.id, { transferred: file.size })
  return file.size
}

function saveNativeDownload(url: string, name: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
  }
}

async function downloadResponse(item: TransferItem, signal: AbortSignal): Promise<Response> {
  const response = await fetch(clouddriveApi.contentUrl(item.entryId!, true), {
    credentials: 'same-origin',
    signal,
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
    throw new CloudDriveApiError(
      payload?.error?.code ?? 'internal',
      payload?.error?.message ?? response.statusText,
      response.status,
    )
  }
  return response
}

async function runDownload(item: TransferItem, signal: AbortSignal): Promise<number> {
  if (!item.entryId) throw new TransferError('clouddrive.error.not_found')
  const url = clouddriveApi.contentUrl(item.entryId, true)
  const picker = (window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
  }).showSaveFilePicker

  // Safari, Firefox and mobile browsers hand the same-origin response straight to their native
  // download manager. No fetch and no object URL means the browser, not this queue, owns the bytes.
  if (!picker) {
    saveNativeDownload(url, item.name)
    return item.size
  }

  let handle: FileSystemFileHandle
  try {
    handle = await picker.call(window, { suggestedName: item.name })
  } catch (error) {
    if (isAbort(error)) throw abortError()
    throw error
  }
  if (signal.aborted) throw abortError()
  const response = await downloadResponse(item, signal)
  const total = Number(response.headers.get('content-length')) || item.size
  if (total > 0 && total !== item.size) patchItem(item.id, { size: total })
  if (!response.body) throw new CloudDriveApiError('internal', 'The download stream is unavailable', 0)

  let received = 0
  let lastReport = 0
  const progress = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      const now = Date.now()
      if (now - lastReport > 200) {
        lastReport = now
        patchItem(item.id, { transferred: received })
      }
      controller.enqueue(chunk)
    },
  })
  const writable = await handle.createWritable()
  await response.body.pipeThrough(progress).pipeTo(writable, { signal })
  patchItem(item.id, { transferred: received })
  return received
}

async function runTransfer(id: string): Promise<void> {
  const item = useTransferStore.getState().items.find((candidate) => candidate.id === id)
  if (!item || item.status !== 'queued') return
  const controller = new AbortController()
  controllers.set(id, controller)
  patchItem(id, { status: 'running', transferred: 0, errorKey: null, finishedAt: null })
  try {
    const transferred = item.kind === 'upload'
      ? await runUpload(item, controller.signal)
      : await runDownload(item, controller.signal)
    patchItem(id, { status: 'success', transferred, finishedAt: Date.now() })
    if (item.kind === 'upload') {
      useCloudDriveStore.getState().bumpRefresh()
      void useCloudDriveStore.getState().refresh().catch((error: unknown) => {
        console.warn('[inkstone] CloudDrive refresh after upload completion failed', error)
      })
    }
  } catch (error) {
    if (controller.signal.aborted || isAbort(error)) {
      patchItem(id, { status: 'cancelled', finishedAt: Date.now() })
    } else {
      patchItem(id, {
        status: 'error',
        errorKey: error instanceof TransferError ? error.key : cloudDriveErrorKey(error),
        finishedAt: Date.now(),
      })
    }
  } finally {
    controllers.delete(id)
    persistHistory()
    schedule()
  }
}

export const useTransferStore = create<TransferState>((set, get) => ({
  items: [],

  enqueueUpload(files, target) {
    if (files.length === 0) return []
    const now = Date.now()
    const items: TransferItem[] = files.map((file) => ({
      id: transferId(),
      kind: 'upload',
      name: file.name,
      mime: file.type || 'application/octet-stream',
      size: file.size,
      transferred: 0,
      status: 'queued',
      errorKey: null,
      createdAt: now,
      finishedAt: null,
      mountId: target.mountId,
      parentPath: target.parentPath,
      entryId: null,
      sessionId: null,
      conflict: target.conflict ?? 'rename',
      file,
    }))
    set((state) => ({ items: [...state.items, ...items] }))
    schedule()
    return items.map((item) => item.id)
  },

  enqueueResume(sessionId, file, mountId) {
    const item: TransferItem = {
      id: transferId(),
      kind: 'upload',
      name: file.name,
      mime: file.type || 'application/octet-stream',
      size: file.size,
      transferred: 0,
      status: 'queued',
      errorKey: null,
      createdAt: Date.now(),
      finishedAt: null,
      mountId,
      parentPath: null,
      entryId: null,
      sessionId,
      resumeSessionId: sessionId,
      file,
    }
    set((state) => ({ items: [...state.items, item] }))
    schedule()
    return item.id
  },

  enqueueDownload(entry) {
    if (entry.kind !== 'file') {
      // A folder has no single content response; the caller should queue each file instead.
      console.warn('[inkstone] CloudDrive folder downloads are not queued as one transfer')
      return ''
    }
    const item: TransferItem = {
      id: transferId(),
      kind: 'download',
      name: entry.name,
      mime: entry.mime,
      size: entry.size,
      transferred: 0,
      status: 'queued',
      errorKey: null,
      createdAt: Date.now(),
      finishedAt: null,
      mountId: entry.mountId,
      parentPath: null,
      entryId: entry.id,
      sessionId: null,
    }
    set((state) => ({ items: [...state.items, item] }))
    schedule()
    return item.id
  },

  cancel(id) {
    const item = get().items.find((candidate) => candidate.id === id)
    if (!item) return
    if (item.status === 'queued') {
      patchItem(id, { status: 'cancelled', finishedAt: Date.now() })
      persistHistory()
      schedule()
      return
    }
    if (item.status !== 'running') return
    controllers.get(id)?.abort()
    if (item.sessionId) {
      void clouddriveApi.abortUpload(item.sessionId).catch((error) => {
        console.warn('[inkstone] CloudDrive upload session could not be aborted', error)
      })
    }
  },

  retry(id) {
    const item = get().items.find((candidate) => candidate.id === id)
    if (!item || (item.status !== 'error' && item.status !== 'cancelled')) return
    if (item.kind === 'upload' && !item.file) {
      patchItem(id, {
        status: 'error',
        errorKey: 'clouddrive.transfers.file_unavailable',
        finishedAt: Date.now(),
      })
      persistHistory()
      return
    }
    patchItem(id, {
      status: 'queued',
      transferred: 0,
      errorKey: null,
      finishedAt: null,
      sessionId: null,
    })
    schedule()
  },

  clearFinished() {
    set((state) => ({ items: state.items.filter((item) => !isTerminal(item.status)) }))
    persistHistory()
  },

  remove(id) {
    const item = get().items.find((candidate) => candidate.id === id)
    if (!item || !isTerminal(item.status)) return
    set((state) => ({ items: state.items.filter((candidate) => candidate.id !== id) }))
    persistHistory()
  },

  hydrate(userId) {
    if (historyUserId === userId) return
    historyUserId = userId
    const history = readHistory(userId)
    set((state) => {
      const merged = new Map(state.items.map((item) => [item.id, item]))
      for (const record of history) {
        if (!merged.has(record.id)) merged.set(record.id, record)
      }
      return { items: [...merged.values()] }
    })
  },
}))
