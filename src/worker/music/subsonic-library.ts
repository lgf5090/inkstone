/**
 * Read model for the OpenSubsonic-compatible API.
 *
 * Entities are derived from the owner's R2-backed track rows so the foreign API exposes the same
 * library the Inkstone player sees, with stable ids and no cross-account access.
 */
import { MUSIC_MIME_BY_FORMAT, isMusicFormat } from '@shared/music/constants'
import { musicArtistNames } from '@shared/music/format'
import type { MusicPlaylist, MusicTrack } from '@shared/music/model'
import { parseLyrics } from '@shared/music/lyrics'
import { fromBase64Url, toBase64Url, utf8, fromUtf8 } from '../lib/encoding'
import type { MusicStore } from './store'
import { TRACK_COLUMNS_T, toTrack, type TrackRow } from './store-shared'

const MAX_SUBSONIC_TRACKS = 10_000
const MAX_QUEUE_ENTRIES = 500

export interface SubsonicSong {
  id: string
  parent?: string
  isDir: false
  title: string
  album?: string
  artist?: string
  artistId?: string
  track?: number
  discNumber?: number
  year?: number
  genre?: string
  coverArt?: string
  size?: number
  contentType?: string
  suffix?: string
  duration: number
  bitRate?: number
  path: string
  mediaType: 'song'
  type: 'music'
  created: string
}

export interface SubsonicAlbum {
  id: string
  name: string
  artist: string
  artistId: string
  coverArt?: string
  songCount: number
  duration: number
  created: string
  song?: SubsonicSong[]
}

export interface SubsonicArtist {
  id: string
  name: string
  albumCount: number
  coverArt?: string
  album?: SubsonicAlbum[]
}

export interface SubsonicIndex {
  name: string
  artist: SubsonicArtist[]
}

export function subsonicArtistKey(name: string): string {
  return `ar_${toBase64Url(utf8(name))}`
}

export function decodeSubsonicArtistKey(id: string): string | null {
  if (!id.startsWith('ar_')) return null
  try {
    return fromUtf8(fromBase64Url(id.slice(3))).trim() || null
  } catch {
    return null
  }
}

export function subsonicAlbumKey(artist: string, album: string): string {
  return `al_${toBase64Url(utf8(`${artist}\u0000${album}`))}`
}

export function decodeSubsonicAlbumKey(id: string): { artist: string; album: string } | null {
  if (!id.startsWith('al_')) return null
  try {
    const decoded = fromUtf8(fromBase64Url(id.slice(3)))
    const split = decoded.indexOf('\u0000')
    if (split < 0) return null
    const artist = decoded.slice(0, split).trim()
    const album = decoded.slice(split + 1).trim()
    return artist && album ? { artist, album } : null
  } catch {
    return null
  }
}

export function trackPrimaryArtist(track: MusicTrack): string {
  return track.albumArtist?.trim()
    || track.artists.map((artist) => artist.name.trim()).find(Boolean)
    || 'Unknown Artist'
}

export function trackAlbumName(track: MusicTrack): string {
  return track.album.trim() || 'Unknown Album'
}

export function toSubsonicSong(track: MusicTrack): SubsonicSong {
  const artist = trackPrimaryArtist(track)
  const album = trackAlbumName(track)
  const format = track.format.trim().toLowerCase()
  const suffix = format || 'mp3'
  const hasCover = Boolean(track.coverKey || track.coverUrl)
  const duration = Math.max(0, Math.round(track.durationMs / 1000))
  return {
    id: track.id,
    parent: subsonicAlbumKey(artist, album),
    isDir: false,
    title: track.title,
    album,
    artist: musicArtistNames(track) || artist,
    artistId: subsonicArtistKey(artist),
    ...(track.trackNo && track.trackNo > 0 ? { track: track.trackNo } : {}),
    ...(track.discNo && track.discNo > 0 ? { discNumber: track.discNo } : {}),
    ...(track.year && track.year > 0 ? { year: track.year } : {}),
    ...(track.genre?.trim() ? { genre: track.genre.trim() } : {}),
    ...(hasCover ? { coverArt: track.id } : {}),
    ...(track.size !== null && track.size !== undefined ? { size: track.size } : {}),
    ...(isMusicFormat(format) ? { contentType: MUSIC_MIME_BY_FORMAT[format] } : {}),
    suffix,
    duration,
    ...(track.bitrate !== null && track.bitrate !== undefined ? { bitRate: Math.round(track.bitrate / 1000) } : {}),
    path: `music/${track.provider}/${track.providerId}.${suffix}`,
    mediaType: 'song',
    type: 'music',
    created: new Date(track.createdAt > 0 ? track.createdAt : Date.now()).toISOString(),
  }
}

