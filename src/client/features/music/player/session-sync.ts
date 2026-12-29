/**
 * Cross-device playback session reporting and peer discovery (FG-13).
 *
 * This tab reports its queue/position on a 15 s heartbeat (when position moved by more than 5 s),
 * on play/pause and track changes, and when the tab is hidden. Rows are keyed by per-tab `instanceId`
 * while `deviceId` stays the browser device id; peer polls exclude only this tab's `instanceId` and
 * offer a manual take-over banner rather than auto-grabbing.
 */
import { create } from 'zustand'
import type { MusicTrack } from '@shared/music/model'
import { ApiError as ClientApiError } from '../../../lib/api'
import { musicApi, type MusicPlaybackSessionInfo } from '../api'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { logger } from '../logger'
import { getMusicTabInstanceId } from './tab-playback-channel'

export { getMusicTabInstanceId } from './tab-playback-channel'

const DEVICE_STORAGE_KEY = 'inkstone.music.deviceId'
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/
const REPORT_INTERVAL_MS = 15_000
const POSITION_DELTA_MS = 5_000
export const SESSION_QUEUE_JSON_MAX_BYTES = 512 * 1024
export const SESSION_QUEUE_MAX_ITEMS = 200
const utf8Encoder = new TextEncoder()

export interface PlaybackSnapshot {
  trackId: string | null
  positionMs: number
  playing: boolean
}

/** Immediate PUT on transport or track change (not on every position tick). */
export function shouldReportOnTransition(prev: PlaybackSnapshot, next: PlaybackSnapshot): boolean {
  return prev.trackId !== next.trackId || prev.playing !== next.playing
}

/** PUT on the 15 s timer when the position moved more than 5 s or playback state differs. */
export function shouldReportOnTick(prev: PlaybackSnapshot, next: PlaybackSnapshot): boolean {
  return shouldReportOnTransition(prev, next) || Math.abs(prev.positionMs - next.positionMs) > POSITION_DELTA_MS
}

/** Choose the newest peer session worth surfacing for this device. */
export function selectPeerSession(
  localTrackId: string | null,
  localPositionMs: number,
  sessions: readonly MusicPlaybackSessionInfo[],
): MusicPlaybackSessionInfo | null {
  const candidates = sessions
    .filter((s) => s.track && (
      !localTrackId
      || s.track.id !== localTrackId
      || Math.abs(s.positionMs - localPositionMs) > 10_000
    ))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return candidates[0] ?? null
}

/** Exclude only our own tab instance; sibling tabs on the same physical device stay visible. */
export function filterPeerSessionsForInstance(
  sessions: readonly MusicPlaybackSessionInfo[],
  deviceId: string,
  instanceId: string,
): MusicPlaybackSessionInfo[] {
  return sessions.filter((s) => s.instanceId ? s.instanceId !== instanceId : s.deviceId !== deviceId)
}

export function getMusicDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_STORAGE_KEY)
    if (existing && DEVICE_ID_PATTERN.test(existing)) return existing
    const generated = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'dev-' + Math.random().toString(36).slice(2, 14)
    localStorage.setItem(DEVICE_STORAGE_KEY, generated)
    return generated
  } catch {
    // Storage can be unavailable in strict privacy contexts; a per-load random id still identifies us.
    return 'dev-' + Math.random().toString(36).slice(2, 14)
  }
}

function deviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Browser'
  const uaPlatform = (navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData?.platform
  const platform = uaPlatform || navigator.platform || 'Browser'
  return platform.slice(0, 60)
}

function snapshotNow(): PlaybackSnapshot {
  const state = useMusicPlayer.getState()
  const track = selectCurrentTrack(state)
  return {
    trackId: track?.id ?? null,
    positionMs: state.positionMs,
    playing: state.status === 'playing',
  }
}

export interface MusicTakeoverNotice {
  byInstanceId: string
  at: number
}

