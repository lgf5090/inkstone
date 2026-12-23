import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { evaluateNode } from '@shared/tools/calculator/graphing/evaluate'
import { containsVariable, plotEquation } from '@shared/tools/calculator/graphing/plot'
import type { GraphNode } from '@shared/tools/calculator/graphing/parser'
import { GRAPH_COLORS, GRAPH_DEFAULT_VIEWPORT, GRAPH_VIEWPORT_LIMIT } from '@shared/tools/calculator/contract'
import type { GraphEquation, GraphLineStyle, GraphViewport, TrigMode } from '@shared/tools/calculator/types'
import { formatGraphNumber } from '@shared/tools/calculator/graphing/analyze'
import { useThemeDark } from '../../../../lib/hooks'
import { calcT } from '../lib/calc-i18n'

const DASH: Record<GraphLineStyle, number[]> = {
  solid: [],
  dot: [2, 5],
  dash: [8, 5],
  dash_dot: [8, 4, 2, 4],
  dash_dot_dot: [8, 4, 2, 4, 2, 4],
}

function niceStep(span: number): number {
  const raw = Math.abs(span) / 8
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const power = Math.floor(Math.log10(raw))
  const base = 10 ** power
  const normalized = raw / base
  const factor = normalized < 1.5 ? 1 : normalized < 3.5 ? 2 : normalized < 7.5 ? 5 : 10
  return factor * base
}

function clampAxis(min: number, max: number, fallbackMin: number, fallbackMax: number): [number, number] {
  const minSpan = 1e-6
  const clamp = (value: number) => Math.min(GRAPH_VIEWPORT_LIMIT, Math.max(-GRAPH_VIEWPORT_LIMIT, value))
  let low = Number.isFinite(min) ? clamp(min) : fallbackMin
  let high = Number.isFinite(max) ? clamp(max) : fallbackMax
  if (high - low < minSpan) {
    if (low > GRAPH_VIEWPORT_LIMIT - minSpan) low = GRAPH_VIEWPORT_LIMIT - minSpan
    high = Math.min(GRAPH_VIEWPORT_LIMIT, low + minSpan)
  }
  return [low, high]
}

function clampViewport(viewport: GraphViewport): GraphViewport {
  const [xMin, xMax] = clampAxis(viewport.xMin, viewport.xMax, GRAPH_DEFAULT_VIEWPORT.xMin, GRAPH_DEFAULT_VIEWPORT.xMax)
  const [yMin, yMax] = clampAxis(viewport.yMin, viewport.yMax, GRAPH_DEFAULT_VIEWPORT.yMin, GRAPH_DEFAULT_VIEWPORT.yMax)
  return { xMin, xMax, yMin, yMax }
}

function traceTarget(node: GraphNode): GraphNode | null {
  if (node.kind === 'relation') {
    if (node.op === '=' && node.left.kind === 'variable' && node.left.name === 'y' && !containsVariable(node.right, 'y')) {
      return node.right
    }
    return null
  }
  return node
}

function cssToken(element: HTMLElement, name: string, fallback: string): string {
  const value = getComputedStyle(element).getPropertyValue(name).trim()
  return value || fallback
}

