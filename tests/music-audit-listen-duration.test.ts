// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicScrobbleEventInput } from '../src/shared/music/scrobble'
import type { MusicHistoryInput } from '../src/client/features/music/store/library'
import { createListenTracker } from '../src/client/features/music/player/listen-tracker'
import { MusicScrobbleTracker } from '../src/client/features/music/player/scrobble'
import type { MusicPlaybackStatus } from '../src/client/features/music/player/types'
import type { MusicQueue } from '../src/client/features/music/player/queue'

const song: MusicTrack = {
  id: 'track-song', provider: 'netease', providerId: '100', kind: 'song', title: 'Song',
  artists: [{ id: 'artist-1', name: 'Artist' }], album: 'Album', albumId: 'al-1', coverUrl: '', coverKey: '',
  durationMs: 180_000, format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
  source: 'netease', sourceQuality: '', createdAt: 0, updatedAt: 0,
}

const podcast: MusicTrack = {
  ...song, id: 'pod-1', kind: 'podcast', title: 'Long podcast episode', durationMs: 3_600_000,
}

function harness(track: MusicTrack, status: MusicPlaybackStatus = 'playing') {
  const queue: MusicQueue = { tracks: [track], index: 0, mode: 'order', original: null }
  const state: { queue: MusicQueue; durationMs: number; positionMs: number; status: MusicPlaybackStatus } = {
    queue, durationMs: track.durationMs, positionMs: 0, status,
  }
  const recordHistory = vi.fn(async (_input: MusicHistoryInput) => undefined)
  const postEvent = vi.fn(async (_input: MusicScrobbleEventInput) => undefined)
  const tracker = createListenTracker({ state: () => state, postEvent, recordHistory })
  return { tracker, state, recordHistory, postEvent }
}

function tickPair(h: ReturnType<typeof harness>, positionMs: number): void {
  h.state.positionMs = positionMs
  h.tracker.advance(positionMs)
  h.tracker.scrobble.updatePosition(h.state.queue.tracks[h.state.queue.index]!.id, positionMs)
}

describe('P1-15 real listening accumulation', () => {
  it('does not count a resume at 120s plus 3s playback toward history or scrobble', () => {
    const h = harness(song)
    h.tracker.startTrack(song, 120_000)
    h.tracker.scrobble.begin(song)
    for (let position = 120_250; position <= 123_000; position += 250) tickPair(h, position)

    h.tracker.finish(false)
    h.tracker.scrobble.finish(false)
    expect(h.recordHistory).not.toHaveBeenCalled()
    expect(h.postEvent.mock.calls.filter((call) => call[0]?.kind === 'scrobble')).toHaveLength(0)
  })

  it('records actual accumulated milliseconds rather than maximum position after 30s+ listening', () => {
    const h = harness(song)
    h.tracker.startTrack(song, 120_000)
    h.tracker.scrobble.begin(song)
    for (let position = 120_500; position <= 153_000; position += 500) tickPair(h, position)

    h.tracker.finish(false)
    h.tracker.scrobble.finish(false)
    expect(h.recordHistory).toHaveBeenCalledTimes(1)
    expect(h.recordHistory.mock.calls[0]?.[0].durationPlayed).toBe(33_000)
    expect(h.postEvent.mock.calls.filter((call) => call[0]?.kind === 'scrobble')).toHaveLength(1)
  })

  it('excludes a seek jump from 5s to 120s and paused position jumps from listening totals', () => {
    const seeked = harness(song)
    seeked.tracker.startTrack(song, 5_000)
    seeked.tracker.advance(5_250)
    seeked.tracker.advance(5_500)
    seeked.tracker.advance(120_000)
    for (let position = 120_250; position <= 121_000; position += 250) seeked.tracker.advance(position)
    seeked.tracker.finish(false)
    expect(seeked.recordHistory).not.toHaveBeenCalled()

    const paused = harness(song)
    paused.tracker.startTrack(song, 0)
    for (let position = 500; position <= 5_000; position += 500) paused.tracker.advance(position)
    paused.state.status = 'paused'
    paused.tracker.advance(5_000)
    paused.tracker.advance(45_000)
    paused.state.status = 'playing'
    for (let position = 45_500; position <= 73_000; position += 500) paused.tracker.advance(position)
    paused.tracker.finish(false)
    expect(paused.recordHistory).toHaveBeenCalledTimes(1)
    expect(paused.recordHistory.mock.calls[0]?.[0].durationPlayed).toBe(33_000)
  })

  it('does not scrobble a 35s seek followed by 1s of playback, but scrobbles after 30s of ticks', () => {
    const postEvent = vi.fn(async (_input: MusicScrobbleEventInput) => undefined)
    const scrobbler = new MusicScrobbleTracker({
      durationMs: () => song.durationMs,
      currentTrack: () => song,
      postEvent,
    })
    scrobbler.begin(song)
    scrobbler.updatePosition(song.id, 35_000)
    for (let position = 35_250; position <= 36_000; position += 250) scrobbler.updatePosition(song.id, position)
    scrobbler.finish(false)
    expect(postEvent.mock.calls.filter((call) => call[0]?.kind === 'scrobble')).toHaveLength(0)

    scrobbler.begin(song)
    for (let position = 500; position <= 30_000; position += 500) scrobbler.updatePosition(song.id, position)
    scrobbler.finish(false)
    expect(postEvent.mock.calls.filter((call) => call[0]?.kind === 'scrobble')).toHaveLength(1)
  })

  it('handles a loop back to zero without counting negative or repeating past positions', () => {
    const h = harness(song)
    h.tracker.startTrack(song, 170_000)
    for (let position = 170_500; position <= 173_000; position += 500) h.tracker.advance(position)
    h.tracker.advance(0)
    for (let position = 500; position <= 31_000; position += 500) h.tracker.advance(position)
    h.tracker.finish(false)
    expect(h.recordHistory).toHaveBeenCalledTimes(1)
    expect(h.recordHistory.mock.calls[0]?.[0].durationPlayed).toBe(34_000)
  })

  it('keeps podcasts out of music history and external scrobble completely', () => {
    const h = harness(podcast)
    h.tracker.startTrack(podcast, 0)
    h.tracker.scrobble.begin(podcast)
    for (let position = 500; position <= 65_000; position += 500) tickPair(h, position)

    h.tracker.finish(false)
    h.tracker.scrobble.finish(false)
    expect(h.recordHistory).not.toHaveBeenCalled()
    expect(h.postEvent).not.toHaveBeenCalled()

    const postEvent = vi.fn(async (_input: MusicScrobbleEventInput) => undefined)
    const scrobbler = new MusicScrobbleTracker({
      durationMs: () => podcast.durationMs,
      currentTrack: () => podcast,
      postEvent,
    })
    scrobbler.begin(podcast)
    scrobbler.updatePosition(podcast.id, 40_000)
    scrobbler.finish(true)
    expect(postEvent).not.toHaveBeenCalled()
  })
})
