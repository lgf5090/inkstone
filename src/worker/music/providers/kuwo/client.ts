/**
 * Kuwo public catalogue and playback provider.
 */
import { providerJson } from '../http'
import { searchResult, unsupportedProvider } from '../adapter'
import type { MusicProvider, MusicSearchQuery } from '../types'
import type { MusicSearchResult, MusicSearchSuggestion } from '../../../../shared/music/api'
import type { MusicTrack } from '../../../../shared/music/model'
import { normalizeKuwoMusicInfo, normalizeKuwoSong, type KuwoMusicInfoData, type KuwoSearchItem } from './normalize'
import { fetchKuwoLyrics } from './lyrics'
import { resolveKuwoStream } from './stream'

interface KuwoSearchResponse {
  abslist?: KuwoSearchItem[]
  TOTAL?: string | number
}

export async function fetchKuwoSearch(keywords: string, limit: number, offset: number): Promise<MusicSearchResult> {
  const page = Math.floor(offset / Math.max(1, limit)) + 1
  const url = new URL('https://www.kuwo.cn/search/searchMusicBykeyWord')
  const params: Record<string, string> = {
    vipver: '1',
    client: 'kt',
    ft: 'music',
    cluster: '0',
    strategy: '2012',
    encoding: 'utf8',
    rformat: 'json',
    mobi: '1',
    issubtitle: '1',
    show_copyright_off: '1',
    pn: String(page),
    rn: String(Math.min(limit, 50)),
    all: keywords,
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  const body = await providerJson<KuwoSearchResponse>(url.toString(), {
    headers: { Referer: 'https://www.kuwo.cn/', Accept: 'application/json' },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  })
  const tracks = (body.abslist ?? []).flatMap((item) => {
    const track = normalizeKuwoSong(item)
    return track ? [track] : []
  })
  const total = Number(body.TOTAL ?? tracks.length) || tracks.length
  return {
    ...searchResult('song', tracks, total),
    hasMore: offset + tracks.length < total,
  }
}

export async function fetchKuwoSongInfo(providerId: string): Promise<MusicTrack | null> {
  const cleanId = providerId.replace(/^MUSIC_/i, '')
  if (!/^\d+$/.test(cleanId)) return null
  const body = await providerJson<{ code?: number; data?: KuwoMusicInfoData | null }>(
    `https://wapi.kuwo.cn/api/www/music/musicInfo?mid=${encodeURIComponent(cleanId)}&httpsStatus=1`,
    {
      headers: { Referer: 'https://www.kuwo.cn/', Cookie: 'kw_token=inkstone', csrf: 'inkstone' },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    },
  )
  return body.data ? normalizeKuwoMusicInfo(body.data) : null
}

export function createKuwoProvider(): MusicProvider {
  return unsupportedProvider('kuwo', {
    search: async (query: MusicSearchQuery) => {
      if (query.type !== 'song') return searchResult(query.type)
      return await fetchKuwoSearch(query.keywords, query.limit, query.offset)
    },
    suggest: async (keywords): Promise<{ items: MusicSearchSuggestion[] }> => {
      const result = await fetchKuwoSearch(keywords, 8, 0)
      return {
        items: result.tracks.map((track) => ({
          kind: 'song' as const,
          id: track.providerId,
          name: track.title,
          detail: track.artists.map((artist) => artist.name).join(' / '),
        })),
      }
    },
    lyrics: async (providerId) => await fetchKuwoLyrics(providerId),
    stream: async (providerId, quality) => await resolveKuwoStream(providerId, quality),
    downloadUrl: async (providerId, quality) => await resolveKuwoStream(providerId, quality),
    songDetail: async (providerIds) => {
      const tracks: MusicTrack[] = []
      for (const id of providerIds.slice(0, 20)) {
        const track = await fetchKuwoSongInfo(id).catch(() => null)
        if (track) tracks.push(track)
      }
      return tracks
    },
  })
}
