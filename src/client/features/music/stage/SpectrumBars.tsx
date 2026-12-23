/**
 * FFT spectrum bars for the stage pane.
 *
 * The shared equalizer's Web Audio graph feeds the analyser; when a stream is cross-origin and no
 * graph exists the canvas stays empty rather than fabricating motion. Reduced-motion users get one
 * static frame.
 */
import { useEffect, useRef, type ReactElement } from 'react'
import { musicEqualizer } from '../player/eq'
import { useReducedMotion } from './stage-playhead'

const FFT_SIZE = 256
const BAR_COUNT = 48

function draw(canvas: HTMLCanvasElement, values: Uint8Array, level: number): void {
  const context = canvas.getContext('2d')
  if (!context) return
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width <= 0 || height <= 0) return
  const targetWidth = Math.round(width * ratio)
  const targetHeight = Math.round(height * ratio)
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth
    canvas.height = targetHeight
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  const gap = 2
  const barWidth = Math.max(1, (width - gap * (BAR_COUNT - 1)) / BAR_COUNT)
  context.fillStyle = 'currentColor'
  for (let index = 0; index < BAR_COUNT; index += 1) {
    const left = Math.floor((index / BAR_COUNT) ** 1.6 * (FFT_SIZE / 2 - 1))
    const right = Math.max(left + 1, Math.floor(((index + 1) / BAR_COUNT) ** 1.6 * (FFT_SIZE / 2 - 1)))
    let peak = 0
    for (let bin = left; bin < right && bin < values.length; bin += 1) peak = Math.max(peak, values[bin] ?? 0)
    const barHeight = Math.max(1, (peak / 255) * level * height)
    context.globalAlpha = 0.25 + 0.75 * (peak / 255)
    context.fillRect(index * (barWidth + gap), height - barHeight, barWidth, barHeight)
  }
  context.globalAlpha = 1
}

export function SpectrumBars(): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const reducedMotion = useReducedMotion()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const values = new Uint8Array(new ArrayBuffer(FFT_SIZE / 2))
    if (reducedMotion) {
      draw(canvas, values, 0.35)
      return
    }
    let frame = 0
    const tick = (): void => {
      if (musicEqualizer.readSpectrum(values)) draw(canvas, values, 1)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [reducedMotion])

  return <canvas ref={canvasRef} className="music-stage__spectrum" aria-hidden="true" />
}