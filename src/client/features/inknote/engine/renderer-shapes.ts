/** Ink strokes, shapes and text box painting for Inknote canvases. */
import { paperSurfaceFor } from '@shared/inknote/color'
import { INKNOTE_PAGE_HEIGHT, INKNOTE_PAGE_WIDTH } from '@shared/inknote/constants'
import type { InknotePaper, InknoteShapeKind, InknoteStroke, InknoteTextBox } from '@shared/inknote/types'
import { fromContentPoint, type ContentMetrics, type Point } from '../../../lib/inknote/geometry'
import { HIGHLIGHTER_ALPHA, HIGHLIGHTER_WIDTH_FACTOR, strokeBaseWidth, strokeWidthAt, traceHighlighterPath, traceSmoothPath } from '../../../lib/inknote/stroke-math'
import { layoutTextBox } from '../../../lib/inknote/text-layout'
import { displayRatio } from './renderer-constants'

const TEXT_HIGHLIGHT_ALPHA = 0.45
const TEXT_LINE_BOX_FACTOR = 1.18

/**
 * Paint one committed stroke. Stroke points live in content units; the width stored beside them is
 * also in content units, so both are mapped back to the paper before canvas calls are made.
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InknoteStroke,
  metrics: ContentMetrics,
  paper: InknotePaper,
): void {
  if (!stroke.points.length && !stroke.shape) return
  const points = stroke.points.map((point) => fromContentPoint(point, metrics))
  const width = Math.max(1.4, stroke.width * displayRatio(metrics))
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (stroke.shape) {
    drawShape(ctx, stroke.shape, points, stroke.color, width, stroke.fill)
    ctx.restore()
    return
  }
  if (points.length === 1) {
    if (stroke.tool === 'highlighter') {
      const surface = paperSurfaceFor(paper.color)
      ctx.globalAlpha = HIGHLIGHTER_ALPHA
      ctx.globalCompositeOperation = surface.dark ? 'source-over' : 'multiply'
      drawDot(ctx, points[0]!, stroke.color, width * HIGHLIGHTER_WIDTH_FACTOR)
    } else {
      drawDot(ctx, points[0]!, stroke.color, width)
    }
    ctx.restore()
    return
  }
  if (stroke.tool === 'highlighter') {
    const surface = paperSurfaceFor(paper.color)
    ctx.globalAlpha = HIGHLIGHTER_ALPHA
    ctx.globalCompositeOperation = surface.dark ? 'source-over' : 'multiply'
    ctx.strokeStyle = stroke.color
    ctx.lineWidth = width * HIGHLIGHTER_WIDTH_FACTOR
    traceHighlighterPath(ctx, points)
    ctx.stroke()
    ctx.restore()
    return
  }
  if (stroke.style !== 'normal') {
    drawStyledStroke(ctx, points, stroke.style, width, stroke.color)
    ctx.restore()
    return
  }
  if (stroke.tool === 'ballpen') {
    ctx.strokeStyle = stroke.color
    ctx.lineWidth = width
    traceSmoothPath(ctx, points)
    ctx.stroke()
    ctx.restore()
    return
  }

  let pressureSum = 0
  for (const point of points) pressureSum += point.p
  const averagePressure = Math.max(0.3, Math.min(1, pressureSum / points.length))
  const baseWidth = strokeBaseWidth(width, averagePressure)
  ctx.strokeStyle = stroke.color
  for (let index = 0; index < points.length - 1; index++) {
    const start = points[index]!
    const end = points[index + 1]!
    const progress = (index + 0.5) / (points.length - 1)
    const pressure = ((start.p ?? 1) + (end.p ?? 1)) / 2
    ctx.lineWidth = strokeWidthAt(baseWidth, progress, pressure)
    ctx.beginPath()
    ctx.moveTo(start.x, start.y)
    ctx.lineTo(end.x, end.y)
    ctx.stroke()
  }
  ctx.restore()
}

function drawStyledStroke(
  ctx: CanvasRenderingContext2D,
  points: readonly Point[],
  style: InknoteStroke['style'],
  width: number,
  color: string,
): void {
  ctx.strokeStyle = color
  if (style === 'dashed') {
    ctx.setLineDash([14, 9])
    ctx.lineWidth = width
    traceSmoothPath(ctx, points)
    ctx.stroke()
  } else if (style === 'dotted') {
    ctx.setLineDash([0.4, 11])
    ctx.lineWidth = Math.max(1.8, width * 1.25)
    traceSmoothPath(ctx, points)
    ctx.stroke()
  } else if (style === 'pencil') {
    ctx.setLineDash([1.6, 2.1])
    ctx.globalAlpha = 0.5
    ctx.lineWidth = width * 1.15
    traceSmoothPath(ctx, points)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 0.85
    ctx.lineWidth = Math.max(1, width * 0.8)
    traceSmoothPath(ctx, points)
    ctx.stroke()
    ctx.globalAlpha = 1
  } else if (style === 'brush') {
    const passes: ReadonlyArray<readonly [number, number]> = [
      [width * 2.6, 0.1],
      [width * 1.8, 0.18],
      [width * 1.2, 0.42],
      [width, 0.92],
    ]
    for (const [passWidth, alpha] of passes) {
      ctx.globalAlpha = alpha
      ctx.lineWidth = passWidth
      traceSmoothPath(ctx, points)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
  ctx.setLineDash([])
}

function drawDot(ctx: CanvasRenderingContext2D, point: Point, color: string, width: number): void {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(point.x, point.y, Math.max(0.4, width / 2), 0, Math.PI * 2)
  ctx.fill()
}

/** Draw a shape primitive given display-coordinate points. */
export function drawShape(
  ctx: CanvasRenderingContext2D,
  kind: InknoteShapeKind,
  points: readonly Point[],
  color: string,
  width: number,
  fill?: string | null,
): void {
  if (points.length < 2) return
  const first = points[0]!
  const second = points[1]!
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, width)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const finishClosed = () => {
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill()
    }
    ctx.stroke()
  }
  ctx.beginPath()

  if (kind === 'line' || kind === 'arrow') {
    ctx.moveTo(first.x, first.y)
    ctx.lineTo(second.x, second.y)
    ctx.stroke()
    if (kind === 'arrow') {
      const angle = Math.atan2(second.y - first.y, second.x - first.x)
      const length = Math.min(26, Math.hypot(second.x - first.x, second.y - first.y) * 0.3)
      ctx.beginPath()
      ctx.moveTo(second.x, second.y)
      ctx.lineTo(second.x - length * Math.cos(angle - 0.5), second.y - length * Math.sin(angle - 0.5))
      ctx.moveTo(second.x, second.y)
      ctx.lineTo(second.x - length * Math.cos(angle + 0.5), second.y - length * Math.sin(angle + 0.5))
      ctx.stroke()
    }
  } else if (kind === 'rect' || kind === 'square') {
    ctx.rect(
      Math.min(first.x, second.x),
      Math.min(first.y, second.y),
      Math.abs(second.x - first.x),
      Math.abs(second.y - first.y),
    )
    finishClosed()
  } else if (kind === 'ellipse') {
    ctx.ellipse(
      (first.x + second.x) / 2,
      (first.y + second.y) / 2,
      Math.abs(second.x - first.x) / 2,
      Math.abs(second.y - first.y) / 2,
      0,
      0,
      Math.PI * 2,
    )
    finishClosed()
  } else if (kind === 'circle') {
    const radius = Math.max(Math.abs(second.x - first.x), Math.abs(second.y - first.y)) / 2
    ctx.ellipse((first.x + second.x) / 2, (first.y + second.y) / 2, radius, radius, 0, 0, Math.PI * 2)
    finishClosed()
  } else if (kind === 'polygon') {
    ctx.moveTo(points[0]!.x, points[0]!.y)
    for (let index = 1; index < points.length; index++) ctx.lineTo(points[index]!.x, points[index]!.y)
    ctx.closePath()
    finishClosed()
  } else if (kind === 'curve') {
    traceSmoothPath(ctx, points)
    ctx.stroke()
  }
  ctx.restore()
}

