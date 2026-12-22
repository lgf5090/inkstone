/**
 * Authenticated file content for the primary R2 mount.
 *
 * One resolver decides whether a file is visible to the caller; the byte response, the Range
 * handling and the thumbnail all use that answer instead of their own SQL. The body of a live file
 * is immutable (an id is never reused), so the authenticated cache policy can be a long one.
 *
 * `GET /download/zip` packs a folder by streaming one ZIP: the bytes of the tree never collect in this
 * isolate, and the shared `zipMaxItems`/`zipMaxBytes` ceilings refuse with 413 rather than truncating.
 */
import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { contentDisposition } from '../lib/http-range'
import { supportsThumbnail } from '../lib/image'
import { entityTagOf, headResponse, matchesEntityTag, planContentResponse } from './content-response'
import { filenameOf, parentPathOf } from '@shared/clouddrive/model'
import { parseExternalEntryId, externalDirectUrl, externalProxyLocation, readExternal } from './external'
import { distributedStream, fileParts } from './distributed'
import { PRIMARY_MOUNT, parseFolderMeta, parsePath, requireBucket, resolveEntry, resolveMount } from './lib'
import { effectiveMeta, hiddenByPatterns, isMetaUnlocked, metaCookieName } from './meta'
import { assertMetaAccess } from './routes-meta'
import { buildFolderZip, zipDisposition } from './zip'

export const clouddriveContentRoutes = new Hono<AppBindings>()

const AUTHENTICATED_CACHE = 'private, no-store'
const VERSIONED_CACHE = 'private, max-age=31536000, immutable'
const THUMBNAIL_CACHE = 'private, max-age=86400'
const THUMBNAIL_WIDTHS = new Set([160, 320, 640, 1280])
const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024
const EXTERNAL_THUMBNAIL_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])

interface FileRow {
  id: string
  mount_id: string
  path: string
  name: string
  kind: string
  category: string
  mime: string
  size: number
  etag: string | null
  storage_kind: string
  storage_key: string | null
  uploaded_at: number
  modified_at: number
}

interface ImagesBindingLike {
  input(body: ReadableStream): {
    transform(options: Record<string, unknown>): {
      output(options: Record<string, unknown>): Promise<{ response(): Response }>
    }
  }
}

function requireUserId(c: Context<AppBindings>): string {
  const userId = c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  return userId
}

async function cancelExternalThumbnail(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch (error) {
    console.warn('[inkstone] CloudDrive could not cancel a rejected external thumbnail:', error)
  }
}

/** Read at most the thumbnail ceiling so a lying or absent Content-Length cannot allocate unbounded memory. */
async function externalThumbnailResponse(response: Response): Promise<Response> {
  const mime = (response.headers.get('content-type') ?? '').split(';', 1)[0]!.trim().toLowerCase()
  if (!EXTERNAL_THUMBNAIL_TYPES.has(mime)) {
    await cancelExternalThumbnail(response)
    throw ApiError.badRequest('The external file is not a supported image')
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > THUMBNAIL_MAX_BYTES) {
    await cancelExternalThumbnail(response)
    throw ApiError.tooLarge('The external image is too large for a thumbnail')
  }
  const reader = response.body?.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > THUMBNAIL_MAX_BYTES) throw ApiError.tooLarge('The external image is too large for a thumbnail')
      chunks.push(value)
    }
  } catch (error) {
    if (reader) await reader.cancel().catch((cancelError: unknown) => console.warn('[inkstone] CloudDrive could not cancel an oversized thumbnail:', cancelError))
    throw error
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  // Do not forward upstream cookies, CSP, disposition or other active headers. This endpoint only
  // returns inert raster bytes under a policy that permits nothing to execute or load.
  const headers = new Headers({
    'Content-Type': mime,
    'Content-Length': String(total),
    'Content-Disposition': 'inline',
    'Content-Security-Policy': "default-src 'none'; img-src data:; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': THUMBNAIL_CACHE,
    'X-CloudDrive-Thumbnail': 'fallback',
  })
  return new Response(bytes, { status: 200, headers })
}

