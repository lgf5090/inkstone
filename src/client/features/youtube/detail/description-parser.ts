export type DescriptionSegment =
  | { type: 'text'; value: string }
  | { type: 'link'; value: string; href: string }
  | { type: 'hashtag'; value: string; href: string }
  | { type: 'timestamp'; value: string; seconds: number }

const TOKEN = /https?:\/\/[^\s<>"']+|#[\p{L}\p{N}_]+|(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/gu

function trimTrailingPunctuation(value: string): string {
  let end = value.length
  while (end > 0) {
    const last = value[end - 1]
    if (last && '.,!?;:'.includes(last)) {
      end -= 1
      continue
    }
    if (last === ')' && value.slice(0, end).split(')').length > value.slice(0, end).split('(').length) {
      end -= 1
      continue
    }
    if (last === ']' && value.slice(0, end).split(']').length > value.slice(0, end).split('[').length) {
      end -= 1
      continue
    }
    break
  }
  return value.slice(0, end)
}

export function parseDescription(text: string): DescriptionSegment[] {
  const segments: DescriptionSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index
    if (index > cursor) segments.push({ type: 'text', value: text.slice(cursor, index) })
    const value = match[0]
    if (value.startsWith('#')) {
      const tag = value.slice(1)
      segments.push({ type: 'hashtag', value, href: `https://www.youtube.com/hashtag/${encodeURIComponent(tag)}` })
    }
    else if (/^https?:\/\//.test(value)) {
      const clean = trimTrailingPunctuation(value)
      let href = ''
      try {
        const url = new URL(clean)
        if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) href = url.href
      }
      catch {
        href = ''
      }
      segments.push(href ? { type: 'link', value: clean, href } : { type: 'text', value })
      if (href && clean.length < value.length) segments.push({ type: 'text', value: value.slice(clean.length) })
    }
    else {
      const parts = value.split(':').map(Number)
      const seconds = parts.length === 3 ? parts[0]! * 3600 + parts[1]! * 60 + parts[2]! : parts[0]! * 60 + parts[1]!
      segments.push({ type: 'timestamp', value, seconds })
    }
    cursor = index + value.length
  }
  if (cursor < text.length) segments.push({ type: 'text', value: text.slice(cursor) })
  const merged: DescriptionSegment[] = []
  for (const segment of segments) {
    const previous = merged.at(-1)
    if (segment.type === 'text' && previous?.type === 'text') previous.value += segment.value
    else merged.push(segment)
  }
  return merged
}
