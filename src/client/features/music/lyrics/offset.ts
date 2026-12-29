import { useCallback, useEffect, useRef, useState } from 'react'
import { musicTrackKey, type MusicTrack } from '@shared/music/model'
import { MAX_LYRIC_OFFSETS } from '@shared/music/constants'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { useMusicSettings } from '../store/settings'
import { logger } from '../logger'

export const MUSIC_LYRIC_OFFSET_LIMIT_MS = 10_000
export const MUSIC_LYRIC_OFFSET_STEP_MS = 1_000
/** Fine adjustment offered alongside the one-second buttons. */
export const MUSIC_LYRIC_OFFSET_FINE_MS = 100

const OFFSET_STORAGE_PREFIX = IS_DEMO_MODE
  ? 'inkstone.demo.music.lyricOffset.'
  : 'inkstone.music.lyricOffset.'

/** Clamp an offset to the range the panel offers, so a stale record cannot move a lyric off-screen. */
export function clampLyricOffset(offsetMs: number): number {
  if (!Number.isFinite(offsetMs)) return 0
  return Math.min(MUSIC_LYRIC_OFFSET_LIMIT_MS, Math.max(-MUSIC_LYRIC_OFFSET_LIMIT_MS, Math.round(offsetMs)))
}

/**
 * Move `trackKey` to the end of the map (most recently written) and keep at most MAX_LYRIC_OFFSETS.
 *
 * Track keys contain a `:` so they are never integer-index keys: JavaScript and JSON round-trips both
 * preserve this insertion order. Truncation always drops from the front (oldest write).
 */
export function updateLyricOffsetMap(
  current: Readonly<Record<string, number>>,
  trackKey: string,
  offsetMs: number,
): Record<string, number> {
  if (!trackKey) return { ...current }
  const reordered: Record<string, number> = {}
  for (const [key, value] of Object.entries(current)) {
    if (key !== trackKey) reordered[key] = value
  }
  reordered[trackKey] = clampLyricOffset(offsetMs)
  return Object.fromEntries(Object.entries(reordered).slice(-MAX_LYRIC_OFFSETS))
}

export function lyricOffsetStorageKey(trackKey: string): string {
  return `${OFFSET_STORAGE_PREFIX}${trackKey}`
}

/** Removes every saved per-track offset and reports how many entries were deleted. */
export function clearAllLyricOffsets(): number {
  if (typeof localStorage === 'undefined') return 0
  let removed = 0
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(OFFSET_STORAGE_PREFIX)) {
        localStorage.removeItem(key)
        removed += 1
      }
    }
  } catch (error) {
    // Storage can be denied; there is nothing to clear in that case.
    logger.debug('music/lyrics/offset', '[inkstone] Saved lyric offsets could not be cleared:', error)
  }
  return removed
}

/** Clear per-track offsets from this device and from the synced account settings row. */
export function clearSavedLyricOffsets(): number {
  const serverCount = Object.keys(useMusicSettings.getState().server.lyricOffsets ?? {}).length
  const removedLocal = clearAllLyricOffsets()
  useMusicSettings.setState((state) => ({ server: { ...state.server, lyricOffsets: {} } }))
  useMusicSettings.getState().saveServer({ lyricOffsets: {} })
  return Math.max(removedLocal, serverCount)
}

/** Persist one track's offset locally and to the LRU-ordered account map, returning the new map. */
export function saveLyricOffset(trackKey: string, offsetMs: number): Record<string, number> {
  const current = useMusicSettings.getState().server.lyricOffsets ?? {}
  if (!trackKey) return current
  const clamped = clampLyricOffset(offsetMs)
  writeLyricOffset(trackKey, clamped)
  const next = updateLyricOffsetMap(current, trackKey, clamped)
  useMusicSettings.getState().saveServer({ lyricOffsets: next })
  return next
}

export function readLyricOffset(trackKey: string): number {
  if (!trackKey || typeof localStorage === 'undefined') return 0
  try {
    const raw = localStorage.getItem(lyricOffsetStorageKey(trackKey))
    if (!raw) return 0
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampLyricOffset(parsed) : 0
  } catch (error) {
    // Storage can be denied or full; an offset that does not persist is still usable this session.
    logger.debug('music/lyrics/offset', '[inkstone] Local lyric offset could not be read:', error)
    return 0
  }
}

export function writeLyricOffset(trackKey: string, offsetMs: number): void {
  if (!trackKey || typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(lyricOffsetStorageKey(trackKey), String(clampLyricOffset(offsetMs)))
  } catch (error) {
    // Private mode and a full quota land here. The lyric still moves for this session.
    logger.debug('music/lyrics/offset', '[inkstone] Local lyric offset could not be written:', error)
  }
}

/** A signed, one-decimal description of an offset, used beside the controls and in the aria text. */
export function formatLyricOffset(offsetMs: number): string {
  const seconds = clampLyricOffset(offsetMs) / 1000
  if (seconds === 0) return '0.0s'
  return `${seconds > 0 ? '+' : ''}${seconds.toFixed(1)}s`
}

function hasLocalLyricOffset(trackKey: string): boolean {
  if (!trackKey || typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(lyricOffsetStorageKey(trackKey)) !== null
  } catch (error) {
    // Storage access can be denied in private mode; treat it as having no saved local offset.
    logger.debug('music/lyrics/offset', '[inkstone] Local lyric offset presence could not be checked:', error)
    return false
  }
}

/**
 * The persisted offset for one track, falling back to the synced account offset when this device has
 * never saved one. Manual changes write both localStorage and the debounced server settings map.
 */
export function useLyricOffset(track: MusicTrack | null): [number, (next: number) => void] {
  const trackKey = track ? musicTrackKey(track.provider, track.providerId) : ''
  const serverOffset = useMusicSettings((state) => (trackKey ? state.server.lyricOffsets?.[trackKey] : undefined))
  const [offset, setOffsetState] = useState(() => (hasLocalLyricOffset(trackKey) ? readLyricOffset(trackKey) : 0))
  const localWrittenRef = useRef(false)

  useEffect(() => {
    localWrittenRef.current = hasLocalLyricOffset(trackKey)
    setOffsetState(hasLocalLyricOffset(trackKey) ? readLyricOffset(trackKey) : 0)
  }, [trackKey])

  useEffect(() => {
    if (localWrittenRef.current || hasLocalLyricOffset(trackKey)) return
    if (serverOffset !== undefined) setOffsetState(clampLyricOffset(serverOffset))
  }, [serverOffset, trackKey])

  const setOffset = useCallback((next: number) => {
    const clamped = clampLyricOffset(next)
    localWrittenRef.current = true
    setOffsetState(clamped)
    saveLyricOffset(trackKey, clamped)
  }, [trackKey])

  return [offset, setOffset]
}
