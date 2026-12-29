/** Main-thread client for the upload metadata, cover and hashing worker. */
import type { UploadMetadataResult } from './upload-metadata-local'

type RequestPayload =
  | { kind: 'metadata'; file: File }
  | { kind: 'cover'; blob: Blob }
  | { kind: 'hash'; file: Blob }

type WorkerReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
}

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, PendingRequest>()

export function canUseUploadWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof URL !== 'undefined'
}

function failAll(error: Error): void {
  for (const request of pending.values()) request.reject(error)
  pending.clear()
  worker?.terminate()
  worker = null
}

function ensureWorker(): Worker {
  if (worker) return worker
  const next = new Worker(new URL('./upload-worker.ts', import.meta.url), { type: 'module' })
  next.onmessage = (event: MessageEvent<WorkerReply>) => {
    const reply = event.data
    const request = pending.get(reply.id)
    if (!request) return
    pending.delete(reply.id)
    if (reply.ok) request.resolve(reply.result)
    else request.reject(new Error(reply.error))
  }
  next.onerror = (event: ErrorEvent) => {
    failAll(new Error(event.message || 'The upload worker failed'))
  }
  next.onmessageerror = () => {
    failAll(new Error('The upload worker could not deserialize a message'))
  }
  worker = next
  return next
}

function call<T>(payload: RequestPayload): Promise<T> {
  if (!canUseUploadWorker()) return Promise.reject(new Error('Web Worker is unavailable'))
  const id = nextId
  nextId += 1
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
    ensureWorker().postMessage({ ...payload, id })
  })
}

export function metadataInWorker(file: File): Promise<UploadMetadataResult> {
  return call<UploadMetadataResult>({ kind: 'metadata', file })
}

export function coverInWorker(blob: Blob): Promise<{ blob: Blob | null; note: import('@shared/music/i18n-keys').MusicMessageKey | null; thumb: Blob | null }> {
  return call<{ blob: Blob | null; note: import('@shared/music/i18n-keys').MusicMessageKey | null; thumb: Blob | null }>({ kind: 'cover', blob })
}

export function hashInWorker(file: Blob): Promise<string> {
  return call<string>({ kind: 'hash', file })
}
