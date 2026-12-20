/**
 * The music cloud: R2 usage, the WebDAV folder the account backs up, and the writes that turn a
 * remote file into a library reference.
 *
 * An import registers metadata only — the audio stays on the reader's WebDAV server, `r2_key` is
 * null and nothing is copied — so it costs no R2 quota and a later deletion of the remote file is a
 * separate, explicit action. Uploads go the other way: one file, at most 64 MB, into the folder the
 * reader is looking at. Every path is normalised relative to the configured music folder; a caller
 * can name a child of it, never an address or a parent segment.
 */
import { Hono } from 'hono'
import {
  MUSIC_DRIVE_IMPORT_MAX_PATHS,
  MUSIC_DRIVE_UPLOAD_MAX_BYTES,
  type MusicDriveBatchResult,
  type MusicDriveDeleteResult,
  type MusicDriveImportResult,
  type MusicDriveR2Listing,
  type MusicDriveSkip,
  type MusicDriveUploadResult,
} from '@shared/music/api'
import { MUSIC_LIMITS, MUSIC_MIME_BY_FORMAT, formatFromFilename, isMusicFormat } from '@shared/music/constants'
import {
  MUSIC_PROVIDER_ID_MAX,
  musicAlistProviderId,
  musicTrackKey,
  musicWebdavProviderId,
  parseMusicAlistProviderId,
  parseMusicWebdavProviderId,
  type MusicMount,
  type MusicTrack,
} from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { encryptMusicMountToken } from '../lib/crypto'
import { readFormDataWithinLimit, readJson } from '../lib/request'
import { createMinuteBudget } from '../lib/rate-limit'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { relocateCloudTrack } from '../music/cloud-relocation'
import { purgeR2Objects, restoreR2Objects, trashR2Objects } from '../music/r2-trash'
import { MusicDownloadStore } from '../music/download-store'
import { markMusicRouteDeprecated } from '../music/deprecation'
import { MusicStore, normalizeMusicPage } from '../music/store'
import { musicProviderFor } from '../music/providers/account'
import { createMusicSourceResolver, resolveMusicSource } from '../music/providers/source'
import { MusicProviderError, type MusicStreamSource } from '../music/providers/types'
import { fetchAllowedMusicUrl, fetchRelayableMusicSource } from '../music/stream'
import {
  inspectMusicCover,
  sanitizeMusicFilename,
  sanitizeUploadMetadata,
} from '../music/metadata'
import {
  MUSIC_COVER_CACHE_CONTROL,
  deleteMusicObjects,
  discardMusicObjects,
  hasMusicStorage,
  musicCoverKeyFor,
  putMusicObject as putR2Object,
} from '../music/storage'
import { resolveMusicWebdav } from '../music/cloud/config'
import {
  alistMountBaseUrl,
  alistMountName,
  alistMountRoot,
  alistMountToken,
  listAlistDirectory,
  moveAlistFile,
  normalizeAlistPath,
  putAlistFile,
  removeAlistFile,
  resolveAlistMount,
  statAlistFile,
  searchAlist,
  testAlistMount,
} from '../music/cloud/alist'
import {
  deleteMusicObject,
  joinCloudPath,
  listMusicDirectory,
  moveMusicObject,
  normalizeCloudPath,
  putMusicObject,
  statMusicObject,
} from '../music/cloud/webdav'
import { logger } from '../lib/logger'

/** Room for fifty maximum-length paths plus their JSON punctuation. */
const IMPORT_BODY_LIMIT = 64 * 1024
/** One parsed tag document plus a cover at the image ceiling. */
const METADATA_FORM_LIMIT = MUSIC_LIMITS.coverMaxBytes + 128 * 1024
const TRANSFER_BODY_LIMIT = 16 * 1024
/** A 64 MB transfer may legitimately take several minutes on a slow cloud drive. */
const TRANSFER_TIMEOUT_MS = 5 * 60_000
const TRANSFER_MAX_BYTES = MUSIC_DRIVE_UPLOAD_MAX_BYTES
const TRANSFER_USER_AGENT = 'Mozilla/5.0 (compatible; Inkstone/1.0; +https://github.com/shuaiplus/inkstone)'
const TRANSFER_REFERER = 'https://music.163.com'
const UPLOAD_FILENAME_MAX = 180
const PLAYLIST_ID_MAX = 128
const MOVE_LIMIT = 60
const MOVE_MESSAGE = 'Too many cloud music moves. Try again in a minute.'
const TRANSFER_LIMIT = 20
const TRANSFER_MESSAGE = 'Too many cloud transfers. Try again in a minute.'
const ALIST_UPLOAD_LIMIT = 20
const ALIST_UPLOAD_MESSAGE = 'Too many Alist uploads. Try again in a minute.'
const moveBudget = createMinuteBudget(MOVE_LIMIT, MOVE_MESSAGE)
const transferBudget = createMinuteBudget(TRANSFER_LIMIT, TRANSFER_MESSAGE)
const alistUploadBudget = createMinuteBudget(ALIST_UPLOAD_LIMIT, ALIST_UPLOAD_MESSAGE)

export const musicDriveRoutes = new Hono<AppBindings>()

