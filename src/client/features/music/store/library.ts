/**
 * The account's music library as this device last saw it.
 *
 * Reads follow the planned `/api/music/library/*` routes; writes are optimistic and rolled back when
 * the Worker refuses them. The server is still the authority: a successful write replaces the local
 * row with whatever came back, and a reload replaces the whole cache.
 *
 * The endpoints and answer shapes are the port's contract. No Worker route is implemented here; a
 * missing route surfaces as the same error a failed one does, which is what the three-state pages
 * need while the backend catches up.
 */
import { create } from 'zustand'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicDownloadListPayload } from '@shared/music/api'
import { ApiError, type RequestOptions } from '../../../lib/api'
import { musicApi } from '../api'
import type {
  MusicDownload,
  MusicFavorite,
  MusicFavoriteTrack,
  MusicHistoryEntry,
  MusicPlaylist,
  MusicPlaylistFolder,
  MusicPlaylistInvite,
  MusicRecentEntry,
  MusicSettings,
  MusicTrack,
  MusicUpload,
} from '@shared/music/model'

export type MusicHistoryItem = MusicHistoryEntry & { track: MusicTrack | null }
export type MusicDownloadItem = MusicDownload & { track: MusicTrack | null }

export interface MusicLibraryPlaylistInput {
  name: string
  description?: string
  folderId?: string | null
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
} as const

/** A history write for the same track inside this window is dropped: playing on repeat is not 30 rows. */
export const HISTORY_WRITE_WINDOW_MS = 30_000

const ENDPOINTS = {
  favorites: '/api/music/library/favorites',
  history: '/api/music/library/history',
  recent: '/api/music/library/recent',
  playlists: '/api/music/library/playlists',
  playlistFolders: '/api/music/library/playlist-folders',
  tracks: '/api/music/library/tracks',
  downloads: '/api/music/downloads',
  uploads: '/api/music/uploads',
} as const

interface ItemsAnswer<T> {
  items: T[]
  total?: number
}

interface PlaylistAnswer {
  playlist?: MusicPlaylist
}

interface PlaylistItemsAnswer {
  items: MusicTrack[]
  total?: number
}

