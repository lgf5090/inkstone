import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { decryptCloudDriveCredentials } from '../lib/crypto'
import type { StorageRow } from './external-support'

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

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}