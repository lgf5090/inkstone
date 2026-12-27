/**
 * App-wide cloud drive upload queue.
 *
 * Cloud uploads (R2 multipart, WebDAV PUT, Alist PUT) live here instead of inside a page component so
 * browsing another folder, switching source tabs, opening the upload manager or leaving the cloud
 * page never cancels them. Only an explicit cancel aborts a task; the source tab refreshes its
 * listing when `revision` advances after a task finishes.
 */
import { create } from 'zustand'
import { MUSIC_DRIVE_UPLOAD_MAX_BYTES } from '@shared/music/api'
import { MUSIC_MIME_BY_FORMAT, formatFromFilename } from '@shared/music/constants'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { musicText } from '../components/labels'
import { logger } from '../logger'

export type CloudUploadTarget =
  | { kind: 'r2' }
  | { kind: 'webdav'; dir: string }
  | { kind: 'alist'; mountId: string; dir: string }

export type CloudUploadStatus = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled'

export interface CloudUploadTask {
  id: string
  name: string
  size: number
  loaded: number
  target: CloudUploadTarget
  targetLabel: string
  status: CloudUploadStatus
  error: string | null
  uploadId: string | null
}

interface CloudUploadsState {
  tasks: CloudUploadTask[]
  /** Bumped whenever a task reaches a terminal or cancelled state so open listings refresh. */
  revision: number
  paused: boolean
  pauseAll: () => void
  resumeAll: () => void
  addFiles: (files: readonly File[], target: CloudUploadTarget) => number
  cancel: (id: string) => void
  cancelAll: () => void
  retry: (id: string) => void
  remove: (id: string) => void
  clearFinished: () => void
}

const MAX_UPLOAD_LABEL = Math.round(MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024))
/** Two uploads run at once; more would fight for the same uplink and make every progress bar crawl. */
const CONCURRENCY_LIMIT = 2

const files = new Map<string, File>()
const controllers = new Map<string, AbortController>()
const running = new Set<string>()
let paused = false

