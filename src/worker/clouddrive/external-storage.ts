/** External drive storage reads and low-level S3 and WebDAV access. */
import { AwsClient } from 'aws4fetch'
import { categoryFor, extensionOf, type CloudDriveEntry } from '@shared/clouddrive/model'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { decryptCloudDriveCredentials } from '../lib/crypto'
import { checkTarget } from '../lib/outbound'
import type { CloudDriveMountInfo } from './lib'
import { s3RequestUrl } from './storage-urls'
import { createStorageDriver } from './drivers/factory'
import { rethrowDriver } from './drivers/errors'
import { listDiscord, listGithub, listGoogleDrive, listHuggingFace, listOneDrive, readDiscord, readGithub, readGoogleDrive, readHuggingFace, readOneDrive } from './external-providers'
import { MAX_DRIVER_ENTRIES, S3_LIST_PAGES, discard, driverMountContext, externalAwsFetch, externalEntryId, externalFetch, readExternalText } from './external-support'
import type { DriverEntry, DriverList, StorageRow } from './external-support'
export async function listStorage(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  storage: StorageRow,
  path: string,
): Promise<DriverList> {
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      const result = await driver.list(path)
      return { entries: result.entries, truncated: result.truncated }
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type === 's3') return await listS3(env, storage, mount, path)
  if (storage.type === 'webdav') return await listWebdav(env, storage, mount, path)
  // The remaining drivers hand back a whole listing in one answer, so they cannot be truncated.
  if (storage.type === 'github') return { entries: await listGithub(env, storage, path), truncated: false }
  if (storage.type === 'huggingface') return { entries: await listHuggingFace(env, storage, path), truncated: false }
  if (storage.type === 'discord') return { entries: await listDiscord(env, storage), truncated: false }
  if (storage.type === 'onedrive') return { entries: await listOneDrive(env, db, storage, path), truncated: false }
  if (storage.type === 'googledrive') return { entries: await listGoogleDrive(env, db, storage, path), truncated: false }
  if (storage.type === 'telegram') {
    throw new ApiError(502, 'clouddrive_mount_unavailable', 'Telegram bots cannot list chat history; this mount is connection-only')
  }
  throw new ApiError(502, 'clouddrive_mount_unavailable', 'This storage type is not supported yet')
}

export async function readStorage(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  storage: StorageRow,
  path: string,
  range: string | null,
  ref: string | null,
): Promise<Response | null> {
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      return await driver.read(path, range)
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type === 's3') return await readS3(env, storage, mount, path, range)
  if (storage.type === 'webdav') return await readWebdav(env, storage, mount, path, range)
  if (storage.type === 'github') return await readGithub(env, storage, path, range)
  if (storage.type === 'huggingface') return await readHuggingFace(env, storage, path, range)
  if (storage.type === 'discord') return await readDiscord(env, storage, path, ref, range)
  if (storage.type === 'onedrive') return await readOneDrive(env, db, storage, path, ref, range)
  if (storage.type === 'googledrive') return await readGoogleDrive(env, db, storage, path, ref, range)
  throw new ApiError(502, 'clouddrive_mount_unavailable', 'This storage type is not supported yet')
}

export function toEntry(mount: CloudDriveMountInfo, parent: string, entry: DriverEntry): CloudDriveEntry {
  const path = parent === '/' ? `/${entry.name}` : `${parent}/${entry.name}`
  return {
    id: externalEntryId(mount.id, path, entry.ref),
    kind: entry.kind,
    name: entry.name,
    path,
    mountId: mount.id,
    mountName: mount.name,
    category: entry.kind === 'folder' ? 'other' : categoryFor(entry.name),
    mime: entry.kind === 'folder' ? 'application/octet-stream' : mimeFor(entry.name),
    size: entry.size,
    uploadedAt: entry.modifiedAt,
    modifiedAt: entry.modifiedAt,
    starredAt: null,
    readOnly: mount.readOnly,
    hasThumbnail: false,
    storage: mount.storageType,
    storageKind: 'external',
    color: null,
    tags: [],
  }
}

