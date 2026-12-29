/**
 * The account's own library: saved track snapshots, favourites, playlists, history, recent
 * containers and subscriptions.
 *
 * All persistence goes through `MusicStore`, whose queries carry the session's user id. A row that
 * belongs to another account therefore answers 404 from every handler here: confirming that an id
 * exists but is not yours is a leak, so "not found" is the only refusal this surface gives.
 *
 * Track snapshots are display metadata plus an upstream identity. Storage columns (`r2Key`,
 * `coverKey`, `sha256`, `size`) are deliberately not read from the request: an R2 key names an object
 * that this deployment serves by key, and accepting one from a client would let a caller point a
 * track row at another account's bytes. Those columns are written only by the upload and download
 * flows, and `upsertTrack` preserves them across a metadata refresh.
 */
import { Hono } from 'hono'
import { parseMusicAiTranslateBody } from '@shared/music/lyrics-ai'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readBytesWithinLimit, readFormDataWithinLimit, readJson } from '../lib/request'
import {
  MUSIC_COVER_CACHE_CONTROL,
  deleteMusicObjects,
  headMusicObject,
  musicCoverContentKeyFor,
  musicCoverThumbKey,
  putMusicObject,
  withMusicQuotaLease,
} from '../music/storage'
import { inspectMusicCover } from '../music/metadata'
import { releaseUnreferencedCover } from '../music/upload-store'
import { sha256Hex } from '../lib/encoding'
import { MusicStore, normalizeMusicLimit, normalizeMusicPage } from '../music/store'
import { translateMusicLyrics } from '../music/lyrics-ai'
import { MusicSmartPlaylistStore } from '../music/smart-playlist-store'
import { MusicPodcastProgressStore, MUSIC_PODCAST_PROGRESS_MAX_MS } from '../music/podcast-progress-store'
import type { MusicTrack } from '@shared/music/model'
import { MusicPlaybackStateStore } from '../music/playback-state-store'
import { PodcastWatchStore } from '../music/podcast-watch-store'
import { cancelPodcastAutoCache } from '../music/podcast-updates'
import { logger } from '../lib/logger'
import { TITLE_MAX, NAME_MAX, PROVIDER_ID_MAX, TRACK_BATCH_MAX, TRACK_BODY_LIMIT, SMALL_BODY_LIMIT, FAVORITE_BODY_LIMIT, ALBUM_ARTIST_MAX, GENRE_MAX, COMPOSER_MAX, DISPLAY_INDEX_MAX, YEAR_MAX, RATING_MAX, text, integer, optionalPositiveInteger, isSubscriptionKind, coverUrl, artistsOf, trackInputOf, saveTracks } from './music-library-shared'

export const musicLibraryRoutes = new Hono<AppBindings>()

function podcastTrackSnapshot(value: unknown, programId: string): MusicTrack {
  const input = trackInputOf(value)
  const now = Date.now()
  return {
    id: input.providerId || programId,
    provider: input.provider,
    providerId: input.providerId,
    kind: 'podcast',
    title: input.title,
    artists: input.artists ?? [],
    album: input.album ?? '',
    albumId: input.albumId ?? '',
    coverUrl: input.coverUrl ?? '',
    coverKey: '',
    durationMs: input.durationMs ?? 0,
    format: input.format ?? '',
    bitrate: input.bitrate ?? null,
    size: input.size ?? null,
    sha256: '',
    r2Key: null,
    source: input.provider,
    sourceQuality: '',
    ...(input.fee !== undefined && input.fee !== null ? { fee: input.fee } : {}),
    ...(input.providerMeta ? { providerMeta: input.providerMeta } : {}),
    programId: input.programId || programId,
    ...(input.description ? { description: input.description } : {}),
    ...(input.albumArtist ? { albumArtist: input.albumArtist } : {}),
    ...(input.genre ? { genre: input.genre } : {}),
    ...(input.year && input.year > 0 ? { year: input.year } : {}),
    ...(input.discNo && input.discNo > 0 ? { discNo: input.discNo } : {}),
    ...(input.trackNo && input.trackNo > 0 ? { trackNo: input.trackNo } : {}),
    ...(input.composer ? { composer: input.composer } : {}),
    ...(input.rating && input.rating > 0 ? { rating: input.rating } : {}),
    createdAt: now,
    updatedAt: now,
  }
}

