/**
 * WebDAV listing, import, imported-track metadata and file mutation routes under /api/music/drive.
 */
import { Hono } from 'hono'
import { MUSIC_DRIVE_UPLOAD_MAX_BYTES, type MusicDriveBatchResult, type MusicDriveDeleteResult, type MusicDriveImportResult, type MusicDriveSkip, type MusicDriveUploadResult } from '@shared/music/api'
import { MUSIC_COVER_MIME_BY_EXTENSION, MUSIC_LIMITS, MUSIC_MIME_BY_FORMAT, formatFromFilename } from '@shared/music/constants'
import { MUSIC_PROVIDER_ID_MAX, musicTrackKey, musicWebdavProviderId, parseMusicAlistProviderId, parseMusicWebdavProviderId, type MusicTrack } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readFormDataWithinLimit, readJson, readStreamWithinLimit } from '../lib/request'
import { MusicStore } from '../music/store'
import { inspectMusicCover, sanitizeUploadMetadata } from '../music/metadata'
import { MUSIC_COVER_CACHE_CONTROL, discardMusicObjects, hasMusicStorage, musicCoverKeyFor, putMusicObject as putR2Object } from '../music/storage'
import { resolveMusicWebdav } from '../music/cloud/config'
import { fetchAlistStream, normalizeAlistPath, resolveAlistMount } from '../music/cloud/alist'
import { deleteMusicObject, fetchMusicObject, joinCloudPath, listMusicDirectory, moveMusicObject, normalizeCloudPath, putMusicObject, statMusicObject } from '../music/cloud/webdav'
import { logger } from '../lib/logger'
import { IMPORT_BODY_LIMIT, METADATA_FORM_LIMIT, boundedBody, importPaths, targetPlaylist, uploadFilename, trackTitle } from './music-drive-shared'

export const musicDriveWebdavRoutes = new Hono<AppBindings>()

const SIDECAR_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'])
const SIDECAR_FOLDER_STEMS = new Set(['cover', 'folder', 'front'])

function sidecarPathParts(path: string): { dir: string; stem: string; ext: string } {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  const dir = slash >= 0 ? normalized.slice(0, slash).normalize('NFC').toLowerCase() : ''
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
  return { dir, stem: stem.normalize('NFC').trim().replace(/[ .]+$/u, '').toLowerCase(), ext }
}

function isAllowedSidecarPath(audioPath: string, sidecarPath: string, kind: 'lrc' | 'cover'): boolean {
  const audio = sidecarPathParts(audioPath)
  const sidecar = sidecarPathParts(sidecarPath)
  if (!sidecar.stem || audio.dir !== sidecar.dir) return false
  if (kind === 'lrc') return sidecar.ext === 'lrc' && sidecar.stem === audio.stem
  return SIDECAR_IMAGE_EXTENSIONS.has(sidecar.ext)
    && (sidecar.stem === audio.stem || SIDECAR_FOLDER_STEMS.has(sidecar.stem))
}

/**
 * Download one same-folder remote sidecar for an imported WebDAV/Alist reference.
 *
 * The client pairs candidates from its existing directory listing; this route enforces the same
 * directory and stem rules again, bounds the body, and resolves the owner's cloud credentials.
 */