musicDriveRoutes.get('/', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const [quota, mounts] = await Promise.all([store.quotaUsage(), store.listMounts()])
  const settings = await store.getSettings()
  return c.json({
    r2: { bytes: quota.bytes, objects: quota.count },
    webdav: { configured: Boolean(settings?.cloudWebdavTargetId) },
    mounts: mounts.length,
  })
})

musicDriveRoutes.post('/cloud/move', async (c) => {
  const userId = c.get('userId')
  moveBudget(userId)
  await spendCrossIsolateBudget(c.env, `music:drive-move:${userId}`, MOVE_LIMIT, MOVE_MESSAGE)
  const body = await readJson<{ trackId?: unknown; fromPath?: unknown; toPath?: unknown }>(c, 4 * 1024)
  const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : ''
  const fromPath = typeof body.fromPath === 'string' ? body.fromPath : ''
  const toPath = typeof body.toPath === 'string' ? body.toPath : ''
  if (!trackId || trackId.length > 128) throw ApiError.badRequest('A valid trackId is required')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const track = await store.getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  if (track.provider === 'webdav') {
    const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
    const identity = parseMusicWebdavProviderId(track.providerId)
    if (!identity || identity.targetId !== ctx.targetId) {
      throw ApiError.notFound('That WebDAV target no longer owns this track.')
    }
    const relocated = await relocateCloudTrack(c.env, c.get('userId'), { trackId, fromPath, toPath }, (from, to) => moveMusicObject(ctx, from, to))
    return c.json({ track: relocated })
  }
  if (track.provider === 'alist') {
    const identity = parseMusicAlistProviderId(track.providerId)
    if (!identity) throw ApiError.badRequest('That Alist track reference is invalid.')
    const mounts = await store.listMounts()
    const mount = mounts.find((entry) => entry.id === identity.mountId && entry.kind === 'alist')
    if (!mount) throw ApiError.notFound('That Alist mount no longer exists.')
    const ctx = await resolveAlistMount(c.env, store, mount.id)
    const relocated = await relocateCloudTrack(c.env, c.get('userId'), { trackId, fromPath, toPath }, (from, to) => moveAlistFile(ctx, from, to))
    return c.json({ track: relocated })
  }
  throw ApiError.badRequest('Only WebDAV and Alist tracks can be moved.')
})

/** The account's R2 objects, with the track snapshot that names each one when it still exists. */
musicDriveRoutes.get('/r2', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const objects = await store.listObjects(500, (page - 1) * 500)
  const result: MusicDriveR2Listing = {
    entries: objects.map((object) => ({
      key: object.r2Key,
      trackId: object.trackId,
      title: object.title ?? object.r2Key.split('/').pop() ?? object.r2Key,
      artists: object.artists.map((artist) => artist.name).filter(Boolean),
      format: object.format,
      size: object.size,
      createdAt: object.createdAt,
    })),
    truncated: objects.length >= 500,
    page,
  }
  return c.json(result)
})

musicDriveRoutes.get('/r2/trash', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const objects = await store.listTrashedObjects(500, (page - 1) * 500)
  const result: MusicDriveR2Listing = {
    entries: objects.map((object) => ({
      key: object.r2Key,
      trackId: object.trackId,
      title: object.title ?? object.r2Key.split('/').pop() ?? object.r2Key,
      artists: object.artists.map((artist) => artist.name).filter(Boolean),
      format: object.format,
      size: object.size,
      createdAt: object.createdAt,
    })),
    truncated: objects.length >= 500,
    page,
  }
  return c.json(result)
})

musicDriveRoutes.post('/r2/trash', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  return c.json(await trashR2Objects(c.env, c.get('userId'), objectKeys(body.keys)))
})

musicDriveRoutes.post('/r2/restore', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  return c.json(await restoreR2Objects(c.env, c.get('userId'), objectKeys(body.keys)))
})

musicDriveRoutes.post('/r2/purge', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  return c.json(await purgeR2Objects(c.env, c.get('userId'), objectKeys(body.keys)))
})

/** Delete objects, and the library tracks that name them, when nothing else still references them. */
musicDriveRoutes.post('/r2/delete', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, IMPORT_BODY_LIMIT)
  const keys = objectKeys(body.keys)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const result: MusicDriveBatchResult = { removed: [], skipped: [] }
  for (const key of keys) {
    try {
      const object = await store.getObject(key)
      if (!object) {
        result.skipped.push({ path: key, reason: 'missing' })
        continue
      }
      const track = object.trackId ? await store.getTrack(object.trackId) : null
      if (track && track.r2Key === key) {
        const deleted = await store.deleteTrack(track.id)
        if (!deleted.deleted) {
          result.skipped.push({ path: key, reason: 'failed' })
          continue
        }
        if (!deleted.queuedObjects.includes(key)) {
          result.skipped.push({ path: key, reason: 'referenced' })
          continue
        }
        await deleteMusicObjects(c.env, store, deleted.queuedObjects)
        for (const queued of deleted.queuedObjects) await store.dropCleanup(queued)
        result.removed.push(key)
        continue
      }
      // A cache object (a download) leaves its track snapshot alone; only the file and its task go.
      const downloadId = await store.findDownloadByObjectKey(key)
      if (downloadId) await new MusicDownloadStore(c.env.DB, c.get('userId')).remove(downloadId)
      if (!(await store.removeObject(key))) {
        result.skipped.push({ path: key, reason: 'referenced' })
        continue
      }
      await deleteMusicObjects(c.env, store, [key])
      await store.dropCleanup(key)
      result.removed.push(key)
    } catch (error) {
      logger.warn('routes/music-drive', '[inkstone] R2 object could not be deleted:', error)
      result.skipped.push({ path: key, reason: 'failed' })
    }
  }
  return c.json(result)
})

