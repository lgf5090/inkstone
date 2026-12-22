/** Authentication, path, XML and copy helpers for Cloud Drive WebDAV routes. */
import { type Context } from 'hono'
import { filenameOf, foldedName, parentPathOf } from '@shared/clouddrive/model'
import type { CloudDriveSettings } from '@shared/clouddrive/settings'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { fromBase64 } from '../lib/encoding'
import { verifyPassword } from '../lib/password'
import { initialsOf, parseName, parseEncodedPath, resolveEntry, resolveMount, assertPasscodeAttemptsLeft, notePasscodeFailure, notePasscodeSuccess, passcodeThrottleKey, type CloudDriveFileRow, type CloudDriveMountInfo } from './lib'
import { ensurePrimaryMount, readCloudDriveSettings } from './store'
import { entityTagOf } from './content-response'
import { assertUnlockedMeta } from './routes-meta'
import { effectiveMeta, type EffectiveCloudDriveMeta } from './meta'
import { authenticateApiKey, pathWithinPrefix, type CloudDriveKeyScope } from './store-keys'
import { createFolder } from './store-files'
import { blockingLock, presentedLockTokens, lockCovers, type DavLock } from './dav-locks'
import { listExternal } from './external'
export const DAV_PREFIX = '/clouddrive/dav'

export const ALLOW = 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, MOVE, COPY, LOCK, UNLOCK'

export const MAX_COPY_ROWS = 5000

export const MAX_PROPFIND_CHILDREN = 5000

export const MAX_BUFFERED_EXTERNAL_WRITE = 64 * 1024 * 1024

export const AUTH_REALM = 'Basic realm="CloudDrive"'

export const WEBDAV_AUTH_CACHE_TTL_MS = 5 * 60_000

export const WEBDAV_AUTH_CACHE_MAX_ENTRIES = 256

export interface DavActor {
  userId: string
  pathPrefix: string
  keyId: string | null
}

export type DavAuth =
  | { actor: DavActor; settings: CloudDriveSettings }
  | { response: Response }