musicDriveWebdavRoutes.get('/imported/:trackId/sidecar', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const trackId = c.req.param('trackId')
  if (!trackId || trackId.length > 128) throw ApiError.notFound('That track does not exist')
  const track = await store.getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  if (track.provider !== 'webdav' && track.provider !== 'alist') {
    throw ApiError.badRequest('Only WebDAV and Alist imports have remote sidecars')
  }
  const kind = c.req.query('kind')
  if (kind !== 'lrc' && kind !== 'cover') throw ApiError.badRequest('The sidecar kind must be lrc or cover')
  const rawPath = c.req.query('path') ?? ''
  if (!rawPath || rawPath.length > 1024) throw ApiError.badRequest('A valid sidecar path is required')
  const audioPath = track.provider === 'webdav'
    ? parseMusicWebdavProviderId(track.providerId)?.path
    : parseMusicAlistProviderId(track.providerId)?.path
  if (!audioPath) throw ApiError.badRequest('This track no longer has a cloud path')
  const path = track.provider === 'webdav'
    ? normalizeCloudPath(rawPath, { allowEmpty: false })
    : normalizeAlistPath(rawPath)
  if (!path || !isAllowedSidecarPath(audioPath, path, kind)) {
    throw ApiError.badRequest('That sidecar is not in the track folder')
  }
  const maxBytes = kind === 'lrc' ? MUSIC_LIMITS.lyricMaxBytes : MUSIC_LIMITS.coverMaxBytes
  let upstream: Response
  if (track.provider === 'webdav') {
    const reference = parseMusicWebdavProviderId(track.providerId)
    if (!reference) throw ApiError.badRequest('This track no longer has a WebDAV path')
    const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
    if (reference.targetId !== ctx.targetId) {
      throw ApiError.badRequest('This track was imported from a different WebDAV target')
    }
    upstream = await fetchMusicObject(ctx, path, `bytes=0-${maxBytes - 1}`, c.req.raw.signal)
  } else {
    const reference = parseMusicAlistProviderId(track.providerId)
    if (!reference) throw ApiError.badRequest('This track no longer has an Alist path')
    const ctx = await resolveAlistMount(c.env, store, reference.mountId)
    upstream = await fetchAlistStream(ctx, path, `bytes=0-${maxBytes - 1}`, c.req.raw.signal)
  }
  if (upstream.status >= 400) {
    await upstream.body?.cancel().catch(() => undefined)
    throw new ApiError(502, 'music_source_unavailable', 'The remote sidecar file could not be read')
  }
  const contentRange = upstream.headers.get('content-range')
  const totalBytes = contentRange ? Number(/\/(\d+)$/.exec(contentRange)?.[1] ?? '') : null
  if (totalBytes !== null && Number.isFinite(totalBytes) && totalBytes > maxBytes) {
    await upstream.body?.cancel().catch(() => undefined)
    throw ApiError.tooLarge('The remote sidecar exceeds the allowed size')
  }
  const bytes = await readStreamWithinLimit(upstream.body, maxBytes)
  if (bytes === null) throw ApiError.tooLarge('The remote sidecar exceeds the allowed size')
  if (bytes.byteLength === 0) throw ApiError.badRequest('The remote sidecar file is empty')
  if (kind === 'lrc') {
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'private, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  const declaredMime = MUSIC_COVER_MIME_BY_EXTENSION[sidecarPathParts(path).ext]
    ?? upstream.headers.get('content-type')
    ?? ''
  const info = inspectMusicCover(bytes, declaredMime)
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': info.mime,
      'Cache-Control': 'private, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

musicDriveWebdavRoutes.get('/webdav', async (c) => {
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
musicDriveWebdavRoutes.post('/webdav/import', async (c) => {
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
musicDriveWebdavRoutes.post('/imported/:trackId/metadata', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const trackId = c.req.param('trackId')
  if (!trackId || trackId.length > 128) throw ApiError.notFound('That track does not exist')
  const track = await store.getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  if (track.provider !== 'webdav' && track.provider !== 'alist') {
    throw ApiError.badRequest('Only WebDAV and Alist imports can take embedded metadata')
  }

  const background = c.req.query('background') === '1'
  const force = c.req.query('force') === '1'
  // Persistent metadata_scanned_at replaces the browser's in-memory Set: once a row has been scanned
  // (successfully or not), background passes never touch it again. Only an explicit force rescan does.
  if (background && !force && track.metadataScannedAt != null) {
    return c.json({ track })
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

  const rawScanError = c.req.query('scanError') ?? ''
  const scanError = /^[a-z0-9_]{1,64}$/.test(rawScanError)
    ? rawScanError
    : (rawScanError ? 'metadata_scan_failed' : '')
  if (scanError) {
    // A failed prefix read records only the scan stamp and safe code, leaving display fields alone.
    const failed = await store.attachEmbeddedMetadata(track.id, {
      title: track.title,
      artists: track.artists,
      album: track.album,
      durationMs: track.durationMs,
      bitrate: track.bitrate,
      coverKey: track.coverKey,
      onlyMissing: true,
      scanError,
    })
    if (!failed) throw ApiError.notFound('That track does not exist')
    return c.json({ track: failed })
  }

  const metadata = sanitizeUploadMetadata(parsed, track.title)
  const onlyMissing = background || force
  // Never overwrite an existing cover in fill-only mode, and skip the R2 write entirely when one exists.
  const keepExistingCover = onlyMissing && Boolean(track.coverKey)

  let coverKey = track.coverKey
  let previousCoverKey = ''
  const cover = keepExistingCover ? null : form.get('cover')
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
      albumArtist: metadata.albumArtist,
      genre: metadata.genre,
      year: metadata.year,
      discNo: metadata.discNo,
      trackNo: metadata.trackNo,
      composer: metadata.composer,
      rating: metadata.rating,
      durationMs,
      bitrate,
      coverKey,
      gainDb: metadata.gainDb,
      peak: metadata.peak,
      loudnessSource: metadata.loudnessSource ?? undefined,
      onlyMissing,
      scanError: '',
    })
  } catch (error) {
    if (coverKey !== previousCoverKey) {
      if (await discardMusicObjects(c.env, store, [coverKey])) await store.unregisterObject(coverKey)
    }
    throw error
  }
  if (!updated) throw ApiError.notFound('That track does not exist')

  if (metadata.lyrics) {
    const trackKey = musicTrackKey(track.provider, track.providerId)
    const lyricSource = c.req.query('lyricSource') === 'sidecar' ? 'sidecar' : 'embedded'
    // In fill-only mode lyrics do not replace manual edits; an explicit force rescan may refresh an
    // automatic lyric but still leaves a manual lyric untouched.
    const existingLyric = onlyMissing ? await store.getLyric(trackKey) : null
    const canWriteLyric = !onlyMissing || !existingLyric || (force && existingLyric.source !== 'manual')
    if (canWriteLyric) {
      await store.saveLyric({
        trackKey,
        source: lyricSource,
        lrc: metadata.lyrics,
        tlyric: '',
        yrc: '',
      }).catch((error: unknown) => {
        logger.warn('routes/music-drive', '[inkstone] Cloud music lyrics could not be cached:', error)
      })
    }
  }
  if (previousCoverKey && previousCoverKey !== coverKey) {
    if (await discardMusicObjects(c.env, store, [previousCoverKey])) {
      await store.unregisterObject(previousCoverKey)
    }
  }
  return c.json({ track: updated })
})

/**
 * Put one file into the folder the reader is looking at.
 *
 * The browser streams the bytes; the worker never builds a form. The name is reduced to its base
 * name and the extension decides the MIME type, so a client-declared type cannot make this route
 * store an HTML page. A file that already exists is refused rather than overwritten.
 */
musicDriveWebdavRoutes.put('/webdav/upload', async (c) => {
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

/** Move or rename one remote WebDAV file. Unimported files never enter this route's database. */
musicDriveWebdavRoutes.post('/webdav/move', async (c) => {
  const body = await readJson<{ from?: unknown; to?: unknown }>(c, IMPORT_BODY_LIMIT)
  const from = normalizeCloudPath(typeof body.from === 'string' ? body.from : '', { allowEmpty: false })
  const to = normalizeCloudPath(typeof body.to === 'string' ? body.to : '', { allowEmpty: false })
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
  const moved = await moveMusicObject(ctx, from, to)
  if (!moved) throw ApiError.notFound('The remote file does not exist.')
  return c.json({ ok: true, from, to })
})

/** Batch move into a target folder with per-file partial results. */
musicDriveWebdavRoutes.post('/webdav/move-batch', async (c) => {
  const body = await readJson<{ paths?: unknown; targetDir?: unknown }>(c, IMPORT_BODY_LIMIT)
  const paths = importPaths(body.paths)
  const targetDir = normalizeCloudPath(typeof body.targetDir === 'string' ? body.targetDir : '', { allowEmpty: true })
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
  const result: { moved: string[]; skipped: Array<{ path: string; reason: 'missing' | 'failed' | 'conflict' }> } = { moved: [], skipped: [] }
  for (const from of paths) {
    try {
      const filename = uploadFilename(from.split('/').pop() ?? '')
      const to = joinCloudPath(targetDir, filename)
      if (from === to) {
        result.skipped.push({ path: from, reason: 'conflict' })
        continue
      }
      if (await moveMusicObject(ctx, from, to)) result.moved.push(from)
      else result.skipped.push({ path: from, reason: 'missing' })
    } catch (error) {
      logger.warn('routes/music-drive', '[inkstone] WebDAV file could not be moved:', error)
      result.skipped.push({ path: from, reason: error instanceof ApiError && error.status === 409 ? 'conflict' : 'failed' })
    }
  }
  return c.json(result)
})

/**
 * Delete the remote file. A library row that references it is deliberately left alone: the reader
 * can still see what they imported, and the stream route answers 404 for the missing bytes.
 */
musicDriveWebdavRoutes.delete('/webdav/object', async (c) => {
  const path = normalizeCloudPath(c.req.query('path') ?? '', { allowEmpty: false })
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveMusicWebdav(c.env, store, c.get('userId'))
  const removed = await deleteMusicObject(ctx, path)
  const result: MusicDriveDeleteResult = { ok: true, removed }
  return c.json(result)
})

/** The batch form of the same delete, so a multi-selection is one round trip. */
musicDriveWebdavRoutes.post('/webdav/delete', async (c) => {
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