musicDriveRoutes.get('/webdav', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  let path: string
  try {
    path = normalizeCloudPath(c.req.query('path') ?? '', { allowEmpty: true })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('That folder path is not valid.')
  }
  try {
    const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
    const listing = await listMusicDirectory(ctx, path)
    return c.json({
      configured: true,
      dir: ctx.dir,
      path,
      entries: listing.entries,
      truncated: listing.truncated,
      reason: null,
    })
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      return c.json({
        configured: false,
        dir: '',
        path,
        entries: [],
        truncated: false,
        reason: error.message,
      })
    }
    throw error
  }
})

/**
 * Register remote files in the library without moving their bytes.
 *
 * A path that is missing, is a folder, is not a media extension or would not fit the provider id
 * field is reported in `skipped` and the rest of the batch still lands. Re-importing the same path
 * refreshes the one row its reference already owns, so the call is safe to retry.
 */
musicDriveRoutes.post('/webdav/import', async (c) => {
  const body = await readJson<{ paths?: unknown; targetPlaylistId?: unknown }>(c, IMPORT_BODY_LIMIT)
  const paths = importPaths(body.paths)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const playlistId = await targetPlaylist(body.targetPlaylistId, store)
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))

  const tracks: MusicTrack[] = []
  const skipped: MusicDriveSkip[] = []
  for (const raw of paths) {
    const path = normalizeCloudPath(raw, { allowEmpty: false })
    const entry = await statMusicObject(ctx, path)
    if (!entry) {
      skipped.push({ path, reason: 'missing' })
      continue
    }
    if (entry.isDirectory) {
      skipped.push({ path, reason: 'directory' })
      continue
    }
    const format = formatFromFilename(entry.name)
    if (!format) {
      skipped.push({ path, reason: 'unsupported' })
      continue
    }
    const providerId = musicWebdavProviderId(ctx.targetId, path)
    if (providerId.length > MUSIC_PROVIDER_ID_MAX) {
      skipped.push({ path, reason: 'path_too_long' })
      continue
    }
    tracks.push(await store.upsertTrack({
      provider: 'webdav',
      providerId,
      kind: 'song',
      title: trackTitle(entry.name, path),
      format,
      size: entry.sizeBytes,
      r2Key: null,
      source: 'webdav',
      sourceQuality: 'original',
    }))
  }

  if (playlistId && tracks.length > 0) {
    await store.addPlaylistItems(playlistId, tracks.map((track) => track.id))
  }
  const result: MusicDriveImportResult = { tracks, skipped }
  return c.json(result)
})

/**
 * Attach the tags the browser read from an imported reference.
 *
 * The import route registers a path without touching the audio, so duration, artwork and embedded
 * lyrics are unknown until something reads the file. The browser reads only the prefix it needs and
 * posts the result here; this route validates it, stores the cover beside the account's other music
 * objects and caches the lyric under the same provider key the lyric route reads. Re-running the
 * import and then this route refreshes the row instead of creating a second one.
 */
