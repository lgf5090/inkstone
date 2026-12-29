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
  const hashA = 'a'.repeat(64)
  const hashB = 'b'.repeat(64)

  it('groups exact content hashes even when titles differ and ignores malformed hashes', () => {
    const result = scanMusicLibrary([
      track('a', { sha256: hashA, title: 'Song (Remastered)' }),
      track('b', { sha256: hashA.toUpperCase(), title: 'Song' }),
      track('c', { sha256: 'not-a-real-hash', title: 'Other' }),
    ])
    expect(result.duplicates).toHaveLength(1)
    expect(result.duplicates[0]?.confidence).toBe('exact')
    expect(result.duplicates[0]?.tracks.map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('keeps online duplicate references and similar metadata in a separate suspected bucket', () => {
    const result = scanMusicLibrary([
      track('a', { source: 'netease', providerId: '42', r2Key: null, sha256: '' }),
      track('b', { source: 'netease', providerId: '42', r2Key: null, sha256: '' }),
      track('c', { source: 'netease', providerId: '43', r2Key: null, sha256: '', title: 'Same Song', durationMs: 180_000 }),
      track('d', { source: 'netease', providerId: '44', r2Key: null, sha256: '', title: 'same song', durationMs: 181_500 }),
      track('e', { source: 'netease', providerId: '45', r2Key: null, sha256: '', title: 'Different', durationMs: 180_000 }),
    ])
    expect(result.duplicates).toHaveLength(0)
    expect(result.suspected.map((group) => group.reason)).toEqual(['same_reference', 'similar_metadata'])
    expect(result.suspected[0]?.tracks.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(result.suspected[1]?.tracks.map((entry) => entry.id)).toEqual(['c', 'd'])
    expect(result.suspected.every((group) => group.confidence === 'suspected')).toBe(true)
  })

  it('reports missing assets, duration and rescan hints without treating remote references as missing', () => {
    const result = scanMusicLibrary([
      track('a', { r2Key: null }),
      track('b', { durationMs: 0, metadataScannedAt: 1, coverKey: 'cover-b' }),
      track('c', { source: 'webdav', r2Key: null, metadataScannedAt: 1 }),
      track('d', { sha256: hashB, metadataScannedAt: null, coverKey: '', coverUrl: '' }),
      track('e', { sha256: hashB, metadataScannedAt: 1, metadataScanError: 'parse_failed' }),
    ])
    expect(result.issues).toEqual([
      { trackId: 'a', title: 'Song a', reason: 'missing_audio' },
      { trackId: 'b', title: 'Song b', reason: 'missing_duration' },
      { trackId: 'd', title: 'Song d', reason: 'missing_cover' },
      { trackId: 'd', title: 'Song d', reason: 'unscanned_metadata' },
      { trackId: 'e', title: 'Song e', reason: 'missing_cover' },
      { trackId: 'e', title: 'Song e', reason: 'metadata_scan_failed' },
    ])
  })
})
