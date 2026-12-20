/** Import a Netease playlist into the local library through the public playlist endpoints. */
import type { MusicPlaylist, MusicTrack } from '@shared/music/model'
import { musicApi } from './api'
import { logger } from './logger'

const IMPORT_PAGE_SIZE = 100
const IMPORT_MAX_PAGES = 10

export class PlaylistImportError extends Error {
  constructor(readonly reason: 'invalid' | 'empty') {
    super(reason)
  }
}

export interface PlaylistImportResult {
  playlist: MusicPlaylist
  imported: number
  truncated: boolean
  skipped?: number
}

export interface PlaylistTextEntry {
  title: string
  artist: string
}

export function parsePlaylistText(input: string, limit = 200): PlaylistTextEntry[] {
  const entries: PlaylistTextEntry[] = []
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:\[\d+\]|\d+[.\u3001)\uff09])\s*/, '')
    if (!line || line.startsWith('#')) continue
    const [titlePart, artistPart] = line.split(/\s+(?:-|—|–|\t)\s+|\t+/, 2)
    const title = titlePart?.trim() ?? ''
    if (!title) continue
    entries.push({ title, artist: artistPart?.trim() ?? '' })
    if (entries.length >= limit) break
  }
  return entries
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase()
}

export async function importPlaylistText(
  input: string,
  fallbackName: string,
): Promise<PlaylistImportResult> {
  const entries = parsePlaylistText(input)
  if (entries.length === 0) throw new PlaylistImportError('empty')
  const playlist = await musicApi.createPlaylist(fallbackName)
  const seen = new Set<string>()
  let imported = 0
  let skipped = 0
  try {
    for (const entry of entries) {
      const answer = await musicApi.search('song', `${entry.title} ${entry.artist}`.trim(), 1, 10)
      const match = answer.tracks.find((track) => {
        if (normalized(track.title) !== normalized(entry.title)) return false
        return !entry.artist || track.artists.some((artist) => normalized(artist.name).includes(normalized(entry.artist)))
      })
      if (!match) {
        skipped += 1
        continue
      }
      if (seen.has(match.id)) continue
      seen.add(match.id)
      await musicApi.addPlaylistItems(playlist.id, [match])
      imported += 1
    }
  } catch (error) {
    try {
      await musicApi.deletePlaylist(playlist.id)
    } catch (rollbackError) {
      logger.warn('music/playlist-import', '[inkstone] A half-imported text playlist could not be removed:', rollbackError)
    }
    throw error
  }
  if (imported === 0) {
    await musicApi.deletePlaylist(playlist.id)
    throw new PlaylistImportError('empty')
  }
  return { playlist, imported, truncated: false, skipped }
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
        await musicApi.addPlaylistItems(playlist.id, fresh)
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
