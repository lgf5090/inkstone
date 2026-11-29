import type { MusicArtistSummary } from '@shared/music/api'
import type { MusicArtist, MusicPlaylist, MusicTrack } from '@shared/music/model'
import type { MusicHistoryItem } from './store/library'

export type SimilarReason =
  | 'music.similar.reason.artist'
  | 'music.similar.reason.album'
  | 'music.similar.reason.title'
  | 'music.similar.reason.history'
  | 'music.similar.reason.shared_tracks'
  | 'music.similar.reason.shared_artists'
  | 'music.similar.reason.shared_track'

export interface SimilarResult<T> {
  item: T
  reason: SimilarReason
}

const ARTIST_WEIGHT = 6
const ALBUM_WEIGHT = 4
const HISTORY_WEIGHT = 3
const TITLE_WEIGHT = 1
const SHARED_TRACK_WEIGHT = 5
const SHARED_ARTIST_WEIGHT = 2

export function recommendTracksFromHistory(history: readonly MusicHistoryItem[], limit = 20): MusicTrack[] {
  const counts = new Map<string, { track: MusicTrack; count: number; lastPlayedAt: number }>()
  for (const entry of history) {
    if (!entry.track) continue
    const current = counts.get(entry.trackId)
    if (current) {
      current.count += 1
      current.lastPlayedAt = Math.max(current.lastPlayedAt, entry.playedAt)
      if (entry.track.updatedAt >= current.track.updatedAt) current.track = entry.track
    } else {
      counts.set(entry.trackId, { track: entry.track, count: 1, lastPlayedAt: entry.playedAt })
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || b.lastPlayedAt - a.lastPlayedAt)
    .slice(0, limit)
    .map((entry) => entry.track)
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

function artistKey(artist: MusicArtist): string {
  return artist.id ? `id:${artist.id}` : `name:${normalize(artist.name)}`
}

function sameArtist(left: MusicArtist, right: MusicArtist): boolean {
  if (left.id && right.id) return left.id === right.id
  return normalize(left.name) === normalize(right.name)
}

function hasArtist(track: MusicTrack, artist: MusicArtist): boolean {
  return track.artists.some((candidate) => sameArtist(candidate, artist))
}

function titleWords(value: string): Set<string> {
  return new Set(value.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}

function sharedWords(left: string, right: string): number {
  const rightWords = titleWords(right)
  let count = 0
  for (const word of titleWords(left)) {
    if (rightWords.has(word)) count += 1
  }
  return count
}

function sameAlbum(left: MusicTrack, right: MusicTrack): boolean {
  if (left.albumId && right.albumId) return left.albumId === right.albumId
  return Boolean(left.album && right.album && normalize(left.album) === normalize(right.album))
}

function boundedLimit(limit: number): number {
  return Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
}

function heardTogether(seedId: string, candidateId: string, history: readonly MusicHistoryItem[]): boolean {
  const seedContexts = new Set<string>()
  const candidateContexts = new Set<string>()
  for (const entry of history) {
    if (!entry.contextId) continue
    if (entry.trackId === seedId) seedContexts.add(`${entry.contextType}:${entry.contextId}`)
    if (entry.trackId === candidateId) candidateContexts.add(`${entry.contextType}:${entry.contextId}`)
  }
  for (const context of seedContexts) {
    if (candidateContexts.has(context)) return true
  }
  return false
}

/** Local, explainable track similarity. History is optional so shelves can use metadata alone. */
export function similarTracks(
  seed: MusicTrack,
  candidates: readonly MusicTrack[],
  limit = 20,
  history: readonly MusicHistoryItem[] = [],
): SimilarResult<MusicTrack>[] {
  const max = boundedLimit(limit)
  if (max === 0) return []
  const seen = new Set<string>([seed.id])
  const ranked: Array<SimilarResult<MusicTrack> & { score: number }> = []

  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue
    seen.add(candidate.id)
    const artistMatches = candidate.artists.filter((artist) => hasArtist(seed, artist)).length
    const albumMatches = sameAlbum(seed, candidate) ? 1 : 0
    const titleMatches = sharedWords(seed.title, candidate.title)
    const historyMatches = heardTogether(seed.id, candidate.id, history) ? 1 : 0
    const score = artistMatches * ARTIST_WEIGHT
      + albumMatches * ALBUM_WEIGHT
      + historyMatches * HISTORY_WEIGHT
      + titleMatches * TITLE_WEIGHT
    if (score === 0) continue

    const reason: SimilarReason = artistMatches > 0
      ? 'music.similar.reason.artist'
      : albumMatches > 0
        ? 'music.similar.reason.album'
        : historyMatches > 0
          ? 'music.similar.reason.history'
          : 'music.similar.reason.title'
    ranked.push({ item: candidate, reason, score })
  }

  return ranked
    .sort((left, right) => right.score - left.score
      || right.item.updatedAt - left.item.updatedAt
      || left.item.id.localeCompare(right.item.id))
    .slice(0, max)
    .map(({ item, reason }) => ({ item, reason }))
}

export type SimilarArtistCandidate = MusicArtistSummary | MusicArtist | MusicTrack

function isTrack(candidate: SimilarArtistCandidate): candidate is MusicTrack {
  return 'artists' in candidate
}

function isSummary(candidate: SimilarArtistCandidate): candidate is MusicArtistSummary {
  return 'albumCount' in candidate && 'followCount' in candidate
}

function sameArtistIdentity(left: MusicArtist, right: MusicArtist): boolean {
  return sameArtist(left, right)
}

/**
 * Artists are recommended only when local tracks place them beside the seed artist. Accepting track
 * candidates keeps this useful before a provider artist-search request exists.
 */
export function similarArtists(
  seedArtist: MusicArtist,
  candidates: readonly SimilarArtistCandidate[],
  limit = 12,
  history: readonly MusicHistoryItem[] = [],
): SimilarResult<MusicArtistSummary>[] {
  const max = boundedLimit(limit)
  if (max === 0) return []
  const ranked = new Map<string, {
    item: MusicArtistSummary
    score: number
    sharedTrack: boolean
    sharedHistory: boolean
  }>()

  const add = (artist: MusicArtist, score: number, sharedTrack: boolean, sharedHistory: boolean, summary?: MusicArtistSummary): void => {
    if (sameArtistIdentity(artist, seedArtist)) return
    const key = artistKey(artist)
    const existing = [...ranked.entries()].find(([, entry]) => sameArtistIdentity(entry.item, artist))
    if (existing) {
      const current = existing[1]
      current.score += score
      current.sharedTrack ||= sharedTrack
      current.sharedHistory ||= sharedHistory
      if (summary && current.item.coverUrl === '') {
        current.item = { ...summary, ...current.item, coverUrl: current.item.coverUrl || summary.coverUrl }
      }
      return
    }
    ranked.set(key, {
      item: summary ?? { id: artist.id, name: artist.name, coverUrl: '', albumCount: 0, followCount: 0 },
      score,
      sharedTrack,
      sharedHistory,
    })
  }

  for (const candidate of candidates) {
    if (isTrack(candidate)) {
      for (const artist of candidate.artists) {
        if (hasArtist(candidate, seedArtist)) add(artist, ARTIST_WEIGHT, true, false)
      }
    } else {
      add(candidate, 0, false, false, isSummary(candidate) ? candidate : undefined)
    }
  }

  for (const entry of history) {
    const track = entry.track
    if (!track || !hasArtist(track, seedArtist)) continue
    for (const artist of track.artists) add(artist, HISTORY_WEIGHT, true, true)
  }

  return [...ranked.values()]
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score
      || left.item.name.localeCompare(right.item.name)
      || left.item.id.localeCompare(right.item.id))
    .slice(0, max)
    .map(({ item, sharedTrack, sharedHistory }) => ({
      item,
      reason: sharedTrack
        ? 'music.similar.reason.shared_track'
        : sharedHistory
          ? 'music.similar.reason.history'
          : 'music.similar.reason.artist',
    }))
}

/** Local playlists ranked by overlap with the tracks and artists in the current playlist. */
export function similarPlaylists(
  seedTrackIds: readonly string[],
  seedArtistIds: readonly string[],
  playlists: readonly MusicPlaylist[],
  itemsByPlaylist: Readonly<Record<string, readonly MusicTrack[]>>,
  limit = 12,
): SimilarResult<MusicPlaylist>[] {
  const max = boundedLimit(limit)
  if (max === 0) return []
  const trackIds = new Set(seedTrackIds)
  const artistIds = new Set(seedArtistIds)
  const seen = new Set<string>()
  const ranked: Array<SimilarResult<MusicPlaylist> & { score: number; tracks: number; artists: number }> = []

  for (const playlist of playlists) {
    if (seen.has(playlist.id)) continue
    seen.add(playlist.id)
    const items = itemsByPlaylist[playlist.id] ?? []
    let tracks = 0
    const artists = new Set<string>()
    for (const track of items) {
      if (trackIds.has(track.id)) tracks += 1
      for (const artist of track.artists) {
        if (artistIds.has(artist.id)) artists.add(artistKey(artist))
      }
    }
    const score = tracks * SHARED_TRACK_WEIGHT + artists.size * SHARED_ARTIST_WEIGHT
    if (score === 0) continue
    ranked.push({
      item: playlist,
      score,
      tracks,
      artists: artists.size,
      reason: tracks > 0 ? 'music.similar.reason.shared_tracks' : 'music.similar.reason.shared_artists',
    })
  }

  return ranked
    .sort((left, right) => right.score - left.score
      || right.tracks - left.tracks
      || right.item.updatedAt - left.item.updatedAt
      || left.item.id.localeCompare(right.item.id))
    .slice(0, max)
    .map(({ item, reason }) => ({ item, reason }))
}