export function mimeFor(name: string): string {
  const extension = extensionOf(name)
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'tiff', 'svg'].includes(extension)) return `image/${extension === 'jpg' ? 'jpeg' : extension}`
  if (['mp4', 'webm', 'mov'].includes(extension)) return `video/${extension}`
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(extension)) return `audio/${extension}`
  if (extension === 'pdf') return 'application/pdf'
  if (['txt', 'md', 'json', 'js', 'ts', 'css', 'html', 'xml', 'yaml', 'yml'].includes(extension)) return 'text/plain'
  return 'application/octet-stream'
}

export async function storageFor(db: D1Database, mountId: string, storageId: string): Promise<StorageRow | null> {
  return await db.prepare(
    `SELECT s.id, s.user_id, s.type, s.config, s.credentials, s.updated_at
       FROM CloudDrive_storages s
       JOIN CloudDrive_mounts m ON m.user_id = s.user_id AND m.storage_id = s.id
      WHERE s.id = ?1 AND m.id = ?2 LIMIT 1`,
  ).bind(storageId, mountId).first<StorageRow>()
}

export async function credentialsOf(env: Env, storage: StorageRow): Promise<Record<string, string>> {
  const stored = await decryptCloudDriveCredentials(env, storage.id, storage.credentials).catch(() => null)
  if (!stored && storage.credentials) {
    throw new ApiError(502, 'clouddrive_mount_unavailable', 'The stored storage credentials could not be read')
  }
  return Object.fromEntries(Object.entries(stored ?? {}).map(([key, value]) => [key, String(value)]))
}

export function configOf(storage: StorageRow): Record<string, unknown> {
  try {
    const parsed = JSON.parse(storage.config) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function joinPath(root: string, path: string): string {
  const base = root.replace(/^\/+|\/+$/g, '')
  const tail = path.replace(/^\/+|\/+$/g, '')
  return [base, tail].filter(Boolean).join('/')
}

export const XML_PREFIX = '(?:[A-Za-z_][\\w.-]*:)?'

export const XML_RESPONSE = new RegExp(`<${XML_PREFIX}response\\b[^>]*>([\\s\\S]*?)</${XML_PREFIX}response>`, 'gi')

export const XML_HREF = new RegExp(`<${XML_PREFIX}href\\b[^>]*>([\\s\\S]*?)</${XML_PREFIX}href>`, 'i')

export const XML_COLLECTION = new RegExp(`<${XML_PREFIX}collection\\b[^>]*\\/?>`, 'i')

export const XML_LENGTH = new RegExp(`<${XML_PREFIX}getcontentlength\\b[^>]*>(\\d+)</${XML_PREFIX}getcontentlength>`, 'i')

export const XML_MODIFIED = new RegExp(`<${XML_PREFIX}getlastmodified\\b[^>]*>([^<]+)</${XML_PREFIX}getlastmodified>`, 'i')

export function xmlText(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10)
    return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
  })
}

export interface WebdavChild {
  name: string
}

export function webdavChild(href: string, requestUrl: string): WebdavChild | null {
  if (!href) return null
  let url: URL
  let request: URL
  try {
    request = new URL(requestUrl)
    url = new URL(xmlText(href).trim(), request)
  } catch {
    return null
  }
  const requestPath = request.pathname.endsWith('/') ? request.pathname : `${request.pathname}/`
  const path = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
  if (path === requestPath || !path.startsWith(requestPath)) return null
  const rest = path.slice(requestPath.length).replace(/\/$/, '')
  if (!rest || rest.includes('/')) return null
  const raw = rest
  if (!raw) return null
  let name = raw
  try {
    name = decodeURIComponent(raw)
  } catch {
    name = raw
  }
  return { name }
}

