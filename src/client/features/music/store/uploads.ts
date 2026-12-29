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
import { planBatchUpload, suffixedUploadName, type UploadConflictStrategy, type UploadPreflightSkip } from '../upload-preflight'
import { prepareUploadCover } from '../upload-cover'
import { canUseUploadWorker, hashInWorker } from '../upload-worker-client'
import { sha256HexOfBlob } from '../upload-hash'
import { buildUploadInitMetadata } from '@shared/music/upload-metadata'
import { buildSidecarIndex, loadSidecarLyricText, mergeSidecarLyrics, pairSidecars, sidecarImageBlob } from '../upload-sidecars'
import { computeUploadEtaSeconds } from './cloud-uploads'
import { completeMissingTrackAssets } from '../auto-assets'
import { useMusicLibrary } from './library'
import { logger } from '../logger'

export type QueueStatus = 'parsing' | 'ready' | 'uploading' | 'paused' | 'cover' | 'completing' | 'done' | 'failed' | 'aborted'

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
  gainDb?: number
  peak?: number
  loudnessSource?: 'replaygain' | 'r128' | null
  albumArtist?: string
  genre?: string
  year?: number | null
  discNo?: number | null
  trackNo?: number | null
  composer?: string
  rating?: number | null
  status: QueueStatus
  progress: number
  loadedBytes: number
  speedBps: number
  etaSeconds: number | null
  error: string | null
  errorCode: string | null
  note: string | null
  duplicate: boolean
  uploadId: string | null
  clientToken?: string | null
  sha256?: string | null
  targetDir: string
  track: MusicTrack | null
  controller: AbortController | null
}

