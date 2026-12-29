/** Client entry for music upload metadata: offloads local parsing to a worker, with a local fallback. */
import { parseBlob } from 'music-metadata'
import { parseUploadMetadataLocal, metadataOf, sniffAudioFormat, sniffImageMime, imageComplete, tagsTruncated } from './upload-metadata-local'
import type { UploadMetadataResult } from './upload-metadata-local'
import { canUseUploadWorker, metadataInWorker } from './upload-worker-client'
import { musicApi } from './api'
import { logger } from './logger'

/** A remote file is read in growing heads: tags live at the start, artwork may push the boundary. */
const REMOTE_HEAD_BYTES = [2 * 1024 * 1024, 8 * 1024 * 1024] as const
const REMOTE_DURATION_TIMEOUT_MS = 10_000
const REMOTE_HEAD_TIMEOUT_MS = 30_000

export type { UploadMetadata, UploadMetadataResult } from './upload-metadata-local'
export { sniffAudioFormat, normalizeUploadArtists } from './upload-metadata-local'

const MAX_DURATION_SCAN_BYTES = 32 * 1024 * 1024
const LOCAL_DURATION_TIMEOUT_MS = 5_000

function readLocalDuration(file: File): Promise<number> {
  if (typeof Audio === 'undefined' || typeof URL === 'undefined') return Promise.resolve(0)
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = new Audio()
    let settled = false
    const finish = (value: number): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      audio.removeEventListener('loadedmetadata', onReady)
      audio.removeEventListener('error', onError)
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
      resolve(value)
    }
    const onReady = (): void => finish(audio.duration > 0 && Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0)
    const onError = (): void => finish(0)
    const timer = window.setTimeout(() => finish(0), LOCAL_DURATION_TIMEOUT_MS)
    audio.preload = 'metadata'
    audio.addEventListener('loadedmetadata', onReady)
    audio.addEventListener('error', onError)
    audio.src = url
    audio.load()
  })
}

export async function parseUploadMetadata(file: File): Promise<UploadMetadataResult> {
  let result: UploadMetadataResult
  if (canUseUploadWorker()) {
    try {
      result = await metadataInWorker(file)
    } catch (error) {
      logger.warn('music/upload-metadata', '[inkstone] Metadata worker failed; parsing on the main thread:', error)
      result = await parseUploadMetadataLocal(file)
    }
  } else {
    result = await parseUploadMetadataLocal(file)
  }
  if (result.ok && result.data.durationMs === 0 && file.size > MAX_DURATION_SCAN_BYTES) {
    result.data.durationMs = await readLocalDuration(file)
  }
  return result
}
/** Read the first `limit` bytes of a same-origin stream and stop paying for the rest. */
async function readHead(url: string, limit: number): Promise<{ bytes: Uint8Array; complete: boolean }> {
  const signal = AbortSignal.timeout(REMOTE_HEAD_TIMEOUT_MS)
  const response = await musicApi.mediaProbe(url, {
    headers: { Range: `bytes=0-${limit - 1}` },
    signal,
  })
  if (!response.ok) throw new Error(`The audio stream answered ${response.status}`)
  const contentRange = response.headers.get('content-range')
  const rangedTotal = contentRange ? /\/(\d+)$/.exec(contentRange)?.[1] : undefined
  const contentLength = Number(response.headers.get('content-length') ?? '')
  const total = rangedTotal
    ? Number(rangedTotal)
    : response.status === 200 && Number.isFinite(contentLength) && contentLength > 0
      ? contentLength
      : null
  const reader = response.body?.getReader()
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer())
    const bytes = whole.subarray(0, limit)
    return { bytes, complete: bytes.byteLength >= whole.byteLength }
  }
  const chunks: Uint8Array[] = []
  let read = 0
  try {
    while (read < limit) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value?.byteLength) continue
      const take = value.byteLength > limit - read ? value.subarray(0, limit - read) : value
      chunks.push(take)
      read += take.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {
      // The head was already read; a cancel after the stream closed is not a metadata failure.
    })
  }
  const bytes = new Uint8Array(read)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, complete: total === null ? read < limit : read >= total }
}

