/**
 * Playlist folders, playlists, cover uploads and playlist item routes under /api/music/library.
 */
import type { MusicPlaylist } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { newSlug } from '../lib/id'
import { readFormDataWithinLimit, readJson } from '../lib/request'
import { headMusicObject, musicCoverKeyFor, putMusicObject, withMusicQuotaLease } from '../music/storage'
import { releaseUnreferencedCover } from '../music/upload-store'
import { hashSharePassword } from '../music/share-password'
import { MUSIC_PAGE_LIMIT_MAX, MusicStore, normalizeMusicLimit, normalizeMusicPage } from '../music/store'
import { inspectMusicCover } from '../music/metadata'
import { listInvites } from '../music/playlist-members'
import { getMusicListeningRoom, notifyMusicListeningRoom } from '../music/listening-room'
import { NAME_MAX, DESCRIPTION_MAX, PROVIDER_ID_MAX, TRACK_BATCH_MAX, TRACK_BODY_LIMIT, SMALL_BODY_LIMIT, text, integer, coverUrl, trackInputOf, saveTracks, accessiblePlaylist } from './music-library-shared'

const musicLibraryRoutes = new Hono<AppBindings>()

function playlistTagsOf(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw ApiError.badRequest('Playlist tags must be a list')
  if (value.length > 20) throw ApiError.badRequest('At most 20 playlist tags are allowed')
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw ApiError.badRequest('Playlist tags must be strings')
    const tag = item.trim()
    if (!tag) continue
    if (tag.length > 40) throw ApiError.badRequest('A playlist tag is too long')
    if (!tags.includes(tag)) tags.push(tag)
  }
  return tags
}

musicLibraryRoutes.get('/playlist-folders', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.listPlaylistFolders() })
})

musicLibraryRoutes.post('/playlist-folders', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const folder = await new MusicStore(c.env.DB, c.get('userId'))
    .createPlaylistFolder(text(body.name, NAME_MAX, 'Folder name', true))
  return c.json(folder, 201)
})

musicLibraryRoutes.patch('/playlist-folders/:id', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const folder = await new MusicStore(c.env.DB, c.get('userId'))
    .updatePlaylistFolder(c.req.param('id') ?? '', text(body.name, NAME_MAX, 'Folder name', true))
  if (!folder) throw ApiError.notFound('That playlist folder does not exist')
  return c.json(folder)
})

musicLibraryRoutes.delete('/playlist-folders/:id', async (c) => {
  const deleted = await new MusicStore(c.env.DB, c.get('userId'))
    .deletePlaylistFolder(c.req.param('id') ?? '')
  if (!deleted) throw ApiError.notFound('That playlist folder does not exist')
  return c.json({ ok: true })
})

musicLibraryRoutes.get('/playlists', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const [items, folders, invites] = await Promise.all([
    store.listPlaylists(),
    store.listPlaylistFolders(),
    listInvites(c.env.DB, c.get('userId')),
  ])
  return c.json({ items, folders, invites })
})

musicLibraryRoutes.post('/playlists', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const playlist = await store.createPlaylist({
    name: text(body.name, NAME_MAX, 'Playlist name', true),
    description: text(body.description, DESCRIPTION_MAX, 'Description'),
    coverUrl: coverUrl(body.coverUrl),
    folderId: body.folderId === undefined || body.folderId === null || body.folderId === ''
      ? null
      : text(body.folderId, PROVIDER_ID_MAX, 'Folder id', true),
    ...(body.tags === undefined ? {} : { tags: playlistTagsOf(body.tags) }),
  })
  return c.json(playlist, 201)
})

