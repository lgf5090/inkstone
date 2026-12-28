/**
 * Free-trial stream detection by average byte rate (FG-02).
 *
 * Provider trial flags catch explicit VIP trials, but an upstream can also hand out a low-bitrate
 * clip without marking it. A served stream whose bytes per second of full track duration fall below
 * 5500 B/s for lossy quality or 20000 B/s for lossless quality is treated as a preview. Tracks shorter
 * than 60 seconds or with unknown duration are never classified by byte rate alone.
 */
export const PREVIEW_PROBE_MIN_DURATION_MS = 60_000
export const PREVIEW_NORMAL_MIN_BYTES_PER_SEC = 5_500
export const PREVIEW_LOSSLESS_MIN_BYTES_PER_SEC = 20_000

export function isLosslessQuality(quality?: string | null, format?: string | null, level?: string | null): boolean {
  const value = (level || quality || '').toLowerCase()
  const fmt = (format || '').toLowerCase()
  return value.includes('lossless') || value.includes('hires') || value === 'sq' || value === 'hires+'
    || fmt === 'flac' || fmt === 'ape' || fmt === 'wav'
}

export function streamBytesPerSecond(
  size: number | null | undefined,
  bitrateBps: number | null | undefined,
  durationMs: number,
): number {
  if (size && size > 0 && durationMs > 0) return size / (durationMs / 1000)
  if (bitrateBps && bitrateBps > 0) return bitrateBps / 8
  return 0
}

export function looksLikeTrialPreview(input: {
  durationMs?: number | null
  size?: number | null
  bitrate?: number | null
  quality?: string | null
  format?: string | null
  level?: string | null
}): boolean {
  const duration = input.durationMs ?? 0
  if (!Number.isFinite(duration) || duration < PREVIEW_PROBE_MIN_DURATION_MS) return false
  const rate = streamBytesPerSecond(input.size, input.bitrate, duration)
  if (rate <= 0) return false
  const threshold = isLosslessQuality(input.quality, input.format, input.level)
    ? PREVIEW_LOSSLESS_MIN_BYTES_PER_SEC
    : PREVIEW_NORMAL_MIN_BYTES_PER_SEC
  return rate < threshold
}

export function isTrackLikelyPreview(track: {
  durationMs?: number | null
  size?: number | null
  bitrate?: number | null
  format?: string | null
  sourceQuality?: string | null
  quality?: string | null
}): boolean {
  return looksLikeTrialPreview({
    durationMs: track.durationMs,
    size: track.size,
    bitrate: track.bitrate,
    quality: track.quality ?? track.sourceQuality,
    format: track.format,
  })
}
