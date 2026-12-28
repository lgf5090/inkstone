/**
 * Pure normalization helpers for Migu official search and resourceinfo payloads.
 */
import type { MusicTrack } from '../../../../shared/music/model'
import { sourceTrack } from '../adapter'

export interface MiguRateFormat {
  formatType?: string
  resourceType?: string
  size?: string | number
  fileType?: string
  androidFileType?: string
}

export interface MiguSearchItem {
  id?: string | number
  copyrightId?: string | number
  contentId?: string | number
  name?: string
  singers?: Array<{ id?: string | number; name?: string }>
  albums?: Array<{ id?: string | number; name?: string }>
  img1?: string
  img2?: string
  img3?: string
  imgItems?: Array<{ imgSizeType?: string; img?: string }>
  lyricUrl?: string
  rateFormats?: MiguRateFormat[]
  showTags?: string[] | string
}

export function parseMiguDuration(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw * 1000))
  if (typeof raw !== 'string') return 0
  const parts = raw.split(':').map(Number)
  if (parts.some((part) => !Number.isFinite(part))) return 0
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

export function miguProviderId(songId: string, copyrightId: string): string {
  return copyrightId ? `${songId}:${copyrightId}` : songId
}

export function parseMiguProviderId(providerId: string): { songId: string; copyrightId: string } {
  const [songId = '', copyrightId = ''] = providerId.split(':', 2)
  return { songId, copyrightId }
}

function pickMiguCover(item: MiguSearchItem): string {
  const preferred = (item.imgItems ?? []).find((entry) => entry.imgSizeType === '03')?.img
    ?? (item.imgItems ?? []).find((entry) => entry.imgSizeType === '02')?.img
    ?? item.img3
    ?? item.img2
    ?? item.img1
    ?? ''
  return preferred.replace(/^http:\/\//i, 'https://')
}

function hasVipTag(item: MiguSearchItem): boolean {
  const tags = Array.isArray(item.showTags) ? item.showTags.join(',') : (item.showTags ?? '')
  return /vip|\u4f1a\u5458/i.test(tags) || (item.rateFormats ?? []).some((rate) => Number(rate.size) <= 0 && rate.formatType === 'SQ')
}

export function normalizeMiguSong(item: MiguSearchItem): MusicTrack | null {
  const songId = String(item.id ?? '').trim()
  const copyrightId = String(item.copyrightId ?? '').trim()
  if (!songId || !copyrightId || !/^\d+$/.test(songId)) return null
  const rateFormats = item.rateFormats ?? []
  const pqSize = Number(rateFormats.find((entry) => entry.formatType === 'PQ')?.size ?? 0) || null
  const vip = hasVipTag(item)
  return sourceTrack('migu', {
    providerId: miguProviderId(songId, copyrightId),
    title: (item.name ?? songId).trim(),
    artists: (item.singers ?? []).flatMap((singer) => {
      const name = singer.name?.trim()
      return name ? [{ id: singer.id === undefined ? '' : String(singer.id), name }] : []
    }),
    album: (item.albums?.[0]?.name ?? '').trim(),
    albumId: item.albums?.[0]?.id === undefined ? '' : String(item.albums[0].id),
    coverUrl: pickMiguCover(item),
    durationMs: 0,
    format: 'mp3',
    ...(pqSize ? { size: pqSize } : {}),
    ...(vip ? { fee: 1, providerMeta: { vip: true } } : {}),
  })
}

export interface MiguResourceItem {
  songId?: string
  copyrightId?: string
  contentId?: string
  songName?: string
  singer?: string
  singerId?: string
  album?: string
  albumId?: string
  albumImgs?: Array<{ imgSizeType?: string; img?: string }>
  length?: string
  lrcUrl?: string
}

export function normalizeMiguResource(item: MiguResourceItem): MusicTrack | null {
  const base = normalizeMiguSong({
    id: item.songId,
    copyrightId: item.copyrightId,
    name: item.songName,
    singers: String(item.singer ?? '').split('|').filter(Boolean).map((name, index) => ({
      name,
      id: String(item.singerId ?? '').split('|')[index] ?? '',
    })),
    albums: [{ id: item.albumId, name: item.album }],
    imgItems: item.albumImgs,
  })
  return base ? { ...base, durationMs: parseMiguDuration(item.length) } : null
}
