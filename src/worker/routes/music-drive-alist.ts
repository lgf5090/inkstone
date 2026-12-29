/**
 * Alist mount management, listing, import, upload, deletion and search routes under /api/music/drive.
 */
import { Hono } from 'hono'
import { MUSIC_DRIVE_UPLOAD_MAX_BYTES, type MusicDriveBatchResult, type MusicDriveImportResult, type MusicDriveSkip, type MusicDriveUploadResult } from '@shared/music/api'
import { MUSIC_MIME_BY_FORMAT, formatFromFilename } from '@shared/music/constants'
import { MUSIC_PROVIDER_ID_MAX, musicAlistProviderId, type MusicTrack } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { encryptMusicMountToken } from '../lib/crypto'
import { readJson } from '../lib/request'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { MusicStore } from '../music/store'
import { alistMountBaseUrl, alistMountName, alistMountRoot, alistMountToken, listAlistDirectory, moveAlistFile, normalizeAlistPath, putAlistFile, removeAlistFile, resolveAlistMount, statAlistFile, searchAlist, testAlistMount } from '../music/cloud/alist'
import { logger } from '../lib/logger'
import { IMPORT_BODY_LIMIT, ALIST_UPLOAD_LIMIT, ALIST_UPLOAD_MESSAGE, alistUploadBudget, boundedBody, importPaths, uploadFilename, trackTitle, MOUNT_BODY_LIMIT, mountNotFound, loadMount } from './music-drive-shared'

export const musicDriveAlistRoutes = new Hono<AppBindings>()

/** Tokens are write-only over HTTP: the route returns the row, never the ciphertext or its plaintext. */
musicDriveAlistRoutes.get('/alist', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ mounts: await store.listMounts() })
})

musicDriveAlistRoutes.post('/alist', async (c) => {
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

musicDriveAlistRoutes.patch('/alist/:id', async (c) => {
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

musicDriveAlistRoutes.delete('/alist/:id', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const id = c.req.param('id')
  await loadMount(store, id)
  if (!(await store.deleteMount(id))) throw mountNotFound()
  return c.json({ ok: true })
})

musicDriveAlistRoutes.get('/alist/:id/list', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const listing = await listAlistDirectory(ctx, c.req.query('path') ?? '')
  if (ctx.mount.status !== 'active') {
    await store.updateMount(ctx.mount.id, { status: 'active' }).catch(() => undefined)
  }
  return c.json({ mount: ctx.mount, listing })
})

musicDriveAlistRoutes.post('/alist/:id/import', async (c) => {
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

musicDriveAlistRoutes.put('/alist/:id/upload', async (c) => {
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
  if (Number.isFinite(declared) && declared > 0 && bounded.bytes() < declared) {
    await removeAlistFile(ctx, target).catch((cleanupError: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] An incomplete Alist upload could not be removed:', cleanupError)
    })
    throw new ApiError(502, 'music_source_unavailable', 'The upload ended before the declared content length.')
  }
  if (Number.isFinite(declared) && declared > 0 && bounded.bytes() < declared) {
    await removeAlistFile(ctx, target).catch((cleanupError: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] An incomplete Alist upload could not be removed:', cleanupError)
    })
    throw new ApiError(502, 'music_source_unavailable', 'The upload ended before the declared size.')
  }
  const result: MusicDriveUploadResult = {
    path: target,
    size: bounded.bytes(),
  }
  return c.json(result, 201)
})

musicDriveAlistRoutes.post('/alist/:id/delete', async (c) => {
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

musicDriveAlistRoutes.post('/alist/:id/move', async (c) => {
  const body = await readJson<{ from?: unknown; to?: unknown }>(c, IMPORT_BODY_LIMIT)
  const from = normalizeAlistPath(typeof body.from === 'string' ? body.from : '')
  const to = normalizeAlistPath(typeof body.to === 'string' ? body.to : '')
  if (!from || !to) throw ApiError.badRequest('Name source and destination files inside the mount.')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const moved = await moveAlistFile(ctx, from, to)
  if (!moved) throw ApiError.notFound('The remote file does not exist.')
  return c.json({ ok: true, from, to })
})

musicDriveAlistRoutes.get('/alist/:id/search', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const ctx = await resolveAlistMount(c.env, store, c.req.param('id'))
  const entries = await searchAlist(ctx, c.req.query('keywords') ?? '')
  return c.json({ mount: ctx.mount, entries })
})

musicDriveAlistRoutes.post('/alist/:id/test', async (c) => {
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
