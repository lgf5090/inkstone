/**
 * Shared upload-init metadata builder and loudness normalization math.
 *
 * Browser local uploads, cloud uploads and WebDAV/Alist imported-tag posts all serialize their
 * init metadata with `buildUploadInitMetadata` so the three field lists cannot drift apart. The
 * worker still validates independently in `sanitizeUploadMetadata`. The normalization formula and
 * preamp rule are exported here so track load and toggle-time gain changes never compute different
 * targets for the same track.
 */
import { truncateText } from '../text-utils'

const MAX_TITLE_CHARS = 300
const MAX_ARTIST_CHARS = 120
const MAX_ARTISTS = 20
const MAX_ALBUM_CHARS = 300
const MAX_ALBUM_ARTIST_CHARS = 300
const MAX_GENRE_CHARS = 120
const MAX_COMPOSER_CHARS = 300
const MAX_DURATION_MS = 24 * 60 * 60 * 1000
const MAX_BITRATE = 2_000_000
const MAX_GAIN_DB = 60
const MAX_PEAK = 4
const MAX_LYRICS_CHARS = 20_000
const MIN_NORMALIZATION_GAIN = 0.1
const MAX_NORMALIZATION_GAIN = 4

export type UploadLoudnessSource = 'replaygain' | 'r128'

export type UploadInitMetadata = {
  title: string
  artists: string[]
  album: string
  albumArtist: string
  durationMs: number
  bitrate: number | null
  gainDb: number
  peak: number
  loudnessSource: UploadLoudnessSource | null
  lyrics: string
  tlyric: string
  genre?: string
  year?: number | null
  discNo?: number | null
  trackNo?: number | null
  composer?: string
  rating?: number | null
}

/** Loose input shape accepted from queue items, parsed tags or remote-tag payloads. */
export interface UploadInitMetadataInput {
  title?: unknown
  artists?: unknown
  album?: unknown
  albumArtist?: unknown
  durationMs?: unknown
  bitrate?: unknown
  gainDb?: unknown
  peak?: unknown
  loudnessSource?: unknown
  lyrics?: unknown
  tlyric?: unknown
  genre?: unknown
  year?: unknown
  discNo?: unknown
  trackNo?: unknown
  composer?: unknown
  rating?: unknown
}

function boundedText(value: unknown, maxChars: number): string {
  return typeof value === 'string' ? truncateText(value.trim(), maxChars) : ''
}

function boundedInteger(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const parsed = Math.trunc(value)
  return parsed >= min && parsed <= max ? parsed : null
}

function cleanArtists(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    const name = typeof entry === 'string' ? entry : entry && typeof entry === 'object' && 'name' in entry
      ? String((entry as { name: unknown }).name ?? '')
      : ''
    const cleaned = truncateText(name.trim(), MAX_ARTIST_CHARS)
    if (!cleaned || out.includes(cleaned)) continue
    out.push(cleaned)
    if (out.length >= MAX_ARTISTS) break
  }
  return out
}

/** Build the exact whitelisted init metadata body shared by every upload path. */
export function buildUploadInitMetadata(input: UploadInitMetadataInput): UploadInitMetadata {
  const duration = typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
    ? Math.trunc(input.durationMs)
    : 0
  const bitrate = typeof input.bitrate === 'number' && Number.isFinite(input.bitrate)
    ? Math.trunc(input.bitrate)
    : null
  const gainDb = typeof input.gainDb === 'number' && Number.isFinite(input.gainDb) ? input.gainDb : 0
  const peak = typeof input.peak === 'number' && Number.isFinite(input.peak) ? input.peak : 0
  const genre = boundedText(input.genre, MAX_GENRE_CHARS)
  const composer = boundedText(input.composer, MAX_COMPOSER_CHARS)
  const year = boundedInteger(input.year, 1, 9999)
  const discNo = boundedInteger(input.discNo, 1, 999)
  const trackNo = boundedInteger(input.trackNo, 1, 999)
  const ratingValue = boundedInteger(input.rating, 1, 5)
  return {
    title: boundedText(input.title, MAX_TITLE_CHARS),
    artists: cleanArtists(input.artists),
    album: boundedText(input.album, MAX_ALBUM_CHARS),
    albumArtist: boundedText(input.albumArtist, MAX_ALBUM_ARTIST_CHARS),
    durationMs: Math.min(MAX_DURATION_MS, Math.max(0, duration)),
    bitrate: bitrate !== null && bitrate >= 0 && bitrate <= MAX_BITRATE ? bitrate : null,
    gainDb: Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, gainDb)),
    peak: Math.max(0, Math.min(MAX_PEAK, peak)),
    loudnessSource: input.loudnessSource === 'replaygain' || input.loudnessSource === 'r128'
      ? input.loudnessSource
      : null,
    lyrics: boundedText(input.lyrics, MAX_LYRICS_CHARS),
    tlyric: boundedText(input.tlyric, MAX_LYRICS_CHARS),
    ...(genre ? { genre } : {}),
    ...(year !== null ? { year } : {}),
    ...(discNo !== null ? { discNo } : {}),
    ...(trackNo !== null ? { trackNo } : {}),
    ...(composer ? { composer } : {}),
    ...(ratingValue !== null ? { rating: ratingValue } : {}),
  }
}

/** NetEase online streams sit below ReplayGain target loudness and need a preamp lift. */
export const NORMALIZATION_PREAMP_DB = 4

/**
 * Linear gain bringing a track toward target loudness: `10^((gainDb + preampDb) / 20)`, capped by
 * `1 / peak` so the boosted waveform cannot clip full scale and clamped to `[0.1, 4]`. ReplayGain
 * tags already include the reference level in `gainDb`, so tagged tracks use `preampDb = 0`.
 */
export function normalizationGainFrom(gainDb: number, peak: number, preampDb = NORMALIZATION_PREAMP_DB): number {
  if (!Number.isFinite(gainDb) || (!gainDb && (!Number.isFinite(peak) || peak <= 0))) return 1
  let gain = Math.pow(10, (gainDb + preampDb) / 20)
  if (Number.isFinite(peak) && peak > 0) gain = Math.min(gain, 1 / peak)
  return Math.max(MIN_NORMALIZATION_GAIN, Math.min(MAX_NORMALIZATION_GAIN, gain))
}

/** Shared preamp rule for load-time and toggle-time normalization; returns 1 when disabled. */
export function normalizationGainFor(
  loudness: { gainDb: number; peak: number; loudnessSource?: string | null | undefined },
  enabled: boolean,
): number {
  if (!enabled) return 1
  return normalizationGainFrom(loudness.gainDb, loudness.peak, loudness.loudnessSource ? 0 : NORMALIZATION_PREAMP_DB)
}
