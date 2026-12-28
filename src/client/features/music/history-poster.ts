import { formatDuration } from '@shared/music/format'
import type { MusicHistoryReport } from './history-report'

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function renderHistoryReportPoster(report: MusicHistoryReport, rangeLabel: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1080
    canvas.height = 1440
    const context = canvas.getContext('2d')
    if (!context) {
      reject(new Error('Canvas is unavailable'))
      return
    }
    const background = token('--bg-base', '#141414')
    const foreground = token('--text-primary', '#f5f5f5')
    const secondary = token('--text-secondary', '#b5b5b5')
    const accent = token('--accent', '#7c9cff')
    context.fillStyle = background
    context.fillRect(0, 0, 1080, 1440)

    context.textAlign = 'left'
    context.fillStyle = foreground
    context.font = '600 56px system-ui, sans-serif'
    context.fillText(rangeLabel, 72, 130)

    context.font = '40px system-ui, sans-serif'
    context.fillStyle = secondary
    context.fillText(String(report.plays) + ' plays · ' + formatDuration(report.durationMs) + ' · ' + report.uniqueTracks + ' tracks', 72, 205)

    context.font = '600 32px system-ui, sans-serif'
    context.fillStyle = accent
    context.fillText('TOP TRACKS', 72, 300)
    context.font = '34px system-ui, sans-serif'
    report.topTracks.slice(0, 8).forEach((entry, index) => {
      const y = 365 + index * 78
      context.fillStyle = foreground
      context.fillText((index + 1) + '. ' + entry.track.title.slice(0, 34), 72, y)
      context.fillStyle = secondary
      context.fillText(String(entry.count), 960, y)
    })

    context.font = '600 32px system-ui, sans-serif'
    context.fillStyle = accent
    context.fillText('TOP ARTISTS', 72, 1040)
    context.font = '32px system-ui, sans-serif'
    report.topArtists.slice(0, 5).forEach((artist, index) => {
      context.fillStyle = foreground
      context.fillText(artist.name.slice(0, 28) + ' (' + artist.count + ')', 72, 1105 + index * 56)
    })

    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Canvas export failed'))
    }, 'image/png')
  })
}

export function downloadHistoryReportPoster(blob: Blob, filename = 'inkstone-music-report.png'): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
