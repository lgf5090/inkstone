/** Ceilings and route-level constants for the music app, shared by both sides. */

/** Maximum per-track lyric offset entries kept in synced settings, ordered by most recent write. */
export const MAX_LYRIC_OFFSETS = 500

export const MUSIC_LIMITS = {
  /** One uploaded file. Parts are 8 MiB, so no single request approaches the Worker body ceiling. */
  uploadMaxBytes: 300 * 1024 * 1024,
  uploadPartBytes: 8 * 1024 * 1024,
  /** A file this small is uploaded as one part; larger files use the bounded 8 MiB part size. */
  uploadSinglePartBytes: 8 * 1024 * 1024,
  coverMaxBytes: 5 * 1024 * 1024,
  /** Per-account R2 usage across every format and quality. */
  quotaBytes: 20 * 1024 * 1024 * 1024,
  historyEntries: 5_000,
  recentEntries: 500,
  lyricMaxBytes: 256 * 1024,
  settingsMaxBytes: 64 * 1024,
  /** The init body carries up to 20k characters of embedded lyrics plus tags. */
  /** 20k lyric characters can be ~60 KB in UTF-8 before JSON escaping. */
  uploadInitMaxBytes: 128 * 1024,
  pageSize: 30,
  libraryPageSize: 50,
  /** One request may save/import/delete at most this many track ids. */
  trackBatchMax: 100,
  /** One provider shelf is capped; the response says when the cap was reached. */
  trackListMax: 1_000,
  /** Favourites are copied into the store for heart state; beyond this the page warns instead. */
  favoriteSyncLimit: 10_000,
  /** Upload/download job lists return this many newest tasks and say when older ones exist. */
  taskListMax: 100,
  searchHistory: 50,
  playlistItems: 5_000,
  resolverResponseBytes: 1024 * 1024,
  resolverTimeoutMs: 10_000,
  maxActiveUploads: 3,
  uploadStaleMs: 24 * 60 * 60 * 1000,
} as const

/**
 * The largest timestamp `Date` can represent. A history play is converted to a local date by
 * adding the reader's UTC offset, so the offset has to fit under this ceiling too.
 */
export const MUSIC_MAX_DATE_MS = 8_640_000_000_000_000
export const MUSIC_MAX_HISTORY_PLAYED_AT = MUSIC_MAX_DATE_MS - 840 * 60_000

export const MUSIC_AUDIO_FORMATS = ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav'] as const
export type MusicAudioFormat = (typeof MUSIC_AUDIO_FORMATS)[number]
export const MUSIC_VIDEO_FORMATS = ['mp4'] as const
export const MUSIC_ALL_FORMATS = [...MUSIC_AUDIO_FORMATS, ...MUSIC_VIDEO_FORMATS] as const
export type MusicFormat = (typeof MUSIC_ALL_FORMATS)[number]

export const MUSIC_FORMAT_EXTENSIONS: Record<MusicFormat, readonly string[]> = {
  mp3: ['mp3'],
  flac: ['flac'],
  m4a: ['m4a'],
  aac: ['aac'],
  ogg: ['ogg', 'oga'],
  opus: ['opus'],
  wav: ['wav'],
  mp4: ['mp4', 'm4v'],
}

export const MUSIC_MIME_BY_FORMAT: Record<MusicFormat, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
}

export const MUSIC_COVER_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

export const MUSIC_COVER_EXTENSION_BY_MIME: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(MUSIC_COVER_MIME_BY_EXTENSION).map(([extension, mime]) => [mime, extension]),
)

export const MUSIC_COVER_MIME_TYPES = Object.keys(MUSIC_COVER_EXTENSION_BY_MIME)

export function normalizeMusicCoverMime(reported: string): string | null {
  const raw = reported.trim().toLowerCase().split(';', 1)[0] ?? ''
  const mime = raw === 'image/jpg' || raw === 'image/pjpeg' ? 'image/jpeg' : raw
  return MUSIC_COVER_EXTENSION_BY_MIME[mime] ? mime : null
}

export function isMusicFormat(value: string): value is MusicFormat {
  return (MUSIC_ALL_FORMATS as readonly string[]).includes(value)
}

export function formatFromFilename(filename: string): MusicFormat | null {
  const extension = filename.split('.').pop()?.toLowerCase() ?? ''
  for (const format of MUSIC_ALL_FORMATS) {
    if (MUSIC_FORMAT_EXTENSIONS[format].includes(extension)) return format
  }
  return null
}

/** `music/{format}/{user}/{track}-{quality}.{ext}`, the layout the deployment backs up by prefix. */
export function musicObjectKey(input: {
  format: MusicFormat
  userId: string
  trackId: string
  quality: string
  extension?: string
  /** Distinguishes concurrent download tasks writing the same track/quality. */
  taskId?: string
}): string {
  const extension = input.extension ?? (input.format === 'm4a' ? 'm4a' : input.format)
  const suffix = input.taskId ? `-${input.taskId}` : ''
  return `music/${input.format}/${input.userId}/${input.trackId}-${input.quality}${suffix}.${extension}`
}

export function musicCoverKey(input: { userId: string; trackId: string; extension: string }): string {
  const extension = input.extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg'
  return `music/covers/${input.userId}/${input.trackId}.${extension}`
}

export function musicCoverContentKey(input: { userId: string; sha256: string; extension: string }): string {
  const extension = input.extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg'
  return `music/covers/${input.userId}/sha256-${input.sha256}.${extension}`
}

export const MUSIC_APP_PATH = '/music'
