/**
 * Read-only traversal and incremental metadata scan for device-local music.
 *
 * A directory handle gives file handles, not filesystem events. The scan therefore walks the tree
 * read-only, pairs same-folder `.lrc` and image sidecars by stem, and compares each audio file's
 * size, modified time and sidecar signatures with the cached entry. Only new or changed entries are
 * parsed through music-metadata; removed entries are reported so their blob URLs can be revoked.
 */
import { formatFromFilename, MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicTrack } from '@shared/music/model'
import { decodeLyricBytes } from '../lyrics/lyric-import'
import { logger } from '../logger'
import { parseUploadMetadataLocal, type UploadMetadata, type UploadMetadataResult } from '../upload-metadata-local'
import { mergeSidecarLyrics, sidecarImageBlob, sidecarKind } from '../upload-sidecars'
import {
  LOCAL_DEVICE_SOURCE,
  type LocalDeviceDirectoryHandleLike,
  type LocalDeviceEntry,
  type LocalDeviceFileHandleLike,
  type LocalDeviceScanSummary,
  type StoredLocalEntry,
} from './types'

const MAX_DEPTH = 8
const MAX_FILES = 5_000
const MAX_LYRIC_BYTES = MUSIC_LIMITS.lyricMaxBytes
const IMAGE_EXTENSION_ORDER = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']

export interface LocalDeviceScanSource {
  relativePath: string
  file: File
  fileHandle?: LocalDeviceFileHandleLike
}

export interface LocalDirectoryCollection {
  sources: LocalDeviceScanSource[]
  truncated: boolean
  skipped: number
}

export interface LocalDeviceScanResult {
  entries: LocalDeviceEntry[]
  summary: LocalDeviceScanSummary
}

export function isLocalDeviceTrackId(trackId: string): boolean {
  return trackId.startsWith(`${LOCAL_DEVICE_SOURCE}:`)
}

export function localDeviceTrackId(directoryId: string, relativePath: string): string {
  return `${LOCAL_DEVICE_SOURCE}:${directoryId}:${relativePath}`
}

function normalizeStem(stem: string): string {
  return stem.normalize('NFC').trim().replace(/[ .]+$/u, '').toLocaleLowerCase()
}

function pairKeyOf(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  const dir = slash >= 0 ? normalized.slice(0, slash).normalize('NFC').toLocaleLowerCase() : ''
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  return `${dir}\u0000${normalizeStem(stem)}`
}

function extensionOf(relativePath: string): string {
  const base = relativePath.replace(/\\/g, '/').split('/').pop() ?? relativePath
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLocaleLowerCase() : ''
}

function fileSignature(file: File): string {
  return `${file.size}:${file.lastModified}`
}

function imageRank(relativePath: string): number {
  const rank = IMAGE_EXTENSION_ORDER.indexOf(extensionOf(relativePath))
  return rank < 0 ? IMAGE_EXTENSION_ORDER.length : rank
}

async function* iterateDirectory(
  directory: LocalDeviceDirectoryHandleLike,
): AsyncGenerator<LocalDeviceFileHandleLike | LocalDeviceDirectoryHandleLike> {
  if (typeof directory.entries === 'function') {
    for await (const [, child] of directory.entries()) yield child
    return
  }
  if (typeof directory.values === 'function') {
    for await (const child of directory.values()) yield child
    return
  }
  throw new Error('This directory handle cannot be listed')
}

/**
 * Walk a picked directory without writing anything. Hidden directories and files are ignored, and
 * both depth and file count are bounded so a huge folder cannot freeze the page.
 */
export async function collectLocalDirectoryFiles(
  root: LocalDeviceDirectoryHandleLike,
): Promise<LocalDirectoryCollection> {
  const sources: LocalDeviceScanSource[] = []
  let truncated = false
  let skipped = 0

  const walk = async (
    directory: LocalDeviceDirectoryHandleLike,
    prefix: string,
    depth: number,
  ): Promise<void> => {
    if (depth > MAX_DEPTH) {
      truncated = true
      return
    }
    for await (const child of iterateDirectory(directory)) {
      if (sources.length >= MAX_FILES) {
        truncated = true
        return
      }
      if (child.name.startsWith('.')) continue
      const relativePath = prefix ? `${prefix}/${child.name}` : child.name
      if (child.kind === 'directory') {
        await walk(child as LocalDeviceDirectoryHandleLike, relativePath, depth + 1)
        continue
      }
      if (child.kind !== 'file' && typeof (child as LocalDeviceFileHandleLike).getFile !== 'function') continue
      const fileKind = sidecarKind(child.name)
      const isAudio = formatFromFilename(child.name) !== null
      if (!isAudio && fileKind !== 'lyrics' && fileKind !== 'image') continue
      try {
        const file = await (child as LocalDeviceFileHandleLike).getFile()
        sources.push({ relativePath, file, fileHandle: child as LocalDeviceFileHandleLike })
      } catch (error) {
        skipped += 1
        logger.warn('music/local-device/scan', '[inkstone] Skipping an unreadable local file:', error)
      }
    }
  }

  await walk(root, '', 0)
  return { sources, truncated, skipped }
}

