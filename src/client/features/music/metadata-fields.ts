/** Structured track metadata edit values and PATCH payload helpers. */
import type { MusicTrack } from '@shared/music/model'

export interface StructuredMetadataValues {
  albumArtist: string
  discNo: string
  trackNo: string
  genre: string
  year: string
  composer: string
  rating: string
}

export interface StructuredMetadataPatch {
  albumArtist?: string
  discNo?: number | null
  trackNo?: number | null
  genre?: string
  year?: number | null
  composer?: string
  rating?: number | null
}

export const EMPTY_STRUCTURED_METADATA: StructuredMetadataValues = {
  albumArtist: '',
  discNo: '',
  trackNo: '',
  genre: '',
  year: '',
  composer: '',
  rating: '',
}

export function structuredMetadataFromTrack(track: MusicTrack): StructuredMetadataValues {
  return {
    albumArtist: track.albumArtist ?? '',
    discNo: track.discNo == null ? '' : String(track.discNo),
    trackNo: track.trackNo == null ? '' : String(track.trackNo),
    genre: track.genre ?? '',
    year: track.year == null ? '' : String(track.year),
    composer: track.composer ?? '',
    rating: track.rating == null ? '' : String(track.rating),
  }
}

function parseOptionalIndex(
  raw: string,
  max: number,
): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: null }
  if (!/^\d{1,5}$/.test(trimmed)) return { ok: false }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value > max) return { ok: false }
  return { ok: true, value: value === 0 ? null : value }
}

export function buildStructuredMetadataPatch(
  values: StructuredMetadataValues,
  options: { clearEmpty: boolean },
): { ok: true; patch: StructuredMetadataPatch } | { ok: false } {
  const discNo = parseOptionalIndex(values.discNo, 999)
  const trackNo = parseOptionalIndex(values.trackNo, 999)
  const year = parseOptionalIndex(values.year, 9999)
  const rating = parseOptionalIndex(values.rating, 5)
  if (!discNo.ok || !trackNo.ok || !year.ok || !rating.ok) return { ok: false }
  const patch: StructuredMetadataPatch = {}
  const textFields: Array<[keyof Pick<StructuredMetadataValues, 'albumArtist' | 'genre' | 'composer'>, string]> = [
    ['albumArtist', values.albumArtist.trim()],
    ['genre', values.genre.trim()],
    ['composer', values.composer.trim()],
  ]
  for (const [key, value] of textFields) {
    if (options.clearEmpty || value) patch[key] = value
  }
  const numericFields: Array<[
    keyof Pick<StructuredMetadataPatch, 'discNo' | 'trackNo' | 'year' | 'rating'>,
    number | null,
    string,
  ]> = [
    ['discNo', discNo.value, values.discNo.trim()],
    ['trackNo', trackNo.value, values.trackNo.trim()],
    ['year', year.value, values.year.trim()],
    ['rating', rating.value, values.rating.trim()],
  ]
  for (const [key, value, raw] of numericFields) {
    if (options.clearEmpty || raw !== '') patch[key] = value
  }
  return { ok: true, patch }
}