musicDriveRoutes.post('/imported/:trackId/metadata', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const trackId = c.req.param('trackId')
  if (!trackId || trackId.length > 128) throw ApiError.notFound('That track does not exist')
  const track = await store.getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  if (track.provider !== 'webdav' && track.provider !== 'alist') {
    throw ApiError.badRequest('Only WebDAV and Alist imports can take embedded metadata')
  }

  const form = await readFormDataWithinLimit(c.req, METADATA_FORM_LIMIT)
  const raw = form.get('metadata')
  if (typeof raw !== 'string' || !raw) {
    throw ApiError.badRequest('Attach the parsed tags in the "metadata" field')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw ApiError.badRequest('The metadata field must be JSON')
  }
  const metadata = sanitizeUploadMetadata(parsed, track.title)

  let coverKey = track.coverKey
  let previousCoverKey = ''
  const cover = form.get('cover')
  if (cover instanceof File) {
    if (cover.size === 0) throw ApiError.badRequest('The cover is empty')
    if (cover.size > MUSIC_LIMITS.coverMaxBytes) {
      throw ApiError.tooLarge(`The cover exceeds the ${MUSIC_LIMITS.coverMaxBytes / (1024 * 1024)} MB limit`)
    }
    if (hasMusicStorage(c.env)) {
      const bytes = new Uint8Array(await cover.arrayBuffer())
      const info = inspectMusicCover(bytes, cover.type)
      const key = musicCoverKeyFor({ userId: c.get('userId'), trackId: track.id, extension: info.extension })
      await putR2Object(c.env, key, bytes, {
        contentType: info.mime,
        cacheControl: MUSIC_COVER_CACHE_CONTROL,
        userId: c.get('userId'),
        trackId: track.id,
        kind: 'cover',
      })
      await store.registerObject({
        r2Key: key,
        trackId: track.id,
        format: 'cover',
        quality: 'original',
        size: bytes.byteLength,
      })
      previousCoverKey = track.coverKey
      coverKey = key
    } else {
      // The deployment has a music library without object storage; tags and lyrics still apply.
      logger.warn('routes/music-drive', '[inkstone] Imported music cover was skipped because this deployment has no music storage')
    }
  }

  const artists = metadata.artists.length > 0
    ? metadata.artists.map((name) => ({ id: '', name }))
    : track.artists
  const durationMs = metadata.durationMs > 0 ? metadata.durationMs : track.durationMs
  const bitrate = metadata.bitrate ?? track.bitrate
  let updated: MusicTrack | null
  try {
    updated = await store.attachEmbeddedMetadata(track.id, {
      title: metadata.title,
      artists,
      album: metadata.album || track.album,
      durationMs,
      bitrate,
      coverKey,
      gainDb: metadata.gainDb,
      peak: metadata.peak,
      loudnessSource: metadata.loudnessSource ?? undefined,
    })
  } catch (error) {
    if (coverKey !== previousCoverKey) {
      if (await discardMusicObjects(c.env, store, [coverKey])) await store.unregisterObject(coverKey)
    }
    throw error
  }
  if (!updated) throw ApiError.notFound('That track does not exist')

  if (metadata.lyrics) {
    await store.saveLyric({
      trackKey: musicTrackKey(track.provider, track.providerId),
      source: 'embedded',
      lrc: metadata.lyrics,
      tlyric: '',
      yrc: '',
    }).catch((error: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] Embedded cloud music lyrics could not be cached:', error)
    })
  }
  if (previousCoverKey && previousCoverKey !== coverKey) {
    if (await discardMusicObjects(c.env, store, [previousCoverKey])) {
      await store.unregisterObject(previousCoverKey)
    }
  }
  return c.json({ track: updated })
})

/**
 * Copy one online track's bytes into a cloud folder and register the resulting reference.
 *
 * A Netease track is not reachable from the WebDAV or Alist server, and the browser cannot hand a
 * stream to either service, so the worker fetches the provider's file once, writes it through the
 * same upload helper the cloud page uses and then records the reference in the library. A preview
 * stream is refused: saving 45 seconds under the full song's name would be a lie. The file and the
 * track row are one operation; a failed row insert removes the upload that was just written.
 */
