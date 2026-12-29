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
import type { MusicMessageKey } from '@shared/music/i18n-keys'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicDownloadListPayload } from '@shared/music/api'
import type { MusicDownload, MusicFavorite, MusicFavoriteTrack, MusicHistoryEntry, MusicPlaylist, MusicPlaylistFolder, MusicPlaylistInvite, MusicRecentEntry, MusicSettings, MusicTrack, MusicUpload } from '@shared/music/model'
import { MUSIC_LIBRARY_ERROR_KEYS, HISTORY_WRITE_WINDOW_MS, ENDPOINTS, describe, musicRequest, requestBody, patchBody, itemsOf, touchedRecent } from './library-shared'
import type { MusicHistoryItem, MusicDownloadItem, MusicLibraryPlaylistInput, MusicHistoryInput, MusicRecentInput, ItemsAnswer } from './library-shared'
import { createMusicPlaylistActions } from './library-playlists'
import { createMusicDownloadActions } from './library-downloads'

export * from './library-shared'

export interface MusicLibraryState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: MusicMessageKey | null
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
  updatePlaylist: (id: string, patch: { name?: string; description?: string; coverUrl?: string; folderId?: string | null; pinned?: boolean; tags?: string[] }) => Promise<boolean>
  createPlaylistFolder: (name: string) => Promise<MusicPlaylistFolder>
  updatePlaylistFolder: (id: string, name: string) => Promise<boolean>
  deletePlaylistFolder: (id: string) => Promise<boolean>
  deletePlaylist: (id: string) => Promise<boolean>
  sharePlaylist: (id: string, shared: boolean, options?: { expiresInDays?: number | null; rotate?: boolean; mode?: 'catalog' | 'stream'; password?: string | null }) => Promise<string | null>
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
    // Device-local files have no server-library row and never publish history.
    if (input.track.source === 'local-device') return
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
  ...createMusicPlaylistActions(set, get),
  ...createMusicDownloadActions(set, get),
}))
