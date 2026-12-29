/**
 * Album track ordering and disc grouping from the structured metadata tags.
 *
 * Provider catalogues answer in their own order; a local or imported release with disc/track tags
 * uses disc number first and track number second, while tracks without tags keep their relative order.
 */
import type { MusicTrack } from '@shared/music/model'

export interface AlbumDiscGroup {
  disc: number
  tracks: MusicTrack[]
}

export function orderAlbumTracks(tracks: readonly MusicTrack[]): MusicTrack[] {
  return tracks
    .map((track, index) => ({ track, index }))
    .sort((left, right) => {
      const leftDisc = left.track.discNo ?? 1
      const rightDisc = right.track.discNo ?? 1
      if (leftDisc !== rightDisc) return leftDisc - rightDisc
      const leftTrack = left.track.trackNo ?? Number.MAX_SAFE_INTEGER
      const rightTrack = right.track.trackNo ?? Number.MAX_SAFE_INTEGER
      if (leftTrack !== rightTrack) return leftTrack - rightTrack
      return left.index - right.index
    })
    .map((entry) => entry.track)
}

/** Returns empty when no track carries disc/track tags, so callers keep the provider's flat list. */
export function groupAlbumTracksByDisc(tracks: readonly MusicTrack[]): AlbumDiscGroup[] {
  if (!tracks.some((track) => track.discNo != null || track.trackNo != null)) return []
  const groups = new Map<number, MusicTrack[]>()
  for (const track of orderAlbumTracks(tracks)) {
    const disc = track.discNo ?? 1
    const bucket = groups.get(disc)
    if (bucket) bucket.push(track)
    else groups.set(disc, [track])
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left - right)
    .map(([disc, list]) => ({ disc, tracks: list }))
}