/**
 * Ask the audio element for a duration when the tags did not carry one (an MP3 without a Xing frame,
 * for instance). `preload='metadata'` fetches only what the demuxer needs and does not start playback.
 */
function readRemoteDuration(url: string): Promise<number> {
  if (typeof Audio === 'undefined') return Promise.resolve(0)
  return new Promise((resolve) => {
    const audio = new Audio()
    let settled = false
    const finish = (value: number): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      audio.removeEventListener('loadedmetadata', onReady)
      audio.removeEventListener('error', onError)
      audio.removeAttribute('src')
      audio.load()
      resolve(value)
    }
    const onReady = (): void => {
      finish(audio.duration > 0 && Number.isFinite(audio.duration)
        ? Math.round(audio.duration * 1000)
        : 0)
    }
    const onError = (): void => finish(0)
    const timer = window.setTimeout(() => finish(0), REMOTE_DURATION_TIMEOUT_MS)
    audio.preload = 'metadata'
    audio.addEventListener('loadedmetadata', onReady)
    audio.addEventListener('error', onError)
    audio.src = url
    audio.load()
  })
}

/**
 * Read tags from a cloud reference that was imported without moving its bytes.
 *
 * The reference's own stream route is used, so WebDAV and Alist credentials never reach this code.
 * A tag header normally fits the first head; artwork can push it further, so the same prefix is
 * fetched again at a larger bound only when parsing asked for more bytes. Files such as an M4A with
 * its `moov` atom at the end can still answer with the duration the element reports.
 */
export async function parseRemoteTrackMetadata(track: {
  id: string
  title: string
  format: string
  size: number | null
}): Promise<UploadMetadataResult> {
  const url = `/api/music/media/stream/${encodeURIComponent(track.id)}`
  let lastError: unknown = null
  for (const [index, step] of REMOTE_HEAD_BYTES.entries()) {
    const limit = track.size && track.size > 0 ? Math.min(step, track.size) : step
    try {
      const head = await readHead(url, limit)
      if (head.bytes.byteLength === 0) break
      try {
        const exact = new Uint8Array(head.bytes.byteLength)
        exact.set(head.bytes)
        if (!head.complete && tagsTruncated(exact) && index < REMOTE_HEAD_BYTES.length - 1) {
          lastError = new Error('The tags extend beyond this prefix')
          continue
        }
        const metadata = await parseBlob(new Blob([exact]), { duration: false, skipCovers: false })
        let durationMs = Math.max(0, Math.round((metadata.format.duration ?? 0) * 1000))
        if (durationMs === 0) durationMs = await readRemoteDuration(url)
        const picture = metadata.common.picture?.[0]
        const pictureBytes = picture ? new Uint8Array(picture.data) : null
        const coverIncomplete = Boolean(
          picture && pictureBytes && !head.complete
          && !imageComplete(pictureBytes, sniffImageMime(pictureBytes, picture.format || 'image/jpeg')),
        )
        if (coverIncomplete && index < REMOTE_HEAD_BYTES.length - 1) {
          lastError = new Error('The embedded cover is incomplete')
          continue
        }
        const data = metadataOf(metadata, track.title, durationMs, track.format, sniffAudioFormat(exact))
        if (coverIncomplete) data.cover = null
        return { ok: true, data }
      } catch (error) {
        lastError = error
        // Only a prefix that already reached the end of the file cannot grow into a readable tag.
        if (head.complete) break
      }
    } catch (error) {
      lastError = error
      break
    }
  }

  const durationMs = await readRemoteDuration(url)
  if (durationMs > 0) {
    return {
      ok: true,
      data: {
        title: track.title,
        artists: [],
        album: '',
        durationMs,
        format: track.format,
        bitrate: null,
        cover: null,
        gainDb: 0,
        peak: 0,
        loudnessSource: null,
        lyrics: '',
        tlyric: '',
      },
    }
  }
  return {
    ok: false,
    error: lastError instanceof Error ? lastError.message : 'Metadata could not be read',
  }
}