export function unauthorized(message = 'Authorization required'): Response {
  return new Response(message, {
    status: 401,
    headers: { 'WWW-Authenticate': AUTH_REALM, 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

export function unavailable(): Response {
  return new Response('WebDAV is not configured', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

export function parseBasic(header: string): { username: string; password: string } | null {
  const match = /^Basic\s+(.+)$/i.exec(header)
  if (!match) return null
  try {
    const decoded = new TextDecoder().decode(fromBase64(match[1]!))
    const separator = decoded.indexOf(':')
    if (separator < 0) return null
    return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) }
  } catch {
    return null
  }
}

/** Is any account advertising WebDAV? Only used to pick 503 over 401 for an unauthenticated probe. */
export async function webdavConfigured(db: D1Database): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS found FROM CloudDrive_settings
      WHERE key = 'webdav.enabled' AND value IN ('true', '1')
      LIMIT 1`,
  ).first<{ found: number }>()
  return Boolean(row?.found)
}

/**
 * Settings are per user and a DAV request only carries a username, so the username lookup is the
 * one pre-authentication query in this module; every query after the owner is known binds `user_id`.
 */
export async function usersWithWebdavUsername(db: D1Database, username: string): Promise<string[]> {
  const { results } = await db.prepare(
    `SELECT user_id FROM CloudDrive_settings
      WHERE key = 'webdav.username' AND value = ?
      ORDER BY user_id
      LIMIT 20`,
  ).bind(username).all<{ user_id: string }>()
  return (results ?? []).map((row) => row.user_id)
}

export interface DavCredentialCacheEntry {
  userId: string
  passwordHash: string
  expiresAt: number
}

/**
 * A DAV client sends the same Basic credentials on every PROPFIND. Remember only a digest of those
 * credentials, never the password, and re-read the current hash before accepting a hit. That read is
 * what makes a password rotation or WebDAV disable revoke the session immediately, including after
 * another isolate handled the settings write.
 */
export const davCredentialCache = new Map<string, DavCredentialCacheEntry>()

export async function davCredentialCacheKey(credentials: { username: string; password: string }): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${credentials.username}\0${credentials.password}`))
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

export function cachedDavCredential(key: string): DavCredentialCacheEntry | null {
  const entry = davCredentialCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    davCredentialCache.delete(key)
    return null
  }
  return entry
}

export function rememberDavCredential(key: string, userId: string, passwordHash: string): void {
  davCredentialCache.delete(key)
  davCredentialCache.set(key, {
    userId,
    passwordHash,
    expiresAt: Date.now() + WEBDAV_AUTH_CACHE_TTL_MS,
  })
  while (davCredentialCache.size > WEBDAV_AUTH_CACHE_MAX_ENTRIES) {
    const oldest = davCredentialCache.keys().next().value
    if (oldest === undefined) break
    davCredentialCache.delete(oldest)
  }
}

export async function authenticateDav(c: Context<AppBindings>, scope: CloudDriveKeyScope = 'webdav:read'): Promise<DavAuth> {
  const header = c.req.header('authorization')
  if (!header) {
    if (!await webdavConfigured(c.env.DB)) return { response: unavailable() }
    return { response: unauthorized() }
  }
  const credentials = parseBasic(header)
  if (!credentials) return { response: unauthorized('Malformed authorization') }

  // Every branch below can spend a scrypt derivation, so one client gets one attempt budget for this
  // endpoint; a successful check clears it, and the lock answers 429 the way the rest of the app does.
  const throttleKey = passcodeThrottleKey('dav', credentials.username, c.req.raw)
  try {
    await assertPasscodeAttemptsLeft(c.env.DB, throttleKey)
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      const retryAfter = (error.details as { retryAfter?: number } | undefined)?.retryAfter ?? 60
      return { response: new Response('Too many attempts', {
        status: 429,
        headers: { 'Retry-After': String(retryAfter), 'Content-Type': 'text/plain; charset=utf-8' },
      }) }
    }
    throw error
  }
  let verified = false
  try {
    const answer = await davCredentials(c, credentials, throttleKey, scope)
    verified = !('response' in answer)
    return answer
  } finally {
    if (!verified) await notePasscodeFailure(c.env.DB, throttleKey)
  }
}

export async function davCredentials(
  c: Context<AppBindings>,
  credentials: { username: string; password: string },
  throttleKey: string,
  scope: CloudDriveKeyScope,
): Promise<DavAuth> {
  if (credentials.username === 'apikey') {
    const actor = await authenticateApiKey(c.env.DB, credentials.password, scope)
    if (!actor) return { response: unauthorized('Invalid credentials') }
    const settings = await readCloudDriveSettings(c.env.DB, actor.userId)
    if (!settings.webdavEnabled) return { response: unavailable() }
    await notePasscodeSuccess(c.env.DB, throttleKey)
    return {
      actor: { userId: actor.userId, pathPrefix: actor.pathPrefix, keyId: actor.keyId },
      settings,
    }
  }

  const cacheKey = await davCredentialCacheKey(credentials)
  const cached = cachedDavCredential(cacheKey)
  if (cached) {
    const settings = await readCloudDriveSettings(c.env.DB, cached.userId)
    if (
      settings.webdavEnabled
      && settings.webdavUsername === credentials.username
      && settings.webdavPasswordHash === cached.passwordHash
    ) {
      rememberDavCredential(cacheKey, cached.userId, cached.passwordHash)
      return {
        actor: { userId: cached.userId, pathPrefix: '/', keyId: null },
        settings,
      }
    }
    davCredentialCache.delete(cacheKey)
  }

  for (const userId of await usersWithWebdavUsername(c.env.DB, credentials.username)) {
    const settings = await readCloudDriveSettings(c.env.DB, userId)
    if (!settings.webdavEnabled || !settings.webdavPasswordHash) continue
    if (settings.webdavUsername !== credentials.username) continue
    if (!(await verifyPassword(credentials.password, settings.webdavPasswordHash))) continue
    rememberDavCredential(cacheKey, userId, settings.webdavPasswordHash)
    await notePasscodeSuccess(c.env.DB, throttleKey)
    return {
      actor: { userId, pathPrefix: '/', keyId: null },
      settings,
    }
  }

  // An empty configuration answers 503; a wrong password against a configured account is a 401.
  if (!await webdavConfigured(c.env.DB)) return { response: unavailable() }
  return { response: unauthorized('Invalid credentials') }
}