function localId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `cloud-upload-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function targetKey(target: CloudUploadTarget): string {
  if (target.kind === 'r2') return 'r2'
  if (target.kind === 'webdav') return `webdav:${target.dir}`
  return `alist:${target.mountId}:${target.dir}`
}

function targetLabel(target: CloudUploadTarget): string {
  if (target.kind === 'r2') return musicText('music.cloud.source.r2')
  const dir = target.dir ? `/${target.dir.replace(/^\/+/, '')}` : '/'
  if (target.kind === 'webdav') return `${musicText('music.cloud.source.webdav')} · ${dir}`
  return `${musicText('music.cloud.source.alist')} · ${dir}`
}

function fileKey(file: File, target: CloudUploadTarget): string {
  return `${targetKey(target)}\0${file.name}\0${file.size}\0${file.lastModified}`
}

function isActive(status: CloudUploadStatus): boolean {
  return status === 'queued' || status === 'uploading'
}

export const useMusicCloudUploads = create<CloudUploadsState>((set, get) => {
  const patchTask = (id: string, patch: Partial<CloudUploadTask>, bumpRevision = false): void => {
    set((state) => ({
      tasks: state.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
      revision: bumpRevision ? state.revision + 1 : state.revision,
    }))
  }

  const patchLoaded = (id: string, loaded: number): void => {
    patchTask(id, { loaded })
  }

  const uploadR2Task = async (id: string, file: File, signal: AbortSignal): Promise<void> => {
    let uploadId: string | null = null
    let finished = false
    try {
      const format = formatFromFilename(file.name)
      if (!format) throw new Error('Unsupported audio format')
      const { parseUploadMetadata } = await import('../upload-metadata')
      const parsed = await parseUploadMetadata(file)
      if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
      const metadata = parsed.ok
        ? parsed.data
        : {
            title: file.name.replace(/\.[^.]+$/, ''),
            artists: [],
            album: '',
            durationMs: 0,
            bitrate: null,
            lyrics: '',
            cover: null,
          }
      const init = await musicApi.initUpload({
        filename: file.name,
        mime: MUSIC_MIME_BY_FORMAT[format],
        size: file.size,
        format,
        metadata: {
          title: metadata.title,
          artists: metadata.artists,
          album: metadata.album,
          durationMs: metadata.durationMs,
          bitrate: metadata.bitrate,
          lyrics: metadata.lyrics,
        },
      }, signal)
      uploadId = init.uploadId
      patchTask(id, { uploadId })
      const partSize = init.partSize > 0 ? init.partSize : file.size
      const totalParts = Math.max(1, Math.ceil(file.size / partSize))
      for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
        if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
        const start = (partNumber - 1) * partSize
        const end = Math.min(start + partSize, file.size)
        await musicApi.uploadPart(
          uploadId,
          partNumber,
          file.slice(start, end),
          (sent) => patchLoaded(id, start + Math.min(sent, end - start)),
          signal,
        )
        patchLoaded(id, end)
      }
      if (metadata.cover) await musicApi.uploadCover(uploadId, metadata.cover, undefined, signal)
      if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
      await musicApi.completeUpload(uploadId, signal)
      finished = true
    } finally {
      if (uploadId && !finished) {
        await musicApi.abortUpload(uploadId).catch((abortError: unknown) => {
          logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload cleanup failed:', { uploadId, error: abortError })
        })
      }
    }
  }

  const runTask = async (id: string): Promise<void> => {
    const task = get().tasks.find((entry) => entry.id === id)
    const file = files.get(id)
    if (!task || !file) return
    const controller = new AbortController()
    controllers.set(id, controller)
    patchTask(id, { status: 'uploading', error: null, loaded: 0 })
    try {
      if (task.target.kind === 'r2') {
        await uploadR2Task(id, file, controller.signal)
      } else if (task.target.kind === 'webdav') {
        await musicApi.driveWebdavUpload(task.target.dir, file, {
          signal: controller.signal,
          onProgress: (sent) => patchLoaded(id, sent),
        })
      } else {
        await musicApi.alistUpload(task.target.mountId, task.target.dir, file, {
          signal: controller.signal,
          onProgress: (sent) => patchLoaded(id, sent),
        })
      }
      patchTask(id, { status: 'done', loaded: task.size }, true)
    } catch (error) {
      if (controller.signal.aborted) {
        patchTask(id, { status: 'cancelled', error: null }, true)
      } else {
        logger.warn('music/store/cloud-uploads', '[inkstone] A cloud upload failed:', error)
        const message = error instanceof Error ? error.message : String(error)
        patchTask(id, { status: 'failed', error: message }, true)
      }
    } finally {
      controllers.delete(id)
    }
  }

  const pump = (): void => {
    if (paused) return
    while (running.size < CONCURRENCY_LIMIT) {
      const next = get().tasks.find((task) => task.status === 'queued' && !running.has(task.id))
      if (!next) break
      running.add(next.id)
      void runTask(next.id).finally(() => {
        running.delete(next.id)
        if (get().tasks.some((task) => task.status === 'queued')) pump()
      })
    }
  }

  return {
    tasks: [],
    revision: 0,
    paused: false,
    pauseAll: () => {
      paused = true
      set({ paused: true })
    },
    resumeAll: () => {
      paused = false
      set({ paused: false })
      pump()
    },
    addFiles: (incoming, target) => {
      const valid = incoming.filter((file) => file.size > 0
        && file.size <= MUSIC_DRIVE_UPLOAD_MAX_BYTES
        && formatFromFilename(file.name) !== null)
      if (valid.length === 0) {
        const tooLarge = incoming.some((file) => file.size > MUSIC_DRIVE_UPLOAD_MAX_BYTES)
        useUi.getState().toast({
          title: tooLarge
            ? musicText('music.cloud.upload_too_large', { size: MAX_UPLOAD_LABEL })
            : musicText('music.cloud.upload_none'),
          tone: 'warning',
        })
        return 0
      }
      const state = get()
      const existing = new Set<string>()
      for (const task of state.tasks) {
        if (!isActive(task.status)) continue
        const known = files.get(task.id)
        if (known) existing.add(fileKey(known, task.target))
      }
      const created: CloudUploadTask[] = []
      let duplicates = 0
      for (const file of valid) {
        const key = fileKey(file, target)
        if (existing.has(key)) {
          duplicates += 1
          continue
        }
        existing.add(key)
        const id = localId()
        files.set(id, file)
        created.push({
          id,
          name: file.name,
          size: file.size,
          loaded: 0,
          target,
          targetLabel: targetLabel(target),
          status: 'queued',
          error: null,
          uploadId: null,
        })
      }
      if (created.length > 0) set({ tasks: [...state.tasks, ...created] })
      if (duplicates > 0) {
        useUi.getState().toast({
          title: musicText('music.cloud.upload_duplicates', { count: duplicates }),
          tone: 'default',
        })
      }
      if (created.length > 0) void pump()
      return created.length
    },
    cancel: (id) => {
      const task = get().tasks.find((entry) => entry.id === id)
      if (!task || !isActive(task.status)) return
      if (task.status === 'queued') {
        patchTask(id, { status: 'cancelled', error: null }, true)
        return
      }
      controllers.get(id)?.abort()
    },
    cancelAll: () => {
      for (const task of get().tasks) {
        if (isActive(task.status)) get().cancel(task.id)
      }
    },
    retry: (id) => {
      const task = get().tasks.find((entry) => entry.id === id)
      if (!task || task.status !== 'failed' && task.status !== 'cancelled') return
      if (!files.has(id)) return
      patchTask(id, { status: 'queued', error: null, loaded: 0, uploadId: null })
      void pump()
    },
    remove: (id) => {
      const task = get().tasks.find((entry) => entry.id === id)
      if (!task || task.status === 'uploading') return
      files.delete(id)
      set({ tasks: get().tasks.filter((entry) => entry.id !== id) })
    },
    clearFinished: () => {
      const kept: CloudUploadTask[] = []
      for (const task of get().tasks) {
        if (isActive(task.status)) kept.push(task)
        else files.delete(task.id)
      }
      set({ tasks: kept })
    },
  }
})

export function cloudUploadSummary(tasks: readonly CloudUploadTask[]): {
  total: number
  done: number
  loaded: number
  size: number
  active: boolean
} {
  let loaded = 0
  let size = 0
  let done = 0
  let active = false
  for (const task of tasks) {
    loaded += task.loaded
    size += task.size
    if (task.status === 'done') done += 1
    if (isActive(task.status)) active = true
  }
  return { total: tasks.length, done, loaded, size, active }
}