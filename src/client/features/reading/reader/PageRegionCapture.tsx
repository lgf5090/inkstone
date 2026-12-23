/**
 * The drag-a-rectangle layer over a fixed-layout page.
 *
 * Pointer drag is the quick way. The same rectangle can also be placed, moved (arrows), resized
 * (Alt+arrows) and confirmed (Enter) from the keyboard, because capturing part of a scanned page or a
 * comic panel is a real path into a note, and a pointer-only layer would put it out of reach for
 * keyboard and switch users.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { t } from '../../../lib/i18n'

export interface CaptureRegion {
  x: number
  y: number
  width: number
  height: number
}

interface Rect {
  x: number
  y: number
  x2: number
  y2: number
}

const MIN_REGION = 8
const KEY_STEP = 10

function regionOf(drag: Rect): CaptureRegion {
  return {
    x: Math.min(drag.x, drag.x2),
    y: Math.min(drag.y, drag.y2),
    width: Math.abs(drag.x2 - drag.x),
    height: Math.abs(drag.y2 - drag.y),
  }
}

export interface PageRegionCaptureProps {
  holder: RefObject<HTMLDivElement | null>
  onCapture: (region: CaptureRegion) => void
  onCancel: () => void
}

export function PageRegionCapture({ holder, onCapture, onCancel }: PageRegionCaptureProps) {
  const layer = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<Rect | null>(null)

  // Seed a rectangle in the middle of the page and take focus, so the layer can be operated before any drag.
  useEffect(() => {
    const box = holder.current?.getBoundingClientRect()
    if (box && box.width > 0 && box.height > 0) {
      setDrag({ x: box.width * 0.2, y: box.height * 0.2, x2: box.width * 0.8, y2: box.height * 0.8 })
    }
    layer.current?.focus({ preventScroll: true })
  }, [holder])

  const confirm = () => {
    if (!drag) return
    const region = regionOf(drag)
    if (region.width < MIN_REGION || region.height < MIN_REGION) {
      onCancel()
      return
    }
    onCapture(region)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      confirm()
      return
    }
    const step = KEY_STEP
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    }
    const move = deltas[event.key]
    if (!move || !drag) return
    event.preventDefault()
    const box = holder.current?.getBoundingClientRect()
    const clampX = (value: number): number => Math.max(0, Math.min(box?.width ?? Number.POSITIVE_INFINITY, value))
    const clampY = (value: number): number => Math.max(0, Math.min(box?.height ?? Number.POSITIVE_INFINITY, value))
    if (event.altKey) {
      setDrag({ ...drag, x2: clampX(drag.x2 + move[0]), y2: clampY(drag.y2 + move[1]) })
    } else {
      setDrag({
        x: clampX(drag.x + move[0]), y: clampY(drag.y + move[1]),
        x2: clampX(drag.x2 + move[0]), y2: clampY(drag.y2 + move[1]),
      })
    }
  }

  const pointOf = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const box = holder.current?.getBoundingClientRect()
    if (!box) return null
    return { x: clientX - box.left, y: clientY - box.top }
  }

  const shown = drag ? regionOf(drag) : null
  return (
    <div
      ref={layer}
      tabIndex={0}
      role="application"
      aria-label={t('reading.capture_region')}
      className="absolute inset-0 z-[var(--z-menu)] cursor-crosshair touch-none select-none bg-[color-mix(in_oklab,var(--accent)_8%,transparent)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        const point = pointOf(event.clientX, event.clientY)
        if (!point) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setDrag({ x: point.x, y: point.y, x2: point.x, y2: point.y })
      }}
      onPointerMove={(event) => {
        if (!drag) return
        const point = pointOf(event.clientX, event.clientY)
        if (!point) return
        setDrag({ ...drag, x2: point.x, y2: point.y })
      }}
      onPointerUp={() => {
        if (!drag) return
        const region = regionOf(drag)
        if (region.width < MIN_REGION || region.height < MIN_REGION) {
          onCancel()
          return
        }
        onCapture(region)
      }}
      onPointerCancel={onCancel}
    >
      {shown && (
        <span
          aria-hidden
          className="absolute border border-[var(--accent)] bg-[color-mix(in_oklab,var(--accent)_15%,transparent)]"
          style={{ left: shown.x, top: shown.y, width: shown.width, height: shown.height }}
        />
      )}
    </div>
  )
}