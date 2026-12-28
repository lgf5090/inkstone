// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { musicApi, type MusicPlaybackSessionInfo } from '../src/client/features/music/api'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import {
  getMusicDeviceId,
  selectPeerSession,
  shouldReportOnTick,
  shouldReportOnTransition,
  startPlaybackSessionSync,
  useMusicSessionSync,
} from '../src/client/features/music/player/session-sync'

function track(id: string, provider = 'netease'): MusicTrack {
  return {
    id: provider + ':' + id, provider, providerId: id, kind: 'song', title: 'Track ' + id,
    artists: [{ id: 'a', name: 'Artist' }], album: 'A', albumId: 'al', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 128_000, size: 100, sha256: '', r2Key: '',
    source: provider, sourceQuality: 'exhigh', fee: 0, createdAt: 1, updatedAt: 1,
  } as MusicTrack
}

function session(deviceId: string, t: MusicTrack, positionMs: number, updatedAt: number): MusicPlaybackSessionInfo {
  return { deviceId, deviceLabel: 'Laptop', track: t, queue: [t], positionMs, playing: true, version: 2, updatedAt }
}

describe('FG-13 playback session sync', () => {
  beforeEach(() => {
    localStorage.clear()
    useMusicSessionSync.setState({ peer: null })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('generates a stable device id matching the server regex and pure thresholds', () => {
    const id = getMusicDeviceId()
    expect(id).toMatch(/^[A-Za-z0-9_-]{4,128}$/)
    expect(getMusicDeviceId()).toBe(id)

    const base = { trackId: 'a', positionMs: 1_000, playing: true }
    expect(shouldReportOnTransition(base, { ...base, positionMs: 9_000 })).toBe(false)
    expect(shouldReportOnTransition(base, { ...base, playing: false })).toBe(true)
    expect(shouldReportOnTick(base, { ...base, positionMs: 5_500 })).toBe(false)
    expect(shouldReportOnTick(base, { ...base, positionMs: 7_000 })).toBe(true)
  })

  it('selects a peer session when track differs or position differs by more than 10s', () => {
    const a = track('a')
    const b = track('b')
    const peers = [session('dev-2', a, 4_000, 20), session('dev-3', b, 4_000, 10)]
    expect(selectPeerSession(a.id, 4_000, peers)?.deviceId).toBe('dev-3')
    expect(selectPeerSession(a.id, 4_000, [session('dev-2', a, 6_000, 20)])).toBeNull()
  })

  it('reports heartbeat on 15s tick with >5s drift and offers manual take-over of peer', async () => {
    vi.useFakeTimers()
    const me = track('me')
    useMusicPlayer.setState({
      queue: { tracks: [me], index: 0, mode: 'order', original: null },
      positionMs: 10_000,
      status: 'playing',
    } as never)
    const saveSpy = vi.spyOn(musicApi, 'savePlaybackSession').mockResolvedValue({ session: session('self', me, 10_000, 1) })
    const other = session('peer-device', track('peer'), 30_000, Date.now() + 1_000)
    vi.spyOn(musicApi, 'playbackSessions').mockResolvedValue({ sessions: [other] })
    const setQueueSpy = vi.spyOn(useMusicPlayer.getState(), 'setQueue').mockReturnValue(other.track)

    const stop = startPlaybackSessionSync()
    try {
      // First 15s tick polls peers without reporting (position has not drifted yet)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(useMusicSessionSync.getState().peer?.deviceId).toBe('peer-device')

      // 15s tick with position drifted >5s triggers PUT
      useMusicPlayer.setState({ positionMs: 22_000 })
      await vi.advanceTimersByTimeAsync(15_000)
      expect(saveSpy).toHaveBeenCalledWith(expect.stringMatching(/^[A-Za-z0-9_-]{4,128}$/), expect.objectContaining({
        track: expect.objectContaining({ id: me.id }),
        positionMs: 22_000,
      }))

      // Banner take-over applies remote queue and position without auto-grabbing earlier
      useMusicSessionSync.getState().takeOver()
      expect(setQueueSpy).toHaveBeenCalledWith([other.track], expect.objectContaining({ startAtMs: 30_000, autoplay: true }))
      expect(useMusicSessionSync.getState().peer).toBeNull()
    } finally {
      stop()
    }
  })
})
