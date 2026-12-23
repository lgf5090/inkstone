import { useCallback, useEffect, useId, useRef } from 'react'
import { hslToRgb, rgbToHex } from '@shared/tools/color/spaces'
import { t } from '../../../../lib/i18n'
import { drawWheel } from '../lib/color-wheel'

export interface ColorWheelProps {
  hue: number // 0-360
  saturation: number // 0-100
  lightness?: number // 0-100, default 50
  size?: number
  onChange: (hue: number, saturation: number) => void
  disabled?: boolean
}

export function ColorWheel({
  hue,
  saturation,
  lightness = 50,
  size = 240,
  onChange,
  disabled = false,
}: ColorWheelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const isDraggingRef = useRef(false)
  const hintId = useId()

  // Draw the circular color disk on canvas
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    // One paint per frame: dragging the lightness slider changes it once per step, and the field only
    // needs the value that is current when the browser actually draws.
    const frame = requestAnimationFrame(() => drawWheel(canvas, size, lightness))
    return () => cancelAnimationFrame(frame)
  }, [size, lightness])

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      const cx = rect.width / 2
      const cy = rect.height / 2
      const dx = clientX - rect.left - cx
      const dy = clientY - rect.top - cy

      let angle = Math.atan2(dy, dx) * (180 / Math.PI)
      if (angle < 0) angle += 360

      const maxR = rect.width / 2 - 2
      const sat = Math.min(100, Math.max(0, (Math.hypot(dx, dy) / maxR) * 100))

      onChange(Math.round(angle), Math.round(sat))
    },
    [onChange],
  )

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return
    isDraggingRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
    updateFromPointer(e.clientX, e.clientY)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || disabled) return
    updateFromPointer(e.clientX, e.clientY)
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingRef.current = false
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // Best effort: the pointer capture may already be gone (pointer cancelled or released off-element).
    }
  }

  // Accessible keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const step = e.shiftKey ? 10 : 2
    let nextHue = hue
    let nextSat = saturation

    switch (e.key) {
      case 'ArrowLeft':
        nextHue = (hue - step + 360) % 360
        e.preventDefault()
        break
      case 'ArrowRight':
        nextHue = (hue + step) % 360
        e.preventDefault()
        break
      case 'ArrowUp':
        nextSat = Math.min(100, saturation + step)
        e.preventDefault()
        break
      case 'ArrowDown':
        nextSat = Math.max(0, saturation - step)
        e.preventDefault()
        break
      default:
        return
    }

    onChange(Math.round(nextHue), Math.round(nextSat))
  }

  // Thumb position
  const cx = size / 2
  const cy = size / 2
  const maxR = size / 2 - 2
  const rad = (hue * Math.PI) / 180
  const dist = (saturation / 100) * maxR
  const thumbX = cx + dist * Math.cos(rad)
  const thumbY = cy + dist * Math.sin(rad)
  const currentColorHex = rgbToHex(hslToRgb({ h: hue, s: saturation, l: lightness }), true)

  return (
    <>
      {/* This is a two-dimensional control; the single slider value tracks hue and the hint names the
          vertical axis so screen readers announce both axes. */}
      <span id={hintId} className="sr-only">
        {t('tools.color.studio.color_wheel_hint')}
      </span>
      <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={t('tools.color.studio.color_wheel')}
      aria-describedby={hintId}
      aria-disabled={disabled || undefined}
      aria-valuenow={Math.round(hue)}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuetext={t('tools.color.studio.color_wheel_value', {
        hue: Math.round(hue),
        saturation: Math.round(saturation),
      })}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      style={{ width: size, height: size }}
      className="relative select-none touch-none rounded-full cursor-crosshair focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
    >
      <canvas
        ref={canvasRef}
        style={{ width: size, height: size }}
        className="rounded-full shadow-inner pointer-events-none"
      />
      {/* Thumb handle */}
      <div
        style={{
          left: `${thumbX}px`,
          top: `${thumbY}px`,
          backgroundColor: currentColorHex,
        }}
        className="absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full border-2 border-white shadow-[0_2px_6px_rgba(0,0,0,0.4)] pointer-events-none transition-transform duration-75"
      />
      </div>
    </>
  )
}
