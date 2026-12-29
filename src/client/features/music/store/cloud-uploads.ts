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
import { buildUploadInitMetadata } from '@shared/music/upload-metadata'
import { useUi } from '../../../store/ui'
import { ApiError } from '../../../lib/api'
import { musicApi } from '../api'
import { musicText } from '../components/labels'
import { resolveCloudTargetDir, suffixedUploadName } from '../upload-preflight'
import { buildSidecarIndex, loadSidecarLyricText, mergeSidecarLyrics, pairSidecars, sidecarImageBlob } from '../upload-sidecars'
import type { UploadMetadata } from '../upload-metadata'
import { prepareUploadCover } from '../upload-cover'
import { completeMissingTrackAssets } from '../auto-assets'
import { canUseUploadWorker, hashInWorker } from '../upload-worker-client'
import { sha256HexOfBlob } from '../upload-hash'
import { logger } from '../logger'

export type CloudUploadTarget =
  | { kind: 'r2'; dir?: string }
  | { kind: 'webdav'; dir: string }
  | { kind: 'alist'; mountId: string; dir: string }

export type CloudUploadStatus = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled'

export interface CloudUploadTask {
  id: string
  name: string
  size: number
  loaded: number
  speedBps: number
  etaSeconds: number | null
  target: CloudUploadTarget
  targetLabel: string
  status: CloudUploadStatus
  error: string | null
  errorCode: string | null
  uploadId: string | null
  conflictStrategy: 'rename' | 'skip'
}

export interface CloudUploadAddOptions {
  preserveRelativePath?: boolean
  conflictStrategy?: 'rename' | 'skip'
  /** Companion `.lrc` and cover files selected with the audio batch, paired by folder and stem. */
  sidecars?: readonly File[]
}

interface CloudUploadsState {
  tasks: CloudUploadTask[]
  /** Bumped whenever a task reaches a terminal or cancelled state so open listings refresh. */
  revision: number
  paused: boolean
  pauseAll: () => void
  resumeAll: () => void
  addFiles: (files: readonly File[], target: CloudUploadTarget, options?: CloudUploadAddOptions) => number
  cancel: (id: string) => void
  cancelAll: () => void
  retry: (id: string) => void
  remove: (id: string) => void
  clearFinished: () => void
}

const MAX_UPLOAD_LABEL = Math.round(MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024))
const CONCURRENCY_LIMIT = 2
const MAX_CONFLICT_ATTEMPTS = 5

const files = new Map<string, File>()
const sidecarsByTask = new Map<string, { coverFile: File | null; lyricFile: File | null }>()
const controllers = new Map<string, AbortController>()
const running = new Set<string>()
const speedSamples = new Map<string, { loaded: number; at: number; bps: number }>()
let paused = false

export function computeUploadEtaSeconds(size: number, loaded: number, speedBps: number): number | null {
  if (speedBps <= 0 || size <= 0 || loaded >= size) return null
  return Math.max(1, Math.round((size - loaded) / speedBps))
}

function sampleUploadSpeed(id: string, loaded: number): number | null {
  const now = Date.now()
  const prev = speedSamples.get(id)
  if (!prev || now - prev.at < 400) return null
  const instantBps = ((loaded - prev.loaded) * 1000) / Math.max(1, now - prev.at)
  const bps = prev.bps > 0 ? Math.round(prev.bps * 0.6 + instantBps * 0.4) : Math.max(0, Math.round(instantBps))
  speedSamples.set(id, { loaded, at: now, bps })
  return bps
}