/** `c.req.path` is still percent-encoded; `parseEncodedPath` decodes it exactly once. */
export function davPathOf(c: Context<AppBindings>): string {
  const raw = c.req.path
  if (raw === DAV_PREFIX || raw === `${DAV_PREFIX}/`) return '/'
  if (!raw.startsWith(`${DAV_PREFIX}/`)) throw ApiError.notFound('WebDAV path not found')
  return parseEncodedPath(raw.slice(DAV_PREFIX.length))
}

export function assertPrefix(actor: DavActor, path: string): void {
  if (!pathWithinPrefix(actor.pathPrefix, path)) {
    throw new ApiError(403, 'forbidden', 'This API key is limited to another path')
  }
}

export interface DavExternalMount {
  id: string
  name: string
  mountPath: string
  readOnly: boolean
  storageType: string
  apiKeyVisible: boolean
}

export async function davExternalMounts(db: D1Database, userId: string): Promise<DavExternalMount[]> {
  const { results } = await db.prepare(
    `SELECT m.id, m.name, m.mount_path, m.read_only, s.type AS storage_type, s.api_key_visible
       FROM CloudDrive_mounts m
       JOIN CloudDrive_storages s ON s.user_id = m.user_id AND s.id = m.storage_id
      WHERE m.user_id = ?1 AND m.enabled = 1 AND m.storage_id != 'primary' AND s.status = 'enabled'
      ORDER BY m.sort_order, m.created_at, m.id`,
  ).bind(userId).all<{
    id: string
    name: string
    mount_path: string
    read_only: number
    storage_type: string
    api_key_visible: number
  }>()
  return (results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    mountPath: row.mount_path,
    readOnly: row.read_only === 1,
    storageType: row.storage_type,
    apiKeyVisible: row.api_key_visible === 1,
  }))
}

export interface DavTarget {
  mount: CloudDriveMountInfo
  path: string
  external: boolean
}

export async function davTarget(c: Context<AppBindings>, actor: DavActor, path: string): Promise<DavTarget> {
  await ensurePrimaryMount(c.env.DB, actor.userId)
  const first = path.split('/').filter(Boolean)[0]
  if (first) {
    const mounts = await davExternalMounts(c.env.DB, actor.userId)
    const hit = mounts.find((mount) => mount.mountPath === `/${first}`)
    if (hit) {
      if (actor.keyId && !hit.apiKeyVisible) throw ApiError.notFound('Mount not found')
      const mount = await resolveMount(c.env.DB, actor.userId, hit.id)
      const subPath = path === hit.mountPath ? '/' : path.slice(hit.mountPath.length)
      return { mount, path: subPath || '/', external: true }
    }
  }
  const mount = await resolveMount(c.env.DB, actor.userId, 'primary')
  return { mount, path, external: false }
}

export function virtualPath(mount: CloudDriveMountInfo, path: string): string {
  if (mount.storageId === 'primary') return path
  return path === '/' ? mount.mountPath : `${mount.mountPath}${path}`
}

export function requireBucket(c: Context<AppBindings>): R2Bucket {
  if (!c.env.FILES) {
    throw new ApiError(503, 'clouddrive_mount_unavailable', 'Object storage is not bound on this deployment')
  }
  return c.env.FILES
}

