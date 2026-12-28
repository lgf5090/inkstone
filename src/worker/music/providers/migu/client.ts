/**
 * Migu official search, suggest, lyrics and stream provider.
 */
import { providerJson } from '../http'
import { searchResult, unsupportedProvider } from '../adapter'
import type { MusicProvider, MusicSearchQuery } from '../types'
import type { MusicSearchResult, MusicSearchSuggestion } from '../../../../shared/music/api'
import { normalizeMiguResource, normalizeMiguSong, type MiguSearchItem } from './normalize'
import { fetchMiguLyrics, fetchMiguResourceInfo, MIGU_COMMON_HEADERS } from './lyrics'
import { resolveMiguStream } from './stream'

interface MiguSearchResponse {
  code?: string
  songResultData?: {
    result?: MiguSearchItem[]
    totalCount?: number
  }
}

export async function fetchMiguSearch(keywords: string, limit: number, offset: number): Promise<MusicSearchResult> {
  const page = Math.floor(offset / Math.max(1, limit)) + 1
  const pageSize = Math.min(limit, 30)
  const url = new URL('https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do')
  url.searchParams.set('text', keywords)
  url.searchParams.set('pageNo', String(page))
  url.searchParams.set('pageSize', String(pageSize))
  url.searchParams.set('isCopyright', '1')
  url.searchParams.set('sort', '1')
  url.searchParams.set('searchSwitch', '{"song":1}')
  const body = await providerJson<MiguSearchResponse>(url.toString(), {
    headers: { ...MIGU_COMMON_HEADERS },
    userAgent: 'Mozilla/5.0',
    timeoutMs: 12_000,
  })
  const tracks = (body.songResultData?.result ?? []).flatMap((item) => {
    const track = normalizeMiguSong(item)
    return track ? [track] : []
  })
  const total = Number(body.songResultData?.totalCount ?? tracks.length) || tracks.length
  return {
    ...searchResult('song', tracks, total),
    hasMore: offset + tracks.length < total,
  }
}

export function createMiguProvider(): MusicProvider {
  return unsupportedProvider('migu', {
    search: async (query: MusicSearchQuery) => {
      if (query.type !== 'song') return searchResult(query.type)
      return await fetchMiguSearch(query.keywords, query.limit, query.offset)
    },
    suggest: async (keywords): Promise<{ items: MusicSearchSuggestion[] }> => {
      const result = await fetchMiguSearch(keywords, 8, 0)
      return {
        items: result.tracks.map((track) => ({
          kind: 'song' as const,
          id: track.providerId,
          name: track.title,
          detail: track.artists.map((artist) => artist.name).join(' / '),
        })),
      }
    },
    lyrics: async (providerId) => await fetchMiguLyrics(providerId),
    stream: async (providerId, quality) => await resolveMiguStream(providerId, quality),
    downloadUrl: async (providerId, quality) => await resolveMiguStream(providerId, quality),
    songDetail: async (providerIds) => {
      const tracks = []
      for (const providerId of providerIds.slice(0, 20)) {
        const copyrightId = providerId.split(':')[1] ?? providerId
        const resource = await fetchMiguResourceInfo(copyrightId).catch(() => null)
        if (!resource) continue
        const track = normalizeMiguResource(resource)
        if (track) tracks.push(track)
      }
      return tracks
    },
  })
}