musicLibraryRoutes.post('/tracks', async (c) => {
  const body = await readJson<{ tracks?: unknown }>(c, TRACK_BODY_LIMIT)
  if (!Array.isArray(body.tracks)) throw ApiError.badRequest('tracks must be a list')
  if (body.tracks.length > TRACK_BATCH_MAX) {
    throw ApiError.badRequest(`At most ${TRACK_BATCH_MAX} tracks may be saved at once`)
  }
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const tracks = await saveTracks(store, body.tracks.map(trackInputOf))
  return c.json({ tracks })
})

/**
 * Translate one track's provider lyric with the reader's own assistant model.
 *
 * Only an explicit request from the reader reaches this path: the lyric is sent to the model
 * provider they configured, and the answer is cached under the lyric's own hash so a second open is
 * free. Failures are separated by what the reader can do about them — activate a model, wait for the
 * daily ceiling, try a track that has lyrics, or retry the provider.
 */
musicLibraryRoutes.post('/lyrics/:trackId/ai-translate', async (c) => {
  const body = parseMusicAiTranslateBody(await readJson<unknown>(c, SMALL_BODY_LIMIT))
  if (!body.ok) throw ApiError.badRequest(body.error)
  const trackId = c.req.param('trackId') ?? ''
  if (!trackId || trackId.length > PROVIDER_ID_MAX) throw ApiError.notFound('That track does not exist')
  const answer = await translateMusicLyrics({
    env: c.env,
    userId: c.get('userId'),
    trackId,
    targetLang: body.targetLang,
    force: body.force,
  })
  return c.json(answer)
})

/** Snapshot shelves for the local/cloud library: uploads today, WebDAV files beside them. */
musicLibraryRoutes.get('/tracks', async (c) => {
  const provider = c.req.query('provider') ?? 'upload'
  if (provider !== 'upload' && provider !== 'webdav' && provider !== 'alist' && provider !== 'download') {
    throw ApiError.badRequest('provider must be upload, webdav, alist or download')
  }
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const limit = normalizeMusicLimit(c.req.query('limit'), MUSIC_LIMITS.trackListMax, MUSIC_LIMITS.trackListMax)
  const offset = (page - 1) * limit
  if (provider === 'download') {
    const [items, total] = await Promise.all([
      store.listDownloadedTracks(limit, offset),
      store.countDownloadedTracks(),
    ])
    return c.json({ items, total, hasMore: offset + items.length < total, page })
  }
  const [items, total] = await Promise.all([
    store.listTracksByProvider(provider, limit, offset),
    store.countTracksByProvider(provider),
  ])
  return c.json({ items, total, hasMore: offset + items.length < total, page })
})

/**
 * One library snapshot by id. The uploads page keeps only the task row, so this is how a finished
 * upload becomes a playable track without listing the whole library on that screen.
 */
musicLibraryRoutes.get('/tracks/:trackId', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const track = await store.getTrack(c.req.param('trackId') ?? '')
  if (!track) throw ApiError.notFound('That track does not exist')
  return c.json({ track })
})