export function GraphCanvas({
  plots,
  viewport,
  variables,
  trigMode,
  lineWidth,
  theme,
  tracing,
  onViewportChange,
  onToggleTracing,
  onReady,
}: {
  plots: { equation: GraphEquation; node: GraphNode }[]
  viewport: GraphViewport
  variables: Record<string, number>
  trigMode: TrigMode
  lineWidth: number
  theme: 'light' | 'match_app'
  tracing: boolean
  onViewportChange: (viewport: GraphViewport) => void
  onToggleTracing: () => void
  onReady?: (canvas: HTMLCanvasElement | null) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const traceCanvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 640, height: 480 })
  const appDark = useThemeDark()
  const actualTheme = theme === 'light' ? 'light' : appDark ? 'dark' : 'light'
  const [trace, setTrace] = useState<{ x: number; y: number; equationId: string } | null>(null)
  const [draftViewport, setDraftViewport] = useState<GraphViewport | null>(null)
  const activeViewport = draftViewport ?? viewport
  const viewportRef = useRef(activeViewport)
  viewportRef.current = activeViewport
  const onViewportChangeRef = useRef(onViewportChange)
  onViewportChangeRef.current = onViewportChange
  const dragRef = useRef<{
    x: number
    y: number
    viewport: GraphViewport
    width: number
    height: number
    latest: GraphViewport | null
    raf: number | null
  } | null>(null)

  const width = Math.max(1, Math.floor(size.width))
  const height = Math.max(1, Math.floor(size.height))

  const geometries = useMemo(
    () => plots.map((plot) => ({
      plot,
      geometry: plotEquation(plot.node, activeViewport, { width, height, variables, trigMode }),
    })),
    [plots, activeViewport, variables, trigMode, width, height],
  )

  useEffect(() => {
    onReady?.(canvasRef.current)
    return () => onReady?.(null)
  }, [onReady])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      const rect = element.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) setSize({ width: rect.width, height: rect.height })
    })
    observer.observe(element)
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) setSize({ width: rect.width, height: rect.height })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const traceCanvas = traceCanvasRef.current
    if (!canvas || !traceCanvas) return
    const dpr = window.devicePixelRatio || 1
    for (const target of [canvas, traceCanvas]) {
      target.width = Math.floor(width * dpr)
      target.height = Math.floor(height * dpr)
      target.style.width = `${width}px`
      target.style.height = `${height}px`
    }
  }, [width, height])

  useEffect(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !container || !context) return
    const dpr = window.devicePixelRatio || 1
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    const background = cssToken(container, '--bg-base', 'Canvas')
    const foreground = cssToken(container, '--text-tertiary', 'CanvasText')
    const axisColor = cssToken(container, '--border-strong', 'GrayText')
    const gridColor = cssToken(container, '--border-subtle', 'GrayText')

    const xSpan = activeViewport.xMax - activeViewport.xMin
    const ySpan = activeViewport.yMax - activeViewport.yMin
    const toScreenX = (x: number) => ((x - activeViewport.xMin) / xSpan) * width
    const toScreenY = (y: number) => height - ((y - activeViewport.yMin) / ySpan) * height

    context.fillStyle = background
    context.fillRect(0, 0, width, height)
    context.save()
    context.beginPath()
    context.rect(0, 0, width, height)
    context.clip()

    const stepX = niceStep(xSpan)
    const stepY = niceStep(ySpan)
    context.strokeStyle = gridColor
    context.lineWidth = 1
    context.beginPath()
    for (let x = Math.ceil(activeViewport.xMin / stepX) * stepX; x <= activeViewport.xMax; x += stepX) {
      const sx = toScreenX(x)
      context.moveTo(sx, 0)
      context.lineTo(sx, height)
    }
    for (let y = Math.ceil(activeViewport.yMin / stepY) * stepY; y <= activeViewport.yMax; y += stepY) {
      const sy = toScreenY(y)
      context.moveTo(0, sy)
      context.lineTo(width, sy)
    }
    context.stroke()

    context.strokeStyle = axisColor
    context.lineWidth = 1.2
    context.beginPath()
    if (activeViewport.xMin <= 0 && activeViewport.xMax >= 0) {
      const sx = toScreenX(0)
      context.moveTo(sx, 0)
      context.lineTo(sx, height)
    }
    if (activeViewport.yMin <= 0 && activeViewport.yMax >= 0) {
      const sy = toScreenY(0)
      context.moveTo(0, sy)
      context.lineTo(width, sy)
    }
    context.stroke()

    context.fillStyle = foreground
    context.font = '11px ui-sans-serif, system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    for (let x = Math.ceil(activeViewport.xMin / stepX) * stepX; x <= activeViewport.xMax; x += stepX) {
      if (Math.abs(x) < 1e-10) continue
      context.fillText(formatGraphNumber(x, 4), toScreenX(x), toScreenY(0) + 4)
    }
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    for (let y = Math.ceil(activeViewport.yMin / stepY) * stepY; y <= activeViewport.yMax; y += stepY) {
      if (Math.abs(y) < 1e-10) continue
      context.fillText(formatGraphNumber(y, 4), toScreenX(0) - 5, toScreenY(y))
    }

    for (const { plot, geometry } of geometries) {
      const color = GRAPH_COLORS[plot.equation.colorIndex % GRAPH_COLORS.length]
      if (geometry.cells.length > 0) {
        context.fillStyle = `${color}22`
        for (const cell of geometry.cells) {
          const sx = toScreenX(cell.x)
          const sy = toScreenY(cell.y + cell.height)
          context.fillRect(sx, sy, Math.max(1, (cell.width / xSpan) * width + 1), Math.max(1, (cell.height / ySpan) * height + 1))
        }
      }
      context.strokeStyle = color
      context.lineWidth = lineWidth
      context.setLineDash(DASH[plot.equation.lineStyle])
      context.lineJoin = 'round'
      context.lineCap = 'round'
      for (const curve of geometry.curves) {
        context.beginPath()
        let started = false
        for (const point of curve) {
          const sx = toScreenX(point.x)
          const sy = toScreenY(point.y)
          if (!started) {
            context.moveTo(sx, sy)
            started = true
          } else context.lineTo(sx, sy)
        }
        context.stroke()
      }
      if (geometry.segments.length > 0) {
        context.beginPath()
        for (const segment of geometry.segments) {
          context.moveTo(toScreenX(segment.x1), toScreenY(segment.y1))
          context.lineTo(toScreenX(segment.x2), toScreenY(segment.y2))
        }
        context.stroke()
      }
      context.setLineDash([])
    }
    context.restore()
  }, [geometries, activeViewport, width, height, lineWidth, actualTheme])

  useEffect(() => {
    const canvas = traceCanvasRef.current
    const container = containerRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !container || !context) return
    const dpr = window.devicePixelRatio || 1
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    context.clearRect(0, 0, width, height)
    if (!trace) return
    const foreground = cssToken(container, '--text-tertiary', 'CanvasText')
    const xSpan = activeViewport.xMax - activeViewport.xMin
    const ySpan = activeViewport.yMax - activeViewport.yMin
    const sx = ((trace.x - activeViewport.xMin) / xSpan) * width
    const sy = height - ((trace.y - activeViewport.yMin) / ySpan) * height
    context.strokeStyle = foreground
    context.lineWidth = 1
    context.setLineDash([3, 3])
    context.beginPath()
    context.moveTo(sx, 0)
    context.lineTo(sx, height)
    context.moveTo(0, sy)
    context.lineTo(width, sy)
    context.stroke()
    context.setLineDash([])
    context.fillStyle = foreground
    context.beginPath()
    context.arc(sx, sy, 4, 0, Math.PI * 2)
    context.fill()
  }, [trace, activeViewport, width, height, actualTheme])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (event: WheelEvent) => {
      if (dragRef.current) return
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const current = viewportRef.current
      const px = (event.clientX - rect.left) / rect.width
      const py = 1 - (event.clientY - rect.top) / rect.height
      const factor = event.deltaY > 0 ? 1.15 : 1 / 1.15
      const x = current.xMin + px * (current.xMax - current.xMin)
      const y = current.yMin + py * (current.yMax - current.yMin)
      onViewportChangeRef.current(clampViewport({
        xMin: x - (x - current.xMin) * factor,
        xMax: x + (current.xMax - x) * factor,
        yMin: y - (y - current.yMin) * factor,
        yMax: y + (current.yMax - y) * factor,
      }))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [])

  const updateTrace = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!tracing) {
      setTrace(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    const current = viewportRef.current
    const x = current.xMin + (px / rect.width) * (current.xMax - current.xMin)
    let best: { x: number; y: number; equationId: string } | null = null
    let bestDistance = 20
    for (const plot of plots) {
      const target = traceTarget(plot.node)
      if (!target) continue
      const y = evaluateNode(target, { x, vars: variables, trigMode })
      if (!Number.isFinite(y)) continue
      const sy = rect.height - ((y - current.yMin) / (current.yMax - current.yMin)) * rect.height
      const distance = Math.abs(sy - py)
      if (distance < bestDistance) {
        bestDistance = distance
        best = { x, y, equationId: plot.equation.id }
      }
    }
    setTrace(best)
  }

  const finishDrag = (commit: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    if (drag.raf !== null) cancelAnimationFrame(drag.raf)
    if (commit && drag.latest) onViewportChangeRef.current(clampViewport(drag.latest))
    setDraftViewport(null)
  }

  return (
    <div
      ref={containerRef}
      data-code-theme={actualTheme}
      className="relative h-full min-h-[280px] w-full touch-none overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)]"
    >
      <canvas
        ref={canvasRef}
        data-testid="calculator-graph-canvas"
        tabIndex={0}
        aria-label={calcT('tools.calculator.a11y.graph_canvas')}
        className="block h-full w-full cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          const rect = event.currentTarget.getBoundingClientRect()
          dragRef.current = {
            x: event.clientX,
            y: event.clientY,
            viewport: viewportRef.current,
            width: rect.width,
            height: rect.height,
            latest: null,
            raf: null,
          }
          setTrace(null)
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current
          if (drag) {
            if (drag.width <= 0 || drag.height <= 0) return
            const dx = (event.clientX - drag.x) / drag.width
            const dy = (event.clientY - drag.y) / drag.height
            const xSpan = drag.viewport.xMax - drag.viewport.xMin
            const ySpan = drag.viewport.yMax - drag.viewport.yMin
            drag.latest = {
              xMin: drag.viewport.xMin - dx * xSpan,
              xMax: drag.viewport.xMax - dx * xSpan,
              yMin: drag.viewport.yMin + dy * ySpan,
              yMax: drag.viewport.yMax + dy * ySpan,
            }
            if (drag.raf === null) {
              drag.raf = requestAnimationFrame(() => {
                const currentDrag = dragRef.current
                if (!currentDrag) return
                currentDrag.raf = null
                if (currentDrag.latest) setDraftViewport(clampViewport(currentDrag.latest))
              })
            }
            return
          }
          updateTrace(event)
        }}
        onPointerUp={() => finishDrag(true)}
        onPointerCancel={() => finishDrag(false)}
        onPointerLeave={() => {
          if (!dragRef.current) setTrace(null)
        }}
        onKeyDown={(event) => {
          const current = viewportRef.current
          const xStep = (current.xMax - current.xMin) / 20
          const yStep = (current.yMax - current.yMin) / 20
          if (event.key === 'ArrowLeft') { event.preventDefault(); onViewportChange(clampViewport({ ...current, xMin: current.xMin - xStep, xMax: current.xMax - xStep })) }
          else if (event.key === 'ArrowRight') { event.preventDefault(); onViewportChange(clampViewport({ ...current, xMin: current.xMin + xStep, xMax: current.xMax + xStep })) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); onViewportChange(clampViewport({ ...current, yMin: current.yMin + yStep, yMax: current.yMax + yStep })) }
          else if (event.key === 'ArrowDown') { event.preventDefault(); onViewportChange(clampViewport({ ...current, yMin: current.yMin - yStep, yMax: current.yMax - yStep })) }
          else if (event.key === '+' || event.key === '=') {
            event.preventDefault()
            const cx = (current.xMin + current.xMax) / 2
            const cy = (current.yMin + current.yMax) / 2
            onViewportChange(clampViewport({
              xMin: cx - (current.xMax - current.xMin) * 0.45,
              xMax: cx + (current.xMax - current.xMin) * 0.45,
              yMin: cy - (current.yMax - current.yMin) * 0.45,
              yMax: cy + (current.yMax - current.yMin) * 0.45,
            }))
          } else if (event.key === '-') {
            event.preventDefault()
            const cx = (current.xMin + current.xMax) / 2
            const cy = (current.yMin + current.yMax) / 2
            onViewportChange(clampViewport({
              xMin: cx - (current.xMax - current.xMin) / 0.9 / 2,
              xMax: cx + (current.xMax - current.xMin) / 0.9 / 2,
              yMin: cy - (current.yMax - current.yMin) / 0.9 / 2,
              yMax: cy + (current.yMax - current.yMin) / 0.9 / 2,
            }))
          } else if (event.key.toLowerCase() === 't') { event.preventDefault(); onToggleTracing() }
          else if (event.key === 'Home') { event.preventDefault(); onViewportChange({ ...GRAPH_DEFAULT_VIEWPORT }) }
        }}
      />
      <canvas
        ref={traceCanvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 block h-full w-full"
      />
      {plots.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[length:var(--text-13)] text-[var(--text-tertiary)]">
          {calcT('tools.calculator.graph.graph_empty')}
        </div>
      )}
      {trace && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute left-2 top-2 rounded-[var(--r-sm)] bg-[var(--bg-overlay)]/90 px-2 py-1 text-[length:var(--text-11)] tabular-nums text-[var(--text-secondary)] shadow-sm"
        >
          ({formatGraphNumber(trace.x, 4)}, {formatGraphNumber(trace.y, 4)})
        </div>
      )}
    </div>
  )
}