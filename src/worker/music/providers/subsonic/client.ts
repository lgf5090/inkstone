/**
 * Subsonic-compatible server source (Navidrome, Gonic, Airsonic).
 *
 * Credentials stay inside the Worker: only a salted MD5 token is placed on upstream query strings,
 * and private/loopback mount hosts are rejected before any request is made.
 */
import { providerFetch, providerJson, readBoundedBytes } from '../http'
import { partialMeta, searchResult, sourceTrack, unsupportedProvider } from '../adapter'
import type { MusicProvider, MusicStreamSource } from '../types'
import { MusicProviderError } from '../types'
import { md5Hex } from '../md5'
import type { MusicTrack } from '../../../../shared/music/model'

export interface SubsonicConfig {
  mountId: string
  baseUrl: string
  rootPath: string
  username: string
  password: string
}

interface SubsonicSong {
  id?: string
  title?: string
  artist?: string
  artistId?: string
  album?: string
  albumId?: string
  coverArt?: string
  duration?: number
  suffix?: string
  bitRate?: number
  size?: number
}

interface SubsonicEnvelope<T> {
  'subsonic-response'?: { status?: string; error?: { message?: string }; [key: string]: unknown } & T
}

function endpoint(config: SubsonicConfig, method: string, params: Record<string, string>): string {
  const base = config.baseUrl.replace(/\/+$/, '')
  const root = config.rootPath && config.rootPath !== '/' ? `/${config.rootPath.replace(/^\/+|\/+$/g, '')}` : ''
  const salt = crypto.randomUUID().replaceAll('-', '').slice(0, 10)
  const query = new URLSearchParams({
    u: config.username,
    t: md5Hex(`${config.password}${salt}`),
    s: salt,
    v: '1.16.1',
    c: 'inkstone',
    f: 'json',
    ...params,
  })
  return `${base}${root}/rest/${method}?${query.toString()}`
}

function unwrap<T>(body: SubsonicEnvelope<T>, allowError = false): T & { status?: string; error?: { message?: string } } {
  const response = body['subsonic-response']
  if (!response) throw new MusicProviderError(502, 'upstream_error', 'Subsonic server answered an unexpected payload')
  if (response.status !== 'ok' && !allowError) {
    // Never forward arbitrary upstream error sentences to clients; keep the public code stable.
    throw new MusicProviderError(502, 'upstream_error', 'Subsonic request failed')
  }
  return response as T & { status?: string; error?: { message?: string } }
}

const MAX_CREDENTIAL_USERNAME = 120
const MAX_CREDENTIAL_PASSWORD = 4 * 1024

/** Parse and validate a decrypted mount secret, tolerating a legacy `{ token: '<json>' }` inner wrapper. */
export function parseSubsonicCredential(raw: string): { username: string; password: string } {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential is malformed')
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    if (record.username === undefined && typeof record.token === 'string') {
      try {
        value = JSON.parse(record.token)
      } catch {
        throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential is malformed')
      }
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential is malformed')
  }
  const { username, password } = value as Record<string, unknown>
  if (typeof username !== 'string' || !username.trim() || username.length > MAX_CREDENTIAL_USERNAME
    || typeof password !== 'string' || !password || password.length > MAX_CREDENTIAL_PASSWORD) {
    throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential is incomplete')
  }
  return { username, password }
}

/** Live Subsonic `ping.view` check; SSRF, redirect and timeout guards come from providerJson. */
export async function pingSubsonic(config: SubsonicConfig): Promise<void> {
  const body = await providerJson<SubsonicEnvelope<Record<string, never>>>(
    endpoint(config, 'ping.view', {}),
    { timeoutMs: 10_000 },
  )
  unwrap(body)
}

function itemIdOf(config: SubsonicConfig, providerId: string): string {
  const prefix = `${config.mountId}:`
  if (providerId.startsWith(prefix)) return providerId.slice(prefix.length)
  if (!providerId.includes(':')) return providerId
  throw new MusicProviderError(400, 'not_found', 'That track belongs to another Subsonic mount')
}

function normalizeSong(config: SubsonicConfig, song: SubsonicSong): MusicTrack | null {
  if (!song.id) return null
  // Route through the same-origin proxy so Subsonic u/t/s credentials never reach browser URLs or logs.
  const cover = song.coverArt
    ? `/api/music/media/mount-cover?mountId=${encodeURIComponent(config.mountId)}&coverId=${encodeURIComponent(song.coverArt)}`
    : ''
  return sourceTrack('subsonic', {
    providerId: `${config.mountId}:${song.id}`,
    title: song.title || song.id,
    artists: song.artist ? [{ id: song.artistId ? String(song.artistId) : '', name: song.artist }] : [],
    album: song.album ?? '',
    albumId: song.albumId ?? '',
    coverUrl: cover,
    durationMs: Math.max(0, Number(song.duration ?? 0)) * 1000,
    format: song.suffix ?? '',
    bitrate: song.bitRate ? Number(song.bitRate) * 1000 : null,
    size: song.size ? Number(song.size) : null,
    providerMeta: partialMeta({ mountId: config.mountId, itemId: song.id, suffix: song.suffix, quality: 'lossless' }),
  })
}

