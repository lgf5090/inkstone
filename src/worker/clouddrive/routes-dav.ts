/**
 * WebDAV access to the primary mount.
 *
 * The endpoint maps `/clouddrive/dav/<path>` onto the same D1 virtual path the rest of the file API
 * uses, so a DAV client sees exactly the tree the web UI sees. Authentication is either the user's
 * configured WebDAV username/password or `apikey` plus a `cdk_` key; there is no anonymous access.
 * When no account has enabled WebDAV the endpoint answers 503 instead of pretending to be a share.
 *
 * The implementation is deliberately a small, honest DAV server: Depth is limited to 0/1, LOCK is a
 * class-2 write lock kept in `CloudDrive_dav_locks` and enforced by every mutating method until it
 * expires, and a folder MOVE/COPY either completes or answers a clear error rather than silently
 * copying only part of a subtree.
 */
import { Hono } from 'hono'
import { categoryFor, filenameOf, foldedName, parentPathOf } from '@shared/clouddrive/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { contentDisposition } from '../lib/http-range'
import { knownLengthByteStream, readBoundedBytes } from '../lib/body-stream'
import { newId } from '../lib/id'
import { readStreamTextWithinLimit } from '../lib/request'
import { assertWritable, deleteObjectQuietly, initialsOf, parseName, resolveEntry, type CloudDriveFileRow } from './lib'
import { cloudDriveUsage } from './store'
import { headResponse, planContentResponse } from './content-response'
import { hiddenByPatterns } from './meta'
import { createFolder, trashEntries } from './store-files'
import { deleteFileParts, distributedStream, fileParts } from './distributed'
import { pruneVersions } from './upload-finalize'
import { activeLocks, createLock, isLockRequest, parseLockDepth, parseLockOwner, parseLockScope, parseLockTimeoutSeconds, refreshLock, releaseLock, sweepExpiredLocks, type DavLock } from './dav-locks'
import { deleteExternalPath, externalCapacityBytes, externalDirectUrl, externalProxyLocation, listExternal, mkdirExternal, moveExternalPath, readExternal, writeExternalFile } from './external'
import { ALLOW, MAX_BUFFERED_EXTERNAL_WRITE, MAX_COPY_ROWS, assertPrefix, assertTransferable, authenticateDav, childRows, copyStatement, davContainer, davError, davExternalMounts, davFolderMeta, davLockBlocked, davPathOf, davTarget, davTokens, destinationPath, ensureFolderPath, externalEntry, externalMountProperty, externalProperty, lockResponse, metaCache, mimeOf, optionalEntry, overwriteRequested, propertyResponse, requireBucket, virtualPath, xmlResponse } from './routes-dav-support'
const DAV_LOCK_BODY_MAX_BYTES = 64 * 1024
export const clouddriveDavRoutes = new Hono<AppBindings>()

clouddriveDavRoutes.on(['OPTIONS'], '*', () => new Response(null, {
  status: 200,
  headers: {
    Allow: ALLOW,
    // Class 2 because a write lock is now real: it is stored, honoured, and reported.
    DAV: '1, 2',
    'MS-Author-Via': 'DAV',
    'Accept-Ranges': 'bytes',
    'Content-Length': '0',
  },
}))

