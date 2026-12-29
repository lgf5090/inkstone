/**
 * Playlist, folder and collaborator actions for the music library store.
 *
 * Playlist rows update optimistically and roll back from the previous shelf when the worker refuses
 * a write; membership endpoints stay on the shared `musicApi` client.
 */
import { MUSIC_LIMITS } from '@shared/music/constants'
import { musicApi } from '../api'
import type { MusicPlaylist, MusicPlaylistFolder } from '@shared/music/model'
import { MUSIC_LIBRARY_ERROR_KEYS, ENDPOINTS, MusicLibraryError, describe, musicRequest, requestBody, patchBody, unwrapPlaylist, orderedPlaylists } from './library-shared'
import type { PlaylistAnswer, PlaylistItemsAnswer, MusicLibrarySet, MusicLibraryGet } from './library-shared'
import type { MusicLibraryState } from './library'

export function createMusicPlaylistActions(
  set: MusicLibrarySet,
  get: MusicLibraryGet,
): Pick<MusicLibraryState, 'createPlaylist' | 'updatePlaylist' | 'createPlaylistFolder' | 'updatePlaylistFolder' | 'deletePlaylistFolder' | 'sharePlaylist' | 'uploadPlaylistCover' | 'removePlaylistCover' | 'invitePlaylistMember' | 'removePlaylistMember' | 'respondToPlaylistInvite' | 'leavePlaylist' | 'deletePlaylist' | 'addPlaylistTracks' | 'removePlaylistTrack'> {
  return {
  async createPlaylist(input) {
    try {
      const answer = await musicRequest<PlaylistAnswer | MusicPlaylist>(ENDPOINTS.playlists, requestBody({
        name: input.name,
        description: input.description ?? '',
        folderId: input.folderId ?? null,
        ...(input.tags ? { tags: input.tags } : {}),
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
            ...(patch.tags === undefined ? {} : { tags: patch.tags }),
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
                ...(patch.tags === undefined ? {} : { tags: previous.tags }),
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

  async sharePlaylist(id, shared, options) {
    try {
      if (shared) {
        const body: Record<string, unknown> = {}
        if (options?.expiresInDays !== undefined) body.expiresInDays = options.expiresInDays
        if (options?.rotate) body.rotate = true
        if (options?.mode !== undefined) body.mode = options.mode
        if (options?.password !== undefined) body.password = options.password
        const answer = await musicRequest<{ playlist: MusicPlaylist; url: string }>(
          `${ENDPOINTS.playlists}/${encodeURIComponent(id)}/share`,
          Object.keys(body).length > 0 ? requestBody(body) : { method: 'POST' },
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
  }
}
