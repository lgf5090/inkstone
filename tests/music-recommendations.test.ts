// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MusicArtist, MusicPlaylist, MusicTrack } from '../src/shared/music/model'
import type { MusicHistoryItem } from '../src/client/features/music/store/library'
import {
  recommendTracksFromHistory,
  similarArtists,
  similarPlaylists,
  similarTracks,
} from '../src/client/features/music/recommendations'

function track(id: string, patch: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'song', title: id,
    artists: [], album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 1_000,
    format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: '', createdAt: 0, updatedAt: 0,
    ...patch,
  }
}

function play(trackId: string, song: MusicTrack | null, contextId = ''): MusicHistoryItem {
  return {
    id: `${trackId}-${contextId}-${Math.random()}`,
    trackId,
    playedAt: 0,
    durationPlayed: 1_000,
    completed: true,
    contextType: 'playlist',
    contextId,
    track: song,
  }
}

function playlist(id: string, updatedAt = 0): MusicPlaylist {
  return {
    id, ownerId: 'owner', role: 'owner', name: id, description: '', coverUrl: '',
    provider: 'local', providerId: '', kind: 'manual', folderId: null, sortOrder: 0,
    pinnedAt: null, shareSlug: null, trackCount: 1, createdAt: 0, updatedAt,
  }
}

const alpha: MusicArtist = { id: 'artist-a', name: 'Alpha' }
const beta: MusicArtist = { id: 'artist-b', name: 'Beta' }

describe('local listening recommendations', () => {
  it('ranks repeated tracks and ignores deleted snapshots', () => {
    const result = recommendTracksFromHistory([
      play('a', track('a')),
      play('b', track('b')),
      play('a', track('a', { updatedAt: 1 })),
      play('missing', null),
    ])
    expect(result.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(result[0]?.updatedAt).toBe(1)
  })

  it('breaks equal play counts by listening time rather than metadata edits', () => {
    const result = recommendTracksFromHistory([
      { ...play('edited', track('edited', { updatedAt: 9_999 })), playedAt: 10 },
      { ...play('recent', track('recent', { updatedAt: 1 })), playedAt: 20 },
    ])
    expect(result.map((entry) => entry.id)).toEqual(['recent', 'edited'])
  })

  it('honors the shelf limit', () => {
    const history = ['a', 'b', 'c'].flatMap((id) => [play(id, track(id)), play(id, track(id))])
    expect(recommendTracksFromHistory(history, 2).map((entry) => entry.id)).toEqual(['a', 'b'])
  })
})

describe('similarTracks', () => {
  it('scores artist, album, title and history matches in that order', () => {
    const seed = track('seed', {
      title: 'Hello World', artists: [alpha], album: 'One', albumId: 'album-one',
    })
    const result = similarTracks(seed, [
      track('history', { title: 'Unknown' }),
      track('title', { title: 'Hello World' }),
      track('album', { title: 'Unknown', album: 'One', albumId: 'album-one' }),
      track('artist', { title: 'Unknown', artists: [alpha] }),
    ], 10, [play('seed', seed, 'mix'), play('history', track('history'), 'mix')])

    expect(result.map((entry) => entry.item.id)).toEqual(['artist', 'album', 'history', 'title'])
    expect(result.map((entry) => entry.reason)).toEqual([
      'music.similar.reason.artist',
      'music.similar.reason.album',
      'music.similar.reason.history',
      'music.similar.reason.title',
    ])
  })

  it('deduplicates candidates, excludes the seed and honors the limit', () => {
    const seed = track('seed', { artists: [alpha] })
    const candidate = track('candidate', { artists: [alpha] })
    expect(similarTracks(seed, [seed, candidate, candidate], 1).map((entry) => entry.item.id)).toEqual(['candidate'])
  })

  it('returns no results without a local signal', () => {
    expect(similarTracks(track('seed'), [track('other')])).toEqual([])
    expect(similarTracks(track('seed'), [], 10)).toEqual([])
  })

  it('does not call unrelated listening history a shared context', () => {
    const seed = track('seed')
    const other = track('other')
    expect(similarTracks(seed, [other], 10, [
      play('seed', seed, 'morning'),
      play('other', other, 'evening'),
    ])).toEqual([])
  })
})

describe('similarArtists', () => {
  it('uses local co-occurrence and deduplicates ids with normalized names', () => {
    const seed = track('seed', { artists: [alpha] })
    const result = similarArtists(alpha, [
      seed,
      track('duet', { artists: [alpha, beta] }),
      { id: '', name: '  BETA  ', coverUrl: '', albumCount: 0, followCount: 0 },
    ], 10)

    expect(result).toHaveLength(1)
    expect(result[0]?.item.id).toBe('artist-b')
    expect(result[0]?.reason).toBe('music.similar.reason.shared_track')
  })

  it('excludes the seed artist and returns an empty array without co-occurrence', () => {
    expect(similarArtists(alpha, [alpha, beta], 10)).toEqual([])
  })
})

describe('similarPlaylists', () => {
  it('ranks shared tracks above shared artists and reports the reason', () => {
    const sharedTrack = track('shared')
    const sharedArtist = track('other', { artists: [alpha] })
    const trackPlaylist = playlist('tracks')
    const artistPlaylist = playlist('artists')
    const result = similarPlaylists(['shared'], ['artist-a'], [artistPlaylist, trackPlaylist, trackPlaylist], {
      tracks: [sharedTrack],
      artists: [sharedArtist, track('other-2', { artists: [alpha] })],
    }, 10)

    expect(result.map((entry) => entry.item.id)).toEqual(['tracks', 'artists'])
    expect(result.map((entry) => entry.reason)).toEqual([
      'music.similar.reason.shared_tracks',
      'music.similar.reason.shared_artists',
    ])
  })

  it('returns an empty array when no loaded playlist overlaps', () => {
    expect(similarPlaylists(['shared'], [], [playlist('one')], { one: [track('other')] })).toEqual([])
    expect(similarPlaylists([], [], [], {})).toEqual([])
  })
})
