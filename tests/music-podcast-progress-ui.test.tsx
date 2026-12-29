// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { PodcastPage } from '../src/client/features/music/pages/PodcastPage'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { emptyQueue } from '../src/client/features/music/player/queue'

const episode: MusicTrack = {
  id: 'episode-row', provider: 'netease', providerId: 'episode-1', kind: 'podcast', programId: 'show-1', title: 'Episode One',
  artists: [{ id: 'show', name: 'Show Host' }], album: 'Show', albumId: 'show-1', coverUrl: '', coverKey: '',
  durationMs: 60_000, format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
  source: 'netease', sourceQuality: '', createdAt: 0, updatedAt: 0,
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
  vi.useFakeTimers()
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0 })
  vi.spyOn(useMusicLibrary.getState(), 'touchRecent').mockResolvedValue(undefined)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('podcast cloud progress', () => {
  it('resumes a saved position and writes progress while playing', async () => {
    vi.spyOn(musicApi, 'radio').mockResolvedValue({
      radio: { id: 'show-1', name: 'Show', coverUrl: '', description: '', programCount: 1, subscriberCount: 0 },
      programs: [episode], total: 1, hasMore: false,
    })
    vi.spyOn(musicApi, 'subscriptions').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'podcastWatch').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'podcastLater').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'podcastProgress').mockResolvedValue({ progress: { programId: 'show-1', positionMs: 30_000, durationMs: 60_000, listened: false, updatedAt: 1 } })
    const save = vi.spyOn(musicApi, 'savePodcastProgress').mockResolvedValue({ progress: { programId: 'show-1', positionMs: 30_000, durationMs: 60_000, listened: false, updatedAt: 2 } })
    const playTrack = vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockImplementation(async (track, options) => {
      useMusicPlayer.setState({ queue: { tracks: [track], index: 0, mode: 'order', original: null }, status: 'playing', positionMs: options?.startAtMs ?? 0, durationMs: track.durationMs })
      return true
    })
    const seek = vi.spyOn(useMusicPlayer.getState(), 'seek').mockImplementation((positionMs) => {
      useMusicPlayer.setState({ positionMs })
    })

    await act(async () => {
      rendered = renderElement(createElement(PodcastPage, { page: { kind: 'podcastDetail', id: 'show-1' } }))
      await Promise.resolve()
    })
    const row = rendered!.container.querySelector<HTMLButtonElement>('.music-row__main')!
    await act(async () => { row.click() })
    expect(playTrack).toHaveBeenCalledWith(expect.objectContaining({ id: 'episode-row' }), expect.objectContaining({ queue: [episode] }))
    expect(seek).not.toHaveBeenCalled()
    expect(useMusicPlayer.getState().positionMs).toBe(0)

    await act(async () => {
      useMusicPlayer.setState({ positionMs: 30_000 })
      useMusicPlayer.setState({ positionMs: 30_500 })
      useMusicPlayer.setState({ status: 'paused' })
    })
    expect(save).toHaveBeenLastCalledWith('show-1', 30_500, 60_000, expect.objectContaining({ id: 'episode-row' }))
  })
})
