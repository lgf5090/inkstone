/**
 * Playback failure recovery: refresh once, try cross-source alternatives, then walk the queue.
 *
 * Extracted from `store/player.ts` so failure policy and cross-source fallback share one module
 * without growing the store past its line budget.
 */
import { isOnlineMusicProvider, type MusicTrack } from '@shared/music/model'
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
import { revokeLocalDeviceUrl } from '../local-device/blob-urls'
import {
  fallbackTrackFingerprint,
  findCrossSourceFallback,
  isFallbackCandidateSafe,
  replaceTrackAt,
} from './cross-source-fallback'

/** One user playback intent may swap in at most this many cross-source alternatives before stopping. */
export const MAX_FALLBACK_CHAIN_ATTEMPTS = 3

const SOURCE_LABEL_KEYS: Record<string, import('../components/labels').MusicMessageKey> = {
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
  fallbackOriginals: Map<string, MusicTrack>
  getRefreshedStreamTrackId: () => string | null
  setRefreshedStreamTrackId: (id: string | null) => void
  onBeforeSkip: () => void
  getGeneration: () => number
}

export interface FailureHandler {
  (error: unknown): Promise<boolean>
  resetBudget: () => void
}

interface FallbackChainBudget {
  fingerprint: string
  rootTrack: MusicTrack
  triedIds: Set<string>
  triedProviderFingerprints: Set<string>
  applied: number
}

function providerKey(track: MusicTrack): string {
  return `${track.provider}:${track.providerId}`
}

function providerFingerprintKey(track: MusicTrack): string {
  return `${track.provider}#${fallbackTrackFingerprint(track)}`
}

export function createFailureHandler(deps: FailureHandlerDeps): FailureHandler {
  let activeChain: FallbackChainBudget | null = null

  const chainFor = (current: MusicTrack): FallbackChainBudget => {
    const fingerprint = fallbackTrackFingerprint(current)
    if (activeChain && (
      (current.fallbackOfId !== undefined && current.fallbackOfId === activeChain.rootTrack.id)
      || activeChain.fingerprint === fingerprint
    )) {
      return activeChain
    }
    const rootTrack = current.fallbackOfId
      ? deps.fallbackOriginals.get(current.fallbackOfId) ?? current
      : current
    const chain: FallbackChainBudget = {
      fingerprint: fallbackTrackFingerprint(rootTrack),
      rootTrack,
      triedIds: new Set([rootTrack.id, providerKey(rootTrack), current.id, providerKey(current)]),
      triedProviderFingerprints: new Set([providerFingerprintKey(current)]),
      applied: 0,
    }
    activeChain = chain
    return chain
  }

  const handler = async function handleFailure(error: unknown): Promise<boolean> {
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

    // Automatic cross-source fallback only applies to online platform songs with no local file copy.
    const autoFallbackAllowed = current
      && current.kind === 'song'
      && isOnlineMusicProvider(current.provider)
      && !current.r2Key
      && (code === null || code === 2 || code === 4 || code === 5)

    if (autoFallbackAllowed) {
      const chain = chainFor(current)
      if (chain.applied < MAX_FALLBACK_CHAIN_ATTEMPTS) {
        const gen = deps.getGeneration()
        const found = await findCrossSourceFallback(current, chain.triedIds, undefined, {
          excludeCandidate: (candidate) => (
            chain.triedIds.has(providerKey(candidate))
            || chain.triedProviderFingerprints.has(providerFingerprintKey(candidate))
            || !isFallbackCandidateSafe(chain.rootTrack, candidate)
          ),
        }).catch((reason: unknown) => {
          logger.warn('music/store/player', '[inkstone] Cross-source fallback search failed:', reason)
          return null
        })
        if (deps.getGeneration() !== gen) return false
        if (found) {
          chain.applied += 1
          chain.triedIds.add(found.id)
          chain.triedIds.add(providerKey(found))
          chain.triedProviderFingerprints.add(providerFingerprintKey(found))
          const rootTrack = chain.rootTrack
          deps.fallbackOriginals.set(rootTrack.id, rootTrack)
          const fallbackTrack: MusicTrack = { ...found, fallbackOfId: rootTrack.id }
          const nextQueue = replaceTrackAt(state.queue, fallbackTrack)
          revokeLocalDeviceUrl(state.sourceUrl)
          // Session override lives in state.queue; persistPlayer strips it back to the original track.
          // Never reset consecutiveFailures here: only manual intent or sustained playback may clear it.
          deps.set({
            queue: nextQueue,
            fallbackOriginal: rootTrack,
            status: 'loading',
            positionMs: 0,
            durationMs: fallbackTrack.durationMs,
            sourceUrl: streamUrlFor(found),
            error: null,
            errorDetail: null,
          })
          deps.persistPlayer(nextQueue, 0)
          syncMediaSession(deps.get())
          const sourceKey = SOURCE_LABEL_KEYS[found.provider]
          logger.info('music/player', 'music.playback.cross_source_fallback', {
            provider: found.provider,
            fromProvider: current?.provider ?? 'unknown',
          })
          useUi.getState().toast({
            title: musicText('music.player.cross_source_fallback', { source: sourceKey ? musicText(sourceKey) : found.provider.toUpperCase() }),
            tone: 'default',
          })
          return deps.playCurrent(0)
        }
      }
      if (chain.applied > 0) {
        // Cross-source candidates already failed in this chain: stop at a terminal error, never
        // walk the queue forever or spin another fallback round.
        const failures = state.consecutiveFailures + 1
        deps.set({
          status: 'error',
          error: playbackErrorKey(error),
          errorDetail: detail,
          consecutiveFailures: failures,
        })
        deps.persistPlayer(state.queue, 0)
        syncMediaSession(deps.get())
        return false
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
    revokeLocalDeviceUrl(state.sourceUrl)
    deps.set({
      queue: step.queue,
      fallbackOriginal: null,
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

  const failureHandler = handler as FailureHandler
  failureHandler.resetBudget = (): void => {
    activeChain = null
  }
  return failureHandler
}