interface MusicSessionSyncState {
  peer: MusicPlaybackSessionInfo | null
  /** Set on the original device after another instance takes playback over and we pause locally. */
  takenOver: MusicTakeoverNotice | null
  dismiss: () => void
  dismissTakenOver: () => void
  takeOver: () => void
}

export const useMusicSessionSync = create<MusicSessionSyncState>((set, get) => ({
  peer: null,
  takenOver: null,
  dismiss() {
    set({ peer: null })
  },
  dismissTakenOver() {
    set({ takenOver: null })
  },
  takeOver() {
    const peer = get().peer
    if (!peer) return
    const tracks: MusicTrack[] = peer.queue.length > 0 ? peer.queue : (peer.track ? [peer.track] : [])
    if (tracks.length === 0) {
      set({ peer: null })
      return
    }
    const foundIndex = peer.track ? tracks.findIndex((entry) => entry.id === peer.track?.id) : 0
    const startIndex = foundIndex >= 0 ? foundIndex : 0
    set({ peer: null, takenOver: null })
    useMusicPlayer.getState().setQueue(tracks, {
      startIndex,
      startAtMs: peer.positionMs,
      autoplay: true,
    })
    const target = peer.instanceId ?? peer.deviceId
    const byInstanceId = getMusicTabInstanceId()
    void musicApi.claimPlaybackTakeover(target, byInstanceId).catch((error: unknown) => {
      // Local playback already switched; the lease call is best-effort so the peer may keep playing.
      logger.warn('music/session-sync', '[inkstone] Failed to publish playback take-over lease:', error)
    })
  },
}))

/**
 * Trim the outgoing queue around the current track so its JSON fits the server's byte budget.
 * Binary search over distance-prioritized subsets keeps current track and guarantees valid JSON.
 */
export function fitSessionQueueToBudget(
  queue: readonly MusicTrack[],
  currentTrack: MusicTrack | null,
  maxBytes = SESSION_QUEUE_JSON_MAX_BYTES,
  maxItems = SESSION_QUEUE_MAX_ITEMS,
): MusicTrack[] {
  const source = currentTrack && !queue.some((item) => item.id === currentTrack.id)
    ? [currentTrack, ...queue]
    : [...queue]
  if (source.length === 0) return []
  const anchor = currentTrack ? Math.max(0, source.findIndex((item) => item.id === currentTrack.id)) : 0
  const priority: number[] = [anchor]
  for (let offset = 1; priority.length < source.length; offset++) {
    if (anchor + offset < source.length) priority.push(anchor + offset)
    if (anchor - offset >= 0) priority.push(anchor - offset)
  }
  const maxCount = Math.max(1, Math.min(source.length, maxItems))
  const windowFor = (count: number): MusicTrack[] => {
    if (count <= 0) return []
    const chosen = new Set(priority.slice(0, count))
    return source.filter((_, index) => chosen.has(index))
  }
  const fits = (count: number): boolean =>
    utf8Encoder.encode(JSON.stringify(windowFor(count))).byteLength <= maxBytes

  let low = 0
  let high = maxCount
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(mid)) low = mid
    else high = mid - 1
  }
  return windowFor(low)
}

function conflictVersionFromDetails(details: unknown): number | null {
  if (typeof details !== 'object' || details === null) return null
  const version = (details as { version?: unknown }).version
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : null
}

