/** Reads what the browser can tell us about a file before it is uploaded or imported. */
import { parseBlob } from 'music-metadata'
import { formatFromFilename } from '@shared/music/constants'
import { asciiAt } from '@shared/bytes'
import { readMusicLoudnessTags } from '@shared/music/loudness'
import { extractEmbeddedLyrics } from '@shared/music/embedded-lyrics'

export interface UploadMetadata {
  title: string
  artists: string[]
  album: string
  durationMs: number
  format: string
  bitrate: number | null
  cover: Blob | null
  gainDb: number
  peak: number
  loudnessSource: 'replaygain' | 'r128' | null
  /** Embedded lyrics as LRC/text, already bounded; an empty string means none. */
  lyrics: string
  /** Embedded translation lyrics as LRC/text, already bounded; empty when none. */
  tlyric: string
  /** Album-level artist tag, kept separate from per-track artists. */
  albumArtist?: string
  /** Embedded genre, year, disc/track order, composer and rating tags when present. */
  genre?: string
  year?: number | null
  discNo?: number | null
  trackNo?: number | null
  composer?: string
  rating?: number | null
  /** Format detected from magic bytes rather than the file extension. */
  detectedFormat?: string
  /** Set when the extension names a different container than the bytes do. */
  formatMismatch?: { declared: string; detected: string }
}

export type UploadMetadataResult =
  | { ok: true; data: UploadMetadata }
  | { ok: false; error: string }

function embeddedLyrics(metadata: Awaited<ReturnType<typeof parseBlob>>): { lrc: string, tlyric: string } {
  return extractEmbeddedLyrics(metadata.common.lyrics)
}

function titleFromFilename(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '').trim()
  return base || filename
}

/** Tag writers sometimes label a PNG as JPEG; the bytes decide which type the server may accept. */
export function sniffImageMime(data: Uint8Array, declared: string): string {
  if (data.length >= 8 && data[0] === 0x89 && asciiAt(data, 1, 'PNG')
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (asciiAt(data, 0, 'GIF87a') || asciiAt(data, 0, 'GIF89a')) return 'image/gif'
  if (data.length >= 12 && asciiAt(data, 0, 'RIFF') && asciiAt(data, 8, 'WEBP')) return 'image/webp'
  if (data.length >= 12 && asciiAt(data, 4, 'ftyp')) {
    for (let offset = 8; offset + 4 <= Math.min(data.length, 64); offset += 4) {
      if (asciiAt(data, offset, 'avif') || asciiAt(data, offset, 'avis')) return 'image/avif'
    }
  }
  return declared
}

export function imageComplete(data: Uint8Array, mime: string): boolean {
  if (mime === 'image/jpeg') {
    return data.length > 4 && data[data.length - 2] === 0xff && data[data.length - 1] === 0xd9
  }
  if (mime === 'image/png') {
    const end = data.subarray(Math.max(0, data.length - 8))
    return end[0] === 0x49 && end[1] === 0x45 && end[2] === 0x4e && end[3] === 0x44
  }
  if (mime === 'image/gif') return data[data.length - 1] === 0x3b
  if (mime === 'image/webp') {
    if (data.length < 12) return false
    const declared = data[4]! | data[5]! << 8 | data[6]! << 16 | data[7]! << 24
    return data.length >= declared + 8
  }
  // AVIF and unknown formats: do not force a larger download on a guess.
  return true
}

function uint32At(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16)
    | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
}

function id3TagsTruncated(bytes: Uint8Array): boolean {
  if (bytes.length < 10 || !asciiAt(bytes, 0, 'ID3')) return false
  const size = ((bytes[6]! & 0x7f) << 21) | ((bytes[7]! & 0x7f) << 14)
    | ((bytes[8]! & 0x7f) << 7) | (bytes[9]! & 0x7f)
  const footer = (bytes[5]! & 0x10) === 0 ? 0 : 10
  return 10 + size + footer > bytes.length
}

function flacTagsTruncated(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || !asciiAt(bytes, 0, 'fLaC')) return false
  let offset = 4
  while (offset + 4 <= bytes.length) {
    const header = bytes[offset]!
    const length = (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!
    if (offset + 4 + length > bytes.length) return true
    offset += 4 + length
    if ((header & 0x80) !== 0) return false
  }
  return true
}

function mp4TagsTruncated(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || !asciiAt(bytes, 4, 'ftyp')) return false
  let offset = 0
  while (offset + 8 <= bytes.length) {
    const size = uint32At(bytes, offset)
    if (size === 0) return true
    let header = 8
    let box = size
    if (size === 1) {
      if (offset + 16 > bytes.length) return true
      box = uint32At(bytes, offset + 8) * 0x1_0000_0000 + uint32At(bytes, offset + 12)
      header = 16
    }
    if (box < header || offset + box > bytes.length) return true
    if (asciiAt(bytes, offset + 4, 'moov')) return false
    offset += box
  }
  return true
}

/** Whether the container's own tag block extends past this prefix. */
export function tagsTruncated(bytes: Uint8Array): boolean {
  return id3TagsTruncated(bytes) || flacTagsTruncated(bytes) || mp4TagsTruncated(bytes)
}

