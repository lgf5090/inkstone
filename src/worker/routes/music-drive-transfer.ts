/**
 * Online-track relocation and stream transfer routes under /api/music/drive.
 */
import { Hono } from 'hono'
import { MUSIC_MIME_BY_FORMAT, isMusicFormat } from '@shared/music/constants'
import { musicAlistProviderId, musicTrackKey, musicWebdavProviderId, parseMusicAlistProviderId, parseMusicWebdavProviderId, type MusicTrack } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { relocateCloudTrack } from '../music/cloud-relocation'
import { MusicStore } from '../music/store'
import { musicProviderFor } from '../music/providers/account'
import { isMusicSourceId } from '../music/providers/capabilities'
import { createMusicSourceResolver, resolveMusicSource } from '../music/providers/source'
import { MusicProviderError, type MusicStreamSource } from '../music/providers/types'
import { fetchAllowedMusicUrl, fetchRelayableMusicSource } from '../music/stream'
import { resolveMusicWebdav } from '../music/cloud/config'
import { moveAlistFile, putAlistFile, removeAlistFile, resolveAlistMount } from '../music/cloud/alist'
import { deleteMusicObject, moveMusicObject, putMusicObject } from '../music/cloud/webdav'
import { logger } from '../lib/logger'
import { TRANSFER_BODY_LIMIT, TRANSFER_TIMEOUT_MS, TRANSFER_MAX_BYTES, TRANSFER_USER_AGENT, TRANSFER_REFERER, MOVE_LIMIT, MOVE_MESSAGE, TRANSFER_LIMIT, TRANSFER_MESSAGE, moveBudget, transferBudget, boundedBody, transferFilename, uniqueWebdavPath, uniqueAlistPath } from './music-drive-shared'
import { formatCompatibleWithContainer, sniffMusicFormat } from '../music/metadata'

export const musicDriveTransferRoutes = new Hono<AppBindings>()

musicDriveTransferRoutes.post('/cloud/move', async (c) => {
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

/**
 * Copy one online track's bytes into a cloud folder and register the resulting reference.
 *
 * A Netease track is not reachable from the WebDAV or Alist server, and the browser cannot hand a
 * stream to either service, so the worker fetches the provider's file once, writes it through the
 * same upload helper the cloud page uses and then records the reference in the library. A preview
 * stream is refused: saving 45 seconds under the full song's name would be a lie. The file and the
 * track row are one operation; a failed row insert removes the upload that was just written.
 */
musicDriveTransferRoutes.post('/transfer', async (c) => {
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
  if (!isMusicSourceId(track.provider)) {
    throw new ApiError(409, 'music_source_unavailable', 'Only online tracks can be transferred to a cloud folder')
  }

  const settings = await store.getSettings()
  const quality = settings?.downloadQualityBySource[track.provider] ?? settings?.downloadQuality ?? 'exhigh'
  const provider = await musicProviderFor(c.env, userId, {
    source: track.provider,
  })
  const resolver = createMusicSourceResolver(track, settings)
  const officialSource = async (): Promise<MusicStreamSource> => {
    try {
      return await provider.stream(track.providerId, quality, track.providerMeta)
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
  // Capture the leading bytes while they stream to the target: the container magic is checked
  // before the row is marked complete, and a rejected file is removed by the same cleanup hook.
  const sniffChunks: Uint8Array[] = []
  let sniffLength = 0
  const sniffedStream = bounded.stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (sniffLength < 4096) {
        const slice = chunk.subarray(0, 4096 - sniffLength)
        sniffChunks.push(slice.slice())
        sniffLength += slice.byteLength
      }
      controller.enqueue(chunk)
    },
  }))

  const reported = source.format.trim().toLowerCase()
  let format = isMusicFormat(reported) ? reported : isMusicFormat(track.format) ? track.format : 'mp3'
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
      await putMusicObject(ctx, path, sniffedStream, mime, {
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
      await putAlistFile(ctx, path, sniffedStream, mime, {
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
  if (Number.isFinite(declared) && declared > 0 && bounded.bytes() < declared) {
    if (cleanup) await cleanup().catch((cleanupError: unknown) => {
      logger.warn('routes/music-drive', '[inkstone] An incomplete transferred music file could not be removed:', cleanupError)
    })
    throw new ApiError(502, 'music_source_unavailable', 'The music source ended before the declared transfer size')
  }
  const writtenBytes = bounded.bytes()

  const headerBytes = new Uint8Array(sniffLength)
  let headerOffset = 0
  for (const chunk of sniffChunks) {
    headerBytes.set(chunk, headerOffset)
    headerOffset += chunk.byteLength
  }
  const sniffed = sniffMusicFormat(headerBytes, isMusicFormat(format) ? format : null)
  if (!sniffed || !formatCompatibleWithContainer(format, sniffed)) {
    if (cleanup) {
      await cleanup().catch((cleanupError: unknown) => {
        logger.warn('routes/music-drive', '[inkstone] A rejected transferred file could not be removed:', cleanupError)
      })
    }
    throw new ApiError(415, 'music_upload_invalid', 'The transferred file is not a supported audio container')
  }
  format = sniffed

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
