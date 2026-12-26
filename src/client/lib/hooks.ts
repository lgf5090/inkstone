import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { relativeTime } from './time'

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  )
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = () => setMatches(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [query])
  return matches
}

export function usePointerSession(): (event: ReactPointerEvent<Element>, handlers: {
  onMove: (event: PointerEvent) => void
  onCommit: (event: PointerEvent) => void
  onCancel?: () => void
}) => void {
  const cancelRef = useRef<(() => void) | null>(null)
  const removeRef = useRef<(() => void) | null>(null)
  const handlersRef = useRef<{
    onMove: (event: PointerEvent) => void
    onCommit: (event: PointerEvent) => void
    onCancel?: () => void
  } | null>(null)

  const start = useCallback((event: ReactPointerEvent<Element>, handlers: {
    onMove: (event: PointerEvent) => void
    onCommit: (event: PointerEvent) => void
    onCancel?: () => void
  }) => {
    cancelRef.current?.()
    handlersRef.current = handlers
    const pointerId = event.pointerId
    let active = true
    const cleanup = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', key)
      cancelRef.current = null
      removeRef.current = null
      handlersRef.current = null
    }
    const finish = (commit: boolean, pointerEvent: PointerEvent): void => {
      if (!active) return
      active = false
      const current = handlersRef.current
      cleanup()
      if (commit) current?.onCommit(pointerEvent)
      else current?.onCancel?.()
    }
    const move = (moveEvent: PointerEvent): void => {
      if (active && moveEvent.pointerId === pointerId) handlersRef.current?.onMove(moveEvent)
    }
    const up = (upEvent: PointerEvent): void => { if (upEvent.pointerId === pointerId) finish(true, upEvent) }
    const onPointerCancel = (cancelEvent: PointerEvent): void => { if (cancelEvent.pointerId === pointerId) finish(false, cancelEvent) }
    const key = (keyEvent: KeyboardEvent): void => { if (keyEvent.key === 'Escape') finish(false, new PointerEvent('pointercancel')) }
    const cancelActive = (): void => finish(false, new PointerEvent('pointercancel'))
    cancelRef.current = cancelActive
    removeRef.current = cleanup
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', key)
  }, [])

  useEffect(() => () => { removeRef.current?.() }, [])
  return start
}

/** True only for precise-pointer devices that can hover; touch tablets keep hover-only actions visible. */
export function useCanHover(): boolean {
  return useMediaQuery('(hover: hover) and (pointer: fine)')
}

import { BREAKPOINT_DESKTOP_PX, BREAKPOINT_TABLET_PX, TOUCH_LANDSCAPE_MAX_HEIGHT_PX } from './layout-breakpoints'

export type Breakpoint = 'mobile' | 'tablet' | 'desktop'

export function useBreakpoint(): Breakpoint {
  const wide = useMediaQuery(`(min-width: ${BREAKPOINT_DESKTOP_PX}px)`)
  const medium = useMediaQuery(`(min-width: ${BREAKPOINT_TABLET_PX}px)`)
  const touchLandscape = useMediaQuery(`(pointer: coarse) and (max-height: ${TOUCH_LANDSCAPE_MAX_HEIGHT_PX}px) and (max-width: ${BREAKPOINT_DESKTOP_PX - 1}px)`)
  return touchLandscape ? 'mobile' : wide ? 'desktop' : medium ? 'tablet' : 'mobile'
}


export function useDebounced<T>(value: T, delay: number, resetKey?: unknown): T {
  const [debounced, setDebounced] = useState<{ key: unknown; value: T }>({ key: resetKey, value })
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced({ key: resetKey, value }), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay, resetKey])
  // A caller that names what the value belongs to gets the live value the moment that changes, rather
  // than the last one debounced for something else: a show that opens must present the deck its note
  // has now, not the empty deck the closed overlay was holding.
  return debounced.key === resetKey ? debounced.value : value
}

/**
 * The draft half of a filter box: what the reader has typed stays here, and only the settled text is
 * handed to `commit`, so one keystroke does not re-filter a whole listing.
 *
 * The other direction needs a guard, and this is the reason the hook exists rather than a plain
 * `useDebounced` at the call site. A commit leaves this box, and the value it produced comes back as a
 * new `external` on some later render — through a store that answers after a request, or through a
 * parent that re-renders on its own schedule. Adopting that echo unconditionally would overwrite the
 * draft with the text as it was when the commit left, dropping every character typed in between. So an
 * incoming value is adopted only when it is not the one this box last committed, which still lets a
 * query set elsewhere — switching views, clearing filters, another panel — win over the draft.
 */
export function useDebouncedDraft(external: string, commit: (next: string) => void, delay: number) {
  const [draft, setDraft] = useState(external)
  const committed = useRef(external)
  const commitNow = useEvent(commit)
  useEffect(() => {
    if (external === committed.current) return
    committed.current = external
    setDraft(external)
  }, [external])
  const settled = useDebounced(draft, delay)
  useEffect(() => {
    if (settled === external || settled === committed.current) return
    committed.current = settled
    commitNow(settled)
  }, [settled, external, commitNow])
  return { draft, setDraft }
}


export function useRelativeTime(timestamp: number, enabled = true): string {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!enabled || !Number.isFinite(timestamp) || !timestamp) return
    const elapsed = Math.abs(Date.now() - timestamp)
    const delay = Math.max(1_000, 60_000 - (elapsed % 60_000))
    const timer = window.setTimeout(() => setTick((value) => value + 1), delay)
    return () => window.clearTimeout(timer)
  }, [enabled, tick, timestamp])
  return relativeTime(timestamp)
}

/**
 * A clock safe to keep in a dependency list: it only changes on a tick boundary,
 * so a caller that re-renders on pointer movement does not re-derive its inputs.
 */
export function useNow(intervalMs = 60_000, enabled = true): number {
  const interval = Number.isFinite(intervalMs) ? Math.max(1_000, Math.floor(intervalMs)) : 60_000
  const [slot, setSlot] = useState(() => Math.floor(Date.now() / interval))
  useEffect(() => {
    if (!enabled) return
    const current = Math.floor(Date.now() / interval)
    if (current !== slot) {
      setSlot(current)
      return
    }
    const timer = window.setTimeout(() => setSlot(slot + 1), Math.max(1, (slot + 1) * interval - Date.now()))
    return () => window.clearTimeout(timer)
  }, [enabled, interval, slot])
  return slot * interval
}


export function useEvent<T extends (...args: never[]) => unknown>(handler: T): T {
  const ref = useRef(handler)
  useEffect(() => {
    ref.current = handler
  })
  return useCallback(((...args: never[]) => ref.current(...args)) as T, [])
}

export function useOnlineStatus(onChange: (online: boolean) => void): void {
  const handler = useEvent(onChange)
  useEffect(() => {
    const online = () => handler(true)
    const offline = () => handler(false)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
    }
  }, [handler])
}


export function useResizeObserver<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  onResize: (rect: DOMRectReadOnly) => void,
): void {
  const handler = useEvent(onResize)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) handler(entry.contentRect)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, handler])
}


export function useThemeDark(): boolean {
  const [isDark, setIsDark] = useState(() => (document.documentElement.dataset.theme ?? 'dark') === 'dark')
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark((document.documentElement.dataset.theme ?? 'dark') === 'dark')
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return isDark
}
