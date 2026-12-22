/** External cloud drive cache, listing, direct link, and proxy helpers. */
import { AwsClient } from 'aws4fetch'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { checkTarget } from '../lib/outbound'
import type { CloudDriveMountInfo } from './lib'
import { s3RequestUrl } from './storage-urls'
import { createStorageDriver } from './drivers/factory'
import { rethrowDriver } from './drivers/errors'
import { encodeKey } from './external-encoding'
import { configOf, credentialsOf, joinPath, storageFor, stringValue } from './external-config'
import { listStorage, readStorage, toEntry } from './external-storage'
import { MAX_DRIVER_ENTRIES, driverMountContext, safeSegment } from './external-support'
import type { ExternalListing } from './external-support'
/**
 * Per-isolate listing cache and request coalescing.
 *
 * OpenList deduplicates concurrent listings of the same directory so one page view cannot fan out
 * into several upstream requests. The mount's `cache_ttl` turns that into a short-lived cache as
 * well: an external driver is queried again only after the window the reader configured. The cache
 * never crosses isolates, so it is a saving, not a consistency promise; a write clears the mount's
 * entries in the isolate that performed it.
 */
export interface CachedListing {
  expires: number
  value: ExternalListing
}

export const LISTING_CACHE_MAX = 32

export const LISTING_CACHE_MAX_ENTRIES = 2000

export const listingCache = new Map<string, CachedListing>()

export const listingInflight = new Map<string, Promise<ExternalListing>>()

export function listingKey(mount: CloudDriveMountInfo, path: string): string {
  return `${mount.storageId}\0${mount.id}\0${path}`
}

export function invalidateExternalListing(mountId?: string): void {
  if (!mountId) {
    listingCache.clear()
    return
  }
  for (const key of listingCache.keys()) {
    if (key.includes(`\0${mountId}\0`)) listingCache.delete(key)
  }
}

export async function loadExternal(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<ExternalListing> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const listed = await listStorage(env, db, mount, storage, path)
  const entries = listed.entries.filter((entry) => safeSegment(entry.name))
  const folders = entries.filter((entry) => entry.kind === 'folder').map((entry) => toEntry(mount, path, entry))
  const files = entries.filter((entry) => entry.kind === 'file').map((entry) => toEntry(mount, path, entry))
  return { mountId: mount.id, path, folders, files, cursor: null, total: null, foldersTruncated: listed.truncated }
}

export async function listExternal(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<ExternalListing> {
  const key = listingKey(mount, path)
  const ttl = Math.max(0, mount.cacheTtl ?? 0)
  if (ttl > 0) {
    const cached = listingCache.get(key)
    if (cached && cached.expires > Date.now()) return cached.value
  }
  const running = listingInflight.get(key)
  if (running) return await running

  const pending = loadExternal(env, db, mount, path)
    .then((value) => {
      if (ttl > 0) {
        const entries = value.folders.length + value.files.length
        // A pathologically large listing is served but not kept: one cached page must not hold
        // millions of objects for every reader in this isolate.
        if (entries <= LISTING_CACHE_MAX_ENTRIES) {
          if (listingCache.size >= LISTING_CACHE_MAX) {
            const oldest = listingCache.keys().next().value
            if (oldest !== undefined) listingCache.delete(oldest)
          }
          listingCache.set(key, { expires: Date.now() + ttl * 1000, value })
        }
      }
      return value
    })
    .finally(() => listingInflight.delete(key))
  listingInflight.set(key, pending)
  return await pending
}

export async function readExternal(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
  range: string | null,
  ref: string | null = null,
): Promise<Response | null> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  return await readStorage(env, db, mount, storage, path, range, ref)
}

