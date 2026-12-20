/**
 * Player snapshot persistence: bounded queue window in localStorage and a validated restore read.
 *
 * The radio station is read through the caller's callback instead of importing the store, so this
 * module stays independent of the player facade and can be tested with a fake storage.
 */
import type { MusicPlayMode } from '@shared/music/model'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { restoreQueue, type MusicQueue } from './queue'
import { sanitizeRadio, type MusicRadioState } from '../radio/radio-feed'

const STORAGE_KEY = IS_DEMO_MODE ? 'inkstone.demo.music.player' : 'inkstone.music.player'

/**
 * Keep a bounded window around the current track. A huge playlist must not evict unrelated origin
 * storage or leave an older, unrelated queue as the restore snapshot.
 */
const MAX_PERSISTED_QUEUE_TRACKS = 500

export interface PersistedPlayer {
  version: 1
  queue: MusicQueue
  positionMs: number
  /** Absent when the queue is a fixed list; a hand-edited record is sanitized on restore. */
  radio?: MusicRadioState
}

export interface PlayerPersistence {
  persistPlayer: (queue: MusicQueue, positionMs: number) => void
  readPlayerSnapshot: (fallbackMode: MusicPlayMode) => PersistedPlayer | null
}

export function createPlayerPersistence(readRadio: () => MusicRadioState | null): PlayerPersistence {
  const persistPlayer = (queue: MusicQueue, positionMs: number): void => {
    if (typeof localStorage === 'undefined') return
    const start = Math.max(0, Math.min(queue.index - Math.floor(MAX_PERSISTED_QUEUE_TRACKS / 2), queue.tracks.length - MAX_PERSISTED_QUEUE_TRACKS))
    const tracks = queue.tracks.length > MAX_PERSISTED_QUEUE_TRACKS
      ? queue.tracks.slice(start, start + MAX_PERSISTED_QUEUE_TRACKS)
      : queue.tracks
    const persistedQueue = tracks === queue.tracks ? queue : { ...queue, tracks, index: queue.index - start, original: null }
    const radio = readRadio()
    const snapshot: PersistedPlayer = {
      version: 1,
      queue: persistedQueue,
      positionMs,
      ...(radio ? { radio } : {}),
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
    } catch {
      // Private mode or a full origin quota. Playback continues; the next launch simply starts with
      // an empty queue instead of the one this session had.
    }
  }

  const readPlayerSnapshot = (fallbackMode: MusicPlayMode): PersistedPlayer | null => {
    if (typeof localStorage === 'undefined') return null
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<PersistedPlayer>
      if (!parsed || typeof parsed !== 'object') return null
      const queue = restoreQueue(parsed.queue, fallbackMode)
      if (queue.tracks.length === 0) return null
      const radio = sanitizeRadio(parsed.radio)
      return {
        version: 1,
        queue,
        positionMs: typeof parsed.positionMs === 'number' && Number.isFinite(parsed.positionMs) ? parsed.positionMs : 0,
        ...(radio ? { radio } : {}),
      }
    } catch {
      // A half-written record is discarded; restore falls back to the saved preferences.
      return null
    }
  }

  return { persistPlayer, readPlayerSnapshot }
}