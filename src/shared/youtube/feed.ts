/** The quota-free subscription feed contract, shared by the Worker and the YouTube reader. */
import type { YouTubeVideo } from './model'

export const YOUTUBE_FEED_HOSTS = ['www.youtube.com', 'youtube.com'] as const
export const YOUTUBE_CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/
export const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
export const YOUTUBE_FEED_MAX_CHANNELS = 25
export const YOUTUBE_FEED_MAX_ITEMS = 60
export const YOUTUBE_FEED_MAX_DESCRIPTION_CHARS = 4_000

export interface YouTubeFeedVideo extends Pick<YouTubeVideo,
  'id' | 'title' | 'description' | 'publishedAt' | 'channelId' | 'channelTitle' | 'thumbnailUrl' | 'thumbnailHighUrl'
> {}

/** The normalized RSS/Atom or JSON Feed shape produced by the Worker's existing feed parser. */
export interface YouTubeFeedDocument {
  title?: unknown
  entries?: unknown
}

export type YouTubeFeedErrorCode =
  | 'blocked'
  | 'timeout'
  | 'unreachable'
  | 'http'
  | 'too-large'
  | 'invalid-feed'

export interface YouTubeFeedError {
  code: YouTubeFeedErrorCode
  message: string
  status: number | null
}

export interface YouTubeFeedChannel {
  channelId: string
  title: string
  items: YouTubeFeedVideo[]
  skipped: number
  cached: boolean
  error: YouTubeFeedError | null
}

export interface YouTubeFeedResponse {
  channels: YouTubeFeedChannel[]
  truncated: boolean
}

export class YouTubeFeedParseError extends Error {}

/**
 * htmlparser2 intentionally repairs malformed markup. That is useful for RSS at large, but a YouTube
 * feed has one known XML shape and an unclosed response must not become a successful empty stream.
 * This scanner checks XML structure and entities only; field parsing stays in the existing RSS parser.
 */
export function assertYouTubeFeedXml(value: string): void {
  const xml = value.replace(/^\uFEFF/, '')
  const stack: string[] = []
  let root: string | null = null
  let cursor = 0
  const fail = (): never => { throw new YouTubeFeedParseError('The YouTube channel feed is not well-formed XML') }
  const entities = (text: string): void => {
    const remaining = text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (entity: string) => {
      const numeric = /^&#(x[0-9a-f]+|\d+);$/i.exec(entity)
      if (!numeric) return ''
      const hex = numeric[1]!.toLowerCase().startsWith('x')
      const code = Number.parseInt(numeric[1]!.slice(hex ? 1 : 0), hex ? 16 : 10)
      if (!Number.isSafeInteger(code) || code < 0x20 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail()
      return ''
    })
    if (remaining.includes('&')) fail()
  }
  while (cursor < xml.length) {
    const open = xml.indexOf('<', cursor)
    const text = xml.slice(cursor, open < 0 ? xml.length : open)
    if (stack.length === 0 && text.trim()) fail()
    entities(text)
    if (open < 0) break
    if (xml.startsWith('<!--', open)) {
      const close = xml.indexOf('-->', open + 4)
      if (close < 0) fail()
      cursor = close + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', open)) {
      const close = xml.indexOf(']]>', open + 9)
      if (close < 0) fail()
      cursor = close + 3
      continue
    }
    if (xml.startsWith('<?', open)) {
      const close = xml.indexOf('?>', open + 2)
      if (close < 0) fail()
      cursor = close + 2
      continue
    }
    if (xml.startsWith('<!', open)) fail()
    if (xml.startsWith('</', open)) {
      const close = xml.indexOf('>', open + 2)
      if (close < 0) fail()
      const match = /^<\/([A-Za-z_][\w.:-]*)\s*>$/.exec(xml.slice(open, close + 1))
      if (!match || stack.pop() !== match[1]) fail()
      cursor = close + 1
      continue
    }
    let quote = ''
    let close = open + 1
    for (; close < xml.length; close++) {
      const char = xml[close]!
      if (quote) {
        if (char === quote) quote = ''
        else if (char === '<') fail()
      }
      else if (char === '"' || char === "'") quote = char
      else if (char === '>') break
    }
    if (close >= xml.length || quote) fail()
    const tag = xml.slice(open + 1, close)
    const selfClosing = /\/\s*$/.test(tag)
    const body = selfClosing ? tag.replace(/\/\s*$/, '') : tag
    const name = /^([A-Za-z_][\w.:-]*)/.exec(body)?.[1]
    if (!name) return fail()
    let attributes = body.slice(name.length)
    const seen = new Set<string>()
    while (attributes.trim()) {
      const attribute = /^\s+([A-Za-z_][\w.:-]*)\s*=\s*(["'])(.*?)\2/.exec(attributes)
      if (!attribute) return fail()
      if (seen.has(attribute[1]!)) return fail()
      seen.add(attribute[1]!)
      attributes = attributes.slice(attribute[0].length)
    }
    if (!root) root = name
    else if (stack.length === 0) fail()
    if (!selfClosing) stack.push(name)
    cursor = close + 1
  }
  if (!root || stack.length) fail()
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/** Only ordinary YouTube watch URLs identify feed videos; handles and channel URLs do not. */
export function youtubeVideoIdFromUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2_048) return null
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash
    || !(YOUTUBE_FEED_HOSTS as readonly string[]).includes(url.hostname)
    || url.port || url.pathname !== '/watch') return null
  const id = url.searchParams.get('v')
  return id && YOUTUBE_VIDEO_ID_RE.test(id) ? id : null
}