export async function externalDirectUrl(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<string | null> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) return null
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      return driver.capabilities.directLink && driver.directLink ? await driver.directLink(path) : null
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type !== 's3') return null
  const config = configOf(storage)
  const key = joinPath(String(config.rootPath ?? ''), path)
  const customHost = stringValue(config.customHost)
  if (customHost) {
    // The browser is told to fetch this address, so it goes through the same guard as a request the
    // worker would make itself: a stored 127.0.0.1 would otherwise turn a share link into a probe.
    const redirect = checkTarget(customHost)
    if (!redirect.url) return null
    const base = `${redirect.url.origin}${redirect.url.pathname.replace(/\/$/, '')}`
    return `${base}/${encodeKey(key)}`
  }
  const target = checkTarget(String(config.endpoint ?? ''))
  if (!target.url) return null
  const credentials = await credentialsOf(env, storage)
  if (!credentials.accessKeyId || !credentials.secretAccessKey) return null
  const aws = new AwsClient({
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    region: String(config.region ?? 'auto'),
    service: 's3',
  })
  const url = s3RequestUrl(target.url, config, key)
  const expires = Math.min(86_400, Math.max(60, Math.round(mount.signExpires ?? 300)))
  url.searchParams.set('X-Amz-Expires', String(expires))
  const signed = await aws.sign(url.toString(), { method: 'GET', aws: { signQuery: true } })
  return signed.url
}

export async function externalProxyLocation(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<string | null> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) return null
  const config = configOf(storage)
  const proxy = stringValue(config.urlProxy)
  if (!proxy) return null
  const redirect = checkTarget(proxy)
  if (!redirect.url) return null
  const direct = await externalDirectUrl(env, db, mount, path)
  if (direct) return appendProxyTarget(redirect.url.toString(), direct)
  if (storage.type !== 'webdav') return null
  const target = checkTarget(stringValue(config.baseUrl))
  if (!target.url) return null
  const base = `${target.url.origin}${target.url.pathname.replace(/\/$/, '')}`
  const root = String(config.rootPath ?? '').replace(/^\/+|\/+$/g, '')
  const relative = path.replace(/^\/+/, '')
  const source = `${base}/${[root, relative].filter(Boolean).join('/')}`
  return appendProxyTarget(redirect.url.toString(), source)
}

export async function externalCapacityBytes(
  db: D1Database,
  mount: CloudDriveMountInfo,
): Promise<number | null> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) return null
  const value = configOf(storage).capacityBytes
  return typeof value === 'number' && value > 0 ? value : null
}

export async function externalFolderSize(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<{ bytes: number; truncated: boolean }> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      const queue = [path]
      const visited = new Set<string>()
      let bytes = 0
      let entries = 0
      while (queue.length > 0) {
        const current = queue.shift()!
        if (visited.has(current)) continue
        visited.add(current)
        const listed = await driver.list(current)
        entries += listed.entries.length
        if (entries > MAX_DRIVER_ENTRIES) return { bytes, truncated: true }
        for (const entry of listed.entries) {
          if (entry.kind === 'folder') queue.push(current === '/' ? `/${entry.name}` : `${current}/${entry.name}`)
          else bytes += entry.size
        }
      }
      return { bytes, truncated: false }
    } catch (error) {
      rethrowDriver(error)
    }
  }
  const queue = [path]
  const visited = new Set<string>()
  let bytes = 0
  let entries = 0
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    const listed = await listStorage(env, db, mount, storage, current)
    const found = listed.entries
    entries += found.length
    if (entries > MAX_DRIVER_ENTRIES) return { bytes, truncated: true }
    for (const entry of found) {
      if (!safeSegment(entry.name)) continue
      const child = current === '/' ? `/${entry.name}` : `${current}/${entry.name}`
      if (entry.kind === 'folder') queue.push(child)
      else bytes += entry.size
    }
  }
  return { bytes, truncated: false }
}

export function appendProxyTarget(proxy: string, target: string): string {
  const separator = proxy.includes('?') ? '&' : '?'
  return `${proxy}${separator}url=${encodeURIComponent(target)}`
}