/**
 * The folder lock and the hidden rules are one control, not a browser-only one: a directory the web
 * declines to list must not stay readable to a DAV client, and a name hidden from it must not
 * reappear here. The caller passes the directory that governs the path — the folder itself when a
 * collection is addressed, its parent when a file is.
 */
export async function davFolderMeta(
  c: Context<AppBindings>,
  userId: string,
  mountId: string,
  path: string,
  cached?: Map<string, EffectiveCloudDriveMeta>,
): Promise<EffectiveCloudDriveMeta> {
  const found = cached?.get(path)
  if (found) {
    await assertUnlockedMeta(c, userId, mountId, found)
    return found
  }
  const meta = await effectiveMeta(c.env.DB, userId, mountId, path)
  await assertUnlockedMeta(c, userId, mountId, meta)
  cached?.set(path, meta)
  return meta
}

/**
 * One scan of the mount's metadata rows for the whole request. `effectiveMeta` reads every rule of
 * that mount to resolve a single path, so a PROPFIND that governs the addressed directory and its
 * children would otherwise pay for the same table twice or three times.
 */
export function metaCache(): Map<string, EffectiveCloudDriveMeta> {
  return new Map()
}

/** Where a path lives, which is whose rules hide and lock it. */
export function davContainer(path: string): string {
  return parentPathOf(path)
}