musicLibraryRoutes.patch('/tracks/:trackId', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const patch: {
    title?: string
    artists?: ReturnType<typeof artistsOf>
    album?: string
    coverUrl?: string
    albumArtist?: string
    discNo?: number | null
    trackNo?: number | null
    genre?: string
    year?: number | null
    composer?: string
    rating?: number | null
  } = {}
  if (body.title !== undefined) patch.title = text(body.title, TITLE_MAX, 'Track title', true)
  if (body.artists !== undefined) patch.artists = artistsOf(body.artists)
  if (body.album !== undefined) patch.album = text(body.album, TITLE_MAX, 'Album')
  if (body.coverUrl !== undefined) patch.coverUrl = coverUrl(body.coverUrl)
  if (body.albumArtist !== undefined) patch.albumArtist = text(body.albumArtist, ALBUM_ARTIST_MAX, 'Album artist')
  if (body.discNo !== undefined) patch.discNo = optionalPositiveInteger(body.discNo, DISPLAY_INDEX_MAX, 'Disc number')
  if (body.trackNo !== undefined) patch.trackNo = optionalPositiveInteger(body.trackNo, DISPLAY_INDEX_MAX, 'Track number')
  if (body.genre !== undefined) patch.genre = text(body.genre, GENRE_MAX, 'Genre')
  if (body.year !== undefined) patch.year = optionalPositiveInteger(body.year, YEAR_MAX, 'Year')
  if (body.composer !== undefined) patch.composer = text(body.composer, COMPOSER_MAX, 'Composer')
  if (body.rating !== undefined) patch.rating = optionalPositiveInteger(body.rating, RATING_MAX, 'Rating')
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('Name at least one field to change')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const track = await store.updateTrackMetadata(c.req.param('trackId') ?? '', patch)
  if (!track) throw ApiError.notFound('That track does not exist')
  return c.json({ track })
})

musicLibraryRoutes.put('/tracks/:trackId/cover', async (c) => {
  const userId = c.get('userId')
  const trackId = c.req.param('trackId') ?? ''
  const store = new MusicStore(c.env.DB, userId)
  const current = await store.getTrack(trackId)
  if (!current) throw ApiError.notFound('That track does not exist')

  let bytes: Uint8Array
  let reportedMime: string
  const contentType = c.req.header('content-type') ?? ''
  if (/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    const form = await readFormDataWithinLimit(c.req, MUSIC_LIMITS.coverMaxBytes + 1024 * 1024)
    const file = form.get('cover')
    if (!(file instanceof File)) throw ApiError.badRequest('Attach one image in the "cover" field.')
    bytes = new Uint8Array(await file.arrayBuffer())
    reportedMime = file.type
  } else {
    bytes = await readBytesWithinLimit(c.req.raw.body, MUSIC_LIMITS.coverMaxBytes)
    reportedMime = contentType
  }
  if (bytes.byteLength === 0) throw ApiError.badRequest('That image is empty.')
  if (bytes.byteLength > MUSIC_LIMITS.coverMaxBytes) {
    throw ApiError.tooLarge(`The cover exceeds the ${MUSIC_LIMITS.coverMaxBytes / (1024 * 1024)} MB limit`)
  }

  const image = inspectMusicCover(bytes, reportedMime)
  const sha256 = await sha256Hex(bytes)
  const key = musicCoverContentKeyFor({ userId, sha256, extension: image.extension })
  const existing = await store.getObject(key)
  const reusable = existing !== null && (await headMusicObject(c.env, key)) !== null
  if (!reusable) {
    await withMusicQuotaLease(c.env, store, bytes.byteLength, async () => {
      await putMusicObject(c.env, key, bytes, {
        contentType: image.mime,
        cacheControl: MUSIC_COVER_CACHE_CONTROL,
        userId,
        trackId,
        kind: 'cover',
      })
      // Covers occupy R2 bytes like audio, so they must be visible to quota accounting.
      await store.registerObject({
        r2Key: key,
        trackId,
        format: 'cover',
        quality: 'original',
        size: bytes.byteLength,
      })
    })
  }
  await store.dropCleanup(key)

  const coverUrl = `/api/music/media/cover/${encodeURIComponent(trackId)}?v=${Date.now()}`
  const updated = await store.setTrackCover(trackId, key, coverUrl)
  if (!updated) {
    await releaseUnreferencedCover(c.env, store, key)
    throw ApiError.notFound('That track does not exist')
  }
  if (current.coverKey && current.coverKey !== key) {
    await releaseUnreferencedCover(c.env, store, current.coverKey)
  }
  return c.json({ track: updated })
})