function localId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `cloud-upload-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function targetKey(target: CloudUploadTarget): string {
  if (target.kind === 'r2') return `r2:${target.dir ?? ''}`
  if (target.kind === 'webdav') return `webdav:${target.dir}`
  return `alist:${target.mountId}:${target.dir}`
}

function targetLabel(target: CloudUploadTarget): string {
  if (target.kind === 'r2') {
    const dir = target.dir ? ` · /${target.dir.replace(/^\/+/, '')}` : ''
    return `${musicText('music.cloud.source.r2')}${dir}`
  }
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

function isConflictError(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.code === 'music_upload_busy') return false
    return error.status === 409
  }
  return (error as { status?: number } | null)?.status === 409
}

export const useMusicCloudUploads = create<CloudUploadsState>((set, get) => {
  const patchTask = (id: string, patch: Partial<CloudUploadTask>, bumpRevision = false): void => {
    set((state) => ({
      tasks: state.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
      revision: bumpRevision ? state.revision + 1 : state.revision,
    }))
  }

  const patchLoaded = (id: string, loaded: number): void => {
    const speedBps = sampleUploadSpeed(id, loaded)
    set((state) => ({
      tasks: state.tasks.map((task) => task.id === id
        ? {
            ...task,
            loaded,
            speedBps: speedBps ?? task.speedBps,
            etaSeconds: computeUploadEtaSeconds(task.size, loaded, speedBps ?? task.speedBps),
          }
        : task),
    }))
  }

  const uploadR2Task = async (
    id: string,
    file: File,
    dir: string,
    signal: AbortSignal,
    resumeUploadId?: string | null,
  ): Promise<void> => {
    let uploadId: string | null = resumeUploadId ?? null
    let finished = false
    try {
      const format = formatFromFilename(file.name)
      if (!format) throw new Error(musicText('music.cloud.skip_reason.unsupported'))
      const { parseUploadMetadata } = await import('../upload-metadata')
      const parsed = await parseUploadMetadata(file)
      if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
      const sidecarPair = sidecarsByTask.get(id)
      let metadata: UploadMetadata = parsed.ok
        ? parsed.data
        : {
            title: file.name.replace(/\.[^.]+$/, ''),
            artists: [],
            album: '',
            durationMs: 0,
            format,
            bitrate: null,
            lyrics: '',
            tlyric: '',
            cover: null,
            gainDb: 0,
            peak: 0,
            loudnessSource: null,
          }
      if (sidecarPair?.lyricFile) {
        const sidecarLyrics = await loadSidecarLyricText(sidecarPair.lyricFile)
        metadata = { ...metadata, lyrics: mergeSidecarLyrics(metadata.lyrics, sidecarLyrics) }
      }
      const sidecarCoverBlob = sidecarPair?.coverFile ? sidecarImageBlob(sidecarPair.coverFile) : null
      const sha256 = canUseUploadWorker() ? await hashInWorker(file) : await sha256HexOfBlob(file)
      let partSize = file.size
      let uploadedParts = new Set<number>()
      if (uploadId) {
        const snapshot = await musicApi.uploadSnapshot(uploadId, signal).catch(() => null)
        if (!snapshot || (snapshot.upload.status !== 'uploading' && snapshot.upload.status !== 'completed')) {
          uploadId = null
        } else if (snapshot.upload.status === 'uploading') {
          uploadedParts = new Set(snapshot.uploadedParts)
        }
      }
      if (!uploadId) {
        const init = await musicApi.initUpload({
          filename: file.name,
          mime: MUSIC_MIME_BY_FORMAT[format],
          size: file.size,
          format,
          metadata: buildUploadInitMetadata(metadata),
          sha256,
          clientToken: localId(),
        }, signal)
        uploadId = init.uploadId
        partSize = init.partSize > 0 ? init.partSize : file.size
        uploadedParts = new Set(init.uploadedParts)
        patchTask(id, { uploadId })
      }
      const totalParts = Math.max(1, Math.ceil(file.size / partSize))
      for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
        if (uploadedParts.has(partNumber)) continue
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
      const coverCandidates = [metadata.cover, sidecarCoverBlob].filter((blob): blob is Blob => blob !== null)
      let uploadedCover = false
      for (const candidate of coverCandidates) {
        if (uploadedCover) break
        try {
          const prepared = await prepareUploadCover(candidate)
          if (!prepared.blob) continue
          await musicApi.uploadCover(uploadId, prepared.blob, undefined, signal)
          uploadedCover = true
          if (prepared.thumb) {
            try {
              await musicApi.uploadCoverThumb(uploadId, prepared.thumb, signal)
            } catch (thumbError) {
              if (signal.aborted || (thumbError instanceof Error && thumbError.name === 'AbortError')) throw thumbError
              logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload cover thumbnail failed:', thumbError)
            }
          }
        } catch (coverError) {
          if (signal.aborted || (coverError instanceof Error && coverError.name === 'AbortError')) throw coverError
          logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload cover was rejected; trying the next cover source:', coverError)
        }
      }
      if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
      let completed: Awaited<ReturnType<typeof musicApi.completeUpload>>
      try {
        completed = await musicApi.completeUpload(uploadId, signal)
      } catch (completeError) {
        if (signal.aborted || (completeError instanceof Error && completeError.name === 'AbortError')) throw completeError
        const snapshot = await musicApi.uploadSnapshot(uploadId).catch(() => null)
        if (snapshot && (snapshot.upload.status === 'completed' || snapshot.upload.status === 'uploading')) {
          completed = await musicApi.completeUpload(uploadId, signal)
        } else {
          throw completeError
        }
      }
      finished = true
      await completeMissingTrackAssets(completed.track, {
        lyricsPresent: Boolean(metadata.lyrics.trim()),
        coverPresent: Boolean(completed.track.coverKey || completed.track.coverUrl),
        signal,
      }).catch((error: unknown) => {
        logger.warn('music/store/cloud-uploads', '[inkstone] Automatic asset completion failed after upload:', error)
      })
      const r2Key = completed.track.r2Key
      if (dir && r2Key) {
        try {
          const moved = await musicApi.driveR2Move([r2Key], dir)
          if (!moved.moved.includes(r2Key)) {
            logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload finished but the folder move was skipped:', { uploadId, r2Key, dir })
          }
        } catch (moveError) {
          // The audio is already committed; a folder-move failure is a post-action, never a task failure.
          logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload finished but the folder move failed:', { uploadId, r2Key, dir, error: moveError })
        }
      }
    } finally {
      if (uploadId && !finished) {
        // Only abort while the server still owns an active uploading session; completed rows reject abort.
        const snapshot = await musicApi.uploadSnapshot(uploadId).catch(() => null)
        if (!snapshot || snapshot.upload.status === 'uploading') {
          await musicApi.abortUpload(uploadId).catch((abortError: unknown) => {
            logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload cleanup failed:', { uploadId, error: abortError })
          })
        }
      }
    }
  }

  const runTask = async (id: string): Promise<void> => {
    const task = get().tasks.find((entry) => entry.id === id)
    const file = files.get(id)
    if (!task || !file) return
    const controller = new AbortController()
    controllers.set(id, controller)
    speedSamples.delete(id)
    patchTask(id, { status: 'uploading', error: null, errorCode: null, loaded: 0, speedBps: 0, etaSeconds: null })
    try {
      for (let attempt = 1; attempt <= MAX_CONFLICT_ATTEMPTS; attempt += 1) {
        const candidate = attempt === 1 ? file : new File([file], suffixedUploadName(file.name, attempt), {
          type: file.type,
          lastModified: file.lastModified,
        })
        if (attempt > 1) {
          files.set(id, candidate)
          patchTask(id, { name: candidate.name, loaded: 0 })
        }
        try {
          if (task.target.kind === 'r2') {
            await uploadR2Task(id, candidate, task.target.dir ?? '', controller.signal, task.uploadId)
          } else if (task.target.kind === 'webdav') {
            await musicApi.driveWebdavUpload(task.target.dir, candidate, {
              signal: controller.signal,
              onProgress: (sent) => patchLoaded(id, sent),
            })
          } else {
            await musicApi.alistUpload(task.target.mountId, task.target.dir, candidate, {
              signal: controller.signal,
              onProgress: (sent) => patchLoaded(id, sent),
            })
          }
          if (task.target.kind !== 'r2') {
            await uploadTaskSidecars(id, task.target, controller.signal)
          }
          patchTask(id, { status: 'done', loaded: task.size, etaSeconds: null }, true)
          return
        } catch (error) {
          if (controller.signal.aborted || !isConflictError(error) || task.conflictStrategy === 'skip' || attempt === MAX_CONFLICT_ATTEMPTS) {
            throw error
          }
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        patchTask(id, { status: 'cancelled', error: null, errorCode: null }, true)
      } else {
        logger.warn('music/store/cloud-uploads', '[inkstone] A cloud upload failed:', error)
        const message = error instanceof Error ? error.message : String(error)
        const errorCode = error instanceof ApiError ? `${error.code} (${error.status})` : null
        patchTask(id, { status: 'failed', error: message, errorCode, etaSeconds: null }, true)
      }
    } finally {
      controllers.delete(id)
      speedSamples.delete(id)
    }
  }

  const uploadTaskSidecars = async (
    id: string,
    target: Exclude<CloudUploadTarget, { kind: 'r2' }>,
    signal: AbortSignal,
  ): Promise<void> => {
    const pair = sidecarsByTask.get(id)
    const sidecars = [pair?.coverFile, pair?.lyricFile].filter((file): file is File => Boolean(file))
    for (const sidecar of sidecars) {
      if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError')
      try {
        if (target.kind === 'webdav') {
          await musicApi.driveWebdavUpload(target.dir, sidecar, { signal })
        } else {
          await musicApi.alistUpload(target.mountId, target.dir, sidecar, { signal })
        }
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (error instanceof ApiError && error.status === 409) {
          logger.info('music/store/cloud-uploads', '[inkstone] Cloud upload sidecar already exists; keeping the remote file:', { name: sidecar.name })
          continue
        }
        // The audio upload already succeeded; a companion sidecar failure must not hide that.
        logger.warn('music/store/cloud-uploads', '[inkstone] Cloud upload sidecar failed:', { name: sidecar.name, error })
      }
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
    addFiles: (incoming, target, options) => {
      const conflictStrategy = options?.conflictStrategy ?? 'rename'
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
      const sidecarIndex = buildSidecarIndex(options?.sidecars ?? [])
      for (const file of valid) {
        const fileTarget: CloudUploadTarget = options?.preserveRelativePath
          ? { ...target, dir: resolveCloudTargetDir(taskTargetDir(target), file.webkitRelativePath) ?? taskTargetDir(target) } as CloudUploadTarget
          : target
        const key = fileKey(file, fileTarget)
        if (existing.has(key)) {
          duplicates += 1
          continue
        }
        existing.add(key)
        const id = localId()
        files.set(id, file)
        const pair = pairSidecars(file, sidecarIndex)
        if (pair.coverFile || pair.lyricFile) {
          sidecarsByTask.set(id, { coverFile: pair.coverFile, lyricFile: pair.lyricFile })
        }
        created.push({
          id,
          name: file.name,
          size: file.size,
          loaded: 0,
          speedBps: 0,
          etaSeconds: null,
          target: fileTarget,
          targetLabel: targetLabel(fileTarget),
          status: 'queued',
          error: null,
          errorCode: null,
          uploadId: null,
          conflictStrategy,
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
        patchTask(id, { status: 'cancelled', error: null, errorCode: null }, true)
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
      patchTask(id, { status: 'queued', error: null, errorCode: null, loaded: 0, uploadId: null })
      void pump()
    },
    remove: (id) => {
      const task = get().tasks.find((entry) => entry.id === id)
      if (!task || task.status === 'uploading') return
      files.delete(id)
      sidecarsByTask.delete(id)
      set({ tasks: get().tasks.filter((entry) => entry.id !== id) })
    },
    clearFinished: () => {
      const kept: CloudUploadTask[] = []
      for (const task of get().tasks) {
        if (isActive(task.status)) kept.push(task)
        else {
          files.delete(task.id)
          sidecarsByTask.delete(task.id)
        }
      }
      set({ tasks: kept })
    },
  }
})

function taskTargetDir(target: CloudUploadTarget): string {
  return target.kind === 'r2' ? (target.dir ?? '') : target.dir
}

export function cloudUploadSummary(tasks: readonly CloudUploadTask[]): {
  total: number
  done: number
  loaded: number
  size: number
  speedBps: number
  etaSeconds: number | null
  active: boolean
} {
  let loaded = 0
  let size = 0
  let done = 0
  let speedBps = 0
  let active = false
  for (const task of tasks) {
    loaded += task.loaded
    size += task.size
    if (task.status === 'done') done += 1
    if (isActive(task.status)) {
      active = true
      speedBps += task.speedBps
    }
  }
  return { total: tasks.length, done, loaded, size, speedBps, etaSeconds: computeUploadEtaSeconds(size, loaded, speedBps), active }
}
