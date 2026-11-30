import type { MusicSmartPlaylistRules } from '@shared/music/model'
import type { MusicTrack } from '@shared/music/model'

export function evaluateSmartPlaylist(
  tracks: readonly MusicTrack[],
  rules: MusicSmartPlaylistRules,
  favoriteIds: ReadonlySet<string>,
): MusicTrack[] {
  const query = rules.query.trim().toLocaleLowerCase()
  const filtered = tracks.filter((track) => {
    if (rules.source !== 'all' && track.source !== rules.source) return false
    if (rules.favoritesOnly && !favoriteIds.has(track.id)) return false
    if (!query) return true
    const artists = track.artists.map((artist) => artist.name).join(' ')
    return `${track.title} ${artists} ${track.album}`.toLocaleLowerCase().includes(query)
  })
  return filtered.sort((a, b) => {
    if (rules.sort === 'title') return a.title.localeCompare(b.title)
    if (rules.sort === 'duration') return b.durationMs - a.durationMs || a.title.localeCompare(b.title)
    return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title)
  })
}
