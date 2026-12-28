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

interface KugouStreamMeta {
  hqHash?: string
  sqHash?: string
  albumAudioId?: string
}

function kugouHashFor(providerId: string, quality: string, meta?: MusicTrack['providerMeta']): { hash: string; tier: 'lossless' | 'exhigh' | 'standard' } {
  const value = (meta ?? {}) as KugouStreamMeta
  if ((quality === 'lossless' || quality === 'hires' || quality === 'jymaster') && value.sqHash) {
    return { hash: value.sqHash, tier: 'lossless' }
  }
  if ((quality === 'exhigh' || quality === 'higher' || quality === 'lossless' || quality === 'hires') && value.hqHash) {
    return { hash: value.hqHash, tier: 'exhigh' }
  }
  return { hash: providerId, tier: 'standard' }
}

async function kugouStream(providerId: string, quality = 'standard', meta?: MusicTrack['providerMeta']): Promise<MusicStreamSource> {
  const chosen = kugouHashFor(providerId, quality, meta)
  const url = `https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=${encodeURIComponent(chosen.hash)}&dfid=-&mid=10000000000000000000000000000000&platid=4`
  const body = await providerJson<{ data?: { play_url?: string; play_backup_url?: string; img?: string; bitrate?: number; file_size?: number } }>(url, {
    referer: 'https://www.kugou.com/',
  })
  const playUrl = body.data?.play_url?.trim() || body.data?.play_backup_url?.trim()
  if (!playUrl) {
    throw new MusicProviderError(502, 'source_unavailable', 'KuGou returned no playable URL for this track')
  }
  const bitrate = Number(body.data?.bitrate ?? 0) || null
  const format = playUrl.toLowerCase().includes('.flac') ? 'flac' : 'mp3'
  const actual = chosen.tier === 'standard' && (quality === 'lossless' || quality === 'hires')
    ? 'exhigh'
    : chosen.tier
  const fellBack = (quality === 'lossless' || quality === 'hires') && actual !== 'lossless'
  return {
    url: playUrl,
    expiresAt: Date.now() + 10 * 60_000,
    format,
    bitrate,
    size: Number(body.data?.file_size ?? 0) || null,
    quality: actual,
    level: actual,
    ...(fellBack ? { actualQuality: actual, fallbackFrom: quality } : {}),
    gain: 0,
    peak: 0,
    freeTrial: false,
    headers: { Referer: 'https://www.kugou.com/' },
  }
}

function yrcToLrc(yrc: string): string {
  return yrc
    .split(/\r?\n/)
    .map((raw) => {
      const match = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim())
      if (!match) return ''
      const ms = Number(match[1])
      const text = match[3].replace(/\(\d+,\d+,-?\d+\)/g, '').trim()
      const minutes = String(Math.floor(ms / 60_000)).padStart(2, '0')
      const seconds = String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')
      const hundredths = String(Math.floor((ms % 1000) / 10)).padStart(2, '0')
      return `[${minutes}:${seconds}.${hundredths}]${text}`
    })
    .filter(Boolean)
    .join('\n')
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
  const yrc = decoded?.yrc ?? ''
  const lrc = (download.decodeContent ?? '').trim() || yrcToLrc(yrc)
  if (!lrc && !yrc) return { lyric: null, hasTranslation: false, hasWordByWord: false }
  return {
    lyric: {
      trackKey: `kugou:${providerId}`,
      source: 'kugou',
      lrc,
      tlyric: decoded?.tlyric ?? '',
      yrc,
      fetchedAt: Date.now(),
    },
    hasTranslation: Boolean(decoded?.tlyric),
    hasWordByWord: Boolean(yrc),
  }
}

export function createKugouProvider(cookie?: string | null): MusicProvider {
  const uidMatch = cookie?.match(/(?:^|;\s*)(?:userid|uid)=([^;]+)/)
  return unsupportedProvider('kugou', {
    accountStatus: async () => ({
      account: cookie
        ? {
            provider: 'kugou',
            accountId: uidMatch?.[1]?.trim() || 'kugou',
            nickname: 'KuGou Music',
            avatarUrl: '',
            status: 'connected',
            updatedAt: Date.now(),
          }
        : null,
    }),
    currentCookie: () => cookie ?? '',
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
    stream: async (providerId, quality, meta) => await kugouStream(providerId, quality, meta),
    downloadUrl: async (providerId, quality, meta) => await kugouStream(providerId, quality, meta),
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