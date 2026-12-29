// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { musicApi } from '../src/client/features/music/api'
import { importPlaylistText, parseNeteasePlaylistId, parsePlaylistText } from '../src/client/features/music/playlist-import'
import type { MusicTrack } from '../src/shared/music/model'

afterEach(() => vi.restoreAllMocks())

describe('playlist text import', () => {
  it('parses numbered lines and common title-artist separators', () => {
    expect(parsePlaylistText('1. First - Artist\n2、Second — Another\n# comment\nThird')).toEqual({
      entries: [
        { title: 'First', artist: 'Artist' },
        { title: 'Second', artist: 'Another' },
        { title: 'Third', artist: '' },
      ],
      truncated: false,
    })
    expect(parsePlaylistText('a - b\nc - d', 1)).toEqual({
      entries: [{ title: 'a', artist: 'b' }],
      truncated: true,
    })
  })

  it('imports only exact title and artist matches and reports skipped rows', async () => {
    const playlist = {
      id: 'playlist-1', ownerId: 'u1', role: 'owner' as const, name: 'Text', description: '', coverUrl: '', provider: 'local' as const,
      providerId: '', kind: 'manual' as const, folderId: null, sortOrder: 0, pinnedAt: null, shareSlug: null,
      trackCount: 1, createdAt: 0, updatedAt: 0,
    }
    const matched: MusicTrack = {
      id: 'track-1', provider: 'netease', providerId: '1', kind: 'song', title: 'First',
      artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
      durationMs: 1_000, format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
      source: 'netease', sourceQuality: '', createdAt: 0, updatedAt: 0,
    }
    vi.spyOn(musicApi, 'createPlaylist').mockResolvedValue(playlist)
    vi.spyOn(musicApi, 'addPlaylistItems').mockResolvedValue({ items: [matched] })
    vi.spyOn(musicApi, 'search').mockResolvedValue({ type: 'song', tracks: [matched], albums: [], artists: [], playlists: [], users: [], mvs: [], radios: [], total: 1, hasMore: false })
    const result = await importPlaylistText('First - Artist\nMissing - Nobody', 'Text')
    expect(result).toMatchObject({ imported: 1, skipped: 1 })
    expect(result.skippedDetails).toEqual([
      { index: 1, query: { title: 'Missing', artist: 'Nobody' }, reason: 'not_found' },
    ])
    expect(musicApi.addPlaylistItems).toHaveBeenCalledWith('playlist-1', [matched])
  })
})

describe('Netease playlist links', () => {
  it('accepts a bare provider id', () => {
    expect(parseNeteasePlaylistId('6845417475')).toBe('6845417475')
  })

  it('reads the id from the usual share links', () => {
    expect(parseNeteasePlaylistId('https://music.163.com/playlist?id=6845417475')).toBe('6845417475')
    expect(parseNeteasePlaylistId('https://music.163.com/#/playlist?id=6845417475&userid=1')).toBe('6845417475')
    expect(parseNeteasePlaylistId('https://y.music.163.com/m/playlist/6845417475')).toBe('6845417475')
  })

  it('refuses text without a provider id', () => {
    expect(parseNeteasePlaylistId('https://music.163.com/')).toBeNull()
    expect(parseNeteasePlaylistId('12')).toBeNull()
    expect(parseNeteasePlaylistId('playlist?id=abc')).toBeNull()
  })
})