musicLibraryRoutes.put('/tracks/:trackId/cover/thumb', async (c) => {
  const userId = c.get('userId')
  const trackId = c.req.param('trackId') ?? ''
  const store = new MusicStore(c.env.DB, userId)
  const current = await store.getTrack(trackId)
  if (!current) throw ApiError.notFound('That track does not exist')
  if (!current.coverKey) throw ApiError.conflict('Upload the main cover before its thumbnail')
  const maxBytes = 512 * 1024
  const bytes = await readBytesWithinLimit(c.req.raw.body, maxBytes)
  if (bytes.byteLength === 0) throw ApiError.badRequest('That image is empty.')
  const image = inspectMusicCover(bytes, c.req.header('content-type') ?? '')
  const key = musicCoverThumbKey(current.coverKey)
  await putMusicObject(c.env, key, bytes, {
    contentType: image.mime,
    cacheControl: MUSIC_COVER_CACHE_CONTROL,
    userId,
    trackId,
    kind: 'cover',
  })
  return c.json({ ok: true, key })
})

musicLibraryRoutes.delete('/tracks/:trackId/cover', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const trackId = c.req.param('trackId') ?? ''
  const current = await store.getTrack(trackId)
  if (!current) throw ApiError.notFound('That track does not exist')
  const updated = await store.setTrackCover(trackId, '', '')
  if (!updated) throw ApiError.notFound('That track does not exist')
  if (current.coverKey) await releaseUnreferencedCover(c.env, store, current.coverKey)
  return c.json({ track: updated })
})

/**
 * Remove library snapshots in one batch.
 *
 * Removing a snapshot is not deleting a remote file: a WebDAV or Alist reference only loses the row
 * that named it, while an R2 upload releases its object through the same ledger rule a single delete
 * uses. A foreign or already-gone id is reported as a skip so a page can select a mixed batch without
 * treating another account's id as an error it caused.
 */
musicLibraryRoutes.post('/tracks/merge', async (c) => {
  const body = await readJson<{ keeperId?: unknown; duplicateIds?: unknown }>(c, TRACK_BODY_LIMIT)
  const keeperId = typeof body.keeperId === 'string' ? body.keeperId.trim() : ''
  if (!keeperId || keeperId.length > 128) throw ApiError.badRequest('Name the track to keep')
  if (!Array.isArray(body.duplicateIds) || body.duplicateIds.length === 0) {
    throw ApiError.badRequest('Name at least one duplicate track')
  }
  if (body.duplicateIds.length > TRACK_BATCH_MAX) {
    throw ApiError.badRequest(`Merge at most ${TRACK_BATCH_MAX} tracks at a time`)
  }
  const duplicateIds = [...new Set(body.duplicateIds
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= 128 && entry !== keeperId))]
  if (duplicateIds.length === 0) throw ApiError.badRequest('Name at least one duplicate track')

  const store = new MusicStore(c.env.DB, c.get('userId'))
  const result = await store.mergeTracks(keeperId, duplicateIds)
  if (result.queuedObjects.length > 0) {
    try {
      await deleteMusicObjects(c.env, store, result.queuedObjects)
      for (const key of result.queuedObjects) {
        await store.dropCleanup(key).catch((error: unknown) => {
          logger.warn('routes/music-library', '[inkstone] Merged track cleanup could not be marked done:', error)
        })
      }
    } catch (error) {
      logger.warn('routes/music-library', '[inkstone] Merged tracks left objects for the cleanup queue:', error)
    }
  }
  return c.json({ removed: result.removed })
})