musicDriveRoutes.post('/transfer', async (c) => {
  const transferUserId = c.get('userId')
  transferBudget(transferUserId)
  await spendCrossIsolateBudget(c.env, `music:drive-transfer:${transferUserId}`, TRANSFER_LIMIT, TRANSFER_MESSAGE)
  const body = await readJson<Record<string, unknown>>(c, TRANSFER_BODY_LIMIT)
  const trackId = typeof body.trackId === 'string' && body.trackId.length <= 128 ? body.trackId : ''
  if (!trackId) throw ApiError.badRequest('A track id is required')
  const target = body.target === 'webdav' || body.target === 'alist' ? body.target : null
  if (!target) throw ApiError.badRequest('Choose webdav or alist as the transfer target')

  const userId = c.get('userId')
  const store = new MusicStore(c.env.DB, userId)
  const track = await store.getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  if (track.provider !== 'netease') {
    throw new ApiError(409, 'music_source_unavailable', 'Only online tracks can be transferred to a cloud folder')
  }

  const settings = await store.getSettings()
  const quality = settings?.downloadQuality ?? 'exhigh'
  const provider = await musicProviderFor(c.env, userId)
  const resolver = createMusicSourceResolver(track, settings)
  const officialSource = async (): Promise<MusicStreamSource> => {
    try {
      return await provider.stream(track.providerId, quality)
    } catch (error) {
      if (error instanceof MusicProviderError) {
        const auth = error.code === 'auth_required' || error.status === 401
        throw new ApiError(
          auth ? 409 : 502,
          auth ? 'music_provider_auth_required' : 'music_source_unavailable',
          error.message,
        )
      }
      throw error
    }
  }
  let source: MusicStreamSource
  let custom = false
  try {
    const resolved = await resolveMusicSource(quality, officialSource, resolver)
    source = resolved.source
    custom = resolved.custom
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof MusicProviderError) {
      const auth = error.code === 'auth_required' || error.status === 401
      throw new ApiError(
        auth ? 409 : 502,
        auth ? 'music_provider_auth_required' : 'music_source_unavailable',
        error.message,
      )
    }
    throw error
  }
  if (source.freeTrial) {
    throw new ApiError(409, 'music_preview_only', 'Only a preview of this track is available')
  }

  const fetcher = custom ? fetchRelayableMusicSource : fetchAllowedMusicUrl
  const upstream = await fetcher(source.url, {
    headers: { Accept: '*/*', 'User-Agent': TRANSFER_USER_AGENT, Referer: TRANSFER_REFERER },
    signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
  })
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined)
    throw new ApiError(502, 'music_source_unavailable', `The music source answered ${upstream.status}`)
  }
  const declared = Number(upstream.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > TRANSFER_MAX_BYTES) {
    await upstream.body?.cancel().catch(() => undefined)
    throw ApiError.tooLarge(`The track is larger than the ${TRANSFER_MAX_BYTES / (1024 * 1024)} MB transfer limit`)
  }
  if (!upstream.body) throw new ApiError(502, 'music_source_unavailable', 'The music source returned no file bytes')
  const bounded = boundedBody(upstream.body, TRANSFER_MAX_BYTES)

  const reported = source.format.trim().toLowerCase()
  const format = isMusicFormat(reported) ? reported : isMusicFormat(track.format) ? track.format : 'mp3'
  const mime = MUSIC_MIME_BY_FORMAT[format]
  const filename = transferFilename(track, format, settings?.downloadNameFormat ?? '{title} - {artist}')

  let providerId: string
  let path: string
  let mountName = ''
  let cleanup: (() => Promise<void>) | null = null
  try {
    if (target === 'webdav') {
      const ctx = await resolveMusicWebdav(c.env, store, userId)
      path = await uniqueWebdavPath(ctx, filename, track.id)
      cleanup = async () => { await deleteMusicObject(ctx, path) }
      await putMusicObject(ctx, path, bounded.stream, mime, {
        ifNoneMatch: true,
        contentLength: Number.isFinite(declared) && declared > 0 ? declared : undefined,
      })
      providerId = musicWebdavProviderId(ctx.targetId, path)
    } else {
      const mounts = await store.listMounts()
      const mount = mounts.find((entry) => entry.kind === 'alist' && entry.status === 'active')
        ?? mounts.find((entry) => entry.kind === 'alist')
      if (!mount) throw new ApiError(503, 'music_storage_unavailable', 'Add an Alist mount in the cloud page first')
      const ctx = await resolveAlistMount(c.env, store, mount.id)
      path = await uniqueAlistPath(ctx, filename, track.id)
      cleanup = async () => { await removeAlistFile(ctx, path) }
      await putAlistFile(ctx, path, bounded.stream, mime, {
        ifNoneMatch: true,
        contentLength: Number.isFinite(declared) && declared > 0 ? declared : undefined,
      })
      providerId = musicAlistProviderId(mount.id, path)
      mountName = mount.name
    }
  } catch (error) {
    if (cleanup && !(error instanceof ApiError && error.status === 409)) {
      await cleanup().catch((cleanupError: unknown) => {
        logger.warn('routes/music-drive', '[inkstone] A partial transferred music file could not be rolled back:', cleanupError)
      })
    }
    if (bounded.exceeded()) {
      throw ApiError.tooLarge(`The track is larger than the ${TRANSFER_MAX_BYTES / (1024 * 1024)} MB transfer limit`)
    }
    throw error
  }
  if (bounded.bytes() === 0) {
    if (cleanup) await cleanup().catch((cleanupError: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] An empty transferred music file could not be removed:', cleanupError)
    })
    throw new ApiError(502, 'music_source_unavailable', 'The music source returned an empty file')
  }
  const writtenBytes = Number.isFinite(declared) && declared > 0 ? declared : bounded.bytes()

  let saved: MusicTrack
  try {
    saved = await store.upsertTrack({
      provider: target,
      providerId,
      kind: track.kind,
      title: track.title,
      artists: track.artists,
      album: track.album,
      albumId: track.albumId,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      format,
      bitrate: source.bitrate ?? track.bitrate,
      size: writtenBytes,
      r2Key: null,
      source: target,
      sourceQuality: source.quality || quality,
    })
  } catch (error) {
    if (cleanup) {
      await cleanup().catch((cleanupError: unknown) => {
        logger.warn('routes/music-drive', '[inkstone] A transferred music file could not be rolled back:', cleanupError)
      })
    }
    throw error
  }

  const lyric = await store.getLyric(musicTrackKey(track.provider, track.providerId))
  if (lyric) {
    await store.saveLyric({
      trackKey: musicTrackKey(target, providerId),
      source: lyric.source,
      lrc: lyric.lrc,
      tlyric: lyric.tlyric,
      yrc: lyric.yrc,
    }).catch((error: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] Transferred music lyrics could not be cached:', error)
    })
  }
  return c.json({ track: saved, target, path, mountName }, 201)
})

function boundedBody(body: ReadableStream<Uint8Array>, maxBytes: number): {
  stream: ReadableStream<Uint8Array>
  bytes: () => number
  exceeded: () => boolean
} {
  let count = 0
  let exceeded = false
  const stream = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (exceeded) return
      count += chunk.byteLength
      if (count > maxBytes) {
        exceeded = true
        controller.error(new Error('transfer_too_large'))
        return
      }
      controller.enqueue(chunk)
    },
  }))
  return { stream, bytes: () => count, exceeded: () => exceeded }
}

function transferFilename(track: MusicTrack, format: string, pattern: string): string {
  const rendered = (pattern || '{title} - {artist}')
    .replaceAll('{title}', track.title)
    .replaceAll('{artist}', track.artists.map((artist) => artist.name).join(', '))
    .replaceAll('{album}', track.album)
    .replaceAll('{quality}', 'original')
    .replaceAll('{ext}', format)
    .trim()
  const stem = (rendered || track.title).replace(/\.[A-Za-z0-9]{2,5}$/, '')
  return sanitizeMusicFilename(`${stem}.${format}`)
}

