// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicHistoryItem } from '../src/client/features/music/store/library'
import { buildMusicHistoryReport } from '../src/client/features/music/history-report'

function track(id: string, updatedAt = 0): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'song', title: id,
    artists: [], album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 1_000,
    format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: '', createdAt: 0, updatedAt,
  }
}

function play(id: string, song: MusicTrack | null, playedAt: number, durationPlayed = 1_000): MusicHistoryItem {
  return { id, trackId: song?.id ?? id, track: song, playedAt, durationPlayed, completed: true, contextType: 'player', contextId: '' }
}

const now = new Date(2026, 10, 28, 12)

describe('music history report', () => {
  it('keeps only the last seven local days and ranks repeated tracks', () => {
    const report = buildMusicHistoryReport([
      play('a1', track('a'), new Date(2026, 10, 22, 23, 59).getTime()),
      play('old', track('old'), new Date(2026, 10, 21, 23, 59).getTime()),
      play('a2', track('a', 2), new Date(2026, 10, 28, 8).getTime(), 2_000),
      play('b', track('b'), new Date(2026, 10, 27, 8).getTime()),
      play('gone', null, new Date(2026, 10, 28, 9).getTime()),
    ], 'week', now)
    expect(report).toMatchObject({ plays: 3, durationMs: 4_000, uniqueTracks: 2 })
    expect(report.topTracks.map((entry) => [entry.track.id, entry.count, entry.track.updatedAt])).toEqual([
      ['a', 2, 2],
      ['b', 1, 0],
    ])
  })

  it('uses the current calendar year and supports all-time totals', () => {
    const history = [
      play('this', track('this'), new Date(2026, 0, 1).getTime()),
      play('last', track('last'), new Date(2025, 11, 31, 23, 59).getTime()),
    ]
    expect(buildMusicHistoryReport(history, 'year', now)).toMatchObject({ plays: 1, uniqueTracks: 1 })
    expect(buildMusicHistoryReport(history, 'all', now)).toMatchObject({ plays: 2, uniqueTracks: 2 })
  })
})
