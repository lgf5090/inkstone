/**
 * OpenSubsonic-compatible server API for native music clients.
 *
 * Every request authenticates with a dedicated music-scope token (standard u/t/s or API token
 * header/query) and is scoped to that user's R2-backed library. Responses are XML by default and
 * JSON when f=json is requested.
 */
import { Hono, type Context } from 'hono'
import { musicArtistNames } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { logger } from '../lib/logger'
import { MusicStore } from '../music/store'
import { authenticateSubsonicRequest, type SubsonicAccountUser } from '../music/subsonic-auth'
import { subsonicResponse } from '../music/subsonic-format'
import {
  buildSubsonicAlbums,
  buildSubsonicArtists,
  buildSubsonicIndexes,
  buildSubsonicStarred,
  decodeSubsonicAlbumKey,
  decodeSubsonicArtistKey,
  getSubsonicPlayQueue,
  listSubsonicFavoriteTracks,
  listSubsonicTracks,
  ownerPlaylists,
  saveSubsonicPlayQueue,
  subsonicArtistKey,
  subsonicLyricsPayload,
  toSubsonicSong,
  trackAlbumName,
  trackPrimaryArtist,
  type SubsonicAlbum,
} from '../music/subsonic-library'
import { getTrackVariant } from '../music/repos/variants-repo'
import { fetchAllowedMusicUrl, isAllowedMusicSourceHost, serveMusicStream } from '../music/stream'
import { readMusicObjectStream } from '../music/storage'
import { enqueueMusicScrobble } from '../music/scrobble'

const BODY_LIMIT = 64 * 1024
const SUBSONIC_PAGE_MAX = 500
const SUBSONIC_DEFAULT_PAGE = 20
const COVER_MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

export const subsonicRoutes = new Hono<AppBindings>()

function clampInt(value: string | null | undefined, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || value.trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function methodName(raw: string | undefined): string {
  const value = raw ?? ''
  const dot = value.indexOf('.')
  return (dot > 0 ? value.slice(0, dot) : value).toLocaleLowerCase()
}

const failure = (format: string | undefined, code: number, message: string): Response =>
  subsonicResponse({}, format, 'failed', { code, message })

async function readParams(c: Context<AppBindings>): Promise<{ params: URLSearchParams; format?: string }> {
  const params = new URLSearchParams(new URL(c.req.url).search)
  const contentType = c.req.header('content-type') ?? ''
  if ((c.req.method === 'POST' || c.req.method === 'PUT') && contentType.includes('application/x-www-form-urlencoded')) {
    const body = await c.req.text()
    if (body.length > BODY_LIMIT) throw new ApiError(413, 'payload_too_large', 'The Subsonic request body is too large')
    for (const [key, value] of new URLSearchParams(body)) params.append(key, value)
  }
  return { params, format: params.get('f') || undefined }
}

function apiFailureCode(error: ApiError): number {
  if (error.status === 401 || error.status === 403) return 50
  if (error.status === 404) return 70
  return 0
}

function splitIds(params: URLSearchParams, key = 'id'): string[] {
  return [...new Set(params.getAll(key).flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean))]
}

function coverMime(key: string): string {
  const extension = key.split('.').pop()?.toLowerCase() ?? ''
  return COVER_MIME_BY_EXTENSION[extension] ?? 'image/jpeg'
}

async function findCoverTrack(store: MusicStore, id: string): Promise<MusicTrack | null> {
  const direct = await store.getTrack(id)
  if (direct) return direct
  const tracks = await listSubsonicTracks(store)
  const album = decodeSubsonicAlbumKey(id)
  if (album) {
    return tracks.find((track) => trackPrimaryArtist(track) === album.artist && trackAlbumName(track) === album.album)
      ?? tracks.find((track) => trackAlbumName(track) === album.album)
      ?? null
  }
  const artist = decodeSubsonicArtistKey(id)
  if (artist) return tracks.find((track) => trackPrimaryArtist(track) === artist) ?? null
  return null
}

