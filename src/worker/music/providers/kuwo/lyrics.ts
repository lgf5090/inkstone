/**
 * Official Kuwo lyric client (newlyric.lrc).
 *
 * Standard responses wrap zlib-compressed GB18030 LRC after an ASCII header block.
 * Word-timed responses additionally wrap base64+XOR text and carry a `[kuwo:N]` scale tag.
 */
import { unzlibSync } from 'fflate'
import type { MusicLyricPayload } from '../../../../shared/music/api'
import { providerFetch, readBoundedBytes } from '../http'
import { MusicProviderError } from '../types'
import { logger } from '../../../lib/logger'

const LYRIC_KEY = new TextEncoder().encode('yeelion')
const MAX_LYRIC_BYTES = 4 * 1024 * 1024
const KUWO_REFERER = 'https://www.kuwo.cn/'

function encodeLyricQuery(plain: string): string {
  const bytes = new TextEncoder().encode(plain)
  const mixed = new Uint8Array(bytes.length)
  for (let index = 0; index < bytes.length; index++) mixed[index] = bytes[index]! ^ LYRIC_KEY[index % LYRIC_KEY.length]!
  let binary = ''
  for (const byte of mixed) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '%2B')
}

function findBodyStart(bytes: Uint8Array): number {
  for (let index = 0; index < bytes.length - 3; index++) {
    if (bytes[index] === 13 && bytes[index + 1] === 10 && bytes[index + 2] === 13 && bytes[index + 3] === 10) return index + 4
    if (bytes[index] === 10 && bytes[index + 1] === 10) return index + 2
  }
  return -1
}

function xorBase64Decode(text: string): Uint8Array | null {
  try {
    const binary = atob(text)
    const out = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index) ^ LYRIC_KEY[index % LYRIC_KEY.length]!
    return out
  } catch (error) {
    logger.debug('music/providers/kuwo', '[inkstone] Kuwo lyric decode failed:', error)
    return null
  }
}

function formatStamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  const minutes = String(Math.floor(safe / 60_000)).padStart(2, '0')
  const seconds = String(Math.floor((safe % 60_000) / 1000)).padStart(2, '0')
  const hundredths = String(Math.floor((safe % 1000) / 10)).padStart(2, '0')
  return `${minutes}:${seconds}.${hundredths}`
}

export function kuwoScaleFactors(raw: string): { a: number; b: number } {
  const tag = /^\[kuwo:([0-7]+)\]/m.exec(raw)?.[1]
  if (!tag) return { a: 1, b: 1 }
  const octal = Number.parseInt(tag, 8)
  if (!Number.isFinite(octal) || octal <= 0) return { a: 1, b: 1 }
  const digits = String(octal)
  const a = Number(digits[0])
  const b = Number(digits.slice(1) || '1')
  return a > 0 && b > 0 ? { a, b } : { a: 1, b: 1 }
}

export function parseKuwoWordLyric(text: string): { lrc: string; yrc: string; tlyric: string } | null {
  const { a, b } = kuwoScaleFactors(text)
  const lrcLines: string[] = []
  const yrcLines: string[] = []
  const transLines: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const timed = /^\[(\d+):(\d+)(?:\.(\d+))?\]\s*(.*)$/.exec(rawLine.trim())
    if (!timed) continue
    const fraction = (timed[3] ?? '0').padEnd(3, '0').slice(0, 3)
    const lineStart = Number(timed[1]) * 60_000 + Number(timed[2]) * 1000 + Number(fraction)
    const body = timed[4] ?? ''
    if (body.trimStart().startsWith('<0,0>')) {
      const clean = body.replace(/<[^>]+>/g, '').trim()
      if (clean) transLines.push(`[${formatStamp(lineStart)}]${clean}`)
      continue
    }
    const words: Array<{ start: number; duration: number; text: string }> = []
    const token = /<(-?\d+),(-?\d+)>([^<]*)/g
    for (let match = token.exec(body); match; match = token.exec(body)) {
      const x = Number(match[1])
      const y = Number(match[2])
      let start = Math.round(Math.abs(x + y) / (a * b))
      const duration = Math.max(0, Math.round(Math.abs(x - y) / (2 * b)))
      if (lineStart > 0 && start < lineStart - 100) start += lineStart
      const wordText = match[3] ?? ''
      if (wordText) words.push({ start, duration, text: wordText })
    }
    const plain = words.map((word) => word.text).join('').trim()
    if (!plain) continue
    lrcLines.push(`[${formatStamp(lineStart)}]${plain}`)
    const end = Math.max(lineStart + 1, ...words.map((word) => word.start + word.duration))
    const yrcBody = words.map((word) => `(${word.start},${word.duration},0)${word.text}`).join('')
    yrcLines.push(`[${lineStart},${Math.max(1, end - lineStart)}]${yrcBody}`)
  }
  if (!lrcLines.length && !transLines.length) return null
  return { lrc: lrcLines.join('\n'), yrc: yrcLines.join('\n'), tlyric: transLines.join('\n') }
}

