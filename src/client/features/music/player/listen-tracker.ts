/**
 * Listen tracking for history and scrobbling: one tracker owns the current listen row and the
 * scrobble session so playback transitions finish both exactly once.
 *
 * The tracker reads playback state through a callback supplied by the store instead of importing the
 * store itself; history writes go through the library store's `recordHistory` action.
 */
import type { MusicScrobbleEventInput } from '@shared/music/scrobble'
import type { MusicTrack } from '@shared/music/model'
import type { MusicHistoryInput } from '../store/library'
import { currentTrack, type MusicQueue } from './queue'
import { ListenDeltaAccumulator } from './listen-delta'
import { MusicScrobbleTracker } from './scrobble'
import type { MusicPlaybackStatus } from './types'

interface ListenTrackerState {
  queue: MusicQueue
  durationMs: number
  positionMs: number
  status: MusicPlaybackStatus
}

export interface ListenTrackerDeps {
  state: () => ListenTrackerState
  postEvent: (input: MusicScrobbleEventInput) => Promise<unknown>
  recordHistory: (input: MusicHistoryInput) => Promise<void>
}

export interface ListenTracker {
  scrobble: MusicScrobbleTracker
  finish: (completed?: boolean) => void
  resetTrack: (trackId: string) => void
  startTrack: (track: MusicTrack, positionMs: number) => void
  advance: (positionMs: number) => void
  isTracking: (trackId: string) => boolean
}

const MIN_LISTEN_MS = 30_000

export function createListenTracker(deps: ListenTrackerDeps): ListenTracker {
  let listenTrackId: string | null = null
  let listenRecorded = false
  const accumulator = new ListenDeltaAccumulator()
  const scrobble = new MusicScrobbleTracker({
    durationMs: () => deps.state().durationMs,
    currentTrack: () => currentTrack(deps.state().queue),
    playing: () => deps.state().status === 'playing',
    postEvent: deps.postEvent,
  })

  const finish = (completed = false): void => {
    const trackId = listenTrackId
    const durationPlayed = Math.round(accumulator.listenedMs)
    listenTrackId = null
    accumulator.reset(null)
    if (listenRecorded) return
    listenRecorded = false
    if (!trackId || (!completed && durationPlayed < MIN_LISTEN_MS)) return
    const track = currentTrack(deps.state().queue)
    if (!track || track.id !== trackId || track.kind === 'podcast') return
    listenRecorded = true
    void deps.recordHistory({
      track,
      durationPlayed,
      completed,
      contextType: 'player',
    })
  }

  const resetTrack = (trackId: string): void => {
    listenTrackId = trackId
    accumulator.reset(0)
    listenRecorded = false
  }

  const startTrack = (track: MusicTrack, positionMs: number): void => {
    if (listenTrackId !== track.id || listenRecorded) {
      listenTrackId = track.id
      accumulator.reset(positionMs)
      listenRecorded = false
    } else {
      accumulator.rebase(positionMs)
    }
  }

  const advance = (positionMs: number): void => {
    if (listenTrackId && currentTrack(deps.state().queue)?.id === listenTrackId) {
      accumulator.advance(positionMs, deps.state().status === 'playing')
    }
  }

  const isTracking = (trackId: string): boolean => listenTrackId === trackId

  return { scrobble, finish, resetTrack, startTrack, advance, isTracking }
}