/** Paint one text box. Stored coordinates are normalized; layout is shared with export. */
export function drawText(
  ctx: CanvasRenderingContext2D,
  text: InknoteTextBox,
  metrics: ContentMetrics,
  font: string,
): void {
  if (!text.text || text.searchOnly) return
  const width = metrics.width || INKNOTE_PAGE_WIDTH
  const height = metrics.height || INKNOTE_PAGE_HEIGHT
  const measure = (value: string, spec: string): number => {
    ctx.font = spec
    return ctx.measureText(value).width
  }
  const layout = layoutTextBox(text.text, text, measure, { pageWidth: width, pageHeight: height, font })
  const centerX = (text.x + text.w / 2) * width
  const centerY = (text.y + text.h / 2) * height

  ctx.save()
  if (text.rot) {
    ctx.translate(centerX, centerY)
    ctx.rotate(text.rot * Math.PI / 180)
  }
  const originX = text.x * width - (text.rot ? centerX : 0)
  const originY = text.y * height - (text.rot ? centerY : 0)
  ctx.fillStyle = text.color
  ctx.textBaseline = 'top'
  for (const line of layout.lines) {
    const x = originX + line.x
    const y = originY + line.y
    if (text.hl) {
      ctx.save()
      ctx.globalAlpha = TEXT_HIGHLIGHT_ALPHA
      ctx.fillStyle = text.hl
      ctx.fillRect(x - 2, y - 1, line.width + 4, text.fontSize * TEXT_LINE_BOX_FACTOR)
      ctx.restore()
    }
    ctx.fillText(line.text, x, y)
    if (text.underline) {
      ctx.strokeStyle = text.color
      ctx.lineWidth = Math.max(1, text.fontSize * 0.06)
      ctx.beginPath()
      ctx.moveTo(x, y + text.fontSize * TEXT_LINE_BOX_FACTOR)
      ctx.lineTo(x + line.width, y + text.fontSize * TEXT_LINE_BOX_FACTOR)
      ctx.stroke()
    }
  }
  ctx.restore()
}