musicLibraryRoutes.post('/tracks/delete', async (c) => {
  const body = await readJson<{ ids?: unknown }>(c, TRACK_BODY_LIMIT)
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    throw ApiError.badRequest('Name at least one track to remove')
  }
  if (body.ids.length > TRACK_BATCH_MAX) {
    throw ApiError.badRequest(`Remove at most ${TRACK_BATCH_MAX} tracks at a time`)
  }
  const ids = [...new Set(body.ids
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= 128))]
  if (ids.length === 0) throw ApiError.badRequest('Name at least one track to remove')

  const store = new MusicStore(c.env.DB, c.get('userId'))
  const result = await store.deleteTracks(ids)
  if (result.queuedObjects.length > 0) {
    try {
      await deleteMusicObjects(c.env, store, result.queuedObjects)
      for (const key of result.queuedObjects) {
        await store.dropCleanup(key).catch((error: unknown) => {
          logger.warn('routes/music-library', '[inkstone] Removed track cleanup could not be marked done:', error)
        })
      }
    } catch (error) {
      logger.warn('routes/music-library', '[inkstone] Removed tracks left objects for the cleanup queue:', error)
    }
  }
  return c.json({ removed: result.removed, skipped: result.skipped })
})

musicLibraryRoutes.get('/playback-state', async (c) => {
  const store = new MusicPlaybackStateStore(c.env.DB, c.get('userId'))
  return c.json({ state: await store.get() })
})

musicLibraryRoutes.put('/playback-state', async (c) => {
  const body = await readJson<{ trackId?: unknown; positionMs?: unknown; durationMs?: unknown }>(c, SMALL_BODY_LIMIT)
  const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : ''
  if (!trackId || trackId.length > 128) throw ApiError.badRequest('A valid track id is required')
  const track = await new MusicStore(c.env.DB, c.get('userId')).getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  const positionMs = integer(body.positionMs, 0, MUSIC_PODCAST_PROGRESS_MAX_MS, 0, 'Playback position')
  const durationMs = integer(body.durationMs, 0, MUSIC_PODCAST_PROGRESS_MAX_MS, 0, 'Playback duration')
  const store = new MusicPlaybackStateStore(c.env.DB, c.get('userId'))
  await store.save(trackId, positionMs, durationMs)
  return c.json({ state: await store.get() })
})

musicLibraryRoutes.get('/podcasts/:programId/progress', async (c) => {
  const programId = c.req.param('programId') ?? ''
  if (!programId || programId.length > 128) throw ApiError.badRequest('A valid programme id is required')
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json({ progress: await store.get(programId) })
})

musicLibraryRoutes.put('/podcasts/:programId/progress', async (c) => {
  const programId = c.req.param('programId') ?? ''
  if (!programId || programId.length > 128) throw ApiError.badRequest('A valid programme id is required')
  const body = await readJson<{ positionMs?: unknown; durationMs?: unknown; track?: unknown }>(c, FAVORITE_BODY_LIMIT)
  const positionMs = integer(body.positionMs, 0, MUSIC_PODCAST_PROGRESS_MAX_MS, 0, 'Playback position')
  const durationMs = integer(body.durationMs, 0, MUSIC_PODCAST_PROGRESS_MAX_MS, 0, 'Episode duration')
  const track = body.track === undefined || body.track === null
    ? undefined
    : podcastTrackSnapshot(body.track, programId)
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json({ progress: await store.save(programId, positionMs, durationMs, track) })
})

musicLibraryRoutes.get('/podcasts/unfinished', async (c) => {
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.listUnfinished() })
})

musicLibraryRoutes.get('/podcasts/later', async (c) => {
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.listLater() })
})

musicLibraryRoutes.put('/podcasts/:programId/later', async (c) => {
  const programId = c.req.param('programId') ?? ''
  if (!programId || programId.length > 128) throw ApiError.badRequest('A valid programme id is required')
  const body = await readJson<{ track?: unknown }>(c, FAVORITE_BODY_LIMIT)
  if (body.track === undefined || body.track === null) throw ApiError.badRequest('A podcast track is required')
  const track = podcastTrackSnapshot(body.track, programId)
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json({ item: await store.addLater(programId, track) })
})

musicLibraryRoutes.delete('/podcasts/:programId/later', async (c) => {
  const programId = c.req.param('programId') ?? ''
  if (!programId || programId.length > 128) throw ApiError.badRequest('A valid programme id is required')
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json({ removed: await store.removeLater(programId) })
})

