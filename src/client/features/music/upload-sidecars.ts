/**
 * Companion (.lrc lyric and same-stem image) sidecar collection and pairing for music uploads.
 *
 * Pure matching logic shared by every upload entry path: sidecars never become standalone upload
 * tasks and never compete with the embedded cover or embedded timed lyrics of an audio file.
 */
import { MUSIC_COVER_MIME_BY_EXTENSION, normalizeMusicCoverMime } from '@shared/music/constants'
import { decodeLyricBytes } from './lyrics/lyric-import'
import { logger } from './logger'

export const SIDE_CAR_LRC_EXTENSION = 'lrc'
export const SIDE_CAR_IMAGE_EXTENSIONS: readonly string[] = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']
export const SIDE_CAR_ACCEPT = ['.lrc', ...SIDE_CAR_IMAGE_EXTENSIONS.map((ext) => `.${ext}`)].join(',')

const FOLDER_DEFAULT_STEMS: readonly string[] = ['cover', 'folder', 'front']
const MAX_LYRIC_CHARS = 20_000
const LRC_TIMESTAMP_PATTERN = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/

export type SidecarKind = 'lyrics' | 'image' | 'lrcx' | null

export interface SidecarCollection {
  /** Auto-bindable sidecars (images and standard `.lrc`), in their original input order. */
  files: File[]
  images: File[]
  lyrics: File[]
  /** Non-standard word-by-word lyric variants that are never auto-bound or reported as audio. */
  ignoredLrcx: File[]
}

export interface SidecarIndex {
  readonly lyricsByKey: ReadonlyMap<string, readonly File[]>
  readonly imagesByKey: ReadonlyMap<string, readonly File[]>
}

export interface SidecarPair {
  coverFile: File | null
  coverSource: 'same-stem' | 'folder-default' | null
  lyricFile: File | null
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLocaleLowerCase() : ''
}

function normalizeStem(stem: string): string {
  return stem.normalize('NFC').trim().replace(/[ .]+$/u, '').toLocaleLowerCase()
}

function directoryKeyOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  if (slash < 0) return ''
  return normalized
    .slice(0, slash)
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/')
    .normalize('NFC')
    .toLocaleLowerCase()
}

const originalUploadNames = new WeakMap<File, string>()

/** Remember the user-facing filename before conflict renaming rewrites a File in place. */
export function rememberOriginalUploadName(file: File, originalName: string): void {
  originalUploadNames.set(file, originalName)
}

function originalUploadName(file: File): string {
  return originalUploadNames.get(file) ?? file.name
}

function entryOf(file: File): { dir: string; stem: string } {
  const name = originalUploadName(file)
  const relative = (file.webkitRelativePath || '').replace(/\\/g, '/')
  const slash = relative.lastIndexOf('/')
  const rawPath = slash >= 0 ? `${relative.slice(0, slash + 1)}${name}` : name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return { dir: directoryKeyOf(rawPath), stem: normalizeStem(stem) }
}

function pairKey(dir: string, stem: string): string {
  return `${dir}\u0000${stem}`
}

export function sidecarKind(file: File | string): SidecarKind {
  const name = typeof file === 'string' ? file : (file.webkitRelativePath || file.name)
  const base = name.replace(/\\/g, '/').split('/').pop() ?? name
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = base.slice(dot + 1).toLocaleLowerCase()
  if (ext === SIDE_CAR_LRC_EXTENSION) return 'lyrics'
  if (SIDE_CAR_IMAGE_EXTENSIONS.includes(ext)) return 'image'
  if (ext === 'lrcx') return 'lrcx'
  return null
}

export function isSidecarFile(file: File): boolean {
  const kind = sidecarKind(file)
  return kind === 'lyrics' || kind === 'image'
}

export function collectSidecars(files: readonly File[]): SidecarCollection {
  const autoFiles: File[] = []
  const images: File[] = []
  const lyrics: File[] = []
  const ignoredLrcx: File[] = []
  for (const file of files) {
    const kind = sidecarKind(file)
    if (kind === 'image') {
      images.push(file)
      autoFiles.push(file)
    } else if (kind === 'lyrics') {
      lyrics.push(file)
      autoFiles.push(file)
    } else if (kind === 'lrcx') {
      ignoredLrcx.push(file)
    }
  }
  return { files: autoFiles, images, lyrics, ignoredLrcx }
}

