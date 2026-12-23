import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, request } from '../../lib/api'
import { putSftpChunk } from './sftp-text'

export const SFTP_UPLOAD_CONCURRENCY = 4
const MAX_TRANSFER_JOBS = 200

export interface UploadCandidate {
  file: File
  relativePath: string
}

export type TransferStatus = 'queued' | 'uploading' | 'done' | 'cancelled' | 'error'

export interface TransferJob {
  id: string
  name: string
  relativePath: string
  remotePath: string
  size: number
  uploaded: number
  status: TransferStatus
  error: string
}

export interface TransferSummary {
  active: number
  queued: number
  totalBytes: number
  uploadedBytes: number
  failed: number
}

interface TransferJobInput extends TransferJob {
  file: File
}

interface TransferGeneration {
  readonly sessionId: string
  readonly queue: TransferJobInput[]
  readonly controllers: Map<string, AbortController>
  readonly transferIds: Map<string, string>
  readonly cancelled: Set<string>
  readonly jobIds: Set<string>
  /** Directories already listed or created in this session, so later batches skip the probe. */
  readonly knownDirectories: Set<string>
  active: number
  disposed: boolean
}

function createGeneration(sessionId: string): TransferGeneration {
  return {
    sessionId,
    queue: [],
    controllers: new Map(),
    transferIds: new Map(),
    cancelled: new Set(),
    jobIds: new Set(),
    knownDirectories: new Set(),
    active: 0,
    disposed: false,
  }
}

function newJobId(): string {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function publicJob(job: TransferJobInput): TransferJob {
  return {
    id: job.id,
    name: job.name,
    relativePath: job.relativePath,
    remotePath: job.remotePath,
    size: job.size,
    uploaded: job.uploaded,
    status: job.status,
    error: job.error,
  }
}

function joinPath(parent: string, name: string): string {
  if (parent === '/') return `/${name}`
  return `${parent.replace(/\/+$/, '')}/${name}`
}

function errorText(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message
  if (caught instanceof Error && caught.message) return caught.message
  return 'The upload failed'
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError')
}

async function cancelStagedUpload(generation: TransferGeneration, jobId: string): Promise<void> {
  const transferId = generation.transferIds.get(jobId)
  if (!transferId) return
  generation.transferIds.delete(jobId)
  try {
    await request(`/api/webssh/sessions/${generation.sessionId}/sftp/uploads/${transferId}`, { method: 'DELETE' })
  } catch (error) {
    console.warn('[inkstone] Could not cancel staged upload:', error)
  }
}

function disposeGeneration(generation: TransferGeneration): void {
  generation.disposed = true
  generation.queue.length = 0
  for (const controller of generation.controllers.values()) controller.abort()
  for (const jobId of [...generation.transferIds.keys()]) void cancelStagedUpload(generation, jobId)
}

export function candidatesFromFileInput(files: FileList | null): UploadCandidate[] {
  if (!files) return []
  return Array.from(files).map((file) => ({
    file,
    relativePath: file.webkitRelativePath && file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name,
  }))
}

async function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const entries: FileSystemEntry[] = []
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    if (batch.length === 0) return entries
    entries.push(...batch)
  }
}

async function walkEntry(entry: FileSystemEntry, prefix: string, output: UploadCandidate[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject)
    })
    output.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name })
    return
  }
  if (!entry.isDirectory) return
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  const children = await readEntries(reader)
  const next = prefix ? `${prefix}/${entry.name}` : entry.name
  for (const child of children) await walkEntry(child, next, output)
}

export async function collectDropCandidates(transfer: DataTransfer): Promise<UploadCandidate[]> {
  const output: UploadCandidate[] = []
  const items = Array.from(transfer.items ?? [])
  const entries = items
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null)
  if (entries.length > 0) {
    for (const entry of entries) await walkEntry(entry, '', output)
    return output
  }
  for (const file of Array.from(transfer.files ?? [])) {
    output.push({
      file,
      relativePath: file.webkitRelativePath && file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name,
    })
  }
  return output
}