musicLibraryRoutes.get('/podcasts/stats', async (c) => {
  const store = new MusicPodcastProgressStore(c.env.DB, c.get('userId'))
  return c.json(await store.stats())
})

musicLibraryRoutes.get('/smart-playlists', async (c) => {
  const store = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.list() })
})

musicLibraryRoutes.post('/smart-playlists', async (c) => {
  const body = await readJson<{ name?: unknown; rules?: unknown }>(c, SMALL_BODY_LIMIT)
  if (typeof body.name !== 'string') throw ApiError.badRequest('A playlist name is required')
  const store = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  return c.json(await store.create({ name: body.name, rules: body.rules }), 201)
})

musicLibraryRoutes.patch('/smart-playlists/:id', async (c) => {
  const body = await readJson<{ name?: unknown; rules?: unknown }>(c, SMALL_BODY_LIMIT)
  const store = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  const playlist = await store.update(c.req.param('id'), {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(body.rules !== undefined ? { rules: body.rules } : {}),
  })
  if (!playlist) throw ApiError.notFound('That smart playlist does not exist')
  return c.json(playlist)
})

musicLibraryRoutes.delete('/smart-playlists/:id', async (c) => {
  const store = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  if (!(await store.delete(c.req.param('id')))) throw ApiError.notFound('That smart playlist does not exist')
  return c.json({ ok: true })
})

musicLibraryRoutes.get('/subscriptions', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.listSubscriptions() })
})

musicLibraryRoutes.post('/subscriptions', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  if (!isSubscriptionKind(body.kind)) throw ApiError.badRequest('That subscription kind is not supported')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const subscription = await store.createSubscription({
    kind: body.kind,
    providerId: text(body.providerId, PROVIDER_ID_MAX, 'Provider id', true),
    name: text(body.name, NAME_MAX, 'Name', true),
    coverUrl: coverUrl(body.coverUrl),
  })
  return c.json(subscription, 201)
})

musicLibraryRoutes.patch('/subscriptions/:id', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const patch: { name?: string; coverUrl?: string } = {}
  if (body.name !== undefined) patch.name = text(body.name, NAME_MAX, 'Name', true)
  if (body.coverUrl !== undefined) patch.coverUrl = coverUrl(body.coverUrl)
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('Name at least one field to change')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const subscription = await store.updateSubscription(c.req.param('id'), patch)
  if (!subscription) throw ApiError.notFound('That subscription does not exist')
  return c.json(subscription)
})

musicLibraryRoutes.delete('/subscriptions/:id', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const subscription = await store.getSubscription(c.req.param('id'))
  if (!subscription) throw ApiError.notFound('That subscription does not exist')
  if (subscription.kind === 'radio') {
    await cancelPodcastAutoCache(c.env, c.get('userId'), subscription.providerId)
  }
  await store.deleteSubscription(subscription.id)
  await new PodcastWatchStore(c.env.DB, c.get('userId')).delete(subscription.id)
  return c.json({ ok: true })
})

musicLibraryRoutes.get('/podcast-watch', async (c) => {
  const store = new PodcastWatchStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.list() })
})

musicLibraryRoutes.put('/podcast-watch/:subscriptionId', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const patch: { notifyEnabled?: boolean; autoCache?: boolean } = {}
  if (body.notifyEnabled !== undefined) {
    if (typeof body.notifyEnabled !== 'boolean') throw ApiError.badRequest('notifyEnabled must be a boolean')
    patch.notifyEnabled = body.notifyEnabled
  }
  if (body.autoCache !== undefined) {
    if (typeof body.autoCache !== 'boolean') throw ApiError.badRequest('autoCache must be a boolean')
    patch.autoCache = body.autoCache
  }
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('Name at least one podcast watch setting')
  const store = new PodcastWatchStore(c.env.DB, c.get('userId'))
  const watch = await store.update(c.req.param('subscriptionId'), patch)
  if (!watch) throw ApiError.notFound('That podcast subscription does not exist')
  return c.json({ watch })
})
