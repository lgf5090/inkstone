/**
 * Playback URL resolution and pre-flight stream HEAD probing.
 *
 * Extracted from the player store so probing owns its in-flight cancellation and a bounded TTL
 * cache without widening the store's closure scope. Cached results are only metadata hints for the
 * WebAudio graph and quality badges; playback still goes through the stream URL.
 */
import { musicApi } from '../api'
import { getOfflinePlaybackUrl, OfflineStorageError } from '../offline/store'
import { useSession } from '../../../store/session'
import { logger } from '../logger'
import { streamStaysSameOrigin } from './eq'
import { streamUrlFor } from './runtime'
import { resolveLocalDevicePlaybackUrl } from '../local-device/store'
import { LOCAL_DEVICE_SOURCE } from '../local-device/types'
import { musicText } from '../components/labels'
import type { MusicTrack } from '@shared/music/model'

const STREAM_PROBE_TIMEOUT_MS = 1_500
const PROBE_CACHE_TTL_MS = 5 * 60_000
const PROBE_CACHE_MAX_ENTRIES = 200

export interface StreamProbeOutcome {
  quality: string
  gainDb: number
  peak: number
  preview: boolean
  graphAllowed: boolean
}

const probeCache = new Map<string, { expiresAt: number; value: StreamProbeOutcome }>()
let activeStreamProbe: AbortController | null = null

export function clearStreamProbeCache(): void {
  probeCache.clear()
  activeStreamProbe?.abort()
  activeStreamProbe = null
}

export async function resolvePlaybackSource(track: MusicTrack): Promise<{ url: string; offline: boolean }> {
  if (track.source === LOCAL_DEVICE_SOURCE) {
    const url = await resolveLocalDevicePlaybackUrl(track.id)
    if (!url) throw new OfflineStorageError('offline', musicText('music.local.device_file_unavailable'))
    return { url, offline: true }
  }
  const userId = useSession.getState().user?.id
  const online = typeof navigator === 'undefined' || navigator.onLine
  if (userId) {
    try {
      const url = await getOfflinePlaybackUrl(userId, track.id)
      if (url) return { url, offline: true }
    } catch (error) {
      if (!online) throw error
      logger.warn('music/store/player', '[inkstone] Offline music lookup failed; using the network stream:', error)
    }
  }
  if (!online) throw new OfflineStorageError('offline', 'This track is not saved for offline playback')
  return { url: streamUrlFor(track), offline: false }
}

function pruneProbeCache(now: number): void {
  for (const [key, entry] of probeCache) {
    if (entry.expiresAt <= now) probeCache.delete(key)
  }
  while (probeCache.size > PROBE_CACHE_MAX_ENTRIES) {
    const oldest = probeCache.keys().next().value
    if (oldest === undefined) break
    probeCache.delete(oldest)
  }
}

export async function runStreamProbe(options: {
  track: MusicTrack
  sourceUrl: string
  graphWanted: boolean
  isStale: () => boolean
}): Promise<StreamProbeOutcome | null> {
  const { track, sourceUrl, graphWanted } = options
  // Cancel any prior track's HEAD request on every track load, even when this one skips probing.
  activeStreamProbe?.abort()
  activeStreamProbe = null

  const fallbackQuality = track.sourceQuality || track.format || ''
  const baseOutcome: StreamProbeOutcome = {
    quality: fallbackQuality,
    gainDb: track.gainDb ?? 0,
    peak: track.peak ?? 0,
    preview: false,
    graphAllowed: true,
  }
  // Local uploads and files already stored in R2 stream from this origin; every other network stream
  // can 302 to an upstream CDN, so probe its final URL before allowing WebAudio capture.
  if (track.provider === 'upload' || track.r2Key) return baseOutcome

  const cacheKey = `${track.provider}:${track.providerId}:${fallbackQuality}:${sourceUrl}`
  const now = Date.now()
  const hit = graphWanted ? undefined : probeCache.get(cacheKey)
  if (hit && hit.expiresAt > now) {
    return { ...hit.value, graphAllowed: true }
  }
  if (hit) probeCache.delete(cacheKey)

  const controller = new AbortController()
  activeStreamProbe = controller
  const timeout = AbortSignal.timeout(STREAM_PROBE_TIMEOUT_MS)
  const signal = typeof AbortSignal.any === 'function' ? AbortSignal.any([controller.signal, timeout]) : controller.signal
  const timer = typeof AbortSignal.any === 'function' ? null : window.setTimeout(() => controller.abort(), STREAM_PROBE_TIMEOUT_MS)
  try {
    const response = await musicApi.mediaProbe(sourceUrl, { method: 'HEAD', signal })
    await response.body?.cancel().catch((error: unknown) => {
      logger.warn('music/store/player', '[inkstone] Music stream probe body could not be cancelled:', error)
    })
    if (options.isStale()) return null
    const outcome: StreamProbeOutcome = {
      quality: response.headers.get('x-music-quality') || fallbackQuality,
      gainDb: Number(response.headers.get('x-music-gain') ?? 0),
      peak: Number(response.headers.get('x-music-peak') ?? 0),
      preview: response.headers.get('x-music-free-trial') === '1',
      graphAllowed: response.ok
        && streamStaysSameOrigin(sourceUrl, window.location.origin)
        && streamStaysSameOrigin(response.url, window.location.origin),
    }
    if (response.ok && !graphWanted) {
      pruneProbeCache(Date.now())
      probeCache.set(cacheKey, { expiresAt: Date.now() + PROBE_CACHE_TTL_MS, value: outcome })
    }
    return { ...outcome, graphAllowed: graphWanted ? outcome.graphAllowed : true }
  } catch (error) {
    if (controller.signal.aborted && options.isStale()) return null
    logger.warn('music/store/player', '[inkstone] Music preview probe failed:', error)
    return { ...baseOutcome, graphAllowed: graphWanted ? false : true }
  } finally {
    if (timer !== null) window.clearTimeout(timer)
    if (activeStreamProbe === controller) activeStreamProbe = null
  }
}
