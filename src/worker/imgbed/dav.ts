import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { verifyPassword } from '../lib/password'
import { fromBase64, timingSafeEqual } from '../lib/encoding'
import { parseOthersSettings } from '@shared/imgbed/settings'
import { baseNameOf } from '@shared/imgbed/model'
import { insertFile, getSettingsGroup, getFile, listFiles, fileExists, getFileTags, setFileTags, renameFileRow, softDeleteFiles } from './store'
import { resolveFileChannel } from './channels'
import { getWholeFile, deleteWholeFile, moveWholeFile, copyWholeFile } from './storage'
import type { ImgbedFile } from '@shared/imgbed/model'
import type { ImgbedActor } from './auth'
import { imgbedResponseHeaders } from './file-headers'
import { requestClientIp } from '../lib/request'
import { ThrottleError, assertNotLocked, clearLoginFailures, recordLoginFailure } from '../lib/throttle'
import { assertUploadAllowed, IMGBED_SINGLE_UPLOAD_MAX_BYTES, readUploadBody } from './upload-guard'
import { imgbedMetric } from './metrics'
import { isIpBlocked } from './tokens'
import {
  activeLocks, createLock, lockCovers, parseLockDepth, parseLockOwner,
  parseLockScope, parseLockTimeoutSeconds, presentedLockTokens, refreshLock, releaseLock,
  sweepExpiredLocks, type DavLock,
} from './dav-locks'
import {
  deleteDavProperties, escapeXml, getDavProperties, getDavPropertiesForPaths, moveDavProperties,
  parsePropertyUpdate, saveDavProperties, type DavProperty,
} from './dav-properties'
import {
  deleteDavDirectories, deleteDavLocksUnder, deleteDavPropertiesUnder, ensureDavDirectories,
  getDavDirectory, listDavChildDirectories, listDavDirectoriesUnder, moveDavDirectories, pathWithin,
} from './dav-store'

export const imgbedDavRoutes = new Hono<AppBindings>()
const DAV_LIST_LIMIT = 2000
const DAV_XML_MAX_BYTES = 64 * 1024

