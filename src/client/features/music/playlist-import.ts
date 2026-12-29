/** Import a Netease playlist into the local library through the public playlist endpoints. */
import type { MusicPlaylist, MusicTrack } from '@shared/music/model'
import { PLAYLIST_IMPORT_AUTO_THRESHOLD, PLAYLIST_IMPORT_CONFIRM_THRESHOLD, evaluateTrackCandidate, scoreTrackCandidate } from '@shared/music/track-match'
import { musicApi } from './api'
import { ApiError } from '../../lib/api'
import { logger } from './logger'

const IMPORT_PAGE_SIZE = 100
const IMPORT_MAX_PAGES = 10
const MATCH_CONCURRENCY = 4
const SEARCH_MAX_ATTEMPTS = 3
const SEARCH_RETRY_BASE_MS = 500
const PLAYLIST_ADD_BATCH = 100

export class PlaylistImportError extends Error {
  constructor(readonly reason: 'invalid' | 'empty' | 'qq_unavailable', detail: string = reason) {
    super(detail)
  }
}

export type PlaylistTextSkipReason = 'not_found' | 'duplicate' | 'search_failed'

export interface PlaylistTextSkippedEntry {
  index: number
  query: PlaylistTextEntry
  reason: PlaylistTextSkipReason
}

export interface PlaylistImportResult {
  playlist: MusicPlaylist
  imported: number
  truncated: boolean
  skipped?: number
  skippedDetails?: PlaylistTextSkippedEntry[]
}

export interface PlaylistTextEntry {
  title: string
  artist: string
}

export interface PlaylistTextParseResult {
  entries: PlaylistTextEntry[]
  truncated: boolean
}

export type PlaylistTextOrder = 'title-artist' | 'artist-title'

export function parsePlaylistText(input: string, limit = 200, order: PlaylistTextOrder = 'title-artist'): PlaylistTextParseResult {
  const entries: PlaylistTextEntry[] = []
  let truncated = false
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:\[\d+\]|\d+[.\u3001)\uff09])\s*/, '')
    if (!line || line.startsWith('#')) continue
    const [titlePart, artistPart] = line.split(/\s+(?:-|—|–|\t)\s+|\t+/, 2)
    const first = titlePart?.trim() ?? ''
    const second = artistPart?.trim() ?? ''
    const entry = order === 'artist-title' ? { title: second, artist: first } : { title: first, artist: second }
    if (!entry.title) continue
    if (entries.length >= limit) {
      truncated = true
      break
    }
    entries.push(entry)
  }
  return { entries, truncated }
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase()
}

function abortableDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function searchWithBackoff(
  query: string,
  sources?: readonly string[],
): Promise<Awaited<ReturnType<typeof musicApi.search>>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await musicApi.search('song', query, 1, 10, undefined, sources)
    } catch (error) {
      const retryable = error instanceof ApiError && error.status === 429 && attempt < SEARCH_MAX_ATTEMPTS - 1
      if (!retryable) throw error
      const delay = error.retryAfterMs ?? SEARCH_RETRY_BASE_MS * 2 ** attempt
      await abortableDelay(delay)
    }
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const run = async (): Promise<void> => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await worker(items[index] as T, index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  return results
}

async function addInBatches(playlistId: string, tracks: readonly MusicTrack[]): Promise<void> {
  for (let start = 0; start < tracks.length; start += PLAYLIST_ADD_BATCH) {
    await musicApi.addPlaylistItems(playlistId, tracks.slice(start, start + PLAYLIST_ADD_BATCH))
  }
}

export async function importPlaylistText(
  input: string,
  fallbackName: string,
): Promise<PlaylistImportResult> {
  const parsed = parsePlaylistText(input)
  if (parsed.entries.length === 0) throw new PlaylistImportError('empty')
  const playlist = await musicApi.createPlaylist(fallbackName)
  const seen = new Set<string>()
  const chosen: MusicTrack[] = []
  const skippedDetails: PlaylistTextSkippedEntry[] = []
  try {
    const matches = await mapWithConcurrency(parsed.entries, MATCH_CONCURRENCY, async (entry) => {
      try {
        const answer = await searchWithBackoff(`${entry.title} ${entry.artist}`.trim())
        return {
          match: answer.tracks.find((track) => {
            if (normalized(track.title) !== normalized(entry.title)) return false
            return !entry.artist || track.artists.some((artist) => normalized(artist.name).includes(normalized(entry.artist)))
          }) ?? null,
          failed: false,
        }
      } catch (error) {
        logger.warn('music/playlist-import', '[inkstone] Text playlist search failed:', error)
        return { match: null, failed: true }
      }
    })
    for (const [index, result] of matches.entries()) {
      const entry = parsed.entries[index] as PlaylistTextEntry
      if (!result.match) {
        skippedDetails.push({ index, query: entry, reason: result.failed ? 'search_failed' : 'not_found' })
        continue
      }
      if (seen.has(result.match.id)) {
        skippedDetails.push({ index, query: entry, reason: 'duplicate' })
        continue
      }
      seen.add(result.match.id)
      chosen.push(result.match)
    }
    await addInBatches(playlist.id, chosen)
  } catch (error) {
    try {
      await musicApi.deletePlaylist(playlist.id)
    } catch (rollbackError) {
      logger.warn('music/playlist-import', '[inkstone] A half-imported text playlist could not be removed:', rollbackError)
    }
    throw error
  }
  if (chosen.length === 0) {
    await musicApi.deletePlaylist(playlist.id)
    throw new PlaylistImportError('empty')
  }
  return {
    playlist,
    imported: chosen.length,
    truncated: parsed.truncated,
    skipped: skippedDetails.length,
    skippedDetails,
  }
}

