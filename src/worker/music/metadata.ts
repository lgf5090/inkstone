/**
 * What the server is willing to believe about an uploaded file.
 *
 * The browser parses tags before uploading, but none of that is trusted: titles, artists, album and
 * duration are trimmed to display-sized values, and the format is decided from the bytes. The first
 * four kilobytes are enough for every container this app accepts, which is what makes the check
 * affordable on a 300 MB upload.
 */
import {
  MUSIC_COVER_EXTENSION_BY_MIME,
    formatFromFilename,
  isMusicFormat,
  normalizeMusicCoverMime,
  type MusicFormat,
} from '@shared/music/constants'
import { truncateText } from '@shared/text-utils'
import { ApiError } from '../lib/errors'
import {
  hasExpectedImageSignature,
  hasReasonableImageDimensions,
  readImageSize,
} from '../lib/image'
import { asciiAt } from '@shared/bytes'
import { logger } from '../lib/logger'

/** The prefix read back from R2 for magic detection; no full-file read enters the isolate. */
export const MUSIC_MAGIC_HEADER_BYTES = 4096

const MAX_TITLE_CHARS = 300
const MAX_ARTIST_CHARS = 120
const MAX_ARTISTS = 20
const MAX_ALBUM_CHARS = 300
const MAX_GENRE_CHARS = 120
const MAX_COMPOSER_CHARS = 300
const MAX_DURATION_MS = 24 * 60 * 60 * 1000
const MAX_BITRATE = 2_000_000
const MAX_GAIN_DB = 60
const MAX_PEAK = 4
const MAX_FILENAME_CHARS = 180

export interface MusicUploadMetadata {
  title: string
  artists: string[]
  album: string
  albumArtist: string
  durationMs: number
  bitrate: number | null
  gainDb: number
  peak: number
  loudnessSource: 'replaygain' | 'r128' | null
  /** Embedded lyrics; empty means none. Kept below the lyric cache ceiling. */
  lyrics: string
  /** Embedded translation lyrics; empty means none. */
  tlyric: string
  genre?: string
  year?: number | null
  discNo?: number | null
  trackNo?: number | null
  composer?: string
  rating?: number | null
}

export interface MusicCoverInfo {
  mime: string
  extension: string
  width: number | null
  height: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** The filename kept for display: no path separators, no control characters, bounded length. */
export function sanitizeMusicFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/^\.+/, '')
    .trim()
  return truncateText(cleaned || 'audio', MAX_FILENAME_CHARS)
}

/** The extensionless part of a filename, used as the fallback title. */
export function titleFromFilename(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '').trim()
  return truncateText(base || filename, MAX_TITLE_CHARS)
}

/**
 * The format the upload claims, from the explicit field or the filename. This only decides where
 * the multipart object is written; the recorded format comes from the bytes at completion.
 */
export function declaredUploadFormat(filename: string, hint: unknown): MusicFormat | null {
  if (typeof hint === 'string' && isMusicFormat(hint)) return hint
  return formatFromFilename(filename)
}

/** Trim client-reported tags into the values a music row stores. Bad shapes fall back, never throw. */
export function sanitizeUploadMetadata(raw: unknown, fallbackTitle: string): MusicUploadMetadata {
  const record = isRecord(raw) ? raw : {}
  const rawTitle = typeof record.title === 'string' ? record.title.trim() : ''
  const rawAlbum = typeof record.album === 'string' ? record.album.trim() : ''

  const artists: string[] = []
  for (const entry of Array.isArray(record.artists) ? record.artists : []) {
    const name = typeof entry === 'string'
      ? entry.trim()
      : isRecord(entry) && typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!name) continue
    const cleaned = truncateText(name, MAX_ARTIST_CHARS)
    if (!artists.includes(cleaned)) artists.push(cleaned)
    if (artists.length >= MAX_ARTISTS) break
  }

  const duration = typeof record.durationMs === 'number' && Number.isFinite(record.durationMs)
    ? Math.trunc(record.durationMs)
    : 0
  const bitrate = typeof record.bitrate === 'number' && Number.isFinite(record.bitrate)
    ? Math.trunc(record.bitrate)
    : null
  const lyrics = typeof record.lyrics === 'string' ? record.lyrics.trim().slice(0, 20_000) : ''
  const tlyric = typeof record.tlyric === 'string' ? record.tlyric.trim().slice(0, 20_000) : ''
  const gainDb = typeof record.gainDb === 'number' && Number.isFinite(record.gainDb) ? record.gainDb : 0
  const peak = typeof record.peak === 'number' && Number.isFinite(record.peak) ? record.peak : 0
  const loudnessSource = record.loudnessSource === 'replaygain' || record.loudnessSource === 'r128'
    ? record.loudnessSource
    : null
  const genre = typeof record.genre === 'string' ? truncateText(record.genre.trim(), MAX_GENRE_CHARS) : ''
  const composer = typeof record.composer === 'string' ? truncateText(record.composer.trim(), MAX_COMPOSER_CHARS) : ''
  const bounded = (value: unknown, min: number, max: number): number | null => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    const parsed = Math.trunc(value)
    return parsed >= min && parsed <= max ? parsed : null
  }
  const year = bounded(record.year, 1, 9999)
  const discNo = bounded(record.discNo, 1, 999)
  const trackNo = bounded(record.trackNo, 1, 999)
  const rating = bounded(record.rating, 1, 5)

  return {
    title: truncateText(rawTitle || fallbackTitle, MAX_TITLE_CHARS) || 'Untitled',
    artists,
    album: truncateText(rawAlbum, MAX_ALBUM_CHARS),
    albumArtist: typeof record.albumArtist === 'string'
      ? truncateText(record.albumArtist.trim(), MAX_ALBUM_CHARS)
      : '',
    durationMs: Math.min(MAX_DURATION_MS, Math.max(0, duration)),
    bitrate: bitrate !== null && bitrate >= 0 && bitrate <= MAX_BITRATE ? bitrate : null,
    gainDb: Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, gainDb)),
    peak: Math.max(0, Math.min(MAX_PEAK, peak)),
    loudnessSource,
    lyrics,
    tlyric,
    ...(genre ? { genre } : {}),
    ...(year !== null ? { year } : {}),
    ...(discNo !== null ? { discNo } : {}),
    ...(trackNo !== null ? { trackNo } : {}),
    ...(composer ? { composer } : {}),
    ...(rating !== null ? { rating } : {}),
  }
}