clouddriveDavRoutes.on(['PROPFIND'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:read')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  const depth = (c.req.header('depth') ?? '1').trim().toLowerCase()
  if (depth === 'infinity') {
    return new Response('Depth infinity is not supported', { status: 403 })
  }
  if (depth !== '0' && depth !== '1') {
    return new Response('Depth must be 0 or 1', { status: 400 })
  }

  const target = await davTarget(c, auth.actor, path)
  const metas = metaCache()
  const now = Date.now()
  // One read of the lock table per mount touched by this listing, not one per row.
  const lockCache = new Map<string, DavLock[]>()
  const locksOf = async (mountId: string): Promise<DavLock[]> => {
    const hit = lockCache.get(mountId)
    if (hit) return hit
    const loaded = await activeLocks(c.env.DB, auth.actor.userId, mountId, now)
    lockCache.set(mountId, loaded)
    return loaded
  }
  if (target.external) {
    const entry = target.path === '/' ? null : await externalEntry(c, target.mount, target.path)
    if (target.path !== '/' && !entry) throw ApiError.notFound('File not found')
    const addressed = entry === null || entry.kind === 'folder' ? target.path : davContainer(target.path)
    const meta = await davFolderMeta(c, auth.actor.userId, target.mount.id, addressed, metas)
    if (entry && entry.kind === 'file' && hiddenByPatterns(filenameOf(target.path), meta.hidePatterns)) {
      throw ApiError.notFound('File not found')
    }
    const locks = await locksOf(target.mount.id)
    const responses = [target.path === '/'
      ? externalMountProperty(target.mount, locks)
      : externalProperty(
        virtualPath(target.mount, target.path),
        filenameOf(target.path),
        entry!.kind,
        entry!.size,
        entry!.mime,
        entry!.modifiedAt,
        locks,
        target.path,
      )]
    if (depth === '1') {
      const listing = await listExternal(c.env, c.env.DB, target.mount, target.path)
      for (const listed of [...listing.folders, ...listing.files]) {
        if (hiddenByPatterns(listed.name, meta.hidePatterns)) continue
        responses.push(externalProperty(
          virtualPath(target.mount, listed.path),
          listed.name,
          listed.kind,
          listed.size,
          listed.mime,
          listed.modifiedAt,
          locks,
          listed.path,
        ))
      }
    }
    return xmlResponse(`<D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`)
  }

  const row = await resolveEntry(c.env.DB, auth.actor.userId, target.mount.id, target.path)
  const meta = await davFolderMeta(
    c, auth.actor.userId, target.mount.id, row.kind === 'folder' ? row.path : davContainer(row.path), metas,
  )
  if (row.kind === 'file' && hiddenByPatterns(row.name, meta.hidePatterns)) {
    throw ApiError.notFound('File not found')
  }
  const locks = await locksOf(target.mount.id)
  const responses = [propertyResponse(row, now, locks)]
  if (depth === '1' && row.kind === 'folder') {
    const children = (await childRows(c.env.DB, auth.actor.userId, target.mount.id, row.id))
      .filter((child) => !hiddenByPatterns(child.name, meta.hidePatterns))
    const mounts = target.path === '/'
      ? (await davExternalMounts(c.env.DB, auth.actor.userId)).filter((mount) => !auth.actor.keyId || mount.apiKeyVisible)
      : []
    const mountPaths = new Set(mounts.map((mount) => mount.mountPath))
    for (const child of children) {
      if (!mountPaths.has(child.path)) responses.push(propertyResponse(child, now, locks))
    }
    for (const mount of mounts) {
      responses.push(externalProperty(mount.mountPath, mount.name, 'folder', 0, '', now, await locksOf(mount.id), '/'))
    }
  }
  return xmlResponse(`<D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`)
})

clouddriveDavRoutes.on(['GET', 'HEAD'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:read')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  const target = await davTarget(c, auth.actor, path)
  await davFolderMeta(c, auth.actor.userId, target.mount.id, davContainer(target.path))
  if (target.external) {
    if (target.path === '/') return new Response('A collection cannot be downloaded', { status: 405 })
    if (!target.mount.webProxy) {
      const location = target.mount.webdavPolicy === '302_redirect'
        ? await externalDirectUrl(c.env, c.env.DB, target.mount, target.path)
        : target.mount.webdavPolicy === 'use_proxy_url'
          ? await externalProxyLocation(c.env, c.env.DB, target.mount, target.path)
          : null
      if (location) return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } })
    }
    const response = await readExternal(c.env, c.env.DB, target.mount, target.path, c.req.header('range') ?? null)
    if (!response) throw ApiError.notFound('File not found')
    const headers = new Headers({
      'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream',
      'Content-Disposition': contentDisposition(response.headers.get('content-type') ?? 'application/octet-stream', filenameOf(target.path)),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    for (const name of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const value = response.headers.get(name)
      if (value) headers.set(name, value)
    }
    if (c.req.method === 'HEAD') {
      await response.body?.cancel()
      return new Response(null, { status: response.status, headers })
    }
    return new Response(response.body, { status: response.status, headers })
  }
  const row = await resolveEntry(c.env.DB, auth.actor.userId, target.mount.id, target.path)
  if (row.kind !== 'file') return new Response('A collection cannot be downloaded', { status: 405 })
  if (row.storage_kind !== 'r2' || !row.storage_key) {
    throw new ApiError(503, 'clouddrive_mount_unavailable', 'This file is not on the primary mount')
  }
  const bucket = requireBucket(c)
  const planned = planContentResponse({
    method: c.req.method,
    rangeHeader: c.req.header('range'),
    ifNoneMatch: c.req.header('if-none-match'),
    download: false,
    file: {
      id: row.id,
      size: row.size,
      mime: row.mime,
      name: row.name,
      etag: row.etag,
      lastModified: row.modified_at || row.uploaded_at,
    },
  })
  if (planned.kind === 'respond') return planned.response
  if (planned.kind === 'head') {
    if (!await bucket.head(row.storage_key)) throw ApiError.notFound('File data is missing')
    return headResponse(planned)
  }
  const object = await bucket.get(
    row.storage_key,
    planned.status === 206 ? { range: { offset: planned.offset, length: planned.length } } : undefined,
  )
  if (!object) throw ApiError.notFound('File data is missing')
  return new Response(object.body, { status: planned.status, headers: planned.headers })
})

