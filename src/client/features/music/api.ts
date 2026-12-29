/** The music app's only door to `/api/music`; pages and stores never call fetch directly. */
import { ApiError, request, type RequestOptions } from '../../lib/api'
import { uploadWithProgress } from '../../lib/transfer'
import { buildUploadInitMetadata } from '@shared/music/upload-metadata'
import type {
  MusicAccountStatus,
  MusicAlbumDetail,
  MusicAlbumSummary,
  MusicAlistEntry,
  MusicAlistListing,
  MusicAlistMountInput,
  MusicAlistMountPatch,
  MusicArtistDetail,
  MusicArtistEventPage,
  MusicDownloadListPayload,
  MusicDriveDeleteResult,
  MusicDriveImportResult,
  MusicDriveUploadResult,
  MusicHealth,
  MusicHistorySummary,
  MusicHome,
    MusicListeningRoom,
  MusicListeningRoomUpdate,
  MusicLyricCandidate,
  MusicLyricResponse,
  MusicMvDetail,
  MusicMvSummary,
  MusicPage,
  MusicPlaylistDetail,
  MusicPlaylistSummary,
  MusicRadioCategory,
  MusicRadioDetail,
  MusicRadioSummary,
  MusicSearchResult,
  MusicProviderInfo,
  MusicSearchSuggestion,
  MusicToplistSummary,
  MusicUploadInit,
  MusicUploadPartResult,
  MusicUploadSnapshot,
  MusicUserProfile,
  MusicPublicPlaylistPayload,
  MusicDriveBatchResult,
  MusicDriveMoveBatchResult,
  MusicDriveR2Listing,
  MusicDriveR2MoveResult,
  MusicDriveR2QuotaBreakdown,
  MusicTrackDeleteResult,
} from '@shared/music/api'
import type { MusicCommentPage } from '@shared/music/comments'
import { getLocalDeviceLyric, isLocalDeviceTrackId } from './local-device/store'
import type { MusicRecognizeResponse } from '@shared/music/recognize'
import type {
  MusicLastfmAuthorization,
  MusicScrobbleAccount,
  MusicScrobbleAccountInput,
  MusicScrobbleEvent,
  MusicScrobbleEventInput,
  MusicScrobbleLibrary,
} from '@shared/music/scrobble'
import type {
  MusicAccount,
  MusicFmMode,
  MusicMount,
  MusicPodcastWatch,
  MusicDownload,
  MusicFavorite,
  MusicFavoriteTrack,
  MusicHistoryEntry,
  MusicPlaylist,
  MusicPlaylistFolder,
  MusicPlaylistInvite,
  MusicPlaylistMember,
  MusicSearchType,
  MusicSettings,
  CustomResolverProfile,
  MusicSmartPlaylist,
  MusicSmartPlaylistRules,
  MusicSourceOverride,
  MusicSubscription,
  MusicTrack,
  MusicUpload,
} from '@shared/music/model'

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}


export interface MusicCloudEntry {
  name: string
  path: string
  isDirectory: boolean
  sizeBytes: number
  mime: string | null
  modifiedAt: number | null
  isMedia: boolean
}

export interface MusicDriveSummary {
  r2: { bytes: number; objects: number; breakdown?: MusicDriveR2QuotaBreakdown }
  webdav: { configured: boolean }
  mounts: number
}

export interface MusicWebdavListing {
  configured: boolean
  dir: string
  path: string
  entries: MusicCloudEntry[]
  truncated: boolean
  reason: string | null
}

export interface MusicPlaybackSessionInfo {
  deviceId: string
  instanceId?: string
  deviceLabel: string
  track: MusicTrack | null
  queue: MusicTrack[]
  positionMs: number
  playing: boolean
  version: number
  takeoverByInstanceId?: string
  takeoverAt?: number
  updatedAt: number
}

