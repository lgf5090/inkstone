import type { MusicTrack } from './model'

export interface MusicRecognizeMeta {
  title: string
  artist: string
  album: string
  cover: string
}

export interface MusicRecognizeCandidate {
  source: string
  track: MusicTrack
  score: number
}

export interface MusicRecognizeResponse {
  matched: boolean
  best: MusicRecognizeMeta | null
  candidates: MusicRecognizeCandidate[]
  durationMs: number
}

const NOISY_MARKERS = ['dj', '\u4f34\u594f', '\u7ffb\u5531', 'cover', 'karaoke', '\u7eaf\u97f3\u4e50', 'remix']

export function normalizeRecognizeText(value: string): string {
  let out = ''
  let depth = 0
  for (const char of value) {
    if (char === '(' || char === '\uff08' || char === '[' || char === '\u3010') {
      depth += 1
      continue
    }
    if (char === ')' || char === '\uff09' || char === ']' || char === '\u3011') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth > 0) continue
    if (/[a-z0-9\u4e00-\u9fff]/i.test(char)) out += char.toLowerCase()
  }
  return out
}

export function recognizeMatchScore(
  targetTitle: string,
  targetArtist: string,
  candidateTitle: string,
  candidateArtist: string,
): number {
  const tt = normalizeRecognizeText(targetTitle)
  const ta = normalizeRecognizeText(targetArtist)
  const ct = normalizeRecognizeText(candidateTitle)
  const ca = normalizeRecognizeText(candidateArtist)
  let score = 0
  if (tt && ct) {
    if (ct === tt) score += 100
    else if (ct.includes(tt) || tt.includes(ct)) score += 60
  }
  if (ta && ca) {
    if (ca === ta) score += 80
    else if (ca.includes(ta) || ta.includes(ca)) score += 50
    else {
      const token = targetArtist
        .split(/[/,&\u3001\u00b7\s]+/)
        .map(normalizeRecognizeText)
        .find((item) => item.length >= 2 && ca.includes(item))
      if (token) score += 25
    }
  }
  const lowerCandidate = candidateTitle.toLowerCase()
  const lowerTarget = targetTitle.toLowerCase()
  for (const marker of NOISY_MARKERS) {
    if (lowerCandidate.includes(marker) && !lowerTarget.includes(marker)) score -= 35
  }
  return score
}

export function recognizeQueryFor(meta: MusicRecognizeMeta): { query: string; fallback: string } {
  const title = meta.title.split(/[(\uff08]/)[0].trim()
  const artist = meta.artist.split(/[&,\u3001/]/)[0].trim()
  return {
    query: artist ? `${title} ${artist}` : title,
    fallback: title,
  }
}