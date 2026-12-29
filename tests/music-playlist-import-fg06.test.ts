// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { musicApi } from '../src/client/features/music/api'
import {
  PlaylistImportError,
  chosenTrackForItem,
  commitMatchedPlaylist,
  fetchQqPlaylistEntries,
  matchPlaylistTextEntries,
  parsePlaylistLinkSource,
  parsePlaylistText,
  parseQqPlaylistId,
  playlistMatchCsv,
  playlistMatchJson,
  playlistMatchStats,
  scoreCandidatesForEntry,
} from '../src/client/features/music/playlist-import'
import type { MusicTrack } from '../src/shared/music/model'
import { ApiError } from '../src/client/lib/api'

function track(id: string, title: string, artist: string, extra: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id, provider: 'qq', providerId: id, kind: 'song', title,
    artists: [{ id: 'a', name: artist }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 200_000, format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
    source: 'qq', sourceQuality: '', createdAt: 0, updatedAt: 0, ...extra,
  } as MusicTrack
}

const playlist = {
  id: 'pl-new', ownerId: 'u1', role: 'owner' as const, name: 'New', description: '', coverUrl: '', provider: 'local' as const,
  providerId: '', kind: 'manual' as const, folderId: null, sortOrder: 0, pinnedAt: null, shareSlug: null,
  trackCount: 0, createdAt: 0, updatedAt: 0,
}

afterEach(() => vi.restoreAllMocks())

describe('FG-06 playlist link and text parsing', () => {
  it('supports title-artist and artist-title order while preserving default shape', () => {
    expect(parsePlaylistText('Artist - Title')).toEqual({ entries: [{ title: 'Artist', artist: 'Title' }], truncated: false })
    expect(parsePlaylistText('Artist - Title', 200, 'artist-title')).toEqual({ entries: [{ title: 'Title', artist: 'Artist' }], truncated: false })
  })

  it('recognizes NetEase and QQ playlist links distinctly', () => {
    expect(parsePlaylistLinkSource('https://music.163.com/playlist?id=123456789')).toEqual({ provider: 'netease', id: '123456789' })
    expect(parsePlaylistLinkSource('https://y.qq.com/n/ryqq/playlist/7890123456')).toEqual({ provider: 'qq', id: '7890123456' })
    expect(parseQqPlaylistId('https://music.163.com/playlist?id=123456789')).toBeNull()
  })

  it('surfaces QQ upstream 4000 / privacy failures honestly without fabricating tracks', async () => {
    vi.spyOn(musicApi, 'playlist').mockRejectedValue(new Error('4000 privacy'))
    const error = await fetchQqPlaylistEntries('https://y.qq.com/n/ryqq/playlist/7890123456').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PlaylistImportError)
    expect((error as PlaylistImportError).reason).toBe('qq_unavailable')
    expect((error as Error).message).toContain('4000')
  })
})

