/**
 * Multi-source lyric candidate search shared by automatic and manual lyric matching.
 *
 * Provider failures on individual sources are isolated with `allSettled` so one unavailable source
 * never blocks matches from the remaining enabled lyric sources. Routes own provider construction,
 * persistence and HTTP error mapping; this module only aggregates, deduplicates and ranks candidates.
 */
import type { MusicTrack } from '@shared/music/model'
import { rankLyricCandidates, type LyricCandidate } from '@shared/music/lyric-match'
import {
  MUSIC_SOURCE_IDS,
  musicSourceCapabilities,
  musicSourceEnabled,
  type MusicSourceId,
} from './providers/capabilities'
import type { Env } from '../env'

export const LYRIC_SOURCE_SEARCH_LIMIT = 20

export function enabledLyricSearchSources(env: Env): MusicSourceId[] {
  return MUSIC_SOURCE_IDS.filter((source) => (
    musicSourceEnabled(env, source)
    && musicSourceCapabilities(source).search
    && musicSourceCapabilities(source).lyrics
  ))
}

export interface LyricSourceSearchOutcome {
  items: LyricCandidate[]
  searchedSources: MusicSourceId[]
  failedSources: MusicSourceId[]
}

export async function searchLyricCandidatesAcrossSources(options: {
  track: MusicTrack
  sources: readonly MusicSourceId[]
  keywords: string
  search: (source: MusicSourceId, keywords: string, limit: number) => Promise<readonly MusicTrack[]>
}): Promise<LyricSourceSearchOutcome> {
  const settled = await Promise.allSettled(
    options.sources.map((source) => options.search(source, options.keywords, LYRIC_SOURCE_SEARCH_LIMIT)),
  )
  const tracks: MusicTrack[] = []
  const seen = new Set<string>()
  const searchedSources: MusicSourceId[] = []
  const failedSources: MusicSourceId[] = []

  settled.forEach((result, index) => {
    const source = options.sources[index]!
    if (result.status === 'rejected') {
      failedSources.push(source)
      return
    }
    searchedSources.push(source)
    for (const track of result.value) {
      const key = `${track.provider}:${track.providerId}`
      if (seen.has(key)) continue
      seen.add(key)
      tracks.push(track)
    }
  })

  return {
    items: rankLyricCandidates(options.track, tracks),
    searchedSources,
    failedSources,
  }
}
