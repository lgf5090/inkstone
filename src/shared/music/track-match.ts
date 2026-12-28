import type { MusicTrack } from './model'
import { toSimplified } from './chinese-variant'

/**
 * Cross-source track identity scoring (report section 9.5).
 *
 * Pure and deterministic: used by automatic playback fallback, alternative-source search and
 * cross-source playlist import so every caller applies the exact same version/artist/duration rules.
 */

export const TRACK_MATCH_FALLBACK_THRESHOLD = 72
export const PLAYLIST_IMPORT_AUTO_THRESHOLD = 80
export const PLAYLIST_IMPORT_CONFIRM_THRESHOLD = 60
export const TRACK_MATCH_DURATION_EXCLUDE_SEC = 15

export interface TrackMatchCandidateInput {
  title: string
  artists: readonly (string | { name?: string })[]
  durationMs?: number
  album?: string
  isrc?: string
}

export interface TrackMatchEvaluation {
  score: number
  isrcMatch: boolean
  severeVersionConflict: boolean
  extraVersionTag: boolean
  excludeByDuration: boolean
  artistDisjoint: boolean
}

const VERSION_TAGS: ReadonlyArray<{ tag: string; pattern: RegExp; harsh?: boolean }> = [
  { tag: 'live', pattern: /\b(?:live|\u73b0\u573a|\u6f14\u5531\u4f1a|concert|unplugged|\u821e\u53f0)\b/i, harsh: true },
  { tag: 'instrumental', pattern: /(?:\u4f34\u594f|\u7eaf\u97f3\u4e50|instrumental|karaoke|\u5361\u62c9ok|off vocal|offvocal)/i, harsh: true },
  { tag: 'cover', pattern: /(?:\u7ffb\u5531|cover|cover\u7248)/i, harsh: true },
  { tag: 'dj', pattern: /\bdj\b|DJ\u7248|dj remix/i, harsh: true },
  { tag: 'remix', pattern: /\b(?:remix|edit|rework|bootleg|mashup)\b/i },
  { tag: 'speed', pattern: /(?:\u52a0\u901f|\u6162\u901f|0\.8x|1\.2x|sped up|slowed|nightcore)/i },
  { tag: 'acoustic', pattern: /(?:acoustic|\u4e0d\u63d2\u7535|\u6e05\u5531|demo|\u8bd5\u542c)/i },
]

function normalizeText(value: string): string {
  return value
    .replace(/\u3000/g, ' ')
    .replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[\u300a\u300b\u300c\u300d\u300e\u300f“”"'']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripPunctuation(value: string): string {
  return toSimplified(normalizeText(value)).replace(/[\p{P}\p{S}\s]+/gu, '')
}

function parseTitle(value: string): { base: string; tags: Set<string> } {
  const normalized = normalizeText(value)
  const tags = new Set<string>()
  for (const { tag, pattern } of VERSION_TAGS) {
    if (pattern.test(normalized)) tags.add(tag)
  }
  // Strip bracketed version annotations so (Live) and (Studio) compare on the base title, while
  // keeping non-version bracket labels that are part of the name.
  const base = normalized.replace(/[\uff08(\[\u3010]([^\uff09)\]\u3011]*)[\uff09)\]\u3011]/g, (whole, inner: string) => {
    return VERSION_TAGS.some((entry) => entry.pattern.test(inner)) ? ' ' : whole
  })
  return { base: stripPunctuation(base), tags }
}

function lcsLength(a: string, b: string): number {
  if (!a || !b) return 0
  const prev = new Uint16Array(b.length + 1)
  const curr = new Uint16Array(b.length + 1)
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      curr[j] = a[i - 1] === b[j - 1]
        ? prev[j - 1] + 1
        : Math.max(prev[j], curr[j - 1])
    }
    prev.set(curr)
  }
  return prev[b.length]
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length > 160 || b.length > 160) return a.includes(b) || b.includes(a) ? 0.85 : 0
  return (2 * lcsLength(a, b)) / (a.length + b.length)
}

function artistNames(artists: readonly (string | { name?: string })[]): string[] {
  return artists
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name ?? ''))
    .map((name) => stripPunctuation(name))
    .filter(Boolean)
}

function isrcOf(track: MusicTrack | TrackMatchCandidateInput): string {
  if ('isrc' in track && typeof track.isrc === 'string') return track.isrc.trim().toUpperCase()
  const meta = (track as MusicTrack).providerMeta
  const value = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).isrc : undefined
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