export function decodeKuwoLyricEnvelope(bytes: Uint8Array): { text: string; wordTimed: boolean } | null {
  const start = findBodyStart(bytes)
  if (start < 0) return null
  const header = new TextDecoder().decode(bytes.subarray(0, start)).toLowerCase()
  if (!header.startsWith('tp=content')) return null
  let inflated: Uint8Array
  try {
    inflated = unzlibSync(bytes.subarray(start), { out: new Uint8Array(MAX_LYRIC_BYTES) })
  } catch (error) {
    logger.debug('music/providers/kuwo', '[inkstone] Kuwo lyric decode failed:', error)
    return null
  }
  if (header.includes('lrcx=1')) {
    const innerText = new TextDecoder().decode(inflated).trim()
    const decoded = xorBase64Decode(innerText)
    if (decoded) {
      const parsed = parseKuwoWordLyric(new TextDecoder('gb18030').decode(decoded))
      if (parsed) return { text: JSON.stringify(parsed), wordTimed: true }
    }
  }
  return { text: new TextDecoder('gb18030').decode(inflated), wordTimed: false }
}

async function fetchKuwoLyricEnvelope(providerId: string, wordTimed: boolean): Promise<Uint8Array | null> {
  const plain = `user=12345,web,web,web&requester=localhost&req=1&rid=MUSIC_${providerId}${wordTimed ? '&lrcx=1' : ''}`
  try {
    const response = await providerFetch(`https://newlyric.kuwo.cn/newlyric.lrc?${encodeLyricQuery(plain)}`, {
      headers: { Referer: KUWO_REFERER, Accept: '*/*' },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      timeoutMs: 10_000,
    })
    const bytes = await readBoundedBytes(response, MAX_LYRIC_BYTES)
    return decodeKuwoLyricEnvelope(bytes) ? bytes : null
  } catch (error) {
    if (!(error instanceof MusicProviderError)) {
      logger.warn('music/providers/kuwo', '[inkstone] Kuwo lyric fetch failed unexpectedly:', error)
    }
    return null
  }
}

export async function fetchKuwoLyrics(providerId: string): Promise<MusicLyricPayload> {
  const cleanId = providerId.replace(/^MUSIC_/i, '')
  if (!/^\d+$/.test(cleanId)) throw new MusicProviderError(400, 'not_found', 'Invalid Kuwo track id')
  const wordBytes = await fetchKuwoLyricEnvelope(cleanId, true)
  const wordDecoded = wordBytes ? decodeKuwoLyricEnvelope(wordBytes) : null
  if (wordDecoded?.wordTimed) {
    const parsed = JSON.parse(wordDecoded.text) as { lrc: string; yrc: string; tlyric: string }
    return {
      lyric: {
        trackKey: `kuwo:${cleanId}`,
        source: 'kuwo',
        lrc: parsed.lrc,
        tlyric: parsed.tlyric,
        yrc: parsed.yrc,
        fetchedAt: Date.now(),
      },
      hasTranslation: Boolean(parsed.tlyric),
      hasWordByWord: Boolean(parsed.yrc),
    }
  }
  const lrcBytes = await fetchKuwoLyricEnvelope(cleanId, false)
  const decoded = lrcBytes ? decodeKuwoLyricEnvelope(lrcBytes) : null
  const lrc = decoded && !decoded.wordTimed ? decoded.text.trim() : ''
  if (!lrc) return { lyric: null, hasTranslation: false, hasWordByWord: false }
  return {
    lyric: { trackKey: `kuwo:${cleanId}`, source: 'kuwo', lrc, tlyric: '', yrc: '', fetchedAt: Date.now() },
    hasTranslation: false,
    hasWordByWord: false,
  }
}
