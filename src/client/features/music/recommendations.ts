import type { MusicTrack } from '@shared/music/model'
import type { MusicHistoryItem } from './store/library'

export function recommendTracksFromHistory(history: readonly MusicHistoryItem[], limit = 20): MusicTrack[] {
  const counts = new Map<string, { track: MusicTrack; count: number }>()
  for (const entry of history) {
    if (!entry.track) continue
    const current = counts.get(entry.trackId)
    if (current) {
      current.count += 1
      if (entry.track.updatedAt >= current.track.updatedAt) current.track = entry.track
    } else {
      counts.set(entry.trackId, { track: entry.track, count: 1 })
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || b.track.updatedAt - a.track.updatedAt)
    .slice(0, limit)
    .map((entry) => entry.track)
}
