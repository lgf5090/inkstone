/**
 * Playback failure recovery: refresh once, try cross-source alternatives, then walk the queue.
 *
 * Extracted from `store/player.ts` so failure policy and cross-source fallback share one module
 * without growing the store past its line budget.
 */
import type { MusicTrack } from '@shared/music/model'
import { MusicPlaybackError, isAudioUnavailableError, isAutoplayBlockedError, musicAudioEngine } from './engine'
import { OfflineStorageError } from '../offline/store'
import { useUi } from '../../../store/ui'
import { musicText } from '../components/labels'
import {
  currentTrack,
  failureLimitReached,
  nextInQueue,
  type MusicQueue,
} from './queue'
import {
  MUSIC_PLAYER_ERROR_KEYS,
  type MusicPlayerState,
} from './types'
import { playbackErrorKey, streamUrlFor, syncMediaSession } from './runtime'
import { describe } from './runtime'
import { logger } from '../logger'
import { findCrossSourceFallback, replaceTrackAt } from './cross-source-fallback'

const MAX_FALLBACK_CANDIDATES_PER_TRACK = 3

const SOURCE_LABEL_KEYS: Record<string, string> = {
  netease: 'music.provider.netease',
  qq: 'music.provider.qq',
  kugou: 'music.provider.kugou',
  kuwo: 'music.provider.kuwo',
  migu: 'music.provider.migu',
  bilibili: 'music.provider.bilibili',
}

export interface FailureHandlerDeps {
  get: () => MusicPlayerState
  set: (partial: Partial<MusicPlayerState>) => void
  cancelTransition: () => void
  resolvePlaybackSource: (track: MusicTrack) => Promise<{ url: string; offline: boolean }>
  playCurrent: (positionMs?: number) => Promise<boolean>
  persistPlayer: (queue: MusicQueue, positionMs: number) => void
  getRefreshedStreamTrackId: () => string | null
  setRefreshedStreamTrackId: (id: string | null) => void
  onBeforeSkip: () => void
  getGeneration: () => number
}

export function createFailureHandler(deps: FailureHandlerDeps): (error: unknown) => Promise<boolean> {
  const fallbackTried = new Map<string, Set<string>>()

  return async function handleFailure(error: unknown): Promise<boolean> {
    deps.cancelTransition()
    const state = deps.get()
    const detail = describe(error)
    if (isAutoplayBlockedError(error)) {
      deps.set({ status: 'paused', awaitingGesture: true, error: MUSIC_PLAYER_ERROR_KEYS.autoplay, errorDetail: detail })
      syncMediaSession(deps.get())
      return false
    }
    if (isAudioUnavailableError(error)) {
      deps.set({ status: 'error', error: MUSIC_PLAYER_ERROR_KEYS.unsupported, errorDetail: detail })
      syncMediaSession(deps.get())
      return false
    }
    if (error instanceof OfflineStorageError) {
      deps.set({ status: 'error', error: MUSIC_PLAYER_ERROR_KEYS.playback, errorDetail: detail })
      syncMediaSession(deps.get())
      return false
    }
    const current = currentTrack(state.queue)
    const code = error instanceof MusicPlaybackError ? error.code : null
    if (current && deps.getRefreshedStreamTrackId() !== current.id && (code === null || code === 2 || code === 4)) {
      deps.setRefreshedStreamTrackId(current.id)
      musicAudioEngine.stop(true, true)
      const source = await deps.resolvePlaybackSource(current)
      deps.set({
        status: 'loading',
        sourceUrl: source.offline ? source.url : `${source.url}?retry=${Date.now()}`,
        error: null,
        errorDetail: null,
      })
      return deps.playCurrent(state.positionMs)
    }

    // Cross-source automatic fallback: up to three non-trap candidates from other platforms.
    if (current && current.kind === 'song' && (code === null || code === 2 || code === 4 || code === 5)) {
      const tried = fallbackTried.get(current.id) ?? new Set<string>()
      if (tried.size < MAX_FALLBACK_CANDIDATES_PER_TRACK) {
        const gen = deps.getGeneration()
        const found = await findCrossSourceFallback(current, tried).catch((reason: unknown) => {
          logger.warn('music/store/player', '[inkstone] Cross-source fallback search failed:', reason)
          return null
        })
        if (found && deps.getGeneration() === gen) {
          tried.add(found.id)
          fallbackTried.delete(current.id)
          fallbackTried.set(current.id, tried)
          while (fallbackTried.size > 20) {
            const oldest = fallbackTried.keys().next().value
            if (oldest === undefined) break
            fallbackTried.delete(oldest)
          }
          const nextQueue = replaceTrackAt(state.queue, found)
          const source = await deps.resolvePlaybackSource(found)
          if (deps.getGeneration() !== gen) return false
          deps.set({
            queue: nextQueue,
            status: 'loading',
            positionMs: 0,
            durationMs: 0,
            consecutiveFailures: 0,
            sourceUrl: source.offline ? source.url : `${source.url}?xsrc=${Date.now()}`,
            error: null,
            errorDetail: null,
          })
          deps.persistPlayer(nextQueue, 0)
          syncMediaSession(deps.get())
          const sourceKey = SOURCE_LABEL_KEYS[found.provider] ?? found.provider.toUpperCase()
          useUi.getState().toast({
            title: musicText('music.player.cross_source_fallback', { source: musicText(sourceKey) }),
            tone: 'default',
          })
          return deps.playCurrent(0)
        }
      }
    }

    const failures = state.consecutiveFailures + 1
    deps.set({
      status: 'error',
      error: playbackErrorKey(error),
      errorDetail: detail,
      consecutiveFailures: failures,
    })
    if (failureLimitReached(failures)) {
      syncMediaSession(deps.get())
      return false
    }
    const step = nextInQueue(state.queue, 'failure')
    if (step.at === 'end') {
      syncMediaSession(deps.get())
      return false
    }
    const nextTrack = currentTrack(step.queue)
    deps.onBeforeSkip()
    deps.set({
      queue: step.queue,
      status: 'loading',
      positionMs: 0,
      durationMs: 0,
      sourceUrl: nextTrack ? streamUrlFor(nextTrack) : '',
      error: null,
      errorDetail: null,
    })
    deps.persistPlayer(step.queue, 0)
    syncMediaSession(deps.get())
    return deps.playCurrent()
  }
}