/** Detects the container from its first bytes so previews match what the server will store. */
export function sniffAudioFormat(bytes: Uint8Array): string | null {
  if (bytes.length >= 4 && asciiAt(bytes, 0, 'fLaC')) return 'flac'
  if (bytes.length >= 4 && asciiAt(bytes, 0, 'OggS')) {
    return bytes.length >= 36 && asciiAt(bytes, 28, 'OpusHead') ? 'opus' : 'ogg'
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WAVE')) return 'wav'
  if (bytes.length >= 3 && asciiAt(bytes, 0, 'ID3')) return 'mp3'
  if (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1]! & 0xe0) === 0xe0)) return 'mp3'
  if (bytes.length >= 12 && asciiAt(bytes, 4, 'ftyp')) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!)
    return brand.startsWith('qt') ? 'mp4' : 'm4a'
  }
  return null
}

const ARTIST_SEPARATORS = /\s*(?:;|\uFF1B|\/|\u3001|\bfeat\.?\s|\bft\.?\s)\s*/iu

/** Splits a single artist tag while trimming and de-duplicating without splitting plain band names. */
export function normalizeUploadArtists(metadata: Awaited<ReturnType<typeof parseBlob>>): string[] {
  const listed = (metadata.common.artists ?? [])
    .map((value) => value.trim())
    .filter(Boolean)
  if (listed.length > 1) return [...new Set(listed)]
  const single = listed[0] ?? metadata.common.artist?.trim() ?? ''
  if (!single) return []
  const parts = single.split(ARTIST_SEPARATORS).map((value) => value.trim()).filter(Boolean)
  return [...new Set(parts.length > 0 ? parts : [single])]
}

export function metadataOf(
  metadata: Awaited<ReturnType<typeof parseBlob>>,
  fallbackTitle: string,
  durationMs: number,
  extensionFormat: string,
  detectedFormat?: string | null,
): UploadMetadata {
  const picture = metadata.common.picture?.[0]
  const pictureBytes = picture ? new Uint8Array(picture.data) : null
  const loudness = readMusicLoudnessTags(metadata)
  const audioFormat = detectedFormat || extensionFormat || metadata.format.container?.toLowerCase() || ''
  const albumArtist = metadata.common.albumartist?.trim() || ''
  const genre = (metadata.common.genre ?? []).map((value) => value.trim()).filter(Boolean).slice(0, 3).join(' / ')
  const composer = (metadata.common.composer ?? []).map((value) => value.trim()).filter(Boolean).slice(0, 5).join(' / ')
  const year = typeof metadata.common.year === 'number' && Number.isFinite(metadata.common.year)
    ? Math.trunc(metadata.common.year)
    : null
  const discNo = typeof metadata.common.disk?.no === 'number' && metadata.common.disk.no > 0
    ? Math.trunc(metadata.common.disk.no)
    : null
  const trackNo = typeof metadata.common.track?.no === 'number' && metadata.common.track.no > 0
    ? Math.trunc(metadata.common.track.no)
    : null
  const ratingValues = (metadata.common.rating ?? [])
    .map((entry) => entry.rating)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const rating = ratingValues.length > 0
    ? Math.min(5, Math.max(1, Math.round((ratingValues.reduce((sum, value) => sum + value, 0) / ratingValues.length) * 5)))
    : null
  const lyrics = embeddedLyrics(metadata)
  return {
    title: metadata.common.title?.trim() || fallbackTitle,
    artists: normalizeUploadArtists(metadata),
    album: metadata.common.album?.trim() ?? '',
    durationMs,
    format: audioFormat,
    ...(detectedFormat ? { detectedFormat } : {}),
    ...(detectedFormat && extensionFormat && detectedFormat !== extensionFormat
      ? { formatMismatch: { declared: extensionFormat, detected: detectedFormat } }
      : {}),
    bitrate: metadata.format.bitrate ? Math.round(metadata.format.bitrate) : null,
    cover: picture && pictureBytes
      ? new Blob([pictureBytes], { type: sniffImageMime(pictureBytes, picture.format || 'image/jpeg') })
      : null,
    gainDb: loudness?.gainDb ?? 0,
    peak: loudness?.peak ?? 0,
    loudnessSource: loudness?.loudnessSource ?? null,
    lyrics: lyrics.lrc,
    tlyric: lyrics.tlyric,
    ...(albumArtist ? { albumArtist } : {}),
    ...(genre ? { genre } : {}),
    ...(year !== null ? { year } : {}),
    ...(discNo !== null ? { discNo } : {}),
    ...(trackNo !== null ? { trackNo } : {}),
    ...(composer ? { composer } : {}),
    ...(rating !== null ? { rating } : {}),
  }
}

export async function parseUploadMetadataLocal(file: File): Promise<UploadMetadataResult> {
  const extensionFormat = formatFromFilename(file.name) ?? ''
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    const detectedFormat = sniffAudioFormat(head)
    const metadata = await parseBlob(file, { duration: file.size <= 32 * 1024 * 1024, skipCovers: false })
    return {
      ok: true,
      data: metadataOf(
        metadata,
        titleFromFilename(file.name),
        Math.max(0, Math.round((metadata.format.duration ?? 0) * 1000)),
        extensionFormat,
        detectedFormat,
      ),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Metadata could not be read' }
  }
}