async function handleStream(
  c: Context<AppBindings>,
  store: MusicStore,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const id = params.get('id')?.trim() ?? ''
  if (!id) return failure(format, 10, 'id is required')
  const track = await store.getTrack(id)
  if (!track || !track.r2Key) return failure(format, 70, 'Track not found')
  let chosen: MusicTrack = track
  let variantUsed = false
  const maxBitRate = clampInt(params.get('maxBitRate'), 0, 10_000_000, 0)
  if (maxBitRate > 0) {
    const quality = maxBitRate <= 128_000 ? 'compact' : maxBitRate <= 256_000 ? 'standard' : 'high'
    const variant = await getTrackVariant(store, track.id, 'transcode', quality)
    if (variant?.status === 'ready' && variant.r2Key) {
      chosen = {
        ...track,
        r2Key: variant.r2Key,
        format: (variant.format || track.format) as MusicTrack['format'],
        sourceQuality: variant.quality,
      }
      variantUsed = true
    }
  }
  const response = await serveMusicStream(c.env, chosen, c.req.raw)
  const headers = new Headers(response.headers)
  headers.set('X-Inkstone-Max-BitRate', variantUsed ? 'variant' : 'original')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

async function handleCoverArt(
  c: Context<AppBindings>,
  store: MusicStore,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const id = params.get('id')?.trim() ?? ''
  if (!id) return failure(format, 10, 'id is required')
  const track = await findCoverTrack(store, id)
  if (!track) return failure(format, 70, 'Cover art not found')
  if (track.coverKey) {
    if (!c.env.FILES) return failure(format, 0, 'Music storage is unavailable')
    const object = await readMusicObjectStream(c.env, track.coverKey)
    if (!object) return failure(format, 70, 'Cover art not found')
    const headers = new Headers({
      'Content-Type': object.contentType || coverMime(track.coverKey),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    })
    if (object.size !== null) headers.set('Content-Length', String(object.size))
    return new Response(object.body as BodyInit, { status: 200, headers })
  }
  if (track.coverUrl && /^https?:\/\//i.test(track.coverUrl)) {
    let hostname: string
    try {
      hostname = new URL(track.coverUrl).hostname
    } catch {
      return failure(format, 70, 'Cover art not found')
    }
    if (isAllowedMusicSourceHost(hostname)) {
      const upstream = await fetchAllowedMusicUrl(track.coverUrl, { headers: { Referer: 'https://music.163.com' } })
      if (upstream.ok) {
        const contentType = (upstream.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
        if (contentType.startsWith('image/')) {
          return new Response(upstream.body, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'Cache-Control': 'private, max-age=3600',
              'X-Content-Type-Options': 'nosniff',
            },
          })
        }
        await upstream.body?.cancel().catch(() => undefined)
      }
    }
  }
  return failure(format, 70, 'Cover art not found')
}

function playlistDurationMs(tracks: readonly MusicTrack[]): number {
  return tracks.reduce((total, track) => total + Math.max(0, track.durationMs), 0)
}

async function handlePlaylist(
  store: MusicStore,
  user: SubsonicAccountUser,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const id = params.get('id')?.trim() ?? ''
  if (!id) return failure(format, 10, 'id is required')
  const access = await store.resolvePlaylistAccess(id)
  if (!access || access.ownerId !== user.id || access.role !== 'owner') return failure(format, 70, 'Playlist not found')
  const playlist = await store.getPlaylist(id)
  if (!playlist) return failure(format, 70, 'Playlist not found')
  const tracks: MusicTrack[] = []
  for (let page = 1; page <= 20; page += 1) {
    const answer = await store.listPlaylistItems(id, { page, limit: SUBSONIC_PAGE_MAX })
    if (!answer) break
    tracks.push(...answer.items.map((item) => item.track))
    if (!answer.hasMore) break
  }
  return subsonicResponse({
    playlist: {
      id: playlist.id,
      name: playlist.name,
      comment: playlist.description,
      owner: user.username,
      songCount: tracks.length,
      duration: Math.round(playlistDurationMs(tracks) / 1000),
      created: new Date(playlist.createdAt).toISOString(),
      changed: new Date(playlist.updatedAt).toISOString(),
      public: false,
      entry: tracks.map(toSubsonicSong),
    },
  }, format)
}