describe('FG-06 multi-source match thresholds and commit', () => {
  it('classifies auto >=80 clean, pending 60-80 or tagged versions, missing <60', () => {
    const exact = track('q1', 'Hello', 'Artist')
    const low = track('q2', 'Hello', 'Other', { durationMs: 400_000 })
    const auto = scoreCandidatesForEntry({ title: 'Hello', artist: 'Artist' }, [exact])
    expect(auto.status).toBe('auto')
    expect(auto.score).toBeGreaterThanOrEqual(80)

    const live = track('q3', 'Hello (Live)', 'Artist')
    const tagged = scoreCandidatesForEntry({ title: 'Hello', artist: 'Artist' }, [live])
    expect(tagged.status).not.toBe('auto')
    expect(scoreCandidatesForEntry({ title: 'Hello', artist: 'Artist' }, [low]).status).toBe('missing')
  })

  it('searches multiple sources, commits only chosen tracks, rolls back on add failure, and exports CSV/JSON', async () => {
    const autoTrack = track('a1', 'Alpha', 'One')
    const pendingTrack = track('b1', 'Beta', 'Two')
    const searchSpy = vi.spyOn(musicApi, 'search')
      .mockResolvedValueOnce({ type: 'song', tracks: [autoTrack], albums: [], artists: [], playlists: [], users: [], mvs: [], radios: [], total: 1, hasMore: false })
      .mockResolvedValueOnce({ type: 'song', tracks: [], albums: [], artists: [], playlists: [], users: [], mvs: [], radios: [], total: 0, hasMore: false })
    const createSpy = vi.spyOn(musicApi, 'createPlaylist').mockResolvedValue(playlist)
    const addSpy = vi.spyOn(musicApi, 'addPlaylistItems').mockResolvedValue({ items: [autoTrack] })
    const deleteSpy = vi.spyOn(musicApi, 'deletePlaylist').mockResolvedValue(undefined as never)

    const items = await matchPlaylistTextEntries([
      { title: 'Alpha', artist: 'One' },
      { title: 'Beta', artist: 'Two' },
    ], ['netease', 'qq'])
    expect(searchSpy).toHaveBeenCalledTimes(2)
    const stats = playlistMatchStats(items)
    expect(stats.auto + stats.pending + stats.missing).toBe(2)
    expect(chosenTrackForItem(items[0]!, {})?.id).toBe('a1')

    // Nothing chosen -> throws empty before creating any playlist
    await expect(commitMatchedPlaylist('Empty', items.map((item) => ({ ...item, status: 'missing' as const })), {}))
      .rejects.toBeInstanceOf(PlaylistImportError)
    expect(createSpy).not.toHaveBeenCalled()

    const created = await commitMatchedPlaylist('Mix', items, { 0: autoTrack.id })
    expect(created.imported).toBe(1)
    expect(addSpy).toHaveBeenCalledWith('pl-new', [autoTrack])

    // Rollback path: deletePlaylist called when addPlaylistItems rejects
    addSpy.mockRejectedValueOnce(new Error('write failed'))
    await expect(commitMatchedPlaylist('Rollback', items, { 0: autoTrack.id })).rejects.toThrow('write failed')
    expect(deleteSpy).toHaveBeenCalledWith('pl-new')
    expect(pendingTrack.title).toBe('Beta')

    const csv = playlistMatchCsv(items, { 0: autoTrack.id })
    expect(csv.startsWith('index,query_title')).toBe(true)
    expect(csv).toContain('Alpha')
    const json = JSON.parse(playlistMatchJson(items, { 0: autoTrack.id })) as Array<{ index: number; status: string; matched: { title: string } | null }>
    expect(json).toHaveLength(2)
    expect(json[0]!.index).toBe(1)
  })

  it('retries rate-limited searches with backoff and adds tracks in batches of 100', async () => {
    const autoTrack = track('a1', 'Alpha', 'One')
    const empty = { type: 'song' as const, tracks: [], albums: [], artists: [], playlists: [], users: [], mvs: [], radios: [], total: 0, hasMore: false }
    const searchSpy = vi.spyOn(musicApi, 'search')
      .mockRejectedValueOnce(new ApiError(429, 'rate_limited', 'slow down', undefined, undefined, 1))
      .mockResolvedValueOnce({ ...empty, tracks: [autoTrack], total: 1 })
    const items = await matchPlaylistTextEntries([{ title: 'Alpha', artist: 'One' }])
    expect(searchSpy).toHaveBeenCalledTimes(2)
    expect(items[0]!.status).toBe('auto')

    const createSpy = vi.spyOn(musicApi, 'createPlaylist').mockResolvedValue(playlist)
    const addSpy = vi.spyOn(musicApi, 'addPlaylistItems').mockResolvedValue({ items: [autoTrack] })
    const many = Array.from({ length: 205 }, (_, index) => ({
      index,
      query: { title: `Song ${index}`, artist: 'Artist' },
      status: 'auto' as const,
      best: track(`t${index}`, `Song ${index}`, 'Artist'),
      score: 100,
      candidates: [],
    }))
    const created = await commitMatchedPlaylist('Many', many, {})
    expect(created.imported).toBe(205)
    expect(addSpy).toHaveBeenCalledTimes(3)
    expect(addSpy.mock.calls.map((call) => call[1].length)).toEqual([100, 100, 5])
    expect(createSpy).toHaveBeenCalledTimes(1)
  })

  it('marks parse truncation only when more valid entries remain', () => {
    const parsed = parsePlaylistText('a - b\nc - d', 1)
    expect(parsed.truncated).toBe(true)
    expect(parsePlaylistText('a - b\n# ignored', 1).truncated).toBe(false)
  })
})
