/**
 * Shared request helpers, field limits and minute budgets for the music cloud routes.
 *
 * The R2, WebDAV, transfer and Alist modules keep their route files focused on request flow while
 * sharing path de-duplication, filename cleanup and the batch limits that guard each import.
 */
import { MUSIC_DRIVE_IMPORT_MAX_PATHS, MUSIC_DRIVE_UPLOAD_MAX_BYTES } from '@shared/music/api'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { type MusicMount, type MusicTrack } from '@shared/music/model'
import { ApiError } from '../lib/errors'
import { createMinuteBudget } from '../lib/rate-limit'
import { MusicStore } from '../music/store'
import { sanitizeMusicFilename } from '../music/metadata'
import { resolveMusicWebdav } from '../music/cloud/config'
import { resolveAlistMount, statAlistFile } from '../music/cloud/alist'
import { statMusicObject } from '../music/cloud/webdav'

/** Room for fifty maximum-length paths plus their JSON punctuation. */
export const IMPORT_BODY_LIMIT = 64 * 1024
/** One parsed tag document plus a cover at the image ceiling. */
export const METADATA_FORM_LIMIT = MUSIC_LIMITS.coverMaxBytes + 128 * 1024
export const TRANSFER_BODY_LIMIT = 16 * 1024
/** A 64 MB transfer may legitimately take several minutes on a slow cloud drive. */
export const TRANSFER_TIMEOUT_MS = 5 * 60_000
export const TRANSFER_MAX_BYTES = MUSIC_DRIVE_UPLOAD_MAX_BYTES
export const TRANSFER_USER_AGENT = 'Mozilla/5.0 (compatible; Inkstone/1.0; +https://github.com/shuaiplus/inkstone)'
export const TRANSFER_REFERER = 'https://music.163.com'
export const UPLOAD_FILENAME_MAX = 180
export const PLAYLIST_ID_MAX = 128
export const MOVE_LIMIT = 60
export const MOVE_MESSAGE = 'Too many cloud music moves. Try again in a minute.'
export const TRANSFER_LIMIT = 20
export const TRANSFER_MESSAGE = 'Too many cloud transfers. Try again in a minute.'
export const ALIST_UPLOAD_LIMIT = 20
export const ALIST_UPLOAD_MESSAGE = 'Too many Alist uploads. Try again in a minute.'
export const moveBudget = createMinuteBudget(MOVE_LIMIT, MOVE_MESSAGE)
export const transferBudget = createMinuteBudget(TRANSFER_LIMIT, TRANSFER_MESSAGE)
export const alistUploadBudget = createMinuteBudget(ALIST_UPLOAD_LIMIT, ALIST_UPLOAD_MESSAGE)

export function boundedBody(body: ReadableStream<Uint8Array>, maxBytes: number): {
  stream: ReadableStream<Uint8Array>
  bytes: () => number
  exceeded: () => boolean
} {
  let count = 0
  let exceeded = false
  const stream = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (exceeded) return
      count += chunk.byteLength
      if (count > maxBytes) {
        exceeded = true
        controller.error(new Error('transfer_too_large'))
        return
      }
      controller.enqueue(chunk)
    },
  }))
  return { stream, bytes: () => count, exceeded: () => exceeded }
}

export function transferFilename(track: MusicTrack, format: string, pattern: string): string {
  const rendered = (pattern || '{title} - {artist}')
    .replaceAll('{title}', track.title)
    .replaceAll('{artist}', track.artists.map((artist) => artist.name).join(', '))
    .replaceAll('{album}', track.album)
    .replaceAll('{quality}', 'original')
    .replaceAll('{ext}', format)
    .trim()
  const stem = (rendered || track.title).replace(/\.[A-Za-z0-9]{2,5}$/, '')
  return sanitizeMusicFilename(`${stem}.${format}`)
}