export function buildLocalDeviceTrack(input: {
  id: string
  relativePath: string
  file: File
  metadata: UploadMetadata | null
  coverUrl: string
}): MusicTrack {
  const { id, relativePath, file, metadata, coverUrl } = input
  const baseName = relativePath.replace(/\\/g, '/').split('/').pop() ?? relativePath
  const fallbackTitle = baseName.replace(/\.[^.]+$/, '').trim() || baseName
  const format = metadata?.format || formatFromFilename(baseName) || ''
  return {
    id,
    provider: 'upload',
    providerId: relativePath,
    kind: 'song',
    title: metadata?.title || fallbackTitle,
    artists: (metadata?.artists ?? []).map((name: string) => ({ id: '', name })),
    album: metadata?.album ?? '',
    albumId: '',
    ...(metadata?.albumArtist ? { albumArtist: metadata.albumArtist } : {}),
    ...(metadata?.genre ? { genre: metadata.genre } : {}),
    ...(metadata?.year != null ? { year: metadata.year } : {}),
    ...(metadata?.discNo != null ? { discNo: metadata.discNo } : {}),
    ...(metadata?.trackNo != null ? { trackNo: metadata.trackNo } : {}),
    ...(metadata?.composer ? { composer: metadata.composer } : {}),
    ...(metadata?.rating != null ? { rating: metadata.rating } : {}),
    coverUrl,
    coverKey: '',
    durationMs: metadata?.durationMs ?? 0,
    format,
    bitrate: metadata?.bitrate ?? null,
    size: file.size,
    sha256: '',
    r2Key: null,
    source: LOCAL_DEVICE_SOURCE,
    sourceQuality: metadata?.format || '',
    ...(metadata?.gainDb !== undefined ? { gainDb: metadata.gainDb } : {}),
    ...(metadata?.peak !== undefined ? { peak: metadata.peak } : {}),
    ...(metadata?.loudnessSource ? { loudnessSource: metadata.loudnessSource } : {}),
    createdAt: file.lastModified || 0,
    updatedAt: file.lastModified || 0,
  }
}

async function readSidecarLyric(file: File): Promise<string> {
  try {
    const bytes = new Uint8Array(await file.slice(0, MAX_LYRIC_BYTES).arrayBuffer())
    return decodeLyricBytes(bytes).trim()
  } catch (error) {
    // An unreadable optional lyric sidecar must not discard the playable local audio track.
    logger.warn('music/local-device/scan', '[inkstone] Skipping an unreadable local lyric sidecar:', error)
    return ''
  }
}

interface SidecarPair {
  lrc?: LocalDeviceScanSource
  images: LocalDeviceScanSource[]
}

function indexSidecars(sources: readonly LocalDeviceScanSource[]): Map<string, SidecarPair> {
  const index = new Map<string, SidecarPair>()
  for (const source of sources) {
    const kind = sidecarKind(source.relativePath)
    if (kind !== 'lyrics' && kind !== 'image') continue
    const key = pairKeyOf(source.relativePath)
    const pair = index.get(key) ?? { images: [] }
    if (kind === 'lyrics') {
      if (!pair.lrc) pair.lrc = source
    } else {
      pair.images.push(source)
    }
    index.set(key, pair)
  }
  for (const pair of index.values()) {
    pair.images.sort((left, right) => (
      imageRank(left.relativePath) - imageRank(right.relativePath)
      || left.file.name.localeCompare(right.file.name)
    ))
  }
  return index
}

