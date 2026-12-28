/**
 * Pure normalization helpers for Kuwo search and musicInfo payloads.
 */
import type { MusicTrack } from '../../../../shared/music/model'
import { artistNames, sourceTrack } from '../adapter'

const PLAYABLE_FORMATS = new Set(['flac', 'mp3', 'm4a', 'ogg', 'wav', 'ape'])

export interface KuwoMinfoLevel {
  format: string
  sizeBytes: number | null
  bitrateKbps: number | null
  level: string
}

export function parseKuwoMinfoSize(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const match = /^\s*(\d+(?:\.\d+)?)\s*(gb|mb|kb|b)\s*$/i.exec(raw)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  const unit = match[2]!.toLowerCase()
  const factor = unit === 'gb' ? 1024 ** 3 : unit === 'mb' ? 1024 ** 2 : unit === 'kb' ? 1024 : 1
  const bytes = Math.round(value * factor)
  return bytes > 0 ? bytes : null
}

export function parseKuwoMinfo(raw: unknown): KuwoMinfoLevel[] {
  if (typeof raw !== 'string') return []
  const levels: KuwoMinfoLevel[] = []
  for (const entry of raw.split(';')) {
    const fields: Record<string, string> = {}
    const body = entry.trim().replace(/^(?!(?:size|format|bitrate|level)\b)[a-z0-9_]+\s*:\s*/i, '')
    for (const part of body.split(',')) {
      const colon = part.indexOf(':')
      if (colon <= 0) continue
      fields[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim()
    }
    const format = (fields.format ?? '').toLowerCase()
    if (!format || !PLAYABLE_FORMATS.has(format)) continue
    levels.push({
      format,
      sizeBytes: parseKuwoMinfoSize(fields.size),
      bitrateKbps: Number(fields.bitrate) > 0 ? Number(fields.bitrate) : null,
      level: fields.level ?? '',
    })
  }
  return levels
}

export function kuwoDisplaySpec(minfo: unknown): { format: string; size: number | null } {
  const levels = parseKuwoMinfo(minfo).filter((item) => item.format === 'flac' || item.format === 'mp3')
  if (levels.length === 0) return { format: 'mp3', size: null }
  const ranked = [...levels].sort((left, right) => {
    const rank = (item: KuwoMinfoLevel): number => (item.format === 'flac' ? 10 : (item.bitrateKbps ?? 0) >= 256 ? 5 : 1)
    return rank(right) - rank(left)
  })
  const best = ranked[0]!
  return { format: best.format, size: best.sizeBytes }
}

export function normalizeKuwoCover(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  let value = raw.trim()
  if (value.startsWith('120/')) value = `500/${value.slice(4)}`
  if (/^https?:\/\//i.test(value)) return value.replace(/^http:\/\//i, 'https://')
  return `https://img2.kuwo.cn/star/albumcover/${value.replace(/^\/+/, '')}`
}

export interface KuwoSearchItem {
  MUSICRID?: unknown
  SONGNAME?: unknown
  NAME?: unknown
  ARTIST?: unknown
  ALBUM?: unknown
  ALBUMID?: unknown
  DURATION?: unknown
  MINFO?: unknown
  web_albumpic_short?: unknown
  PAY?: unknown
  payInfo?: { play?: unknown; down?: unknown }
  fpay?: unknown
}

export function kuwoRidFromValue(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).trim().replace(/^MUSIC_/i, '')
}

export function normalizeKuwoSong(item: KuwoSearchItem): MusicTrack | null {
  const providerId = kuwoRidFromValue(item.MUSICRID)
  if (!/^\d+$/.test(providerId)) return null
  const spec = kuwoDisplaySpec(item.MINFO)
  const payFlag = Number(item.payInfo?.play ?? item.fpay ?? 0)
  return sourceTrack('kuwo', {
    providerId,
    title: String(item.SONGNAME ?? item.NAME ?? '').trim() || providerId,
    artists: artistNames(String(item.ARTIST ?? '')),
    album: String(item.ALBUM ?? '').trim(),
    albumId: item.ALBUMID === undefined ? '' : String(item.ALBUMID),
    coverUrl: normalizeKuwoCover(item.web_albumpic_short),
    durationMs: Math.max(0, Number(item.DURATION) || 0) * 1000,
    format: spec.format,
    ...(spec.size ? { size: spec.size } : {}),
    ...(payFlag > 0 ? { fee: 1, providerMeta: { vip: true, pay: payFlag } } : {}),
  })
}

export interface KuwoMusicInfoData {
  musicrid?: unknown
  rid?: unknown
  name?: unknown
  artist?: unknown
  album?: unknown
  albumid?: unknown
  duration?: unknown
  pic?: unknown
  albumpic?: unknown
  hasLossless?: unknown
}

export function normalizeKuwoMusicInfo(data: KuwoMusicInfoData): MusicTrack | null {
  const providerId = kuwoRidFromValue(data.musicrid ?? data.rid)
  if (!/^\d+$/.test(providerId)) return null
  return sourceTrack('kuwo', {
    providerId,
    title: String(data.name ?? '').trim() || providerId,
    artists: artistNames(String(data.artist ?? '')),
    album: String(data.album ?? '').trim(),
    albumId: data.albumid === undefined ? '' : String(data.albumid),
    coverUrl: normalizeKuwoCover(data.pic ?? data.albumpic),
    durationMs: Math.max(0, Number(data.duration) || 0) * 1000,
    format: data.hasLossless ? 'flac' : 'mp3',
  })
}
