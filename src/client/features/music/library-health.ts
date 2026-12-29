import { MUSIC_LIMITS } from '@shared/music/constants'
import { musicArtistNames } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import { musicApi } from './api'

export type MusicDuplicateReason = 'same_reference' | 'similar_metadata'

export interface MusicDuplicateGroup {
  key: string
  tracks: MusicTrack[]
  /** `exact` groups share a real content hash; `suspected` groups only share metadata or references. */
  confidence: 'exact' | 'suspected'
  reason?: MusicDuplicateReason
}

export type MusicHealthIssueReason =
  | 'missing_audio'
  | 'missing_duration'
  | 'missing_cover'
  | 'unscanned_metadata'
  | 'metadata_scan_failed'

export interface MusicHealthIssue {
  trackId: string
  title: string
  reason: MusicHealthIssueReason
}

export interface MusicLibraryHealth {
  duplicates: MusicDuplicateGroup[]
  suspected: MusicDuplicateGroup[]
  issues: MusicHealthIssue[]
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/i
const DURATION_TOLERANCE_MS = 2_000
const HEALTH_PAGE_SIZE = 100

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase()
}

function isStoredLocal(track: MusicTrack): boolean {
  return track.source === 'upload' || track.source === 'download'
}

export function scanMusicLibrary(tracks: readonly MusicTrack[]): MusicLibraryHealth {
  const exact = new Map<string, MusicTrack[]>()
  const references = new Map<string, MusicTrack[]>()
  const metadata = new Map<string, MusicTrack[]>()
  const assignedToSuspected = new Set<string>()

  for (const track of tracks) {
    const sha256 = track.sha256.trim()
    if (SHA256_PATTERN.test(sha256)) {
      const key = sha256.toLowerCase()
      const group = exact.get(key) ?? []
      group.push(track)
      exact.set(key, group)
      continue
    }
    if (track.providerId && (track.provider === 'webdav' || track.provider === 'alist' || !isStoredLocal(track))) {
      const refKey = `${track.provider}:${track.providerId}`
      const group = references.get(refKey) ?? []
      group.push(track)
      references.set(refKey, group)
    }
    const artists = normalized(track.artists.map((artist) => artist.name).join('/'))
    const title = normalized(track.title)
    if (!title) continue
    const base = `${title}|${artists}`
    const group = metadata.get(base) ?? []
    group.push(track)
    metadata.set(base, group)
  }

  const duplicates: MusicDuplicateGroup[] = [...exact.entries()]
    .filter(([, entries]) => entries.length > 1)
    .map(([key, entries]) => ({ key: `sha256:${key}`, tracks: entries, confidence: 'exact' }))

  const suspected: MusicDuplicateGroup[] = []
  for (const [key, entries] of references.entries()) {
    if (entries.length <= 1) continue
    for (const track of entries) assignedToSuspected.add(track.id)
    suspected.push({
      key: `ref:${key}`,
      tracks: entries,
      confidence: 'suspected',
      reason: 'same_reference',
    })
  }
  for (const [base, entries] of metadata.entries()) {
    const candidates = entries
      .filter((track) => !assignedToSuspected.has(track.id))
      .sort((a, b) => a.durationMs - b.durationMs)
    let cluster: MusicTrack[] = []
    const flush = (): void => {
      if (cluster.length > 1) {
        suspected.push({
          key: `similar:${base}:${cluster[0]?.id ?? suspected.length}`,
          tracks: cluster,
          confidence: 'suspected',
          reason: 'similar_metadata',
        })
      }
      cluster = []
    }
    for (const track of candidates) {
      const anchor = cluster[0]
      if (anchor && track.durationMs - anchor.durationMs > DURATION_TOLERANCE_MS) flush()
      cluster.push(track)
    }
    flush()
  }

  const issues: MusicHealthIssue[] = []
  for (const track of tracks) {
    if (isStoredLocal(track) && !track.r2Key) {
      issues.push({ trackId: track.id, title: track.title, reason: 'missing_audio' })
    } else if (track.durationMs <= 0) {
      issues.push({ trackId: track.id, title: track.title, reason: 'missing_duration' })
    }
    if (track.r2Key && !track.coverKey && !track.coverUrl) {
      issues.push({ trackId: track.id, title: track.title, reason: 'missing_cover' })
    }
    if (track.r2Key && (track.metadataScannedAt === null || track.metadataScannedAt === undefined)) {
      issues.push({ trackId: track.id, title: track.title, reason: 'unscanned_metadata' })
    }
    if (track.metadataScanError) {
      issues.push({ trackId: track.id, title: track.title, reason: 'metadata_scan_failed' })
    }
  }
  return { duplicates, suspected, issues }
}

/**
 * Read every library page in bounded requests so the scan sees all rows without one oversized
 * response. Callers already hold the first page, which this re-reads and de-duplicates by id.
 */
export async function fetchAllLibraryTracks(initial: readonly MusicTrack[] = []): Promise<MusicTrack[]> {
  const providers = ['upload', 'download', 'webdav', 'alist'] as const
  const pageSize = Math.min(HEALTH_PAGE_SIZE, MUSIC_LIMITS.trackListMax)
  const byId = new Map(initial.map((track) => [track.id, track]))
  for (const provider of providers) {
    let page = 1
    while (true) {
      const answer = await musicApi.tracks(provider, page, pageSize)
      for (const track of answer.items) byId.set(track.id, track)
      if (!answer.hasMore || answer.items.length === 0) break
      page += 1
    }
  }
  return [...byId.values()]
}

export function musicTrackDisplayTitle(track: MusicTrack): string {
  const artists = musicArtistNames(track)
  return artists ? `${track.title} — ${artists}` : track.title
}