export async function scanLocalDeviceSources(options: {
  directoryId: string
  sources: readonly LocalDeviceScanSource[]
  previous: ReadonlyMap<string, StoredLocalEntry>
  createCoverUrl: (trackId: string, blob: Blob) => string
  parseMetadata?: (file: File) => Promise<UploadMetadataResult>
  truncated?: boolean
  skipped?: number
}): Promise<LocalDeviceScanResult> {
  const parseMetadata = options.parseMetadata ?? parseUploadMetadataLocal
  const sidecars = indexSidecars(options.sources)
  const entries: LocalDeviceEntry[] = []
  const currentPaths = new Set<string>()
  let added = 0
  let updated = 0
  let unchanged = 0
  const skipped = options.skipped ?? 0

  for (const source of options.sources) {
    if (sidecarKind(source.relativePath) !== null) continue
    if (formatFromFilename(source.relativePath) === null) continue
    const relativePath = source.relativePath
    currentPaths.add(relativePath)
    const trackId = localDeviceTrackId(options.directoryId, relativePath)
    const pair = sidecars.get(pairKeyOf(relativePath))
    const lrcSource = pair?.lrc
    const imageSource = pair?.images[0]
    const lrcSignature = lrcSource ? fileSignature(lrcSource.file) : ''
    const coverSignature = imageSource ? fileSignature(imageSource.file) : ''
    const previous = options.previous.get(relativePath)
    const reusable = previous
      && previous.size === source.file.size
      && previous.lastModified === source.file.lastModified
      && previous.lrcSignature === lrcSignature
      && previous.coverSignature === coverSignature

    if (reusable) {
      const coverUrl = previous.coverBlob ? options.createCoverUrl(trackId, previous.coverBlob) : ''
      const track: MusicTrack = {
        ...previous.track,
        id: trackId,
        providerId: relativePath,
        coverUrl,
        size: source.file.size,
        updatedAt: source.file.lastModified || previous.track.updatedAt,
      }
      entries.push({
        track,
        directoryId: options.directoryId,
        relativePath,
        lrcText: previous.lrcText,
        tlyricText: previous.tlyricText,
        coverBlob: previous.coverBlob,
        size: source.file.size,
        lastModified: source.file.lastModified,
        lrcSignature,
        coverSignature,
        file: source.file,
        ...(source.fileHandle ? { fileHandle: source.fileHandle } : {}),
      })
      unchanged += 1
      continue
    }

    let metadata: UploadMetadata | null = null
    try {
      const parsed = await parseMetadata(source.file)
      if (parsed.ok) {
        metadata = parsed.data
      } else {
        logger.warn('music/local-device/scan', '[inkstone] Local metadata could not be read; using the file name:', parsed.error)
      }
    } catch (error) {
      logger.warn('music/local-device/scan', '[inkstone] Local metadata parser failed; using the file name:', error)
    }
    const sidecarLyric = lrcSource ? await readSidecarLyric(lrcSource.file) : ''
    const lrcText = mergeSidecarLyrics(metadata?.lyrics ?? '', sidecarLyric)
    const tlyricText = metadata?.tlyric ?? ''
    let coverBlob: Blob | null = null
    if (imageSource) {
      try {
        coverBlob = sidecarImageBlob(imageSource.file)
      } catch (error) {
        logger.warn('music/local-device/scan', '[inkstone] Local cover sidecar could not be read:', error)
      }
    }
    if (!coverBlob && metadata?.cover) coverBlob = metadata.cover
    const coverUrl = coverBlob ? options.createCoverUrl(trackId, coverBlob) : ''
    const track = buildLocalDeviceTrack({ id: trackId, relativePath, file: source.file, metadata, coverUrl })
    entries.push({
      track,
      directoryId: options.directoryId,
      relativePath,
      lrcText,
      tlyricText,
      coverBlob,
      size: source.file.size,
      lastModified: source.file.lastModified,
      lrcSignature,
      coverSignature,
      file: source.file,
      ...(source.fileHandle ? { fileHandle: source.fileHandle } : {}),
    })
    if (previous) updated += 1
    else added += 1
  }

  let removed = 0
  for (const relativePath of options.previous.keys()) {
    if (!currentPaths.has(relativePath)) removed += 1
  }
  entries.sort((left, right) => left.relativePath.localeCompare(right.relativePath))

  return {
    entries,
    summary: {
      added,
      updated,
      unchanged,
      removed,
      skipped,
      truncated: options.truncated ?? false,
    },
  }
}

export function storedEntryOf(entry: LocalDeviceEntry): StoredLocalEntry {
  return {
    relativePath: entry.relativePath,
    size: entry.size,
    lastModified: entry.lastModified,
    lrcSignature: entry.lrcSignature,
    coverSignature: entry.coverSignature,
    track: { ...entry.track, coverUrl: '' },
    lrcText: entry.lrcText,
    tlyricText: entry.tlyricText,
    coverBlob: entry.coverBlob,
  }
}
