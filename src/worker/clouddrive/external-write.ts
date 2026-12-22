/** External drive object writes, directory creation and WebDAV writes. */
import { AwsClient } from 'aws4fetch'
import { filenameOf, foldedName, parentPathOf } from '@shared/clouddrive/model'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { checkTarget } from '../lib/outbound'
import type { CloudDriveMountInfo } from './lib'
import { createStorageDriver } from './drivers/factory'
import { rethrowDriver } from './drivers/errors'
import { listExternal } from './external-listing'
import { encodeKey, putS3Key } from './external-mutate'
import { configOf, credentialsOf, joinPath, storageFor } from './external-storage'
import { discard, driverMountContext, externalAwsFetch, externalFetch } from './external-support'
import type { StorageRow } from './external-support'
export async function s3ObjectRequest(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  key: string,
): Promise<{ aws: AwsClient; url: string }> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage || storage.type !== 's3') {
    throw new ApiError(502, 'clouddrive_mount_unavailable', 'Only S3 mounts accept distributed parts')
  }
  const config = configOf(storage)
  const credentials = await credentialsOf(env, storage)
  const target = checkTarget(String(config.endpoint ?? ''))
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error ?? 'S3 endpoint is missing')
  const bucket = String(config.bucketName ?? '')
  const endpoint = target.url
  const aws = new AwsClient({
    accessKeyId: credentials.accessKeyId ?? '',
    secretAccessKey: credentials.secretAccessKey ?? '',
    region: String(config.region ?? 'auto'),
    service: 's3',
    retries: 1,
  })
  const objectKey = joinPath(String(config.rootPath ?? ''), key)
  const pathStyle = config.pathStyle === true || endpoint.hostname.endsWith('amazonaws.com') === false
  const url = pathStyle
    ? `${endpoint.origin}/${bucket}/${encodeKey(objectKey)}`
    : `${endpoint.protocol}//${bucket}.${endpoint.host}/${encodeKey(objectKey)}`
  return { aws, url }
}

export async function writeExternalObject(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  key: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<string | null> {
  const { aws, url } = await s3ObjectRequest(env, db, mount, key)
  const response = await externalAwsFetch(aws, url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: bytes.slice().buffer,
  })
  const etag = response.headers.get('etag')
  await discard(response)
  if (!response.ok) throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 part write failed (${response.status})`)
  return etag
}

export async function readExternalObject(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  key: string,
  range: string | null,
  signal?: AbortSignal,
): Promise<Response | null> {
  const { aws, url } = await s3ObjectRequest(env, db, mount, key)
  const headers: Record<string, string> = {}
  if (range) headers.Range = range
  const response = await externalAwsFetch(aws, url, { method: 'GET', headers, redirect: 'manual', signal })
  if (response.status === 404) { await discard(response); return null }
  if (!response.ok && response.status !== 206) {
    await discard(response)
    throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 part read failed (${response.status})`)
  }
  return response
}