clouddriveDavRoutes.put('*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  if (path === '/') return new Response('A file name is required', { status: 400 })
  const target = await davTarget(c, auth.actor, path)
  const blocked = await davLockBlocked(c, auth.actor.userId, target.mount.id, target.path)
  if (blocked) return blocked
  await davFolderMeta(c, auth.actor.userId, target.mount.id, davContainer(target.path))
  if (target.external) {
    if (target.path === '/') return new Response('A file name is required', { status: 400 })
    if (target.mount.readOnly) throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
    const lengthHeader = c.req.header('content-length')
    const declared = lengthHeader === undefined ? null : Number(lengthHeader)
    if (declared !== null && (!Number.isSafeInteger(declared) || declared < 0)) {
      throw ApiError.badRequest('Content-Length is not a byte count')
    }
    // A write to an external driver is buffered whole: the S3 signature and the WebDAV PUT both need
    // the body in hand, so it is the isolate's memory that bounds this path, not the owner's upload
    // ceiling. Anything larger belongs to the chunked upload session, which streams part by part.
    const buffered = Math.max(0, Math.min(auth.settings.uploadMaxFileBytes, MAX_BUFFERED_EXTERNAL_WRITE))
    if (declared !== null && declared > buffered) {
      throw ApiError.tooLarge(`A WebDAV write to an external mount holds at most ${buffered} bytes`)
    }
    const bytes = await readBoundedBytes(c.req.raw.body, {
      maxBytes: buffered,
      expectedBytes: declared ?? undefined,
      tooLarge: () => ApiError.tooLarge(`A WebDAV write to an external mount holds at most ${buffered} bytes`),
      mismatched: (received) => ApiError.badRequest(`The request body was ${received} bytes but Content-Length declared ${declared}`),
    })
    const capacity = await externalCapacityBytes(c.env.DB, target.mount)
    // Same rule as the web upload: the whole-mount walk happens in the folder-size view and the
    // background job, not in front of every write.
    if (capacity !== null && bytes.byteLength > capacity) {
      throw new ApiError(403, 'clouddrive_quota_exceeded', 'This file is larger than the storage capacity limit')
    }
    const parent = parentPathOf(target.path)
    if (parent !== '/') await mkdirExternal(c.env, c.env.DB, target.mount, parent)
    await writeExternalFile(c.env, c.env.DB, target.mount, target.path, bytes, mimeOf(c.req.header('content-type')))
    return new Response(null, { status: 201 })
  }
  const mount = target.mount
  assertWritable(mount)
  const bucket = requireBucket(c)
  const userId = auth.actor.userId

  const name = parseName(filenameOf(path))
  const parentPath = parentPathOf(path)
  const now = Date.now()
  const parent = await ensureFolderPath(c, userId, mount.id, parentPath, now)
  const existing = await optionalEntry(c.env.DB, userId, mount.id, path)
  if (existing?.kind === 'folder') throw ApiError.conflict('A folder with that name already exists')

  const mime = mimeOf(c.req.header('content-type'))
  const category = categoryFor(name, mime)
  const lengthHeader = c.req.header('content-length')
  const declaredLength = lengthHeader === undefined ? null : Number(lengthHeader)
  if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength < 0)) {
    throw ApiError.badRequest('Content-Length is not a byte count')
  }
  const maxBytes = auth.settings.uploadMaxFileBytes
  if (declaredLength !== null && declaredLength > maxBytes) {
    throw ApiError.tooLarge('The file exceeds the configured maximum size')
  }
  const quota = auth.settings.quotaDefaultBytes
  const usage = quota === null ? null : await cloudDriveUsage(c.env.DB, userId, c.env)
  const replacedBytes = existing?.kind === 'file' ? existing.size : 0
  const quotaRemaining = usage === null ? Number.POSITIVE_INFINITY : Math.max(0, (quota ?? 0) - usage.usedBytes + replacedBytes)
  if (quota !== null && quotaRemaining <= 0 && declaredLength !== 0) {
    throw new ApiError(403, 'clouddrive_quota_exceeded', 'The account quota would be exceeded')
  }
  if (declaredLength !== null && declaredLength > quotaRemaining) {
    throw new ApiError(403, 'clouddrive_quota_exceeded', 'The account quota would be exceeded')
  }
  const allowedBytes = declaredLength === null
    ? Math.min(maxBytes, quotaRemaining, MAX_BUFFERED_EXTERNAL_WRITE)
    : Math.min(maxBytes, quotaRemaining)

  const id = newId()
  const storageKey = `CloudDrive/${category}/${id}`
  let object: R2Object | null = null
  let predecessorVersionKey: string | null = null
  try {
    const limits = {
      maxBytes: allowedBytes,
      expectedBytes: declaredLength ?? undefined,
      tooLarge: (received: number) => ApiError.tooLarge(`The upload body was ${received} bytes but at most ${allowedBytes} were allowed`),
      mismatched: (received: number) => ApiError.badRequest(`The request body was ${received} bytes but Content-Length declared ${declaredLength}`),
    }
    const options = {
      httpMetadata: { contentType: mime },
      customMetadata: { fileId: existing?.id ?? id, category },
    }
    if (declaredLength === null) {
      const bytes = await readBoundedBytes(c.req.raw.body, limits)
      object = await bucket.put(storageKey, bytes, options)
    } else {
      const { stream, completed } = knownLengthByteStream(c.req.raw.body, limits, declaredLength)
      object = (await Promise.all([bucket.put(storageKey, stream, options), completed]))[0]!
    }
    if (object.size > maxBytes) throw ApiError.tooLarge('The file exceeds the configured maximum size')
    if (quota !== null && usage !== null && usage.usedBytes + object.size - replacedBytes > quota) {
      throw new ApiError(403, 'clouddrive_quota_exceeded', 'The account quota would be exceeded')
    }

    const statements: D1PreparedStatement[] = []
    if (existing) {
      let versionKey = existing.storage_key
      if (!versionKey) {
        if (existing.storage_kind !== 'distributed') throw ApiError.conflict('The existing file has no versionable object')
        const parts = await fileParts(c.env.DB, userId, existing.id)
        if (parts.length === 0) throw ApiError.conflict('The existing distributed file has no parts')
        predecessorVersionKey = `CloudDrive/versions/${existing.id}/${now}`
        const { stream, completed } = knownLengthByteStream(
          await distributedStream(c.env, c.env.DB, userId, parts),
          {
            maxBytes: existing.size,
            expectedBytes: existing.size,
            tooLarge: () => ApiError.badRequest('The existing distributed file is larger than its recorded size'),
            mismatched: () => ApiError.badRequest('The existing distributed file does not match its recorded size'),
          },
          existing.size,
        )
        const snapshot = (await Promise.all([
          bucket.put(predecessorVersionKey, stream, { httpMetadata: { contentType: existing.mime } }),
          completed,
        ]))[0]!
        if (snapshot.size !== existing.size) throw ApiError.badRequest('The existing distributed file could not be versioned')
        versionKey = predecessorVersionKey
      }
      const latest = await c.env.DB.prepare(
        `SELECT COALESCE(MAX(version), 0) AS version FROM CloudDrive_file_versions
          WHERE user_id = ? AND file_id = ?`,
      ).bind(userId, existing.id).first<{ version: number }>()
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO CloudDrive_file_versions
             (user_id, file_id, version, storage_key, size, mime, etag, checksum, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        ).bind(
          userId, existing.id, (latest?.version ?? 0) + 1, versionKey,
          existing.size, existing.mime, existing.etag, existing.checksum, now,
        ),
        c.env.DB.prepare(
          `UPDATE CloudDrive_files
              SET category = ?3, mime = ?4, size = ?5, etag = ?6, checksum = NULL,
                  storage_kind = 'r2', storage_key = ?7, updated_at = ?8, modified_at = ?8
            WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
        ).bind(userId, existing.id, category, mime, object.size, object.etag, storageKey, now),
        // The row id is stable, so tags, stars, ACL grants and share tokens keep pointing at it.
        c.env.DB.prepare(
          `UPDATE CloudDrive_shares SET name = ?3, size = ?4, mime = ?5
            WHERE user_id = ?1 AND file_id = ?2 AND revoked_at IS NULL`,
        ).bind(userId, existing.id, existing.name, object.size, mime),
      )
    } else {
      statements.push(c.env.DB.prepare(
        `INSERT INTO CloudDrive_files
           (id, user_id, mount_id, parent_id, kind, name, name_folded, name_initials, path,
            category, mime, size, etag, checksum, storage_kind, storage_key, metadata, color,
            starred_at, last_viewed_at, deleted_at, trash_batch, created_at, updated_at, uploaded_at, modified_at)
         VALUES (?, ?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'r2', ?, '{}', '',
                 NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
      ).bind(
        id, userId, mount.id, parent.id, name, foldedName(name), initialsOf(name),
        path, category, mime, object.size, object.etag, storageKey, now, now, now, now,
      ))
    }
    await c.env.DB.batch(statements)
  } catch (error) {
    await deleteObjectQuietly(bucket, storageKey)
    if (predecessorVersionKey) await deleteObjectQuietly(bucket, predecessorVersionKey)
    throw error
  }

  if (!object) throw new ApiError(500, 'internal', 'The uploaded object is missing')
  if (existing?.storage_kind === 'distributed') {
    await deleteFileParts(c.env.DB, c.env, userId, [existing.id])
  }
  if (existing) await pruneVersions(c.env.DB, bucket, userId, existing.id)
  return new Response(null, { status: existing ? 204 : 201, headers: { ETag: `"${object.etag}"` } })
})