async function handlePlaylists(
  store: MusicStore,
  user: SubsonicAccountUser,
  format: string | undefined,
): Promise<Response> {
  const playlists = await ownerPlaylists(store)
  return subsonicResponse({
    playlists: {
      playlist: playlists.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        comment: playlist.description,
        owner: user.username,
        songCount: playlist.trackCount,
        duration: 0,
        created: new Date(playlist.createdAt).toISOString(),
        changed: new Date(playlist.updatedAt).toISOString(),
        public: false,
      })),
    },
  }, format)
}

async function handleAlbumList2(
  store: MusicStore,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const type = (params.get('type') ?? 'newest').trim()
  const supported = new Set([
    'newest', 'recent', 'frequent', 'random', 'alphabeticalByName',
    'alphabeticalByArtist', 'starred', 'byYear', 'byGenre',
  ])
  if (!supported.has(type)) return failure(format, 10, 'Unknown album list type')
  const size = clampInt(params.get('size'), 1, SUBSONIC_PAGE_MAX, SUBSONIC_DEFAULT_PAGE)
  const offset = clampInt(params.get('offset'), 0, 1_000_000, 0)
  const tracks = await listSubsonicTracks(store)
  let albums = buildSubsonicAlbums(tracks).filter((album) => album.songCount > 0)
  if (type === 'starred') {
    albums = buildSubsonicAlbums(await listSubsonicFavoriteTracks(store))
  } else if (type === 'byYear') {
    const fromYear = clampInt(params.get('fromYear'), 0, 9999, 0)
    const toYear = clampInt(params.get('toYear'), 0, 9999, 9999)
    const byAlbum = new Map<string, SubsonicAlbum>()
    for (const album of buildSubsonicAlbums(tracks.filter((track) => {
      const year = track.year ?? 0
      return year >= fromYear && year <= toYear
    }))) byAlbum.set(album.id, album)
    albums = [...byAlbum.values()]
  } else if (type === 'byGenre') {
    const genre = (params.get('genre') ?? '').trim().toLocaleLowerCase()
    albums = buildSubsonicAlbums(tracks.filter((track) => (track.genre ?? '').trim().toLocaleLowerCase().includes(genre)))
  }
  if (type === 'newest' || type === 'recent') albums.sort((left, right) => right.created.localeCompare(left.created))
  else if (type === 'frequent') albums.sort((left, right) => right.songCount - left.songCount || left.name.localeCompare(right.name))
  else if (type === 'random') albums = albums.map((album) => ({ album, key: Math.random() })).sort((left, right) => left.key - right.key).map((entry) => entry.album)
  else if (type === 'alphabeticalByName' || type === 'byYear' || type === 'byGenre' || type === 'starred') albums.sort((left, right) => left.name.localeCompare(right.name))
  else if (type === 'alphabeticalByArtist') albums.sort((left, right) => left.artist.localeCompare(right.artist) || left.name.localeCompare(right.name))
  return subsonicResponse({ albumList2: { album: albums.slice(offset, offset + size) } }, format)
}

