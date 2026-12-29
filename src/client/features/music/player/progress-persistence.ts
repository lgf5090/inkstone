/**
 * Playback position persistence throttling and BFCache offline source recovery.
 *
 * The player store supplies live state and its canonical queue persister so snapshots keep the exact
 * `inkstone.music.player` format read by createPlayerPersistence. Continuous playback writes at most
 * once per interval when position moved enough; seek/pause/pagehide call persistNow immediately.
 */
import type { MusicQueue } from './queue'
import { getOfflinePlaybackUrl, isLiveOfflineUrl } from '../offline/store'
import { logger } from '../logger'

export const PROGRESS_PERSIST_INTERVAL_MS = 8_000
export const PROGRESS_MIN_DELTA_MS = 3_000

export interface ProgressStateView {
  queue: MusicQueue
  positionMs: number
  status: string
  sourceUrl: string
}

export interface ProgressPersistenceConfig {
  readState: () => ProgressStateView
  persist: (queue: MusicQueue, positionMs: number) => void
  getUserId: () => string | null
  getTrackId: () => string | null
  getAudio: () => HTMLAudioElement | null
  onSourceChange: (url: string) => void
}

export class MusicProgressPersistence {
  private config: ProgressPersistenceConfig | null = null
  private lastPersistedPositionMs: number | null = null
  private lastPersistAtMs = 0

  configure(config: ProgressPersistenceConfig): void {
    this.config = config
  }

  onTimeUpdate(positionMs: number): void {
    if (!this.config) return
    const now = Date.now()
    if (
      this.lastPersistedPositionMs === null
      || positionMs < this.lastPersistedPositionMs - PROGRESS_MIN_DELTA_MS
      || now < this.lastPersistAtMs
    ) {
      this.lastPersistedPositionMs = positionMs
      this.lastPersistAtMs = now
      return
    }
    const delta = Math.abs(positionMs - this.lastPersistedPositionMs)
    if (now - this.lastPersistAtMs >= PROGRESS_PERSIST_INTERVAL_MS && delta >= PROGRESS_MIN_DELTA_MS) {
      this.persistNow(positionMs)
    }
  }

  persistNow(positionMs?: number): void {
    const config = this.config
    if (!config) return
    const state = config.readState()
    const position = positionMs ?? state.positionMs
    try {
      config.persist(state.queue, position)
      this.lastPersistedPositionMs = position
      this.lastPersistAtMs = Date.now()
    } catch (error) {
      // Best-effort background persistence; player state stays authoritative in memory.
      logger.warn('music/player/progress', '[inkstone] Playback progress could not be persisted:', error)
    }
  }

  /** On BFCache restore, swap an externally revoked blob source back to a fresh offline URL. */
  async restoreAfterBfcache(): Promise<void> {
    const config = this.config
    if (!config) return
    try {
      const audio = config.getAudio()
      if (!audio) return
      const state = config.readState()
      const elementSrc = audio.src || audio.currentSrc
      const elementStale = elementSrc.startsWith('blob:') && !isLiveOfflineUrl(elementSrc)
      const stateStale = state.sourceUrl.startsWith('blob:') && !isLiveOfflineUrl(state.sourceUrl)
      if (!elementStale && !stateStale) return

      const trackId = config.getTrackId()
      const userId = config.getUserId()
      if (!trackId || !userId) return
      const freshUrl = await getOfflinePlaybackUrl(userId, trackId)
      if (!freshUrl) return

      const positionMs = audio.currentTime > 0 ? audio.currentTime * 1000 : state.positionMs
      const shouldPlay = state.status === 'playing'
      audio.src = freshUrl
      config.onSourceChange(freshUrl)
      const applyPosition = (): void => {
        if (positionMs > 0) audio.currentTime = positionMs / 1000
      }
      if (audio.readyState > 0) applyPosition()
      else audio.addEventListener('loadedmetadata', applyPosition, { once: true })
      audio.load()
      if (shouldPlay) {
        void audio.play().catch((error: unknown) => {
          // A refused resume after BFCache leaves the element paused for the reader to press play.
          logger.warn('music/player/progress', '[inkstone] BFCache resume play was refused:', error)
        })
      }
    } catch (error) {
      // BFCache source recovery must never reject into the pageshow event handler.
      logger.warn('music/player/progress', '[inkstone] BFCache playback source recovery failed:', error)
    }
  }
}

export const musicProgressPersistence = new MusicProgressPersistence()