export function toSubsonicAlbumSummary(
  key: string,
  artist: string,
  album: string,
  songs: SubsonicSong[],
  createdAt: number,
): SubsonicAlbum {
  const cover = songs.find((song) => song.coverArt)?.coverArt
  return {
    id: key,
    name: album,
    artist,
    artistId: subsonicArtistKey(artist),
    ...(cover ? { coverArt: cover } : {}),
    songCount: songs.length,
    duration: songs.reduce((total, song) => total + song.duration, 0),
    created: new Date(createdAt > 0 ? createdAt : Date.now()).toISOString(),
  }
}

export function buildSubsonicAlbums(tracks: readonly MusicTrack[], withSongs = false): SubsonicAlbum[] {
  const byKey = new Map<string, { artist: string; album: string; songs: SubsonicSong[]; createdAt: number }>()
  for (const track of tracks) {
    const artist = trackPrimaryArtist(track)
    const album = trackAlbumName(track)
    const key = subsonicAlbumKey(artist, album)
    const existing = byKey.get(key)
    const song = toSubsonicSong(track)
    if (existing) {
      existing.songs.push(song)
      if (track.createdAt > 0 && (existing.createdAt === 0 || track.createdAt < existing.createdAt)) existing.createdAt = track.createdAt
    } else {
      byKey.set(key, { artist, album, songs: [song], createdAt: track.createdAt })
    }
  }
  const albums = [...byKey.entries()].map(([key, entry]) => {
    const summary = toSubsonicAlbumSummary(key, entry.artist, entry.album, entry.songs, entry.createdAt)
    return withSongs
      ? { ...summary, song: entry.songs.toSorted((left, right) => (left.discNumber ?? 0) - (right.discNumber ?? 0) || (left.track ?? 0) - (right.track ?? 0) || left.title.localeCompare(right.title)) }
      : summary
  })
  return albums.sort((left, right) => left.name.localeCompare(right.name) || left.artist.localeCompare(right.artist))
}

export function buildSubsonicArtists(tracks: readonly MusicTrack[], withAlbums = false): SubsonicArtist[] {
  const albums = buildSubsonicAlbums(tracks, withAlbums)
  const byArtist = new Map<string, { name: string; albums: SubsonicAlbum[] }>()
  for (const album of albums) {
    const existing = byArtist.get(album.artist)
    if (existing) existing.albums.push(album)
    else byArtist.set(album.artist, { name: album.artist, albums: [album] })
  }
  return [...byArtist.entries()].map(([name, entry]) => {
    const cover = entry.albums.find((album) => album.coverArt)?.coverArt
    const artistAlbums = entry.albums.sort((left, right) => left.name.localeCompare(right.name))
    return {
      id: subsonicArtistKey(name),
      name,
      albumCount: artistAlbums.length,
      ...(cover ? { coverArt: cover } : {}),
      ...(withAlbums ? { album: artistAlbums.map((album) => ({ ...album, song: undefined })) } : {}),
    }
  }).sort((left, right) => left.name.localeCompare(right.name))
}

export function buildSubsonicIndexes(artists: readonly SubsonicArtist[]): SubsonicIndex[] {
  const buckets = new Map<string, SubsonicArtist[]>()
  for (const artist of artists) {
    const first = artist.name.trim().charAt(0).toLocaleUpperCase()
    const name = /^[A-Z]$/.test(first) ? first : '#'
    const list = buckets.get(name) ?? []
    list.push(artist)
    buckets.set(name, list)
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => (left === '#' ? 1 : right === '#' ? -1 : left.localeCompare(right)))
    .map(([name, list]) => ({ name, artist: list.sort((left, right) => left.name.localeCompare(right.name)) }))
}

