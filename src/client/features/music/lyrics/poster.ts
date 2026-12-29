import { musicArtistNames, sanitizeMusicFilename } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import type { LyricLine } from '@shared/music/lyrics'
import { musicApi } from '../api'
import { POSTER_PALETTE } from '../poster-palette'

export interface LyricPosterLine {
  text: string
  translation?: string
  active: boolean
}

export function lyricPosterLines(lines: readonly LyricLine[], activeIndex: number, count = 5): LyricPosterLine[] {
  const usable = lines
    .map((line, sourceIndex) => ({ line, sourceIndex }))
    .filter((entry) => entry.line.fullText.trim())
  if (usable.length === 0) return []
  const activeSource = Math.min(Math.max(activeIndex, 0), Math.max(0, lines.length - 1))
  const matched = usable.findIndex((entry) => entry.sourceIndex === activeSource)
  const active = matched >= 0 ? matched : usable.length - 1
  const start = Math.min(Math.max(0, active - Math.floor(count / 2)), Math.max(0, usable.length - count))
  return usable.slice(start, start + count).map(({ line }, index) => ({
    text: line.fullText,
    ...(line.translation?.trim() ? { translation: line.translation.trim() } : {}),
    active: start + index === active,
  }))
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image()
    let settled = false
    const finish = (value: HTMLImageElement | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(value)
    }
    const timer = window.setTimeout(() => finish(null), 5_000)
    image.crossOrigin = 'anonymous'
    image.onload = () => finish(image)
    image.onerror = () => finish(null)
    image.src = url
  })
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  let current = ''
  for (const character of text) {
    const next = current + character
    if (current && context.measureText(next).width > maxWidth) {
      lines.push(current)
      current = character
    } else {
      current = next
    }
  }
  if (current) lines.push(current)
  return lines
}

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export async function renderLyricPoster(input: {
  track: MusicTrack
  lines: readonly LyricLine[]
  activeIndex: number
  showTranslation: boolean
}): Promise<Blob> {
  const lines = lyricPosterLines(input.lines, input.activeIndex)
  if (lines.length === 0) throw new Error('No lyric lines to export')
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1440
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable')
  const background = token('--bg-base', POSTER_PALETTE.background)
  const foreground = token('--text-primary', POSTER_PALETTE.foreground)
  const secondary = token('--text-secondary', POSTER_PALETTE.secondary)
  const accent = token('--accent', POSTER_PALETTE.accent)
  const gradient = context.createLinearGradient(0, 0, 1080, 1440)
  gradient.addColorStop(0, background)
  gradient.addColorStop(1, token('--bg-sunken', POSTER_PALETTE.sunken))
  context.fillStyle = gradient
  context.fillRect(0, 0, 1080, 1440)

  const coverUrl = input.track.coverKey
    ? musicApi.coverUrl(input.track.id)
    : input.track.coverUrl
      ? musicApi.providerCoverUrl(input.track.coverUrl)
      : ''
  const cover = coverUrl ? await loadImage(coverUrl) : null
  if (cover) {
    context.save()
    context.beginPath()
    context.roundRect(360, 110, 360, 360, 32)
    context.clip()
    context.drawImage(cover, 360, 110, 360, 360)
    context.restore()
  } else {
    context.fillStyle = accent
    context.globalAlpha = 0.2
    context.beginPath()
    context.roundRect(360, 110, 360, 360, 32)
    context.fill()
    context.globalAlpha = 1
  }

  context.textAlign = 'center'
  context.fillStyle = foreground
  context.font = '600 48px system-ui, sans-serif'
  const titleLines = wrapText(context, input.track.title, 900).slice(0, 2)
  titleLines.forEach((line, index) => context.fillText(line, 540, 550 + index * 58))
  context.fillStyle = secondary
  context.font = '30px system-ui, sans-serif'
  context.fillText(musicArtistNames(input.track), 540, 610 + (titleLines.length - 1) * 58)

  const visible = lines.slice(0, 5)
  visible.forEach((line, index) => {
    const y = 790 + index * 105
    context.fillStyle = line.active ? accent : foreground
    context.font = `${line.active ? 600 : 400} 38px system-ui, sans-serif`
    const wrapped = wrapText(context, line.text, 900).slice(0, 2)
    wrapped.forEach((text, row) => context.fillText(text, 540, y + row * 46))
    if (input.showTranslation && line.translation) {
      context.fillStyle = secondary
      context.font = '26px system-ui, sans-serif'
      context.fillText(line.translation, 540, y + 50 + (wrapped.length - 1) * 46)
    }
  })

  context.fillStyle = secondary
  context.font = '24px system-ui, sans-serif'
  context.fillText('INKSTONE MUSIC', 540, 1360)
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error('The poster image could not be encoded')), 'image/png')
  })
  return blob
}

export function downloadLyricPoster(blob: Blob, track: MusicTrack): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${sanitizeMusicFilename(track.title)} - lyrics.png`
  anchor.rel = 'noopener'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
