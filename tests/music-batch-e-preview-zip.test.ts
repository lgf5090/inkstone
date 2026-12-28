import { describe, expect, it } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { looksLikeTrialPreview, isLosslessQuality } from '../src/shared/music/preview'
import { buildAudioSidecarZip, bundleArchiveName } from '../src/client/features/music/download-bundle'
import { buildLyricExportText, serializeLyricLines, mergedLyricLines } from '../src/client/features/music/lyrics/export'

describe('FG-02 preview bitrate thresholds', () => {
  it('flags low byte-rate streams for normal and lossless only when duration >= 60s and known', () => {
    // 180s track at 16,000 B/s (128 kbps) -> full stream
    expect(looksLikeTrialPreview({ durationMs: 180_000, size: 2_880_000, quality: 'exhigh' })).toBe(false)
    // 180s track served as 900,000 B -> 5000 B/s < 5500 -> preview
    expect(looksLikeTrialPreview({ durationMs: 180_000, size: 900_000, quality: 'standard' })).toBe(true)
    // Short track (<60s) and unknown duration never classified by byte rate
    expect(looksLikeTrialPreview({ durationMs: 45_000, size: 10_000, quality: 'standard' })).toBe(false)
    expect(looksLikeTrialPreview({ durationMs: 0, size: 10_000 })).toBe(false)
    // Lossless threshold 20,000 B/s
    expect(looksLikeTrialPreview({ durationMs: 180_000, size: 180_000 * 18, quality: 'lossless', format: 'flac' })).toBe(true)
    expect(looksLikeTrialPreview({ durationMs: 180_000, size: 180_000 * 18, quality: 'exhigh', format: 'mp3' })).toBe(false)
    expect(isLosslessQuality('lossless')).toBe(true)
    expect(isLosslessQuality('hires')).toBe(true)
  })
})

describe('FG-18 audio and sidecar ZIP bundling', () => {
  it('bundles audio with optional lrc and cover under safe base names', () => {
    const audio = new Uint8Array([1, 2, 3, 4])
    const cover = new Uint8Array([9, 8, 7])
    const zipped = buildAudioSidecarZip({
      baseName: 'Artist/Song: Test',
      audio,
      ext: 'mp3',
      lrc: '[00:01.00]Hello',
      cover: { data: cover, mime: 'image/png' },
    })
    const files = unzipSync(zipped)
    const keys = Object.keys(files)
    expect(keys.some((key) => key.endsWith('.mp3'))).toBe(true)
    const lrcKey = keys.find((key) => key.endsWith('.lrc'))!
    expect(strFromU8(files[lrcKey]!)).toBe('[00:01.00]Hello')
    expect(keys.some((key) => key.endsWith('.png'))).toBe(true)
    expect(bundleArchiveName('song.mp3')).toBe('song.zip')

    const minimal = unzipSync(buildAudioSidecarZip({ baseName: 'plain', audio, ext: 'flac' }))
    expect(Object.keys(minimal)).toEqual(['plain.flac'])
  })
})

describe('FG-07 lyric export modes, formats, EOL and BOM', () => {
  const input = {
    lrc: '[00:01.00]Hello\n[00:03.00]World',
    tlyric: '[00:01.00]你好\n[00:03.00]世界',
  }
  it('formats original, translation, bilingual in lrc/txt with crlf/lf and bom', () => {
    const original = buildLyricExportText(input, { mode: 'original', format: 'lrc', lineEnding: 'lf', bom: false })
    expect(original).toContain('Hello')
    expect(original).not.toContain('你好')
    const translation = buildLyricExportText(input, { mode: 'translation', format: 'txt', lineEnding: 'crlf', bom: true })
    expect(translation.startsWith('﻿')).toBe(true)
    expect(translation).toContain('你好\r\n世界\r\n')
    expect(translation).not.toContain('[')
    const bilingual = buildLyricExportText(input, { mode: 'bilingual', format: 'lrc', lineEnding: 'lf', bom: false })
    expect(bilingual.indexOf('Hello')).toBeLessThan(bilingual.indexOf('你好'))
  })

  it('serializes YRC lines into word-token brackets without breaking timestamps', () => {
    const lines = mergedLyricLines({ lrc: '', yrc: '[1000,2000](0,500,0)Hel(500,500,0)lo', tlyric: '' })
    const yrc = serializeLyricLines(lines, { mode: 'original', format: 'yrc', lineEnding: 'lf', bom: false })
    expect(yrc.startsWith('[1000,')).toBe(true)
    expect(yrc).toContain('(0,500,0)Hel')
  })
})
