/**
 * The lyric list's scroll model: centering the active line, pausing on manual browsing, and
 * restoring position when the track changes.
 *
 * Positions come from `getBoundingClientRect` deltas relative to the scroll container rather than
 * `offsetTop`, so headers or expanded settings panels above the list never shift the math. Scrolling
 * writes `scrollTop` (via `scrollTo`) rather than `scrollIntoView` to leave the page behind the player.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { preferredScrollBehavior } from '../../../lib/motion'

export const LYRIC_ACTIVE_LINE_RATIO = 0.4
export const MANUAL_SCROLL_PAUSE_MS = 4_000

/** The scroll offset that puts `lineTop` at `ratio` of a viewport, never above the list's start. */
export function lyricScrollTop(lineTop: number, viewportHeight: number, ratio = LYRIC_ACTIVE_LINE_RATIO): number {
  if (!Number.isFinite(lineTop) || !Number.isFinite(viewportHeight)) return 0
  return Math.max(0, Math.round(lineTop - viewportHeight * ratio))
}

/**
 * The scroll offset that puts a line's vertical center on the scroll container's vertical center.
 * `lineTop` and `containerTop` are viewport-space `getBoundingClientRect().top` values.
 */
export function lyricCenteredScrollTop(
  containerTop: number,
  lineTop: number,
  lineHeight: number,
  containerHeight: number,
  currentScrollTop: number,
): number {
  if (!Number.isFinite(lineTop) || !Number.isFinite(containerTop) || !Number.isFinite(containerHeight)) {
    return Math.max(0, currentScrollTop)
  }
  const relativeTop = lineTop - containerTop + currentScrollTop
  return Math.max(0, Math.round(relativeTop - containerHeight / 2 + lineHeight / 2))
}

function scrollActiveLine(container: HTMLDivElement, behavior: ScrollBehavior): void {
  const active = container.querySelector<HTMLElement>('[data-lyric-active="true"]')
  if (!active) return
  const lineRect = active.getBoundingClientRect()
  const top = lyricCenteredScrollTop(
    container.getBoundingClientRect().top,
    lineRect.top,
    lineRect.height,
    container.clientHeight,
    container.scrollTop,
  )
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top, behavior })
  } else {
    container.scrollTop = top
  }
}

export interface ActiveLineScrollControls {
  manualBrowsing: boolean
  backToCurrentLine: () => void
}

/**
 * Follow the active line with a centered scroll unless the reader is browsing manually.
 *
 * Manual `wheel`, `touchstart` or `pointerdown` input pauses following for `MANUAL_SCROLL_PAUSE_MS`.
 * A track change cancels any manual pause and jumps (`auto` behavior) straight to the active line,
 * or to the top while playback is still before the first timed line.
 */
export function useActiveLineScroll(
  containerRef: RefObject<HTMLDivElement | null>,
  activeIndex: number,
  trackKey?: string,
): ActiveLineScrollControls {
  const previousTrack = useRef<string | undefined>(trackKey)
  const manualScrollAt = useRef<number | null>(null)
  const pauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [manualBrowsing, setManualBrowsing] = useState(false)

  const clearManualState = useCallback(() => {
    if (pauseTimer.current !== null) {
      clearTimeout(pauseTimer.current)
      pauseTimer.current = null
    }
    manualScrollAt.current = null
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onManualScroll = (): void => {
      manualScrollAt.current = Date.now()
      setManualBrowsing(true)
      if (pauseTimer.current !== null) clearTimeout(pauseTimer.current)
      pauseTimer.current = setTimeout(() => {
        pauseTimer.current = null
        manualScrollAt.current = null
        setManualBrowsing(false)
      }, MANUAL_SCROLL_PAUSE_MS)
    }
    const eventNames = ['wheel', 'touchstart', 'pointerdown'] as const
    for (const type of eventNames) {
      container.addEventListener(type, onManualScroll, { passive: true })
    }
    return () => {
      for (const type of eventNames) {
        container.removeEventListener(type, onManualScroll)
      }
      if (pauseTimer.current !== null) {
        clearTimeout(pauseTimer.current)
        pauseTimer.current = null
      }
    }
  }, [containerRef])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const trackChanged = trackKey !== undefined && previousTrack.current !== trackKey
    if (trackChanged) previousTrack.current = trackKey

    if (trackChanged) {
      clearManualState()
      setManualBrowsing(false)
      if (activeIndex < 0) {
        container.scrollTop = 0
        return
      }
      scrollActiveLine(container, 'auto')
      return
    }

    if (activeIndex < 0) return
    const pausedAt = manualScrollAt.current
    if (pausedAt !== null) {
      if (Date.now() - pausedAt < MANUAL_SCROLL_PAUSE_MS) return
      clearManualState()
      setManualBrowsing(false)
    }
    scrollActiveLine(container, preferredScrollBehavior())
  }, [activeIndex, containerRef, trackKey, clearManualState])

  const backToCurrentLine = useCallback(() => {
    clearManualState()
    setManualBrowsing(false)
    if (containerRef.current) scrollActiveLine(containerRef.current, 'auto')
  }, [clearManualState, containerRef])

  return { manualBrowsing, backToCurrentLine }
}