async function handleSearch3(
  store: MusicStore,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const query = (params.get('query') ?? '').trim().toLocaleLowerCase()
  const tracks = await listSubsonicTracks(store)
  const songs = query
    ? tracks.filter((track) => (
        track.title.toLocaleLowerCase().includes(query)
        || (track.album ?? '').toLocaleLowerCase().includes(query)
        || musicArtistNames(track).toLocaleLowerCase().includes(query)
        || trackPrimaryArtist(track).toLocaleLowerCase().includes(query)
      ))
    : []
  const artists = query
    ? buildSubsonicArtists(tracks).filter((artist) => artist.name.toLocaleLowerCase().includes(query))
    : []
  const albums = query
    ? buildSubsonicAlbums(tracks).filter((album) => (
        album.name.toLocaleLowerCase().includes(query)
        || album.artist.toLocaleLowerCase().includes(query)
      ))
    : []
  const artistCount = clampInt(params.get('artistCount'), 0, SUBSONIC_PAGE_MAX, SUBSONIC_DEFAULT_PAGE)
  const artistOffset = clampInt(params.get('artistOffset'), 0, 1_000_000, 0)
  const albumCount = clampInt(params.get('albumCount'), 0, SUBSONIC_PAGE_MAX, SUBSONIC_DEFAULT_PAGE)
  const albumOffset = clampInt(params.get('albumOffset'), 0, 1_000_000, 0)
  const songCount = clampInt(params.get('songCount'), 0, SUBSONIC_PAGE_MAX, SUBSONIC_DEFAULT_PAGE)
  const songOffset = clampInt(params.get('songOffset'), 0, 1_000_000, 0)
  return subsonicResponse({
    searchResult3: {
      artist: artists.slice(artistOffset, artistOffset + artistCount),
      album: albums.slice(albumOffset, albumOffset + albumCount),
      song: songs.slice(songOffset, songOffset + songCount).map(toSubsonicSong),
    },
  }, format)
}

async function handlePlayQueue(
  store: MusicStore,
  user: SubsonicAccountUser,
  params: URLSearchParams,
  format: string | undefined,
  save: boolean,
): Promise<Response> {
  if (save) {
    const ids = splitIds(params)
    if (ids.length === 0) return failure(format, 10, 'id is required')
    const allowed = new Set((await listSubsonicTracks(store)).map((track) => track.id))
    if (ids.some((id) => !allowed.has(id))) return failure(format, 70, 'Track not found')
    const current = params.get('current')?.trim() || null
    if (current && !allowed.has(current)) return failure(format, 70, 'Track not found')
    const positionMs = clampInt(params.get('position'), 0, 24 * 60 * 60 * 1000, 0)
    await saveSubsonicPlayQueue(store, { currentTrackId: current, positionMs, entryIds: ids })
    return subsonicResponse({}, format)
  }
  const stored = await getSubsonicPlayQueue(store)
  if (!stored) {
    return subsonicResponse({
      playQueue: {
        username: user.username,
        changed: new Date(0).toISOString(),
        entry: [],
      },
    }, format)
  }
  const byId = new Map((await listSubsonicTracks(store)).map((track) => [track.id, toSubsonicSong(track)]))
  const entries = stored.entryIds.map((id) => byId.get(id)).filter((song): song is NonNullable<typeof song> => Boolean(song))
  return subsonicResponse({
    playQueue: {
      ...(stored.currentTrackId ? { current: stored.currentTrackId } : {}),
      position: stored.positionMs,
      username: user.username,
      changed: new Date(stored.changedAt).toISOString(),
      changedBy: user.username,
      entry: entries,
    },
  }, format)
}

async function handleScrobble(
  c: Context<AppBindings>,
  store: MusicStore,
  user: SubsonicAccountUser,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const ids = splitIds(params)
  if (ids.length === 0) return failure(format, 10, 'id is required')
  const submission = params.get('submission') !== 'false'
  const timeSeconds = Number(params.get('time'))
  const now = Date.now()
  const playedAt = Number.isFinite(timeSeconds) && timeSeconds > 0
    ? Math.min(now, Math.trunc(timeSeconds * 1000))
    : now
  for (const id of ids) {
    const track = await store.getTrack(id)
    if (!track) return failure(format, 70, 'Track not found')
    if (!submission) continue
    await store.recordHistory({
      trackId: id,
      playedAt,
      durationPlayed: track.durationMs,
      completed: true,
      contextType: 'subsonic',
      contextId: 'subsonic',
    })
    try {
      await enqueueMusicScrobble(c.env, user.id, {
        trackId: id,
        eventId: `subsonic-${newId()}`,
        kind: 'scrobble',
        playedAt,
        durationMs: Math.max(1_000, track.durationMs),
      })
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) {
        logger.warn('routes/subsonic', '[inkstone] External scrobble enqueue failed:', error)
      }
    }
  }
  return subsonicResponse({}, format)
}

