import { strToU8, zipSync } from 'fflate'

export interface AudioSidecarZipInput {
  baseName: string
  audio: Uint8Array
  ext: string
  lrc?: string
  cover?: { data: Uint8Array; mime: string }
}

export function safeZipBaseName(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').trim()
  return (cleaned || 'track').slice(0, 160)
}

export function bundleArchiveName(filename: string): string {
  const base = filename.replace(/\.[^.\\/]+$/, '')
  return safeZipBaseName(base) + '.zip'
}

/** Package audio bytes with optional LRC lyric text and cover image into one uncompressed ZIP. */
export function buildAudioSidecarZip(input: AudioSidecarZipInput): Uint8Array {
  const base = safeZipBaseName(input.baseName)
  const ext = input.ext.replace(/^\./, '') || 'mp3'
  const files: Record<string, Uint8Array> = {
    [base + '.' + ext]: input.audio,
  }
  if (input.lrc && input.lrc.trim()) files[base + '.lrc'] = strToU8(input.lrc)
  if (input.cover && input.cover.data.byteLength > 0) {
    const coverExt = input.cover.mime.includes('png') ? 'png' : input.cover.mime.includes('webp') ? 'webp' : 'jpg'
    files[base + '.' + coverExt] = input.cover.data
  }
  return zipSync(files)
}

export function downloadBlobFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
