/**
 * Candidate scoring for matching a local song to an online lyric.
 *
 * The score mirrors RustMusic's ordering: title dominates, artists and album break ties, close
 * durations help, and live/DJ/instrumental variants lose points so a studio track stays first.
 */
import type { MusicTrack } from './model'

export interface LyricCandidate {
  provider: MusicTrack['provider']
  providerId: string
  title: string
  artists: string[]
  album: string
  durationMs: number
  score: number
}

export function normalizeLyricMatchText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

export function lyricMatchArtists(track: Pick<MusicTrack, 'artists'>): Set<string> {
  return new Set(track.artists.map((artist) => normalizeLyricMatchText(artist.name)).filter(Boolean))
}

const VARIANT_PENALTY = /\b(live|dj|remix|instrumental|karaoke|acoustic|\u4f34\u594f|\u7ffb\u5531|\u73b0\u573a|\u7eaf\u97f3\u4e50)\b/i

export function scoreLyricCandidate(
  track: Pick<MusicTrack, 'title' | 'artists' | 'album' | 'durationMs'>,
  candidate: Pick<MusicTrack, 'title' | 'artists' | 'album' | 'durationMs'>,
): number {
  const title = normalizeLyricMatchText(track.title)
  const candidateTitle = normalizeLyricMatchText(candidate.title)
  let score = 0
  if (title && candidateTitle === title) score += 60
  else if (title && candidateTitle && (candidateTitle.includes(title) || title.includes(candidateTitle))) score += 36

  const localArtists = lyricMatchArtists(track)
  const candidateArtists = lyricMatchArtists(candidate)
  if (localArtists.size > 0 && candidateArtists.size > 0) {
    const shared = [...localArtists].filter((artist) => candidateArtists.has(artist)).length
    if (shared === localArtists.size && localArtists.size === candidateArtists.size) score += 35
    else if (shared > 0) score += 22
  }

  const album = normalizeLyricMatchText(track.album)
  const candidateAlbum = normalizeLyricMatchText(candidate.album)
  if (album && candidateAlbum === album) score += 30
  else if (album && candidateAlbum && (candidateAlbum.includes(album) || album.includes(candidateAlbum))) score += 18
  else if (album && candidateAlbum) score += 6

  if (track.durationMs > 0 && candidate.durationMs > 0) {
    const delta = Math.abs(track.durationMs - candidate.durationMs)
    if (delta <= 2_000) score += 10
    else if (delta <= 5_000) score += 5
    else if (delta > 20_000) score -= 10
  }
  if (VARIANT_PENALTY.test(candidate.title) && !VARIANT_PENALTY.test(track.title)) score -= 25
  return score
}

export function rankLyricCandidates(
  track: Pick<MusicTrack, 'title' | 'artists' | 'album' | 'durationMs'>,
  candidates: readonly MusicTrack[],
): LyricCandidate[] {
  return candidates
    .filter((candidate) => candidate.providerId && candidate.kind === 'song')
    .map((candidate) => ({
      provider: candidate.provider,
      providerId: candidate.providerId,
      title: candidate.title,
      artists: candidate.artists.map((artist) => artist.name),
      album: candidate.album,
      durationMs: candidate.durationMs,
      score: scoreLyricCandidate(track, candidate),
    }))
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
}