async function handleMusicDirectory(
  store: MusicStore,
  params: URLSearchParams,
  format: string | undefined,
): Promise<Response> {
  const id = params.get('id')?.trim() ?? ''
  if (!id) return failure(format, 10, 'id is required')
  const tracks = await listSubsonicTracks(store)
  if (id === '1' || id === 'music') {
    const artists = buildSubsonicArtists(tracks)
    return subsonicResponse({
      directory: {
        id: '1',
        name: 'Music',
        child: artists.map((artist) => ({
          id: artist.id,
          parent: '1',
          isDir: true,
          title: artist.name,
          artist: artist.name,
          ...(artist.coverArt ? { coverArt: artist.coverArt } : {}),
        })),
      },
    }, format)
  }
  const album = decodeSubsonicAlbumKey(id)
  if (album) {
    const albumTracks = tracks.filter((track) => (
      trackPrimaryArtist(track) === album.artist && trackAlbumName(track) === album.album
    ))
    if (albumTracks.length === 0) return failure(format, 70, 'Directory not found')
    return subsonicResponse({
      directory: {
        id,
        name: album.album,
        child: buildSubsonicAlbums(albumTracks, true)[0]?.song ?? [],
      },
    }, format)
  }
  const artist = decodeSubsonicArtistKey(id)
  if (artist) {
    const artistTracks = tracks.filter((track) => trackPrimaryArtist(track) === artist)
    if (artistTracks.length === 0) return failure(format, 70, 'Directory not found')
    return subsonicResponse({
      directory: {
        id,
        name: artist,
        child: buildSubsonicAlbums(artistTracks).map((entry) => ({
          id: entry.id,
          parent: id,
          isDir: true,
          title: entry.name,
          album: entry.name,
          artist: entry.artist,
          artistId: entry.artistId,
          songCount: entry.songCount,
          duration: entry.duration,
          created: entry.created,
          ...(entry.coverArt ? { coverArt: entry.coverArt } : {}),
        })),
      },
    }, format)
  }
  return failure(format, 70, 'Directory not found')
}

async function handleStar(
  store: MusicStore,
  params: URLSearchParams,
  format: string | undefined,
  star: boolean,
): Promise<Response> {
  const ids = splitIds(params)
  if (ids.length === 0) return failure(format, 10, 'id is required')
  for (const id of ids) {
    const track = await store.getTrack(id)
    if (!track) return failure(format, 70, 'Track not found')
    if (star) await store.addFavorite(id)
    else await store.removeFavorite(id)
  }
  return subsonicResponse({}, format)
}