export function useSftpTransfers(sessionId: string, onFinished: () => void) {
  const [jobs, setJobs] = useState<TransferJob[]>([])
  const generationRef = useRef<TransferGeneration>(createGeneration(sessionId))
  const finishedRef = useRef(onFinished)
  const pumpRef = useRef<(generation: TransferGeneration) => void>(() => undefined)
  finishedRef.current = onFinished

  const updateJob = useCallback((generation: TransferGeneration, id: string, patch: Partial<TransferJob>) => {
    if (generationRef.current !== generation || generation.disposed) return
    setJobs((current) => current.map((job) => (job.id === id ? { ...job, ...patch } : job)))
  }, [])

  const runJob = useCallback(async (generation: TransferGeneration, job: TransferJobInput) => {
    const controller = generation.controllers.get(job.id)
    if (!controller) {
      generation.active -= 1
      pumpRef.current(generation)
      return
    }
    try {
      if (generation.disposed || generation.cancelled.has(job.id)) return
      updateJob(generation, job.id, { status: 'uploading' })
      const created = await request<{ transferId: string; chunkSize: number }>(
        `/api/webssh/sessions/${generation.sessionId}/sftp/uploads`,
        { method: 'POST', body: { path: job.remotePath, size: job.size }, signal: controller.signal },
      )
      generation.transferIds.set(job.id, created.transferId)
      throwIfAborted(controller.signal)
      let offset = 0
      while (offset < job.size) {
        throwIfAborted(controller.signal)
        const chunk = job.file.slice(offset, Math.min(offset + created.chunkSize, job.size))
        await putSftpChunk(generation.sessionId, created.transferId, offset, chunk, controller.signal)
        offset += chunk.size
        updateJob(generation, job.id, { uploaded: offset })
      }
      throwIfAborted(controller.signal)
      await request(`/api/webssh/sessions/${generation.sessionId}/sftp/uploads/${created.transferId}/complete`, {
        method: 'POST',
        signal: controller.signal,
      })
      throwIfAborted(controller.signal)
      generation.transferIds.delete(job.id)
      updateJob(generation, job.id, { status: 'done', uploaded: job.size })
      finishedRef.current()
    } catch (caught) {
      await cancelStagedUpload(generation, job.id)
      if (generation.disposed || generation.cancelled.has(job.id)) return
      updateJob(generation, job.id, { status: 'error', error: errorText(caught) })
    } finally {
      generation.controllers.delete(job.id)
      generation.active -= 1
      pumpRef.current(generation)
    }
  }, [updateJob])

  const pump = useCallback((generation: TransferGeneration) => {
    if (generation.disposed || generationRef.current !== generation) return
    while (generation.active < SFTP_UPLOAD_CONCURRENCY && generation.queue.length > 0) {
      const job = generation.queue.shift()
      if (!job) break
      if (generation.cancelled.has(job.id)) continue
      const controller = new AbortController()
      generation.controllers.set(job.id, controller)
      generation.active += 1
      void runJob(generation, job)
    }
  }, [runJob])
  pumpRef.current = pump

  useEffect(() => {
    const generation = createGeneration(sessionId)
    generationRef.current = generation
    setJobs([])
    return () => disposeGeneration(generation)
  }, [sessionId])

  const enqueue = useCallback(async (candidates: UploadCandidate[], targetDir: string) => {
    const generation = generationRef.current
    if (generation.disposed || candidates.length === 0) return
    const controller = new AbortController()
    const controllerKey = `enqueue:${newJobId()}`
    generation.controllers.set(controllerKey, controller)
    try {
      const directories = new Set<string>()
      for (const candidate of candidates) {
        const parts = candidate.relativePath.split('/').filter(Boolean)
        parts.pop()
        let current = targetDir
        for (const part of parts) {
          current = joinPath(current, part)
          directories.add(current)
        }
      }
      for (const directory of [...directories].sort((left, right) => left.split('/').length - right.split('/').length)) {
        throwIfAborted(controller.signal)
        if (generation.knownDirectories.has(directory)) continue
        try {
          await request(`/api/webssh/sessions/${generation.sessionId}/sftp/list?path=${encodeURIComponent(directory)}`, {
            signal: controller.signal,
          })
        } catch (caught) {
          throwIfAborted(controller.signal)
          // Only a missing directory means "create it"; a closed session or network failure must
          // surface as itself instead of being masked by a follow-up mkdir error.
          const missing = caught instanceof ApiError && (caught.status === 404 || caught.code === 'not_found')
          if (!missing) throw caught
          await request(`/api/webssh/sessions/${generation.sessionId}/sftp/mkdir`, {
            method: 'POST',
            body: { path: directory },
            signal: controller.signal,
          })
        }
        generation.knownDirectories.add(directory)
      }
      throwIfAborted(controller.signal)
      if (generationRef.current !== generation || generation.disposed) return
      if (generation.jobIds.size + candidates.length > MAX_TRANSFER_JOBS) {
        throw new Error('Too many transfer jobs')
      }
      const next: TransferJobInput[] = candidates.map((candidate) => ({
        id: newJobId(),
        name: candidate.file.name,
        relativePath: candidate.relativePath,
        remotePath: joinPath(targetDir, candidate.relativePath),
        size: candidate.file.size,
        uploaded: 0,
        status: 'queued',
        error: '',
        file: candidate.file,
      }))
      for (const job of next) generation.jobIds.add(job.id)
      setJobs((current) => [...next.map(publicJob), ...current])
      generation.queue.push(...next)
      pump(generation)
    } finally {
      generation.controllers.delete(controllerKey)
    }
  }, [pump])

  const cancel = useCallback((id: string) => {
    const generation = generationRef.current
    generation.cancelled.add(id)
    const index = generation.queue.findIndex((job) => job.id === id)
    if (index >= 0) generation.queue.splice(index, 1)
    generation.controllers.get(id)?.abort()
    updateJob(generation, id, { status: 'cancelled' })
    void cancelStagedUpload(generation, id)
  }, [updateJob])

  const cancelAll = useCallback(() => {
    const generation = generationRef.current
    for (const job of generation.queue) generation.cancelled.add(job.id)
    generation.queue.length = 0
    for (const controller of generation.controllers.values()) controller.abort()
    setJobs((current) => current.map((job) => (
      job.status === 'queued' || job.status === 'uploading' ? { ...job, status: 'cancelled' } : job
    )))
    for (const jobId of [...generation.transferIds.keys()]) void cancelStagedUpload(generation, jobId)
  }, [])

  const clearFinished = useCallback(() => {
    const generation = generationRef.current
    setJobs((current) => {
      for (const job of current) {
        if (job.status !== 'queued' && job.status !== 'uploading') {
          generation.jobIds.delete(job.id)
          generation.cancelled.delete(job.id)
        }
      }
      return current.filter((job) => job.status === 'queued' || job.status === 'uploading')
    })
  }, [])

  const summary: TransferSummary = {
    active: jobs.filter((job) => job.status === 'uploading').length,
    queued: jobs.filter((job) => job.status === 'queued').length,
    totalBytes: jobs.reduce((total, job) => total + job.size, 0),
    uploadedBytes: jobs.reduce((total, job) => total + job.uploaded, 0),
    failed: jobs.filter((job) => job.status === 'error').length,
  }

  return { jobs, summary, enqueue, cancel, cancelAll, clearFinished }
}