export async function optionalEntry(
  db: D1Database,
  userId: string,
  mountId: string,
  path: string,
): Promise<CloudDriveFileRow | null> {
  try {
    return await resolveEntry(db, userId, mountId, path)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

/** Create every missing folder on the way to `path`, the way a DAV PUT is allowed to. */
export async function ensureFolderPath(
  c: Context<AppBindings>,
  userId: string,
  mountId: string,
  path: string,
  now: number,
): Promise<CloudDriveFileRow> {
  const segments = path.split('/').filter(Boolean)
  let parent = await resolveEntry(c.env.DB, userId, mountId, '/')
  for (const segment of segments) {
    const name = parseName(segment)
    const nextPath = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`
    const existing = await optionalEntry(c.env.DB, userId, mountId, nextPath)
    if (existing) {
      if (existing.kind !== 'folder') throw ApiError.conflict('A file is in the way of the folder')
      parent = existing
      continue
    }
    const created = await createFolder(c.env.DB, userId, mountId, parent, name, now)
    if (created.entry) {
      parent = created.entry
      continue
    }
    // Another request may have created the same folder between the lookup and the insert.
    const raced = await resolveEntry(c.env.DB, userId, mountId, nextPath)
    if (raced.kind !== 'folder') throw ApiError.conflict('A file is in the way of the folder')
    parent = raced
  }
  return parent
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function hrefOf(path: string, collection: boolean): string {
  const suffix = path === '/'
    ? ''
    : path.split('/').filter(Boolean).map((segment) => encodeURIComponent(segment)).join('/')
  const href = path === '/' ? `${DAV_PREFIX}/` : `${DAV_PREFIX}/${suffix}`
  return collection && !href.endsWith('/') ? `${href}/` : href
}

/**
 * The locks a client can see on one resource. Answering with an empty element while a write is
 * being held elsewhere is what made the old stateless LOCK a lie, so the rows are reported here.
 */
export function lockDiscoveryXml(locks: DavLock[], path: string, now: number): string {
  const held = locks.filter((lock) => lockCovers(lock, path))
  if (held.length === 0) return '<D:lockdiscovery/>'
  const items = held.map((lock) => {
    const seconds = Math.max(0, Math.round((lock.expiresAt - now) / 1000))
    return [
      '<D:activelock>',
      '<D:locktype><D:write/></D:locktype>',
      `<D:lockscope><D:${lock.scope}/></D:lockscope>`,
      `<D:depth>${lock.depth}</D:depth>`,
      lock.owner ? `<D:owner>${escapeXml(lock.owner)}</D:owner>` : '',
      `<D:timeout>Second-${seconds}</D:timeout>`,
      `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>`,
      `<D:lockroot><D:href>${escapeXml(hrefOf(lock.root, false))}</D:href></D:lockroot>`,
      '</D:activelock>',
    ].join('')
  }).join('')
  return `<D:lockdiscovery>${items}</D:lockdiscovery>`
}

export function propertyResponse(row: CloudDriveFileRow, now: number, locks: DavLock[]): string {
  const collection = row.kind === 'folder'
  const href = hrefOf(row.path, collection)
  const displayName = row.path === '/' ? '/' : row.name
  const modified = row.path === '/' ? now : row.modified_at || row.updated_at
  const properties = [
    `<D:displayname>${escapeXml(displayName)}</D:displayname>`,
    collection ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>',
    collection ? '' : `<D:getcontentlength>${row.size}</D:getcontentlength>`,
    collection ? '' : `<D:getcontenttype>${escapeXml(row.mime)}</D:getcontenttype>`,
    collection ? '' : `<D:getetag>${escapeXml(entityTagOf(row))}</D:getetag>`,
    `<D:getlastmodified>${new Date(modified).toUTCString()}</D:getlastmodified>`,
    '<D:supportedlock/>',
    lockDiscoveryXml(locks, row.path, now),
  ].join('')
  return `<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop>${properties}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
}

export function xmlResponse(body: string): Response {
  return new Response(`<?xml version="1.0" encoding="utf-8"?>${body}`, {
    status: 207,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

/** A DAV error body, because a client parses this XML rather than reading the status alone. */
export function davError(status: number, inner: string): Response {
  return new Response(
    `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:">${inner}</D:error>`,
    {
      status,
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  )
}

/** The `LOCK` answer: the lock in the body, and the token header the client has to keep. */
export function lockResponse(lock: DavLock, issued: boolean): Response {
  const body = `<D:prop xmlns:D="DAV:">${lockDiscoveryXml([lock], lock.root, Date.now())}</D:prop>`
  const headers = new Headers({
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  // A refresh hands back the lock the caller already named, so it gets no new token.
  if (issued) headers.set('Lock-Token', `<${lock.token}>`)
  return new Response(`<?xml version="1.0" encoding="utf-8"?>${body}`, { status: 200, headers })
}

/** Tokens the client says it holds, from `If` and `Lock-Token`. */
export function davTokens(c: Context<AppBindings>): string[] {
  return presentedLockTokens(c.req.header('if'), c.req.header('lock-token'))
}

/**
 * The 423 a mutating method must answer with when a lock covers the path, or null to let it run.
 * Checked on both ends of a MOVE and at the destination of a COPY, which is where a lock earns it.
 */
export async function davLockBlocked(c: Context<AppBindings>, userId: string, mountId: string, path: string): Promise<Response | null> {
  const blocked = await blockingLock({
    db: c.env.DB,
    userId,
    mountId,
    path,
    tokens: davTokens(c),
    now: Date.now(),
  })
  return blocked ? davError(423, '<D:locked/>') : null
}

export function externalProperty(
  path: string,
  name: string,
  kind: 'file' | 'folder',
  size: number,
  mime: string,
  modifiedAt: number,
  locks: DavLock[],
  lockPath: string,
): string {
  const collection = kind === 'folder'
  const href = hrefOf(path, collection)
  const properties = [
    `<D:displayname>${escapeXml(name)}</D:displayname>`,
    collection ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>',
    collection ? '' : `<D:getcontentlength>${size}</D:getcontentlength>`,
    collection ? '' : `<D:getcontenttype>${escapeXml(mime || 'application/octet-stream')}</D:getcontenttype>`,
    collection ? '' : `<D:getetag>${escapeXml(`"${size}-${modifiedAt}"`)}</D:getetag>`,
    `<D:getlastmodified>${new Date(modifiedAt || Date.now()).toUTCString()}</D:getlastmodified>`,
    '<D:supportedlock/>',
    // A PROPFIND reports the virtual path, while locks are claimed inside the mount that owns them.
    lockDiscoveryXml(locks, lockPath, Date.now()),
  ].join('')
  return `<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop>${properties}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
}

export function externalMountProperty(mount: CloudDriveMountInfo, locks: DavLock[]): string {
  return externalProperty(mount.mountPath, mount.name, 'folder', 0, '', Date.now(), locks, '/')
}

export async function externalEntry(
  c: Context<AppBindings>,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<{ name: string; kind: 'file' | 'folder'; size: number; mime: string; modifiedAt: number } | null> {
  if (path === '/') return { name: mount.name, kind: 'folder', size: 0, mime: '', modifiedAt: Date.now() }
  const listing = await listExternal(c.env, c.env.DB, mount, parentPathOf(path))
  const name = filenameOf(path)
  return [...listing.folders, ...listing.files].find((entry) => entry.name === name) ?? null
}

export function mimeOf(header: string | undefined): string {
  const value = (header ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(value)
    ? value
    : 'application/octet-stream'
}

export async function childRows(
  db: D1Database,
  userId: string,
  mountId: string,
  parentId: string,
): Promise<CloudDriveFileRow[]> {
  const { results } = await db.prepare(
    `SELECT * FROM CloudDrive_files
      WHERE user_id = ? AND mount_id = ? AND parent_id = ? AND deleted_at IS NULL
        AND name_folded <> '.keep'
      ORDER BY kind DESC, name_folded, id
      LIMIT ${MAX_PROPFIND_CHILDREN}`,
  ).bind(userId, mountId, parentId).all<CloudDriveFileRow>()
  return results ?? []
}

/** Resolve the `Destination` header on the same origin to a virtual path. */
export function destinationPath(c: Context<AppBindings>): string {
  const header = c.req.header('destination')
  if (!header) throw ApiError.badRequest('Destination is required')
  let url: URL
  try {
    url = new URL(header, c.req.url)
  } catch {
    throw ApiError.badRequest('Destination is not a valid URL')
  }
  if (url.origin !== new URL(c.req.url).origin) {
    throw new ApiError(502, 'clouddrive_mount_unavailable', 'Cross-origin WebDAV moves are not supported')
  }
  const pathname = url.pathname
  if (pathname !== DAV_PREFIX && !pathname.startsWith(`${DAV_PREFIX}/`)) {
    throw ApiError.badRequest('Destination is outside the WebDAV endpoint')
  }
  return pathname === DAV_PREFIX || pathname === `${DAV_PREFIX}/`
    ? '/'
    : parseEncodedPath(pathname.slice(DAV_PREFIX.length))
}

export function overwriteRequested(c: Context<AppBindings>): boolean {
  const value = (c.req.header('overwrite') ?? 'T').trim().toUpperCase()
  if (value !== 'T' && value !== 'F') throw ApiError.badRequest('Overwrite must be T or F')
  return value === 'T'
}

export function assertTransferable(source: CloudDriveFileRow, destination: string): void {
  if (destination === source.path) return
  if (source.kind === 'folder'
    && (destination === source.path || destination.startsWith(`${source.path}/`))) {
    throw ApiError.conflict('A folder cannot be moved or copied into itself')
  }
}

export function copyStatement(
  db: D1Database,
  source: CloudDriveFileRow,
  id: string,
  parentId: string,
  name: string,
  path: string,
  now: number,
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO CloudDrive_files
       (id, user_id, mount_id, parent_id, kind, name, name_folded, name_initials, path,
        category, mime, size, etag, checksum, storage_kind, storage_key, metadata, color,
        starred_at, last_viewed_at, deleted_at, trash_batch, created_at, updated_at, uploaded_at, modified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
  ).bind(
    id, source.user_id, source.mount_id, parentId, source.kind, name, foldedName(name),
    initialsOf(name), path, source.category, source.mime, source.size, source.etag, source.checksum,
    source.storage_kind,
    // A copy shares the immutable object with its source; only the last row may delete it.
    source.storage_key, source.metadata, source.color, now, now, now, source.modified_at,
  )
}