export function youtubeChannelFeedUrl(channelId: string): string {
  if (!YOUTUBE_CHANNEL_ID_RE.test(channelId)) throw new YouTubeFeedParseError('Invalid YouTube channel id')
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`
}

/** Project a normalized feed into the small, explicit contract a subscription stream needs. */
export function parseYouTubeFeedDocument(document: YouTubeFeedDocument, channelId: string): Omit<YouTubeFeedChannel, 'cached' | 'error'> {
  if (!YOUTUBE_CHANNEL_ID_RE.test(channelId) || !Array.isArray(document.entries)) {
    throw new YouTubeFeedParseError('Not a YouTube channel feed')
  }
  const title = cleanText(document.title, 200)
  if (!title) throw new YouTubeFeedParseError('The channel feed has no title')
  const items: YouTubeFeedVideo[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const value of document.entries.slice(0, YOUTUBE_FEED_MAX_ITEMS)) {
    const entry = record(value)
    const id = youtubeVideoIdFromUrl(entry?.link)
    const publishedTs = entry?.publishedTs
    const publishedAt = typeof publishedTs === 'number' && Number.isFinite(publishedTs)
      ? new Date(publishedTs).toISOString()
      : ''
    const itemTitle = cleanText(entry?.title, 300)
    if (!entry || !id || !itemTitle || !publishedAt || !Number.isFinite(Date.parse(publishedAt))) {
      skipped++
      continue
    }
    if (seen.has(id)) { skipped++; continue }
    seen.add(id)
    const thumbnailUrl = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
    items.push({
      id,
      title: itemTitle,
      description: cleanText(entry.summary ?? entry.content, YOUTUBE_FEED_MAX_DESCRIPTION_CHARS),
      publishedAt,
      channelId,
      channelTitle: title,
      thumbnailUrl,
      thumbnailHighUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    })
  }
  if (document.entries.length > 0 && items.length === 0) {
    throw new YouTubeFeedParseError('The channel feed has no valid videos')
  }
  items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
  return { channelId, title, items, skipped }
}

/** Cache entries are untrusted input too; never return a malformed cached payload. */
export function parseCachedYouTubeFeedChannel(value: unknown, channelId: string): YouTubeFeedChannel | null {
  const row = record(value)
  if (!row || row.channelId !== channelId || row.error !== null || typeof row.cached !== 'boolean') return null
  try {
    const parsed = parseYouTubeFeedDocument({
      title: row.title,
      entries: Array.isArray(row.items) ? row.items.map((item) => {
        const video = record(item)
        return video ? {
          link: `https://www.youtube.com/watch?v=${String(video.id ?? '')}`,
          title: video.title,
          summary: video.description,
          publishedTs: typeof video.publishedAt === 'string' ? Date.parse(video.publishedAt) : NaN,
        } : null
      }) : null,
    }, channelId)
    if (!Array.isArray(row.items) || row.items.length !== parsed.items.length) return null
    const skipped = row.skipped
    if (typeof skipped !== 'number' || !Number.isSafeInteger(skipped) || skipped < 0) return null
    return { ...parsed, skipped, cached: true, error: null }
  }
  catch {
    return null
  }
}