export function trackMatchInputOf(track: MusicTrack | TrackMatchCandidateInput): TrackMatchCandidateInput {
  return track
}

export function evaluateTrackCandidate(
  originInput: MusicTrack | TrackMatchCandidateInput,
  candidateInput: MusicTrack | TrackMatchCandidateInput,
): TrackMatchEvaluation {
  const originIsrc = isrcOf(originInput)
  const candidateIsrc = isrcOf(candidateInput)
  const originDuration = originInput.durationMs ?? 0
  const candidateDuration = candidateInput.durationMs ?? 0
  const diffSec = originDuration > 0 && candidateDuration > 0 ? Math.abs(originDuration - candidateDuration) / 1000 : 0
  const excludeByDuration = originDuration > 0 && candidateDuration > 0 && diffSec > TRACK_MATCH_DURATION_EXCLUDE_SEC

  if (originIsrc && candidateIsrc && originIsrc === candidateIsrc) {
    return { score: excludeByDuration ? 80 : 100, isrcMatch: true, severeVersionConflict: false, extraVersionTag: false, excludeByDuration, artistDisjoint: false }
  }

  const originTitle = parseTitle(originInput.title)
  const candidateTitle = parseTitle(candidateInput.title)
  const titleScore = 35 * similarity(originTitle.base, candidateTitle.base)

  const originTags = [...originTitle.tags].sort().join(',')
  const candidateTags = [...candidateTitle.tags].sort().join(',')
  let versionScore = originTags === candidateTags ? 15 : 0
  let severeVersionConflict = false
  let extraVersionTag = false
  for (const tag of candidateTitle.tags) {
    if (originTitle.tags.has(tag)) continue
    const def = VERSION_TAGS.find((entry) => entry.tag === tag)
    extraVersionTag = true
    versionScore -= tag === 'live' || def?.harsh ? 30 : 15
    if (def?.harsh) severeVersionConflict = true
  }
  for (const tag of originTitle.tags) {
    if (!candidateTitle.tags.has(tag)) versionScore -= 15
  }

  const originArtists = artistNames(originInput.artists)
  const candidateArtists = artistNames(candidateInput.artists)
  const originSet = new Set(originArtists)
  const candidateSet = new Set(candidateArtists)
  const intersection = [...originSet].filter((name) => candidateSet.has(name)).length
  const union = new Set([...originSet, ...candidateSet]).size
  const artistDisjoint = originSet.size > 0 && candidateSet.size > 0 && intersection === 0
  let artistScore = 15
  if (union > 0) {
    const jaccard = intersection / union
    artistScore = jaccard === 0 ? -20 : 30 * jaccard
  }

  let durationScore = 12
  if (originDuration > 0 && candidateDuration > 0) {
    durationScore = diffSec <= 2
      ? 25
      : diffSec <= 5
        ? 25 - ((diffSec - 2) / 3) * 15
        : diffSec <= 12
          ? 5 + ((12 - diffSec) / 7) * 5
          : 0
  }

  const originAlbum = stripPunctuation(originInput.album ?? '')
  const candidateAlbum = stripPunctuation(candidateInput.album ?? '')
  const albumScore = originAlbum && candidateAlbum ? 10 * similarity(originAlbum, candidateAlbum) : 10

  const raw = titleScore + versionScore + artistScore + durationScore + albumScore
  const score = Math.max(0, Math.min(100, Math.round(raw)))
  return { score, isrcMatch: false, severeVersionConflict, extraVersionTag, excludeByDuration, artistDisjoint }
}

export function scoreTrackCandidate(origin: MusicTrack | TrackMatchCandidateInput, candidate: MusicTrack | TrackMatchCandidateInput): number {
  return evaluateTrackCandidate(origin, candidate).score
}

/** Eligibility for unattended cross-source playback fallback: score >= threshold and no harsh tag trap. */
export function isPlayableFallbackCandidate(
  origin: MusicTrack | TrackMatchCandidateInput,
  candidate: MusicTrack | TrackMatchCandidateInput,
  threshold = TRACK_MATCH_FALLBACK_THRESHOLD,
): boolean {
  const result = evaluateTrackCandidate(origin, candidate)
  return !result.severeVersionConflict && !result.extraVersionTag && !result.excludeByDuration && result.score >= threshold
}

export function buildTrackSearchKeywords(track: { title: string; artists: ReadonlyArray<{ name?: string }> }): string {
  const artist = track.artists.map((entry) => entry.name ?? '').filter(Boolean).join(' ')
  return `${track.title} ${artist}`.trim().slice(0, 120)
}
