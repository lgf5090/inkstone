/** The tab-local upload queue and its transfer controllers, independent of any page mount. */
import { create } from 'zustand'
import {
  MUSIC_LIMITS,
  MUSIC_COVER_MIME_TYPES,
  normalizeMusicCoverMime,
  MUSIC_MIME_BY_FORMAT,
  formatFromFilename,
  type MusicFormat,
} from '@shared/music/constants'
import { formatBytes } from '@shared/music/format'
import type { MusicTrack, MusicUpload } from '@shared/music/model'
import { ApiError } from '../../../lib/api'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { musicText } from '../components/labels'
import { useMusicLibrary } from './library'
import { logger } from '../logger'

export type QueueStatus = 'parsing' | 'ready' | 'uploading' | 'cover' | 'completing' | 'done' | 'failed' | 'aborted'

export interface QueueItem {
  id: string
  file: File
  format: MusicFormat
  title: string
  artists: string[]
  album: string
  durationMs: number
  bitrate: number | null
  cover: Blob | null
  lyrics: string
  status: QueueStatus
  progress: number
  error: string | null
  note: string | null
  duplicate: boolean
  uploadId: string | null
  track: MusicTrack | null
  controller: AbortController | null
}

export interface MusicUploadsState {
  items: QueueItem[]
  bulkRunning: boolean
  /** Lets the mounted uploads page refresh its server-backed task list after a completion. */
  completedRevision: number
  addFiles: (files: FileList | readonly File[], completedUploads?: readonly MusicUpload[]) => Promise<void>
  patchItem: (id: string, patch: Partial<QueueItem>) => void
  uploadItem: (id: string, resumeUploadId?: string) => Promise<void>
  uploadAll: () => Promise<void>
  cancel: (id: string) => void
  retry: (id: string) => void
  remove: (id: string) => void
  reset: () => void
}

export const UPLOAD_COVER_ACCEPT = MUSIC_COVER_MIME_TYPES.join(',')

export function isQueueItemBusy(item: QueueItem): boolean {
  return item.status === 'uploading' || item.status === 'cover' || item.status === 'completing'
}

export function acceptableUploadCover(blob: Blob | null): { blob: Blob | null; note: string | null } {
  if (!blob || blob.size === 0) return { blob: null, note: null }
  const type = normalizeMusicCoverMime(blob.type)
  if (!type) {
    return { blob: null, note: musicText('music.upload.cover_invalid') }
  }
  if (blob.size > MUSIC_LIMITS.coverMaxBytes) {
    return { blob: null, note: musicText('music.upload.cover_too_large') }
  }
  return { blob, note: null }
}

const UPLOAD_ERROR_KEYS: Record<string, string> = {
  music_quota_exceeded: 'music.upload.error.quota',
  music_upload_mime_mismatch: 'music.upload.error.bad_format',
  music_upload_invalid_size: 'music.upload.error.invalid_size',
  source_disabled: 'music.upload.error.source_disabled',
}

function describeUploadError(error: unknown): string {
  if (error instanceof ApiError) {
    const key = UPLOAD_ERROR_KEYS[error.code]
    if (key) return musicText(key)
    if (error.serverMessage && error.serverMessage !== error.message) {
      return `${error.message} (${error.serverMessage})`
    }
    return error.message
  }
  if (error instanceof TypeError) return musicText('music.upload.error.network')
  return error instanceof Error ? error.message : String(error)
}

function toastUploadFailure(title: string, error: unknown): void {
  useUi.getState().toast({
    title,
    description: describeUploadError(error),
    tone: 'danger',
  })
}

function titleFromFilename(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '').trim()
  return base || filename
}

/** Same name and size in different folders (or with a newer modification time) are different files. */
function fileKey(file: File): string {
  const path = file.webkitRelativePath || file.name
  return `${path}\0${file.size}\0${file.lastModified}`
}

