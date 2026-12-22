/** External cloud drive shared types, path, and entry helpers. */
import { type CloudDriveEntry } from '@shared/clouddrive/model'
import { ApiError } from '../lib/errors'
import { readStreamTextWithinLimit } from '../lib/request'
import type { CloudDriveMountInfo } from './lib'
import { base64Url, base64UrlDecode } from './external-encoding'
export function driverMountContext(mount: CloudDriveMountInfo): { id: string; mountPath: string; signExpires?: number } {
  return {
    id: mount.id,
    mountPath: mount.mountPath,
    ...(typeof mount.signExpires === 'number' ? { signExpires: mount.signExpires } : {}),
  }
}

export interface StorageRow {
  id: string
  user_id: string
  type: string
  config: string
  credentials: string
}

export interface DriverEntry {
  name: string
  kind: 'folder' | 'file'
  size: number
  modifiedAt: number
  /** A driver-native item id used to read the entry without resolving its display path again. */
  ref?: string
}

/** One directory's worth of driver entries, plus whether the driver had more than the ceiling allows. */
export interface DriverList {
  entries: DriverEntry[]
  truncated: boolean
}

export interface ExternalListing {
  mountId: string
  path: string
  folders: CloudDriveEntry[]
  files: CloudDriveEntry[]
  cursor: null
  total: null
  /** True when the driver had more names than one listing may return. */
  foldersTruncated: boolean
}

export const EXTERNAL_PREFIX = 'x'

export const MAX_DRIVER_ENTRIES = 5000

/** How many `list-type=2` pages one S3 folder may cost before the listing gives up. */
export const S3_LIST_PAGES = 20

export const EXTERNAL_REQUEST_TIMEOUT_MS = 20_000
export const EXTERNAL_LIST_MAX_BYTES = 4 * 1024 * 1024

function requestSignal(signal?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(EXTERNAL_REQUEST_TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function mapExternalErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ApiError(502, 'clouddrive_mount_unavailable', 'The external storage request timed out')
    }
    throw error
  }
}

export function externalFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return mapExternalErrors(() => fetch(url, { redirect: 'manual', ...init, signal: requestSignal(init.signal) }))
}

export function externalAwsFetch(
  aws: { fetch: (input: string, init?: RequestInit) => Promise<Response> },
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  return mapExternalErrors(() => aws.fetch(url, { ...init, signal: requestSignal(init.signal) }))
}

export async function readExternalText(response: Response, maxBytes = EXTERNAL_LIST_MAX_BYTES): Promise<string> {
  const text = await readStreamTextWithinLimit(response.body, maxBytes)
  if (text === null) throw new ApiError(502, 'clouddrive_mount_unavailable', 'The external storage response is too large')
  return text
}

export async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch (error) {
    console.warn('[inkstone] CloudDrive could not cancel an unused response body', error)
  }
}

export function externalEntryId(mountId: string, path: string, ref?: string | null): string {
  const payload = ref ? `${mountId}\0${path}\0${ref}` : `${mountId}\0${path}`
  return `${EXTERNAL_PREFIX}${base64Url(new TextEncoder().encode(payload))}`
}

export function parseExternalEntryId(id: string): { mountId: string; path: string; ref: string | null } | null {
  if (!id.startsWith(EXTERNAL_PREFIX)) return null
  try {
    const decoded = new TextDecoder().decode(base64UrlDecode(id.slice(EXTERNAL_PREFIX.length)))
    const [mountId, rawPath, ...rest] = decoded.split('\0')
    const path = rawPath || '/'
    if (!mountId || !safeExternalPath(path)) return null
    return { mountId, path, ref: rest.length > 0 && rest.join('\0') ? rest.join('\0') : null }
  } catch {
    return null
  }
}

export function safeSegment(value: string): boolean {
  if (value === '.' || value === '..') return false
  if (value.includes('/') || value.includes('\\') || /[\u0000-\u001f]/.test(value)) return false
  return true
}

export function safeExternalPath(path: string): boolean {
  if (!path.startsWith('/')) return false
  for (const raw of path.split('/')) {
    if (!raw) continue
    let segment = raw
    try {
      segment = decodeURIComponent(raw)
    } catch {
      return false
    }
    if (!safeSegment(segment)) return false
  }
  return true
}