async function handleMethod(
  c: Context<AppBindings>,
  method: string,
  params: URLSearchParams,
  format: string | undefined,
  user: SubsonicAccountUser,
): Promise<Response> {
  const store = new MusicStore(c.env.DB, user.id)
  switch (method) {
    case 'ping':
      return subsonicResponse({}, format)
    case 'getmusicfolders':
      return subsonicResponse({ musicFolders: { musicFolder: [{ id: 1, name: 'Music' }] } }, format)
    case 'getindexes': {
      const artists = buildSubsonicArtists(await listSubsonicTracks(store))
      return subsonicResponse({ indexes: { lastModified: Date.now(), index: buildSubsonicIndexes(artists) } }, format)
    }
    case 'getartists': {
      const artists = buildSubsonicArtists(await listSubsonicTracks(store))
      return subsonicResponse({
        artists: {
          ignoredArticles: 'The El La Los Las Le Les',
          index: buildSubsonicIndexes(artists),
        },
      }, format)
    }
    case 'getartist': {
      const id = params.get('id')?.trim() ?? ''
      const name = decodeSubsonicArtistKey(id)
      if (!name) return failure(format, 70, 'Artist not found')
      const tracks = (await listSubsonicTracks(store)).filter((track) => trackPrimaryArtist(track) === name)
      if (tracks.length === 0) return failure(format, 70, 'Artist not found')
      const albums = buildSubsonicAlbums(tracks)
      return subsonicResponse({
        artist: {
          id: subsonicArtistKey(name),
          name,
          albumCount: albums.length,
          ...(albums.find((album) => album.coverArt)?.coverArt
            ? { coverArt: albums.find((album) => album.coverArt)!.coverArt }
            : {}),
          album: albums,
        },
      }, format)
    }
    case 'getalbum': {
      const id = params.get('id')?.trim() ?? ''
      const decoded = decodeSubsonicAlbumKey(id)
      if (!decoded) return failure(format, 70, 'Album not found')
      const tracks = (await listSubsonicTracks(store)).filter((track) => (
        trackPrimaryArtist(track) === decoded.artist && trackAlbumName(track) === decoded.album
      ))
      const album = buildSubsonicAlbums(tracks, true)[0]
      if (!album) return failure(format, 70, 'Album not found')
      return subsonicResponse({ album }, format)
    }
    case 'getmusicdirectory':
      return await handleMusicDirectory(store, params, format)
    case 'getalbumlist2':
      return await handleAlbumList2(store, params, format)
    case 'search3':
      return await handleSearch3(store, params, format)
    case 'getstarred2':
      return subsonicResponse({ starred2: buildSubsonicStarred(await listSubsonicFavoriteTracks(store)) }, format)
    case 'getplaylists':
      return await handlePlaylists(store, user, format)
    case 'getplaylist':
      return await handlePlaylist(store, user, params, format)
    case 'stream':
      return await handleStream(c, store, params, format)
    case 'getcoverart':
      return await handleCoverArt(c, store, params, format)
    case 'getlyricsbysongid': {
      const id = params.get('id')?.trim() ?? ''
      if (!id) return failure(format, 10, 'id is required')
      const track = await store.getTrack(id)
      if (!track) return failure(format, 70, 'Track not found')
      return subsonicResponse(await subsonicLyricsPayload(store, track), format)
    }
    case 'star':
      return await handleStar(store, params, format, true)
    case 'unstar':
      return await handleStar(store, params, format, false)
    case 'saveplayqueue':
      return await handlePlayQueue(store, user, params, format, true)
    case 'getplayqueue':
      return await handlePlayQueue(store, user, params, format, false)
    case 'scrobble':
      return await handleScrobble(c, store, user, params, format)
    default:
      return failure(format, 0, 'This Subsonic endpoint is not supported')
  }
}

subsonicRoutes.all('/rest/:method', async (c) => {
  const { params, format } = await readParams(c)
  const method = methodName(c.req.param('method'))
  let auth
  try {
    auth = await authenticateSubsonicRequest(c.env, c.req.raw, params)
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      const response = failure(format, 40, error.message)
      const headers = new Headers(response.headers)
      const details = error.details as { retryAfterSec?: unknown } | undefined
      const retryAfter = typeof details?.retryAfterSec === 'number' ? details.retryAfterSec : 60
      headers.set('Retry-After', String(Math.max(1, Math.ceil(retryAfter))))
      return new Response(response.body, { status: 429, headers })
    }
    throw error
  }
  if (!auth.ok) return failure(format, auth.code, auth.message)
  try {
    return await handleMethod(c, method, params, format, auth.user)
  } catch (error) {
    if (error instanceof ApiError) return failure(format, apiFailureCode(error), error.message)
    throw error
  }
})

subsonicRoutes.all('/rest', (c) => failure(new URL(c.req.url).searchParams.get('f') ?? undefined, 0, 'A Subsonic method is required'))