musicLibraryRoutes.patch('/playlists/:id', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const patch: {
    name?: string
    description?: string
    coverUrl?: string
    coverKey?: string
    sortOrder?: number
    tags?: string[]
  } = {}
  let folderId: string | null | undefined
  let pinned: boolean | undefined
  if (body.name !== undefined) patch.name = text(body.name, NAME_MAX, 'Playlist name', true)
  if (body.description !== undefined) patch.description = text(body.description, DESCRIPTION_MAX, 'Description')
  if (body.coverUrl !== undefined) patch.coverUrl = coverUrl(body.coverUrl)
  if (body.folderId !== undefined) {
    folderId = body.folderId === null || body.folderId === ''
      ? null
      : text(body.folderId, PROVIDER_ID_MAX, 'Folder id', true)
  }
  if (body.sortOrder !== undefined) {
    patch.sortOrder = integer(body.sortOrder, 0, 1_000_000, 0, 'Sort order')
  }
  if (body.tags !== undefined) patch.tags = playlistTagsOf(body.tags)
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== 'boolean') throw ApiError.badRequest('Pinned must be true or false')
    pinned = body.pinned
  }
  const expectedUpdatedAt = body.expectedUpdatedAt === undefined
    ? undefined
    : integer(body.expectedUpdatedAt, 0, Number.MAX_SAFE_INTEGER, 0, 'expectedUpdatedAt')
  if (Object.keys(patch).length === 0 && pinned === undefined && folderId === undefined) {
    throw ApiError.badRequest('Name at least one field to change')
  }

  const id = c.req.param('id')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await store.getPlaylist(id)
  if (!current) throw ApiError.notFound('That playlist does not exist')
  if (folderId && !(await store.getPlaylistFolder(folderId))) {
    throw ApiError.notFound('That playlist folder does not exist')
  }
  let playlist: MusicPlaylist = current
  if (Object.keys(patch).length > 0) {
    const previousCoverKey = patch.coverUrl === undefined ? null : await store.getPlaylistCoverKey(id)
    if (patch.coverUrl !== undefined) patch.coverKey = ''
    const updated = await store.updatePlaylist(id, patch, expectedUpdatedAt)
    if (!updated) throw ApiError.notFound('That playlist does not exist')
    playlist = updated
    if (previousCoverKey) {
      await releaseUnreferencedCover(c.env, store, previousCoverKey)
    }
  }
  if (folderId !== undefined) {
    const updated = await store.setPlaylistFolder(id, folderId)
    if (!updated) throw ApiError.notFound('That playlist does not exist')
    playlist = updated
  }
  if (pinned !== undefined) {
    const updated = await store.setPlaylistPinned(id, pinned)
    if (!updated) throw ApiError.notFound('That playlist does not exist')
    playlist = updated
  }
  return c.json(playlist)
})

const SHARE_EXPIRY_DAY_OPTIONS = new Set([7, 30])
const DAY_MS = 86_400_000

function shareExpiryTimestamp(value: unknown, now: number): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'number' || !SHARE_EXPIRY_DAY_OPTIONS.has(value)) {
    throw ApiError.badRequest('expiresInDays must be null, 7 or 30')
  }
  return now + value * DAY_MS
}

