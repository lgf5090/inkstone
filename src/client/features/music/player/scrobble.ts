import type { MusicTrack } from '@shared/music/model'
import type { MusicScrobbleEventInput, MusicScrobbleKind } from '@shared/music/scrobble'
import { randomLocalId } from '../../../lib/random-id'
import { ListenDeltaAccumulator } from './listen-delta'

export const SCROBBLE_MIN_LISTEN_MS = 30_000
export const SCROBBLE_MAX_DURATION_MS = 24 * 60 * 60 * 1000

interface ScrobblePlayback {
  id: string
  trackId: string
  playedAt: number
  durationMs: number
}

export class MusicScrobbleTracker {
  private playback: ScrobblePlayback | null = null
  private readonly accumulator = new ListenDeltaAccumulator()

  constructor(private readonly deps: {
    durationMs: () => number
    currentTrack: () => MusicTrack | null
    playing?: () => boolean
    postEvent: (input: MusicScrobbleEventInput) => Promise<unknown>
  }) {}

  begin(track: MusicTrack): void {
    this.playback = null
    this.accumulator.reset(0)
    // Device-local files have no server library identity and never publish listen events.
    if (track.kind === 'podcast' || track.source === 'local-device') return
    const durationMs = Math.floor(this.deps.durationMs() || track.durationMs)
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > SCROBBLE_MAX_DURATION_MS) return
    this.playback = {
      id: randomLocalId('music'),
      trackId: track.id,
      playedAt: Date.now(),
      durationMs,
    }
    this.queue('now-playing')
  }

  updatePosition(trackId: string, positionMs: number): void {
    if (this.playback?.trackId === trackId) {
      this.accumulator.advance(positionMs, this.deps.playing?.() ?? true)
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
    const listenedMs = this.accumulator.listenedMs
    this.playback = null
    this.accumulator.reset(null)
    if (!playback || (!completed && listenedMs < SCROBBLE_MIN_LISTEN_MS)) return
    const current = this.deps.currentTrack()
    if (current?.id !== playback.trackId || current.kind === 'podcast') return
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
