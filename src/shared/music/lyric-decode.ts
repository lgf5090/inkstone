/**
 * Decoders for provider word-timed lyrics (KRC and QRC).
 *
 * Both decoders return the enhanced LRC shape `parseLyrics` already consumes: one timed line per
 * lyric line, with `(start,duration,0)text` tokens carrying absolute millisecond timings.
 */
import { strFromU8, unzlibSync } from 'fflate'

export const KRC_MAX_BYTES = 4 * 1024 * 1024
export const QRC_MAX_BYTES = 4 * 1024 * 1024

const KRC_KEY = new Uint8Array([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105])

function base64Bytes(input: string): Uint8Array | null {
  try {
    const binary = atob(input.trim())
    const out = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index)
    return out
  } catch {
    return null
  }
}

export function decryptKrcBase64(content: string): string | null {
  const bytes = base64Bytes(content)
  if (!bytes || bytes.length <= 4) return null
  const body = new Uint8Array(bytes.length - 4)
  for (let index = 0; index < body.length; index++) body[index] = bytes[index + 4]! ^ KRC_KEY[index % KRC_KEY.length]!
  try {
    const inflated = unzlibSync(body, { out: new Uint8Array(KRC_MAX_BYTES) })
    return strFromU8(inflated) || null
  } catch {
    return null
  }
}

function toEnhancedLine(start: number, duration: number, words: Array<{ start: number; duration: number; text: string }>): string {
  if (!words.length) return `[${start},${duration}]`
  return `[${start},${duration}]${words.map((word) => `(${word.start},${word.duration},0)${word.text}`).join('')}`
}

export interface DecodedKrc {
  yrc: string
  tlyric: string
}

export function parseKrcText(text: string): DecodedKrc | null {
  const yrcLines: string[] = []
  const transLines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^\uFEFF/, '')
    if (!line) continue
    const language = /^\[language:(.+)\]$/i.exec(line)
    if (language) {
      let parsed: unknown
      try {
        parsed = JSON.parse(language[1]!)
      } catch {
        parsed = null
      }
      const entries = (parsed as { content?: Array<{ type?: number; lyricContent?: string }> } | null)?.content
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          const type = Number(entry.type)
          if (type === 0 || !entry.lyricContent) continue
          for (const transLine of entry.lyricContent.split(/\r?\n/)) {
            const timed = /^\[(\d+),(\d+)\](.*)$/.exec(transLine.trim())
            if (!timed) continue
            const body = timed[3]!.replace(/<\d+,\d+,\d+>/g, '').trim()
            if (body) transLines.push(`[${timed[1]}]${body}`)
          }
        }
      }
      continue
    }
    const timed = /^\[(\d+),(\d+)\](.*)$/.exec(line)
    if (!timed) continue
    const start = Number(timed[1])
    const duration = Number(timed[2])
    const words: Array<{ start: number; duration: number; text: string }> = []
    const token = /<(\d+),(\d+),\d+>([^<]*)/g
    for (let match = token.exec(timed[3]!); match; match = token.exec(timed[3]!)) {
      words.push({
        start: start + Number(match[1]),
        duration: Number(match[2]),
        text: match[3]!,
      })
    }
    if (words.length) yrcLines.push(toEnhancedLine(start, duration, words))
  }
  if (!yrcLines.length) return null
  return { yrc: yrcLines.join('\n'), tlyric: transLines.join('\n') }
}

export function decodeKrcBase64(content: string): DecodedKrc | null {
  const text = decryptKrcBase64(content)
  return text ? parseKrcText(text) : null
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&apos;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

export function extractQrcLyricText(xml: string): string | null {
  const attribute = /LyricContent\s*=\s*(["'])([\s\S]*?)\1(?:\s*\/?>|\s+[A-Za-z_][\w-]*=)/.exec(xml)
  const element = /<LyricContent>([\s\S]*?)<\/LyricContent>/.exec(xml)
  const raw = attribute?.[2] ?? element?.[1]
  if (!raw) return null
  const text = unescapeXml(raw).trim()
  return text ? text.slice(0, QRC_MAX_BYTES) : null
}

export function convertQrcText(content: string): string | null {
  const lines: string[] = []
  const wordToken = /([^()]*)\((\d+),(\d+)\)/g
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    const timed = /^\[(\d+),(\d+)\](.*)$/.exec(line)
    if (!timed) continue
    const start = Number(timed[1])
    const duration = Number(timed[2])
    const body = timed[3]!
    const words: Array<{ start: number; duration: number; text: string }> = []
    for (let match = wordToken.exec(body); match; match = wordToken.exec(body)) {
      const text = match[1]!
      if (!text) continue
      words.push({ start: Number(match[2]), duration: Number(match[3]), text })
    }
    if (words.length) lines.push(toEnhancedLine(start, duration, words))
  }
  return lines.length ? lines.join('\n') : null
}

export function decodeQrcContent(content: string): string | null {
  const trimmed = content.trim()
  if (!trimmed) return null
  const xml = trimmed.startsWith('<') ? trimmed : extractQrcLyricText(trimmed)
  const text = xml ? extractQrcLyricText(xml) ?? (trimmed.startsWith('<') ? '' : trimmed) : trimmed
  const candidate = text || trimmed
  const converted = convertQrcText(candidate)
  if (converted) return converted
  if (trimmed.startsWith('<')) return null
  return convertQrcText(extractQrcLyricText(trimmed) ?? '')
}