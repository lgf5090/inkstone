/**
 * KuGou public catalogue and playback source.
 *
 * Search uses the mobile gateway, playback resolves a fresh play URL, and lyrics prefer encrypted KRC
 * with a plain LRC fallback.
 */
import { providerJson } from '../http'
import { artistNames, partialMeta, searchResult, sourceTrack, unsupportedProvider } from '../adapter'
import type { MusicProvider, MusicStreamSource } from '../types'
import { MusicProviderError } from '../types'
import { decodeKrcBase64 } from '../../../../shared/music/lyric-decode'
import { sanitizeMusicProviderMeta } from '../../../../shared/music/provider-meta'
import type { MusicSearchResult, MusicSearchSuggestion } from '../../../../shared/music/api'
import type { MusicTrack } from '../../../../shared/music/model'

interface KugouSong {
  hash?: string
  songname?: string
  singername?: string
  album_name?: string
  album_id?: string | number
  duration?: number
  filesize?: number
  '320hash'?: string
  sqhash?: string
  album_audio_id?: string | number
}

function normalizeKugouSong(song: KugouSong): MusicTrack | null {
  const providerId = song.hash?.trim()
  if (!providerId) return null
  const meta = sanitizeMusicProviderMeta({
    albumAudioId: song.album_audio_id === undefined ? undefined : String(song.album_audio_id),
    hqHash: song['320hash'],
    sqHash: song.sqhash,
  })
  return sourceTrack('kugou', {
    providerId,
    title: song.songname?.replace(/<[^>]+>/g, '').trim() || providerId,
    artists: artistNames(song.singername ?? ''),
    album: song.album_name?.replace(/<[^>]+>/g, '').trim() ?? '',
    albumId: song.album_id === undefined ? '' : String(song.album_id),
    durationMs: Math.max(0, Number(song.duration ?? 0)) * 1000,
    format: 'mp3',
    ...(Number(song.filesize ?? 0) > 0 ? { size: Number(song.filesize) } : {}),
    providerMeta: partialMeta(meta ?? {}),
  })
}

export async function fetchKugouSearch(keywords: string, limit: number, offset: number): Promise<MusicSearchResult> {
  const page = Math.floor(offset / Math.max(1, limit)) + 1
  const url = `https://mobilecdn.kugou.com/api/v3/search/song?keyword=${encodeURIComponent(keywords)}&page=${page}&pagesize=${Math.min(limit, 50)}&format=json&showtype=1`
  const body = await providerJson<{ data?: { info?: KugouSong[]; total?: number } }>(url)
  const tracks = (body.data?.info ?? []).flatMap((song) => {
    const track = normalizeKugouSong(song)
    return track ? [track] : []
  })
  return searchResult('song', tracks, Number(body.data?.total ?? tracks.length))
}

async function kugouStream(providerId: string): Promise<MusicStreamSource> {
  const url = `https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=${encodeURIComponent(providerId)}&dfid=-&mid=10000000000000000000000000000000&platid=4`
  const body = await providerJson<{ data?: { play_url?: string; play_backup_url?: string; img?: string; bitrate?: number; file_size?: number } }>(url, {
    referer: 'https://www.kugou.com/',
  })
  const playUrl = body.data?.play_url?.trim() || body.data?.play_backup_url?.trim()
  if (!playUrl) {
    throw new MusicProviderError(502, 'source_unavailable', 'KuGou returned no playable URL for this track')
  }
  const bitrate = Number(body.data?.bitrate ?? 0) || null
  return {
    url: playUrl,
    expiresAt: Date.now() + 10 * 60_000,
    format: playUrl.toLowerCase().includes('.flac') ? 'flac' : 'mp3',
    bitrate,
    size: Number(body.data?.file_size ?? 0) || null,
    quality: 'standard',
    level: 'standard',
    gain: 0,
    peak: 0,
    freeTrial: false,
    headers: { Referer: 'https://www.kugou.com/' },
  }
}

async function kugouLyrics(providerId: string) {
  const search = await providerJson<{ candidates?: Array<{ id?: string; accesskey?: string }> }>(
    `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=${encodeURIComponent(providerId)}`,
  )
  const candidate = search.candidates?.[0]
  if (!candidate?.id || !candidate.accesskey) return { lyric: null, hasTranslation: false, hasWordByWord: false }
  const download = await providerJson<{ content?: string; decodeContent?: string }>(
    `https://krcs.kugou.com/download?ver=1&client=mobi&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}&fmt=krc&charset=utf8`,
  )
  const decoded = download.content ? decodeKrcBase64(download.content) : null
  const lrc = decoded?.yrc ? '' : (download.decodeContent ?? '')
  const yrc = decoded?.yrc ?? ''
  if (!lrc && !yrc) return { lyric: null, hasTranslation: false, hasWordByWord: false }
  return {
    lyric: {
      trackKey: `kugou:${providerId}`,
      source: 'kugou',
      lrc: lrc || decoded?.tlyric || '',
      tlyric: decoded?.tlyric ?? '',
      yrc,
      fetchedAt: Date.now(),
    },
    hasTranslation: Boolean(decoded?.tlyric),
    hasWordByWord: Boolean(yrc),
  }
}

export function createKugouProvider(_cookie?: string | null): MusicProvider {
  return unsupportedProvider('kugou', {
    search: async (query) => {
      if (query.type !== 'song') return searchResult(query.type)
      return await fetchKugouSearch(query.keywords, query.limit, query.offset)
    },
    suggest: async (keywords): Promise<{ items: MusicSearchSuggestion[] }> => {
      const result = await fetchKugouSearch(keywords, 8, 0)
      return {
        items: result.tracks.map((track) => ({
          kind: 'song' as const,
          id: track.providerId,
          name: track.title,
          detail: track.artists.map((artist) => artist.name).join(' / '),
        })),
      }
    },
    lyrics: async (providerId) => await kugouLyrics(providerId),
    stream: async (providerId) => await kugouStream(providerId),
    downloadUrl: async (providerId) => await kugouStream(providerId),
    songDetail: async (providerIds) => {
      const tracks: MusicTrack[] = []
      for (const id of providerIds) {
        const result = await fetchKugouSearch(id, 5, 0)
        const found = result.tracks.find((track) => track.providerId === id)
        if (found) tracks.push(found)
      }
      return tracks
    },
  })
}