export async function deleteExternalObject(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  key: string,
): Promise<void> {
  const { aws, url } = await s3ObjectRequest(env, db, mount, key)
  const response = await externalAwsFetch(aws, url, { method: 'DELETE', redirect: 'manual' })
  await discard(response)
  if (!response.ok && response.status !== 404) {
    throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 part delete failed (${response.status})`)
  }
}

export function webdavBase(storage: StorageRow): string {
  const config = configOf(storage)
  const target = checkTarget(String(config.baseUrl ?? ''))
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const root = String(config.rootPath ?? '').replace(/^\/+|\/+$/g, '')
  return [target.url.origin + target.url.pathname.replace(/\/$/, ''), root].filter(Boolean).join('/')
}

export function webdavUrl(storage: StorageRow, path: string): string {
  const base = webdavBase(storage)
  const relative = path.replace(/^\/+|\/+$/g, '')
  return relative ? `${base}/${encodeKey(relative)}` : `${base}/`
}

export async function webdavHeaders(env: Env, storage: StorageRow): Promise<Record<string, string>> {
  const credentials = await credentialsOf(env, storage)
  const headers: Record<string, string> = {}
  if (credentials.username || credentials.password) {
    headers.Authorization = `Basic ${btoa(`${credentials.username ?? ''}:${credentials.password ?? ''}`)}`
  }
  return headers
}

export async function webdavWriteRequest(url: string, init: RequestInit): Promise<Response> {
  const response = await externalFetch(url, init)
  if (![301, 302, 303, 307, 308].includes(response.status)) return response
  const location = response.headers.get('location')
  if (!location) return response
  const target = new URL(location, url)
  if (target.origin !== new URL(url).origin) return response
  await discard(response)
  return await externalFetch(target.toString(), init)
}

export async function resolveExternalWritePath(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
  conflict: 'rename' | 'skip' | 'overwrite',
): Promise<{ path: string; skipped: boolean }> {
  if (conflict === 'overwrite') return { path, skipped: false }
  const parent = parentPathOf(path)
  const name = filenameOf(path)
  const listing = await listExternal(env, db, mount, parent)
  const names = [...listing.folders, ...listing.files]
  const exists = names.some((entry) => foldedName(entry.name) === foldedName(name))
  if (!exists) return { path, skipped: false }
  if (conflict === 'skip') return { path, skipped: true }
  for (let attempt = 1; attempt <= 100; attempt++) {
    const dot = name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const extension = dot > 0 ? name.slice(dot) : ''
    const candidate = `${base} (${attempt})${extension}`
    if (!names.some((entry) => foldedName(entry.name) === foldedName(candidate))) {
      return { path: parent === '/' ? `/${candidate}` : `${parent}/${candidate}`, skipped: false }
    }
  }
  throw ApiError.conflict('Too many files share this name')
}

export async function writeExternalFile(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
  bytes: Uint8Array,
  contentType: string,
  conflict: 'rename' | 'skip' | 'overwrite' = 'overwrite',
): Promise<{ path: string; skipped: boolean }> {
  const target = await resolveExternalWritePath(env, db, mount, path, conflict)
  if (target.skipped) return target
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      await driver.upload(target.path, bytes, { size: bytes.byteLength, contentType })
      return target
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type === 's3') {
    const config = configOf(storage)
    const key = joinPath(String(config.rootPath ?? ''), target.path)
    await putS3Key(env, db, mount, key, bytes, contentType)
    return target
  }
  if (storage.type === 'webdav') {
    const headers = await webdavHeaders(env, storage)
    const response = await webdavWriteRequest(webdavUrl(storage, target.path), { method: 'PUT', headers: { ...headers, 'Content-Type': contentType }, body: bytes })
    await discard(response)
    if (!response.ok) throw new ApiError(502, 'clouddrive_mount_unavailable', `WebDAV write failed (${response.status})`)
    return target
  }
  throw new ApiError(403, 'clouddrive_read_only', 'This storage type does not support writes')
}

export async function mkdirExternal(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
): Promise<void> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      await driver.mkdir(path)
      return
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type === 's3') {
    const config = configOf(storage)
    const key = `${joinPath(String(config.rootPath ?? ''), path)}/`.replace(/^\/+/, '')
    await putS3Key(env, db, mount, key, new Uint8Array(0), 'application/x-directory')
    return
  }
  if (storage.type === 'webdav') {
    const headers = await webdavHeaders(env, storage)
    const segments = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
    let current = ''
    for (const segment of segments) {
      current = `${current}/${segment}`
      const response = await webdavWriteRequest(webdavUrl(storage, current), { method: 'MKCOL', headers })
      await discard(response)
      if (!response.ok && response.status !== 405) {
        throw new ApiError(502, 'clouddrive_mount_unavailable', `WebDAV folder creation failed (${response.status})`)
      }
    }
    return
  }
  throw new ApiError(403, 'clouddrive_read_only', 'This storage type does not support writes')
}