/** Parse the metadata JSON this worker wrote. A broken row is a warning, not a failed request. */
export function parseStoredUploadMetadata(raw: string, fallbackTitle: string): MusicUploadMetadata {
  if (!raw) return sanitizeUploadMetadata(null, fallbackTitle)
  try {
    return sanitizeUploadMetadata(JSON.parse(raw) as unknown, fallbackTitle)
  } catch (error) {
    logger.warn('music/metadata', '[inkstone] Music upload metadata is not valid JSON:', error)
    return sanitizeUploadMetadata(null, fallbackTitle)
  }
}

/**
 * Decide the container from its leading bytes.
 *
 * ISO BMFF cannot tell an audio-only m4a from an mp4 without walking the boxes, so the declared
 * extension breaks that one tie; everything else is identified by its own signature. `null` means
 * the upload is not one of the accepted containers and must be refused.
 */
export function sniffMusicFormat(bytes: Uint8Array, declared: MusicFormat | null): MusicFormat | null {
  if (bytes.length < 4) return null
  if (asciiAt(bytes, 0, 'fLaC')) return 'flac'
  if (asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WAVE')) return 'wav'
  if (asciiAt(bytes, 0, 'OggS')) return containsAscii(bytes, 'OpusHead') ? 'opus' : 'ogg'
  if (asciiAt(bytes, 4, 'ftyp')) {
    if (asciiAt(bytes, 8, 'M4A') || asciiAt(bytes, 8, 'M4B') || asciiAt(bytes, 8, 'M4P')) return 'm4a'
    if (asciiAt(bytes, 8, 'qt  ')) return 'mp4'
    // `isom`/`mp42`/`avc1` cover both audio-only and video files.
    return declared === 'm4a' || declared === 'mp4' ? declared : 'mp4'
  }
  if (asciiAt(bytes, 0, 'ID3')) return 'mp3'
  if (isAdts(bytes)) return 'aac'
  if (isMp3Frame(bytes)) return 'mp3'
  return null
}

/** Formats that share one container may disagree about the label without lying about the bytes. */
export function formatCompatibleWithContainer(declared: MusicFormat, sniffed: MusicFormat): boolean {
  if (declared === sniffed) return true
  const shared: readonly (readonly MusicFormat[])[] = [
    ['m4a', 'mp4'],
    ['ogg', 'opus'],
  ]
  return shared.some((family) => family.includes(declared) && family.includes(sniffed))
}

/**
 * Validate a cover through the same image sniffing the attachment pipeline uses. SVG is absent on
 * purpose: it is executable markup, not a picture this app renders from user input.
 */
export function inspectMusicCover(bytes: Uint8Array, reportedMime: string): MusicCoverInfo {
  const mime = normalizeMusicCoverMime(reportedMime)
  if (!mime) throw invalidCover('The cover must be a PNG, JPEG, GIF, WebP or AVIF image')
  if (!hasExpectedImageSignature(bytes, mime)) {
    throw invalidCover('The cover bytes do not match the declared image type')
  }
  const dimensions = readImageSize(bytes, mime)
  if (!hasReasonableImageDimensions(dimensions)) {
    throw invalidCover('The cover dimensions are not supported')
  }
  return {
    mime,
    extension: MUSIC_COVER_EXTENSION_BY_MIME[mime]!,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
  }
}


function invalidCover(message: string): ApiError {
  return new ApiError(415, 'music_upload_invalid', message)
}

function containsAscii(bytes: Uint8Array, text: string): boolean {
  const needle = text.split('').map((character) => character.charCodeAt(0))
  outer: for (let offset = 0; offset + needle.length <= bytes.length; offset++) {
    for (let index = 0; index < needle.length; index++) {
      if (bytes[offset + index] !== needle[index]) continue outer
    }
    return true
  }
  return false
}

function isAdts(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0
}

function isMp3Frame(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0 && (bytes[1]! & 0x06) !== 0
}