export async function listS3(env: Env, storage: StorageRow, _mount: CloudDriveMountInfo, path: string): Promise<DriverList> {
  const config = configOf(storage)
  const credentials = await credentialsOf(env, storage)
  const endpointRaw = String(config.endpoint ?? '')
  if (!endpointRaw) throw new ApiError(502, 'clouddrive_mount_unavailable', 'S3 endpoint is missing')
  const target = checkTarget(endpointRaw)
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const aws = new AwsClient({ accessKeyId: credentials.accessKeyId ?? '', secretAccessKey: credentials.secretAccessKey ?? '', region: String(config.region ?? 'auto'), service: 's3', retries: 1 })
  const root = String(config.rootPath ?? '')
  const prefix = joinPath(root, path)
  const requestUrl = s3RequestUrl(target.url, config, null)
  requestUrl.searchParams.set('list-type', '2')
  requestUrl.searchParams.set('delimiter', '/')
  requestUrl.searchParams.set('max-keys', '1000')
  if (prefix) requestUrl.searchParams.set('prefix', `${prefix}/`)

  // `list-type=2` answers one page at a time. Reading only the first page made a bucket with more
  // than a thousand names look like it had lost files, so the token is followed until the listing is
  // complete or the driver's own ceiling is reached — which is then reported instead of hidden.
  const entries: DriverEntry[] = []
  let token: string | null = null
  for (let page = 0; page < S3_LIST_PAGES; page++) {
    const url = new URL(requestUrl.toString())
    if (token) url.searchParams.set('continuation-token', token)
    const response = await externalAwsFetch(aws, url.toString(), { method: 'GET', redirect: 'manual' })
    if (!response.ok) {
      await discard(response)
      throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 list failed (${response.status})`)
    }
    const text = await readExternalText(response)
    for (const match of text.matchAll(/<CommonPrefixes>[\s\S]*?<Prefix>([^<]+)<\/Prefix>/g)) {
      const name = match[1]!.split('/').filter(Boolean).pop() ?? ''
      if (name) entries.push({ name, kind: 'folder', size: 0, modifiedAt: 0 })
    }
    for (const match of text.matchAll(/<Contents>[\s\S]*?<Key>([^<]+)<\/Key>[\s\S]*?<LastModified>([^<]+)<\/LastModified>[\s\S]*?<Size>(\d+)<\/Size>/g)) {
      const key = match[1]!
      const name = key.split('/').filter(Boolean).pop() ?? ''
      const modified = Date.parse(match[2]!) || 0
      const size = Number(match[3] ?? 0)
      if (name && !key.endsWith('/')) entries.push({ name, kind: 'file', size, modifiedAt: modified })
    }
    token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(text)?.[1] ?? null
    if (!token) break
    if (entries.length >= MAX_DRIVER_ENTRIES) break
  }
  // A token still standing means either the entry ceiling or the page ceiling stopped the walk.
  const truncated = token !== null || entries.length > MAX_DRIVER_ENTRIES
  return { entries: entries.slice(0, MAX_DRIVER_ENTRIES), truncated }
}

export async function readS3(env: Env, storage: StorageRow, _mount: CloudDriveMountInfo, path: string, range: string | null): Promise<Response | null> {
  const config = configOf(storage)
  const credentials = await credentialsOf(env, storage)
  const endpointRaw = String(config.endpoint ?? '')
  const target = checkTarget(endpointRaw)
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const endpoint = target.url
  const key = joinPath(String(config.rootPath ?? ''), path)
  const aws = new AwsClient({ accessKeyId: credentials.accessKeyId ?? '', secretAccessKey: credentials.secretAccessKey ?? '', region: String(config.region ?? 'auto'), service: 's3', retries: 1 })
  const url = s3RequestUrl(endpoint, config, key).toString()
  const headers: Record<string, string> = {}
  if (range) headers.Range = range
  const response = await externalAwsFetch(aws, url, { method: 'GET', headers, redirect: 'manual' })
  if (response.status === 404) { await discard(response); return null }
  if (!response.ok && response.status !== 206) throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 read failed (${response.status})`)
  return response
}

export async function listWebdav(env: Env, storage: StorageRow, _mount: CloudDriveMountInfo, path: string): Promise<DriverList> {
  const config = configOf(storage)
  const credentials = await credentialsOf(env, storage)
  const baseRaw = String(config.baseUrl ?? '')
  if (!baseRaw) throw new ApiError(502, 'clouddrive_mount_unavailable', 'WebDAV base URL is missing')
  const target = checkTarget(baseRaw)
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const base = `${target.url.origin}${target.url.pathname.replace(/\/$/, '')}`
  const root = String(config.rootPath ?? '').replace(/^\/+|\/+$/g, '')
  const relative = path === '/' ? '' : path.replace(/^\/+/, '')
  const url = `${base}/${[root, relative].filter(Boolean).join('/')}`.replace(/\/?$/, '/')
  const headers: Record<string, string> = { Depth: '1' }
  if (credentials.username || credentials.password) headers.Authorization = `Basic ${btoa(`${credentials.username ?? ''}:${credentials.password ?? ''}`)}`
  const response = await externalFetch(url, { method: 'PROPFIND', headers })
  if (!response.ok && response.status !== 207) {
    await discard(response)
    throw new ApiError(502, 'clouddrive_mount_unavailable', `WebDAV list failed (${response.status})`)
  }
  const xml = await readExternalText(response)
  const entries: DriverEntry[] = []
  const seen = new Set<string>()
  let truncated = false
  for (const block of xml.matchAll(XML_RESPONSE)) {
    const body = block[1]!
    const child = webdavChild(XML_HREF.exec(body)?.[1] ?? '', url)
    if (!child) continue
    const folder = XML_COLLECTION.test(body)
    const key = `${folder ? 'folder' : 'file'}:${child.name}`
    if (seen.has(key)) continue
    // The ceiling is reported, not swallowed: a server with more names than this is telling the
    // reader the folder is only partly shown rather than letting it look like files went missing.
    if (entries.length >= MAX_DRIVER_ENTRIES) {
      truncated = true
      break
    }
    seen.add(key)
    const modifiedText = XML_MODIFIED.exec(body)?.[1]
    entries.push({
      name: child.name,
      kind: folder ? 'folder' : 'file',
      size: folder ? 0 : Number(XML_LENGTH.exec(body)?.[1] ?? 0),
      modifiedAt: modifiedText ? (Date.parse(modifiedText) || 0) : 0,
    })
  }
  return { entries, truncated }
}

export async function readWebdav(env: Env, storage: StorageRow, _mount: CloudDriveMountInfo, path: string, range: string | null): Promise<Response | null> {
  const config = configOf(storage)
  const credentials = await credentialsOf(env, storage)
  const baseRaw = String(config.baseUrl ?? '')
  const target = checkTarget(baseRaw)
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const base = target.url.origin + target.url.pathname.replace(/\/$/, '')
  const root = String(config.rootPath ?? '').replace(/^\/+|\/+$/g, '')
  const relative = path.replace(/^\/+/, '')
  const url = `${base}/${[root, relative].filter(Boolean).join('/')}`
  const headers: Record<string, string> = {}
  if (credentials.username || credentials.password) headers.Authorization = `Basic ${btoa(`${credentials.username ?? ''}:${credentials.password ?? ''}`)}`
  if (range) headers.Range = range
  const response = await externalFetch(url, { method: 'GET', headers })
  if (response.status === 404) { await discard(response); return null }
  if (!response.ok && response.status !== 206) throw new ApiError(502, 'clouddrive_mount_unavailable', `WebDAV read failed (${response.status})`)
  return response
}

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