function sortImagesByPreference(files: readonly File[]): File[] {
  return [...files].sort((a, b) => {
    const rankA = SIDE_CAR_IMAGE_EXTENSIONS.indexOf(extensionOf(a.name))
    const rankB = SIDE_CAR_IMAGE_EXTENSIONS.indexOf(extensionOf(b.name))
    const effectiveA = rankA < 0 ? SIDE_CAR_IMAGE_EXTENSIONS.length : rankA
    const effectiveB = rankB < 0 ? SIDE_CAR_IMAGE_EXTENSIONS.length : rankB
    return effectiveA - effectiveB || a.name.localeCompare(b.name)
  })
}

export function buildSidecarIndex(sidecars: readonly File[]): SidecarIndex {
  const lyricBuckets = new Map<string, File[]>()
  const imageBuckets = new Map<string, File[]>()
  for (const file of sidecars) {
    const kind = sidecarKind(file)
    if (kind !== 'lyrics' && kind !== 'image') continue
    const { dir, stem } = entryOf(file)
    const key = pairKey(dir, stem)
    const target = kind === 'lyrics' ? lyricBuckets : imageBuckets
    const bucket = target.get(key)
    if (bucket) bucket.push(file)
    else target.set(key, [file])
  }
  const lyricsByKey = new Map<string, readonly File[]>()
  for (const [key, bucket] of lyricBuckets) {
    lyricsByKey.set(key, [...bucket].sort((a, b) => a.name.localeCompare(b.name)))
  }
  const imagesByKey = new Map<string, readonly File[]>()
  for (const [key, bucket] of imageBuckets) {
    imagesByKey.set(key, sortImagesByPreference(bucket))
  }
  return { lyricsByKey, imagesByKey }
}

export function pairSidecars(trackFile: File, index: SidecarIndex): SidecarPair {
  const { dir, stem } = entryOf(trackFile)
  const lyricFile = index.lyricsByKey.get(pairKey(dir, stem))?.[0] ?? null
  const stemImage = index.imagesByKey.get(pairKey(dir, stem))?.[0]
  if (stemImage) {
    return { coverFile: stemImage, coverSource: 'same-stem', lyricFile }
  }
  for (const defaultStem of FOLDER_DEFAULT_STEMS) {
    const fallback = index.imagesByKey.get(pairKey(dir, defaultStem))?.[0]
    if (fallback) return { coverFile: fallback, coverSource: 'folder-default', lyricFile }
  }
  return { coverFile: null, coverSource: null, lyricFile }
}

/** Give a sidecar image the whitelisted MIME its extension implies when the OS left `File.type` blank. */
export function sidecarImageBlob(file: File): Blob {
  if (normalizeMusicCoverMime(file.type)) return file
  const mime = MUSIC_COVER_MIME_BY_EXTENSION[extensionOf(file.name)]
  return mime ? new Blob([file], { type: mime }) : file
}

export function hasLyricTimestamps(text: string): boolean {
  return LRC_TIMESTAMP_PATTERN.test(text)
}

/** Embedded timed lyrics win; a timed sidecar fills missing lyrics or replaces untimed plain text. */
export function mergeSidecarLyrics(embedded: string, sidecar: string): string {
  const cleanSidecar = sidecar.trim().slice(0, MAX_LYRIC_CHARS).trim()
  if (!cleanSidecar || !hasLyricTimestamps(cleanSidecar)) return embedded
  if (!embedded.trim() || !hasLyricTimestamps(embedded)) return cleanSidecar
  return embedded
}

/** Best-effort decode of an optional sidecar lyric: a bad sidecar must never fail the audio upload. */
export async function loadSidecarLyricText(file: File): Promise<string> {
  try {
    return decodeLyricBytes(new Uint8Array(await file.arrayBuffer())).trim()
  } catch (error) {
    // Optional companion text only: skipping it keeps the embedded lyrics and audio upload intact.
    logger.warn('upload-sidecars', 'Skipping unreadable sidecar LRC file', error)
    return ''
  }
}
