/**
 * Bilibili video audio source.
 *
 * Identity is `BV...-cid` so expired CDN URLs are never persisted. Playback resolves DASH audio from
 * `playurl` and asks the Worker proxy to forward the required Referer header.
 */
import { providerJson } from '../http'
import { searchResult, sourceTrack, unsupportedProvider } from '../adapter'
import type { MusicProvider, MusicStreamSource } from '../types'
import { MusicProviderError } from '../types'
import type { MusicSearchResult } from '../../../../shared/music/api'
import type { MusicTrack } from '../../../../shared/music/model'

const BILI_HEADERS = { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' }

interface BiliSearchItem {
  bvid?: string
  aid?: number
  mid?: number | string
  title?: string
  author?: string
  pic?: string
  duration?: string
  description?: string
}

function parseDuration(value: string | number | undefined): number {
  if (typeof value === 'number') return Math.max(0, value) * 1000
  if (!value) return 0
  const parts = String(value).split(':').map(Number)
  if (parts.some((part) => !Number.isFinite(part))) return 0
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

function normalizeBili(item: BiliSearchItem): MusicTrack | null {
  const bvid = item.bvid?.trim()
  if (!bvid) return null
  const pic = item.pic?.replace(/^\/\//, 'https://') ?? ''
  return sourceTrack('bilibili', {
    providerId: bvid,
    title: (item.title ?? bvid).replace(/<[^>]+>/g, '').replaceAll('&amp;', '&').trim(),
    artists: item.author ? [{ id: item.mid !== undefined && item.mid !== null ? String(item.mid) : '', name: item.author }] : [],
    album: 'Bilibili',
    coverUrl: pic,
    durationMs: parseDuration(item.duration),
    format: 'm4a',
    providerMeta: { bvid },
  })
}

export interface BilibiliFetchOptions {
  headers: Record<string, string>
}

export async function fetchBilibiliSearch(keywords: string, limit: number, offset: number, options: BilibiliFetchOptions = { headers: BILI_HEADERS }): Promise<MusicSearchResult> {
  const page = Math.floor(offset / Math.max(1, limit)) + 1
  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keywords)}&page=${page}&page_size=${Math.min(limit, 50)}`
  const body = await providerJson<{ data?: { result?: BiliSearchItem[]; numResults?: number } }>(url, { headers: options.headers })
  const tracks = (body.data?.result ?? []).flatMap((item) => {
    const track = normalizeBili(item)
    return track ? [track] : []
  })
  return searchResult('song', tracks, Number(body.data?.numResults ?? tracks.length))
}

function parseBilibiliId(providerId: string): { bvid: string; cid: string } {
  const separator = providerId.lastIndexOf('-')
  if (separator > 0) {
    const bvid = providerId.slice(0, separator)
    const cid = providerId.slice(separator + 1)
    if (/^BV[0-9A-Za-z]+$/.test(bvid) && /^\d+$/.test(cid)) return { bvid, cid }
  }
  if (!/^BV[0-9A-Za-z]+$/.test(providerId)) {
    throw new MusicProviderError(400, 'not_found', 'That Bilibili video id is invalid')
  }
  return { bvid: providerId, cid: '' }
}

async function bilibiliCid(bvid: string, cid: string, headers: Record<string, string>): Promise<string> {
  if (cid) return cid
  const view = await providerJson<{ data?: { cid?: number; pages?: Array<{ cid?: number }> } }>(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    { headers },
  )
  const resolved = view.data?.pages?.[0]?.cid ?? view.data?.cid
  if (!resolved) throw new MusicProviderError(404, 'not_found', 'The Bilibili video has no playable page')
  return String(resolved)
}

async function bilibiliStream(providerId: string, headers: Record<string, string> = BILI_HEADERS): Promise<MusicStreamSource> {
  const { bvid, cid } = parseBilibiliId(providerId)
  const realCid = await bilibiliCid(bvid, cid, headers)
  const url = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${realCid}&fnval=16&fourk=1&qn=64`
  const body = await providerJson<{
    data?: { dash?: { audio?: Array<{ baseUrl?: string; base_url?: string; bandwidth?: number; codecs?: string }> } }
  }>(url, { headers })
  const audio = (body.data?.dash?.audio ?? []).filter((entry) => entry.baseUrl || entry.base_url)
  audio.sort((left, right) => Number(right.bandwidth ?? 0) - Number(left.bandwidth ?? 0))
  const chosen = audio[0]
  const playUrl = chosen?.baseUrl ?? chosen?.base_url
  if (!playUrl) throw new MusicProviderError(502, 'source_unavailable', 'Bilibili returned no playable audio stream')
  return {
    url: playUrl,
    expiresAt: Date.now() + 30 * 60_000,
    format: 'm4a',
    bitrate: chosen?.bandwidth ?? null,
    size: null,
    quality: 'standard',
    level: 'standard',
    gain: 0,
    peak: 0,
    freeTrial: false,
    headers: headers,
  }
}

export function createBilibiliProvider(cookie?: string | null): MusicProvider {
  const headers = cookie ? { ...BILI_HEADERS, Cookie: cookie } : BILI_HEADERS
  return unsupportedProvider('bilibili', {
    search: async (query) => {
      if (query.type !== 'song') return searchResult(query.type)
      return await fetchBilibiliSearch(query.keywords, query.limit, query.offset, { headers })
    },
    stream: async (providerId) => await bilibiliStream(providerId, headers),
    downloadUrl: async (providerId) => await bilibiliStream(providerId, headers),
    accountStatus: async () => {
      const match = cookie?.match(/(?:^|;\s*)DedeUserID=([^;]+)/)
      const nickname = match?.[1] ? `UID ${match[1]}` : 'Bilibili'
      return {
        account: cookie
          ? {
              provider: 'bilibili',
              accountId: match?.[1] ?? 'bilibili',
              nickname,
              avatarUrl: '',
              status: 'connected',
              updatedAt: Date.now(),
            }
          : null,
      }
    },
    currentCookie: () => cookie ?? '',
    lyrics: async () => ({ lyric: null, hasTranslation: false, hasWordByWord: false }),
    songDetail: async (providerIds) => providerIds.map((id) => sourceTrack('bilibili', { providerId: id, title: id })),
  })
}