function localId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `upload-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TransferAborted')
}

function parsingItem(id: string, file: File, format: MusicFormat, duplicate: boolean): QueueItem {
  return {
    id,
    file,
    format,
    title: titleFromFilename(file.name),
    artists: [],
    album: '',
    durationMs: 0,
    bitrate: null,
    cover: null,
    lyrics: '',
    status: 'parsing',
    progress: 0,
    error: null,
    note: null,
    duplicate,
    uploadId: null,
    track: null,
    controller: null,
  }
}

function failedItem(
  id: string,
  file: File,
  error: string,
  format: MusicFormat = 'mp3',
): QueueItem {
  return {
    ...parsingItem(id, file, format, false),
    status: 'failed',
    error,
  }
}

export const useMusicUploads = create<MusicUploadsState>((set, get) => ({
  items: [],
  bulkRunning: false,
  completedRevision: 0,

  async addFiles(fileList, completedUploads = []) {
    const files = Array.from(fileList)
    if (files.length === 0) return
    const seen = new Set(get().items.map((item) => fileKey(item.file)))
    const parseQueue: Array<{ id: string; file: File }> = []

    for (const file of files) {
      const id = localId()
      const format = formatFromFilename(file.name)
      if (!format) {
        set((state) => ({ items: [...state.items, failedItem(id, file, musicText('music.upload.invalid_type', { name: file.name }))] }))
        continue
      }
      if (file.size <= 0) {
        set((state) => ({ items: [...state.items, failedItem(id, file, musicText('music.upload.empty_file', { name: file.name }), format)] }))
        continue
      }
      if (file.size > MUSIC_LIMITS.uploadMaxBytes) {
        set((state) => ({
          items: [...state.items, failedItem(id, file, musicText('music.upload.too_large', {
            name: file.name,
            max: formatBytes(MUSIC_LIMITS.uploadMaxBytes),
          }), format)],
        }))
        continue
      }
      const key = fileKey(file)
      if (seen.has(key)) {
        useUi.getState().toast({ title: musicText('music.upload.duplicate_skip'), tone: 'warning' })
        continue
      }
      seen.add(key)
      const duplicate = completedUploads.some(
        (entry) => entry.status === 'completed'
          && entry.filename.toLocaleLowerCase() === file.name.toLocaleLowerCase()
          && entry.size === file.size,
      )
      set((state) => ({ items: [...state.items, parsingItem(id, file, format, duplicate)] }))
      parseQueue.push({ id, file })
    }

    if (parseQueue.length === 0) return
    let parseUploadMetadata: typeof import('../upload-metadata').parseUploadMetadata
    try {
      ({ parseUploadMetadata } = await import('../upload-metadata'))
    } catch (error) {
      toastUploadFailure(musicText('music.upload.metadata_failed'), error)
      for (const entry of parseQueue) {
        get().patchItem(entry.id, {
          status: 'failed',
          title: titleFromFilename(entry.file.name),
          error: describeUploadError(error),
        })
      }
      return
    }

    // Metadata parsing is bounded parallel; a single slow file must not hold up the rest of the batch.
    const parseOne = async (entry: { id: string; file: File }): Promise<void> => {
      try {
        const parsed = await parseUploadMetadata(entry.file)
        if (!parsed.ok) {
          get().patchItem(entry.id, {
            status: 'ready',
            title: titleFromFilename(entry.file.name),
            note: musicText('music.upload.metadata_failed'),
          })
          return
        }
        const cover = acceptableUploadCover(parsed.data.cover)
        const nextFormat = (['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'mp4'] as const)
          .find((format) => format === parsed.data.format) ?? entry.format
        const formatNote = parsed.data.formatMismatch
          ? musicText('music.upload.format_corrected', {
              declared: parsed.data.formatMismatch.declared.toUpperCase(),
              detected: parsed.data.formatMismatch.detected.toUpperCase(),
            })
          : null
        get().patchItem(entry.id, {
          status: 'ready',
          format: nextFormat,
          title: parsed.data.title,
          artists: parsed.data.artists,
          album: parsed.data.album,
          durationMs: parsed.data.durationMs,
          bitrate: parsed.data.bitrate,
          cover: cover.blob,
          lyrics: parsed.data.lyrics,
          note: cover.note ?? formatNote,
        })
      } catch (error) {
        get().patchItem(entry.id, {
          status: 'failed',
          title: titleFromFilename(entry.file.name),
          error: describeUploadError(error),
        })
      }
    }
    const workerCount = Math.min(3, parseQueue.length)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      for (let next = parseQueue.shift(); next; next = parseQueue.shift()) await parseOne(next)
    }))
  },

  patchItem(id, patch) {
    set((state) => ({
      items: state.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }))
  },

  async uploadItem(id, resumeUploadId) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || isQueueItemBusy(item)) return
    const controller = new AbortController()
    get().patchItem(id, {
      status: 'uploading',
      progress: 0,
      error: null,
      uploadId: resumeUploadId ?? null,
      track: null,
      controller,
    })

    let uploadId: string | null = resumeUploadId ?? null
    try {
      let partSize = item.file.size <= MUSIC_LIMITS.uploadSinglePartBytes
        ? item.file.size
        : MUSIC_LIMITS.uploadPartBytes
      let uploadedParts = new Set<number>()
      let completedServerSide = false
      let coverStored = false

      if (resumeUploadId) {
        const snapshot = await musicApi.uploadSnapshot(resumeUploadId, controller.signal)
        uploadId = resumeUploadId
        coverStored = Boolean(snapshot.upload.coverKey)
        if (snapshot.upload.status === 'completed') {
          completedServerSide = true
        } else if (snapshot.upload.status === 'uploading') {
          uploadedParts = new Set(snapshot.uploadedParts)
        } else {
          // A cancelled or failed task has no resumable multipart session; start a fresh durable task.
          uploadId = null
          get().patchItem(id, { uploadId: null })
        }
      }

      if (!uploadId) {
        const init = await musicApi.initUpload({
          filename: item.file.name,
          mime: MUSIC_MIME_BY_FORMAT[item.format],
          size: item.file.size,
          format: item.format,
          metadata: {
            title: item.title,
            artists: item.artists,
            album: item.album,
            durationMs: item.durationMs,
            bitrate: item.bitrate,
            lyrics: item.lyrics,
          },
        }, controller.signal)
        uploadId = init.uploadId
        partSize = init.partSize > 0 ? init.partSize : partSize
        uploadedParts = new Set(init.uploadedParts)
        get().patchItem(id, { uploadId })
        if (controller.signal.aborted) {
          await musicApi.abortUpload(uploadId).catch((error) => {
            logger.warn('music/store/uploads', '[inkstone] An upload canceled before its first part could not be aborted:', error)
          })
          throw abortError()
        }
      }

      if (!completedServerSide) {
        const totalParts = Math.ceil(item.file.size / partSize)
        uploadedParts = new Set([...uploadedParts].filter(
          (partNumber) => Number.isInteger(partNumber) && partNumber >= 1 && partNumber <= totalParts,
        ))
        let uploadedBytes = [...uploadedParts].reduce(
          (sum, partNumber) => sum + Math.min(partSize, item.file.size - (partNumber - 1) * partSize),
          0,
        )
        get().patchItem(id, { progress: Math.min(99, Math.round((uploadedBytes / item.file.size) * 100)) })
        let lastProgress = Math.min(99, Math.round((uploadedBytes / item.file.size) * 100))
        for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
          if (controller.signal.aborted) throw abortError()
          if (uploadedParts.has(partNumber)) continue
          const start = (partNumber - 1) * partSize
          const chunk = item.file.slice(start, Math.min(start + partSize, item.file.size))
          await musicApi.uploadPart(uploadId, partNumber, chunk, (sent) => {
            const loaded = uploadedBytes + Math.min(sent, chunk.size)
            const percent = Math.min(99, Math.round((loaded / item.file.size) * 100))
            if (percent <= lastProgress) return
            lastProgress = percent
            get().patchItem(id, { progress: percent })
          }, controller.signal)
          uploadedParts.add(partNumber)
          uploadedBytes += chunk.size
        }

        if (item.cover && !coverStored) {
          get().patchItem(id, { status: 'cover' })
          await musicApi.uploadCover(uploadId, item.cover, undefined, controller.signal)
        }
        get().patchItem(id, { status: 'completing', progress: 100 })
      }

      const completed = await musicApi.completeUpload(uploadId, controller.signal)
      useMusicLibrary.getState().upsertUpload(completed.upload)
      get().patchItem(id, {
        status: 'done',
        progress: 100,
        track: completed.track,
        controller: null,
        error: null,
        uploadId,
      })
      set((state) => ({ completedRevision: state.completedRevision + 1 }))
      useUi.getState().toast({
        title: musicText('music.upload.done_toast', { name: item.file.name }),
        tone: 'success',
      })
    } catch (error) {
      if (controller.signal.aborted || isAbort(error)) {
        get().patchItem(id, { status: 'aborted', controller: null, error: null, uploadId })
        if (uploadId) {
          try {
            await musicApi.abortUpload(uploadId)
          } catch (abortFailure) {
            get().patchItem(id, { error: describeUploadError(abortFailure) })
            toastUploadFailure(musicText('music.upload.cancel_failed'), abortFailure)
          }
        }
        return
      }
      get().patchItem(id, {
        status: 'failed',
        controller: null,
        error: describeUploadError(error),
        uploadId,
      })
      toastUploadFailure(musicText('music.upload.failed_toast', { name: item.file.name }), error)
    }
  },

  async uploadAll() {
    if (get().bulkRunning) return
    const hasWork = () => get().items.some((item) => item.status === 'ready' || item.status === 'parsing')
    if (!hasWork()) return
    set({ bulkRunning: true })
    try {
      // Items still reading metadata join this run once parsing settles; ready ones start first.
      let idleTicks = 0
      while (get().items.some((item) => item.status === 'parsing') || get().items.some((item) => item.status === 'ready')) {
        const ready = get().items.filter((item) => item.status === 'ready')
        for (const item of ready) {
          const current = get().items.find((entry) => entry.id === item.id)
          if (!current || current.status !== 'ready') continue
          await get().uploadItem(item.id)
        }
        if (get().items.some((item) => item.status === 'parsing')) {
          await new Promise((resolve) => setTimeout(resolve, 60))
          idleTicks += 1
          if (idleTicks > 5000) break
          continue
        }
        break
      }
    } finally {
      set({ bulkRunning: false })
    }
  },

  cancel(id) {
    get().items.find((item) => item.id === id)?.controller?.abort()
  },

  retry(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || isQueueItemBusy(item)) return
    const previous = item.uploadId
    get().patchItem(id, { status: 'ready', progress: 0, error: null })
    void get().uploadItem(id, previous ?? undefined)
  },

  remove(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || isQueueItemBusy(item)) return
    if (item.uploadId && item.status !== 'done') {
      void musicApi.abortUpload(item.uploadId).catch((error) => {
        logger.warn('music/store/uploads', '[inkstone] A removed music upload task could not be aborted:', error)
      })
    }
    set((state) => ({ items: state.items.filter((entry) => entry.id !== id) }))
  },

  reset() {
    for (const item of get().items) item.controller?.abort()
    set({ items: [], bulkRunning: false, completedRevision: 0 })
  },
}))