export const musicApi = {
  request: <T>(path: string, options: RequestOptions = {}): Promise<T> => request<T>(path, options),
  mediaProbe: (url: string, init: RequestInit = {}): Promise<Response> => fetch(url, init),

  health: () => request<MusicHealth>('/api/music/health'),
  recognizeAudio: (input: { fingerprint: string; durationMs: number }) =>
    request<MusicRecognizeResponse>('/api/music/recognize', { method: 'POST', body: input }),

  drive: () => request<MusicDriveSummary>('/api/music/drive'),
  driveR2: (page = 1, dir = '', options: { q?: string; sort?: 'created' | 'name' | 'size'; order?: 'asc' | 'desc'; limit?: number } = {}) =>
    request<MusicDriveR2Listing>(`/api/music/drive/r2${query({ page, dir, q: options.q ?? '', sort: options.sort, order: options.order, limit: options.limit })}`),
  driveR2Rename: (key: string, displayName: string) =>
    request<{ ok: true; displayName: string }>('/api/music/drive/r2/objects', {
      method: 'PATCH',
      body: { key, displayName },
    }),
  driveR2Move: (keys: string[], targetDir: string) =>
    request<MusicDriveR2MoveResult>('/api/music/drive/r2/move', { method: 'POST', body: { keys, targetDir } }),
  driveR2CreateFolder: (path: string) =>
    request<{ ok: true; path: string }>('/api/music/drive/r2/folders', { method: 'POST', body: { path } }),
  driveR2DeleteFolder: (path: string) =>
    request<{ ok: true }>('/api/music/drive/r2/folders', { method: 'DELETE', body: { path } }),
  driveR2Delete: (keys: string[]) =>
    request<MusicDriveBatchResult>('/api/music/drive/r2/delete', { method: 'POST', body: { keys } }),
  alistMounts: () => request<{ mounts: MusicMount[] }>('/api/music/drive/alist'),
  createAlistMount: (input: MusicAlistMountInput) =>
    request<{ mount: MusicMount }>('/api/music/drive/alist', { method: 'POST', body: input }),
  updateAlistMount: (id: string, patch: MusicAlistMountPatch) =>
    request<{ mount: MusicMount }>(`/api/music/drive/alist/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteAlistMount: (id: string) =>
    request<{ ok: true }>(`/api/music/drive/alist/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  alistList: (id: string, path = '') =>
    request<{ mount: MusicMount, listing: MusicAlistListing }>(`/api/music/drive/alist/${encodeURIComponent(id)}/list${query({ path })}`),
  alistSearch: (id: string, keywords: string) =>
    request<{ mount: MusicMount, entries: MusicAlistEntry[] }>(`/api/music/drive/alist/${encodeURIComponent(id)}/search${query({ keywords })}`),
  alistImport: (id: string, paths: string[]) =>
    request<MusicDriveImportResult>(`/api/music/drive/alist/${encodeURIComponent(id)}/import`, {
      method: 'POST',
      body: { paths },
    }),
  alistUpload: (
    id: string,
    dir: string,
    file: File,
    options: { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal } = {},
  ) =>
    uploadWithProgress<MusicDriveUploadResult>(
      `/api/music/drive/alist/${encodeURIComponent(id)}/upload${query({ path: dir, name: file.name })}`,
      file,
      file.size,
      options.onProgress,
      options.signal,
    ),
  alistMove: (id: string, from: string, to: string) =>
    request<{ ok: true; from: string; to: string }>(`/api/music/drive/alist/${encodeURIComponent(id)}/move`, {
      method: 'POST',
      body: { from, to },
    }),
  alistDelete: (id: string, paths: string[]) =>
    request<MusicDriveBatchResult>(`/api/music/drive/alist/${encodeURIComponent(id)}/delete`, {
      method: 'POST',
      body: { paths },
    }),
  testAlistMount: (id: string) =>
    request<{ ok: true }>(`/api/music/drive/alist/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  subsonicMounts: () => request<{ mounts: MusicMount[] }>('/api/music/drive/subsonic'),
  createSubsonicMount: (input: { name?: string; baseUrl: string; rootPath?: string; username: string; password: string }) =>
    request<{ mount: MusicMount }>('/api/music/drive/subsonic', { method: 'POST', body: input }),
  updateSubsonicMount: (id: string, patch: { name?: string; baseUrl?: string; rootPath?: string; username?: string; password?: string }) =>
    request<{ mount: MusicMount }>(`/api/music/drive/subsonic/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteSubsonicMount: (id: string) =>
    request<{ removed: true }>(`/api/music/drive/subsonic/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testSubsonicMount: (id: string) =>
    request<{ ok: true; mount?: MusicMount }>(`/api/music/drive/subsonic/${encodeURIComponent(id)}/test`, { method: 'POST' }),

  driveWebdav: (path = '') => request<MusicWebdavListing>(`/api/music/drive/webdav${query({ path })}`),
  driveWebdavImport: (paths: string[], targetPlaylistId?: string) =>
    request<MusicDriveImportResult>('/api/music/drive/webdav/import', {
      method: 'POST',
      body: targetPlaylistId ? { paths, targetPlaylistId } : { paths },
    }),
  driveWebdavUpload: (
    dir: string,
    file: File,
    options: { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal } = {},
  ) =>
    uploadWithProgress<MusicDriveUploadResult>(
      `/api/music/drive/webdav/upload${query({ path: dir, name: file.name })}`,
      file,
      file.size,
      options.onProgress,
      options.signal,
    ),
  driveWebdavMove: (from: string, to: string) =>
    request<{ ok: true; from: string; to: string }>('/api/music/drive/webdav/move', {
      method: 'POST',
      body: { from, to },
    }),
  driveWebdavMoveBatch: (paths: string[], targetDir: string) =>
    request<MusicDriveMoveBatchResult>('/api/music/drive/webdav/move-batch', {
      method: 'POST',
      body: { paths, targetDir },
    }),
  driveWebdavDelete: (path: string) =>
    request<MusicDriveDeleteResult>(`/api/music/drive/webdav/object${query({ path })}`, { method: 'DELETE' }),
  driveWebdavDeleteMany: (paths: string[]) =>
    request<MusicDriveBatchResult>('/api/music/drive/webdav/delete', { method: 'POST', body: { paths } }),
  attachImportedMetadata: (
    trackId: string,
    metadata: {
      title: string
      artists: string[]
      album: string
      durationMs: number
      bitrate: number | null
      lyrics: string
      cover: Blob | null
      gainDb?: number
      peak?: number
      loudnessSource?: 'replaygain' | 'r128' | null
      albumArtist?: string
      genre?: string
      year?: number | null
      discNo?: number | null
      trackNo?: number | null
      composer?: string
      rating?: number | null
    },
    options?: { background?: boolean; force?: boolean; scanError?: string; lyricSource?: 'embedded' | 'sidecar' },
  ) => {
    const form = new FormData()
    form.append('metadata', JSON.stringify(buildUploadInitMetadata(metadata)))
    if (metadata.cover) form.append('cover', metadata.cover, 'cover')
    const params = new URLSearchParams()
    if (options?.background) params.set('background', '1')
    if (options?.force) params.set('force', '1')
    if (options?.scanError) params.set('scanError', options.scanError)
    if (options?.lyricSource === 'sidecar') params.set('lyricSource', 'sidecar')
    const suffix = params.size > 0 ? `?${params.toString()}` : ''
    return request<{ track: MusicTrack }>(
      `/api/music/drive/imported/${encodeURIComponent(trackId)}/metadata${suffix}`,
      { method: 'POST', formData: form },
    )
  },
  importedSidecar: async (trackId: string, kind: 'lrc' | 'cover', path: string, signal?: AbortSignal): Promise<Blob> => {
    const response = await fetch(
      `/api/music/drive/imported/${encodeURIComponent(trackId)}/sidecar${query({ kind, path })}`,
      { credentials: 'same-origin', signal },
    )
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
      throw new ApiError(
        response.status,
        body?.error?.code ?? 'music_sidecar_failed',
        body?.error?.message ?? `The remote sidecar could not be loaded (${response.status})`,
      )
    }
    return response.blob()
  },
  transferTrack: (trackId: string, target: 'webdav' | 'alist') =>
    request<{ track: MusicTrack; target: 'webdav' | 'alist'; path: string; mountName?: string }>(
      '/api/music/drive/transfer',
      { method: 'POST', body: { trackId, target } },
    ),

  home: () => request<MusicHome>('/api/music/home'),
  daily: () => request<{ tracks: MusicTrack[] }>('/api/music/daily'),
  fm: (mode: MusicFmMode = 'DEFAULT') =>
    request<{ tracks: MusicTrack[] }>(`/api/music/home/fm${query({ mode })}`),
  heart: (providerId: string, startProviderId?: string) =>
    request<{ tracks: MusicTrack[] }>('/api/music/radio/heart', {
      method: 'POST',
      body: { providerId, ...(startProviderId ? { startProviderId } : {}) },
    }),
  fmTrash: (providerId: string) =>
    request<{ ok: true }>('/api/music/home/fm/trash', { method: 'POST', body: { providerId } }),

  comments: (trackId: string, offset = 0, limit = 30) =>
    request<MusicCommentPage>(
      `/api/music/comments/${encodeURIComponent(trackId)}${query({ offset, limit })}`,
    ),
  postComment: (trackId: string, content: string, replyToCommentId?: string) =>
    request<{ ok: true }>(`/api/music/comments/${encodeURIComponent(trackId)}`, {
      method: 'POST',
      body: { content, ...(replyToCommentId ? { replyToCommentId } : {}) },
    }),
  likeComment: (trackId: string, commentId: string, liked: boolean) =>
    request<{ ok: true }>(`/api/music/comments/${encodeURIComponent(trackId)}/like`, {
      method: 'POST',
      body: { commentId, liked },
    }),

  search: (type: MusicSearchType, keywords: string, page = 1, limit = 30, signal?: AbortSignal, sources: readonly string[] = []) =>
    request<MusicSearchResult>(
      `/api/music/search${query({ type, q: keywords, page, limit, ...(sources.length > 0 ? { sources: sources.join(',') } : {}) })}`,
      { signal },
    ),
  providers: (signal?: AbortSignal) =>
    request<{ items: MusicProviderInfo[] }>('/api/music/providers', { signal }),
  suggest: (keywords: string) =>
    request<{ items: MusicSearchSuggestion[] }>(`/api/music/search/suggest${query({ q: keywords })}`),
  hot: () => request<{ items: string[] }>('/api/music/search/hot'),

  playlistSquare: (page = 1, limit = 30, cat = '', order = 'hot', source?: string) =>
    request<MusicPage<MusicPlaylistSummary>>(`/api/music/playlists${query({ page, limit, cat, order, ...(source ? { source } : {}) })}`),
  playlistCategories: (source?: string) => request<{ items: Array<{ name: string; hot: boolean }> }>(`/api/music/playlists/categories${source ? query({ source }) : ''}`),
  playlist: (
    id: string,
    provider: 'netease' | 'local' | 'qq' = 'netease',
    page = 1,
    limit = 100,
    signal?: AbortSignal,
    q?: string,
  ) =>
    request<MusicPlaylistDetail>(
      `/api/music/playlists/${encodeURIComponent(id)}${query({
        provider,
        ...(provider === 'local' ? {} : { source: provider }),
        page,
        limit,
        ...(provider === 'local' && q ? { q } : {}),
      })}`,
      { signal },
    ),
  playlistAll: async (
    id: string,
    provider: 'netease' | 'local' | 'qq' = 'netease',
    limit = 100,
    options: { signal?: AbortSignal } = {},
  ): Promise<MusicTrack[]> => {
    const tracks: MusicTrack[] = []
    const seen = new Set<string>()
    let page = 1
    let total = 0
    for (;;) {
      const detail = await musicApi.playlist(id, provider, page, limit, options.signal)
      total = detail.total
      for (const track of detail.tracks) {
        if (seen.has(track.id)) continue
        seen.add(track.id)
        tracks.push(track)
      }
      if (!detail.hasMore || detail.tracks.length === 0 || tracks.length >= total) break
      page += 1
    }
    return tracks
  },
  publicPlaylist: (slug: string, password?: string) =>
    request<MusicPublicPlaylistPayload>(`/api/public/music/playlists/${encodeURIComponent(slug)}${password ? `?password=${encodeURIComponent(password)}` : ''}`),

  newAlbums: (area = 'ALL', page = 1, limit = 30) =>
    request<MusicPage<MusicAlbumSummary>>(`/api/music/albums/new${query({ area, page, limit })}`),
  album: (id: string, page = 1, limit = 100, signal?: AbortSignal, source?: string) =>
    request<MusicAlbumDetail>(`/api/music/albums/${encodeURIComponent(id)}${query({ page, limit, source })}`, { signal }),

  artist: (id: string, source?: string) =>
    request<MusicArtistDetail>(`/api/music/artists/${encodeURIComponent(id)}${query({ source })}`),
  artistSongs: (id: string, page = 1, limit = 50, order: 'hot' | 'time' = 'hot', source?: string) =>
    request<MusicPage<MusicTrack>>(
      `/api/music/artists/${encodeURIComponent(id)}/songs${query({ page, limit, order, source })}`,
    ),
  artistAlbums: (id: string, page = 1, limit = 30, source?: string) =>
    request<MusicPage<MusicAlbumSummary>>(`/api/music/artists/${encodeURIComponent(id)}/albums${query({ page, limit, source })}`),
  artistFollow: (id: string, follow: boolean) =>
    request<{ followed: boolean }>(`/api/music/artists/${encodeURIComponent(id)}/follow`, {
      method: 'POST',
      body: { follow },
    }),
  artistEvents: (id: string, before: number | null = null, limit = 20) =>
    request<MusicArtistEventPage>(
      `/api/music/artists/${encodeURIComponent(id)}/events${query({ before: before ?? undefined, limit })}`,
    ),

  toplists: (source?: string) =>
    request<{ items: MusicToplistSummary[] }>(`/api/music/toplists${source ? query({ source }) : ''}`),
  toplist: (id: string, page = 1, limit = 100, source?: string) =>
    request<MusicPlaylistDetail>(`/api/music/toplists/${encodeURIComponent(id)}${query({ page, limit, ...(source ? { source } : {}) })}`),

  mvs: (area = 'ALL', page = 1, limit = 30) =>
    request<MusicPage<MusicMvSummary>>(`/api/music/mvs${query({ area, page, limit })}`),
  mv: (id: string) => request<MusicMvDetail>(`/api/music/mvs/${encodeURIComponent(id)}`),

  radioCategories: () =>
    request<{ items: MusicRadioCategory[] }>('/api/music/podcasts/categories'),
  radioRecommend: () =>
    request<{ items: MusicRadioSummary[] }>('/api/music/podcasts/recommend'),
  radioHot: (category = '', page = 1, limit = 30) =>
    request<MusicPage<MusicRadioSummary>>(`/api/music/podcasts${query({ cat: category, page, limit })}`),
  radio: (id: string, page = 1, limit = 30) =>
    request<MusicRadioDetail>(`/api/music/podcasts/${encodeURIComponent(id)}${query({ page, limit })}`),
  subscribeRadio: (id: string, subscribe: boolean) =>
    request<{ ok: true }>(`/api/music/podcasts/${encodeURIComponent(id)}/subscribe`, {
      method: 'POST',
      body: { subscribe },
    }),

  account: () => request<MusicAccountStatus>('/api/music/account/netease'),
  createQr: () => request<MusicAccountStatus['qr']>('/api/music/account/netease/qr', { method: 'POST' }),
  checkQr: (key: string) => request<MusicAccountStatus>(`/api/music/account/netease/qr/${encodeURIComponent(key)}`),
  loginCookie: (cookie: string) =>
    request<MusicAccount>('/api/music/account/netease/cookie', { method: 'PUT', body: { cookie } }),
  logoutAccount: () => request<{ ok: true }>('/api/music/account/netease', { method: 'DELETE' }),
  logoutProvider: (provider: string) =>
    request<{ ok: true }>(`/api/music/accounts/${encodeURIComponent(provider)}`, { method: 'DELETE' }),
  user: (id: string) => request<MusicUserProfile>(`/api/music/user/${encodeURIComponent(id)}`),

  scrobble: () => request<MusicScrobbleLibrary>('/api/music/library/scrobble'),
  saveScrobbleAccount: (input: MusicScrobbleAccountInput) =>
    request<{ account: MusicScrobbleAccount | null }>('/api/music/library/scrobble/account', {
      method: 'PUT',
      body: input,
    }),
  createLastfmAuthorization: () =>
    request<MusicLastfmAuthorization>('/api/music/library/scrobble/lastfm/token', { method: 'POST' }),
  completeLastfmAuthorization: (token: string) =>
    request<{ account: MusicScrobbleAccount }>('/api/music/library/scrobble/lastfm/session', {
      method: 'POST',
      body: { token },
    }),
  postScrobbleEvent: (input: MusicScrobbleEventInput) =>
    request<{ event: MusicScrobbleEvent }>('/api/music/library/scrobble/events', {
      method: 'POST',
      body: input,
      timeoutMs: 5_000,
      keepalive: input.kind === 'scrobble',
    }),
  retryScrobbleEvent: (eventId: string) =>
    request<{ event: MusicScrobbleEvent }>(`/api/music/library/scrobble/events/${encodeURIComponent(eventId)}/retry`, {
      method: 'POST',
    }),
  track: (id: string) => request<{ track: MusicTrack }>(`/api/music/library/tracks/${encodeURIComponent(id)}`),
  tracks: (provider: 'upload' | 'webdav' | 'alist' | 'download', page = 1, limit = 1_000) =>
    request<{ items: MusicTrack[]; total?: number; hasMore?: boolean }>(
      `/api/music/library/tracks${query({ provider, page, limit })}`,
    ),
  updateTrackMetadata: (trackId: string, patch: {
    title?: string
    artists?: Array<{ id: string; name: string }>
    album?: string
    coverUrl?: string
    albumArtist?: string
    discNo?: number | null
    trackNo?: number | null
    genre?: string
    year?: number | null
    composer?: string
    rating?: number | null
  }) =>
    request<{ track: MusicTrack }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}`, { method: 'PATCH', body: patch }),
  uploadTrackCover: (trackId: string, cover: Blob, onProgress?: (sent: number, total: number) => void, signal?: AbortSignal) =>
    uploadWithProgress<{ track: MusicTrack }>(
      `/api/music/library/tracks/${encodeURIComponent(trackId)}/cover`,
      cover,
      cover.size,
      onProgress,
      signal,
    ),
  deleteTrackCover: (trackId: string) =>
    request<{ track: MusicTrack }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}/cover`, { method: 'DELETE' }),
  upsertTracks: (tracks: MusicTrack[]) =>
    request<{ tracks: MusicTrack[] }>('/api/music/library/tracks', { method: 'POST', body: { tracks } }),
  deleteTracks: (ids: string[]) =>
    request<MusicTrackDeleteResult>('/api/music/library/tracks/delete', {
      method: 'POST',
      body: { ids },
    }),
  mergeTracks: (keeperId: string, duplicateIds: string[]) =>
    request<{ removed: string[] }>('/api/music/library/tracks/merge', {
      method: 'POST',
      body: { keeperId, duplicateIds },
    }),
  favorites: () => request<{ items: MusicFavoriteTrack[] }>('/api/music/library/favorites'),
  addFavorite: (track: MusicTrack) =>
    request<{ ok: true }>('/api/music/library/favorites', { method: 'POST', body: { track } }),
  removeFavorite: (trackId: string) =>
    request<{ ok: true }>(`/api/music/library/favorites/${encodeURIComponent(trackId)}`, { method: 'DELETE' }),
  pinFavorite: (trackId: string, pinned: boolean) =>
    request<MusicFavorite>(`/api/music/library/favorites/${encodeURIComponent(trackId)}`, { method: 'PATCH', body: { pinned } }),
  playlists: () => request<{ items: MusicPlaylist[]; folders: MusicPlaylistFolder[]; invites: MusicPlaylistInvite[] }>('/api/music/library/playlists'),
  playlistMembers: (id: string) =>
    request<{ members: MusicPlaylistMember[] }>(`/api/music/library/playlists/${encodeURIComponent(id)}/members`),
  invitePlaylistMember: (id: string, username: string) =>
    request<{ invited: true }>(`/api/music/library/playlists/${encodeURIComponent(id)}/members`, {
      method: 'POST', body: { username },
    }),
  removePlaylistMember: (id: string, memberId: string) =>
    request<{ ok: true }>(`/api/music/library/playlists/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`, { method: 'DELETE' }),
  respondToPlaylistInvite: (playlistId: string, status: 'accepted' | 'declined') =>
    request<{ ok: true }>(`/api/music/library/playlist-invitations/${encodeURIComponent(playlistId)}/response`, {
      method: 'POST', body: { status },
    }),
  leavePlaylist: (playlistId: string) =>
    request<{ ok: true }>(`/api/music/library/playlist-invitations/${encodeURIComponent(playlistId)}`, { method: 'DELETE' }),
  playlistFolders: () => request<{ items: MusicPlaylistFolder[] }>('/api/music/library/playlist-folders'),
  createPlaylistFolder: (name: string) =>
    request<MusicPlaylistFolder>('/api/music/library/playlist-folders', { method: 'POST', body: { name } }),
  updatePlaylistFolder: (id: string, name: string) =>
    request<MusicPlaylistFolder>(`/api/music/library/playlist-folders/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } }),
  deletePlaylistFolder: (id: string) =>
    request<{ ok: true }>(`/api/music/library/playlist-folders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  smartPlaylists: () => request<{ items: MusicSmartPlaylist[] }>('/api/music/library/smart-playlists'),
  createSmartPlaylist: (name: string, rules: MusicSmartPlaylist['rules'] | MusicSmartPlaylistRules) =>
    request<MusicSmartPlaylist>('/api/music/library/smart-playlists', { method: 'POST', body: { name, rules } }),
  updateSmartPlaylist: (id: string, patch: { name?: string; rules?: MusicSmartPlaylist['rules'] | MusicSmartPlaylistRules }) =>
    request<MusicSmartPlaylist>(`/api/music/library/smart-playlists/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  evaluateSmartPlaylist: (id: string, paging?: { page?: number; pageSize?: number }) =>
    request<{ items: MusicTrack[]; total?: number; page?: number; pageSize?: number; hasMore?: boolean }>(
      `/api/music/library/smart-playlists/${encodeURIComponent(id)}/evaluate`,
      { method: 'POST', body: paging ?? {} },
    ),
  snapshotSmartPlaylist: (id: string, name: string) =>
    request<{ playlist: MusicPlaylist; trackCount: number }>(
      `/api/music/library/smart-playlists/${encodeURIComponent(id)}/snapshot`,
      { method: 'POST', body: { name } },
    ),
  deleteSmartPlaylist: (id: string) =>
    request<{ ok: true }>(`/api/music/library/smart-playlists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createPlaylist: (name: string, folderId?: string | null, tags?: string[]) =>
    request<MusicPlaylist>('/api/music/library/playlists', { method: 'POST', body: { name, folderId, ...(tags ? { tags } : {}) } }),
  updatePlaylist: (id: string, patch: { name?: string; description?: string; coverUrl?: string; folderId?: string | null; pinned?: boolean; tags?: string[] }) =>
    request<MusicPlaylist>(`/api/music/library/playlists/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deletePlaylist: (id: string) =>
    request<{ ok: true }>(`/api/music/library/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listeningRoom: (id: string) =>
    request<{ room: MusicListeningRoom | null }>(`/api/music/library/listening/${encodeURIComponent(id)}`),
  updateListeningRoom: (id: string, input: MusicListeningRoomUpdate) =>
    request<{ room: MusicListeningRoom }>(`/api/music/library/listening/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: input,
    }),
  closeListeningRoom: (id: string) =>
    request<{ ok: true }>(`/api/music/library/listening/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  playlistItems: (id: string, page = 1, limit = 100) =>
    request<{ items: MusicTrack[]; total: number; hasMore: boolean }>(
      `/api/music/library/playlists/${encodeURIComponent(id)}/items${query({ page, limit })}`,
    ),
  instrumentalVariant: (trackId: string) =>
    request<{ variant: import('@shared/music/model').MusicTrackVariant | null }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}/variants/instrumental`),
  saveInstrumentalVariant: (trackId: string, targetTrackId: string) =>
    request<{ variant: import('@shared/music/model').MusicTrackVariant }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}/variants/instrumental`, {
      method: 'PUT',
      body: { targetTrackId },
    }),
  deleteInstrumentalVariant: (trackId: string) =>
    request<{ removed: boolean }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}/variants/instrumental`, {
      method: 'DELETE',
    }),
  transcodeStatus: () => request<{ configured: boolean }>('/api/music/library/transcode/status'),
  transcodeVariants: (trackId: string) =>
    request<{ configured: boolean; variants: import('@shared/music/model').MusicTrackVariant[] }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}/variants/transcode`),
  requestTranscode: (trackId: string, quality: import('@shared/music/model').MusicTranscodeQuality) =>
    request<{ variant: import('@shared/music/model').MusicTrackVariant }>(`/api/music/library/tracks/${encodeURIComponent(trackId)}/variants/transcode`, {
      method: 'POST',
      body: { quality },
    }),
  addPlaylistItems: (id: string, tracks: MusicTrack[]) =>
    request<{ items: MusicTrack[] }>(`/api/music/library/playlists/${encodeURIComponent(id)}/items`, {
      method: 'POST',
      body: { tracks },
    }),
  removePlaylistItem: (id: string, trackId: string) =>
    request<{ ok: true }>(`/api/music/library/playlists/${encodeURIComponent(id)}/items/${encodeURIComponent(trackId)}`, { method: 'DELETE' }),
  reorderPlaylist: (id: string, trackIds: string[]) =>
    request<{ ok: true }>(`/api/music/library/playlists/${encodeURIComponent(id)}/items/order`, {
      method: 'PUT',
      body: { trackIds },
    }),

  history: (limit = 100, q = '', page = 1) => request<{ items: Array<MusicHistoryEntry & { track: MusicTrack | null }>; total: number; hasMore: boolean }>(`/api/music/library/history${query({ limit, q, page })}`),
  historySummary: () => request<MusicHistorySummary>(
    `/api/music/library/history/summary${query({ tzOffset: -new Date().getTimezoneOffset() })}`,
  ),
  podcastProgress: (programId: string) => request<{ progress: { programId: string; positionMs: number; durationMs: number; listened: boolean; updatedAt: number; track?: MusicTrack } | null }>(`/api/music/library/podcasts/${encodeURIComponent(programId)}/progress`),
  podcastUnfinished: () =>
    request<{ items: import('@shared/music/api').MusicPodcastProgressItem[] }>('/api/music/library/podcasts/unfinished'),
  podcastLater: () =>
    request<{ items: import('@shared/music/api').MusicPodcastLaterItem[] }>('/api/music/library/podcasts/later'),
  addPodcastLater: (programId: string, track: MusicTrack) =>
    request<{ item: import('@shared/music/api').MusicPodcastLaterItem }>(`/api/music/library/podcasts/${encodeURIComponent(programId)}/later`, {
      method: 'PUT',
      body: { track },
    }),
  removePodcastLater: (programId: string) =>
    request<{ removed: boolean }>(`/api/music/library/podcasts/${encodeURIComponent(programId)}/later`, { method: 'DELETE' }),
  podcastStats: () => request<import('@shared/music/api').MusicPodcastStats>('/api/music/library/podcasts/stats'),
  subsonicTokens: () => request<import('@shared/music/api').MusicSubsonicTokenList>('/api/music/library/subsonic-tokens'),
  createSubsonicToken: (name: string) =>
    request<{ item: import('@shared/music/api').MusicSubsonicTokenCreated }>('/api/music/library/subsonic-tokens', {
      method: 'POST',
      body: { name },
    }),
  revokeSubsonicToken: (id: string) =>
    request<{ removed: boolean }>(`/api/music/library/subsonic-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  playbackState: () => request<{ state: { track: MusicTrack; positionMs: number; durationMs: number; updatedAt: number } | null }>('/api/music/library/playback-state'),
  savePlaybackState: (trackId: string, positionMs: number, durationMs: number) =>
    request<{ state: { track: MusicTrack; positionMs: number; durationMs: number; updatedAt: number } }>('/api/music/library/playback-state', {
      method: 'PUT',
      body: { trackId, positionMs, durationMs },
    }),
  savePodcastProgress: (programId: string, positionMs: number, durationMs: number, track?: MusicTrack) =>
    request<{ progress: { programId: string; positionMs: number; durationMs: number; listened: boolean; updatedAt: number; track?: MusicTrack } }>(`/api/music/library/podcasts/${encodeURIComponent(programId)}/progress`, {
      method: 'PUT',
      body: { positionMs, durationMs, ...(track ? { track } : {}) },
    }),
  deleteHistory: (id: string) =>
    request<{ ok: true }>(`/api/music/library/history/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearHistory: () =>
    request<{ ok: true; removed: number }>('/api/music/library/history', { method: 'DELETE' }),
  recordHistory: (entry: Pick<MusicHistoryEntry, 'trackId' | 'durationPlayed' | 'completed' | 'contextType' | 'contextId'>) =>
    request<{ ok: true }>('/api/music/library/history', { method: 'POST', body: entry }),
  recent: () => request<{ items: Array<Record<string, unknown>> }>('/api/music/library/recent'),

  downloads: (page = 1, limit = 100) =>
    request<MusicDownloadListPayload & {
      total?: number
      hasMore?: boolean
      quota?: { usedBytes: number; quotaBytes: number }
    }>(`/api/music/downloads${query({ page, limit })}`),
  removeDownload: (id: string) =>
    request<{ ok: true }>(`/api/music/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateDownload: (id: string, action: 'pause' | 'resume' | 'retry' | 'cancel') =>
    request<MusicDownload>(`/api/music/downloads/${encodeURIComponent(id)}`, { method: 'PATCH', body: { action } }),

  uploads: (page = 1, limit = 100) =>
    request<{ items: MusicUpload[]; total?: number; hasMore?: boolean }>(
      `/api/music/uploads${query({ page, limit })}`,
    ),
  uploadSnapshot: (uploadId: string, signal?: AbortSignal) =>
    request<MusicUploadSnapshot>(`/api/music/uploads/${encodeURIComponent(uploadId)}`, { signal }),
  initUpload: (input: { filename: string; mime: string; size: number; format: string; metadata?: Record<string, unknown>; sha256?: string; clientToken?: string }, signal?: AbortSignal) =>
    request<MusicUploadInit>('/api/music/uploads', { method: 'POST', body: input, signal }),
  uploadPart: (uploadId: string, partNumber: number, chunk: Blob, onProgress?: (sent: number, total: number) => void, signal?: AbortSignal) =>
    uploadWithProgress<MusicUploadPartResult>(
      `/api/music/uploads/${encodeURIComponent(uploadId)}/parts/${partNumber}`,
      chunk,
      chunk.size,
      onProgress,
      signal,
    ),
  uploadCover: (uploadId: string, cover: Blob, onProgress?: (sent: number, total: number) => void, signal?: AbortSignal) =>
    uploadWithProgress<{ key: string }>(
      `/api/music/uploads/${encodeURIComponent(uploadId)}/cover`,
      cover,
      cover.size,
      onProgress,
      signal,
    ),
  uploadCoverThumb: (uploadId: string, thumb: Blob, signal?: AbortSignal) =>
    uploadWithProgress<{ key: string }>(
      `/api/music/uploads/${encodeURIComponent(uploadId)}/cover/thumb`,
      thumb,
      thumb.size,
      undefined,
      signal,
    ),
  uploadTrackCoverThumb: (trackId: string, thumb: Blob) =>
    uploadWithProgress<{ ok: true; key: string }>(
      `/api/music/library/tracks/${encodeURIComponent(trackId)}/cover/thumb`,
      thumb,
      thumb.size,
    ),
  completeUpload: (uploadId: string, signal?: AbortSignal) =>
    request<{ track: MusicTrack; upload: MusicUpload }>(`/api/music/uploads/${encodeURIComponent(uploadId)}/complete`, { method: 'POST', signal }),
  abortUpload: (uploadId: string) =>
    request<{ ok: true }>(`/api/music/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }),

  lyrics: async (trackId: string) => {
    const local = getLocalDeviceLyric(trackId)
    if (local) return local
    if (isLocalDeviceTrackId(trackId)) {
      return { lrc: '', tlyric: '', yrc: '', source: 'local-device', fetchedAt: Date.now() }
    }
    return request<MusicLyricResponse>(`/api/music/library/lyrics/${encodeURIComponent(trackId)}`)
  },
  lyricCandidates: (trackId: string, options: { q?: string; limit?: number } = {}) => {
    const params = new URLSearchParams()
    if (options.q) params.set('q', options.q)
    if (options.limit) params.set('limit', String(options.limit))
    const query = params.toString()
    return request<{ items: MusicLyricCandidate[] }>(
      `/api/music/library/lyrics/${encodeURIComponent(trackId)}/candidates${query ? `?${query}` : ''}`,
    )
  },
  applyLyric: (trackId: string, candidate: { provider: string; providerId: string }) =>
    request<MusicLyricResponse>(`/api/music/library/lyrics/${encodeURIComponent(trackId)}/apply`, {
      method: 'POST',
      body: candidate,
    }),
  saveManualLyric: (trackId: string, content: string) =>
    request<MusicLyricResponse>(`/api/music/library/lyrics/${encodeURIComponent(trackId)}/manual`, {
      method: 'PUT',
      body: { content },
    }),
  clearLyric: (trackId: string) =>
    request<{ cleared: boolean }>(`/api/music/library/lyrics/${encodeURIComponent(trackId)}`, { method: 'DELETE' }),
  restoreEmbeddedLyric: (trackId: string) =>
    request<MusicLyricResponse>(`/api/music/library/lyrics/${encodeURIComponent(trackId)}/restore-embedded`, {
      method: 'POST',
    }),
  matchLyrics: async (trackId: string): Promise<MusicLyricResponse> => {
    const result = await request<
      { matched: true; lyric: MusicLyricResponse } | { matched: false; reason: string; candidates: MusicLyricCandidate[] }
    >(`/api/music/library/lyrics/${encodeURIComponent(trackId)}/match`, { method: 'POST', body: {} })
    if (!result.matched) {
      const code = result.candidates.length === 0 ? 'music_lyric_match_not_found' : 'music_lyric_match_low_confidence'
      throw new ApiError(404, code, result.reason || 'No high-confidence lyric match')
    }
    return result.lyric
  },
  settings: (options: RequestOptions = {}) => request<{ settings: MusicSettings }>('/api/music/settings', options),
  saveSettings: (settings: MusicSettings) =>
    request<{ settings: MusicSettings }>('/api/music/settings', { method: 'PUT', body: { settings } }),
  sourceOverride: (trackKey: string) =>
    request<{ override: MusicSourceOverride | null }>(`/api/music/settings/source-overrides/${encodeURIComponent(trackKey)}`),
  testCustomResolver: (profile: CustomResolverProfile, sample?: { id?: string; title?: string; artist?: string }) =>
    request<{ ok: boolean; host?: string; format?: string; elapsedMs: number; code?: string; message?: string }>('/api/music/settings/sources/test', { method: 'POST', body: { profile, ...sample } }),
  listBlocklist: () => request<{ items: Array<{ key: string; scope: 'track' | 'artist'; provider: string; providerId: string; artistKey: string; createdAt: number }> }>('/api/music/blocklist'),
  syncBlocklist: (keys: string[]) => request<{ items: Array<{ key: string }> }>('/api/music/blocklist', { method: 'PUT', body: { keys } }),
  addBlocklistKey: (key: string) => request<{ item: { key: string } }>('/api/music/blocklist', { method: 'POST', body: { key } }),
  removeBlocklistKey: (key: string) => request<{ removed: boolean }>(`/api/music/blocklist?key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
  clearServerBlocklist: () => request<{ removed: number }>('/api/music/blocklist/all', { method: 'DELETE' }),
  playbackSessions: (excludeDevice?: string, excludeInstance?: string) =>
    request<{ sessions: MusicPlaybackSessionInfo[] }>(`/api/music/playback-sessions${query({ excludeDevice, excludeInstance, includeSelf: '1' })}`),
  claimPlaybackTakeover: (targetDeviceId: string, byInstanceId: string) =>
    request<{ session: MusicPlaybackSessionInfo }>(`/api/music/playback-sessions/${encodeURIComponent(targetDeviceId)}/takeover`, {
      method: 'POST',
      body: { byInstanceId },
    }),
  savePlaybackSession: (deviceId: string, body: { deviceLabel: string; track: MusicTrack | null; queue: MusicTrack[]; positionMs: number; playing: boolean; instanceId?: string; deviceId?: string; expectedVersion?: number }) =>
    request<{ session: MusicPlaybackSessionInfo }>(`/api/music/playback-sessions/${encodeURIComponent(deviceId)}`, { method: 'PUT', body }),
  saveSourceOverride: (trackKey: string, source: 'official' | 'custom') =>
    request<{ override: MusicSourceOverride }>(`/api/music/settings/source-overrides/${encodeURIComponent(trackKey)}`, {
      method: 'PUT',
      body: { source },
    }),
  deleteSourceOverride: (trackKey: string) =>
    request<{ removed: boolean }>(`/api/music/settings/source-overrides/${encodeURIComponent(trackKey)}`, { method: 'DELETE' }),

  subscriptions: () => request<{ items: MusicSubscription[] }>('/api/music/library/subscriptions'),
  podcastWatch: () => request<{ items: MusicPodcastWatch[] }>('/api/music/library/podcast-watch'),
  updatePodcastWatch: (subscriptionId: string, patch: { notifyEnabled?: boolean; autoCache?: boolean }) =>
    request<{ watch: MusicPodcastWatch }>(`/api/music/library/podcast-watch/${encodeURIComponent(subscriptionId)}`, {
      method: 'PUT',
      body: patch,
    }),
  streamUrl: (trackId: string) => `/api/music/media/stream/${encodeURIComponent(trackId)}`,
  coverUrl: (trackId: string) => `/api/music/media/cover/${encodeURIComponent(trackId)}`,
  providerCoverUrl: (url: string) => `/api/music/media/provider-cover?url=${encodeURIComponent(url)}`,
}