function xmlResponse(body: string, status = 207): Response {
  return new Response(`<?xml version="1.0" encoding="utf-8"?>${body}`, {
    status,
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

function davError(status: number, inner: string): Response {
  return xmlResponse(`<D:error xmlns:D="DAV:">${inner}</D:error>`, status)
}

function davHref(path: string, collection = false): string {
  const encoded = path.split('/').map((segment) => encodeURIComponent(segment)).join('/')
  const href = `/imgbed/dav/${encoded}`
  return collection && href && !href.endsWith('/') ? `${href}/` : href
}

function lockDiscoveryXml(locks: DavLock[], path: string, now: number): string {
  const held = locks.filter((lock) => lockCovers(lock, path))
  if (!held.length) return '<D:lockdiscovery/>'
  return `<D:lockdiscovery>${held.map((lock) => [
    '<D:activelock>',
    '<D:locktype><D:write/></D:locktype>',
    `<D:lockscope><D:${lock.scope}/></D:lockscope>`,
    `<D:depth>${lock.depth}</D:depth>`,
    lock.owner ? `<D:owner>${escapeXml(lock.owner)}</D:owner>` : '',
    `<D:timeout>Second-${Math.max(0, Math.round((lock.expiresAt - now) / 1000))}</D:timeout>`,
    `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>`,
    `<D:lockroot><D:href>${escapeXml(davHref(lock.root))}</D:href></D:lockroot>`,
    '</D:activelock>',
  ].join('')).join('')}</D:lockdiscovery>`
}

function propertyXml(property: DavProperty): string {
  const prefix = property.name.includes(':') ? property.name.split(':')[0] : ''
  const xmlns = property.xmlns ? ` xmlns${prefix ? `:${prefix}` : ''}="${escapeXml(property.xmlns)}"` : ''
  return `<${property.name}${xmlns}>${escapeXml(property.value)}</${property.name}>`
}

function resourcePropertyXml(input: {
  path: string
  collection: boolean
  displayName: string
  size?: number
  fileType?: string
  modifiedAt: number
  locks: DavLock[]
  properties: Record<string, DavProperty>
  now: number
}): string {
  const properties = [
    `<D:displayname>${escapeXml(input.displayName)}</D:displayname>`,
    input.collection ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>',
    input.collection ? '' : `<D:getcontentlength>${input.size ?? 0}</D:getcontentlength>`,
    input.collection ? '' : `<D:getcontenttype>${escapeXml(input.fileType ?? 'application/octet-stream')}</D:getcontenttype>`,
    `<D:getlastmodified>${new Date(input.modifiedAt).toUTCString()}</D:getlastmodified>`,
    '<D:supportedlock/>',
    lockDiscoveryXml(input.locks, input.path, input.now),
    ...Object.values(input.properties).map(propertyXml),
  ].join('')
  return `<D:response><D:href>${escapeXml(davHref(input.path, input.collection))}</D:href><D:propstat><D:prop>${properties}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
}

function davTokens(c: Context<AppBindings>): string[] {
  return presentedLockTokens(c.req.header('if'), c.req.header('lock-token'))
}

async function davLockBlocked(c: Context<AppBindings>, path: string, descendants = false): Promise<Response | null> {
  const tokens = davTokens(c)
  const now = Date.now()
  const locks = await activeLocks(c.env.DB, now)
  const blocked = locks.find((lock) => !tokens.includes(lock.token)
    && (lockCovers(lock, path) || (descendants && pathWithin(lock.root, path))))
  return blocked ? davError(423, '<D:locked/>') : null
}

async function directDavDirectories(db: D1Database, dir: string, implicit: readonly string[]): Promise<string[]> {
  const merged = new Set([...implicit.map((path) => path.replace(/\/+$/, '')), ...await listDavChildDirectories(db, dir)])
  return [...merged].sort((left, right) => left.localeCompare(right))
}

async function davDestination(c: Context<AppBindings>): Promise<string | null> {
  const destination = c.req.header('destination')
  if (!destination) return null
  let url: URL
  try { url = new URL(destination) } catch { return null }
  if (url.host !== new URL(c.req.url).host || !/^\/imgbed\/dav(?:\/|$)/.test(url.pathname)) return null
  let raw: string
  try { raw = decodeURIComponent(url.pathname.replace(/^\/imgbed\/dav\/?/, '')) } catch { return null }
  const path = raw.replace(/\/+$/, '')
  if (!path || path.includes('..') || path.includes('\\') || /[\u0000-\u001f]/.test(path)) return null
  return path
}

async function davPathExists(db: D1Database, path: string): Promise<boolean> {
  if (!path || await getDavDirectory(db, path)) return true
  if (await fileExists(db, path)) return true
  const files = await listFiles(db, { dir: path, count: 1, recursive: true })
  return files.totalCount > 0 || (await listDavChildDirectories(db, path)).length > 0
}

async function readDavXml(c: Context<AppBindings>): Promise<string> {
  const bytes = await readUploadBody(c.req.raw, DAV_XML_MAX_BYTES)
  return new TextDecoder().decode(bytes)
}

function multiStatus(items: { href: string; status: number; message?: string }[]): string {
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${items.map((item) => `<D:response><D:href>${escapeXml(item.href)}</D:href><D:status>HTTP/1.1 ${item.status}${item.message ? ` ${escapeXml(item.message)}` : ''}</D:status></D:response>`).join('')}</D:multistatus>`
}

async function davSettings(c: { env: AppBindings['Bindings']; req: { header: (name: string) => string | undefined; raw: Request } }) {
  const others = parseOthersSettings(await getSettingsGroup(c.env.DB, 'others'))
  if (!others.webDAV.enabled) throw new ApiError(503, 'internal', 'WebDAV is disabled')
  if (!others.webDAV.username || !others.webDAV.passwordHash) throw new ApiError(503, 'internal', 'WebDAV credentials are not configured')
  const ip = requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)
  if (await isIpBlocked(c.env.DB, ip)) return { settings: others, response: new Response('Your IP is blocked', { status: 403 }) }
  const key = `imgbed-dav:${ip}`
  try { await assertNotLocked(c.env.DB, [{ key, freeFails: 5 }]) }
  catch (error) {
    if (error instanceof ThrottleError) return { settings: others, response: new Response('Too many attempts', { status: 429, headers: { 'Retry-After': String(error.retryAfterSec) } }) }
    throw error
  }
  const authorization = c.req.header('authorization') ?? ''
  const match = /^Basic\s+(.+)$/i.exec(authorization)
  if (!match) {
    return { settings: others, response: new Response('Authorization required', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Image bed"' } }) }
  }
  let decoded = ''
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(fromBase64(match[1]!))
  } catch { return { settings: others, response: new Response('Malformed authorization', { status: 400 }) } }
  const separator = decoded.indexOf(':')
  const username = separator < 0 ? decoded : decoded.slice(0, separator)
  const password = separator < 0 ? '' : decoded.slice(separator + 1)
  const passwordValid = await verifyPassword(password, others.webDAV.passwordHash)
  if (!passwordValid || !timingSafeEqual(username, others.webDAV.username)) {
    await recordLoginFailure(c.env.DB, [{ key, freeFails: 5 }]).catch((error) => console.warn('[inkstone] image-bed WebDAV throttle write failed:', (error as Error).message))
    return { settings: others, response: new Response('Invalid credentials', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Image bed"' } }) }
  }
  await clearLoginFailures(c.env.DB, [{ key }]).catch((error) => console.warn('[inkstone] image-bed WebDAV throttle clear failed:', (error as Error).message))
  return { settings: others, response: null }
}

function davPath(c: { req: { path: string } }): string {
  const raw = c.req.path.replace(/^\/imgbed\/dav\/?/, '')
  let path: string
  try { path = decodeURIComponent(raw) } catch { throw new ApiError(400, 'bad_request', 'Invalid WebDAV path') }
  if (path.includes('..') || path.includes('\\') || /[\u0000-\u001f]/.test(path)) throw new ApiError(400, 'bad_request', 'Invalid WebDAV path')
  return path
}

async function ownerId(c: { env: AppBindings['Bindings'] }): Promise<string> {
  const row = await c.env.DB.prepare("SELECT id FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1").first<{ id: string }>()
  if (!row?.id) throw new ApiError(503, 'internal', 'No account can own WebDAV uploads')
  return row.id
}

async function channelFor(env: AppBindings['Bindings'], db: D1Database, file: ImgbedFile) {
  return resolveFileChannel(env, db, file)
}

imgbedDavRoutes.on(['OPTIONS'], '*', () => new Response(null, {
  status: 200,
  headers: { Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MOVE, COPY, MKCOL, LOCK, UNLOCK', DAV: '1, 2', 'MS-Author-Via': 'DAV' },
}))

imgbedDavRoutes.on(['GET', 'HEAD'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c)
  if (!path || path.endsWith('/')) {
    const dir = path.replace(/\/+$/, '')
    if (dir && !await getDavDirectory(c.env.DB, dir)) {
      const existing = await listFiles(c.env.DB, { dir, count: 1, recursive: true })
      if (!existing.totalCount && !(await listDavChildDirectories(c.env.DB, dir)).length) return new Response('Not Found', { status: 404 })
    }
    const result = await listFiles(c.env.DB, { dir, count: DAV_LIST_LIMIT, recursive: false })
    if (result.totalCount > DAV_LIST_LIMIT) return new Response('Directory has too many files for the built-in browser', { status: 507 })
    const directories = await directDavDirectories(c.env.DB, dir, result.directories)
    const rows = [
      `<li><strong>${dir ? '<a href="../">../</a>' : ''}</strong></li>`,
      ...directories.map((entry) => `<li><a href="${escapeXml(entry.slice(dir ? dir.length + 1 : 0))}/">${escapeXml(entry.split('/').filter(Boolean).pop() ?? entry)}/</a></li>`),
      ...result.files.map((file) => `<li><a href="${escapeXml(file.id.slice(dir ? dir.length + 1 : 0))}">${escapeXml(baseNameOf(file.id))}</a> - ${file.sizeBytes} B</li>`),
    ]
    return new Response(`<!doctype html><html><body><h1>${escapeXml(`/${dir}`)}</h1><ul>${rows.join('')}</ul></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  const file = await getFile(c.env.DB, path)
  if (!file) return new Response('Not Found', { status: 404 })
  const channel = await channelFor(c.env, c.env.DB, file)
  if (!channel) return new Response('Channel is not configured', { status: 503 })
  const response = await getWholeFile(c.env, channel, file, c.req.header('range') ?? null)
  if (!response) return new Response('Not Found', { status: 404 })
  const headers = imgbedResponseHeaders(file, { admin: true, download: false, cacheControl: 'private, no-store' })
  const contentLength = response.headers.get('content-length')
  if (contentLength) headers.set('Content-Length', contentLength)
  return new Response(c.req.method === 'HEAD' ? null : response.body, { status: response.status, headers })
})

imgbedDavRoutes.put('*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c)
  if (!path || path.endsWith('/')) return new Response('Invalid file name', { status: 400 })
  const locked = await davLockBlocked(c, path)
  if (locked) return locked
  await assertUploadAllowed(c.env, c.req.raw)
  const bytes = await readUploadBody(c.req.raw, IMGBED_SINGLE_UPLOAD_MAX_BYTES)
  const existing = await getFile(c.env.DB, path)
  const fileName = baseNameOf(path)
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1).replace(/\/$/, '') : ''
  const fileType = fileName.includes('.') ? '' : 'application/octet-stream'
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: fileType || 'application/octet-stream' }), fileName)
  const { uploadSingle } = await import('./upload-service')
  const actor: ImgbedActor = {
    kind: 'session', userId: await ownerId(c), role: 'owner',
    scopes: ['list', 'upload', 'delete', 'manage'], actorKey: 'dav',
  }
  // The new object is written and the row is switched to it before the old object goes: an upload that
  // fails leaves the previous file whole, which is what an overwrite must promise a client that is
  // replacing the only copy it has.
  await uploadSingle(c.env, c.env.DB, actor, c.req.raw, form, {
    uploadChannel: auth.settings.webDAV.uploadChannel || undefined,
    channelName: auth.settings.webDAV.channelName || undefined,
    uploadFolder: folder,
    uploadNameType: 'origin',
  }, { replaceId: path, skipUploadGuard: true })
  await ensureDavDirectories(c.env.DB, folder)
  if (existing) {
    const previousChannel = await channelFor(c.env, c.env.DB, existing)
    if (previousChannel) await deleteWholeFile(c.env, previousChannel, existing).catch((error) => {
      imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-overwrite-cleanup', error: (error as Error).message })
    })
  }
  return new Response(null, { status: 201 })
})

async function deleteDavResource(c: Context<AppBindings>, path: string): Promise<Response> {
  const exact = await getFile(c.env.DB, path)
  const files = exact
    ? [exact]
    : (await listFiles(c.env.DB, { dir: path, count: -1, recursive: true })).files
  const directories = await listDavDirectoriesUnder(c.env.DB, path)
  if (!exact && !files.length && !directories.length) return new Response('Not Found', { status: 404 })
  await softDeleteFiles(c.env.DB, files.map((file) => file.id))
  await deleteDavDirectories(c.env.DB, path)
  await deleteDavPropertiesUnder(c.env.DB, path)
  await deleteDavLocksUnder(c.env.DB, path)
  return new Response(null, { status: 204 })
}

imgbedDavRoutes.delete('*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c).replace(/\/+$/, '')
  if (!path) return new Response('Invalid path', { status: 400 })
  const locked = await davLockBlocked(c, path, true)
  if (locked) return locked
  return deleteDavResource(c, path)
})

imgbedDavRoutes.on(['PROPFIND'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c).replace(/\/+$/, '')
  const depth = (c.req.header('depth') ?? '1').trim().toLowerCase()
  if (depth === 'infinity') return new Response('Depth infinity is not supported', { status: 403 })
  if (depth !== '0' && depth !== '1') return new Response('Depth must be 0 or 1', { status: 400 })
  const now = Date.now()
  const locks = await activeLocks(c.env.DB, now)
  const exactFile = await getFile(c.env.DB, path)
  if (exactFile) {
    const properties = await getDavProperties(c.env.DB, path)
    return xmlResponse(`<D:multistatus xmlns:D="DAV:">${resourcePropertyXml({
      path, collection: false, displayName: baseNameOf(path), size: exactFile.sizeBytes,
      fileType: exactFile.fileType, modifiedAt: exactFile.updatedAt, locks, properties, now,
    })}</D:multistatus>`)
  }
  const directory = await getDavDirectory(c.env.DB, path)
  const result = await listFiles(c.env.DB, { dir: path, count: DAV_LIST_LIMIT, recursive: false })
  const explicitChildren = await listDavChildDirectories(c.env.DB, path)
  const lockNull = locks.some((lock) => lock.root === path)
  if (path && !directory && !result.totalCount && !explicitChildren.length && !lockNull) return new Response('Not Found', { status: 404 })
  if (result.totalCount > DAV_LIST_LIMIT || explicitChildren.length > DAV_LIST_LIMIT) return new Response('Directory has too many files for PROPFIND', { status: 507 })
  const directories = depth === '1' ? await directDavDirectories(c.env.DB, path, result.directories) : []
  const files = depth === '1' ? result.files : []
  const paths = [path, ...directories, ...files.map((file) => file.id)]
  const propertyMap = await getDavPropertiesForPaths(c.env.DB, paths)
  const responses = [resourcePropertyXml({
    path, collection: true, displayName: path.split('/').pop() || '/',
    modifiedAt: directory?.updated_at ?? now, locks, properties: propertyMap.get(path) ?? {}, now,
  })]
  for (const entry of directories) {
    responses.push(resourcePropertyXml({
      path: entry, collection: true, displayName: entry.split('/').pop() ?? entry,
      modifiedAt: now, locks, properties: propertyMap.get(entry) ?? {}, now,
    }))
  }
  for (const file of files) {
    responses.push(resourcePropertyXml({
      path: file.id, collection: false, displayName: baseNameOf(file.id), size: file.sizeBytes,
      fileType: file.fileType, modifiedAt: file.updatedAt, locks, properties: propertyMap.get(file.id) ?? {}, now,
    }))
  }
  return xmlResponse(`<D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`)
})

async function copyDavFile(c: Context<AppBindings>, source: ImgbedFile, target: string, overwrite: boolean): Promise<Response | { overwritten: boolean }> {
  const targetFile = await getFile(c.env.DB, target)
  const targetExists = await davPathExists(c.env.DB, target)
  if (!overwrite && targetExists) return new Response('Target exists', { status: 412 })
  if (!targetFile && targetExists) {
    const removed = await deleteDavResource(c, target)
    if (removed.status !== 204) return removed
  }
  const now = Date.now()
  const uploaderId = await ownerId(c)
  let objectKey = ''
  const commit = async (key: string): Promise<void> => {
    objectKey = key
    await insertFile(c.env.DB, {
      id: target, objectKey, fileName: baseNameOf(target), fileType: source.fileType, sizeBytes: source.sizeBytes,
      width: source.width, height: source.height, uploadIp: requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS), uploadAddress: null,
      listType: source.listType, label: source.label, source: source.source, externalLink: source.externalLink,
      channel: source.channel, channelName: source.channelName, channelId: source.channelId,
      isChunked: false, parts: null, uploaderId, createdAt: now,
    })
  }
  if (source.source === 'external') await commit('')
  else {
    const channel = await channelFor(c.env, c.env.DB, source)
    if (!channel) return new Response('Channel is not configured', { status: 503 })
    await copyWholeFile(c.env, channel, source, target, commit, { overwrite })
  }
  await ensureDavDirectories(c.env.DB, target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : '')
  await setFileTags(c.env.DB, target, await getFileTags(c.env.DB, source.id))
  await saveDavProperties(c.env.DB, target, await getDavProperties(c.env.DB, source.id))
  if (targetFile) {
    const previousChannel = await channelFor(c.env, c.env.DB, targetFile)
    if (previousChannel && targetFile.objectKey !== objectKey) await deleteWholeFile(c.env, previousChannel, targetFile).catch((error) => {
      imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-copy-cleanup', error: (error as Error).message })
    })
  }
  return { overwritten: Boolean(targetFile) }
}

imgbedDavRoutes.on(['MOVE'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const source = davPath(c).replace(/\/+$/, '')
  if (!source) return new Response('Invalid source', { status: 400 })
  if (!c.req.header('destination')) return new Response('Destination is required', { status: 400 })
  const target = await davDestination(c)
  if (!target) {
    let crossHost = false
    try { crossHost = new URL(c.req.header('destination')!).host !== new URL(c.req.url).host } catch { crossHost = false }
    return new Response(crossHost ? 'Cross-host moves are not allowed' : 'Invalid destination', { status: crossHost ? 502 : 400 })
  }
  if (source === target || pathWithin(target, source)) return new Response('Invalid destination', { status: 403 })
  const overwrite = c.req.header('overwrite')?.toUpperCase() !== 'F'
  const sourceLocked = await davLockBlocked(c, source, true)
  if (sourceLocked) return sourceLocked
  const targetLocked = await davLockBlocked(c, target, true)
  if (targetLocked) return targetLocked
  const targetExists = await davPathExists(c.env.DB, target)
  if (!overwrite && targetExists) return new Response('Target exists', { status: 412 })
  const file = await getFile(c.env.DB, source)
  if (file) {
    const targetFile = await getFile(c.env.DB, target)
    const targetCollection = !targetFile && targetExists
    if (targetCollection) {
      const removed = await deleteDavResource(c, target)
      if (removed.status !== 204) return removed
    }
    try {
      await deleteDavProperties(c.env.DB, target)
      if (file.source === 'external') await renameFileRow(c.env.DB, source, target, '')
      else {
        const channel = await channelFor(c.env, c.env.DB, file)
        if (!channel) return new Response('Channel is not configured', { status: 503 })
        await moveWholeFile(c.env, channel, file, target, file.fileType, (objectKey) => renameFileRow(c.env.DB, source, target, objectKey), { overwrite })
      }
      await moveDavProperties(c.env.DB, source, target)
      await ensureDavDirectories(c.env.DB, target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : '')
      if (targetFile) {
        const previousChannel = await channelFor(c.env, c.env.DB, targetFile)
        if (previousChannel && targetFile.objectKey !== file.objectKey && file.source !== 'webdav') {
          await deleteWholeFile(c.env, previousChannel, targetFile).catch((error) => {
            imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-move-cleanup', error: (error as Error).message })
          })
        }
      }
      return new Response(null, { status: targetExists ? 204 : 201 })
    } catch (error) {
      return new Response(error instanceof Error ? error.message : 'move_failed', { status: 502 })
    }
  }
  const files = (await listFiles(c.env.DB, { dir: source, count: -1, recursive: true })).files
  const directories = await listDavDirectoriesUnder(c.env.DB, source)
  if (!files.length && !directories.length) return new Response('Not Found', { status: 404 })
  if (targetExists) {
    const removed = await deleteDavResource(c, target)
    if (removed.status !== 204) return removed
  }
  const results: { href: string; status: number; message?: string }[] = []
  for (const item of files) {
    const relative = item.id.slice(source.length + 1)
    const newId = `${target}/${relative}`
    try {
      if (item.source === 'external') await renameFileRow(c.env.DB, item.id, newId, '')
      else {
        const channel = await channelFor(c.env, c.env.DB, item)
        if (!channel) throw new Error('channel_not_configured')
        await moveWholeFile(c.env, channel, item, newId, item.fileType, (objectKey) => renameFileRow(c.env.DB, item.id, newId, objectKey), { overwrite })
      }
      await moveDavProperties(c.env.DB, item.id, newId)
    } catch (error) {
      results.push({ href: davHref(item.id), status: 500, message: error instanceof Error ? error.message : 'move_failed' })
    }
  }
  if (!results.length) {
    for (const directory of [...new Set([source, ...directories])]) {
      const suffix = directory === source ? '' : directory.slice(source.length)
      await moveDavProperties(c.env.DB, directory, `${target}${suffix}`)
    }
    await moveDavDirectories(c.env.DB, source, target)
    await ensureDavDirectories(c.env.DB, target)
  }
  if (!results.length) return new Response(null, { status: targetExists ? 204 : 201 })
  return xmlResponse(multiStatus(results))
})

imgbedDavRoutes.on(['MKCOL'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c).replace(/\/+$/, '')
  if (!path) return new Response('Invalid path', { status: 400 })
  if (c.req.raw.body != null) return new Response('MKCOL request bodies are not supported', { status: 415 })
  if (await davPathExists(c.env.DB, path)) return new Response('Resource already exists', { status: 405 })
  const locked = await davLockBlocked(c, path)
  if (locked) return locked
  await ensureDavDirectories(c.env.DB, path)
  return new Response(null, { status: 201 })
})

imgbedDavRoutes.on(['LOCK'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c).replace(/\/+$/, '')
  const xml = await readDavXml(c)
  const seconds = parseLockTimeoutSeconds(c.req.header('timeout'))
  await sweepExpiredLocks(c.env.DB)
  let lock: DavLock | null
  let issued = false
  if (/<(?:[A-Za-z0-9_-]+:)?lockinfo\b/i.test(xml)) {
    const outcome = await createLock({
      db: c.env.DB, root: path, scope: parseLockScope(xml), depth: parseLockDepth(c.req.header('depth')),
      owner: parseLockOwner(xml), seconds, tokens: davTokens(c),
    })
    if ('conflict' in outcome) return davError(423, '<D:locked/>')
    if ('limit' in outcome) return new Response('Too many locks', { status: 507 })
    lock = outcome.lock
    issued = true
  } else {
    const token = davTokens(c)[0]
    if (!token) return new Response('Lock-Token is required', { status: 400 })
    lock = await refreshLock({ db: c.env.DB, root: path, token, seconds })
    if (!lock) return new Response('Lock not found', { status: 409 })
  }
  const headers = new Headers({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' })
  if (issued) headers.set('Lock-Token', `<${lock.token}>`)
  return new Response(
    `<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:">${lockDiscoveryXml([lock], lock.root, Date.now())}</D:prop>`,
    { status: 200, headers },
  )
})

imgbedDavRoutes.on(['UNLOCK'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c).replace(/\/+$/, '')
  const token = c.req.header('lock-token')?.trim()
  if (!token) return new Response('Lock-Token is required', { status: 400 })
  const normalized = token.startsWith('<') && token.endsWith('>') ? token.slice(1, -1) : token
  if (!await releaseLock(c.env.DB, path, normalized)) return new Response('Lock not found', { status: 409 })
  return new Response(null, { status: 204 })
})

imgbedDavRoutes.on(['PROPPATCH'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const path = davPath(c).replace(/\/+$/, '')
  if (!await davPathExists(c.env.DB, path)) return new Response('Not Found', { status: 404 })
  const locked = await davLockBlocked(c, path)
  if (locked) return locked
  let update: ReturnType<typeof parsePropertyUpdate>
  try { update = parsePropertyUpdate(await readDavXml(c)) }
  catch (error) { return new Response(error instanceof Error ? error.message : 'Invalid property XML', { status: 400 }) }
  if (!update.set.length && !update.remove.length && !update.rejected.length) return new Response('No supported properties', { status: 400 })
  const properties = await getDavProperties(c.env.DB, path)
  for (const property of update.remove) delete properties[property.name]
  for (const property of update.set) properties[property.name] = property
  if (update.set.length || update.remove.length) await saveDavProperties(c.env.DB, path, properties)
  const changed = [...update.set, ...update.remove.filter((property) => !properties[property.name])]
  const collection = !await getFile(c.env.DB, path)
  const href = escapeXml(davHref(path, collection))
  const responses = [
    ...changed.map((property) => `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${propertyXml(property)}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`),
    ...update.rejected.map((name) => `<D:response><D:href>${escapeXml(davHref(path))}</D:href><D:propstat><D:prop><${name}/></D:prop><D:status>HTTP/1.1 403 Forbidden</D:status></D:propstat></D:response>`),
  ]
  return xmlResponse(`<D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`)
})

imgbedDavRoutes.on(['COPY'], '*', async (c) => {
  const auth = await davSettings(c)
  if (auth.response) return auth.response
  const source = davPath(c).replace(/\/+$/, '')
  if (!source) return new Response('Invalid source', { status: 400 })
  if (!c.req.header('destination')) return new Response('Destination is required', { status: 400 })
  const target = await davDestination(c)
  if (!target) return new Response('Invalid destination', { status: 400 })
  if (source === target || pathWithin(target, source)) return new Response('Invalid destination', { status: 403 })
  const overwrite = c.req.header('overwrite')?.toUpperCase() !== 'F'
  const depth = (c.req.header('depth') ?? 'infinity').toLowerCase()
  if (depth !== '0' && depth !== 'infinity') return new Response('Depth must be 0 or infinity', { status: 400 })
  const targetLocked = await davLockBlocked(c, target, true)
  if (targetLocked) return targetLocked
  const sourceFile = await getFile(c.env.DB, source)
  if (sourceFile) {
    try {
      const result = await copyDavFile(c, sourceFile, target, overwrite)
      if (result instanceof Response) return result
      return new Response(null, { status: result.overwritten ? 204 : 201 })
    } catch (error) {
      return new Response(error instanceof Error ? error.message : 'copy_failed', { status: 502 })
    }
  }
  const files = (await listFiles(c.env.DB, { dir: source, count: -1, recursive: true })).files
  const directories = await listDavDirectoriesUnder(c.env.DB, source)
  if (!files.length && !directories.length) return new Response('Not Found', { status: 404 })
  const targetExists = await davPathExists(c.env.DB, target)
  if (!overwrite && targetExists) return new Response('Target exists', { status: 412 })
  const plannedFiles = depth === '0' ? [] : files.map((file) => `${target}/${file.id.slice(source.length + 1)}`)
  for (const path of plannedFiles) {
    const locked = await davLockBlocked(c, path)
    if (locked) return locked
  }
  if (targetExists) {
    const removed = await deleteDavResource(c, target)
    if (removed.status !== 204) return removed
  }
  const copiedDirectories = depth === '0'
    ? [target]
    : [target, ...directories.map((path) => `${target}${path === source ? '' : path.slice(source.length)}`)]
  for (const directory of copiedDirectories) await ensureDavDirectories(c.env.DB, directory)
  const sourceDirectories = depth === '0' ? [source] : [...new Set([source, ...directories])]
  for (const sourceDirectory of sourceDirectories) {
    const targetDirectory = sourceDirectory === source ? target : `${target}${sourceDirectory.slice(source.length)}`
    await saveDavProperties(c.env.DB, targetDirectory, await getDavProperties(c.env.DB, sourceDirectory))
  }
  const results: { href: string; status: number; message?: string }[] = []
  for (const file of files) {
    if (depth === '0') break
    const destination = `${target}/${file.id.slice(source.length + 1)}`
    try {
      const result = await copyDavFile(c, file, destination, true)
      if (result instanceof Response) throw new Error(`copy_failed_${result.status}`)
    } catch (error) {
      results.push({ href: davHref(file.id), status: 500, message: error instanceof Error ? error.message : 'copy_failed' })
    }
  }
  if (!results.length) return new Response(null, { status: targetExists ? 204 : 201 })
  return xmlResponse(multiStatus(results))
})
