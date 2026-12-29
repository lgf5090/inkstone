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
import { musicApi, type MusicPlaybackSessionInfo } from '../api'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { logger } from '../logger'
import { getMusicTabInstanceId } from './tab-playback-channel'

export { getMusicTabInstanceId } from './tab-playback-channel'

const DEVICE_STORAGE_KEY = 'inkstone.music.deviceId'
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/
const REPORT_INTERVAL_MS = 15_000
const POSITION_DELTA_MS = 5_000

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

interface MusicSessionSyncState {
  peer: MusicPlaybackSessionInfo | null
  dismiss: () => void
  takeOver: () => void
}

export const useMusicSessionSync = create<MusicSessionSyncState>((set, get) => ({
  peer: null,
  dismiss() {
    set({ peer: null })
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
    set({ peer: null })
    useMusicPlayer.getState().setQueue(tracks, {
      startIndex,
      startAtMs: peer.positionMs,
      autoplay: true,
    })
  },
}))

/** Start the reporting/polling loop; returns an idempotent teardown for React effect cleanup. */
export function startPlaybackSessionSync(): () => void {
  const deviceId = getMusicDeviceId()
  const instanceId = getMusicTabInstanceId()
  let lastReport = snapshotNow()
  let inFlight = false
  let stopped = false
  let dismissedKey = ''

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
      queue: state.queue.tracks,
      positionMs: state.positionMs,
      playing: state.status === 'playing',
    }
    inFlight = true
    try {
      await musicApi.savePlaybackSession(instanceId, body)
      lastReport = { trackId: track.id, positionMs: body.positionMs, playing: body.playing }
      return true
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
