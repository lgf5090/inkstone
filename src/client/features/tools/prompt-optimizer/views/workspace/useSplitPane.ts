import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

const MIN_PCT = 25
const MAX_PCT = 50
const DEFAULT_PCT = 33

function clampPct(value: number): number {
  return Math.min(MAX_PCT, Math.max(MIN_PCT, value))
}

/** Pointer and keyboard resizing for the workspace's two-pane split view. */
export function useSplitPane(initial = 50) {
  const [pct, setPct] = useState(initial)
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRect = useRef<DOMRect | null>(null)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    dragRect.current = rect
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRect.current) return
    const ratio = ((event.clientX - dragRect.current.left) / dragRect.current.width) * 100
    setPct(clampPct(ratio))
  }

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    dragRect.current = null
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    setPct((current) => (
      event.key === 'Home'
        ? MIN_PCT
        : event.key === 'End'
          ? MAX_PCT
          : clampPct(current + (event.key === 'ArrowLeft' ? -1 : 1))
    ))
  }

  return {
    pct,
    containerRef,
    reset: () => setPct(DEFAULT_PCT),
    separatorProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onDoubleClick: () => setPct(DEFAULT_PCT),
      onKeyDown,
      style: { touchAction: 'none' as const },
    },
  }
}