/** A share link, a playlist URL or a bare id; only the digits become the provider id. */
export function parseNeteasePlaylistId(input: string): string | null {
  const value = input.trim()
  if (/^\d{3,20}$/.test(value)) return value
  const match = value.match(/[?&#](?:id|playlistId)=(\d{3,20})/i)
    ?? value.match(/\/playlist\/(\d{3,20})/i)
  return match?.[1] ?? null
}

export async function importNeteasePlaylist(
  input: string,
  fallbackName: string,
): Promise<PlaylistImportResult> {
  const id = parseNeteasePlaylistId(input)
  if (!id) throw new PlaylistImportError('invalid')

  const first = await musicApi.playlist(id, 'netease', 1, IMPORT_PAGE_SIZE)
  if (first.tracks.length === 0) throw new PlaylistImportError('empty')

  const playlist = await musicApi.createPlaylist(first.playlist.name.trim() || fallbackName)
  const seen = new Set<string>()
  let imported = 0
  let truncated = false
  try {
    let page = 1
    let detail = first
    while (true) {
      const fresh: MusicTrack[] = []
      for (const track of detail.tracks) {
        if (!track.id || seen.has(track.id)) continue
        seen.add(track.id)
        fresh.push(track)
      }
      if (fresh.length > 0) {
        await addInBatches(playlist.id, fresh)
        imported += fresh.length
      }
      if (!detail.hasMore) break
      if (page >= IMPORT_MAX_PAGES) {
        truncated = true
        break
      }
      page += 1
      detail = await musicApi.playlist(id, 'netease', page, IMPORT_PAGE_SIZE)
    }
  } catch (error) {
    // A half-imported playlist is worse than none: remove the shell this call created. If cleanup
    // itself fails the original error still names the failure the reader can act on.
    try {
      await musicApi.deletePlaylist(playlist.id)
    } catch (rollbackError) {
      logger.warn('music/playlist-import', '[inkstone] A half-imported music playlist could not be removed:', rollbackError)
      // Best-effort rollback; the server may already have removed it or be unreachable.
    }
    throw error
  }

  return { playlist, imported, truncated }
}

export type PlaylistMatchStatus = 'auto' | 'pending' | 'missing'

export interface PlaylistMatchItem {
  index: number
  query: PlaylistTextEntry
  status: PlaylistMatchStatus
  best: MusicTrack | null
  score: number
  candidates: MusicTrack[]
}

export interface PlaylistMatchStats {
  auto: number
  pending: number
  missing: number
}

/** Extract a QQ playlist numeric id from a y.qq.com or music.qq.com URL. */
export function parseQqPlaylistId(input: string): string | null {
  const value = input.trim()
  if (!/qq\.com/i.test(value)) return null
  const match = value.match(/[?&#]id=(\d{4,20})/i) ?? value.match(/\/playlist\/(\d{4,20})/i)
  return match?.[1] ?? null
}

export function parsePlaylistLinkSource(input: string): { provider: 'netease' | 'qq'; id: string } | null {
  const qqId = parseQqPlaylistId(input)
  if (qqId) return { provider: 'qq', id: qqId }
  const neteaseId = parseNeteasePlaylistId(input)
  return neteaseId ? { provider: 'netease', id: neteaseId } : null
}

/**
 * Read a QQ playlist from the upstream provider. QQ private playlists commonly reject with 4000 or
 * musicu 500003: surface that honestly as 'qq_unavailable' and never fabricate tracks.
 */
export async function fetchQqPlaylistEntries(input: string): Promise<PlaylistTextEntry[]> {
  const id = parseQqPlaylistId(input)
  if (!id) throw new PlaylistImportError('invalid')
  let answer: { tracks: MusicTrack[] }
  try {
    answer = await musicApi.playlist(id, 'qq', 1, IMPORT_PAGE_SIZE)
  } catch (error) {
    logger.warn('music/playlist-import', '[inkstone] QQ playlist upstream could not be read:', error)
    throw new PlaylistImportError('qq_unavailable', error instanceof Error ? error.message : String(error))
  }
  if (!answer.tracks || answer.tracks.length === 0) throw new PlaylistImportError('empty')
  return answer.tracks.map((track) => ({
    title: track.title,
    artist: track.artists.map((artist) => artist.name).join(', '),
  }))
}

export function scoreCandidatesForEntry(
  entry: PlaylistTextEntry,
  tracks: readonly MusicTrack[],
): { status: PlaylistMatchStatus; best: MusicTrack | null; score: number; candidates: MusicTrack[] } {
  const origin = { title: entry.title, artists: entry.artist ? [entry.artist] : [] }
  const ranked = tracks
    .map((track) => {
      const evaluation = evaluateTrackCandidate(origin, track)
      return { track, score: scoreTrackCandidate(origin, track), clean: !evaluation.severeVersionConflict && !evaluation.extraVersionTag }
    })
    .sort((a, b) => b.score - a.score)
  const top = ranked[0]
  const candidates = ranked.slice(0, 5).map((item) => item.track)
  if (!top) return { status: 'missing', best: null, score: 0, candidates }
  if (top.score >= PLAYLIST_IMPORT_AUTO_THRESHOLD && top.clean) {
    return { status: 'auto', best: top.track, score: top.score, candidates }
  }
  if (top.score >= PLAYLIST_IMPORT_CONFIRM_THRESHOLD) {
    return { status: 'pending', best: top.track, score: top.score, candidates }
  }
  return { status: 'missing', best: top.track, score: top.score, candidates }
}

export async function matchPlaylistTextEntries(
  entries: readonly PlaylistTextEntry[],
  sources: readonly string[] = [],
): Promise<PlaylistMatchItem[]> {
  return mapWithConcurrency(entries, MATCH_CONCURRENCY, async (entry, index) => {
    let tracks: MusicTrack[] = []
    try {
      const answer = await searchWithBackoff((entry.title + ' ' + entry.artist).trim(), sources)
      tracks = answer.tracks
    } catch (error) {
      logger.warn('music/playlist-import', '[inkstone] Cross-source playlist match search failed for entry:', index, error)
    }
    const scored = scoreCandidatesForEntry(entry, tracks)
    return {
      index,
      query: entry,
      status: scored.status,
      best: scored.best,
      score: scored.score,
      candidates: scored.candidates,
    }
  })
}

export function playlistMatchStats(items: readonly PlaylistMatchItem[]): PlaylistMatchStats {
  const stats: PlaylistMatchStats = { auto: 0, pending: 0, missing: 0 }
  for (const item of items) stats[item.status] += 1
  return stats
}

/** Resolve the track chosen by the user; unconfirmed pending and missing rows are excluded. */
export function chosenTrackForItem(
  item: PlaylistMatchItem,
  selections: Readonly<Record<number, string>> = {},
): MusicTrack | null {
  const selectedId = selections[item.index]
  if (selectedId !== undefined) {
    if (!selectedId) return null
    return item.candidates.find((track) => track.provider + ':' + track.id === selectedId || track.id === selectedId)
      ?? item.candidates.find((track) => track.id === selectedId)
      ?? (item.best?.id === selectedId ? item.best : null)
  }
  if (item.status === 'auto') return item.best
  return null
}

/** Create a playlist from chosen matches; roll back the shell playlist on any write failure. */
export async function commitMatchedPlaylist(
  name: string,
  items: readonly PlaylistMatchItem[],
  selections: Readonly<Record<number, string>> = {},
): Promise<{ playlist: MusicPlaylist; imported: number }> {
  const chosen: MusicTrack[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const track = chosenTrackForItem(item, selections)
    if (!track || seen.has(track.id)) continue
    seen.add(track.id)
    chosen.push(track)
  }
  if (chosen.length === 0) throw new PlaylistImportError('empty')
  const playlist = await musicApi.createPlaylist(name.trim() || 'Imported')
  try {
    await addInBatches(playlist.id, chosen)
  } catch (error) {
    try {
      await musicApi.deletePlaylist(playlist.id)
    } catch (rollbackError) {
      logger.warn('music/playlist-import', '[inkstone] Matched playlist rollback failed after write error:', rollbackError)
    }
    throw error
  }
  return { playlist, imported: chosen.length }
}

function csvCell(value: string | number): string {
  const text = String(value)
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

export function playlistMatchCsv(
  items: readonly PlaylistMatchItem[],
  selections: Readonly<Record<number, string>> = {},
): string {
  const rows = [['index', 'query_title', 'query_artist', 'status', 'matched_title', 'matched_artist', 'provider', 'score']]
  for (const item of items) {
    const chosen = chosenTrackForItem(item, selections)
    rows.push([
      String(item.index + 1),
      item.query.title,
      item.query.artist,
      item.status,
      chosen?.title ?? '',
      chosen ? chosen.artists.map((artist) => artist.name).join(', ') : '',
      chosen?.provider ?? '',
      String(item.score),
    ])
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export function playlistMatchJson(
  items: readonly PlaylistMatchItem[],
  selections: Readonly<Record<number, string>> = {},
): string {
  const rows = items.map((item) => {
    const chosen = chosenTrackForItem(item, selections)
    return {
      index: item.index + 1,
      query: item.query,
      status: item.status,
      matched: chosen ? { title: chosen.title, provider: chosen.provider, providerId: chosen.providerId } : null,
      score: item.score,
    }
  })
  return JSON.stringify(rows, null, 2)
}