/** Start the reporting/polling loop; returns an idempotent teardown for React effect cleanup. */
export function startPlaybackSessionSync(): () => void {
  const deviceId = getMusicDeviceId()
  const instanceId = getMusicTabInstanceId()
  let lastReport = snapshotNow()
  let knownVersion: number | null = null
  let inFlight = false
  let stopped = false
  let dismissedKey = ''
  let lastHandledTakeoverAt = 0

  const report = async (): Promise<boolean> => {
    if (stopped || inFlight) return false
    const state = useMusicPlayer.getState()
    const track = selectCurrentTrack(state)
    if (!track) return false
    const body = {
      deviceId,
      instanceId,
      deviceLabel: deviceLabel(),
      track,
      queue: fitSessionQueueToBudget(state.queue.tracks, track),
      positionMs: state.positionMs,
      playing: state.status === 'playing',
    }
    inFlight = true
    try {
      let expectedVersion: number | undefined = knownVersion ?? undefined
      // At most one immediate retry after a 409: refresh version from conflict details, never spin.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const payload = expectedVersion === undefined ? body : { ...body, expectedVersion }
          const saved = await musicApi.savePlaybackSession(instanceId, payload)
          knownVersion = saved.session.version
          lastReport = { trackId: track.id, positionMs: body.positionMs, playing: body.playing }
          return true
        } catch (error) {
          const conflictVersion = attempt === 0 && error instanceof ClientApiError && error.status === 409
            ? conflictVersionFromDetails(error.details)
            : null
          if (conflictVersion === null) throw error
          // Another writer advanced the row; adopt its version (or clear if row was deleted) and retry once.
          knownVersion = conflictVersion > 0 ? conflictVersion : null
          expectedVersion = knownVersion ?? undefined
          logger.debug('music/session-sync', '[inkstone] Playback session version conflict; retrying once with refreshed version', { version: knownVersion })
        }
      }
      return false
    } catch (error) {
      // Session reporting is best-effort telemetry and must never interrupt local playback.
      logger.warn('music/session-sync', '[inkstone] Failed to report music playback session:', error)
      return false
    } finally {
      inFlight = false
    }
  }

  const pollPeers = async (): Promise<void> => {
    if (!selectCurrentTrack(useMusicPlayer.getState())) return
    try {
      const answer = await musicApi.playbackSessions(deviceId, instanceId)
      if (stopped) return
      const own = answer.sessions.find((entry) => (
        entry.instanceId ? entry.instanceId === instanceId : entry.deviceId === instanceId
      ))
      if (own?.takeoverByInstanceId && own.takeoverAt && own.takeoverAt > lastHandledTakeoverAt) {
        lastHandledTakeoverAt = own.takeoverAt
        // Persist the exact position before pausing so the new device can resume without a jump.
        await report()
        useMusicPlayer.getState().pause()
        useMusicSessionSync.setState({
          takenOver: { byInstanceId: own.takeoverByInstanceId, at: own.takeoverAt },
        })
        return
      }
      const local = snapshotNow()
      const visible = filterPeerSessionsForInstance(answer.sessions, deviceId, instanceId)
      const peer = selectPeerSession(local.trackId, local.positionMs, visible)
      const key = peer ? (peer.instanceId ?? peer.deviceId) + ':' + peer.updatedAt : ''
      if (peer && key !== dismissedKey) {
        useMusicSessionSync.setState({ peer })
      } else if (!peer && useMusicSessionSync.getState().peer) {
        useMusicSessionSync.setState({ peer: null })
      }
    } catch (error) {
      // Peer discovery is advisory only; a failed poll leaves playback untouched.
      logger.warn('music/session-sync', '[inkstone] Failed to poll peer playback sessions:', error)
    }
  }

  const unsubscribe = useMusicPlayer.subscribe((state, prevState) => {
    const prevTrack = prevState.queue.tracks[prevState.queue.index] ?? null
    const nextTrack = state.queue.tracks[state.queue.index] ?? null
    const prev: PlaybackSnapshot = { trackId: prevTrack?.id ?? null, positionMs: prevState.positionMs, playing: prevState.status === 'playing' }
    const next: PlaybackSnapshot = { trackId: nextTrack?.id ?? null, positionMs: state.positionMs, playing: state.status === 'playing' }
    if (shouldReportOnTransition(prev, next)) void report()
  })

  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') void report()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)

  const timer = window.setInterval(() => {
    const next = snapshotNow()
    if (shouldReportOnTick(lastReport, next)) {
      void report().then((sent) => {
        if (!sent) return
        void pollPeers()
      })
      return
    }
    void pollPeers()
  }, REPORT_INTERVAL_MS)

  return () => {
    stopped = true
    window.clearInterval(timer)
    unsubscribe()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