async function uniqueWebdavPath(
  ctx: Awaited<ReturnType<typeof resolveMusicWebdav>>,
  filename: string,
  trackId: string,
): Promise<string> {
  if (!(await statMusicObject(ctx, filename))) return filename
  const stem = filename.replace(/\.[^.]+$/, '')
  const extension = filename.slice(stem.length)
  const suffix = trackId.slice(-6)
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const candidate = sanitizeMusicFilename(`${stem} (${suffix}${attempt === 1 ? '' : `-${attempt}`})${extension}`)
    if (!(await statMusicObject(ctx, candidate))) return candidate
  }
  throw new ApiError(409, 'conflict', 'A free file name could not be found on the WebDAV target.')
}

async function uniqueAlistPath(
  ctx: Awaited<ReturnType<typeof resolveAlistMount>>,
  filename: string,
  trackId: string,
): Promise<string> {
  const exists = async (candidate: string): Promise<boolean> => {
    return (await statAlistFile(ctx, candidate)) !== null
  }
  if (!(await exists(filename))) return filename
  const stem = filename.replace(/\.[^.]+$/, '')
  const extension = filename.slice(stem.length)
  const suffix = trackId.slice(-6)
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const candidate = sanitizeMusicFilename(`${stem} (${suffix}${attempt === 1 ? '' : `-${attempt}`})${extension}`)
    if (!(await exists(candidate))) return candidate
  }
  throw new ApiError(409, 'conflict', 'A free file name could not be found on the Alist mount.')
}

/**
 * Put one file into the folder the reader is looking at.
 *
 * The browser streams the bytes; the worker never builds a form. The name is reduced to its base
 * name and the extension decides the MIME type, so a client-declared type cannot make this route
 * store an HTML page. A file that already exists is refused rather than overwritten.
 */
musicDriveRoutes.put('/webdav/upload', async (c) => {
  const dir = normalizeCloudPath(c.req.query('path') ?? '', { allowEmpty: true })
  const filename = uploadFilename(c.req.query('name') ?? '')
  const format = formatFromFilename(filename)
  if (!format) throw new ApiError(415, 'music_upload_invalid', 'Upload an audio file or an MP4 video.')
  const declared = Number(c.req.header('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MUSIC_DRIVE_UPLOAD_MAX_BYTES) {
    throw ApiError.tooLarge(`Files must be ${MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller.`)
  }
  if (!c.req.raw.body) throw ApiError.badRequest('Attach one file in the request body.')
  const bounded = boundedBody(c.req.raw.body, MUSIC_DRIVE_UPLOAD_MAX_BYTES)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
  const target = joinCloudPath(dir, filename)
  if (await statMusicObject(ctx, target)) {
    throw new ApiError(409, 'conflict', 'A file with that name already exists in this folder.')
  }
  try {
    await putMusicObject(ctx, target, bounded.stream, MUSIC_MIME_BY_FORMAT[format], {
      ifNoneMatch: true,
      contentLength: Number.isFinite(declared) && declared > 0 ? declared : undefined,
    })
  } catch (error) {
    // A conditional 412 means the name was taken and nothing was written; deleting the target here
    // would remove the file that won the race.
    if (!(error instanceof ApiError && error.status === 409)) {
      await deleteMusicObject(ctx, target).catch((cleanupError: unknown) => {
        logger.warn('routes/music-drive', '[inkstone] A partial WebDAV upload could not be rolled back:', cleanupError)
      })
    }
    if (bounded.exceeded()) {
      throw ApiError.tooLarge(`Files must be ${MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller.`)
    }
    throw error
  }
  if (bounded.bytes() === 0) {
    await deleteMusicObject(ctx, target).catch((cleanupError: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] An empty WebDAV upload could not be removed:', cleanupError)
    })
    throw ApiError.badRequest('That file is empty.')
  }
  const result: MusicDriveUploadResult = {
    path: target,
    size: Number.isFinite(declared) && declared > 0 ? declared : bounded.bytes(),
  }
  return c.json(result, 201)
})

/**
 * Delete the remote file. A library row that references it is deliberately left alone: the reader
 * can still see what they imported, and the stream route answers 404 for the missing bytes.
 */
musicDriveRoutes.delete('/webdav/object', async (c) => {
  const path = normalizeCloudPath(c.req.query('path') ?? '', { allowEmpty: false })
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
  const removed = await deleteMusicObject(ctx, path)
  const result: MusicDriveDeleteResult = { ok: true, removed }
  return c.json(result)
})

/** The batch form of the same delete, so a multi-selection is one round trip. */
musicDriveRoutes.post('/webdav/delete', async (c) => {
  const body = await readJson<{ paths?: unknown }>(c, IMPORT_BODY_LIMIT)
  const paths = importPaths(body.paths)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
  const result: MusicDriveBatchResult = { removed: [], skipped: [] }
  for (const raw of paths) {
    const path = normalizeCloudPath(raw, { allowEmpty: false })
    try {
      if (await deleteMusicObject(ctx, path)) result.removed.push(path)
      else result.skipped.push({ path, reason: 'missing' })
    } catch (error) {
      logger.warn('routes/music-drive', '[inkstone] WebDAV file could not be deleted:', error)
      result.skipped.push({ path, reason: 'failed' })
    }
  }
  return c.json(result)
})

