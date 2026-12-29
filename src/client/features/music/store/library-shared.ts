/**
 * Music library request helpers, error keys, input shapes and optimistic-update utilities.
 *
 * The store and its action modules share these helpers so every write goes through the same
 * `MusicLibraryError` wrapping and the same local row ordering.
 */
import { MUSIC_LIMITS } from '@shared/music/constants'
import { ApiError, type RequestOptions } from '../../../lib/api'
import { musicApi } from '../api'
import type { MusicDownload, MusicHistoryEntry, MusicPlaylist, MusicRecentEntry, MusicTrack } from '@shared/music/model'
import type { MusicLibraryState } from './library'

export type MusicHistoryItem = MusicHistoryEntry & { track: MusicTrack | null }
export type MusicDownloadItem = MusicDownload & { track: MusicTrack | null }

export interface MusicLibraryPlaylistInput {
  name: string
  description?: string
  folderId?: string | null
  tags?: string[]
}

export interface MusicHistoryInput {
  track: MusicTrack
  durationPlayed?: number
  completed?: boolean
  contextType?: string
  contextId?: string
}

export interface MusicRecentInput {
  kind: MusicRecentEntry['kind']
  providerId: string
  name: string
  coverUrl: string
}

export const MUSIC_LIBRARY_ERROR_KEYS = {
  load: 'music.library.error.load',
  partial: 'music.library.error.partial',
  favorite: 'music.library.error.favorite',
  history: 'music.library.error.history',
  recent: 'music.library.error.recent',
  playlist: 'music.library.error.playlist',
  collaboration: 'music.library.error.collaboration',
  download: 'music.library.error.download',
} as const satisfies Record<string, import('@shared/music/i18n-keys').MusicMessageKey>

/** A history write for the same track inside this window is dropped: playing on repeat is not 30 rows. */
export const HISTORY_WRITE_WINDOW_MS = 30_000

export const ENDPOINTS = {
  favorites: '/api/music/library/favorites',
  history: '/api/music/library/history',
  recent: '/api/music/library/recent',
  playlists: '/api/music/library/playlists',
  playlistFolders: '/api/music/library/playlist-folders',
  tracks: '/api/music/library/tracks',
  downloads: '/api/music/downloads',
  uploads: '/api/music/uploads',
} as const

export interface ItemsAnswer<T> {
  items: T[]
  total?: number
}

export interface PlaylistAnswer {
  playlist?: MusicPlaylist
}

export interface PlaylistItemsAnswer {
  items: MusicTrack[]
  total?: number
}

export interface DownloadAnswer {
  download?: MusicDownload
}

export class MusicLibraryError extends Error {
  readonly status: number

  constructor(status: number, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MusicLibraryError'
    this.status = status
  }
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type MusicRequestOptions = RequestOptions & { formData?: FormData }

export async function musicRequest<T>(path: string, options: MusicRequestOptions = {}): Promise<T> {
  try {
    return await musicApi.request<T>(path, options)
  } catch (error) {
    if (error instanceof ApiError) {
      throw new MusicLibraryError(error.status, error.serverMessage ?? error.message, { cause: error })
    }
    throw error
  }
}

export function requestBody(body: unknown): MusicRequestOptions {
  return { method: 'POST', body }
}

export function patchBody(body: unknown): MusicRequestOptions {
  return { method: 'PATCH', body }
}

export function itemsOf<T>(answer: ItemsAnswer<T> | undefined): T[] | null {
  return answer && Array.isArray(answer.items) ? answer.items : null
}

/** The planned routes differ on whether a row comes back bare or wrapped; accept either. */
export function unwrapPlaylist(answer: MusicPlaylist | PlaylistAnswer): MusicPlaylist | null {
  const wrapped = (answer as PlaylistAnswer).playlist
  if (wrapped && typeof wrapped.id === 'string') return wrapped
  const direct = answer as MusicPlaylist
  return typeof direct.id === 'string' ? direct : null
}

export function unwrapDownload(answer: MusicDownload | DownloadAnswer): MusicDownload | null {
  const wrapped = (answer as DownloadAnswer).download
  if (wrapped && typeof wrapped.id === 'string') return wrapped
  const direct = answer as MusicDownload
  return typeof direct.id === 'string' ? direct : null
}

export function recentId(input: MusicRecentInput): string {
  return `${input.kind}:${input.providerId}`
}

/** Pinned playlists lead, then the shelf order the server keeps; pinning should move a row now. */
export function orderedPlaylists(list: readonly MusicPlaylist[]): MusicPlaylist[] {
  return list.toSorted((left, right) => {
    const leftPin = left.pinnedAt ?? 0
    const rightPin = right.pinnedAt ?? 0
    if (leftPin !== rightPin) return rightPin - leftPin
    if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder
    return left.createdAt - right.createdAt
  })
}

export function touchedRecent(list: readonly MusicRecentEntry[], input: MusicRecentInput, at: number): MusicRecentEntry[] {
  const id = recentId(input)
  const existing = list.find((entry) => entry.id === id)
  const entry: MusicRecentEntry = {
    id,
    kind: input.kind,
    providerId: input.providerId,
    name: input.name,
    coverUrl: input.coverUrl,
    lastPlayedAt: at,
    playCount: (existing?.playCount ?? 0) + 1,
  }
  return [entry, ...list.filter((one) => one.id !== id)].slice(0, MUSIC_LIMITS.recentEntries)
}

export function downloadStatus(action: 'pause' | 'resume' | 'retry' | 'cancel'): MusicDownload['status'] {
  if (action === 'pause') return 'paused'
  if (action === 'cancel') return 'canceled'
  if (action === 'retry') return 'queued'
  return 'running'
}

export type MusicLibrarySet = (
  partial: Partial<MusicLibraryState> | ((state: MusicLibraryState) => Partial<MusicLibraryState>),
) => void
export type MusicLibraryGet = () => MusicLibraryState