export async function uniqueWebdavPath(
  ctx: Awaited<ReturnType<typeof resolveMusicWebdav>>,
  filename: string,
  trackId: string,
): Promise<string> {
  if (!(await statMusicObject(ctx, filename))) return filename
  const stem = filename.replace(/\.[^.]+$/, '')
  const extension = filename.slice(stem.length)
  const suffix = trackId.slice(-6)
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const candidate = sanitizeMusicFilename(`${stem} (${suffix}${attempt === 1 ? '' : `-${attempt}`})${extension}`)
    if (!(await statMusicObject(ctx, candidate))) return candidate
  }
  throw new ApiError(409, 'conflict', 'A free file name could not be found on the WebDAV target.')
}

export async function uniqueAlistPath(
  ctx: Awaited<ReturnType<typeof resolveAlistMount>>,
  filename: string,
  trackId: string,
): Promise<string> {
  const exists = async (candidate: string): Promise<boolean> => {
    return (await statAlistFile(ctx, candidate)) !== null
  }
  if (!(await exists(filename))) return filename
  const stem = filename.replace(/\.[^.]+$/, '')
  const extension = filename.slice(stem.length)
  const suffix = trackId.slice(-6)
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const candidate = sanitizeMusicFilename(`${stem} (${suffix}${attempt === 1 ? '' : `-${attempt}`})${extension}`)
    if (!(await exists(candidate))) return candidate
  }
  throw new ApiError(409, 'conflict', 'A free file name could not be found on the Alist mount.')
}

export const OBJECT_BATCH_MAX = 100

export function objectKeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('Name at least one object to delete.')
  }
  if (value.length > OBJECT_BATCH_MAX) {
    throw ApiError.badRequest(`Delete at most ${OBJECT_BATCH_MAX} objects at a time.`)
  }
  const keys = value.map((entry) => {
    if (typeof entry !== 'string') throw ApiError.badRequest('Each object key must be text.')
    return entry.trim()
  }).filter(Boolean)
  const unique = [...new Set(keys)]
  if (!unique.length) throw ApiError.badRequest('Name at least one object to delete.')
  for (const key of unique) {
    if (key.length > 512 || !key.startsWith('music/') || key.includes('..')) {
      throw ApiError.badRequest('That object key is not a music object.')
    }
  }
  return unique
}

export function importPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('Name at least one file to import.')
  }
  if (value.length > MUSIC_DRIVE_IMPORT_MAX_PATHS) {
    throw ApiError.badRequest(`Import at most ${MUSIC_DRIVE_IMPORT_MAX_PATHS} files at a time.`)
  }
  const paths = value.map((entry) => {
    if (typeof entry !== 'string') throw ApiError.badRequest('Each path must be text.')
    return entry.trim()
  }).filter(Boolean)
  const unique = [...new Set(paths)]
  if (!unique.length) throw ApiError.badRequest('Name at least one file to import.')
  return unique
}

export async function targetPlaylist(value: unknown, store: MusicStore): Promise<string | null> {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > PLAYLIST_ID_MAX) {
    throw ApiError.badRequest('That playlist id is not valid.')
  }
  const playlist = await store.getPlaylist(value)
  if (!playlist) throw ApiError.notFound('That playlist does not exist.')
  return playlist.id
}

export function uploadFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') throw ApiError.badRequest('That file has no usable name.')
  if (cleaned.length > UPLOAD_FILENAME_MAX) throw ApiError.badRequest('That file name is too long.')
  return cleaned
}

/** The file name without its extension; the path is the fallback when the name is all extension. */
export function trackTitle(filename: string, path: string): string {
  const dot = filename.lastIndexOf('.')
  const stem = dot > 0 ? filename.slice(0, dot).trim() : ''
  return stem || filename || path
}

export const MOUNT_BODY_LIMIT = 8 * 1024

export function mountNotFound(): ApiError {
  return ApiError.notFound('That Alist mount does not exist.')
}

export async function loadMount(store: MusicStore, id: string): Promise<MusicMount> {
  const mount = await store.getMount(id)
  if (!mount || mount.kind !== 'alist') throw mountNotFound()
  return mount
}