musicLibraryRoutes.post('/playlists/:id/share', async (c) => {
  const id = c.req.param('id')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await store.getPlaylist(id)
  if (!current) throw ApiError.notFound('That playlist does not exist')
  const body = (c.req.header('content-type') ?? '').includes('application/json')
    ? await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
    : {}
  if (body.rotate !== undefined && typeof body.rotate !== 'boolean') {
    throw ApiError.badRequest('rotate must be a boolean')
  }
  let mode: 'catalog' | 'stream' | undefined
  if (body.mode !== undefined) {
    if (body.mode !== 'catalog' && body.mode !== 'stream') throw ApiError.badRequest('mode must be catalog or stream')
    mode = body.mode
  }
  if (mode === 'stream' && !(c.env.MUSIC_SHARE_SECRET || c.env.SHORTLINKS_SECRET)) {
    throw new ApiError(503, 'music_share_stream_unconfigured', 'Public playlist streaming needs MUSIC_SHARE_SECRET or SHORTLINKS_SECRET on the server.')
  }
  let passwordHash: string | undefined
  if (body.password !== undefined) {
    if (body.password === null || body.password === '') {
      passwordHash = ''
    } else if (typeof body.password === 'string' && body.password.length >= 4 && body.password.length <= 64) {
      passwordHash = await hashSharePassword(body.password)
    } else {
      throw ApiError.badRequest('password must be 4 to 64 characters, or empty to clear it')
    }
  }
  const requestedExpiry = shareExpiryTimestamp(body.expiresInDays, Date.now())
  let playlist = body.rotate === true
    ? await store.rotatePlaylistShare(id, newSlug(), requestedExpiry)
    : await store.setPlaylistShare(
        id,
        current.shareSlug ?? newSlug(),
        requestedExpiry === undefined ? current.shareExpiresAt ?? null : requestedExpiry,
      )
  if (!playlist || !playlist.shareSlug) throw ApiError.notFound('That playlist does not exist')
  if (mode !== undefined || passwordHash !== undefined) {
    playlist = await store.setPlaylistShareOptions(id, { ...(mode !== undefined ? { mode } : {}), ...(passwordHash !== undefined ? { passwordHash } : {}) }) ?? playlist
  }
  return c.json({
    playlist,
    url: `${new URL(c.req.url).origin}/m/${playlist.shareSlug}`,
  })
})

musicLibraryRoutes.delete('/playlists/:id/share', async (c) => {
  const playlist = await new MusicStore(c.env.DB, c.get('userId'))
    .setPlaylistShare(c.req.param('id'), null)
  if (!playlist) throw ApiError.notFound('That playlist does not exist')
  return c.json({ playlist })
})

