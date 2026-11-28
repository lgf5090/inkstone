// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicHistoryItem } from '../src/client/features/music/store/library'
import { recommendTracksFromHistory } from '../src/client/features/music/recommendations'

function track(id: string, updatedAt = 0): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'song', title: id,
    artists: [], album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 1_000,
    format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: '', createdAt: 0, updatedAt,
  }
}

function play(trackId: string, song: MusicTrack | null): MusicHistoryItem {
  return {
    id: `${trackId}-${Math.random()}`,
    trackId,
    playedAt: 0,
    durationPlayed: 1_000,
    completed: true,
    contextType: 'player',
    contextId: '',
    track: song,
  }
}

describe('local listening recommendations', () => {
  it('ranks repeated tracks and ignores deleted snapshots', () => {
    const result = recommendTracksFromHistory([
      play('a', track('a')),
      play('b', track('b')),
      play('a', track('a', 1)),
      play('missing', null),
    ])
    expect(result.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(result[0]?.updatedAt).toBe(1)
  })

  it('honors the shelf limit', () => {
    const history = ['a', 'b', 'c'].flatMap((id) => [play(id, track(id)), play(id, track(id))])
    expect(recommendTracksFromHistory(history, 2).map((entry) => entry.id)).toEqual(['a', 'b'])
  })
})