export async function listSubsonicTracks(store: MusicStore): Promise<MusicTrack[]> {
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS_T} FROM music_track t
      WHERE t.user_id = ?1 AND t.deleted_at IS NULL AND t.r2_key IS NOT NULL
      ORDER BY t.album, t.disc_no, t.track_no, t.title, t.id
      LIMIT ?2`,
  ).bind(store.userId, MAX_SUBSONIC_TRACKS).all<TrackRow>()
  return results.map(toTrack)
}

export async function listSubsonicFavoriteTracks(store: MusicStore): Promise<MusicTrack[]> {
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS_T} FROM music_favorite f
       JOIN music_track t ON t.user_id = f.user_id AND t.id = f.track_id AND t.deleted_at IS NULL
      WHERE f.user_id = ?1 AND t.r2_key IS NOT NULL
      ORDER BY f.created_at DESC, t.id`,
  ).bind(store.userId).all<TrackRow>()
  return results.map(toTrack)
}

export function buildSubsonicStarred(favoriteTracks: readonly MusicTrack[]): {
  artist: SubsonicArtist[]
  album: SubsonicAlbum[]
  song: SubsonicSong[]
} {
  return {
    artist: buildSubsonicArtists(favoriteTracks),
    album: buildSubsonicAlbums(favoriteTracks),
    song: favoriteTracks.map(toSubsonicSong),
  }
}

export async function subsonicLyricsPayload(store: MusicStore, track: MusicTrack): Promise<Record<string, unknown>> {
  const lyric = await store.getLyric(track.id)
  if (!lyric || !lyric.lrc.trim()) {
    return { lyricsList: { structuredLyrics: [] } }
  }
  const parsed = parseLyrics(lyric.lrc)
  const lines = parsed.ok ? parsed.data.lines.filter((line) => line.fullText.trim()) : []
  if (lines.length === 0) return { lyricsList: { structuredLyrics: [] } }
  const synced = lines.some((line) => line.startTime >= 0)
  return {
    lyricsList: {
      structuredLyrics: [{
        displayArtist: musicArtistNames(track) || trackPrimaryArtist(track),
        displayTitle: track.title,
        lang: 'und',
        synced,
        line: lines.map((line) => ({
          ...(line.startTime >= 0 ? { start: Math.max(0, Math.round(line.startTime / 10)) } : {}),
          value: line.fullText,
        })),
      }],
    },
  }
}

export async function ownerPlaylists(store: MusicStore): Promise<MusicPlaylist[]> {
  const playlists = await store.listPlaylists()
  return playlists.filter((playlist) => playlist.role === 'owner' && playlist.ownerId === store.userId)
}

export interface StoredPlayQueue {
  currentTrackId: string | null
  positionMs: number
  entryIds: string[]
  changedAt: number
}

export async function getSubsonicPlayQueue(store: MusicStore): Promise<StoredPlayQueue | null> {
  const row = await store.db.prepare(
    `SELECT current_track_id, position_ms, entry_ids_json, changed_at
       FROM music_subsonic_play_queue WHERE user_id = ?1`,
  ).bind(store.userId).first<{ current_track_id: string | null; position_ms: number; entry_ids_json: string; changed_at: number }>()
  if (!row) return null
  let entryIds: string[] = []
  try {
    const parsed = JSON.parse(row.entry_ids_json) as unknown
    if (Array.isArray(parsed)) entryIds = parsed.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128).slice(0, MAX_QUEUE_ENTRIES)
  } catch {
    // A corrupt queue snapshot is an empty queue, not a failed request.
    entryIds = []
  }
  return {
    currentTrackId: row.current_track_id,
    positionMs: Math.max(0, row.position_ms),
    entryIds,
    changedAt: row.changed_at,
  }
}

export async function saveSubsonicPlayQueue(
  store: MusicStore,
  input: { currentTrackId: string | null; positionMs: number; entryIds: readonly string[] },
): Promise<StoredPlayQueue> {
  const entryIds = [...new Set(input.entryIds.filter((id) => id.length > 0 && id.length <= 128))].slice(0, MAX_QUEUE_ENTRIES)
  const changedAt = Date.now()
  await store.db.prepare(
    `INSERT INTO music_subsonic_play_queue (user_id, current_track_id, position_ms, entry_ids_json, changed_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(user_id) DO UPDATE SET
       current_track_id = excluded.current_track_id,
       position_ms = excluded.position_ms,
       entry_ids_json = excluded.entry_ids_json,
       changed_at = excluded.changed_at`,
  ).bind(store.userId, input.currentTrackId, Math.max(0, Math.trunc(input.positionMs)), JSON.stringify(entryIds), changedAt).run()
  return { currentTrackId: input.currentTrackId, positionMs: Math.max(0, Math.trunc(input.positionMs)), entryIds, changedAt }
}
