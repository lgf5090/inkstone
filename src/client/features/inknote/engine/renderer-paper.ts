/** Paper surfaces, grain noise and paper pattern painting for Inknote canvases. */
import { paperSurfaceFor } from '@shared/inknote/color'
import { type InknotePaperSurface } from '@shared/inknote/constants'
import type { InknotePaper } from '@shared/inknote/types'
import { PAPER_MARGIN_X, PAPER_MUSIC_STAFF_STEP, paperGridStep, paperLineStep } from '../../../lib/inknote/paper'

const NOISE_SIZE = 256
const NOISE_FIBERS = 5
const CORNELL_NOTES_WIDTH = 252
const CORNELL_SUMMARY_TOP = 824
const CHECK_BOX_X = 20
const CHECK_BOX_SIZE = 22
const CHECK_LINE_X = 58
const CHECK_BOX_OFFSET = 30
const CHECK_LINE_OFFSET = 19
const PLANNER_COLUMNS = 7
const PLANNER_HEADER_Y = 76
const STORY_ROWS = 3
const STORY_COLUMNS = 2
const STORY_MARGIN = 10
const STORY_CAPTION = 46
const MUSIC_TOP = 60
const MUSIC_LINES = 5
const MUSIC_LINE_STEP = 11
const LEGAL_NUMBER_X = 16

let noiseCanvas: HTMLCanvasElement | null = null
let noiseUnavailable = false

/** A 256 px tiled paper grain, built once per page-lifetime instead of once per raster. */
function paperNoise(): HTMLCanvasElement | null {
  if (noiseCanvas || noiseUnavailable) return noiseCanvas
  if (typeof document === 'undefined') {
    noiseUnavailable = true
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = NOISE_SIZE
  canvas.height = NOISE_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    noiseUnavailable = true
    return null
  }
  // A test canvas or an unusual browser context may lack ImageData; grain is cosmetic and the
  // ruling below it is still complete, so the renderer continues without it.
  if (typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function') {
    const image = ctx.createImageData(NOISE_SIZE, NOISE_SIZE)
    for (let index = 0; index < image.data.length; index += 4) {
      const value = 128 + (Math.random() * 44 - 22)
      image.data[index] = value
      image.data[index + 1] = value
      image.data[index + 2] = value
      image.data[index + 3] = Math.random() * 26
    }
    ctx.putImageData(image, 0, 0)
  }
  ctx.globalCompositeOperation = 'lighter'
  for (let fiber = 0; fiber < NOISE_FIBERS; fiber++) {
    ctx.strokeStyle = `rgba(200,190,170,${0.03 + Math.random() * 0.04})`
    ctx.lineWidth = 1
    ctx.beginPath()
    const startY = Math.random() * NOISE_SIZE
    ctx.moveTo(0, startY)
    ctx.bezierCurveTo(
      64,
      startY + (Math.random() * 10 - 5),
      192,
      startY + (Math.random() * 10 - 5),
      NOISE_SIZE,
      startY + (Math.random() * 8 - 4),
    )
    ctx.stroke()
  }
  ctx.globalCompositeOperation = 'source-over'
  noiseCanvas = canvas
  return canvas
}