const OBJECT_BATCH_MAX = 100

function objectKeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('Name at least one object to delete.')
  }
  if (value.length > OBJECT_BATCH_MAX) {
    throw ApiError.badRequest(`Delete at most ${OBJECT_BATCH_MAX} objects at a time.`)
  }
  const keys = value.map((entry) => {
    if (typeof entry !== 'string') throw ApiError.badRequest('Each object key must be text.')
    return entry.trim()
  }).filter(Boolean)
  const unique = [...new Set(keys)]
  if (!unique.length) throw ApiError.badRequest('Name at least one object to delete.')
  for (const key of unique) {
    if (key.length > 512 || !key.startsWith('music/') || key.includes('..')) {
      throw ApiError.badRequest('That object key is not a music object.')
    }
  }
  return unique
}

function importPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('Name at least one file to import.')
  }
  if (value.length > MUSIC_DRIVE_IMPORT_MAX_PATHS) {
    throw ApiError.badRequest(`Import at most ${MUSIC_DRIVE_IMPORT_MAX_PATHS} files at a time.`)
  }
  const paths = value.map((entry) => {
    if (typeof entry !== 'string') throw ApiError.badRequest('Each path must be text.')
    return entry.trim()
  }).filter(Boolean)
  const unique = [...new Set(paths)]
  if (!unique.length) throw ApiError.badRequest('Name at least one file to import.')
  return unique
}

async function targetPlaylist(value: unknown, store: MusicStore): Promise<string | null> {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > PLAYLIST_ID_MAX) {
    throw ApiError.badRequest('That playlist id is not valid.')
  }
  const playlist = await store.getPlaylist(value)
  if (!playlist) throw ApiError.notFound('That playlist does not exist.')
  return playlist.id
}

function uploadFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') throw ApiError.badRequest('That file has no usable name.')
  if (cleaned.length > UPLOAD_FILENAME_MAX) throw ApiError.badRequest('That file name is too long.')
  return cleaned
}

/** The file name without its extension; the path is the fallback when the name is all extension. */
function trackTitle(filename: string, path: string): string {
  const dot = filename.lastIndexOf('.')
  const stem = dot > 0 ? filename.slice(0, dot).trim() : ''
  return stem || filename || path
}

const MOUNT_BODY_LIMIT = 8 * 1024

function mountNotFound(): ApiError {
  return ApiError.notFound('That Alist mount does not exist.')
}

async function loadMount(store: MusicStore, id: string): Promise<MusicMount> {
  const mount = await store.getMount(id)
  if (!mount || mount.kind !== 'alist') throw mountNotFound()
  return mount
}

/** Tokens are write-only over HTTP: the route returns the row, never the ciphertext or its plaintext. */
musicDriveRoutes.get('/alist', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ mounts: await store.listMounts() })
})

musicDriveRoutes.post('/alist', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, MOUNT_BODY_LIMIT)
  const name = alistMountName(body.name)
  const baseUrl = alistMountBaseUrl(body.baseUrl)
  const rootPath = alistMountRoot(body.rootPath)
  const token = alistMountToken(body.token, true)
  if (!token) throw ApiError.badRequest('The Alist token is required.')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const id = newId()
  const mount = await store.createMount({
    kind: 'alist',
    name,
    baseUrl,
    rootPath,
    secret: await encryptMusicMountToken(c.env, id, token),
    status: 'active',
  }, id)
  return c.json({ mount }, 201)
})

musicDriveRoutes.patch('/alist/:id', async (c) => {
  markMusicRouteDeprecated(c)
  const body = await readJson<Record<string, unknown>>(c, MOUNT_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const id = c.req.param('id')
  await loadMount(store, id)
  const patch: Parameters<MusicStore['updateMount']>[1] = {
    ...(body.name === undefined ? {} : { name: alistMountName(body.name) }),
    ...(body.baseUrl === undefined ? {} : { baseUrl: alistMountBaseUrl(body.baseUrl) }),
    ...(body.rootPath === undefined ? {} : { rootPath: alistMountRoot(body.rootPath) }),
    ...(body.token === undefined
      ? {}
      : {
          secret: body.token === ''
            ? ''
            : await encryptMusicMountToken(c.env, id, alistMountToken(body.token, true) ?? ''),
        }),
  }
  const mount = await store.updateMount(id, patch)
  if (!mount) throw mountNotFound()
  return c.json({ mount })
})

musicDriveRoutes.delete('/alist/:id', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const id = c.req.param('id')
  await loadMount(store, id)
  if (!(await store.deleteMount(id))) throw mountNotFound()
  return c.json({ ok: true })
})

musicDriveRoutes.get('/alist/:id/list', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const listing = await listAlistDirectory(ctx, c.req.query('path') ?? '')
  if (ctx.mount.status !== 'active') {
    await store.updateMount(ctx.mount.id, { status: 'active' }).catch(() => undefined)
  }
  return c.json({ mount: ctx.mount, listing })
})

