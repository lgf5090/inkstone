/** External drive S3 key management, copy, delete and move helpers. */
import { AwsClient } from 'aws4fetch'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { checkTarget } from '../lib/outbound'
import type { CloudDriveMountInfo } from './lib'
import { s3RequestUrl } from './storage-urls'
import { createStorageDriver } from './drivers/factory'
import { rethrowDriver } from './drivers/errors'
import { configOf, credentialsOf, joinPath, storageFor, xmlText } from './external-storage'
import { MAX_DRIVER_ENTRIES, discard, driverMountContext, externalAwsFetch, readExternalText } from './external-support'
import { resolveExternalWritePath, webdavHeaders, webdavUrl, webdavWriteRequest } from './external-write'
import type { StorageRow } from './external-support'
export async function listS3Keys(env: Env, storage: StorageRow, prefix: string): Promise<string[]> {
  const config = configOf(storage)
  const target = checkTarget(String(config.endpoint ?? ''))
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const credentials = await credentialsOf(env, storage)
  const aws = new AwsClient({
    accessKeyId: credentials.accessKeyId ?? '', secretAccessKey: credentials.secretAccessKey ?? '',
    region: String(config.region ?? 'auto'), service: 's3', retries: 1,
  })
  const keys: string[] = []
  let token: string | null = null
  do {
    const url = s3RequestUrl(target.url, config, null)
    url.searchParams.set('list-type', '2')
    url.searchParams.set('max-keys', '1000')
    if (prefix) url.searchParams.set('prefix', prefix)
    if (token) url.searchParams.set('continuation-token', token)
    const response = await externalAwsFetch(aws, url.toString(), { method: 'GET', redirect: 'manual' })
    if (!response.ok) {
      await discard(response)
      throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 list failed (${response.status})`)
    }
    const xml = await readExternalText(response)
    for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) keys.push(xmlText(match[1]!))
    token = /<IsTruncated>true<\/IsTruncated>/i.test(xml)
      ? xmlText(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/i.exec(xml)?.[1] ?? '') || null
      : null
    if (keys.length > MAX_DRIVER_ENTRIES) throw new ApiError(413, 'clouddrive_folder_too_large', 'The remote folder holds too many objects for this operation')
  } while (token)
  return keys
}

export async function copyS3Object(env: Env, db: D1Database, mount: CloudDriveMountInfo, fromKey: string, toKey: string): Promise<void> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage || storage.type !== 's3') throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const config = configOf(storage)
  const target = checkTarget(String(config.endpoint ?? ''))
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const credentials = await credentialsOf(env, storage)
  const aws = new AwsClient({
    accessKeyId: credentials.accessKeyId ?? '', secretAccessKey: credentials.secretAccessKey ?? '',
    region: String(config.region ?? 'auto'), service: 's3', retries: 1,
  })
  const url = s3RequestUrl(target.url, config, toKey)
  const source = `/${bucketName(config)}/${encodeKey(fromKey)}`
  const response = await externalAwsFetch(aws, url.toString(), {
    method: 'PUT', headers: { 'x-amz-copy-source': source }, redirect: 'manual',
  })
  await discard(response)
  if (!response.ok) throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 copy failed (${response.status})`)
}

export function bucketName(config: Record<string, unknown>): string {
  return String(config.bucketName ?? '')
}

export async function s3AbsoluteClient(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
): Promise<{ aws: AwsClient; config: Record<string, unknown>; endpoint: URL }> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage || storage.type !== 's3') throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const config = configOf(storage)
  const target = checkTarget(String(config.endpoint ?? ''))
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const credentials = await credentialsOf(env, storage)
  return {
    config,
    endpoint: target.url,
    aws: new AwsClient({
      accessKeyId: credentials.accessKeyId ?? '', secretAccessKey: credentials.secretAccessKey ?? '',
      region: String(config.region ?? 'auto'), service: 's3', retries: 1,
    }),
  }
}

