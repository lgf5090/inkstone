// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicSearchResult } from '../src/shared/music/api'
import type { MusicTrack } from '../src/shared/music/model'
import { musicApi } from '../src/client/features/music/api'
import { clearStreamProbeCache, runStreamProbe } from '../src/client/features/music/player/source-resolve'
import { findCrossSourceFallback } from '../src/client/features/music/player/cross-source-fallback'

function makeTrack(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id: `netease:${id}`, provider: 'netease', providerId: id, kind: 'song', title: 'Sunny Day',
    artists: [{ id: 'a1', name: 'Jay' }], album: 'Album', albumId: 'al1', coverUrl: '', coverKey: '',
    durationMs: 210_000, format: 'mp3', bitrate: 128_000, size: 4_000_000, sha256: '', r2Key: '',
    source: '', sourceQuality: 'exhigh', fee: 0, gainDb: 0, peak: 0, loudnessSource: '', description: '',
    createdAt: 1, updatedAt: 1, ...overrides,
  } as MusicTrack
}

describe('ENG-03 probe TTL cache and FG-05 cross-source fallback', () => {
  beforeEach(() => {
    clearStreamProbeCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('caches HEAD probe metadata per track+quality+url and reuses it on the second load', async () => {
    const probeSpy = vi.spyOn(musicApi, 'mediaProbe').mockResolvedValue(new Response(null, {
      status: 200,
      headers: { 'x-music-quality': 'lossless', 'x-music-gain': '-2.5', 'x-music-free-trial': '0' },
    }))
    const track = makeTrack('p1')
    const first = await runStreamProbe({ track, sourceUrl: '/api/music/media/stream/netease%3Ap1', graphWanted: false, isStale: () => false })
    const second = await runStreamProbe({ track, sourceUrl: '/api/music/media/stream/netease%3Ap1', graphWanted: false, isStale: () => false })
    if (!first || !second) throw new Error('expected stream probe result')
    expect(first.quality).toBe('lossless')
    expect(first.gainDb).toBe(-2.5)
    expect(second.quality).toBe('lossless')
    expect(probeSpy).toHaveBeenCalledTimes(1)

    // WebAudio redirect security checks bypass the TTL cache on every load.
    await runStreamProbe({ track, sourceUrl: '/api/music/media/stream/netease%3Ap1', graphWanted: true, isStale: () => false })
    expect(probeSpy).toHaveBeenCalledTimes(2)

    // Different quality key misses cache
    await runStreamProbe({ track: { ...track, sourceQuality: 'lossless' }, sourceUrl: '/api/music/media/stream/netease%3Ap1', graphWanted: false, isStale: () => false })
    expect(probeSpy).toHaveBeenCalledTimes(3)
  })

  it('finds highest-scored candidate from other sources, skipping Live traps and excluded ids', async () => {
    const origin = makeTrack('orig')
    const live = makeTrack('live', { id: 'qq:live', provider: 'qq', providerId: 'live', title: 'Sunny Day (Live)' })
    const weak = makeTrack('weak', { id: 'kugou:weak', provider: 'kugou', providerId: 'weak', title: 'Different Song', durationMs: 250_000 })
    const best = makeTrack('best', { id: 'kuwo:best', provider: 'kuwo', providerId: 'best', title: 'Sunny Day' })
    const searchSpy = vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'song', tracks: [live, best, weak], artists: [], albums: [], playlists: [], users: [], mvs: [], radios: [],
      total: 3, hasMore: false,
    } as MusicSearchResult)

    const found = await findCrossSourceFallback(origin, new Set())
    expect(found?.id).toBe('kuwo:best')
    expect(searchSpy).toHaveBeenCalledWith('song', expect.stringContaining('Sunny Day'), 1, 10, undefined, expect.not.arrayContaining(['netease']))

    const excluded = await findCrossSourceFallback(origin, new Set(['kuwo:best']))
    expect(excluded).toBeNull()
  })
})
