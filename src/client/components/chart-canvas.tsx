/**
 * One chart.js canvas, with the housekeeping every chart in the app shares.
 *
 * The library already ships for note charts, so this is the second caller of the same dependency rather
 * than a second rendering engine. Three things belong here and nowhere else: the import is deferred until
 * a chart is actually drawn (a reader who never opens a screen with a chart never downloads it), the
 * colours come from the accent and the theme through the one palette the note charts use, and the chart is
 * destroyed with its effect — one left behind keeps its resize observer and repaints off screen.
 *
 * The canvas is an image to a screen reader, so `label` has to say what the picture shows. A chart drawn
 * beside a list of the same numbers gets away with naming the picture; one that stands alone has to carry
 * the numbers in its label.
 */
import { useEffect, useRef } from 'react'
import type { ChartConfiguration, ChartType } from 'chart.js'
import { chartPalette } from '../lib/markdown/chart'
import type { ChartPalette } from '../lib/markdown/chart/accent'
import { chartIdentityPalette } from '../lib/markdown/chart/accent'
import { useThemeDark } from '../lib/hooks'

export interface ChartColors {
  /** The accent's generated ramp, always at least one entry long — series never need a literal fallback. */
  palette: ChartPalette
  identities: string[]
  text: string
  grid: string
}

/** A translucent fill for an area series, from the opaque hex the palette hands out. */
export function withAlpha(color: string, alpha: number): string {
  if (!color.startsWith('#') || color.length !== 7) return color
  return `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`
}

/** The live chart's driving surface; kept structural so the deferred import needs no concrete Chart type. */
interface LiveChart {
  data: unknown
  update: (mode: 'none') => void
  destroy: () => void
  resize: () => void
}

function readColors(dark: boolean): ChartColors {
  const styles = getComputedStyle(document.documentElement)
  return {
    palette: chartPalette(dark),
    identities: chartIdentityPalette(dark),
    text: styles.getPropertyValue('--text-quaternary').trim() || '#888',
    grid: styles.getPropertyValue('--border-subtle').trim() || 'transparent',
  }
}

/**
 * `build` is memoised by the caller on the data it closes over, which is what makes this effect re-run when
 * the window or the grouping changes rather than on every render. `K` is read off that builder, so a caller
 * may hand back the chart-specific options its own type carries — a doughnut's `cutout` is not in the
 * shared option set, and widening the config to every chart type here would have thrown that away.
 */
export function ChartCanvas<K extends ChartType>({ height, label, build, structureKey }: {
  height: string
  label: string
  build: (colors: ChartColors) => ChartConfiguration<K>
  /** Opts into the data channel: it must change only when the chart's shape or theme does, never on a refresh. */
  structureKey?: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const chartRef = useRef<LiveChart | null>(null)
  const buildRef = useRef(build)
  const dark = useThemeDark()

  useEffect(() => { buildRef.current = build }, [build])

  // Recreate only when the structure signature or the theme changes. A caller that omits structureKey keeps
  // the original rule — build changes rebuild — so every other screen is untouched.
  const recreateKey = structureKey ?? build
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    let observer: ResizeObserver | null = null
    let cancelled = false
    void import('chart.js/auto').then(({ default: Chart }) => {
      if (cancelled || !canvas.current) return
      const colors = readColors(dark)
      // Drawing is the one thing here that can fail on its own — a context that cannot be had, a library
      // that will not load — and the numbers above it are what the reader came for. Best-effort, then.
      try {
        const chart = new Chart(canvas.current, buildRef.current(colors)) as LiveChart
        chartRef.current = chart
        // A chart laid out while its column was still zero-width keeps that width forever, because
        // Chart.js watches the window rather than the box it was put in. The observer makes the first
        // real layout (and every later panel resize) reach the chart.
        const host = canvas.current.parentElement ?? canvas.current
        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => chartRef.current?.resize())
          observer.observe(host)
        }
      } catch {
        // A chart that refused to draw leaves its list of numbers beside it, which is the same answer.
        chartRef.current = null
      }
    })
    return () => {
      cancelled = true
      observer?.disconnect()
      chartRef.current?.destroy()
      chartRef.current = null
    }
  }, [recreateKey, dark])

  // The data channel: a fresh build with the same structure replaces only the datasets, no destroy/recreate,
  // so an auto refresh keeps its chart.js instance and its resize observer.
  useEffect(() => {
    if (structureKey === undefined || !chartRef.current) return
    chartRef.current.data = buildRef.current(readColors(dark)).data
    chartRef.current.update('none')
  }, [build, structureKey, dark])

  return (
    <div className={height}>
      <canvas ref={canvas} aria-label={label} role="img" />
    </div>
  )
}
