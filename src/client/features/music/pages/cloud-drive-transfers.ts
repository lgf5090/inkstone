import { MUSIC_DRIVE_UPLOAD_MAX_BYTES } from '@shared/music/api'
import { MUSIC_MIME_BY_FORMAT, formatFromFilename } from '@shared/music/constants'
import { musicApi } from '../api'
import { musicText } from '../components/labels'
import { useUi } from '../../../store/ui'
import { toastFailure } from './parts/P2QueryState'
import { logger } from '../logger'

const MAX_UPLOAD_LABEL = Math.round(MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024))

export interface CloudUploadRuntime {
  start: (label: string, target: string) => void
  isCurrent: () => boolean
  update: (label: string) => void
  setController: (controller: AbortController) => void
  setUploadId: (uploadId: string) => void
  finish: () => void
}

export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size))
  return out
}

export function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

export function uploadable(file: File): boolean {
  return file.size > 0 && file.size <= MUSIC_DRIVE_UPLOAD_MAX_BYTES && formatFromFilename(file.name) !== null
}

export function toastNothingUploadable(files: readonly File[]): void {
  const tooLarge = files.some((file) => file.size > MUSIC_DRIVE_UPLOAD_MAX_BYTES)
  useUi.getState().toast({
    title: tooLarge
      ? musicText('music.cloud.upload_too_large', { size: MAX_UPLOAD_LABEL })
      : musicText('music.cloud.upload_none'),
    tone: 'warning',
  })
}

function toastSummary(valid: readonly File[], failed: number): void {
  useUi.getState().toast({
    title: musicText(failed === valid.length ? 'music.cloud.upload_failed' : 'music.cloud.upload_summary', {
      count: valid.length - failed,
    }),
    description: failed > 0 ? musicText('music.cloud.upload_partial', { count: failed }) : undefined,
    tone: failed > 0 ? 'warning' : 'success',
  })
}

export async function uploadWebdavFiles(files: readonly File[], path: string, runtime: CloudUploadRuntime): Promise<number> {
  const valid = files.filter(uploadable)
  if (valid.length === 0) {
    toastNothingUploadable(files)
    return 0
  }
  const targetPathLabel = path ? `/${path.replace(/^\/+/, '')}` : '/'
  runtime.start(
    musicText('music.cloud.upload_progress', { done: 0, total: valid.length }),
    `${musicText('music.cloud.source.webdav')} · ${targetPathLabel}`,
  )
  let failed = 0
  let completed = 0
  for (const [index, file] of valid.entries()) {
    if (!runtime.isCurrent()) break
    runtime.update(valid.length > 1
      ? musicText('music.cloud.upload_progress', { done: index + 1, total: valid.length })
      : musicText('music.cloud.uploading', { name: file.name }))
    try {
      const result = await musicApi.driveWebdavUpload(path, file)
      completed += 1
      if (!runtime.isCurrent()) break
      if (valid.length === 1) {
        useUi.getState().toast({
          title: musicText('music.cloud.upload_done', { name: baseName(result.path) }),
          tone: 'success',
        })
      }
    } catch (error) {
      if (!runtime.isCurrent()) break
      failed += 1
      if (valid.length === 1) toastFailure(musicText('music.cloud.upload_failed'), error)
    }
  }
  if (!runtime.isCurrent()) return completed
  if (valid.length > 1) toastSummary(valid, failed)
  runtime.finish()
  return completed
}

export async function uploadR2Files(files: readonly File[], runtime: CloudUploadRuntime): Promise<number> {
  const valid = files.filter(uploadable)
  if (valid.length === 0) {
    toastNothingUploadable(files)
    return 0
  }
  const { parseUploadMetadata } = await import('../upload-metadata')
  runtime.start(
    musicText('music.cloud.upload_progress', { done: 0, total: valid.length }),
    musicText('music.cloud.source.r2'),
  )
  const controller = new AbortController()
  runtime.setController(controller)
  let failed = 0
  let completed = 0
  for (const [index, file] of valid.entries()) {
    if (!runtime.isCurrent()) break
    runtime.update(valid.length > 1
      ? musicText('music.cloud.upload_progress', { done: index + 1, total: valid.length })
      : musicText('music.cloud.uploading', { name: file.name }))
    const format = formatFromFilename(file.name)
    let uploadId: string | null = null
    let finished = false
    try {
      if (!format) throw new Error('Unsupported audio format')
      const parsed = await parseUploadMetadata(file)
      if (!runtime.isCurrent()) throw new DOMException('Upload cancelled', 'AbortError')
      const metadata = parsed.ok
        ? parsed.data
        : {
            title: baseName(file.name).replace(/\.[^.]+$/, ''),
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
      }, controller.signal)
      uploadId = init.uploadId
      runtime.setUploadId(uploadId)
      if (!runtime.isCurrent()) throw new DOMException('Upload cancelled', 'AbortError')
      const partSize = init.partSize > 0 ? init.partSize : file.size
      const totalParts = Math.ceil(file.size / partSize)
      for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
        if (!runtime.isCurrent()) throw new DOMException('Upload cancelled', 'AbortError')
        const start = (partNumber - 1) * partSize
        await musicApi.uploadPart(
          uploadId,
          partNumber,
          file.slice(start, Math.min(start + partSize, file.size)),
          undefined,
          controller.signal,
        )
      }
      if (metadata.cover) await musicApi.uploadCover(uploadId, metadata.cover, undefined, controller.signal)
      if (!runtime.isCurrent()) throw new DOMException('Upload cancelled', 'AbortError')
      await musicApi.completeUpload(uploadId, controller.signal)
      finished = true
      completed += 1
    } catch (error) {
      if (runtime.isCurrent()) {
        failed += 1
        logger.warn('music/pages/cloud-drive-transfers', '[inkstone] A cloud-drive upload failed:', error)
      }
    } finally {
      if (uploadId && !finished) {
        await musicApi.abortUpload(uploadId).catch((abortError: unknown) => {
          logger.warn('music/pages/cloud-drive-transfers', '[inkstone] Cloud-drive upload cleanup failed:', { uploadId, error: abortError })
        })
      }
    }
    if (!runtime.isCurrent()) break
    runtime.update(musicText('music.cloud.upload_progress', { done: index + 1, total: valid.length }))
  }
  if (!runtime.isCurrent()) return completed
  toastSummary(valid, failed)
  runtime.finish()
  return completed
}