musicDriveRoutes.post('/alist/:id/import', async (c) => {
  const body = await readJson<{ paths?: unknown }>(c, IMPORT_BODY_LIMIT)
  const paths = importPaths(body.paths)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))

  const tracks: MusicTrack[] = []
  const skipped: MusicDriveSkip[] = []
  for (const raw of paths) {
    const path = normalizeAlistPath(raw)
    const info = await statAlistFile(ctx, path)
    if (!info) {
      skipped.push({ path, reason: 'missing' })
      continue
    }
    if (info.isDirectory) {
      skipped.push({ path, reason: 'directory' })
      continue
    }
    const format = formatFromFilename(info.name)
    if (!format) {
      skipped.push({ path, reason: 'unsupported' })
      continue
    }
    const providerId = musicAlistProviderId(ctx.mount.id, path)
    if (providerId.length > MUSIC_PROVIDER_ID_MAX) {
      skipped.push({ path, reason: 'path_too_long' })
      continue
    }
    tracks.push(await store.upsertTrack({
      provider: 'alist',
      providerId,
      kind: 'song',
      title: trackTitle(info.name.split('/').pop()?.slice(0, 500) || info.name, path),
      format,
      size: info.sizeBytes,
      r2Key: null,
      source: 'alist',
      sourceQuality: 'original',
    }))
  }
  const result: MusicDriveImportResult = { tracks, skipped }
  return c.json(result)
})

musicDriveRoutes.put('/alist/:id/upload', async (c) => {
  const uploadUserId = c.get('userId')
  alistUploadBudget(uploadUserId)
  await spendCrossIsolateBudget(c.env, `music:alist-upload:${uploadUserId}`, ALIST_UPLOAD_LIMIT, ALIST_UPLOAD_MESSAGE)
  const dir = normalizeAlistPath(c.req.query('path') ?? '')
  const filename = uploadFilename(c.req.query('name') ?? '')
  const format = formatFromFilename(filename)
  if (!format) throw new ApiError(415, 'music_upload_invalid', 'Upload an audio file or an MP4 video.')
  const declared = Number(c.req.header('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MUSIC_DRIVE_UPLOAD_MAX_BYTES) {
    throw ApiError.tooLarge(`Files must be ${MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller.`)
  }
  if (!c.req.raw.body) throw ApiError.badRequest('Attach one file in the request body.')
  const bounded = boundedBody(c.req.raw.body, MUSIC_DRIVE_UPLOAD_MAX_BYTES)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const target = normalizeAlistPath(dir ? `${dir}/${filename}` : filename)
  if (await statAlistFile(ctx, target)) {
    throw new ApiError(409, 'conflict', 'A file with that name already exists in this folder.')
  }
  try {
    await putAlistFile(ctx, target, bounded.stream, MUSIC_MIME_BY_FORMAT[format], {
      ifNoneMatch: true,
      contentLength: Number.isFinite(declared) && declared > 0 ? declared : undefined,
    })
  } catch (error) {
    // A conditional refusal means the server did not take these bytes; removing the target would
    // delete the file that already owned the name.
    if (!(error instanceof ApiError && error.status === 409)) {
      await removeAlistFile(ctx, target).catch((cleanupError: unknown) => {
        logger.warn('routes/music-drive', '[inkstone] A partial Alist upload could not be rolled back:', cleanupError)
      })
    }
    if (bounded.exceeded()) {
      throw ApiError.tooLarge(`Files must be ${MUSIC_DRIVE_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller.`)
    }
    throw error
  }
  if (bounded.bytes() === 0) {
    await removeAlistFile(ctx, target).catch((cleanupError: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] An empty Alist upload could not be removed:', cleanupError)
    })
    throw ApiError.badRequest('That file is empty.')
  }
  const result: MusicDriveUploadResult = {
    path: target,
    size: Number.isFinite(declared) && declared > 0 ? declared : bounded.bytes(),
  }
  return c.json(result, 201)
})

musicDriveRoutes.post('/alist/:id/delete', async (c) => {
  const body = await readJson<{ paths?: unknown }>(c, IMPORT_BODY_LIMIT)
  const paths = importPaths(body.paths)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const result: MusicDriveBatchResult = { removed: [], skipped: [] }
  for (const raw of paths) {
    const path = normalizeAlistPath(raw)
    if (!path) {
      result.skipped.push({ path, reason: 'missing' })
      continue
    }
    try {
      if (await removeAlistFile(ctx, path)) result.removed.push(path)
      else result.skipped.push({ path, reason: 'missing' })
    } catch (error) {
      logger.warn('routes/music-drive', '[inkstone] Alist file could not be deleted:', error)
      result.skipped.push({ path, reason: 'failed' })
    }
  }
  return c.json(result)
})

musicDriveRoutes.get('/alist/:id/search', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const entries = await searchAlist(ctx, c.req.query('keywords') ?? '')
  return c.json({ mount: ctx.mount, entries })
})

musicDriveRoutes.post('/alist/:id/test', async (c) => {
  markMusicRouteDeprecated(c)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const id = c.req.param('id')
  try {
    const ctx = await resolveAlistMount(c.env, store, id)
    await testAlistMount(ctx)
    await store.updateMount(id, { status: 'active' })
    return c.json({ ok: true })
  } catch (error) {
    await store.updateMount(id, { status: 'error' }).catch(() => undefined)
    throw error
  }
})