clouddriveDavRoutes.delete('*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  if (path === '/') return new Response('The root cannot be deleted', { status: 403 })
  const target = await davTarget(c, auth.actor, path)
  const blocked = await davLockBlocked(c, auth.actor.userId, target.mount.id, target.path)
  if (blocked) return blocked
  await davFolderMeta(c, auth.actor.userId, target.mount.id, davContainer(target.path))
  if (target.external) {
    if (target.path === '/') return new Response('A mount cannot be deleted', { status: 403 })
    if (target.mount.readOnly) throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
    await deleteExternalPath(c.env, c.env.DB, target.mount, target.path)
    return new Response(null, { status: 204 })
  }
  assertWritable(target.mount)
  const row = await resolveEntry(c.env.DB, auth.actor.userId, target.mount.id, target.path)
  await trashEntries(c.env.DB, auth.actor.userId, target.mount.id, [row.id], Date.now())
  return new Response(null, { status: 204 })
})

clouddriveDavRoutes.on(['MKCOL'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  if (path === '/') return new Response('The root already exists', { status: 405 })
  const target = await davTarget(c, auth.actor, path)
  const blocked = await davLockBlocked(c, auth.actor.userId, target.mount.id, target.path)
  if (blocked) return blocked
  await davFolderMeta(c, auth.actor.userId, target.mount.id, davContainer(target.path))
  if (target.external) {
    if (target.path === '/') return new Response('The mount already exists', { status: 405 })
    if (target.mount.readOnly) throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
    if (await externalEntry(c, target.mount, target.path)) return new Response('The collection already exists', { status: 405 })
    await mkdirExternal(c.env, c.env.DB, target.mount, target.path)
    return new Response(null, { status: 201 })
  }
  const mount = target.mount
  assertWritable(mount)
  if (await optionalEntry(c.env.DB, auth.actor.userId, mount.id, target.path)) {
    return new Response('The collection already exists', { status: 405 })
  }
  const parentPath = parentPathOf(target.path)
  const parent = await optionalEntry(c.env.DB, auth.actor.userId, mount.id, parentPath)
  if (!parent || parent.kind !== 'folder') {
    return new Response('The parent collection does not exist', { status: 409 })
  }
  const created = await createFolder(
    c.env.DB,
    auth.actor.userId,
    mount.id,
    parent,
    parseName(filenameOf(target.path)),
    Date.now(),
  )
  if (!created.entry) return new Response('The collection already exists', { status: 405 })
  return new Response(null, { status: 201 })
})

