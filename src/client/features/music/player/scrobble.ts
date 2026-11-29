import type { MusicTrack } from '@shared/music/model'
import type { MusicScrobbleEventInput, MusicScrobbleKind } from '@shared/music/scrobble'
import { randomLocalId } from '../../../lib/random-id'

export const SCROBBLE_MIN_LISTEN_MS = 30_000
export const SCROBBLE_MAX_DURATION_MS = 24 * 60 * 60 * 1000

interface ScrobblePlayback {
  id: string
  trackId: string
  playedAt: number
  durationMs: number
  positionMs: number
}

export class MusicScrobbleTracker {
  private playback: ScrobblePlayback | null = null

  constructor(private readonly deps: {
    durationMs: () => number
    currentTrack: () => MusicTrack | null
    postEvent: (input: MusicScrobbleEventInput) => Promise<unknown>
  }) {}

  begin(track: MusicTrack): void {
    this.playback = null
    const durationMs = Math.floor(this.deps.durationMs() || track.durationMs)
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > SCROBBLE_MAX_DURATION_MS) return
    this.playback = {
      id: randomLocalId('music'),
      trackId: track.id,
      playedAt: Date.now(),
      durationMs,
      positionMs: 0,
    }
    this.queue('now-playing')
  }

  updatePosition(trackId: string, positionMs: number): void {
    if (this.playback?.trackId === trackId) {
      this.playback.positionMs = Math.max(this.playback.positionMs, positionMs)
    }
  }

  updateDuration(trackId: string, durationMs: number): boolean {
    if (this.playback?.trackId !== trackId) return false
    this.playback.durationMs = durationMs
    return true
  }

  hasPlayback(trackId: string): boolean {
    return this.playback?.trackId === trackId
  }

  finish(completed = false): void {
    const playback = this.playback
    this.playback = null
    if (!playback || (!completed && playback.positionMs < SCROBBLE_MIN_LISTEN_MS)) return
    if (this.deps.currentTrack()?.id !== playback.trackId) return
    this.queue('scrobble', playback)
  }

  private queue(kind: MusicScrobbleKind, playback = this.playback): void {
    if (!playback) return
    void this.deps.postEvent({
      trackId: playback.trackId,
      eventId: `${playback.id}:${kind}`,
      kind,
      playedAt: playback.playedAt,
      durationMs: playback.durationMs,
    })
  }
}
