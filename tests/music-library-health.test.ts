// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { scanMusicLibrary } from '../src/client/features/music/library-health'

function track(id: string, patch: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: `Song ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }],
    album: 'Album',
    albumId: 'album',
    coverUrl: '',
    coverKey: '',
    durationMs: 60_000,
    format: 'mp3',
    bitrate: null,
    size: 1_000,
    sha256: '',
    r2Key: `music/mp3/user/${id}.mp3`,
    source: 'upload',
    sourceQuality: '',
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

describe('music library health scan', () => {
  it('groups exact hashes and complete file metadata without merging online rows', () => {
    const result = scanMusicLibrary([
      track('a', { sha256: 'same-hash' }),
      track('b', { sha256: 'same-hash' }),
      track('c', { title: 'Same song' }),
      track('d', { title: 'Same song' }),
      track('e', { source: 'netease', r2Key: null, sha256: '' }),
    ])
    expect(result.duplicates).toHaveLength(2)
    expect(result.duplicates[0]?.tracks.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(result.duplicates[1]?.tracks.map((entry) => entry.id)).toEqual(['c', 'd'])
  })

  it('reports missing local audio and duration without treating remote references as missing', () => {
    const result = scanMusicLibrary([
      track('a', { r2Key: null }),
      track('b', { durationMs: 0 }),
      track('c', { source: 'webdav', r2Key: null }),
    ])
    expect(result.issues).toEqual([
      { trackId: 'a', title: 'Song a', reason: 'missing_audio' },
      { trackId: 'b', title: 'Song b', reason: 'missing_duration' },
    ])
  })
})
