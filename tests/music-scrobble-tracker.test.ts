// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicScrobbleEventInput } from '../src/shared/music/scrobble'
import { MusicScrobbleTracker } from '../src/client/features/music/player/scrobble'

const track: MusicTrack = {
  id: 'track-1', provider: 'netease', providerId: '1', kind: 'song', title: 'Song',
  artists: [], album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 180_000,
  format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null, source: 'netease',
  sourceQuality: '', createdAt: 0, updatedAt: 0,
}

function tracker(durationMs = track.durationMs, current: MusicTrack | null = track) {
  const postEvent = vi.fn(async (_input: MusicScrobbleEventInput) => undefined)
  const instance = new MusicScrobbleTracker({ durationMs: () => durationMs, currentTrack: () => current, postEvent })
  return { instance, postEvent }
}

describe('MusicScrobbleTracker', () => {
  it('reports now-playing and scrobbles once after the listening threshold', () => {
    const { instance, postEvent } = tracker()
    instance.begin(track)
    for (let position = 500; position <= 29_500; position += 500) instance.updatePosition(track.id, position)
    instance.finish()
    expect(postEvent).toHaveBeenCalledTimes(1)
    instance.begin(track)
    for (let position = 500; position <= 30_000; position += 500) instance.updatePosition(track.id, position)
    instance.finish()
    instance.finish()
    expect(postEvent).toHaveBeenCalledTimes(3)
    expect(postEvent.mock.calls[1]?.[0]).toMatchObject({ trackId: track.id, kind: 'now-playing' })
    expect(postEvent.mock.calls[2]?.[0]).toMatchObject({ trackId: track.id, kind: 'scrobble' })
  })

  it('accepts natural completion below the threshold and rejects a changed current track', () => {
    const completed = tracker()
    completed.instance.begin(track)
    completed.instance.finish(true)
    expect(completed.postEvent.mock.calls[1]?.[0].kind).toBe('scrobble')

    const changed = tracker(track.durationMs, { ...track, id: 'other' })
    changed.instance.begin(track)
    changed.instance.updatePosition(track.id, 30_000)
    changed.instance.finish()
    expect(changed.postEvent).toHaveBeenCalledTimes(1)
  })

  it('waits for a measurable duration and starts only after it arrives', () => {
    const unknown = { ...track, durationMs: 0 }
    let durationMs = 0
    const postEvent = vi.fn(async (_input: MusicScrobbleEventInput) => undefined)
    const instance = new MusicScrobbleTracker({ durationMs: () => durationMs, currentTrack: () => unknown, postEvent })
    instance.begin(unknown)
    expect(postEvent).not.toHaveBeenCalled()
    expect(instance.updateDuration(unknown.id, 180_000)).toBe(false)
    durationMs = 180_000
    instance.begin(unknown)
    expect(postEvent).toHaveBeenCalledTimes(1)
    expect(instance.updateDuration(unknown.id, 180_000)).toBe(true)
    expect(postEvent).toHaveBeenCalledTimes(1)
  })
})