export interface MusicUploadsState {
  items: QueueItem[]
  bulkRunning: boolean
  /** Lets the mounted uploads page refresh its server-backed task list after a completion. */
  completedRevision: number
  targetDir: string
  conflictStrategy: UploadConflictStrategy
  preflightSkipped: UploadPreflightSkip[]
  addFiles: (files: FileList | readonly File[], completedUploads?: readonly MusicUpload[]) => Promise<void>
  patchItem: (id: string, patch: Partial<QueueItem>) => void
  uploadItem: (id: string, resumeUploadId?: string) => Promise<void>
  uploadAll: () => Promise<void>
  pause: (id: string) => void
  resumePaused: (id: string) => void
  cancel: (id: string) => void
  retry: (id: string) => void
  retryAllFailed: () => Promise<void>
  clearFinished: () => void
  clearPreflightSkipped: () => void
  setTargetDir: (dir: string) => void
  setConflictStrategy: (strategy: UploadConflictStrategy) => void
  resumeServerUpload: (upload: MusicUpload, file: File) => Promise<boolean>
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

const UPLOAD_ERROR_KEYS: Record<string, import('../components/labels').MusicMessageKey> = {
  music_quota_exceeded: 'music.upload.error.quota',
  music_upload_match_mismatch: 'music.upload.error.bad_format',
  music_upload_mime_mismatch: 'music.upload.error.bad_format',
  music_upload_invalid_size: 'music.upload.error.invalid_size',
  music_upload_busy: 'music.upload.error.busy',
  music_upload_name_conflict: 'music.upload.error.name_conflict',
  source_disabled: 'music.upload.error.source_disabled',
}

export function describeUploadError(error: unknown): string {
  if (error instanceof ApiError) {
    const key = UPLOAD_ERROR_KEYS[error.code]
    if (key) return musicText(key)
    // HTTP 413 (payload/quota too large) maps to the localized quota notice even without a music code.
    if (error.status === 413) return musicText('music.upload.error.quota')
    const detail = describeErrorCode(error)
    return musicText('music.upload.error.generic') + (detail ? ' [' + detail + ']' : '')
  }
  if (error instanceof TypeError) return musicText('music.upload.error.network')
  return error instanceof Error ? error.message : musicText('music.upload.error.generic')
}

function describeErrorCode(error: unknown): string | null {
  if (error instanceof ApiError) return error.status > 0 ? `${error.code} (${error.status})` : error.code
  if (error instanceof Error && error.name !== 'Error') return error.name
  return null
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

const pausedIds = new Set<string>()
const claimedIds = new Set<string>()

async function readRemainingQuotaBytes(): Promise<number | null> {
  try {
    const drive = await musicApi.drive()
    const breakdown = drive.r2.breakdown
    if (!breakdown || breakdown.quotaBytes <= 0) return null
    return Math.max(0, breakdown.quotaBytes - (breakdown.activeAudioBytes + breakdown.coverBytes + breakdown.trashBytes))
  } catch (error) {
    // Best-effort precheck: server still enforces R2 quota per multipart session.
    logger.warn('music/store/uploads', 'Upload quota precheck failed; deferring to server quota enforcement.', error)
    return null
  }
}

async function moveToTargetDir(item: QueueItem, track: MusicTrack): Promise<string | null> {
  const dir = item.targetDir.trim().replace(/^\/+|\/+$/g, '')
  if (!dir || !track.r2Key) return null
  try {
    const result = await musicApi.driveR2Move([track.r2Key], dir)
    if (result.skipped.length > 0) {
      useUi.getState().toast({ title: musicText('music.upload.target_dir_skipped', { dir }), tone: 'warning' })
      return musicText('music.upload.target_dir_skipped', { dir })
    }
    return musicText('music.upload.target_dir_moved', { dir })
  } catch (error) {
    logger.warn('music/store/uploads', 'Moving completed upload into target folder failed.', error)
    toastUploadFailure(musicText('music.upload.target_dir_failed', { dir }), error)
    return musicText('music.upload.target_dir_failed', { dir })
  }
}

function parsingItem(id: string, file: File, format: MusicFormat, duplicate: boolean, targetDir: string): QueueItem {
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
    loadedBytes: 0,
    speedBps: 0,
    etaSeconds: null,
    error: null,
    errorCode: null,
    note: null,
    duplicate,
    uploadId: null,
    targetDir,
    track: null,
    controller: null,
  }
}

export const useMusicUploads = create<MusicUploadsState>((set, get) => ({
  items: [],
  bulkRunning: false,
  completedRevision: 0,
  targetDir: '',
  conflictStrategy: 'rename',
  preflightSkipped: [],

  async addFiles(fileList, completedUploads = []) {
    const files = Array.from(fileList)
    if (files.length === 0) return
    const plan = planBatchUpload({ files, maxFileBytes: MUSIC_LIMITS.uploadMaxBytes })
    const sidecarIndex = buildSidecarIndex(plan.sidecars.files)
    const skipped: UploadPreflightSkip[] = [...plan.skipped]
    const seen = new Set(get().items.map((item) => fileKey(item.file)))
    const parseQueue: Array<{ id: string; file: File; format: MusicFormat }> = []

    for (const file of plan.accepted) {
      const id = localId()
      const format = formatFromFilename(file.name)
      if (!format) continue
      const key = fileKey(file)
      if (seen.has(key)) {
        skipped.push({ name: file.webkitRelativePath || file.name, reason: 'duplicate' })
        continue
      }
      seen.add(key)
      const duplicate = completedUploads.some(
        (entry) => entry.status === 'completed'
          && entry.filename.toLocaleLowerCase() === file.name.toLocaleLowerCase()
          && entry.size === file.size,
      )
      set((state) => ({ items: [...state.items, parsingItem(id, file, format, duplicate, get().targetDir)] }))
      parseQueue.push({ id, file, format })
    }

    if (skipped.length > 0) {
      set((state) => ({ preflightSkipped: [...state.preflightSkipped, ...skipped] }))
      useUi.getState().toast({
        title: musicText('music.upload.preflight_skipped_toast', { count: skipped.length }),
        tone: 'warning',
      })
    }
    if (plan.accepted.length === 0 && plan.sidecars.files.length > 0) {
      useUi.getState().toast({
        title: musicText('music.cloud.preflight_sidecar_only'),
        tone: 'warning',
      })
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
    const parseOne = async (entry: { id: string; file: File; format: MusicFormat }): Promise<void> => {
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
        const preparedCover = cover.blob ? await prepareUploadCover(cover.blob) : { blob: null, note: null, thumb: null }
        const sidecarPair = pairSidecars(entry.file, sidecarIndex)
        const sidecarCover = sidecarPair.coverFile
          ? acceptableUploadCover(sidecarImageBlob(sidecarPair.coverFile))
          : { blob: null, note: null }
        const preparedSidecar = sidecarCover.blob && !preparedCover.blob
          ? await prepareUploadCover(sidecarCover.blob)
          : { blob: null, note: null, thumb: null }
        const coverNote = cover.note ?? (preparedCover.note ? musicText(preparedCover.note) : null)
        const sidecarLyrics = sidecarPair.lyricFile ? await loadSidecarLyricText(sidecarPair.lyricFile) : ''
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
          cover: preparedCover.blob ?? preparedSidecar.blob,
          lyrics: mergeSidecarLyrics(parsed.data.lyrics, sidecarLyrics),
          gainDb: parsed.data.gainDb,
          peak: parsed.data.peak,
          loudnessSource: parsed.data.loudnessSource,
          albumArtist: parsed.data.albumArtist ?? '',
          genre: parsed.data.genre ?? '',
          year: parsed.data.year ?? null,
          discNo: parsed.data.discNo ?? null,
          trackNo: parsed.data.trackNo ?? null,
          composer: parsed.data.composer ?? '',
          rating: parsed.data.rating ?? null,
          note: coverNote ?? sidecarCover.note ?? formatNote,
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
    let item = get().items.find((entry) => entry.id === id)
    if (!item) return
    if (isQueueItemBusy(item)) {
      if (claimedIds.has(id) && item.status === 'uploading') claimedIds.delete(id)
      else return
    }
    pausedIds.delete(id)
    const targetDir = item.targetDir || get().targetDir
    const controller = new AbortController()
    get().patchItem(id, {
      status: 'uploading',
      progress: 0,
      loadedBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      error: null,
      errorCode: null,
      targetDir,
      uploadId: resumeUploadId ?? item.uploadId ?? null,
      track: null,
      controller,
    })
    item = get().items.find((entry) => entry.id === id) ?? item

    let uploadId: string | null = resumeUploadId ?? item.uploadId ?? null
    try {
      let partSize = item.file.size <= MUSIC_LIMITS.uploadSinglePartBytes
        ? item.file.size
        : MUSIC_LIMITS.uploadPartBytes
      let uploadedParts = new Set<number>()
      let completedServerSide = false
      let coverStored = false

      if (uploadId) {
        const snapshot = await musicApi.uploadSnapshot(uploadId, controller.signal)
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
        let filename = item.file.name
        const conflictStrategy = get().conflictStrategy
        const clientToken = item.clientToken || (typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        get().patchItem(id, { clientToken })
        const sha256 = item.sha256 || (canUseUploadWorker() ? await hashInWorker(item.file) : await sha256HexOfBlob(item.file))
        get().patchItem(id, { sha256 })
        for (let attempt = 0; ; attempt += 1) {
          try {
            const init = await musicApi.initUpload({
              filename,
              mime: MUSIC_MIME_BY_FORMAT[item.format],
              size: item.file.size,
              format: item.format,
              metadata: buildUploadInitMetadata(item),
              sha256,
              clientToken,
            }, controller.signal)
            uploadId = init.uploadId
            partSize = init.partSize > 0 ? init.partSize : partSize
            uploadedParts = new Set(init.uploadedParts)
            get().patchItem(id, { uploadId })
            break
          } catch (error) {
            if (error instanceof ApiError && error.code === 'music_upload_name_conflict' && attempt < 5) {
              if (conflictStrategy === 'skip') {
                throw new Error(musicText('music.upload.error.conflict_skip', { name: filename }))
              }
              filename = suffixedUploadName(filename, attempt + 1)
              continue
            }
            throw error
          }
        }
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
          (sum, partNumber) => sum + Math.min(partSize, item!.file.size - (partNumber - 1) * partSize),
          0,
        )
        let speedBps = 0
        let lastSampleTime = Date.now()
        let lastSampleLoaded = uploadedBytes
        const inFlight = new Map<number, number>()
        get().patchItem(id, { loadedBytes: uploadedBytes, progress: Math.min(99, Math.round((uploadedBytes / item.file.size) * 100)) })
        for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
          if (controller.signal.aborted) throw abortError()
          if (uploadedParts.has(partNumber)) continue
          const start = (partNumber - 1) * partSize
          const chunk = item.file.slice(start, Math.min(start + partSize, item.file.size))
          await musicApi.uploadPart(uploadId, partNumber, chunk, (sent) => {
            inFlight.set(partNumber, Math.min(sent, chunk.size))
            const current = get().items.find((entry) => entry.id === id)
            if (!current) return
            const now = Date.now()
            const elapsed = now - lastSampleTime
            const loaded = Math.min(item!.file.size, uploadedBytes + [...inFlight.values()].reduce((sum, value) => sum + value, 0))
            if (elapsed >= 400 || loaded === item!.file.size) {
              const instant = elapsed > 0 ? ((loaded - lastSampleLoaded) * 1000) / elapsed : 0
              speedBps = speedBps > 0 ? speedBps * 0.6 + instant * 0.4 : instant
              lastSampleTime = now
              lastSampleLoaded = loaded
            }
            const percent = Math.min(99, Math.round((loaded / item!.file.size) * 100))
            if (percent !== current.progress || elapsed >= 400) {
              get().patchItem(id, {
                progress: percent,
                loadedBytes: loaded,
                speedBps: Math.round(speedBps),
                etaSeconds: computeUploadEtaSeconds(item!.file.size, loaded, speedBps),
              })
            }
          }, controller.signal)
          uploadedParts.add(partNumber)
          uploadedBytes += chunk.size
          inFlight.delete(partNumber)
        }

        const fresh = get().items.find((entry) => entry.id === id)
        if (fresh?.cover && !coverStored) {
          get().patchItem(id, { status: 'cover' })
          try {
            const preparedCover = await prepareUploadCover(fresh.cover)
            const prepared = preparedCover.blob ?? fresh.cover
            await musicApi.uploadCover(uploadId, prepared, undefined, controller.signal)
            if (preparedCover.thumb) {
              try {
                await musicApi.uploadCoverThumb(uploadId, preparedCover.thumb, controller.signal)
              } catch (thumbError) {
                if (controller.signal.aborted || isAbort(thumbError)) throw thumbError
                // The main cover is already saved; a failed thumbnail only costs image weight.
                logger.warn('music/store/uploads', '[inkstone] Music upload cover thumbnail failed:', thumbError)
              }
            }
          } catch (coverError) {
            if (controller.signal.aborted || isAbort(coverError)) throw coverError
            // A rejected cover must not discard an already-uploaded audio object: drop the rejected
            // blob locally so retries never resend it, and finish the audio upload.
            logger.warn('music/store/uploads', '[inkstone] Music upload cover was rejected; continuing with audio only:', coverError)
            get().patchItem(id, { cover: null, note: musicText('music.upload.cover_skipped') })
          }
        }
        get().patchItem(id, { status: 'completing', progress: 100, speedBps: 0, etaSeconds: null })
      }

      let completed: Awaited<ReturnType<typeof musicApi.completeUpload>>
      try {
        completed = await musicApi.completeUpload(uploadId, controller.signal)
      } catch (completeError) {
        if (controller.signal.aborted || isAbort(completeError)) throw completeError
        // The response may have been lost after the server committed. Read the durable task state
        // before retrying; never start a fresh upload or abort a task whose status is unknown.
        const snapshot = await musicApi.uploadSnapshot(uploadId).catch(() => null)
        if (snapshot && (snapshot.upload.status === 'completed' || snapshot.upload.status === 'uploading')) {
          completed = await musicApi.completeUpload(uploadId, controller.signal)
        } else {
          throw completeError
        }
      }
      const assets = await completeMissingTrackAssets(completed.track, {
        lyricsPresent: Boolean(item.lyrics.trim()),
        coverPresent: Boolean(completed.track.coverKey || completed.track.coverUrl),
        signal: controller.signal,
      }).catch((error: unknown) => {
        logger.warn('music/store/uploads', '[inkstone] Automatic asset completion failed after upload:', error)
        return { track: completed.track, lyricsMatched: false, coverUpdated: false }
      })
      const completedTrack = assets.track
      useMusicLibrary.getState().upsertUpload({
        ...completed.upload,
        trackId: completedTrack.id,
      })
      const finalItem = get().items.find((entry) => entry.id === id) ?? item
      const dirNote = await moveToTargetDir(finalItem, completedTrack)
      get().patchItem(id, {
        status: 'done',
        progress: 100,
        loadedBytes: item.file.size,
        speedBps: 0,
        etaSeconds: null,
        track: completedTrack,
        // Release in-memory cover Blob once persisted on the server.
        cover: null,
        controller: null,
        error: null,
        errorCode: null,
        uploadId,
        note: dirNote ?? finalItem.note,
      })
      set((state) => ({ completedRevision: state.completedRevision + 1 }))
      useUi.getState().toast({
        title: musicText('music.upload.done_toast', { name: item.file.name }),
        tone: 'success',
      })
    } catch (error) {
      if (pausedIds.has(id)) {
        pausedIds.delete(id)
        // Pause keeps the server-side multipart session open for later resume.
        get().patchItem(id, { status: 'paused', controller: null, error: null, uploadId, speedBps: 0, etaSeconds: null })
        return
      }
      if (controller.signal.aborted || isAbort(error)) {
        get().patchItem(id, { status: 'aborted', controller: null, error: null, uploadId, speedBps: 0, etaSeconds: null })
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
        errorCode: describeErrorCode(error),
        speedBps: 0,
        etaSeconds: null,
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
      const budget: { remaining: number | null } = { remaining: await readRemainingQuotaBytes() }
      const claimNext = (): string | null => {
        for (const item of get().items) {
          if (item.status !== 'ready' || isQueueItemBusy(item)) continue
          const remaining = budget.remaining
          if (remaining !== null) {
            if (item.file.size > remaining) {
              get().patchItem(item.id, {
                status: 'failed',
                error: musicText('music.upload.error.quota_precheck', {
                  size: formatBytes(item.file.size),
                  remaining: formatBytes(remaining),
                }),
                errorCode: 'music_quota_exceeded_precheck',
              })
              continue
            }
            budget.remaining = remaining - item.file.size
          }
          claimedIds.add(item.id)
          get().patchItem(item.id, { status: 'uploading' })
          return item.id
        }
        return null
      }

      const worker = async (): Promise<void> => {
        let idleTicks = 0
        for (;;) {
          const claimed = claimNext()
          if (claimed) {
            idleTicks = 0
            await get().uploadItem(claimed)
            continue
          }
          if (get().items.some((item) => item.status === 'parsing')) {
            await new Promise((resolve) => setTimeout(resolve, 60))
            idleTicks += 1
            if (idleTicks > 5000) break
            continue
          }
          break
        }
      }

      await Promise.all(Array.from({ length: 2 }, () => worker()))
      const blocked = get().items.filter((entry) => entry.errorCode === 'music_quota_exceeded_precheck').length
      if (blocked > 0) {
        useUi.getState().toast({
          title: musicText('music.upload.quota_precheck_blocked', { count: blocked }),
          tone: 'warning',
        })
      }
    } finally {
      set({ bulkRunning: false })
    }
  },

  pause(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || !isQueueItemBusy(item)) return
    pausedIds.add(id)
    if (item.controller) item.controller.abort()
    else get().patchItem(id, { status: 'paused', speedBps: 0, etaSeconds: null })
  },

  resumePaused(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || item.status !== 'paused') return
    pausedIds.delete(id)
    void get().uploadItem(id, item.uploadId ?? undefined)
  },

  cancel(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item) return
    pausedIds.delete(id)
    item.controller?.abort()
    if (item.status === 'paused') {
      if (item.uploadId) {
        void musicApi.abortUpload(item.uploadId).catch((error) => {
          logger.warn('music/store/uploads', 'Aborting a paused upload failed.', error)
        })
      }
      get().patchItem(id, { status: 'aborted', uploadId: item.uploadId })
    }
  },

  retry(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || isQueueItemBusy(item)) return
    pausedIds.delete(id)
    const previous = item.uploadId
    get().patchItem(id, { status: 'ready', progress: 0, error: null, errorCode: null })
    void get().uploadItem(id, previous ?? undefined)
  },

  async retryAllFailed() {
    if (get().bulkRunning) return
    const ids = get().items
      .filter((item) => item.status === 'failed' || item.status === 'aborted' || item.status === 'paused')
      .map((item) => item.id)
    set({ bulkRunning: true })
    try {
      for (const id of ids) {
        const item = get().items.find((entry) => entry.id === id)
        if (!item || isQueueItemBusy(item)) continue
        const previous = item.uploadId
        get().patchItem(id, { status: 'ready', progress: 0, error: null, errorCode: null })
        await get().uploadItem(id, previous ?? undefined)
      }
    } finally {
      set({ bulkRunning: false })
    }
  },

  clearFinished() {
    set((state) => ({
      items: state.items.filter((item) => item.status !== 'done' && item.status !== 'failed' && item.status !== 'aborted'),
    }))
  },

  clearPreflightSkipped: () => set({ preflightSkipped: [] }),
  setTargetDir: (dir) => {
    const cleaned = dir.trim().replace(/^\/+|\/+$/g, '')
    set((state) => ({
      targetDir: cleaned,
      items: state.items.map((item) => (item.status === 'done' ? item : { ...item, targetDir: cleaned })),
    }))
  },
  setConflictStrategy: (strategy) => set({ conflictStrategy: strategy }),

  async resumeServerUpload(upload, file) {
    if (file.size !== upload.size || file.name.toLocaleLowerCase() !== upload.filename.toLocaleLowerCase()) {
      useUi.getState().toast({ title: musicText('music.upload.resume_mismatch'), tone: 'warning' })
      return false
    }
    if (upload.sha256) {
      const localHash = canUseUploadWorker() ? await hashInWorker(file) : await sha256HexOfBlob(file)
      if (localHash !== upload.sha256) {
        useUi.getState().toast({ title: musicText('music.upload.resume_mismatch'), tone: 'warning' })
        return false
      }
    }
    const format = formatFromFilename(file.name) ?? 'mp3'
    let item = get().items.find(
      (entry) => entry.file.size === file.size && entry.file.name.toLocaleLowerCase() === file.name.toLocaleLowerCase() && entry.status !== 'done',
    )
    if (item && isQueueItemBusy(item)) return false
    if (!item) {
      item = { ...parsingItem(localId(), file, format, false, get().targetDir), status: 'ready', uploadId: upload.id, sha256: upload.sha256 ?? null }
      set((state) => ({ items: [...state.items, item!] }))
    } else {
      get().patchItem(item.id, { status: 'ready', error: null, errorCode: null, note: null, sha256: upload.sha256 ?? item.sha256 })
    }
    // Fill metadata (cover, lyrics) missing from a local restore without overwriting server-side assets.
    const current = get().items.find((entry) => entry.id === item!.id)
    if (current && (!current.cover || !current.lyrics)) {
      try {
        const { parseUploadMetadata } = await import('../upload-metadata')
        const parsed = await parseUploadMetadata(file)
        if (parsed.ok) {
          const prepared = current.cover ? { blob: null, note: null, thumb: null } : await prepareUploadCover(parsed.data.cover)
          get().patchItem(current.id, {
            title: current.title || parsed.data.title,
            artists: current.artists.length ? current.artists : parsed.data.artists,
            album: current.album || parsed.data.album,
            durationMs: current.durationMs || parsed.data.durationMs,
            bitrate: current.bitrate ?? parsed.data.bitrate,
            cover: current.cover ?? prepared.blob,
            lyrics: current.lyrics || parsed.data.lyrics,
            gainDb: current.gainDb ?? parsed.data.gainDb,
            peak: current.peak ?? parsed.data.peak,
            loudnessSource: current.loudnessSource ?? parsed.data.loudnessSource,
            albumArtist: current.albumArtist || (parsed.data.albumArtist ?? ''),
          })
        }
      } catch (error) {
        logger.warn('music/store/uploads', '[inkstone] Metadata could not be reparsed while resuming:', error)
      }
    }
    await get().uploadItem(item.id, upload.id)
    return true
  },

  remove(id) {
    const item = get().items.find((entry) => entry.id === id)
    if (!item || isQueueItemBusy(item)) return
    pausedIds.delete(id)
    if (item.uploadId && item.status !== 'done') {
      void musicApi.abortUpload(item.uploadId).catch((error) => {
        logger.warn('music/store/uploads', '[inkstone] A removed music upload task could not be aborted:', error)
      })
    }
    set((state) => ({ items: state.items.filter((entry) => entry.id !== id) }))
  },

  reset() {
    for (const item of get().items) item.controller?.abort()
    pausedIds.clear()
    claimedIds.clear()
    set({ items: [], bulkRunning: false, completedRevision: 0, preflightSkipped: [] })
  },
}))
