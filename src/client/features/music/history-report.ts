import type { MusicTrack } from '@shared/music/model'
import type { MusicHistoryItem } from './store/library'

export type MusicHistoryReportRange = 'week' | 'month' | 'year' | 'all'

export interface MusicHistoryReport {
  plays: number
  durationMs: number
  uniqueTracks: number
  topTracks: Array<{ track: MusicTrack; count: number }>
  topArtists: Array<{ name: string; count: number }>
  hourly: number[]
}

export function buildMusicHistoryReport(
  history: readonly MusicHistoryItem[],
  range: MusicHistoryReportRange,
  now = new Date(),
): MusicHistoryReport {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  if (range === 'week') start.setDate(start.getDate() - 6)
  else if (range === 'month') start.setDate(1)
  else if (range === 'year') start.setMonth(0, 1)
  else start.setTime(0)
  const counts = new Map<string, { track: MusicTrack; count: number }>()
  const artists = new Map<string, number>()
  const hourly = Array.from({ length: 24 }, () => 0)
  let plays = 0
  let durationMs = 0
  for (const entry of history) {
    if (entry.playedAt < start.getTime() || !entry.track) continue
    plays += 1
    durationMs += Math.max(0, entry.durationPlayed)
    const hour = new Date(entry.playedAt).getHours()
    if (hour >= 0 && hour < 24) hourly[hour] = (hourly[hour] ?? 0) + 1
    for (const name of new Set(entry.track.artists.map((artist) => artist.name.trim()).filter(Boolean))) {
      artists.set(name, (artists.get(name) ?? 0) + 1)
    }
    const current = counts.get(entry.trackId)
    if (current) {
      current.count += 1
      if (entry.track.updatedAt >= current.track.updatedAt) current.track = entry.track
    } else {
      counts.set(entry.trackId, { track: entry.track, count: 1 })
    }
  }
  return {
    plays,
    durationMs,
    uniqueTracks: counts.size,
    topTracks: [...counts.values()]
      .sort((a, b) => b.count - a.count || b.track.updatedAt - a.track.updatedAt)
      .slice(0, 20),
    topArtists: [...artists.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 10),
    hourly,
  }
}