export async function putS3Key(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  key: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  const { aws, config, endpoint } = await s3AbsoluteClient(env, db, mount)
  const response = await externalAwsFetch(aws, s3RequestUrl(endpoint, config, key).toString(), {
    method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes.slice().buffer,
  })
  await discard(response)
  if (!response.ok) throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 write failed (${response.status})`)
}

export async function deleteS3Key(env: Env, db: D1Database, mount: CloudDriveMountInfo, key: string): Promise<void> {
  const { aws, config, endpoint } = await s3AbsoluteClient(env, db, mount)
  const response = await externalAwsFetch(aws, s3RequestUrl(endpoint, config, key).toString(), { method: 'DELETE', redirect: 'manual' })
  await discard(response)
  if (!response.ok && response.status !== 404) throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 delete failed (${response.status})`)
}

export async function deleteExternalPath(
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
      await driver.remove(path)
      return
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type === 's3') {
    const config = configOf(storage)
    const key = joinPath(String(config.rootPath ?? ''), path)
    const children = key ? await listS3Keys(env, storage, `${key}/`) : []
    for (const child of children) await deleteS3Key(env, db, mount, child)
    await deleteS3Key(env, db, mount, key)
    return
  }
  if (storage.type === 'webdav') {
    const headers = await webdavHeaders(env, storage)
    const response = await webdavWriteRequest(webdavUrl(storage, path), { method: 'DELETE', headers })
    await discard(response)
    if (!response.ok && response.status !== 404) {
      throw new ApiError(502, 'clouddrive_mount_unavailable', `WebDAV delete failed (${response.status})`)
    }
    return
  }
  throw new ApiError(403, 'clouddrive_read_only', 'This storage type does not support writes')
}

export async function moveExternalPath(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  from: string,
  to: string,
  conflict: 'rename' | 'skip' | 'overwrite' = 'overwrite',
): Promise<{ path: string; skipped: boolean }> {
  const target = await resolveExternalWritePath(env, db, mount, to, conflict)
  if (target.skipped) return { path: target.path, skipped: true }
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const driver = await createStorageDriver(env, storage, driverMountContext(mount))
  if (driver) {
    try {
      await driver.move(from, target.path)
      return { path: target.path, skipped: false }
    } catch (error) {
      rethrowDriver(error)
    }
  }
  if (storage.type === 's3') {
    const config = configOf(storage)
    const root = String(config.rootPath ?? '')
    const fromKey = joinPath(root, from)
    const toKey = joinPath(root, target.path)
    const children = fromKey ? await listS3Keys(env, storage, `${fromKey}/`) : []
    const copied: string[] = []
    try {
      for (const child of children) {
        const suffix = child.slice(fromKey.length)
        const destination = `${toKey}${suffix}`
        await copyS3Object(env, db, mount, child, destination)
        copied.push(destination)
      }
      await copyS3Object(env, db, mount, fromKey, toKey)
      copied.push(toKey)
      for (const child of children) {
        await deleteS3Key(env, db, mount, child)
        copied.splice(copied.indexOf(`${toKey}${child.slice(fromKey.length)}`), 1)
      }
      await deleteS3Key(env, db, mount, fromKey)
      copied.splice(copied.indexOf(toKey), 1)
    } catch (error) {
      for (const key of copied.reverse()) {
        try { await deleteS3Key(env, db, mount, key) } catch (cleanupError) {
          console.warn('[inkstone] CloudDrive could not roll back an S3 move copy:', key, cleanupError)
        }
      }
      throw error
    }
    return { path: target.path, skipped: false }
  }
  if (storage.type === 'webdav') {
    const headers = await webdavHeaders(env, storage)
    const response = await webdavWriteRequest(webdavUrl(storage, from), { method: 'MOVE', headers: { ...headers, Destination: webdavUrl(storage, target.path), Overwrite: 'T' } })
    await discard(response)
    if (!response.ok) throw new ApiError(502, 'clouddrive_mount_unavailable', `WebDAV move failed (${response.status})`)
    return { path: target.path, skipped: false }
  }
  throw new ApiError(403, 'clouddrive_read_only', 'This storage type does not support moves')
}

export function encodeKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/')
}

export function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}