async function subsonicSearch(config: SubsonicConfig, keywords: string, limit: number, offset: number) {
  const body = await providerJson<SubsonicEnvelope<{ searchResult3?: { song?: SubsonicSong[] } }>>(
    endpoint(config, 'search3', {
      query: keywords,
      songCount: String(Math.min(limit, 50)),
      songOffset: String(offset),
      artistCount: '0',
      albumCount: '0',
    }),
  )
  const response = unwrap(body)
  const tracks = (response.searchResult3?.song ?? []).flatMap((song) => {
    const track = normalizeSong(config, song)
    return track ? [track] : []
  })
  return searchResult('song', tracks, tracks.length)
}

function subsonicStream(config: SubsonicConfig, providerId: string): MusicStreamSource {
  return {
    url: endpoint(config, 'stream', { id: itemIdOf(config, providerId), maxBitRate: '0' }),
    expiresAt: 0,
    format: '',
    bitrate: null,
    size: null,
    quality: 'stream',
    level: 'stream',
    gain: 0,
    peak: 0,
    freeTrial: false,
  }
}

async function subsonicLyrics(config: SubsonicConfig, providerId: string) {
  const id = itemIdOf(config, providerId)
  const body = await providerJson<SubsonicEnvelope<{ lyricsList?: { structuredLyrics?: Array<{ synced?: boolean; line?: Array<{ value?: string; start?: number }> }> } }>>(
    endpoint(config, 'getLyricsBySongId', { id }),
  )
  const response = unwrap(body, true)
  if (response.status !== 'ok') return { lyric: null, hasTranslation: false, hasWordByWord: false }
  const structured = response.lyricsList?.structuredLyrics?.[0]
  if (!structured?.line?.length) return { lyric: null, hasTranslation: false, hasWordByWord: false }
  const synced = structured.synced
  const lrc = structured.line
    .map((line) => {
      if (!synced || line.start === undefined) return line.value ?? ''
      const centis = Math.max(0, line.start)
      const minutes = Math.floor(centis / 6000)
      const seconds = Math.floor((centis % 6000) / 100)
      const hundredths = centis % 100
      return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}]${line.value ?? ''}`
    })
    .join('\n')
  return {
    lyric: {
      trackKey: `subsonic:${providerId}`,
      source: 'subsonic',
      lrc,
      tlyric: '',
      yrc: '',
      fetchedAt: Date.now(),
    },
    hasTranslation: false,
    hasWordByWord: false,
  }
}

export function createSubsonicProvider(config: SubsonicConfig): MusicProvider {
  return unsupportedProvider('subsonic', {
    fetchCoverArt: async (coverId: string) => {
      const url = endpoint(config, 'getCoverArt', { id: coverId, size: '300' })
      const rasterTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
      let upstream: Response
      try {
        upstream = await providerFetch(url, { timeoutMs: 15_000 })
      } catch (error) {
        throw error instanceof MusicProviderError ? error : new MusicProviderError(502, 'upstream_error', 'Subsonic cover request failed')
      }
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => undefined)
        throw new MusicProviderError(502, 'upstream_error', 'Subsonic cover request failed')
      }
      const rawType = (upstream.headers.get('content-type') || 'image/jpeg').split(';')[0]!.trim().toLowerCase()
      const contentType = rawType === 'image/jpg' ? 'image/jpeg' : rawType
      if (!rasterTypes.has(contentType)) {
        await upstream.body?.cancel().catch(() => undefined)
        throw new MusicProviderError(502, 'upstream_error', 'Subsonic cover returned unsupported image content')
      }
      const bytes = await readBoundedBytes(upstream, 8 * 1024 * 1024)
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    },
    search: async (query) => {
      if (query.type !== 'song') return searchResult(query.type)
      return await subsonicSearch(config, query.keywords, query.limit, query.offset)
    },
    stream: async (providerId) => subsonicStream(config, providerId),
    downloadUrl: async (providerId) => subsonicStream(config, providerId),
    lyrics: async (providerId) => await subsonicLyrics(config, providerId),
    songDetail: async (providerIds) => {
      const body = await providerJson<SubsonicEnvelope<{ song?: SubsonicSong }>>(
        endpoint(config, 'getSong', { id: itemIdOf(config, providerIds[0] ?? '') }),
      )
      const song = unwrap(body, true).song
      const track = song ? normalizeSong(config, song) : null
      return track ? [track] : []
    },
  })
}