async function findLiveFile(c: Context<AppBindings>, userId: string, id: string): Promise<FileRow> {
  const row = await c.env.DB.prepare(
    `SELECT id, mount_id, path, name, kind, category, mime, size, etag, storage_kind, storage_key, uploaded_at, modified_at
       FROM CloudDrive_files
      WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
  ).bind(userId, id).first<FileRow>()
  if (!row || row.kind !== 'file') throw ApiError.notFound('File not found')
  return row
}


clouddriveContentRoutes.on(['GET', 'HEAD'], '/files/:id/content', async (c) => {
  const userId = requireUserId(c)
  const external = parseExternalEntryId(c.req.param('id'))
  if (external) {
    const mount = await resolveMount(c.env.DB, userId, external.mountId)
    if (mount.storageId === 'primary') throw ApiError.notFound('File not found')
    await assertMetaAccess(c, userId, mount.id, parentPathOf(external.path))
    if (!mount.webProxy) {
      const location = mount.webdavPolicy === '302_redirect'
        ? await externalDirectUrl(c.env, c.env.DB, mount, external.path)
        : mount.webdavPolicy === 'use_proxy_url'
          ? await externalProxyLocation(c.env, c.env.DB, mount, external.path)
          : null
      if (location) return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } })
    }
    const response = await readExternal(c.env, c.env.DB, mount, external.path, c.req.header('range') ?? null, external.ref)
    if (!response) throw ApiError.notFound('File not found')
    const headers = new Headers()
    for (const name of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified']) {
      const value = response.headers.get(name)
      if (value !== null) headers.set(name, value)
    }
    headers.set('Cache-Control', 'private, no-store')
    const disposition = contentDisposition(headers.get('content-type') ?? 'application/octet-stream', filenameOf(external.path))
    headers.set('Content-Disposition', c.req.query('download') === '1' ? disposition.replace(/^inline/, 'attachment') : disposition)
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox")
    return new Response(c.req.method === 'HEAD' ? null : response.body, { status: response.status, headers })
  }
  const file = await findLiveFile(c, userId, c.req.param('id'))
  await assertMetaAccess(c, userId, file.mount_id, parentPathOf(file.path))
  const download = c.req.query('download') === '1'
  const version = Number(c.req.query('v'))
  const cacheControl = Number.isSafeInteger(version) && (version === file.uploaded_at || version === file.modified_at)
    ? VERSIONED_CACHE
    : AUTHENTICATED_CACHE
  const planned = planContentResponse({
    method: c.req.method,
    rangeHeader: c.req.header('range'),
    ifNoneMatch: c.req.header('if-none-match'),
    download,
    cacheControl,
    file: {
      id: file.id, size: file.size, mime: file.mime, name: file.name, etag: file.etag, lastModified: file.uploaded_at,
    },
  })
  if (file.storage_kind === 'distributed') {
    const parts = await fileParts(c.env.DB, userId, file.id)
    const total = parts.reduce((sum, part) => sum + part.size, 0)
    if (parts.length === 0 || total !== file.size) {
      throw new ApiError(503, 'clouddrive_mount_unavailable', 'The distributed parts are incomplete')
    }
    if (planned.kind === 'respond') return planned.response
    if (planned.kind === 'head') return headResponse(planned)
    const body = await distributedStream(c.env, c.env.DB, userId, parts, planned.offset, planned.length)
    return new Response(body, { status: planned.status, headers: planned.headers })
  }
  if (file.storage_kind !== 'r2' || !file.storage_key) {
    throw new ApiError(503, 'clouddrive_mount_unavailable', 'This file is not on the primary mount')
  }
  const bucket = await requireBucket(c)
  if (planned.kind === 'respond') return planned.response
  if (planned.kind === 'head') {
    if (!await bucket.head(file.storage_key)) throw ApiError.notFound('File data is missing')
    return headResponse(planned)
  }
  const object = await bucket.get(
    file.storage_key,
    planned.status === 206 ? { range: { offset: planned.offset, length: planned.length } } : undefined,
  )
  if (!object) throw ApiError.notFound('File data is missing')
  return new Response(object.body, { status: planned.status, headers: planned.headers })
})

clouddriveContentRoutes.get('/files/:id/thumbnail', async (c) => {
  const userId = requireUserId(c)
  const widthParam = c.req.query('w') ?? '320'
  const width = Number(widthParam)
  if (!THUMBNAIL_WIDTHS.has(width)) throw ApiError.badRequest('w must be one of 160, 320, 640 or 1280')

  const external = parseExternalEntryId(c.req.param('id'))
  if (external) {
    const mount = await resolveMount(c.env.DB, userId, external.mountId)
    if (mount.storageId === 'primary') throw ApiError.notFound('File not found')
    await assertMetaAccess(c, userId, mount.id, parentPathOf(external.path))
    const response = await readExternal(c.env, c.env.DB, mount, external.path, null)
    if (!response) throw ApiError.notFound('File not found')
    return await externalThumbnailResponse(response)
  }
  const file = await findLiveFile(c, userId, c.req.param('id'))
  await assertMetaAccess(c, userId, file.mount_id, parentPathOf(file.path))
  if (!file.mime.startsWith('image/')) throw ApiError.badRequest('Only images have thumbnails')
  // An SVG opened directly is a same-origin document, and the fallback below serves original bytes;
  // those files keep their file icon instead of ever making a thumbnail request succeed.
  if (!supportsThumbnail(file.mime)) {
    throw new ApiError(415, 'invalid_file_type', 'SVG files are shown with an icon instead of a thumbnail')
  }
  if (file.storage_kind !== 'r2' || !file.storage_key) {
    throw new ApiError(503, 'clouddrive_mount_unavailable', 'This file is not on the primary mount')
  }
  const bucket = await requireBucket(c)

  const version = Number(c.req.query('v'))
  const versioned = Number.isSafeInteger(version) && (version === file.modified_at || version === file.uploaded_at)
  const cacheControl = versioned ? THUMBNAIL_CACHE : AUTHENTICATED_CACHE
  const etag = entityTagOf(file)
  const ifNoneMatch = c.req.header('if-none-match')
  if (versioned && ifNoneMatch && matchesEntityTag(ifNoneMatch, etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': cacheControl } })
  }

  const fallbackHeaders = (): Headers => new Headers({
    'Content-Type': file.mime,
    'Content-Length': String(file.size),
    'ETag': etag,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    // `<img>` ignores the disposition, a top-level navigation downloads instead of rendering, and the
    // sandbox CSP keeps any document that still reaches a tab inert.
    'Content-Disposition': 'attachment',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-CloudDrive-Thumbnail': 'fallback',
  })

  if (!c.env.IMAGES) {
    const object = await bucket.get(file.storage_key)
    if (!object) throw ApiError.notFound('File data is missing')
    return new Response(object.body, { headers: fallbackHeaders() })
  }

  const object = await bucket.get(file.storage_key)
  if (!object) throw ApiError.notFound('File data is missing')
  try {
    const images = c.env.IMAGES as unknown as ImagesBindingLike
    const output = await images.input(object.body as ReadableStream)
      .transform({ width })
      .output({ format: 'image/webp' })
    const transformed = output.response()
    if (!transformed.ok) throw new Error(`image resizing answered ${transformed.status}`)
    const headers = new Headers(transformed.headers)
    headers.set('Cache-Control', cacheControl)
    headers.set('ETag', etag)
    headers.set('X-Content-Type-Options', 'nosniff')
    return new Response(transformed.body, { status: transformed.status, headers })
  } catch (error) {
    // Image Resizing refuses formats/corrupt files it cannot decode; the honest thumbnail is then
    // the original object, marked as a fallback rather than pretending a resize happened.
    console.warn('[inkstone] CloudDrive thumbnail resize failed; serving the original:', error)
    const original = await bucket.get(file.storage_key)
    if (!original) throw ApiError.notFound('File data is missing')
    return new Response(original.body, { headers: fallbackHeaders() })
  }
})

/**
 * `GET /download/zip` packs a folder as a stream, so a reader can take a whole directory in one
 * request. The ceilings are the shared `zipMaxItems`/`zipMaxBytes`, and they refuse with 413 rather
 * than answering with a truncated archive nobody asked for. External mounts are not walked here: their
 * drivers have no recursive listing primitive that is cheap enough to promise.
 */
clouddriveContentRoutes.get('/download/zip', async (c) => {
  const userId = requireUserId(c)
  const mount = await resolveMount(c.env.DB, userId, c.req.query('mount') ?? PRIMARY_MOUNT)
  if (mount.storageId !== PRIMARY_MOUNT) {
    throw new ApiError(400, 'clouddrive_mount_unavailable', 'Only the primary mount can be archived')
  }
  const path = parsePath(c.req.query('path') ?? '/')
  if (path !== '/') {
    const entry = await resolveEntry(c.env.DB, userId, mount.id, path)
    if (entry.kind !== 'folder') throw ApiError.badRequest('Only folders can be archived')
  }
  await assertMetaAccess(c, userId, mount.id, path)

  // A folder can hide its children two ways — its own `metadata.hidePatterns` and the mount-level meta
  // row with its inherit flags — and an archive that ignored either would hand out what the listing
  // refuses to show. Both are resolved once per directory, not once per entry.
  const directoryCache = new Map<string, Promise<{ patterns: string[]; locked: boolean }>>()
  const directoryState = (parent: string): Promise<{ patterns: string[]; locked: boolean }> => {
    const cached = directoryCache.get(parent)
    if (cached) return cached
    const next = (async () => {
      const meta = await effectiveMeta(c.env.DB, userId, mount.id, parent)
      const patterns = [...meta.hidePatterns]
      if (parent !== '/') {
        const row = await resolveEntry(c.env.DB, userId, mount.id, parent)
        patterns.push(...parseFolderMeta(row.metadata).hiddenPatterns)
      }
      let locked = false
      if (meta.passwordHash && meta.passwordPath) {
        const cookie = getCookie(c, await metaCookieName(mount.id, meta.passwordPath))
        locked = !await isMetaUnlocked(c.env.DB, userId, mount.id, meta.passwordPath, cookie)
      }
      return { patterns, locked }
    })()
    directoryCache.set(parent, next)
    return next
  }
  const skip = async (row: { path: string; name: string }): Promise<boolean> => {
    const state = await directoryState(parentPathOf(row.path))
    if (state.locked) return true
    return hiddenByPatterns(row.name, state.patterns)
  }

  const archive = await buildFolderZip(c.env, c.env.DB, userId, mount, path, skip)
  const headers = new Headers({
    'Content-Type': 'application/zip',
    'Content-Disposition': zipDisposition(archive.filename),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-CloudDrive-Zip-Items': String(archive.items),
  })
  return new Response(c.req.method === 'HEAD' ? null : archive.stream, { status: 200, headers })
})