clouddriveDavRoutes.on(['MOVE'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const sourcePath = davPathOf(c)
  const destination = destinationPath(c)
  assertPrefix(auth.actor, sourcePath)
  assertPrefix(auth.actor, destination)
  if (sourcePath === '/' || destination === '/') {
    return new Response('The root cannot be moved', { status: 403 })
  }
  const sourceTarget = await davTarget(c, auth.actor, sourcePath)
  const destinationTarget = await davTarget(c, auth.actor, destination)
  const blocked = await davLockBlocked(c, auth.actor.userId, sourceTarget.mount.id, sourceTarget.path)
    ?? await davLockBlocked(c, auth.actor.userId, destinationTarget.mount.id, destinationTarget.path)
  if (blocked) return blocked
  await davFolderMeta(c, auth.actor.userId, sourceTarget.mount.id, davContainer(sourceTarget.path))
  await davFolderMeta(c, auth.actor.userId, destinationTarget.mount.id, davContainer(destinationTarget.path))
  if (sourceTarget.external || destinationTarget.external) {
    if (!sourceTarget.external || !destinationTarget.external || sourceTarget.mount.id !== destinationTarget.mount.id) {
      return new Response('Cross-mount WebDAV moves are not supported', { status: 502 })
    }
    if (sourceTarget.path === '/' || destinationTarget.path === '/') {
      return new Response('A mount cannot be moved', { status: 403 })
    }
    if (sourceTarget.mount.readOnly) throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
    const existing = await externalEntry(c, sourceTarget.mount, destinationTarget.path)
    if (existing && !overwriteRequested(c)) return new Response(null, { status: 412 })
    await moveExternalPath(c.env, c.env.DB, sourceTarget.mount, sourceTarget.path, destinationTarget.path)
    return new Response(null, { status: existing ? 204 : 201 })
  }
  const mount = sourceTarget.mount
  assertWritable(mount)
  const userId = auth.actor.userId
  const source = await resolveEntry(c.env.DB, userId, mount.id, sourceTarget.path)
  if (destination === sourcePath) return new Response(null, { status: 204 })
  assertTransferable(source, destination)

  const existing = await optionalEntry(c.env.DB, userId, mount.id, destination)
  if (existing && !overwriteRequested(c)) return new Response(null, { status: 412 })
  if (existing && existing.id === source.id) return new Response(null, { status: 204 })
  if (existing?.kind === 'folder' && sourcePath.startsWith(`${destination}/`)) {
    return new Response('The destination contains the source', { status: 409 })
  }

  const parentPath = parentPathOf(destination)
  const parent = await optionalEntry(c.env.DB, userId, mount.id, parentPath)
  if (!parent || parent.kind !== 'folder') {
    return new Response('The destination collection does not exist', { status: 409 })
  }
  const name = parseName(filenameOf(destination))
  const now = Date.now()
  const statements: D1PreparedStatement[] = []
  if (existing) {
    const batch = newId()
    statements.push(c.env.DB.prepare(
      `UPDATE CloudDrive_files SET deleted_at = ?, trash_batch = ?, updated_at = ?
        WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    ).bind(now, batch, now, userId, existing.id))
    statements.push(c.env.DB.prepare(
      `UPDATE CloudDrive_shares SET revoked_at = ?
        WHERE user_id = ? AND file_id = ? AND revoked_at IS NULL`,
    ).bind(now, userId, existing.id))
  }
  if (source.kind === 'folder') {
    // `substr`, not `LIKE`: a folder named `100%` must not rewrite `100x`.
    statements.push(c.env.DB.prepare(
      `UPDATE CloudDrive_files
          SET path = ? || substr(path, length(?) + 1), updated_at = ?
        WHERE user_id = ? AND mount_id = ?
          AND substr(path, 1, length(?) + 1) = ? || '/'`,
    ).bind(destination, source.path, now, userId, mount.id, source.path, source.path))
  }
  statements.push(c.env.DB.prepare(
    `UPDATE CloudDrive_files
        SET parent_id = ?, name = ?, name_folded = ?, name_initials = ?, path = ?, updated_at = ?
      WHERE user_id = ? AND mount_id = ? AND id = ?`,
  ).bind(parent.id, name, foldedName(name), initialsOf(name), destination, now, userId, mount.id, source.id))
  await c.env.DB.batch(statements)
  return new Response(null, { status: existing ? 204 : 201 })
})

clouddriveDavRoutes.on(['COPY'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const sourcePath = davPathOf(c)
  const destination = destinationPath(c)
  assertPrefix(auth.actor, sourcePath)
  assertPrefix(auth.actor, destination)
  if (sourcePath === '/' || destination === '/') {
    return new Response('The root cannot be copied', { status: 403 })
  }
  const sourceTarget = await davTarget(c, auth.actor, sourcePath)
  const destinationTarget = await davTarget(c, auth.actor, destination)
  const blocked = await davLockBlocked(c, auth.actor.userId, destinationTarget.mount.id, destinationTarget.path)
  if (blocked) return blocked
  await davFolderMeta(c, auth.actor.userId, sourceTarget.mount.id, davContainer(sourceTarget.path))
  await davFolderMeta(c, auth.actor.userId, destinationTarget.mount.id, davContainer(destinationTarget.path))
  if (sourceTarget.external || destinationTarget.external) {
    return new Response('COPY on external mounts is not supported', { status: 501 })
  }
  const mount = sourceTarget.mount
  assertWritable(mount)
  const userId = auth.actor.userId
  const source = await resolveEntry(c.env.DB, userId, mount.id, sourceTarget.path)
  if (source.storage_kind === 'distributed') {
    return new Response('COPY of a distributed file is not supported', { status: 501 })
  }
  assertTransferable(source, destination)

  const existing = await optionalEntry(c.env.DB, userId, mount.id, destination)
  if (existing && !overwriteRequested(c)) return new Response(null, { status: 412 })
  if (existing?.id === source.id) return new Response(null, { status: 204 })
  const parentPath = parentPathOf(destination)
  const parent = await optionalEntry(c.env.DB, userId, mount.id, parentPath)
  if (!parent || parent.kind !== 'folder') {
    return new Response('The destination collection does not exist', { status: 409 })
  }
  const name = parseName(filenameOf(destination))
  const now = Date.now()

  const sources: CloudDriveFileRow[] = [source]
  if (source.kind === 'folder') {
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM CloudDrive_files
        WHERE user_id = ? AND mount_id = ? AND deleted_at IS NULL
          AND substr(path, 1, length(?) + 1) = ? || '/'
        ORDER BY length(path), path, id`,
    ).bind(userId, mount.id, source.path, source.path).all<CloudDriveFileRow>()
    sources.push(...(results ?? []))
  }
  if (sources.length > MAX_COPY_ROWS) {
    throw ApiError.tooLarge(`A synchronous WebDAV copy is limited to ${MAX_COPY_ROWS} entries`)
  }
  if (sources.some((row) => row.storage_kind === 'distributed')) {
    return new Response('COPY containing a distributed file is not supported', { status: 501 })
  }

  const idMap = new Map<string, string>([[source.id, newId()]])
  const statements: D1PreparedStatement[] = []
  if (existing) {
    const batch = newId()
    statements.push(c.env.DB.prepare(
      `UPDATE CloudDrive_files SET deleted_at = ?, trash_batch = ?, updated_at = ?
        WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    ).bind(now, batch, now, userId, existing.id))
    statements.push(c.env.DB.prepare(
      `UPDATE CloudDrive_shares SET revoked_at = ?
        WHERE user_id = ? AND file_id = ? AND revoked_at IS NULL`,
    ).bind(now, userId, existing.id))
  }
  statements.push(copyStatement(c.env.DB, source, idMap.get(source.id)!, parent.id, name, destination, now))
  for (const child of sources.slice(1)) {
    const childId = newId()
    idMap.set(child.id, childId)
    const childPath = `${destination}${child.path.slice(source.path.length)}`
    statements.push(copyStatement(
      c.env.DB,
      child,
      childId,
      idMap.get(child.parent_id) ?? parent.id,
      child.name,
      childPath,
      now,
    ))
  }
  // D1 refuses batches above about a hundred statements; a big copy may leave earlier chunks behind
  // if a later one fails, which is reported as a 500 rather than as a successful copy.
  for (let offset = 0; offset < statements.length; offset += 90) {
    await c.env.DB.batch(statements.slice(offset, offset + 90))
  }
  return new Response(null, { status: existing ? 204 : 201 })
})

/**
 * Write locks: stored, enforced by every mutating method until they expire, and reported by
 * PROPFIND. A body carrying `<D:lockinfo>` takes a lock; an empty body refreshes one the caller
 * already holds. `Depth: 0` locks a single resource, anything else the whole subtree under it.
 */
clouddriveDavRoutes.on(['LOCK'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  const target = await davTarget(c, auth.actor, path)
  if (target.mount.readOnly) throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
  const now = Date.now()
  const tokens = davTokens(c)
  const xml = await readStreamTextWithinLimit(c.req.raw.body, DAV_LOCK_BODY_MAX_BYTES)
  if (xml === null) throw ApiError.tooLarge('The lock body is too large')
  const seconds = parseLockTimeoutSeconds(c.req.header('timeout'))
  await sweepExpiredLocks(c.env.DB, auth.actor.userId, target.mount.id, now)

  if (!isLockRequest(xml)) {
    const refreshed = await refreshLock({
      db: c.env.DB,
      userId: auth.actor.userId,
      mountId: target.mount.id,
      root: target.path,
      token: tokens[0] ?? '',
      seconds,
      now,
    })
    return refreshed ? lockResponse(refreshed, false) : davError(423, '<D:no-lock/>')
  }

  const outcome = await createLock({
    db: c.env.DB,
    userId: auth.actor.userId,
    mountId: target.mount.id,
    root: target.path,
    scope: parseLockScope(xml),
    depth: parseLockDepth(c.req.header('depth')),
    owner: parseLockOwner(xml),
    seconds,
    now,
    tokens,
  })
  if (outcome.status === 'conflict') return davError(423, '<D:no-lock/>')
  if (outcome.status === 'limit') {
    return davError(429, '<error>This mount already holds as many locks as it allows.</error>')
  }
  return lockResponse(outcome.lock, true)
})

clouddriveDavRoutes.on(['UNLOCK'], '*', async (c) => {
  const auth = await authenticateDav(c, 'webdav:write')
  if ('response' in auth) return auth.response
  const path = davPathOf(c)
  assertPrefix(auth.actor, path)
  const target = await davTarget(c, auth.actor, path)
  const tokens = davTokens(c)
  const released = tokens.length > 0 && await releaseLock({
    db: c.env.DB,
    userId: auth.actor.userId,
    mountId: target.mount.id,
    root: target.path,
    token: tokens[0],
    now: Date.now(),
  })
  // A token that names no lock on this resource is a conflict, not a success that changed nothing.
  return released ? new Response(null, { status: 204 }) : davError(409, '<D:no-lock/>')
})

clouddriveDavRoutes.all('*', () => new Response('Method not allowed', {
  status: 405,
  headers: { Allow: ALLOW, 'Content-Type': 'text/plain; charset=utf-8' },
}))

export { WEBDAV_AUTH_CACHE_TTL_MS } from './routes-dav-support'