/** Paint the paper surface and its ten ruling styles. Coordinates are display units. */
export function drawPaper(ctx: CanvasRenderingContext2D, paper: InknotePaper, width: number, height: number): InknotePaperSurface {
  const surface = paperSurfaceFor(paper.color)
  ctx.save()
  ctx.fillStyle = surface.bg
  ctx.fillRect(0, 0, width, height)

  const line = paperLineStep('line', paper.spacing)
  const grid = paperGridStep(paper.spacing)
  ctx.strokeStyle = surface.line
  ctx.lineWidth = 1

  switch (paper.style) {
    case 'blank':
      break
    case 'line': {
      ctx.beginPath()
      for (let y = line; y < height; y += line) {
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
      }
      ctx.stroke()
      if (PAPER_MARGIN_X < width) {
        ctx.lineWidth = 1.4
        ctx.beginPath()
        ctx.moveTo(PAPER_MARGIN_X, 0)
        ctx.lineTo(PAPER_MARGIN_X, height)
        ctx.stroke()
      }
      break
    }
    case 'grid': {
      ctx.strokeStyle = surface.grid
      ctx.beginPath()
      for (let y = grid; y < height; y += grid) {
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
      }
      for (let x = grid; x < width; x += grid) {
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
      }
      ctx.stroke()
      break
    }
    case 'dot': {
      ctx.fillStyle = surface.dot
      for (let y = grid; y < height; y += grid) {
        for (let x = grid; x < width; x += grid) {
          ctx.beginPath()
          ctx.arc(x, y, 1.4, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      break
    }
    case 'cornell': {
      const divider = Math.min(CORNELL_NOTES_WIDTH, width / 2)
      const summaryTop = Math.min(CORNELL_SUMMARY_TOP, height - line)
      ctx.beginPath()
      for (let y = line; y < summaryTop; y += line) {
        ctx.moveTo(divider, y)
        ctx.lineTo(width, y)
      }
      for (let y = line; y < height; y += line) {
        ctx.moveTo(0, y)
        ctx.lineTo(divider, y)
      }
      ctx.stroke()
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.moveTo(divider, 0)
      ctx.lineTo(divider, height)
      ctx.moveTo(0, summaryTop)
      ctx.lineTo(width, summaryTop)
      ctx.stroke()
      break
    }
    case 'check': {
      for (let y = line; y < height; y += line) {
        ctx.strokeRect(CHECK_BOX_X, y - CHECK_BOX_OFFSET, CHECK_BOX_SIZE, CHECK_BOX_SIZE)
        ctx.beginPath()
        ctx.moveTo(CHECK_LINE_X, y - CHECK_LINE_OFFSET)
        ctx.lineTo(width, y - CHECK_LINE_OFFSET)
        ctx.stroke()
      }
      break
    }
    case 'planner': {
      const columnWidth = width / PLANNER_COLUMNS
      ctx.beginPath()
      for (let index = 0; index <= PLANNER_COLUMNS; index++) {
        ctx.moveTo(index * columnWidth, 0)
        ctx.lineTo(index * columnWidth, height)
      }
      for (let y = PLANNER_HEADER_Y; y < height; y += grid * 2) {
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
      }
      ctx.stroke()
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.moveTo(0, PLANNER_HEADER_Y)
      ctx.lineTo(width, PLANNER_HEADER_Y)
      ctx.stroke()
      break
    }
    case 'story': {
      const cellWidth = width / STORY_COLUMNS
      const cellHeight = height / STORY_ROWS
      ctx.lineWidth = 1.4
      ctx.beginPath()
      for (let row = 0; row < STORY_ROWS; row++) {
        for (let column = 0; column < STORY_COLUMNS; column++) {
          ctx.rect(
            column * cellWidth + STORY_MARGIN,
            row * cellHeight + STORY_MARGIN,
            Math.max(1, cellWidth - STORY_MARGIN * 2),
            Math.max(1, cellHeight - STORY_MARGIN - STORY_CAPTION),
          )
        }
      }
      ctx.stroke()
      break
    }
    case 'music': {
      for (let y = MUSIC_TOP; y < height - 20; y += PAPER_MUSIC_STAFF_STEP) {
        ctx.beginPath()
        for (let index = 0; index < MUSIC_LINES; index++) {
          const staffY = y + index * MUSIC_LINE_STEP
          ctx.moveTo(0, staffY)
          ctx.lineTo(width, staffY)
        }
        ctx.stroke()
      }
      break
    }
    case 'legal': {
      ctx.fillStyle = surface.dot
      ctx.font = '10px sans-serif'
      ctx.textBaseline = 'middle'
      let number = 1
      for (let y = line; y < height; y += line) {
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
        ctx.stroke()
        ctx.fillText(String(number), LEGAL_NUMBER_X, y - line / 2)
        number += 1
      }
      break
    }
    default:
      break
  }
  ctx.restore()

  drawPaperNoise(ctx, width, height, surface.dark)
  return surface
}

function drawPaperNoise(ctx: CanvasRenderingContext2D, width: number, height: number, dark: boolean): void {
  const noise = paperNoise()
  if (!noise || width <= 0 || height <= 0) return
  ctx.save()
  ctx.globalAlpha = dark ? 0.16 : 0.05
  ctx.globalCompositeOperation = dark ? 'screen' : 'multiply'
  for (let y = 0; y < height; y += noise.height) {
    for (let x = 0; x < width; x += noise.width) ctx.drawImage(noise, x, y)
  }
  ctx.restore()
}