interface DownloadAnswer {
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type MusicRequestOptions = RequestOptions & { formData?: FormData }

async function musicRequest<T>(path: string, options: MusicRequestOptions = {}): Promise<T> {
  try {
    return await musicApi.request<T>(path, options)
  } catch (error) {
    if (error instanceof ApiError) {
      throw new MusicLibraryError(error.status, error.serverMessage ?? error.message, { cause: error })
    }
    throw error
  }
}

function requestBody(body: unknown): MusicRequestOptions {
  return { method: 'POST', body }
}

function patchBody(body: unknown): MusicRequestOptions {
  return { method: 'PATCH', body }
}

function itemsOf<T>(answer: ItemsAnswer<T> | undefined): T[] | null {
  return answer && Array.isArray(answer.items) ? answer.items : null
}

/** The planned routes differ on whether a row comes back bare or wrapped; accept either. */
function unwrapPlaylist(answer: MusicPlaylist | PlaylistAnswer): MusicPlaylist | null {
  const wrapped = (answer as PlaylistAnswer).playlist
  if (wrapped && typeof wrapped.id === 'string') return wrapped
  const direct = answer as MusicPlaylist
  return typeof direct.id === 'string' ? direct : null
}

function unwrapDownload(answer: MusicDownload | DownloadAnswer): MusicDownload | null {
  const wrapped = (answer as DownloadAnswer).download
  if (wrapped && typeof wrapped.id === 'string') return wrapped
  const direct = answer as MusicDownload
  return typeof direct.id === 'string' ? direct : null
}

function recentId(input: MusicRecentInput): string {
  return `${input.kind}:${input.providerId}`
}

/** Pinned playlists lead, then the shelf order the server keeps; pinning should move a row now. */
function orderedPlaylists(list: readonly MusicPlaylist[]): MusicPlaylist[] {
  return list.toSorted((left, right) => {
    const leftPin = left.pinnedAt ?? 0
    const rightPin = right.pinnedAt ?? 0
    if (leftPin !== rightPin) return rightPin - leftPin
    if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder
    return left.createdAt - right.createdAt
  })
}

function touchedRecent(list: readonly MusicRecentEntry[], input: MusicRecentInput, at: number): MusicRecentEntry[] {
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

function downloadStatus(action: 'pause' | 'resume' | 'retry' | 'cancel'): MusicDownload['status'] {
  if (action === 'pause') return 'paused'
  if (action === 'cancel') return 'canceled'
  if (action === 'retry') return 'queued'
  return 'running'
}

export interface MusicLibraryState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  errorDetail: string | null
  favorites: MusicFavoriteTrack[]
  /** The server's total, so a page knows whether the loaded window is the whole list. */
  favoritesTotal: number
  /** False when the sync ceiling stopped loading before the server total. */
  favoritesComplete: boolean
  history: MusicHistoryItem[]
  recent: MusicRecentEntry[]
  playlists: MusicPlaylist[]
  playlistFolders: MusicPlaylistFolder[]
  playlistInvites: MusicPlaylistInvite[]
  downloads: MusicDownloadItem[]
  uploads: MusicUpload[]
  loadedAt: number
  /** Bumped when a track snapshot changes outside this store, so track-listing pages reload. */
  trackRevision: number
  bumpTrackRevision: () => void
  load: () => Promise<void>
  /** Fill in favourites past the first page; the heart state on every row depends on this list. */
  loadAllFavorites: () => Promise<void>
  reset: () => void
  isFavorite: (trackId: string) => boolean
  toggleFavorite: (track: MusicTrack) => Promise<boolean>
  setFavoritePinned: (trackId: string, pinned: boolean) => Promise<boolean>
  recordHistory: (input: MusicHistoryInput) => Promise<void>
  touchRecent: (input: MusicRecentInput) => Promise<void>
  createPlaylist: (input: MusicLibraryPlaylistInput) => Promise<MusicPlaylist>
  updatePlaylist: (id: string, patch: { name?: string; description?: string; coverUrl?: string; folderId?: string | null; pinned?: boolean }) => Promise<boolean>
  createPlaylistFolder: (name: string) => Promise<MusicPlaylistFolder>
  updatePlaylistFolder: (id: string, name: string) => Promise<boolean>
  deletePlaylistFolder: (id: string) => Promise<boolean>
  deletePlaylist: (id: string) => Promise<boolean>
  sharePlaylist: (id: string, shared: boolean) => Promise<string | null>
  uploadPlaylistCover: (id: string, cover: Blob, filename?: string) => Promise<void>
  removePlaylistCover: (id: string) => Promise<void>
  invitePlaylistMember: (id: string, username: string) => Promise<boolean>
  removePlaylistMember: (id: string, memberId: string) => Promise<boolean>
  respondToPlaylistInvite: (playlistId: string, status: 'accepted' | 'declined') => Promise<boolean>
  leavePlaylist: (id: string) => Promise<boolean>
  addPlaylistTracks: (id: string, tracks: readonly MusicTrack[]) => Promise<void>
  removePlaylistTrack: (id: string, trackId: string) => Promise<boolean>
  requestDownload: (
    track: MusicTrack,
    quality: MusicSettings['downloadQuality'],
    format: MusicSettings['downloadFormat'],
  ) => Promise<void>
  controlDownload: (id: string, action: 'pause' | 'resume' | 'retry' | 'cancel') => Promise<void>
  upsertDownload: (download: MusicDownload) => void
  upsertUpload: (upload: MusicUpload) => void
  removeUpload: (id: string) => void
}

const lastHistoryWrite = new Map<string, number>()

export const useMusicLibrary = create<MusicLibraryState>((set, get) => ({
  status: 'idle',
  error: null,
  errorDetail: null,
  favorites: [],
  favoritesTotal: 0,
  favoritesComplete: true,
  history: [],
  recent: [],
  playlists: [],
  playlistFolders: [],
  playlistInvites: [],
  downloads: [],
  uploads: [],
  loadedAt: 0,
  trackRevision: 0,

  bumpTrackRevision() {
    set((state) => ({ trackRevision: state.trackRevision + 1 }))
  },

  async load() {
    set({ status: 'loading', error: null, errorDetail: null })
    try {
      // One slow or failing secondary shelf must not hide the favourites and playlists that did
      // answer; a partial answer renders, with a visible warning rather than a blank page.
      const settled = await Promise.allSettled([
        musicRequest<ItemsAnswer<MusicFavoriteTrack>>(`${ENDPOINTS.favorites}?limit=${MUSIC_LIMITS.libraryPageSize * 2}`),
        musicRequest<ItemsAnswer<MusicHistoryItem>>(ENDPOINTS.history),
        musicRequest<ItemsAnswer<MusicRecentEntry>>(ENDPOINTS.recent),
        musicRequest<ItemsAnswer<MusicPlaylist> & { folders?: MusicPlaylistFolder[]; invites?: MusicPlaylistInvite[] }>(ENDPOINTS.playlists),
        musicRequest<MusicDownloadListPayload>(ENDPOINTS.downloads),
        musicRequest<ItemsAnswer<MusicUpload>>(ENDPOINTS.uploads),
      ])
      const failed = settled.filter((result) => result.status === 'rejected')
      if (failed.length === settled.length) throw failed[0]!.reason
      const valueAt = <T,>(index: number, fallback: T): T => {
        const result = settled[index]
        return result?.status === 'fulfilled' ? result.value as T : fallback
      }
      const favorites = valueAt<ItemsAnswer<MusicFavoriteTrack>>(0, { items: [] })
      const history = valueAt<ItemsAnswer<MusicHistoryItem>>(1, { items: [] })
      const recent = valueAt<ItemsAnswer<MusicRecentEntry>>(2, { items: [] })
      const playlists = valueAt<ItemsAnswer<MusicPlaylist> & { folders?: MusicPlaylistFolder[]; invites?: MusicPlaylistInvite[] }>(3, { items: [] })
      const downloads = valueAt<MusicDownloadListPayload>(4, { items: [] })
      const uploads = valueAt<ItemsAnswer<MusicUpload>>(5, { items: [] })
      const favoriteItems = itemsOf(favorites) ?? []
      const favoriteTotal = favorites.total ?? favoriteItems.length
      set({
        status: 'ready',
        error: failed.length > 0 ? MUSIC_LIBRARY_ERROR_KEYS.partial : null,
        errorDetail: failed.length > 0 ? describe(failed[0]!.reason) : null,
        favorites: favoriteItems,
        favoritesTotal: favoriteTotal,
        favoritesComplete: favoriteItems.length >= favoriteTotal,
        history: itemsOf(history) ?? [],
        recent: itemsOf(recent) ?? [],
        playlists: itemsOf(playlists) ?? [],
        playlistFolders: Array.isArray(playlists.folders) ? playlists.folders : [],
        playlistInvites: Array.isArray(playlists.invites) ? playlists.invites : [],
        downloads: Array.isArray(downloads.items) ? downloads.items : [],
        uploads: itemsOf(uploads) ?? [],
        loadedAt: Date.now(),
      })
    } catch (error) {
      set({
        status: 'error',
        error: MUSIC_LIBRARY_ERROR_KEYS.load,
        errorDetail: describe(error),
      })
    }
  },

  async loadAllFavorites() {
    const { favorites, favoritesTotal, status } = get()
    if (status !== 'ready' || favorites.length >= favoritesTotal) return
    const pageSize = MUSIC_LIMITS.libraryPageSize * 2
    const seen = new Set(favorites.map((entry) => entry.id))
    const all = [...favorites]
    const lastPage = Math.ceil(favoritesTotal / pageSize)
    for (let page = 2; page <= lastPage; page += 1) {
      if (all.length >= MUSIC_LIMITS.favoriteSyncLimit) break
      try {
        const answer = await musicRequest<ItemsAnswer<MusicFavoriteTrack>>(
          `${ENDPOINTS.favorites}?page=${page}&limit=${pageSize}`,
        )
        const items = itemsOf(answer) ?? []
        let added = 0
        for (const item of items) {
          if (seen.has(item.id)) continue
          seen.add(item.id)
          all.push(item)
          added += 1
          if (all.length >= MUSIC_LIMITS.favoriteSyncLimit) break
        }
        if (added === 0) break
      } catch (error) {
        set({
          error: MUSIC_LIBRARY_ERROR_KEYS.partial,
          errorDetail: describe(error),
        })
        break
      }
    }
    const current = get().favorites
    const currentIds = new Set(current.map((entry) => entry.id))
    const initialIds = new Set(favorites.map((entry) => entry.id))
    const merged = [
      ...current,
      ...all.filter((entry) => !currentIds.has(entry.id) && !initialIds.has(entry.id)),
    ]
    set({
      favorites: merged,
      favoritesTotal: Math.max(favoritesTotal, merged.length),
      favoritesComplete: merged.length >= favoritesTotal,
    })
  },

  reset() {
    lastHistoryWrite.clear()
    set({
      status: 'idle',
      error: null,
      errorDetail: null,
      favorites: [],
      favoritesTotal: 0,
      favoritesComplete: true,
      history: [],
      recent: [],
      playlists: [],
      playlistFolders: [],
      playlistInvites: [],
      downloads: [],
      uploads: [],
      loadedAt: 0,
    })
  },

  isFavorite(trackId) {
    return get().favorites.some((track) => track.id === trackId)
  },

  async toggleFavorite(track) {
    const before = get().favorites
    const beforeTotal = get().favoritesTotal
    const exists = before.some((entry) => entry.id === track.id)
    const optimistic = exists
      ? before.filter((entry) => entry.id !== track.id)
      : [{ ...track, pinnedAt: null }, ...before]
    const total = Math.max(0, beforeTotal + (exists ? -1 : 1))
    set({
      favorites: optimistic,
      favoritesTotal: total,
      favoritesComplete: optimistic.length >= total,
      error: null,
      errorDetail: null,
    })
    try {
      if (exists) {
        await musicRequest<{ ok: true }>(
          `${ENDPOINTS.favorites}/${encodeURIComponent(track.id)}`,
          { method: 'DELETE' },
        )
        set({ favorites: get().favorites.filter((entry) => entry.id !== track.id) })
      } else {
        await musicRequest<{ ok: true }>(ENDPOINTS.favorites, requestBody({ track }))
        // The write answers with `ok`, not the row; the local copy is the same track the server
        // stored, so the optimistic list is what stays.
        set({ favorites: [
          { ...track, pinnedAt: null },
          ...get().favorites.filter((entry) => entry.id !== track.id),
        ] })
      }
      return !exists
    } catch (error) {
      set((state) => {
        const favorites = exists
          ? state.favorites.some((entry) => entry.id === track.id)
            ? state.favorites
            : [{ ...track, pinnedAt: null }, ...state.favorites]
          : state.favorites.filter((entry) => entry.id !== track.id)
        const total = Math.max(favorites.length, beforeTotal + (exists ? 1 : -1))
        return {
          favorites,
          favoritesTotal: total,
          favoritesComplete: favorites.length >= total,
          error: MUSIC_LIBRARY_ERROR_KEYS.favorite,
          errorDetail: describe(error),
        }
      })
      return exists
    }
  },

  async setFavoritePinned(trackId, pinned) {
    const previousPinnedAt = get().favorites.find((entry) => entry.id === trackId)?.pinnedAt ?? null
    const pinnedAt = pinned ? Date.now() : null
    set({
      favorites: get().favorites.map((entry) => (
        entry.id === trackId ? { ...entry, pinnedAt } : entry
      )),
      error: null,
      errorDetail: null,
    })
    try {
      const answer = await musicRequest<MusicFavorite>(
        `${ENDPOINTS.favorites}/${encodeURIComponent(trackId)}`,
        patchBody({ pinned }),
      )
      set({
        favorites: get().favorites.map((entry) => (
          entry.id === trackId ? { ...entry, pinnedAt: answer.pinnedAt } : entry
        )),
      })
      return true
    } catch (error) {
      set({
        favorites: get().favorites.map((entry) => (
          entry.id === trackId ? { ...entry, pinnedAt: previousPinnedAt } : entry
        )),
        error: MUSIC_LIBRARY_ERROR_KEYS.favorite,
        errorDetail: describe(error),
      })
      return false
    }
  },

  async recordHistory(input) {
    const now = Date.now()
    const previous = lastHistoryWrite.get(input.track.id) ?? 0
    if (now - previous < HISTORY_WRITE_WINDOW_MS) return
    lastHistoryWrite.set(input.track.id, now)
    try {
      // Provider tracks carry the upstream id in `id`; the server upserts the snapshot and answers
      // with the library row, which is the id its history foreign key can actually point at.
      const answer = await musicRequest<{ ok: true; entry: MusicHistoryEntry }>(ENDPOINTS.history, requestBody({
        track: input.track,
        playedAt: now,
        durationPlayed: input.durationPlayed ?? 0,
        completed: input.completed ?? false,
        contextType: input.contextType ?? '',
        contextId: input.contextId ?? '',
        timezoneOffset: -new Date().getTimezoneOffset(),
      }))
      const entry: MusicHistoryItem = { ...answer.entry, track: input.track }
      set({ history: [entry, ...get().history].slice(0, MUSIC_LIMITS.historyEntries) })
    } catch (error) {
      // The window is cleared so the next real play can try again rather than being dropped as a
      // duplicate of a write that never happened.
      lastHistoryWrite.delete(input.track.id)
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.history, errorDetail: describe(error) })
    }
  },

  async touchRecent(input) {
    const before = get().recent
    const at = Date.now()
    set({ recent: touchedRecent(before, input, at), error: null, errorDetail: null })
    try {
      await musicRequest<{ ok: true }>(ENDPOINTS.recent, requestBody({
        kind: input.kind,
        providerId: input.providerId,
        name: input.name,
        coverUrl: input.coverUrl,
      }))
    } catch (error) {
      set({
        recent: before,
        error: MUSIC_LIBRARY_ERROR_KEYS.recent,
        errorDetail: describe(error),
      })
    }
  },

  async createPlaylist(input) {
    try {
      const answer = await musicRequest<PlaylistAnswer | MusicPlaylist>(ENDPOINTS.playlists, requestBody({
        name: input.name,
        description: input.description ?? '',
        folderId: input.folderId ?? null,
      }))
      const playlist = unwrapPlaylist(answer)
      if (!playlist) throw new MusicLibraryError(200, 'The created playlist was not returned')
      set({ playlists: [...get().playlists, playlist], error: null, errorDetail: null })
      return playlist
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      throw error
    }
  },

  async updatePlaylist(id, patch) {
    const previous = get().playlists.find((playlist) => playlist.id === id)
    const before = get().playlists
    const optimistic = before.map((playlist) => (
      playlist.id === id
        ? {
            ...playlist,
            ...(patch.name === undefined ? {} : { name: patch.name }),
            ...(patch.description === undefined ? {} : { description: patch.description }),
            ...(patch.coverUrl === undefined ? {} : { coverUrl: patch.coverUrl }),
            ...(patch.folderId === undefined ? {} : { folderId: patch.folderId }),
            ...(patch.pinned === undefined ? {} : { pinnedAt: patch.pinned ? Date.now() : null }),
            updatedAt: Date.now(),
          }
        : playlist
    ))
    set({ playlists: orderedPlaylists(optimistic), error: null, errorDetail: null })
    try {
      const answer = await musicRequest<PlaylistAnswer | MusicPlaylist>(
        `${ENDPOINTS.playlists}/${encodeURIComponent(id)}`,
        patchBody(patch),
      )
      const playlist = unwrapPlaylist(answer)
      if (playlist) {
        set({
          playlists: orderedPlaylists(get().playlists.map((entry) => (entry.id === id ? playlist : entry))),
        })
      }
      return true
    } catch (error) {
      set({
        playlists: orderedPlaylists(get().playlists.map((entry) => (
          entry.id === id && previous
            ? {
                ...entry,
                ...(patch.name === undefined ? {} : { name: previous.name }),
                ...(patch.description === undefined ? {} : { description: previous.description }),
                ...(patch.coverUrl === undefined ? {} : { coverUrl: previous.coverUrl }),
                ...(patch.folderId === undefined ? {} : { folderId: previous.folderId }),
                ...(patch.pinned === undefined ? {} : { pinnedAt: previous.pinnedAt }),
              }
            : entry
        ))),
        error: MUSIC_LIBRARY_ERROR_KEYS.playlist,
        errorDetail: describe(error),
      })
      return false
    }
  },

  async createPlaylistFolder(name) {
    try {
      const folder = await musicRequest<MusicPlaylistFolder>(ENDPOINTS.playlistFolders, {
        method: 'POST',
        body: { name },
      })
      set({
        playlistFolders: [...get().playlistFolders, folder]
          .sort((left, right) => left.sortOrder - right.sortOrder || left.createdAt - right.createdAt),
        error: null,
        errorDetail: null,
      })
      return folder
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      throw error
    }
  },

  async updatePlaylistFolder(id, name) {
    const previous = get().playlistFolders
    set({
      playlistFolders: previous.map((folder) => (
        folder.id === id ? { ...folder, name, updatedAt: Date.now() } : folder
      )),
      error: null,
      errorDetail: null,
    })
    try {
      const folder = await musicRequest<MusicPlaylistFolder>(`${ENDPOINTS.playlistFolders}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { name },
      })
      set({ playlistFolders: get().playlistFolders.map((entry) => (entry.id === id ? folder : entry)) })
      return true
    } catch (error) {
      set({ playlistFolders: previous, error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      return false
    }
  },

  async deletePlaylistFolder(id) {
    const previousFolders = get().playlistFolders
    const previousPlaylists = get().playlists
    set({
      playlistFolders: previousFolders.filter((folder) => folder.id !== id),
      playlists: previousPlaylists.map((playlist) => (
        playlist.folderId === id ? { ...playlist, folderId: null, updatedAt: Date.now() } : playlist
      )),
      error: null,
      errorDetail: null,
    })
    try {
      await musicRequest<{ ok: true }>(`${ENDPOINTS.playlistFolders}/${encodeURIComponent(id)}`, { method: 'DELETE' })
      return true
    } catch (error) {
      set({
        playlistFolders: previousFolders,
        playlists: previousPlaylists,
        error: MUSIC_LIBRARY_ERROR_KEYS.playlist,
        errorDetail: describe(error),
      })
      return false
    }
  },

  async sharePlaylist(id, shared) {
    try {
      if (shared) {
        const answer = await musicRequest<{ playlist: MusicPlaylist; url: string }>(
          `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/share`,
          { method: 'POST' },
        )
        set({
          playlists: get().playlists.map((entry) => (entry.id === id ? answer.playlist : entry)),
          error: null,
          errorDetail: null,
        })
        return answer.url
      }
      const answer = await musicRequest<{ playlist: MusicPlaylist }>(
        `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/share`,
        { method: 'DELETE' },
      )
      set({
        playlists: get().playlists.map((entry) => (entry.id === id ? answer.playlist : entry)),
        error: null,
        errorDetail: null,
      })
      return null
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      throw error
    }
  },

  async uploadPlaylistCover(id, cover, filename) {
    try {
      const form = new FormData()
      form.append('cover', cover, filename ?? 'cover')
      const answer = await musicRequest<{ playlist: MusicPlaylist }>(
        `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/cover`,
        { method: 'POST', formData: form },
      )
      set({
        playlists: get().playlists.map((entry) => (entry.id === id ? answer.playlist : entry)),
        error: null,
        errorDetail: null,
      })
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      throw error
    }
  },

  async removePlaylistCover(id) {
    try {
      const answer = await musicRequest<{ playlist: MusicPlaylist }>(
        `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/cover`,
        { method: 'DELETE' },
      )
      set({
        playlists: get().playlists.map((entry) => (entry.id === id ? answer.playlist : entry)),
        error: null,
        errorDetail: null,
      })
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      throw error
    }
  },

  async invitePlaylistMember(id, username) {
    set({ error: null, errorDetail: null })
    try {
      await musicApi.invitePlaylistMember(id, username)
      return true
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.collaboration, errorDetail: describe(error) })
      return false
    }
  },

  async removePlaylistMember(id, memberId) {
    set({ error: null, errorDetail: null })
    try {
      await musicApi.removePlaylistMember(id, memberId)
      return true
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.collaboration, errorDetail: describe(error) })
      return false
    }
  },

  async respondToPlaylistInvite(playlistId, status) {
    const before = get().playlistInvites
    set({
      playlistInvites: before.filter((invite) => invite.playlistId !== playlistId),
      error: null,
      errorDetail: null,
    })
    try {
      await musicApi.respondToPlaylistInvite(playlistId, status)
      if (status === 'accepted') await get().load()
      return true
    } catch (error) {
      set({
        playlistInvites: before,
        error: MUSIC_LIBRARY_ERROR_KEYS.collaboration,
        errorDetail: describe(error),
      })
      return false
    }
  },

  async leavePlaylist(id) {
    const beforeInvites = get().playlistInvites
    const beforePlaylists = get().playlists
    set({
      playlists: beforePlaylists.filter((playlist) => playlist.id !== id),
      playlistInvites: beforeInvites.filter((invite) => invite.playlistId !== id),
      error: null,
      errorDetail: null,
    })
    try {
      await musicApi.leavePlaylist(id)
      return true
    } catch (error) {
      set({
        playlists: beforePlaylists,
        playlistInvites: beforeInvites,
        error: MUSIC_LIBRARY_ERROR_KEYS.collaboration,
        errorDetail: describe(error),
      })
      return false
    }
  },

  async deletePlaylist(id) {
    const before = get().playlists
    set({ playlists: before.filter((playlist) => playlist.id !== id), error: null, errorDetail: null })
    try {
      await musicRequest<{ ok: true }>(
        `${ENDPOINTS.playlists}/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      )
      return true
    } catch (error) {
      set({ playlists: before, error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      return false
    }
  },

  async addPlaylistTracks(id, tracks) {
    if (tracks.length === 0) return
    const before = get().playlists
    const ids = new Set(tracks.map((track) => track.id))
    set({
      playlists: before.map((playlist) => (
        playlist.id === id
          ? { ...playlist, trackCount: playlist.trackCount + ids.size }
          : playlist
      )),
      error: null,
      errorDetail: null,
    })
    try {
      let total: number | undefined
      // The route accepts at most one batch; splitting here keeps a select-all action working while
      // the server still gets a bounded body.
      for (let start = 0; start < tracks.length; start += MUSIC_LIMITS.trackBatchMax) {
        const answer = await musicRequest<PlaylistItemsAnswer>(
          `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/items`,
          requestBody({ tracks: tracks.slice(start, start + MUSIC_LIMITS.trackBatchMax) }),
        )
        total = answer.total
      }
      if (total !== undefined) {
        set({
          playlists: get().playlists.map((playlist) => (
            playlist.id === id ? { ...playlist, trackCount: total } : playlist
          )),
        })
      }
    } catch (error) {
      set({ playlists: before, error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      throw error
    }
  },

  async removePlaylistTrack(id, trackId) {
    const before = get().playlists
    set({
      playlists: before.map((playlist) => (
        playlist.id === id
          ? { ...playlist, trackCount: Math.max(0, playlist.trackCount - 1) }
          : playlist
      )),
      error: null,
      errorDetail: null,
    })
    try {
      await musicRequest<{ ok: true }>(
        `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/items/${encodeURIComponent(trackId)}`,
        { method: 'DELETE' },
      )
      return true
    } catch (error) {
      set({ playlists: before, error: MUSIC_LIBRARY_ERROR_KEYS.playlist, errorDetail: describe(error) })
      return false
    }
  },

  async requestDownload(track, quality, format) {
    try {
      // The download route takes a library track id, not a provider id. Save the snapshot first so
      // a track opened from discovery has a row the queue can name.
      const saved = await musicRequest<{ tracks: MusicTrack[] }>(ENDPOINTS.tracks, requestBody({
        tracks: [track],
      }))
      const libraryTrack = saved.tracks[0]
      if (!libraryTrack) throw new MusicLibraryError(200, 'The track was not saved')
      const answer = await musicRequest<DownloadAnswer | MusicDownload>(ENDPOINTS.downloads, requestBody({
        trackId: libraryTrack.id,
        quality,
        format,
      }))
      const download = unwrapDownload(answer)
      if (!download) throw new MusicLibraryError(200, 'The download was not returned')
      set({
        downloads: [{ ...download, track: libraryTrack }, ...get().downloads.filter((entry) => entry.id !== download.id)],
        error: null,
        errorDetail: null,
      })
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.download, errorDetail: describe(error) })
      throw error
    }
  },

  async controlDownload(id, action) {
    const before = get().downloads
    const optimistic = before.map((entry) => (
      entry.id === id ? { ...entry, status: downloadStatus(action) } : entry
    ))
    set({ downloads: optimistic, error: null, errorDetail: null })
    try {
      const answer = await musicRequest<DownloadAnswer | MusicDownload>(
        `${ENDPOINTS.downloads}/${encodeURIComponent(id)}`,
        patchBody({ action }),
      )
      const download = unwrapDownload(answer)
      if (download) {
        set({
          downloads: get().downloads.map((entry) => (
            entry.id === id ? { ...download, track: entry.track } : entry
          )),
        })
      }
    } catch (error) {
      set({ downloads: before, error: MUSIC_LIBRARY_ERROR_KEYS.download, errorDetail: describe(error) })
    }
  },

  upsertDownload(download) {
    const existing = get().downloads.find((entry) => entry.id === download.id)
    set({
      downloads: [
        { ...download, track: existing?.track ?? null },
        ...get().downloads.filter((entry) => entry.id !== download.id),
      ],
    })
  },

  upsertUpload(upload) {
    const before = get().uploads
    const exists = before.some((entry) => entry.id === upload.id)
    set({ uploads: exists ? before.map((entry) => (entry.id === upload.id ? upload : entry)) : [upload, ...before] })
  },

  removeUpload(id) {
    set({ uploads: get().uploads.filter((entry) => entry.id !== id) })
  },
}))
