/** External cloud drive WebDAV URL, headers, and write-request helpers. */
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { checkTarget } from '../lib/outbound'
import { configOf, credentialsOf } from './external-config'
import { encodeKey } from './external-encoding'
import { discard, externalFetch, type StorageRow } from './external-support'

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
  const response = await externalFetch(url, { ...init, redirect: 'manual' })
  if (![301, 302, 303, 307, 308].includes(response.status)) return response
  const location = response.headers.get('location')
  if (!location) return response
  const target = new URL(location, url)
  if (target.origin !== new URL(url).origin) return response
  await discard(response)
  return await externalFetch(target.toString(), { ...init, redirect: 'manual' })
}