/** Replace the cover with one image. The bytes are sniffed, never trusted from the filename. */
musicLibraryRoutes.post('/playlists/:id/cover', async (c) => {
  const id = c.req.param('id')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await store.getPlaylist(id)
  if (!current) throw ApiError.notFound('That playlist does not exist')

  const form = await readFormDataWithinLimit(c.req, MUSIC_LIMITS.coverMaxBytes + 1024 * 1024)
  const file = form.get('cover')
  if (!(file instanceof File)) throw ApiError.badRequest('Attach one image in the "cover" field.')
  if (file.size <= 0) throw ApiError.badRequest('That image is empty.')
  if (file.size > MUSIC_LIMITS.coverMaxBytes) {
    throw ApiError.tooLarge(`Covers must be ${Math.round(MUSIC_LIMITS.coverMaxBytes / (1024 * 1024))} MB or smaller.`)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const image = inspectMusicCover(bytes, file.type)

  const key = musicCoverKeyFor({ userId: c.get('userId'), trackId: id, extension: image.extension })
  const previous = await store.getPlaylistCoverKey(id)
  const previousSize = previous ? (await headMusicObject(c.env, previous))?.size ?? 0 : 0
  const playlist = await withMusicQuotaLease(
    c.env,
    store,
    Math.max(0, bytes.byteLength - previousSize),
    async () => {
      await putMusicObject(c.env, key, bytes, {
        contentType: image.mime,
        userId: c.get('userId'),
        trackId: id,
        kind: 'cover',
      })
      await store.registerObject({
        r2Key: key,
        trackId: id,
        format: 'cover',
        quality: 'original',
        size: bytes.byteLength,
      })
      const updated = await store.updatePlaylist(id, {
        coverKey: key,
        coverUrl: `/api/music/media/cover/playlist/${id}?v=${Date.now()}`,
      })
      if (!updated) throw ApiError.notFound('That playlist does not exist')
      if (previous && previous !== key) {
        await releaseUnreferencedCover(c.env, store, previous)
      }
      return updated
    },
  )
  return c.json({ playlist })
})

musicLibraryRoutes.delete('/playlists/:id/cover', async (c) => {
  const id = c.req.param('id')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await store.getPlaylist(id)
  if (!current) throw ApiError.notFound('That playlist does not exist')
  const previous = await store.getPlaylistCoverKey(id)
  const playlist = await store.updatePlaylist(id, { coverUrl: '', coverKey: '' })
  if (!playlist) throw ApiError.notFound('That playlist does not exist')
  if (previous) {
    await releaseUnreferencedCover(c.env, store, previous)
  }
  return c.json({ playlist })
})

musicLibraryRoutes.delete('/playlists/:id', async (c) => {
  const id = c.req.param('id')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const playlist = await store.getPlaylist(id)
  if (!playlist) throw ApiError.notFound('That playlist does not exist')
  const room = await getMusicListeningRoom(c.env.DB, c.get('userId'), id)
  if (room) {
    await notifyMusicListeningRoom(c.env, c.get('userId'), id, room.revision, c.req.header('X-Inkstone-Origin') ?? null)
  }
  const coverKey = await store.getPlaylistCoverKey(id)
  if (!(await store.deletePlaylist(id))) throw ApiError.notFound('That playlist does not exist')
  // Shared covers stay while any track, playlist or active upload still references them.
  if (coverKey) {
    await releaseUnreferencedCover(c.env, store, coverKey)
  }
  return c.json({ ok: true })
})

musicLibraryRoutes.get('/playlists/:id/items', async (c) => {
  const page = normalizeMusicPage(c.req.query('page'))
  const limit = normalizeMusicLimit(c.req.query('limit'))
  const q = c.req.query('q')
  const { owner } = await accessiblePlaylist(c, c.req.param('id'))
  const items = await owner.listPlaylistItems(c.req.param('id'), { page, limit, ...(q ? { q } : {}) })
  if (!items) throw ApiError.notFound('That playlist does not exist')
  return c.json({
    items: items.items.map((item) => item.track),
    total: items.total,
    hasMore: items.hasMore,
  })
})

musicLibraryRoutes.post('/playlists/:id/items', async (c) => {
  const body = await readJson<{ tracks?: unknown; trackIds?: unknown }>(c, TRACK_BODY_LIMIT)
  const { caller, owner, role } = await accessiblePlaylist(c, c.req.param('id'))
  const playlistId = c.req.param('id')

  let trackIds: string[]
  if (body.tracks !== undefined) {
    if (!Array.isArray(body.tracks)) throw ApiError.badRequest('tracks must be a list')
    if (body.tracks.length > TRACK_BATCH_MAX) {
      throw ApiError.badRequest(`At most ${TRACK_BATCH_MAX} tracks may be added at once`)
    }
    const callerTracks = await saveTracks(caller, body.tracks.map(trackInputOf))
    const ownerTracks = role === 'owner'
      ? callerTracks
      : await saveTracks(owner, callerTracks.map(trackInputOf))
    trackIds = ownerTracks.map((track) => track.id)
  } else {
    if (!Array.isArray(body.trackIds)) throw ApiError.badRequest('tracks must be a list')
    if (body.trackIds.length > TRACK_BATCH_MAX) {
      throw ApiError.badRequest(`At most ${TRACK_BATCH_MAX} tracks may be added at once`)
    }
    const requestedIds = body.trackIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    if (role === 'owner') {
      trackIds = requestedIds
    } else {
      const callerTracks = await caller.getTracks(requestedIds)
      trackIds = (await saveTracks(owner, callerTracks.map(trackInputOf))).map((track) => track.id)
    }
  }
  if (await owner.addPlaylistItems(playlistId, trackIds) === null) {
    throw ApiError.notFound('That playlist does not exist')
  }

  const items = await owner.listPlaylistItems(playlistId, { page: 1, limit: MUSIC_PAGE_LIMIT_MAX })
  if (!items) throw ApiError.notFound('That playlist does not exist')
  return c.json({
    items: items.items.map((item) => item.track),
    total: items.total,
    hasMore: items.hasMore,
  })
})

musicLibraryRoutes.put('/playlists/:id/items/order', async (c) => {
  const body = await readJson<{
    trackIds?: unknown
    movedTrackIds?: unknown
    targetIndex?: unknown
    scopeIds?: unknown
  }>(c, TRACK_BODY_LIMIT)
  const { owner } = await accessiblePlaylist(c, c.req.param('id'))
  const playlistId = c.req.param('id')
  const items = await owner.listPlaylistItems(playlistId, { page: 1, limit: 5000 })
  if (!items) throw ApiError.notFound('That playlist does not exist')
  if (items.total > items.items.length) {
    throw ApiError.badRequest('The playlist is too large to reorder in one request')
  }
  const existingOrder = items.items.map((item) => item.track.id)
  const existing = new Set(existingOrder)
  let trackIds: string[]

  if (body.trackIds !== undefined) {
    if (!Array.isArray(body.trackIds) || body.trackIds.some((id) => typeof id !== 'string' || !id)) {
      throw ApiError.badRequest('trackIds must be a list of track ids')
    }
    trackIds = [...new Set(body.trackIds as string[])]
    if (trackIds.length !== existing.size || trackIds.some((id) => !existing.has(id))) {
      throw ApiError.badRequest('The order must contain every playlist item exactly once')
    }
  } else {
    // Partial-view move: `movedTrackIds` are lifted out of their current positions and inserted at
    // `targetIndex` within the visible `scopeIds` (or the whole playlist when no scope is given).
    // The server rebuilds the complete order so untouched rows can never collide with new positions.
    if (
      !Array.isArray(body.movedTrackIds)
      || !body.movedTrackIds.length
      || body.movedTrackIds.some((id) => typeof id !== 'string' || !id)
      || typeof body.targetIndex !== 'number'
      || !Number.isInteger(body.targetIndex)
    ) {
      throw ApiError.badRequest('Provide a full trackIds order or movedTrackIds with targetIndex')
    }
    const moved = [...new Set(body.movedTrackIds as string[])]
    if (moved.some((id) => !existing.has(id))) {
      throw ApiError.badRequest('movedTrackIds must belong to this playlist')
    }
    const scope = Array.isArray(body.scopeIds)
      ? [...new Set(body.scopeIds.filter((id): id is string => typeof id === 'string' && existing.has(id)))]
      : existingOrder
    const scopeSet = new Set(scope)
    if (moved.some((id) => !scopeSet.has(id))) {
      throw ApiError.badRequest('movedTrackIds must be inside the reorder scope')
    }
    const scopeOrder = existingOrder.filter((id) => scopeSet.has(id))
    const movedSet = new Set(moved)
    const remaining = scopeOrder.filter((id) => !movedSet.has(id))
    if (body.targetIndex < 0 || body.targetIndex > remaining.length) {
      throw ApiError.badRequest('targetIndex is outside the playlist')
    }
    const nextScope = [...remaining.slice(0, body.targetIndex), ...moved, ...remaining.slice(body.targetIndex)]
    let scopeCursor = 0
    trackIds = existingOrder.map((id) => (scopeSet.has(id) ? nextScope[scopeCursor++]! : id))
  }
  const changed = await owner.reorderPlaylistItems(playlistId, trackIds)
  if (changed === null) throw ApiError.notFound('That playlist does not exist')
  return c.json({ ok: true, updated: changed })
})

musicLibraryRoutes.delete('/playlists/:id/items/:trackId', async (c) => {
  const { owner } = await accessiblePlaylist(c, c.req.param('id'))
  if (!(await owner.removePlaylistItem(c.req.param('id'), c.req.param('trackId')))) {
    throw ApiError.notFound('That playlist item does not exist')
  }
  return c.json({ ok: true })
})

export { musicLibraryRoutes as musicPlaylistRoutes }
